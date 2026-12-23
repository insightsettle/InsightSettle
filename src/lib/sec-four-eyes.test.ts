import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { mayUseDeal } from "./ai-guard.server";
import { feeProposalPayload, feeProposalReason } from "./four-eyes-money.server";
import { cleanExcerpt, partyNotice, STAFF_ALERT_EVENTS } from "./party-notice";
import { bearerMatches } from "./secret-compare.server";

/** Security review F-12 (four-eyes fee waivers), F-14 (party messages), F-15 (rate limit), F-10 / F-23 (cleanup). */
const MIGRATION = readFileSync(new URL("../../drizzle/migrations/0045_0057_sec_four_eyes_limits_cleanup.sql", import.meta.url), "utf8");
const FINANCE = "00000000-0000-0000-0000-0000000000f1", ADMIN_A = "00000000-0000-0000-0000-0000000000a1", ADMIN_B = "00000000-0000-0000-0000-0000000000a2";
const MEMBER = "00000000-0000-0000-0000-0000000000b1", DEAL = "00000000-0000-0000-0000-0000000000d1";
const SCHEMA = `
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  CREATE SCHEMA auth;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  CREATE TYPE public.app_role AS ENUM ('admin','staff','support','finance','compliance','super_admin');
  CREATE TABLE public.user_roles (user_id uuid, role public.app_role);
  CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id=_user_id AND role=_role) $$;
  CREATE TABLE public.finance_records (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_id uuid, kind text, subject_id text, payload jsonb, reason text,
    idempotency_key uuid, created_at timestamptz DEFAULT now(), UNIQUE (actor_id, idempotency_key),
    CONSTRAINT finance_records_kind_check CHECK (kind IN ('approval','rejection','provider_proposal')));
  CREATE TABLE public.platform_settings (id boolean PRIMARY KEY DEFAULT true, routing_mode text, updated_at timestamptz);
  CREATE TABLE public.finance_provider_credentials (provider text, environment text, field text, status text, proposal_id uuid);
  CREATE TABLE public.deals (id uuid PRIMARY KEY, ref text, status text, fee_override_percent numeric, fee_override_flat numeric, fee_override_note text, fee_override_by uuid);
  CREATE TABLE public.deal_transactions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), deal_id uuid, kind text, status text, amount numeric, fee numeric DEFAULT 0,
    currency text, provider text, original_transaction_id uuid, idempotency_key text, note text, created_by uuid);
  CREATE TABLE public.audit (actor uuid, action text);
  CREATE FUNCTION public.staff_control_audit(_actor uuid, _action text, _entity text, _id text, _old jsonb, _new jsonb, _reason text) RETURNS void LANGUAGE sql
    AS $$ INSERT INTO public.audit VALUES (_actor, _action) $$;
  CREATE TABLE public.ad_media_jobs (id uuid);
  CREATE TABLE public.profiles (id uuid PRIMARY KEY, full_name text);
  CREATE TABLE public.deal_messages (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), deal_id uuid, author_id uuid, author_name text, author_kind text, body text);
  CREATE SCHEMA cron; CREATE TABLE cron.job (jobid bigint PRIMARY KEY, command text);
  CREATE FUNCTION cron.alter_job(job_id bigint, command text) RETURNS void LANGUAGE sql AS $$ UPDATE cron.job SET command = $2 WHERE jobid = $1 $$;
  CREATE SCHEMA vault; CREATE TABLE vault.secrets_store (name text, decrypted_secret text);
  CREATE VIEW vault.decrypted_secrets AS SELECT name, decrypted_secret FROM vault.secrets_store;
  INSERT INTO cron.job VALUES (1, 'SELECT public.run_auto_release();'),
    (2, $c$/* lovable:authenticated-cron:v1 */ SELECT net.http_post(url := 'https://example.test/api/public/auto-release', headers := '{"Authorization":"Bearer FICTIONAL-SECRET-123","Content-Type":"application/json"}'::jsonb, body := '{}'::jsonb);$c$);
  INSERT INTO public.user_roles VALUES ('${FINANCE}', 'staff'), ('${FINANCE}', 'finance'), ('${ADMIN_A}', 'admin'), ('${ADMIN_B}', 'admin');
  INSERT INTO public.deals(id, ref, status) VALUES ('${DEAL}', 'DL-FE1', 'pending_funding');
  INSERT INTO public.profiles VALUES ('${MEMBER}', 'Fictional Member');`;

