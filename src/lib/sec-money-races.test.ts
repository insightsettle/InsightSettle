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
  CREATE FUNCTION public.create_auction_release(_deal uuid) RETURNS void LANGUAGE sql AS $$ SELECT NULL::void $$;
  -- 0051 (PR #3) compliance helpers, as stubs: holds are tested in compliance-migrations.test.ts.
  CREATE TABLE public.sec_test_holds (deal_id uuid PRIMARY KEY, refund_frozen boolean DEFAULT false, auto_blocked boolean DEFAULT false);
  CREATE FUNCTION public.aml_refund_frozen(_deal uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT coalesce((SELECT refund_frozen FROM public.sec_test_holds WHERE deal_id = _deal), false) $$;
  CREATE FUNCTION public.aml_deal_auto_release_blocked(_deal uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT coalesce((SELECT auto_blocked FROM public.sec_test_holds WHERE deal_id = _deal), false) $$;
  CREATE FUNCTION public.aml_cancel_pending_deal(_deal uuid, _actor uuid, _refund_key text, _note text) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;`;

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
      await q(`SELECT aml_cancel_pending_deal($1, $2, 'REF-CANCEL', 'n', false)`, [id, BUYER]);
      expect((await q(`SELECT status FROM deals WHERE id=$1`, [id]))[0].status).toBe("cancelled");
      await expect(q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency) VALUES ($1, 'funding', 'processing', 1030, 'SAR')`, [id]))
        .rejects.toThrow(/no longer open for payment/);
    });

    it("F-11: a payment being confirmed blocks the cancellation; a confirmed one is refunded in full", async () => {
      const id = await deal(q, "pending_funding");
      await q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency) VALUES ($1, 'funding', 'processing', 1030, 'SAR')`, [id]);
      await expect(q(`SELECT aml_cancel_pending_deal($1, $2, 'REF-CANCEL', 'n', false)`, [id, BUYER])).rejects.toThrow(/Funding in progress/);
      expect((await q(`SELECT status FROM deals WHERE id=$1`, [id]))[0].status).toBe("pending_funding");
      await q(`UPDATE deal_transactions SET status='succeeded' WHERE deal_id=$1`, [id]);
      await expect(q(`SELECT aml_cancel_pending_deal($1, $2, 'REF-CANCEL', 'n', true)`, [id, BUYER])).rejects.toThrow(/recorded payment/);
      const r = (await q(`SELECT aml_cancel_pending_deal($1, $2, 'REF-CANCEL', 'n', false) AS r`, [id, BUYER]))[0].r;
      expect(r.refund_id).toBeTruthy();
      expect((await q(`SELECT kind, amount::float8 a FROM deal_transactions WHERE id=$1`, [r.refund_id]))[0]).toEqual({ kind: "refund", a: 1030 });
    });

    it("F-11: cancel and funding fired at once (20 rounds): never a funding on a cancelled deal without a refund", async () => {
      for (let i = 0; i < 20; i++) {
        const id = await deal(q, "pending_funding");
        await Promise.allSettled([
          q(`SELECT aml_cancel_pending_deal($1, $2, 'REF-CANCEL', 'n', false)`, [id, BUYER]),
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

    it("consolidated cancel: a confirmed compliance match freezes the refund and leaves the deal unchanged", async () => {
      const id = await deal(q, "pending_funding");
      await q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency) VALUES ($1, 'funding', 'succeeded', 1030, 'SAR')`, [id]);
      await q(`INSERT INTO sec_test_holds(deal_id, refund_frozen) VALUES ($1, true)`, [id]);
      const r = (await q(`SELECT aml_cancel_pending_deal($1, $2, 'REF-CANCEL', 'n') AS r`, [id, BUYER]))[0].r; // 4-arg call (PR #3 callers)
      expect(r).toEqual({ status: "refund_frozen" });
      expect((await q(`SELECT status FROM deals WHERE id=$1`, [id]))[0].status).toBe("pending_funding");
      expect((await q(`SELECT count(*)::int n FROM deal_transactions WHERE deal_id=$1 AND kind='refund'`, [id]))[0].n).toBe(0);
      expect((await q(`SELECT count(*)::int n FROM pg_proc WHERE proname IN ('aml_cancel_pending_deal', 'cancel_unfunded_deal')`))[0].n).toBe(1);
    });

    it("compliance: auto-release skips a blocked deal and still releases the others", async () => {
      const blocked = await deal(q, "delivered", { tracking: "TRK-777777", shipped_at: new Date().toISOString() });
      const other = await deal(q, "delivered", { tracking: "TRK-888888", shipped_at: new Date().toISOString() });
      await q(`INSERT INTO sec_test_holds(deal_id, auto_blocked) VALUES ($1, true)`, [blocked]);
      await q(`SELECT run_auto_release()`);
      expect(await releases(q, blocked)).toBe(0);
      expect(await releases(q, other)).toBe(1);
    });

    it("R4-Lb2: a payment confirmed between the two settle statements never revives a cancelled deal or allows a release", async () => {
      const id = await deal(q, "pending_funding");
      const fund = crypto.randomUUID();
      await q(`INSERT INTO deal_transactions(id, deal_id, kind, status, amount, fee, currency, provider, idempotency_key) VALUES ($1, $2, 'funding', 'processing', 103, 3, 'SAR', 'manual', 'Q4-F5')`, [fund, id]);
      // settle statement 1
      await q(`UPDATE deal_transactions SET status='succeeded' WHERE id=$1 AND status IN ('pending','processing')`, [fund]);
      // a party cancels now: cancelled + full refund
      const r = (await q(`SELECT aml_cancel_pending_deal($1, $2, 'K422', 'n') AS r`, [id, BUYER]))[0].r;
      expect(r.status).toBe("cancelled");
      expect(r.refund_ids).toHaveLength(1);
      // settle statement 2 as the old code ran it (unconditional): refused by the terminal-status trigger
      await expect(q(`UPDATE deals SET status='held' WHERE id=$1`, [id])).rejects.toThrow(/final/);
      // the guarded form the code now uses changes nothing
      expect(await q(`UPDATE deals SET status='held' WHERE id=$1 AND status='pending_funding' RETURNING id`, [id])).toEqual([]);
      // a buyer release (RPC or direct insert) is refused while the refund covers the funding
      await expect(buyerRelease(q, id)).rejects.toThrow(/only be released while/);
      await expect(q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency, created_by) VALUES ($1, 'release', 'processing', 100, 'SAR', $2)`, [id, BUYER]))
        .rejects.toThrow(/no release is possible|refund is recorded/);
      expect(await releases(q, id)).toBe(0);
    });

    it("cancelled and refunded deals are final, from anyone", async () => {
      for (const status of ["cancelled", "refunded"]) {
        const id = await deal(q, status);
        await expect(q(`UPDATE deals SET status='held' WHERE id=$1`, [id])).rejects.toThrow(/final/);
        await q(`UPDATE deals SET shipping_tracking='x' WHERE id=$1`, [id]); // other columns may still change
      }
      const held = await deal(q, "held");
      await q(`UPDATE deals SET status='refunded' WHERE id=$1`, [held]); // into a terminal status is fine
    });

    it("release vs refund: a refund blocks a whole-deal release, except the release of the same dispute decision", async () => {
      const id = await deal(q, "held");
      await q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency, idempotency_key) VALUES ($1, 'refund', 'processing', 300, 'SAR', 'DL-X-REFUND-abcdef12')`, [id]);
      await q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency, idempotency_key, release_part) VALUES ($1, 'release', 'processing', 700, 'SAR', 'DL-X-RELEASE-abcdef12', 'dispute')`, [id]);
      const other = await deal(q, "held");
      await q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency, idempotency_key) VALUES ($1, 'refund', 'processing', 300, 'SAR', 'DL-Y-REFUND-abcdef12')`, [other]);
      await expect(q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency, idempotency_key, release_part) VALUES ($1, 'release', 'processing', 700, 'SAR', 'DL-Y-RELEASE-99999999', 'dispute')`, [other]))
        .rejects.toThrow(/refund is recorded/);
      await expect(buyerRelease(q, other)).rejects.toThrow(/refund is recorded/);
      // A failed refund does not block; milestone and retention releases are not affected.
      await q(`UPDATE deal_transactions SET status='failed' WHERE deal_id=$1 AND kind='refund'`, [other]);
      expect((await buyerRelease(q, other)).replayed).toBe(false);
    });

    it("QA final L2: no automatic release on a frozen deal, from any job; people's releases are unaffected", async () => {
      const id = await deal(q, "held");
      await q(`UPDATE deals SET frozen = true WHERE id=$1`, [id]);
      // milestone auto-release / retention job / auto-release run: no actor
      await expect(q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency, milestone_id, release_part) VALUES ($1, 'release', 'processing', 10, 'SAR', $2, 'milestone')`, [id, crypto.randomUUID()]))
        .rejects.toThrow(/on hold by Insight/);
      await expect(q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency, release_part) VALUES ($1, 'release', 'processing', 10, 'SAR', 'retention')`, [id]))
        .rejects.toThrow(/on hold by Insight/);
      // a staff decision (actor set) is not blocked by this guard
      await q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency, milestone_id, release_part, created_by) VALUES ($1, 'release', 'processing', 10, 'SAR', $2, 'milestone', $3)`, [id, crypto.randomUUID(), SELLER]);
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

