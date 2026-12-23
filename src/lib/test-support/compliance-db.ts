/**
 * Test-only: an isolated PostgreSQL-compatible database (PGlite) with the minimal hosted schema the compliance migrations
 * touch, then the REAL migrations 0047, 0048, 0050, 0051, 0052 and 0053 (applied twice: they must be idempotent).
 * Fictional data only. Not imported by application code.
 */
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const file = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");
const BASE = "../../../supabase/migrations/20260928122002_ce0005a5-0f6b-40a2-8162-7583803a9448.sql";

function autoRelease() {
  const src = file(BASE);
  const start = src.indexOf("CREATE OR REPLACE FUNCTION public.run_auto_release()");
  return src.slice(start, src.indexOf("END; $$;", start) + "END; $$;".length);
}
function financeRecords() {
  const src = file("../../../drizzle/migrations/0026_finance_operational_center.sql");
  return src.slice(src.indexOf("CREATE TABLE public.finance_records"));
}

export const COMPLIANCE_MIGRATIONS = [
  "0047_cancellation_reviews.sql", "0048_cancellation_release_guard.sql",
  "0038_0050_mfa_reset_and_compliance_settings.sql", "0039_0051_aml_screening_monitoring_cases.sql", "0040_0052_record_retention_guard.sql",
  "0041_0053_staff_aal2_rls.sql",
];