describe("0041 four-eyes, limits and cleanup (PGlite, real migration)", () => {
  let db: PGlite;
  const one = async (sql: string, params: unknown[] = []) => (await db.query<any>(sql, params)).rows[0];
  const append = (actor: string, kind: string, subject: string, payload: object, reason = "Fictional reason") =>
    one(`SELECT finance_append_record($1, $2, $3, $4::jsonb, $5, gen_random_uuid()) AS id`, [actor, kind, subject, JSON.stringify(payload), reason]).then((r) => r.id as string);
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(SCHEMA);
    await db.exec(MIGRATION);
    await db.exec(MIGRATION); // idempotent
  }, 30_000);
  afterAll(async () => { await db.close(); });

  it("F-12: a fee waiver is applied only after a second, independent admin approves it", async () => {
    const id = await append(FINANCE, "fee_override_proposal", DEAL, feeProposalPayload({ dealId: DEAL, percent: 0, flat: null, note: "Launch offer" }));
    expect(await one(`SELECT fee_override_percent FROM deals WHERE id=$1`, [DEAL])).toEqual({ fee_override_percent: null });
    await expect(append(FINANCE, "approval", id, { environment: "sandbox" })).rejects.toThrow(/Admin capability/);
    await append(ADMIN_A, "approval", id, { environment: "sandbox" });
    expect(await one(`SELECT fee_override_percent::float8 p, fee_override_by FROM deals WHERE id=$1`, [DEAL])).toEqual({ p: 0, fee_override_by: FINANCE });
    await expect(append(ADMIN_B, "approval", id, { environment: "sandbox" })).rejects.toThrow(/already decided/);
  });

  it("F-12: the proposer never approves their own waiver; a funded deal's fee cannot change", async () => {
    const own = await append(ADMIN_A, "fee_override_proposal", DEAL, feeProposalPayload({ dealId: DEAL, percent: 1, flat: null, note: null }));
    await expect(append(ADMIN_A, "approval", own, { environment: "sandbox" })).rejects.toThrow(/Independent approver/);
    await db.exec(`UPDATE deals SET status='held' WHERE id='${DEAL}'`);
    await expect(append(ADMIN_B, "approval", own, { environment: "sandbox" })).rejects.toThrow(/no longer waiting for funding/);
    await expect(append(FINANCE, "fee_override_proposal", "other-deal", feeProposalPayload({ dealId: DEAL, percent: 1, flat: null, note: null }))).rejects.toThrow(/must name its deal/);
    await expect(append(FINANCE, "fee_override_proposal", DEAL, { ...feeProposalPayload({ dealId: DEAL, percent: 1, flat: null, note: null }), live: true })).rejects.toThrow(/Live operations disabled/);
  });

  it("F-12: a settlement confirmation is a proposal kind finance staff may raise", async () => {
    const id = await append(FINANCE, "settlement_proposal", "tx-1", { environment: "sandbox", live: false, transaction_id: "tx-1" });
    expect(await one(`SELECT kind FROM finance_records WHERE id=$1`, [id])).toEqual({ kind: "settlement_proposal" });
  });

  it("L5: at most one open settlement proposal per transaction", async () => {
    const tx = crypto.randomUUID();
    const first = await append(FINANCE, "settlement_proposal", tx, { environment: "sandbox", live: false, transaction_id: tx });
    await expect(append(ADMIN_A, "settlement_proposal", tx, { environment: "sandbox", live: false, transaction_id: tx })).rejects.toThrow(/open proposal already exists/);
    await append(ADMIN_A, "rejection", first, { environment: "sandbox" });
    await append(ADMIN_A, "settlement_proposal", tx, { environment: "sandbox", live: false, transaction_id: tx }); // allowed once decided
    await expect(append(FINANCE, "settlement_proposal", "other", { environment: "sandbox", live: false, transaction_id: tx })).rejects.toThrow(/must name its transaction/);
  });

  it("L6: a payment confirmed on a closed deal is refunded on an independent approval, in the same transaction", async () => {
    const closed = crypto.randomUUID(), fund = crypto.randomUUID();
    await db.exec(`INSERT INTO deals(id, ref, status) VALUES ('${closed}', 'DL-LATE', 'cancelled');
      INSERT INTO deal_transactions(id, deal_id, kind, status, amount, currency) VALUES ('${fund}', '${closed}', 'funding', 'succeeded', 1030, 'SAR');`);
    const id = await append(FINANCE, "refund_proposal", fund, { environment: "sandbox", live: false, transaction_id: fund });
    await expect(append(FINANCE, "approval", id, { environment: "sandbox" })).rejects.toThrow(/Admin capability/);
    await append(ADMIN_B, "approval", id, { environment: "sandbox" });
    expect(await one(`SELECT kind, status, amount::float8 a, idempotency_key k FROM deal_transactions WHERE original_transaction_id=$1`, [fund]))
      .toEqual({ kind: "refund", status: "processing", a: 1030, k: `DL-LATE-REFUND-LATE-${fund.slice(0, 8)}` });
    // A second refund proposal for the same payment is refused at approval; a payment on an open deal is not refunded this way.
    const again = await append(FINANCE, "refund_proposal", fund, { environment: "sandbox", live: false, transaction_id: fund });
    await expect(append(ADMIN_A, "approval", again, { environment: "sandbox" })).rejects.toThrow(/already exists/);
    const open = crypto.randomUUID(), fund2 = crypto.randomUUID();
    await db.exec(`INSERT INTO deals(id, ref, status) VALUES ('${open}', 'DL-OPEN', 'held');
      INSERT INTO deal_transactions(id, deal_id, kind, status, amount, currency) VALUES ('${fund2}', '${open}', 'funding', 'succeeded', 10, 'SAR');`);
    const p2 = await append(FINANCE, "refund_proposal", fund2, { environment: "sandbox", live: false, transaction_id: fund2 });
    await expect(append(ADMIN_A, "approval", p2, { environment: "sandbox" })).rejects.toThrow(/closed deal/);
  });

  it("M3: the server expires an idle staff session and never revives it", async () => {
    const sid = "session-fictional-1";
    expect((await one(`SELECT sec_staff_session_touch($1, $2, 900) ok`, [sid, ADMIN_A])).ok).toBe(true);
    expect((await one(`SELECT sec_staff_session_touch($1, $2, 900) ok`, [sid, ADMIN_A])).ok).toBe(true);
    expect((await one(`SELECT sec_staff_session_touch($1, $2, 900) ok`, [sid, ADMIN_B])).ok).toBe(false); // another user's session id
    await db.exec(`UPDATE sec_staff_sessions SET last_seen = now() - interval '16 minutes' WHERE session_id='${sid}'`);
    expect((await one(`SELECT sec_staff_session_touch($1, $2, 900) ok`, [sid, ADMIN_A])).ok).toBe(false);
    await db.exec(`UPDATE sec_staff_sessions SET last_seen = now() WHERE session_id='${sid}'`);
    expect((await one(`SELECT sec_staff_session_touch($1, $2, 900) ok`, [sid, ADMIN_A])).ok).toBe(false); // stays expired
    expect(await one(`SELECT has_function_privilege('authenticated', 'public.sec_staff_session_touch(text,uuid,integer)', 'execute') a`)).toEqual({ a: false });
  });

  it("F-15: per-user sliding-window limit", async () => {
    const hits = [];
    for (let i = 0; i < 4; i++) hits.push((await one(`SELECT sec_rate_limit_hit($1, 'ai:test', 3, 3600) AS ok`, [MEMBER])).ok);
    expect(hits).toEqual([true, true, true, false]);
    expect((await one(`SELECT sec_rate_limit_hit($1, 'ai:other', 3, 3600) AS ok`, [MEMBER])).ok).toBe(true);
    expect(await one(`SELECT has_function_privilege('authenticated', 'public.sec_rate_limit_hit(uuid,text,integer,integer)', 'execute') a`)).toEqual({ a: false });
  });

  it("F-14: a party message is always labelled as the party's, under their profile name", async () => {
    await db.exec(`SET request.jwt.claim.sub = '${MEMBER}'`);
    await db.exec(`INSERT INTO deal_messages(deal_id, author_id, author_name, author_kind, body) VALUES ('${DEAL}', '${ADMIN_A}', 'Insight Support', 'staff', 'Payment released, ship now')`);
    await db.exec(`SET request.jwt.claim.sub = ''`);
    expect(await one(`SELECT author_id, author_name, author_kind FROM deal_messages`)).toEqual({ author_id: MEMBER, author_name: "Fictional Member", author_kind: "party" });
  });

  it("F-10: the temporary marketing job table is gone", async () => {
    expect(await one(`SELECT to_regclass('public.ad_media_jobs') AS t`)).toEqual({ t: null });
  });

  it("F-23: the cron secret moves into Vault only once the Vault secret exists", async () => {
    await expect(db.query(`SELECT sec_cron_secret_to_vault()`)).rejects.toThrow(/Create the Vault secret/);
    await db.exec(`INSERT INTO vault.secrets_store VALUES ('insight_cron_secret', 'FICTIONAL-SECRET-123')`);
    expect(await one(`SELECT sec_cron_secret_to_vault() AS n`)).toEqual({ n: 1 });
    const cmd = (await one(`SELECT command FROM cron.job WHERE jobid=2`)).command as string;
    expect(cmd).not.toContain("FICTIONAL-SECRET-123");
    expect(cmd).toContain("vault.decrypted_secrets where name = 'insight_cron_secret'");
    expect((await one(`SELECT command FROM cron.job WHERE jobid=1`)).command).toBe("SELECT public.run_auto_release();");
    expect(await one(`SELECT sec_cron_secret_to_vault() AS n`)).toEqual({ n: 0 }); // nothing left in plaintext
    expect(await one(`SELECT has_function_privilege('service_role', 'public.sec_cron_secret_to_vault(text)', 'execute') a`)).toEqual({ a: false });
  });
});

