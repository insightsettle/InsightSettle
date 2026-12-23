import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Security review F-02 (double payout), F-11 (cancel vs funding) and F-16 (auto-release needs delivery evidence).
 * The real migration 0038 runs on PGlite (sequential, CI) and, when RELEASE_RACE_DATABASE_URL (or
 * CANCEL_RACE_DATABASE_URL) points to a disposable LOCAL PostgreSQL, on independent concurrent sessions.
 */
const file = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
const MIGRATION = () => file("../../drizzle/migrations/0042_0054_sec_money_races.sql");
const SCHEMA = `
  CREATE TABLE public.deals (id uuid PRIMARY KEY, ref text NOT NULL UNIQUE, status text NOT NULL, deal_type text DEFAULT 'goods', amount numeric, currency text,
    buyer_id uuid, seller_id uuid, shipped_at timestamptz, shipping_status text DEFAULT 'preparing', shipping_tracking text, refunded_amount numeric DEFAULT 0,
    cancelled_at timestamptz, auto_release_enabled boolean DEFAULT true, frozen boolean DEFAULT false, auto_release_at timestamptz);
  CREATE TABLE public.deal_transactions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), deal_id uuid NOT NULL REFERENCES public.deals(id), kind text NOT NULL,
    status text NOT NULL, amount numeric NOT NULL, fee numeric NOT NULL DEFAULT 0, currency text, provider text, original_transaction_id uuid,
    idempotency_key text, note text, created_by uuid, milestone_id uuid, release_part text, payout_split_id uuid, auction_dispute_id uuid,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp());
  CREATE UNIQUE INDEX deal_transactions_idem ON public.deal_transactions (deal_id, kind, idempotency_key) WHERE idempotency_key IS NOT NULL;
  CREATE TABLE public.ledger_entries (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), deal_id uuid, transaction_id uuid, account text NOT NULL,
    debit numeric NOT NULL DEFAULT 0, credit numeric NOT NULL DEFAULT 0, currency text NOT NULL, reference text);
  CREATE TABLE public.deal_attachments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), deal_id uuid, uploaded_by uuid, category text DEFAULT 'other', file_path text, file_name text);
  CREATE TABLE public.cancellation_requests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), deal_id uuid, status text);
  CREATE TABLE public.notifications (user_id uuid, deal_id uuid, kind text, title text, body text);
  CREATE TABLE public.deal_events (deal_id uuid, title text, note text);
  CREATE FUNCTION public.create_auction_release(_deal uuid) RETURNS void LANGUAGE sql AS $$ SELECT NULL::void $$;`;

const BUYER = "00000000-0000-0000-0000-0000000000c3", SELLER = "00000000-0000-0000-0000-0000000000d4";
let n = 0;
type Q = (text: string, params?: unknown[]) => Promise<any[]>;

async function deal(q: Q, status = "delivered", extra: Record<string, unknown> = {}) {
  const id = crypto.randomUUID(); n += 1;
  await q(`INSERT INTO deals(id, ref, status, amount, currency, buyer_id, seller_id, auto_release_at, shipping_status, shipped_at, shipping_tracking)
    VALUES ($1, $2, $3, 1000, 'SAR', $4, $5, now() - interval '1 hour', $6, $7, $8)`,
    [id, `DL-S${n}-${id.slice(0, 4)}`, status, BUYER, SELLER, extra["shipping_status"] ?? "delivered", extra["shipped_at"] ?? null, extra["tracking"] ?? null]);
  return id;
}
const buyerRelease = (q: Q, id: string, key = `K-${id}`) =>
  q(`SELECT request_buyer_release($1, $2, 940, 30, 'SAR', 'manual', 'Buyer release', $3) AS r`, [id, BUYER, key]).then((r) => r[0].r);
const releases = async (q: Q, id: string) =>
  (await q(`SELECT count(*)::int AS n FROM deal_transactions WHERE deal_id=$1 AND kind='release' AND status IN ('pending','processing','succeeded')`, [id]))[0].n;