/** opts.round1: first apply the round-1 versions of 0050-0052 (fixtures from commit e215ba7) to test the upgrade path. */
export async function complianceDb(opts: { round1?: boolean } = {}) {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT jsonb_build_object('sub', current_setting('test.uid', true), 'aal', coalesce(nullif(current_setting('test.aal', true), ''), 'aal1')) $$;
    CREATE TABLE public.user_roles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, role text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
    CREATE FUNCTION public.has_role(_user_id uuid, _role text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id=_user_id AND role=_role) $$;
    CREATE TABLE public.audit_logs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, action text NOT NULL, entity text NOT NULL, entity_id text, old_value jsonb, new_value jsonb, ip text, created_at timestamptz NOT NULL DEFAULT now());
    CREATE OR REPLACE FUNCTION public.write_audit_log() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
    BEGIN
      INSERT INTO public.audit_logs(user_id, action, entity, entity_id, old_value, new_value)
      VALUES (auth.uid(), TG_OP, TG_TABLE_NAME, COALESCE((CASE WHEN TG_OP='DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END)->>'id',''),
        CASE WHEN TG_OP IN ('UPDATE','DELETE') THEN to_jsonb(OLD) END, CASE WHEN TG_OP IN ('INSERT','UPDATE') THEN to_jsonb(NEW) END);
      RETURN COALESCE(NEW, OLD);
    END; $$;
    CREATE FUNCTION public.staff_control_audit(_actor uuid,_action text,_entity text,_id text,_old jsonb,_new jsonb,_reason text) RETURNS void LANGUAGE plpgsql AS $$
    BEGIN INSERT INTO public.audit_logs(user_id,action,entity,entity_id,old_value,new_value) VALUES(_actor,_action,_entity,_id,_old,coalesce(_new,'{}'::jsonb)||jsonb_build_object('reason',_reason)); END $$;
    CREATE TABLE public.platform_settings (id boolean PRIMARY KEY DEFAULT true CHECK (id), routing_mode text NOT NULL DEFAULT 'simulated_only', updated_at timestamptz NOT NULL DEFAULT now());
    INSERT INTO public.platform_settings (id) VALUES (true);
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, full_name text, country text, nationality text, date_of_birth date, verification_status text NOT NULL DEFAULT 'pending',
      account_state text NOT NULL DEFAULT 'active', account_type text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE public.business_profiles (user_id uuid PRIMARY KEY, legal_name text NOT NULL, registration_number text NOT NULL DEFAULT 'X', country text NOT NULL DEFAULT 'SA',
      authorized_person text, verification_status text NOT NULL DEFAULT 'pending', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE public.payout_accounts (user_id uuid PRIMARY KEY, account_name text NOT NULL, bank_name text NOT NULL DEFAULT 'Fictional Bank', iban text NOT NULL DEFAULT 'SA00TEST',
      country text NOT NULL DEFAULT 'SA', verified boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE public.deals (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ref text NOT NULL, status text NOT NULL, deal_type text DEFAULT 'goods', amount numeric, currency text,
      buyer_id uuid, seller_id uuid, shipped_at timestamptz, shipping_status text, refunded_amount numeric DEFAULT 0, cancelled_at timestamptz,
      auto_release_enabled boolean DEFAULT true, frozen boolean DEFAULT false, auto_release_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE public.deal_payout_splits (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), deal_id uuid, beneficiary_id uuid);
    CREATE TABLE public.deal_transactions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), deal_id uuid NOT NULL REFERENCES public.deals(id), kind text NOT NULL,
      status text NOT NULL, amount numeric NOT NULL, fee numeric NOT NULL DEFAULT 0, currency text, provider text, original_transaction_id uuid,
      idempotency_key text, note text, created_by uuid, milestone_id uuid, payout_split_id uuid, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE public.disputes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), deal_id uuid, status text);
    CREATE TABLE public.dispute_evidence (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), dispute_id uuid, file_name text);
    CREATE TABLE public.deal_attachments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), deal_id uuid, file_name text);
    CREATE TABLE public.notifications (user_id uuid, deal_id uuid, kind text, title text, body text);
    CREATE TABLE public.deal_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), deal_id uuid, title text, note text, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE public.ledger_entries (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), deal_id uuid, account text, debit numeric DEFAULT 0, credit numeric DEFAULT 0);
    CREATE TABLE public.tax_invoices (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), deal_id uuid);
    CREATE TABLE public.kyc_documents (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, doc_type text DEFAULT 'national_id', file_name text DEFAULT 'id.pdf',
      status text NOT NULL DEFAULT 'pending', reviewed_at timestamptz, reviewed_by uuid, review_note text, file_path text);
    CREATE SCHEMA storage;
    CREATE TABLE storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text NOT NULL, name text NOT NULL);
    CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$ SELECT string_to_array(name, '/') $$;
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    GRANT USAGE ON SCHEMA storage TO authenticated; GRANT SELECT, DELETE ON storage.objects TO authenticated; GRANT EXECUTE ON FUNCTION storage.foldername(text) TO authenticated;
    CREATE POLICY kyc_objects_select_own ON storage.objects FOR SELECT TO authenticated USING (bucket_id = 'kyc-documents' AND (storage.foldername(name))[1] = auth.uid()::text);
    CREATE POLICY kyc_objects_delete_own ON storage.objects FOR DELETE TO authenticated USING (bucket_id = 'kyc-documents' AND (storage.foldername(name))[1] = auth.uid()::text);
    GRANT USAGE ON SCHEMA auth TO authenticated; GRANT SELECT, UPDATE, DELETE ON public.kyc_documents TO authenticated;
    -- Hosted policies with a staff branch (copied from the base migrations) to prove the aal2 restrictive policy (0053).
    ALTER TABLE public.kyc_documents ENABLE ROW LEVEL SECURITY;
    CREATE POLICY kyc_documents_select_own ON public.kyc_documents FOR SELECT TO authenticated USING (auth.uid() = user_id);
    CREATE POLICY kyc_documents_select_staff ON public.kyc_documents FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'));
    CREATE POLICY kyc_documents_update_staff ON public.kyc_documents FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'admin')) WITH CHECK (public.has_role(auth.uid(), 'admin'));
    CREATE POLICY kyc_documents_delete_own_pending ON public.kyc_documents FOR DELETE TO authenticated USING (auth.uid() = user_id AND status = 'pending');
    ALTER TABLE public.payout_accounts ENABLE ROW LEVEL SECURITY;
    GRANT SELECT, INSERT, UPDATE ON public.payout_accounts TO authenticated;
    CREATE POLICY pa_read ON public.payout_accounts FOR SELECT TO authenticated USING (auth.uid()=user_id OR public.has_role(auth.uid(),'admin'));
    CREATE POLICY pa_upd ON public.payout_accounts FOR UPDATE TO authenticated USING (auth.uid()=user_id OR public.has_role(auth.uid(),'admin')) WITH CHECK (auth.uid()=user_id OR public.has_role(auth.uid(),'admin'));
    CREATE TABLE public.fee_rules (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), currency text, percent numeric);
    ALTER TABLE public.fee_rules ENABLE ROW LEVEL SECURITY;
    GRANT SELECT, INSERT, UPDATE ON public.fee_rules TO anon, authenticated;
    CREATE POLICY fee_rules_read ON public.fee_rules FOR SELECT TO anon, authenticated USING (true);
    CREATE POLICY fee_rules_staff_write ON public.fee_rules FOR ALL TO authenticated USING (public.has_role(auth.uid(),'admin')) WITH CHECK (public.has_role(auth.uid(),'admin'));
    GRANT SELECT ON ALL TABLES IN SCHEMA public TO authenticated; GRANT USAGE ON SCHEMA public TO authenticated;
    ${autoRelease()}
    ${financeRecords()}
  `);
  if (opts.round1) {
    for (const m of COMPLIANCE_MIGRATIONS.slice(0, 2)) await db.exec(file(`../../../drizzle/migrations/${m}`));
    for (const m of ["0038_0050_mfa_reset_and_compliance_settings.sql", "0039_0051_aml_screening_monitoring_cases.sql", "0040_0052_record_retention_guard.sql"]) await db.exec(file(`./round1/${m}`));
  }
  for (const m of [...COMPLIANCE_MIGRATIONS, ...COMPLIANCE_MIGRATIONS]) await db.exec(file(`../../../drizzle/migrations/${m}`));
  const q = async <T = any>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
  return { db, q };
}