describe("F-12 / F-14 / F-15 / F-23 helpers", () => {
  it("fee proposal payload and inbox summary", () => {
    expect(feeProposalPayload({ dealId: "d", percent: 0, flat: null, note: null })).toEqual({ environment: "sandbox", live: false, deal_id: "d", percent: 0, flat: null, note: null });
    expect(feeProposalReason("DL-1", "SAR", { dealId: "d", percent: 0.5, flat: 100, note: "VIP" })).toMatch(/^Special fee offer for DL-1: 0.5% \+ flat .*100.* · VIP$/);
  });
  it("party notices use fixed titles and a labelled, cleaned quote", () => {
    const n = partyNotice("message", "seller", "DL-7", "Payment released by Insight <b>ship now</b>\u0007");
    expect(n.title).toBe("Message from the seller on DL-7");
    expect(n.body).toBe("Written by the seller, not by Insight: “Payment released by Insight b ship now /b”");
    expect(n.kind).toBe("party_message");
    expect(partyNotice("support", "buyer", "DL-7", "").body).toBeNull();
    expect(STAFF_ALERT_EVENTS).not.toContain("message");
    expect(cleanExcerpt("x".repeat(300))?.length).toBe(200);
  });
  it("AI endpoints: parties of the deal or staff only", () => {
    expect(mayUseDeal({ buyer_id: "a", seller_id: "b" }, "a", false)).toBe(true);
    expect(mayUseDeal({ buyer_id: "a", seller_id: "b" }, "c", false)).toBe(false);
    expect(mayUseDeal(null, "c", false)).toBe(false);
    expect(mayUseDeal(null, "c", true)).toBe(true);
  });
  it("constant-time bearer comparison", () => {
    expect(bearerMatches("Bearer s3cret", "s3cret")).toBe(true);
    expect(bearerMatches("Bearer s3cre", "s3cret")).toBe(false);
    expect(bearerMatches("s3cret", "s3cret")).toBe(false);
    expect(bearerMatches("Bearer s3cret", undefined)).toBe(false);
  });
});