function suite(name: string, connect: () => Promise<{ q: Q; close: () => Promise<void>; concurrent: boolean }>) {
  describe(name, () => {
    let q: Q; let close: () => Promise<void>; let concurrent = false;
    beforeAll(async () => {
      ({ q, close, concurrent } = await connect());
      await q(SCHEMA);
      await q(MIGRATION());
      await q(MIGRATION()); // idempotent
    }, 30_000);
    afterAll(async () => { await close?.(); });

    it("F-02: a repeated buyer release replays the first one; only one release row exists", async () => {
      const id = await deal(q, "held");
      const first = await buyerRelease(q, id);
      const second = await buyerRelease(q, id, `K2-${id}`);
      expect(first.replayed).toBe(false);
      expect(second).toEqual({ id: first.id, status: "processing", replayed: true });
      expect(await releases(q, id)).toBe(1);
    });

    it("F-02: two buyer releases fired at once (25 rounds) create exactly one release", async () => {
      for (let i = 0; i < 25; i++) {
        const id = await deal(q, "held");
        const results = await Promise.allSettled([buyerRelease(q, id), buyerRelease(q, id), buyerRelease(q, id, `OTHER-${id}`)]);
        expect(results.every((r) => r.status === "fulfilled")).toBe(true);
        const ids = new Set(results.map((r) => (r as PromiseFulfilledResult<any>).value.id));
        expect(ids.size).toBe(1);
        expect(await releases(q, id)).toBe(1);
      }
    }, 60_000);

    it("F-02: buyer release and the automatic release fired at once never both pay out", async () => {
      for (let i = 0; i < 15; i++) {
        const id = await deal(q, "delivered", { tracking: "TRK-100001", shipped_at: new Date().toISOString(), shipping_status: "delivered" });
        await Promise.allSettled([buyerRelease(q, id), q(`SELECT run_auto_release()`)]);
        expect(await releases(q, id)).toBe(1);
      }
    }, 60_000);

    it("F-02: the database refuses a second whole-deal release even without the RPC", async () => {
      const id = await deal(q, "held");
      await q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency) VALUES ($1, 'release', 'processing', 1000, 'SAR')`, [id]);
      await expect(q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency, release_part) VALUES ($1, 'release', 'processing', 1000, 'SAR', 'dispute')`, [id]))
        .rejects.toThrow(/deal_transactions_one_deal_release|duplicate key/);
      // A failed release does not block a new attempt; retention and milestone releases are separate.
      await q(`UPDATE deal_transactions SET status='failed' WHERE deal_id=$1`, [id]);
      await q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency) VALUES ($1, 'release', 'processing', 1000, 'SAR')`, [id]);
      await q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency, release_part) VALUES ($1, 'release', 'processing', 50, 'SAR', 'retention')`, [id]);
      await expect(q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency, release_part) VALUES ($1, 'release', 'processing', 50, 'SAR', 'retention')`, [id]))
        .rejects.toThrow(/duplicate key/);
      const m = crypto.randomUUID();
      await q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency, milestone_id, release_part) VALUES ($1, 'release', 'processing', 10, 'SAR', $2, 'milestone')`, [id, m]);
      await expect(q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency, milestone_id, release_part) VALUES ($1, 'release', 'processing', 10, 'SAR', $2, 'milestone')`, [id, m]))
        .rejects.toThrow(/duplicate key/);
    });

    it("F-02: a ledger posting can be written once per transaction and account", async () => {
      const id = await deal(q, "held"); const tx = crypto.randomUUID();
      const post = () => q(`INSERT INTO ledger_entries(deal_id, transaction_id, account, debit, credit, currency) VALUES ($1, $2, 'escrow_held', 1000, 0, 'SAR'), ($1, $2, 'supplier_payable', 0, 1000, 'SAR')`, [id, tx]);
      await post();
      await expect(post()).rejects.toThrow(/ledger_entries_one_posting|duplicate key/);
      expect((await q(`SELECT count(*)::int n FROM ledger_entries WHERE transaction_id=$1`, [tx]))[0].n).toBe(2);
    });

    it("F-02: a release is refused outside escrow and for anyone but the buyer", async () => {
      const id = await deal(q, "pending_funding");
      await expect(buyerRelease(q, id)).rejects.toThrow(/only be released while/);
      const held = await deal(q, "held");
      await expect(q(`SELECT request_buyer_release($1, $2, 1, 0, 'SAR', 'manual', '', 'KEY-12345678')`, [held, SELLER])).rejects.toThrow(/Only the buyer/);
    });

    it("F-11: cancel first — a funding can no longer be recorded on the cancelled deal", async () => {
      const id = await deal(q, "pending_funding");
      await q(`SELECT cancel_unfunded_deal($1, $2, false, 'REF-CANCEL', 'n')`, [id, BUYER]);
      expect((await q(`SELECT status FROM deals WHERE id=$1`, [id]))[0].status).toBe("cancelled");
      await expect(q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency) VALUES ($1, 'funding', 'processing', 1030, 'SAR')`, [id]))
        .rejects.toThrow(/no longer open for payment/);
    });

    it("F-11: a payment being confirmed blocks the cancellation; a confirmed one is refunded in full", async () => {
      const id = await deal(q, "pending_funding");
      await q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency) VALUES ($1, 'funding', 'processing', 1030, 'SAR')`, [id]);
      await expect(q(`SELECT cancel_unfunded_deal($1, $2, false, 'REF-CANCEL', 'n')`, [id, BUYER])).rejects.toThrow(/being confirmed/);
      expect((await q(`SELECT status FROM deals WHERE id=$1`, [id]))[0].status).toBe("pending_funding");
      await q(`UPDATE deal_transactions SET status='succeeded' WHERE deal_id=$1`, [id]);
      await expect(q(`SELECT cancel_unfunded_deal($1, $2, true, 'REF-CANCEL', 'n')`, [id, BUYER])).rejects.toThrow(/recorded payment/);
      const r = (await q(`SELECT cancel_unfunded_deal($1, $2, false, 'REF-CANCEL', 'n') AS r`, [id, BUYER]))[0].r;
      expect(r.refund_id).toBeTruthy();
      expect((await q(`SELECT kind, amount::float8 a FROM deal_transactions WHERE id=$1`, [r.refund_id]))[0]).toEqual({ kind: "refund", a: 1030 });
    });

    it("F-11: cancel and funding fired at once (20 rounds): never a funding on a cancelled deal without a refund", async () => {
      for (let i = 0; i < 20; i++) {
        const id = await deal(q, "pending_funding");
        await Promise.allSettled([
          q(`SELECT cancel_unfunded_deal($1, $2, false, 'REF-CANCEL', 'n')`, [id, BUYER]),
          q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency) VALUES ($1, 'funding', 'processing', 1030, 'SAR')`, [id]),
        ]);
        const status = (await q(`SELECT status FROM deals WHERE id=$1`, [id]))[0].status;
        const funding = (await q(`SELECT count(*)::int n FROM deal_transactions WHERE deal_id=$1 AND kind='funding'`, [id]))[0].n;
        if (status === "cancelled") expect(funding).toBe(0);
        else expect([status, funding]).toEqual(["pending_funding", 1]);
      }
    }, 60_000);

    it("F-16: automatic release needs delivery evidence; the seller's word alone waits for the buyer", async () => {
      const bare = await deal(q, "delivered");
      const tracked = await deal(q, "delivered", { tracking: "TRK-900009", shipped_at: new Date().toISOString() });
      const proof = await deal(q, "delivered", { shipping_status: "not_required" });
      await q(`INSERT INTO deal_attachments(deal_id, uploaded_by, category) VALUES ($1, $2, 'delivery_proof')`, [proof, SELLER]);
      const buyerFile = await deal(q, "delivered", { shipping_status: "not_required" });
      await q(`INSERT INTO deal_attachments(deal_id, uploaded_by, category) VALUES ($1, $2, 'delivery_proof')`, [buyerFile, BUYER]);
      await q(`SELECT run_auto_release()`);
      expect(await releases(q, bare)).toBe(0);
      expect(await releases(q, buyerFile)).toBe(0);
      expect(await releases(q, tracked)).toBe(1);
      expect(await releases(q, proof)).toBe(1);
      expect(await q(`SELECT has_function_privilege('anon', 'public.run_auto_release()', 'execute') a`)).toEqual([{ a: false }]);
    });

    it("L1: a tracking value needs at least 6 letters or digits", async () => {
      const short = await deal(q, "delivered", { tracking: "x-1", shipped_at: new Date().toISOString() });
      await q(`SELECT run_auto_release()`);
      expect(await releases(q, short)).toBe(0);
    });

    it("L2: after a failed automatic release the next run retries with a new attempt key", async () => {
      const id = await deal(q, "delivered", { tracking: "TRK-555555", shipped_at: new Date().toISOString() });
      await q(`SELECT run_auto_release()`);
      await q(`UPDATE deal_transactions SET status='failed' WHERE deal_id=$1 AND kind='release'`, [id]);
      await q(`SELECT run_auto_release()`);
      const keys = (await q(`SELECT idempotency_key k, status FROM deal_transactions WHERE deal_id=$1 AND kind='release' ORDER BY created_at`, [id])).map((r: any) => `${String(r.k).replace(/^DL-[^-]+-[^-]+-/, "")}:${r.status}`);
      expect(keys).toEqual(["RELEASE-AUTO:failed", "RELEASE-AUTO-2:processing"]);
    });

    it("L9: a frozen deal cannot be released by the buyer, re-checked under the lock", async () => {
      const id = await deal(q, "held");
      await q(`UPDATE deals SET frozen = true WHERE id=$1`, [id]);
      await expect(buyerRelease(q, id)).rejects.toThrow(/on hold by Insight/);
      expect(await releases(q, id)).toBe(0);
    });
  });
}

suite("0038 money races (PGlite, real migration)", async () => {
  const db = new PGlite();
  await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;");
  return { q: async (text, params = []) => (params.length ? (await db.query(text, params)).rows : (await db.exec(text)).at(-1)?.rows ?? []) as any[], close: () => db.close(), concurrent: false };
});

const url = process.env["RELEASE_RACE_DATABASE_URL"] ?? process.env["CANCEL_RACE_DATABASE_URL"];
if (!url) describe.skip("0038 money races (real PostgreSQL sessions): set RELEASE_RACE_DATABASE_URL", () => { it("skipped", () => {}); });
else suite("0038 money races (real PostgreSQL sessions)", async () => {
  if (!url || !/^postgres(?:ql)?:\/\/[^@]+@(?:localhost|127\.0\.0\.1)/.test(url)) throw new Error("Only a disposable localhost test database is allowed.");
  const sql = postgres(url, { max: 8, onnotice: () => {} });
  await sql.unsafe("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;");
  await sql.unsafe("DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$; DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$; DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$;");
  return { q: (text, params = []) => sql.unsafe(text, params as any[]) as any, close: () => sql.end(), concurrent: true };
});
