import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ownKycPath } from "./kyc.functions";

/**
 * Security review F-03 (KYB bypass), F-04 (identity locked after KYC), F-05 (legacy direct writes), F-21 (has_role
 * oracle), F-22 (broad grants). Runs the real migration 0039 on PGlite with Supabase-like roles and auth.uid().
 */
const MIGRATION = readFileSync(new URL("../../drizzle/migrations/0039_sec_identity_and_grants.sql", import.meta.url), "utf8");
const MEMBER = "00000000-0000-0000-0000-00000000000a", OTHER = "00000000-0000-0000-0000-00000000000b", ADMIN = "00000000-0000-0000-0000-00000000000c";
const SCHEMA = `
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  CREATE SCHEMA auth;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  GRANT USAGE ON SCHEMA auth TO anon, authenticated; GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated;
  CREATE TYPE public.app_role AS ENUM ('admin','staff','support','finance','compliance','super_admin');
  CREATE TABLE public.user_roles (user_id uuid, role public.app_role);
  CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public
    AS $$ SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id=_user_id AND role=_role) $$;
  CREATE TABLE public.profiles (id uuid PRIMARY KEY, full_name text, phone text, verification_status text DEFAULT 'pending', nationality text,
    date_of_birth date, id_type text, id_number text, address text, country text, account_type text DEFAULT 'individual',
    account_state text DEFAULT 'active', organises_auctions boolean DEFAULT false);
  CREATE TABLE public.business_profiles (user_id uuid PRIMARY KEY, legal_name text, registration_number text, country text, tax_number text,
    authorized_person text, verification_status text DEFAULT 'pending');
  CREATE TABLE public.payout_accounts (user_id uuid PRIMARY KEY, account_name text, bank_name text, iban text, country text, currency text, verified boolean DEFAULT false);
  CREATE TABLE public.deals (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), buyer_id uuid, seller_id uuid, created_by uuid, partner_id uuid);
  CREATE TABLE public.deal_term_versions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), deal_id uuid, created_by uuid);
  CREATE TABLE public.kyc_documents (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, doc_type text, file_path text, file_name text,
    status text DEFAULT 'pending', review_note text, reviewed_by uuid, reviewed_at timestamptz);
  CREATE TABLE public.auctions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organiser_id uuid, title text);
  CREATE FUNCTION public.validate_kyc_document() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
  CREATE TRIGGER validate_kyc_documents BEFORE INSERT OR UPDATE ON public.kyc_documents FOR EACH ROW EXECUTE FUNCTION public.validate_kyc_document();
  CREATE FUNCTION public.protect_business_verification() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
  CREATE TRIGGER protect_business_verification BEFORE INSERT OR UPDATE ON public.business_profiles FOR EACH ROW EXECUTE FUNCTION public.protect_business_verification();
  CREATE FUNCTION public.auction_is_verified_business(uid uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
  CREATE FUNCTION public.guard_auction_business() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
  CREATE TRIGGER guard_auction_business BEFORE INSERT OR UPDATE ON public.auctions FOR EACH ROW EXECUTE FUNCTION public.guard_auction_business();
  CREATE FUNCTION public.guard_auction_preference() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN
    IF NEW.organises_auctions AND (TG_OP='INSERT' OR NEW.organises_auctions IS DISTINCT FROM OLD.organises_auctions) AND NOT public.auction_is_verified_business(NEW.id)
    THEN RAISE EXCEPTION 'Organisers require a verified business account'; END IF; RETURN NEW; END $$;
  CREATE TRIGGER guard_auction_preference BEFORE INSERT OR UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.guard_auction_preference();
  CREATE FUNCTION public.auction_require_beneficiary(uid uuid, cur text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN END $$;
  ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
  CREATE POLICY profiles_select ON public.profiles FOR SELECT TO authenticated USING (true);
  CREATE POLICY profiles_update_own ON public.profiles FOR UPDATE TO authenticated USING (auth.uid() = id) WITH CHECK (auth.uid() = id);
  ALTER TABLE public.business_profiles ENABLE ROW LEVEL SECURITY;
  CREATE POLICY bp_all ON public.business_profiles FOR ALL TO authenticated USING (true) WITH CHECK (true);
  ALTER TABLE public.payout_accounts ENABLE ROW LEVEL SECURITY;
  CREATE POLICY pa_all ON public.payout_accounts FOR ALL TO authenticated USING (true) WITH CHECK (true);
  ALTER TABLE public.auctions ENABLE ROW LEVEL SECURITY;
  CREATE POLICY auctions_organiser ON public.auctions FOR ALL TO authenticated USING (organiser_id = auth.uid()) WITH CHECK (organiser_id = auth.uid());
  ALTER TABLE public.deals ENABLE ROW LEVEL SECURITY;
  CREATE POLICY deals_insert_party ON public.deals FOR INSERT TO authenticated WITH CHECK (auth.uid() = created_by);
  ALTER TABLE public.kyc_documents ENABLE ROW LEVEL SECURITY;
  CREATE POLICY kyc_documents_insert_own ON public.kyc_documents FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);
  GRANT USAGE ON SCHEMA public TO anon, authenticated;
  GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role;
  INSERT INTO public.user_roles VALUES ('${ADMIN}', 'admin');
  INSERT INTO public.profiles (id, full_name, id_number, verification_status, country) VALUES ('${MEMBER}', 'Fictional Member', '1000000001', 'verified', 'SA'),
    ('${OTHER}', 'Other Member', '1000000002', 'pending', 'BH'), ('${ADMIN}', 'Fictional Admin', null, 'verified', 'SA');`;

