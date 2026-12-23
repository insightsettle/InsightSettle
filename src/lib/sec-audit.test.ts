import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { actorHeaders, requestMetaFrom } from "./audit-actor.server";

/** Security review F-08 (attribution) and F-09 (append-only, PII masking, coverage). Real migration 0040 on PGlite. */
const MIGRATION = readFileSync(new URL("../../drizzle/migrations/0044_0056_sec_audit_integrity.sql", import.meta.url), "utf8");
const STAFF = "00000000-0000-0000-0000-0000000000a1", MEMBER = "00000000-0000-0000-0000-0000000000b2";
const SCHEMA = `
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  CREATE SCHEMA auth;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  CREATE FUNCTION public.demo_quiet() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT coalesce(current_setting('insight.demo_quiet', true), '') = 'on' $$;
  CREATE TABLE public.audit_logs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, action text, entity text, entity_id text,
    old_value jsonb, new_value jsonb, ip text, created_at timestamptz DEFAULT now());
  CREATE TABLE public.profiles (id uuid PRIMARY KEY, full_name text, id_number text);
  CREATE TABLE public.payout_accounts (user_id uuid PRIMARY KEY, iban text, verified boolean DEFAULT false);
  CREATE TABLE public.business_profiles (user_id uuid PRIMARY KEY, legal_name text, verification_status text);
  CREATE TABLE public.ledger_entries (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), transaction_id uuid, account text, debit numeric, credit numeric, currency text);
  CREATE TABLE public.tax_invoices (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), fee numeric);
  CREATE TABLE public.finance_records (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), kind text);
  INSERT INTO public.audit_logs(action, entity, entity_id, new_value) VALUES ('UPDATE', 'profiles', 'x', '{"id_number":"1234567890","full_name":"Old Row"}');
  CREATE FUNCTION public.write_audit_log() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
  CREATE TRIGGER audit_profiles AFTER INSERT OR UPDATE OR DELETE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.write_audit_log();
  CREATE TRIGGER audit_payout AFTER INSERT OR UPDATE ON public.payout_accounts FOR EACH ROW EXECUTE FUNCTION public.write_audit_log();`;

