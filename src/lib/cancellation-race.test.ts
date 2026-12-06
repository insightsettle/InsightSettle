import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * QA #1 (critical): a cancellation approval and a buyer release must never both move the held amount.
 * The real migrations 0047 + 0048 run on PGlite (sequential orders, CI) and, when CANCEL_RACE_DATABASE_URL points to a
 * disposable LOCAL PostgreSQL, on independent concurrent sessions.
 */
const file = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
const AUTO_RELEASE = (() => {
  const src = file("../../supabase/migrations/20260928122002_ce0005a5-0f6b-40a2-8162-7583803a9448.sql");
  const start = src.indexOf("CREATE OR REPLACE FUNCTION public.run_auto_release()");
  return src.slice(start, src.indexOf("END; $$;", start) + "END; $$;".length);
})();
const SCHEMA = `
  CREATE TABLE public.deals (id uuid PRIMARY KEY, ref text NOT NULL, status text NOT NULL, deal_type text DEFAULT 'goods', amount numeric, currency text,
    buyer_id uuid, seller_id uuid, shipped_at timestamptz, shipping_status text, refunded_amount numeric DEFAULT 0, cancelled_at timestamptz,
    auto_release_enabled boolean DEFAULT true, frozen boolean DEFAULT false, auto_release_at timestamptz);
  CREATE TABLE public.deal_transactions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), deal_id uuid NOT NULL REFERENCES public.deals(id), kind text NOT NULL,
    status text NOT NULL, amount numeric NOT NULL, fee numeric NOT NULL DEFAULT 0, currency text, provider text, original_transaction_id uuid,
    idempotency_key text, note text, created_by uuid, milestone_id uuid);
  CREATE TABLE public.disputes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), deal_id uuid, status text);
  CREATE TABLE public.notifications (user_id uuid, deal_id uuid, kind text, title text, body text);
  CREATE TABLE public.deal_events (deal_id uuid, title text, note text);
  ${AUTO_RELEASE}`;
const MIGRATIONS = () => [file("../../drizzle/migrations/0047_cancellation_reviews.sql"), file("../../drizzle/migrations/0048_cancellation_release_guard.sql")];

const A = "00000000-0000-0000-0000-0000000000a1", B = "00000000-0000-0000-0000-0000000000b2", BUYER = "00000000-0000-0000-0000-0000000000c3";
let n = 0;
const uuid = (_label: string) => crypto.randomUUID();

type Q = (text: string, params?: unknown[]) => Promise<any[]>;
/** A held SAR 100,000 deal, funded, with a cancellation proposed by admin A (proposal version 1). */
async function heldDealWithProposal(q: Q, status: "proposed" | "requested" = "proposed") {
  const deal = uuid("deal"), fund = uuid("funding"), req = uuid("request"); n += 1;
  await q(`INSERT INTO deals(id, ref, status, amount, currency, buyer_id) VALUES ($1, $2, 'held', 100000, 'SAR', $3)`, [deal, `DL-${n}`, BUYER]);
  await q(`INSERT INTO deal_transactions(id, deal_id, kind, status, amount, currency) VALUES ($1, $2, 'funding', 'succeeded', 103450, 'SAR')`, [fund, deal]);
  await q(`INSERT INTO cancellation_requests(id, deal_id, requested_by, requester_side, reason, status, proposed_by, proposed_at, proposed_note, proposal_version)
    VALUES ($1, $2, $3, 'buyer', 'Changed plans (fictional)', $4, $5, now(), 'Not shipped', $6)`, [req, deal, BUYER, status, status === "proposed" ? A : null, status === "proposed" ? 1 : 0]);
  return { deal, fund, req };
}
const approve = (q: Q, x: { req: string; fund: string }, actor = B, version = 1) =>
  q(`SELECT apply_cancellation_refund($1, $2, $3, 'Not shipped', 'retained', $4, 100000, 'SAR', $5, NULL, NULL, NULL, NULL, 'Cancellation review') AS r`,
    [x.req, actor, version, x.fund, `REFUND-CANCEL-${x.req.slice(0, 8)}`]);