suite("0054 money races (PGlite, real migration)", async () => {
  const db = new PGlite();
  await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;");
  return { q: async (text, params = []) => (params.length ? (await db.query(text, params)).rows : (await db.exec(text)).at(-1)?.rows ?? []) as any[], close: () => db.close(), concurrent: false };
});

const url = process.env["RELEASE_RACE_DATABASE_URL"] ?? process.env["CANCEL_RACE_DATABASE_URL"];
// QA round 4 two-session scenarios (c1, c2, c3), rebuilt from QA's recorded outputs, on independent PostgreSQL sessions.
const twoSession = (dbUrl: string) => describe("0054 two-session cancel vs funding (QA c1/c2/c3, real PostgreSQL)", () => {
  let sql: ReturnType<typeof postgres>;
  const q: Q = (text, params = []) => sql.unsafe(text, params as any[]) as any;
  beforeAll(async () => {
    sql = postgres(dbUrl, { max: 8, onnotice: () => {} });
    await sql.unsafe("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;");
    await sql.unsafe("DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$; DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$; DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$;");
    await sql.unsafe(SCHEMA);
    await sql.unsafe(MIGRATION());
  }, 30_000);
  afterAll(async () => { await sql?.end(); });
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it("c1: a funding confirmation held open while a party cancels: the cancel waits, then refunds; the deal stays cancelled", async () => {
    const id = await deal(q, "pending_funding"); const fund = crypto.randomUUID();
    await q(`INSERT INTO deal_transactions(id, deal_id, kind, status, amount, currency) VALUES ($1, $2, 'funding', 'processing', 1030, 'SAR')`, [fund, id]);
    const b = await sql.reserve();
    await b.unsafe("BEGIN");
    await b.unsafe(`UPDATE deal_transactions SET status='succeeded' WHERE id=$1`, [fund]);
    let settled = false;
    const cancel = q(`SELECT aml_cancel_pending_deal($1, $2, 'K-C1', 'n') AS r`, [id, BUYER]).then((r) => r[0].r, (e) => ({ error: String(e.message) })).finally(() => { settled = true; });
    await pause(300);
    expect(settled).toBe(false); // waits for the funding row lock
    await b.unsafe("COMMIT"); b.release();
    const r = await cancel;
    expect(r.status).toBe("cancelled");
    expect(r.refund_ids).toHaveLength(1);
    // settle statement 2 cannot revive it
    expect(await q(`UPDATE deals SET status='held' WHERE id=$1 AND status='pending_funding' RETURNING id`, [id])).toEqual([]);
    await expect(q(`UPDATE deals SET status='held' WHERE id=$1`, [id])).rejects.toThrow(/final/);
    await expect(buyerRelease(q, id)).rejects.toThrow(/only be released while/);
  });

  it("c2: a cancel held open while a funding is inserted: the insert waits, then is refused", async () => {
    const id = await deal(q, "pending_funding");
    const a = await sql.reserve();
    await a.unsafe("BEGIN");
    const r = (await a.unsafe(`SELECT aml_cancel_pending_deal($1, $2, 'K-C2', 'n') AS r`, [id, BUYER]))[0].r;
    expect(r).toMatchObject({ status: "cancelled", refund_ids: [] });
    let settled = false;
    const insert = q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency) VALUES ($1, 'funding', 'processing', 1030, 'SAR')`, [id])
      .then(() => "inserted", (e) => String(e.message)).finally(() => { settled = true; });
    await pause(300);
    expect(settled).toBe(false); // waits for the deal row lock
    await a.unsafe("COMMIT"); a.release();
    expect(await insert).toMatch(/no longer open for payment/);
    expect((await q(`SELECT count(*)::int n FROM deal_transactions WHERE deal_id=$1 AND kind='funding'`, [id]))[0].n).toBe(0);
  });

  it("QA final L2: a freeze committed while the auto-release run waits for the deal row wins", async () => {
    const id = await deal(q, "delivered", { tracking: "TRK-QA-777777", shipped_at: new Date().toISOString() });
    // Only this deal is due (other deals from earlier tests may still be delivered with evidence).
    await q(`UPDATE deals SET auto_release_at = NULL WHERE id <> $1`, [id]);
    const a = await sql.reserve();
    await a.unsafe("BEGIN");
    await a.unsafe(`UPDATE deals SET frozen = true WHERE id = $1`, [id]); // staff_operational_update('freeze') holds the row
    let settled = false;
    const run = q(`SELECT run_auto_release() AS n`).then((r) => r[0].n as number).finally(() => { settled = true; });
    await pause(300);
    expect(settled).toBe(false); // the run waits for the deal row lock
    await a.unsafe("COMMIT"); a.release();
    expect(await run).toBe(0);
    expect(await releases(q, id)).toBe(0);
  });

  it("c3: two cancels at once: one cancels with one refund, the other is refused", async () => {
    const id = await deal(q, "pending_funding");
    await q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency) VALUES ($1, 'funding', 'succeeded', 1030, 'SAR')`, [id]);
    const results = await Promise.allSettled([
      q(`SELECT aml_cancel_pending_deal($1, $2, 'K-C3', 'n') AS r`, [id, BUYER]),
      q(`SELECT aml_cancel_pending_deal($1, $2, 'K-C3', 'n') AS r`, [id, SELLER]),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(String((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason?.message)).toMatch(/no longer waiting for funding/);
    expect((await q(`SELECT count(*)::int n FROM deal_transactions WHERE deal_id=$1 AND kind='refund'`, [id]))[0].n).toBe(1);
  });
});

if (!url) describe.skip("0054 money races (real PostgreSQL sessions): set RELEASE_RACE_DATABASE_URL", () => { it("skipped", () => {}); });
else suite("0054 money races (real PostgreSQL sessions)", async () => {
  if (!url || !/^postgres(?:ql)?:\/\/[^@]+@(?:localhost|127\.0\.0\.1)/.test(url)) throw new Error("Only a disposable localhost test database is allowed.");
  const sql = postgres(url, { max: 8, onnotice: () => {} });
  await sql.unsafe("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;");
  await sql.unsafe("DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$; DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$; DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$;");
  return { q: (text, params = []) => sql.unsafe(text, params as any[]) as any, close: () => sql.end(), concurrent: true };
});

// Runs after the suite above in the same file (describe blocks run one after the other), on the same disposable database.
if (url) twoSession(url);