describe("0040 audit integrity (PGlite, real migration)", () => {
  let db: PGlite;
  const rows = async (sql: string) => (await db.query<any>(sql)).rows;
  const asService = async (headers: Record<string, string>, sql: string) => {
    await db.query(`SELECT set_config('request.jwt.claims', $1, false), set_config('request.headers', $2, false)`, [JSON.stringify({ role: "service_role" }), JSON.stringify(headers)]);
    try { return await db.exec(sql); } finally { await db.exec(`SELECT set_config('request.jwt.claims', '', false), set_config('request.headers', '', false)`); }
  };
  const asMember = async (uid: string, headers: Record<string, string>, sql: string) => {
    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claims', $2, false), set_config('request.headers', $3, false)`,
      [uid, JSON.stringify({ role: "authenticated", sub: uid }), JSON.stringify(headers)]);
    try { return await db.exec(sql); } finally { await db.exec(`SELECT set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claims', '', false), set_config('request.headers', '', false)`); }
  };
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(SCHEMA);
    await db.exec(MIGRATION);
    await db.exec(MIGRATION); // idempotent
  }, 30_000);
  afterAll(async () => { await db.close(); });

  it("F-09: existing audit copies are redacted to the last 4 digits", async () => {
    const v = (await rows(`SELECT new_value FROM audit_logs WHERE entity_id='x'`))[0].new_value;
    expect(v).toMatchObject({ id_number: "••••7890", full_name: "Old Row" });
    expect(v.id_number_hash).toMatch(/^[0-9a-f]{16}$/);
  });

  it("F-08: a server write carries the verified actor, IP and user agent from the service-role request", async () => {
    await asService({ "x-insight-actor": STAFF, "x-insight-ip": "203.0.113.7", "x-insight-ua": "Fictional Browser 1.0" },
      `INSERT INTO profiles(id, full_name, id_number) VALUES ('${MEMBER}', 'Fictional Member', '2000000099')`);
    const [r] = await rows(`SELECT user_id, actor_source, ip, user_agent, new_value FROM audit_logs WHERE entity='profiles' AND entity_id='${MEMBER}'`);
    expect(r).toMatchObject({ user_id: STAFF, actor_source: "server", ip: "203.0.113.7", user_agent: "Fictional Browser 1.0" });
    expect(r.new_value.id_number).toBe("••••0099");
  });

  it("F-08: a browser cannot claim another actor through the header", async () => {
    await asMember(MEMBER, { "x-insight-actor": STAFF, "x-forwarded-for": "198.51.100.4, 10.0.0.1", "user-agent": "Member UA" },
      `UPDATE profiles SET full_name='Fictional Member B' WHERE id='${MEMBER}'`);
    const [r] = await rows(`SELECT user_id, actor_source, ip, user_agent FROM audit_logs WHERE entity='profiles' AND action='UPDATE' AND entity_id='${MEMBER}'`);
    expect(r).toEqual({ user_id: MEMBER, actor_source: "jwt", ip: "198.51.100.4", user_agent: "Member UA" });
    // A request that is neither signed in nor the service role is recorded as system, never as the header's actor.
    await db.query(`SELECT set_config('request.headers', $1, false)`, [JSON.stringify({ "x-insight-actor": STAFF })]);
    await db.exec(`INSERT INTO audit_logs(action, entity, entity_id) VALUES ('TEST', 't', 'anon-claim')`);
    await db.exec(`SELECT set_config('request.headers', '', false)`);
    expect((await rows(`SELECT user_id, actor_source FROM audit_logs WHERE entity_id='anon-claim'`))[0]).toEqual({ user_id: null, actor_source: "system" });
  });

  it("F-09: IBANs are masked in audit copies of payout accounts", async () => {
    await db.exec(`INSERT INTO payout_accounts(user_id, iban) VALUES ('${MEMBER}', 'SA0380000000608010167519')`);
    const [r] = await rows(`SELECT new_value FROM audit_logs WHERE entity='payout_accounts'`);
    expect(r.new_value.iban).toBe("••••7519");
  });

  it("L4: dates of birth, registration and tax numbers are masked too; a keyed hash keeps changes detectable", async () => {
    await db.exec(`INSERT INTO audit_logs(action, entity, entity_id, old_value, new_value) VALUES ('UPDATE', 'business_profiles', 'l4',
      '{"registration_number":"CR-1010101010","tax_number":"300000000000003","date_of_birth":"1990-01-31","iban":"SA0380000000608010167519"}',
      '{"registration_number":"CR-1010101010","tax_number":"300000000000003","date_of_birth":"1990-01-31","iban":"SA4420000001234567897519"}')`);
    const [r] = await rows(`SELECT old_value o, new_value n FROM audit_logs WHERE entity_id='l4'`);
    expect(r.o).toMatchObject({ registration_number: "••••1010", tax_number: "••••0003", date_of_birth: "••••", iban: "••••7519" });
    expect(JSON.stringify(r)).not.toMatch(/1990|CR-1010101010|300000000000003|SA03800000/);
    // Same last 4 digits, different IBAN: the hashes differ, so the swap is visible; unchanged values hash the same.
    expect(r.o.iban).toBe(r.n.iban);
    expect(r.o.iban_hash).not.toBe(r.n.iban_hash);
    expect(r.o.tax_number_hash).toBe(r.n.tax_number_hash);
    expect(r.o.date_of_birth_hash).toMatch(/^[0-9a-f]{16}$/);
    // The pepper is not readable through the API.
    expect((await rows(`SELECT has_table_privilege('authenticated', 'public.sec_audit_secret', 'select') a`))[0].a).toBe(false);
  });

  it("F-09: audit, ledger, invoices and finance records are append-only", async () => {
    await db.exec(`INSERT INTO ledger_entries(account, debit, credit, currency) VALUES ('escrow_held', 1, 0, 'SAR'); INSERT INTO tax_invoices(fee) VALUES (1); INSERT INTO finance_records(kind) VALUES ('export');`);
    for (const t of ["audit_logs", "ledger_entries", "tax_invoices", "finance_records"]) {
      await expect(db.exec(`UPDATE ${t} SET id = id`)).rejects.toThrow(/append-only/);
      await expect(db.exec(`DELETE FROM ${t}`)).rejects.toThrow(/append-only/);
      await expect(db.exec(`TRUNCATE ${t} CASCADE`)).rejects.toThrow(/append-only/);
    }
    // New ledger and invoice rows are audited.
    expect((await rows(`SELECT count(*)::int n FROM audit_logs WHERE entity IN ('ledger_entries','tax_invoices')`))[0].n).toBe(2);
  });

  it("F-09: the staff demo reset may still clear ledger rows and invoices, never the audit trail", async () => {
    await db.exec(`BEGIN; SELECT set_config('insight.demo_reset', 'on', true); DELETE FROM ledger_entries; DELETE FROM tax_invoices; COMMIT;`);
    expect((await rows(`SELECT count(*)::int n FROM ledger_entries`))[0].n).toBe(0);
    await expect(db.exec(`BEGIN; SELECT set_config('insight.demo_reset', 'on', true); DELETE FROM audit_logs; COMMIT;`)).rejects.toThrow(/append-only/);
    await db.exec("ROLLBACK");
  });

  it("F-09: business profiles are now audited", async () => {
    await db.exec(`INSERT INTO business_profiles(user_id, legal_name) VALUES ('${MEMBER}', 'Fictional Trading')`);
    expect((await rows(`SELECT entity_id FROM audit_logs WHERE entity='business_profiles' AND action='INSERT'`))[0]).toEqual({ entity_id: MEMBER });
  });

  it("server helper: actor headers need a verified uuid; request meta takes the first forwarded hop", () => {
    expect(() => actorHeaders("not-a-uuid", { ip: null, ua: null })).toThrow();
    expect(actorHeaders(STAFF, { ip: "203.0.113.7", ua: null })).toEqual({ "x-insight-actor": STAFF, "x-insight-ip": "203.0.113.7" });
    expect(requestMetaFrom(new Headers({ "x-forwarded-for": "198.51.100.4, 10.0.0.1", "user-agent": "UA\u0007" }))).toEqual({ ip: "198.51.100.4", ua: "UA" });
    expect(requestMetaFrom(new Headers({ "x-forwarded-for": "<script>" })).ip).toBeNull();
  });
});