describe("0039 identity and grants (PGlite, real migration)", () => {
  let db: PGlite;
  /** Runs SQL as a signed-in member (role authenticated with the given auth.uid()), then returns to the server role. */
  const as = async (uid: string | null, sql: string) => {
    await db.exec(uid ? `SET request.jwt.claim.sub = '${uid}'; SET ROLE authenticated;` : `SET request.jwt.claim.sub = ''; SET ROLE anon;`);
    try { return await db.query(sql); } finally { await db.exec("RESET ROLE; SET request.jwt.claim.sub = '';"); }
  };
  const one = async (sql: string) => (await db.query<any>(sql)).rows[0];
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(SCHEMA);
    await db.exec(MIGRATION);
    await db.exec(MIGRATION); // idempotent
  }, 30_000);
  afterAll(async () => { await db.close(); });

  it("F-03: a member cannot make themselves a business, verified or active", async () => {
    await expect(as(MEMBER, `UPDATE profiles SET account_type='business' WHERE id='${MEMBER}'`)).rejects.toThrow(/permission denied|account type/i);
    await expect(as(MEMBER, `UPDATE profiles SET verification_status='verified' WHERE id='${OTHER}'`)).rejects.toThrow(/permission denied|Only Insight/);
    await expect(as(OTHER, `UPDATE profiles SET verification_status='verified' WHERE id='${OTHER}'`)).rejects.toThrow(/permission denied|Only Insight/);
    expect(await one(`SELECT account_type FROM profiles WHERE id='${MEMBER}'`)).toEqual({ account_type: "individual" });
  });

  it("F-03: verified KYC alone is not a verified business; an approved business verification is", async () => {
    expect((await one(`SELECT auction_is_verified_business('${MEMBER}') v`)).v).toBe(false);
    await expect(as(MEMBER, `INSERT INTO auctions(organiser_id, title) VALUES ('${MEMBER}', 'Fictional sale')`)).rejects.toThrow(/verified business/);
    await expect(as(MEMBER, `UPDATE profiles SET organises_auctions=true WHERE id='${MEMBER}'`)).rejects.toThrow(/verified business/);
    // A member's own business row starts pending and cannot be self-approved.
    await as(MEMBER, `INSERT INTO business_profiles(user_id, legal_name, registration_number, verification_status) VALUES ('${MEMBER}', 'Fictional Trading', 'CR-1', 'verified')`);
    expect(await one(`SELECT verification_status FROM business_profiles WHERE user_id='${MEMBER}'`)).toEqual({ verification_status: "pending" });
    await expect(as(MEMBER, `UPDATE business_profiles SET verification_status='verified' WHERE user_id='${MEMBER}'`)).rejects.toThrow(/Only Insight staff/);
    // Staff approval (server) makes it a verified business; auctions and the preference are then allowed.
    await db.exec(`UPDATE business_profiles SET verification_status='verified' WHERE user_id='${MEMBER}'; UPDATE profiles SET account_type='business' WHERE id='${MEMBER}';`);
    expect((await one(`SELECT auction_is_verified_business('${MEMBER}') v`)).v).toBe(true);
    await as(MEMBER, `UPDATE profiles SET organises_auctions=true WHERE id='${MEMBER}'`);
    await as(MEMBER, `INSERT INTO auctions(organiser_id, title) VALUES ('${MEMBER}', 'Fictional sale')`);
    // Another member cannot use the function as an oracle about someone else.
    expect((await as(OTHER, `SELECT auction_is_verified_business('${MEMBER}') v`)).rows[0]).toEqual({ v: false });
  });

  it("F-03: even an admin cannot verify their own business from the browser", async () => {
    await db.exec(`INSERT INTO business_profiles(user_id, legal_name, registration_number) VALUES ('${ADMIN}', 'Admin Co (fictional)', 'CR-9')`);
    await expect(as(ADMIN, `UPDATE business_profiles SET verification_status='verified' WHERE user_id='${ADMIN}'`)).rejects.toThrow(/Only Insight staff/);
  });

  it("F-04: identity fields are locked once verified; the phone can still change", async () => {
    await expect(as(MEMBER, `UPDATE profiles SET full_name='Someone Else' WHERE id='${MEMBER}'`)).rejects.toThrow(/locked/);
    await expect(as(MEMBER, `UPDATE profiles SET id_number='9999999999' WHERE id='${MEMBER}'`)).rejects.toThrow(/locked/);
    await expect(as(MEMBER, `UPDATE profiles SET country='BH' WHERE id='${MEMBER}'`)).rejects.toThrow(/locked/);
    await as(MEMBER, `UPDATE profiles SET phone='+966500000001' WHERE id='${MEMBER}'`);
    // While pending (after a re-verification request, done by the server), the member can edit them again.
    await as(OTHER, `UPDATE profiles SET full_name='Other Member Corrected', id_number='1000000003' WHERE id='${OTHER}'`);
    expect(await one(`SELECT full_name FROM profiles WHERE id='${OTHER}'`)).toEqual({ full_name: "Other Member Corrected" });
  });

  it("F-04: a member's own profile insert cannot start verified or business", async () => {
    const fresh = "00000000-0000-0000-0000-00000000000d";
    await db.exec(`GRANT INSERT ON profiles TO authenticated; CREATE POLICY profiles_insert_own ON profiles FOR INSERT TO authenticated WITH CHECK (auth.uid() = id);`);
    await as(fresh, `INSERT INTO profiles(id, full_name, verification_status, account_type) VALUES ('${fresh}', 'New', 'verified', 'business')`);
    expect(await one(`SELECT verification_status, account_type FROM profiles WHERE id='${fresh}'`)).toEqual({ verification_status: "pending", account_type: "individual" });
  });

  it("F-05: members can no longer insert deals, term versions or KYC records directly", async () => {
    await expect(as(MEMBER, `INSERT INTO deals(buyer_id, created_by) VALUES ('${MEMBER}', '${MEMBER}')`)).rejects.toThrow(/permission denied/);
    await expect(as(MEMBER, `INSERT INTO deal_term_versions(created_by) VALUES ('${MEMBER}')`)).rejects.toThrow(/permission denied/);
    await expect(as(MEMBER, `INSERT INTO kyc_documents(user_id, doc_type, status) VALUES ('${MEMBER}', 'passport', 'approved')`)).rejects.toThrow(/permission denied/);
    expect((await db.query(`SELECT 1 FROM pg_policies WHERE policyname IN ('deals_insert_party','kyc_documents_insert_own','dtv_insert')`)).rows).toHaveLength(0);
    // The server's own KYC insert is forced to pending with no reviewer.
    await db.exec(`INSERT INTO kyc_documents(user_id, doc_type, status, reviewed_by, review_note) VALUES ('${MEMBER}', 'passport', 'approved', '${ADMIN}', 'ok')`);
    expect(await one(`SELECT status, reviewed_by FROM kyc_documents WHERE user_id='${MEMBER}'`)).toEqual({ status: "pending", reviewed_by: null });
  });

  it("F-05: a payout account written by its owner always starts unverified", async () => {
    await as(OTHER, `INSERT INTO payout_accounts(user_id, account_name, iban, verified) VALUES ('${OTHER}', 'Other', 'SA0000000000000000000000', true)`);
    expect(await one(`SELECT verified FROM payout_accounts WHERE user_id='${OTHER}'`)).toEqual({ verified: false });
    await expect(as(OTHER, `UPDATE payout_accounts SET verified=true WHERE user_id='${OTHER}'`)).rejects.toThrow(/Only Insight staff/);
  });

  it("F-21 / F-22: no role oracle about other users, no TRUNCATE, no anon writes, trigger functions not callable", async () => {
    expect((await as(OTHER, `SELECT has_role('${ADMIN}', 'admin') v`)).rows[0]).toEqual({ v: false });
    expect((await as(ADMIN, `SELECT has_role('${ADMIN}', 'admin') v`)).rows[0]).toEqual({ v: true });
    expect((await as(OTHER, `SELECT has_role('${OTHER}', 'admin') v`)).rows[0]).toEqual({ v: false });
    expect((await one(`SELECT has_role('${ADMIN}', 'admin') v`)).v).toBe(true); // server
    await expect(as(MEMBER, `TRUNCATE profiles`)).rejects.toThrow(/permission denied/);
    await expect(as(null, `INSERT INTO auctions(organiser_id) VALUES (null)`)).rejects.toThrow(/permission denied/);
    expect(await one(`SELECT has_function_privilege('anon', 'public.auction_require_beneficiary(uuid,text)', 'execute') a,
      has_function_privilege('authenticated', 'public.protect_profile_fields()', 'execute') b`)).toEqual({ a: false, b: false });
  });

  it("KYC document path must stay in the member's own folder", () => {
    expect(ownKycPath(MEMBER, `${MEMBER}/1734-passport.pdf`)).toBe(true);
    expect(ownKycPath(MEMBER, `${OTHER}/1734-passport.pdf`)).toBe(false);
    expect(ownKycPath(MEMBER, `${MEMBER}/../${OTHER}/x.pdf`)).toBe(false);
    expect(ownKycPath(MEMBER, `${MEMBER}/a b.pdf`)).toBe(false);
  });
});