const release = (q: Q, deal: string, status = "processing") =>
  q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency, provider) VALUES ($1, 'release', $2, 100000, 'SAR', 'manual') RETURNING id`, [deal, status]);
async function escrowOut(q: Q, deal: string) {
  return (await q(`SELECT kind, count(*)::int AS n FROM deal_transactions WHERE deal_id=$1 AND kind IN ('release','refund') AND status IN ('pending','processing','succeeded') GROUP BY kind ORDER BY kind`, [deal]))
    .map((r) => `${r.kind}:${r.n}`);
}

describe("0048 cancellation release guard (PGlite, real migrations)", () => {
  let db: PGlite;
  const q: Q = async (text, params = []) => (await db.query(text, params)).rows as any[];
  beforeAll(async () => {
    db = new PGlite();
    await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;");
    await db.exec(SCHEMA);
    for (const m of [...MIGRATIONS(), ...MIGRATIONS()]) await db.exec(m); // applied twice: idempotent
  }, 30_000);
  afterAll(async () => { await db.close(); });

  it("approve first: the deal is refunded and a later buyer release is refused", async () => {
    const x = await heldDealWithProposal(q);
    await approve(q, x);
    expect((await q(`SELECT status, refunded_amount::float8 r FROM deals WHERE id=$1`, [x.deal]))[0]).toEqual({ status: "refunded", r: 100000 });
    await expect(release(q, x.deal)).rejects.toThrow(/cancellation request/);
    expect(await escrowOut(q, x.deal)).toEqual(["refund:1"]);
  });

  it("release first (processing): the approval is refused, nothing changes", async () => {
    const x = await heldDealWithProposal(q, "requested");
    await q(`UPDATE cancellation_requests SET status='rejected' WHERE id=$1`, [x.req]); // a request no longer open does not block release
    await release(q, x.deal);
    await q(`UPDATE cancellation_requests SET status='proposed', proposed_by=$2, proposal_version=1 WHERE id=$1`, [x.req, A]);
    await expect(approve(q, x)).rejects.toThrow(/release, payout or refund already exists/);
    expect((await q(`SELECT status FROM deals WHERE id=$1`, [x.deal]))[0].status).toBe("held");
    expect((await q(`SELECT status FROM cancellation_requests WHERE id=$1`, [x.req]))[0].status).toBe("proposed");
    expect(await escrowOut(q, x.deal)).toEqual(["release:1"]);
  });

  it("a pending release (live provider) also blocks the approval", async () => {
    const x = await heldDealWithProposal(q, "requested");
    await q(`UPDATE cancellation_requests SET status='rejected' WHERE id=$1`, [x.req]);
    await release(q, x.deal, "pending");
    await q(`UPDATE cancellation_requests SET status='proposed', proposed_by=$2, proposal_version=1 WHERE id=$1`, [x.req, A]);
    await expect(approve(q, x)).rejects.toThrow(/already exists/);
  });

  it("while a review is open (requested or proposed) the buyer cannot release", async () => {
    for (const status of ["requested", "proposed"] as const) {
      const x = await heldDealWithProposal(q, status);
      await expect(release(q, x.deal)).rejects.toThrow(/Release is paused while Insight reviews a cancellation request/);
    }
  });

  it("approval refuses a changed proposal, the proposer, and a deal that is no longer held", async () => {
    const x = await heldDealWithProposal(q);
    await expect(approve(q, x, B, 0)).rejects.toThrow(/proposal changed/);
    await expect(approve(q, x, A, 1)).rejects.toThrow(/second staff member/);
    await q(`UPDATE deals SET shipping_status='shipped' WHERE id=$1`, [x.deal]);
    await expect(approve(q, x)).rejects.toThrow(/no longer be cancelled/);
  });

  it("auto-release skips a deal under cancellation review and still releases the others", async () => {
    const x = await heldDealWithProposal(q, "requested");
    const other = uuid("deal");
    await q(`INSERT INTO deals(id, ref, status, amount, currency, auto_release_at) VALUES ($1, 'DL-OTHER', 'delivered', 5000, 'SAR', now() - interval '1 hour')`, [other]);
    await q(`UPDATE deals SET status='delivered', shipping_status='delivered', auto_release_at=now() - interval '1 hour' WHERE id=$1`, [x.deal]);
    expect((await q(`SELECT run_auto_release() AS n`))[0].n).toBe(1);
    expect(await escrowOut(q, x.deal)).toEqual([]);
    expect(await escrowOut(q, other)).toEqual(["release:1"]);
    const def = (await q(`SELECT pg_get_functiondef('public.run_auto_release()'::regprocedure) AS d`))[0].d as string;
    expect(def.match(/cancellation_requests/g)).toHaveLength(1); // patched once, even when 0048 runs twice
  });
});

// Real independent PostgreSQL sessions (PGlite serialises everything on one connection).
const url = process.env["CANCEL_RACE_DATABASE_URL"];
(url ? describe : describe.skip)("0048 concurrent release vs approval (real PostgreSQL sessions)", () => {
  let sql: ReturnType<typeof postgres>;
  const q: Q = (text, params = []) => sql.unsafe(text, params as any[]) as any;
  beforeAll(async () => {
    if (!url || !/^postgres(?:ql)?:\/\/[^@]+@(?:localhost|127\.0\.0\.1)/.test(url)) throw new Error("Only a disposable localhost test database is allowed.");
    sql = postgres(url, { max: 8, onnotice: () => {} });
    await sql.unsafe("DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;");
    await sql.unsafe("DO $$ BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object THEN NULL; END $$; DO $$ BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object THEN NULL; END $$; DO $$ BEGIN CREATE ROLE service_role; EXCEPTION WHEN duplicate_object THEN NULL; END $$;");
    await sql.unsafe(SCHEMA);
    for (const m of MIGRATIONS()) await sql.unsafe(m);
  }, 30_000);
  afterAll(async () => { await sql?.end(); });

  it("approval holding the deal lock: the concurrent release waits, then is refused", async () => {
    const x = await heldDealWithProposal(q);
    const c1 = await sql.reserve();
    await c1.unsafe("BEGIN");
    await c1.unsafe(`SELECT apply_cancellation_refund($1, $2, 1, 'n', 'retained', $3, 100000, 'SAR', $4, NULL, NULL, NULL, NULL, 'n')`, [x.req, B, x.fund, `K-${x.req}`]);
    let settled = false;
    const racing = release(q, x.deal).then(() => "released", (e) => String(e.message)).finally(() => { settled = true; });
    await new Promise((r) => setTimeout(r, 300));
    expect(settled).toBe(false); // blocked on the deal row lock
    await c1.unsafe("COMMIT"); c1.release();
    expect(await racing).toMatch(/cancellation request/);
    expect(await escrowOut(q, x.deal)).toEqual(["refund:1"]);
  });

  it("release holding the deal lock: the concurrent approval waits, then is refused", async () => {
    const x = await heldDealWithProposal(q, "requested");
    await q(`UPDATE cancellation_requests SET status='rejected' WHERE id=$1`, [x.req]);
    const c2 = await sql.reserve();
    await c2.unsafe("BEGIN");
    await c2.unsafe(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency) VALUES ($1, 'release', 'processing', 100000, 'SAR')`, [x.deal]);
    // A new review is proposed while the release is still uncommitted.
    await q(`INSERT INTO cancellation_requests(deal_id, requested_by, requester_side, reason, status, proposed_by, proposed_at, proposal_version) VALUES ($1, $2, 'buyer', 'Again', 'proposed', $3, now(), 1)`, [x.deal, BUYER, A]);
    const req2 = (await q(`SELECT id FROM cancellation_requests WHERE deal_id=$1 AND status='proposed'`, [x.deal]))[0].id;
    let settled = false;
    const racing = approve(q, { req: req2, fund: x.fund }).then(() => "approved", (e) => String(e.message)).finally(() => { settled = true; });
    await new Promise((r) => setTimeout(r, 300));
    expect(settled).toBe(false);
    await c2.unsafe("COMMIT"); c2.release();
    expect(await racing).toMatch(/already exists/);
    expect((await q(`SELECT status FROM deals WHERE id=$1`, [x.deal]))[0].status).toBe("held");
    expect(await escrowOut(q, x.deal)).toEqual(["release:1"]);
  });

  it("fired together 25 times: exactly one of release and approval wins, escrow is never paid out twice", async () => {
    for (let i = 0; i < 25; i++) {
      const x = await heldDealWithProposal(q);
      const results = await Promise.allSettled([approve(q, x), release(q, x.deal)]);
      expect(results.filter((r) => r.status === "fulfilled").length).toBeLessThanOrEqual(1);
      const out = await escrowOut(q, x.deal);
      expect(out.length).toBe(1);
    }
  }, 60_000);
});
