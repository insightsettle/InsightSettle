-- 0052 (journal idx 40): record retention guard. Additive and idempotent. NOT applied by this branch. Requires 0050 and 0051.
--
-- Deal, ledger, KYC, AML and audit records are retained for platform_settings.record_retention_years (default 10, never
-- below 10) after the relationship ends. A deletion request must never delete a record under retention: this guard
-- refuses DELETE (and TRUNCATE) on those tables. Account deletion is therefore closure, not erasure, while retained.
--
-- Relationship end (NULL = still active = retained):
--  * any open deal (not released, completed, refunded, partially refunded, cancelled, rejected, expired or closed) → active;
--  * otherwise the latest of the profile's last change, the party's last deal change and the last AML case change, i.e. the
--    account closure (account_state = 'closed') or the last activity when the party has no open deal.
-- Deleting a user in the database dashboard cascades to profiles and is therefore REFUSED while records are retained;
-- close the account instead (see STATUS.md).
-- Exceptions (narrow, explicit):
--  * reset_demo_data (sandbox demo only) sets insight.demo_reset = 'on' for its own transaction; must be removed before
--    live operations (documented in STATUS.md).
--  * A customer may withdraw an identity document they uploaded that was never reviewed (status 'pending', no reviewer):
--    the existing kyc_documents_delete_own_pending policy. Its audit row keeps the record of the upload.
--  * audit_logs and AML tables are never deleted by the application.

CREATE OR REPLACE FUNCTION public.retention_years() RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT greatest(10, coalesce((SELECT record_retention_years FROM public.platform_settings WHERE id = true), 10))
$$;

CREATE OR REPLACE FUNCTION public.relationship_end(_user uuid) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM public.deals d WHERE (d.buyer_id = _user OR d.seller_id = _user)
                 AND d.status::text NOT IN ('released', 'completed', 'refunded', 'partially_refunded', 'cancelled', 'rejected', 'expired', 'closed')) THEN NULL
    ELSE greatest(
      p.updated_at,
      (SELECT max(d.updated_at) FROM public.deals d WHERE d.buyer_id = _user OR d.seller_id = _user),
      (SELECT max(c.updated_at) FROM public.aml_cases c WHERE c.subject_user_id = _user))
    END
  FROM public.profiles p WHERE p.id = _user
$$;

-- True when every given party's relationship ended more than the retention period ago (NULL party ignored; no party = retained).
CREATE OR REPLACE FUNCTION public.retention_expired(_users uuid[]) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE u uuid; ended timestamptz; any_party boolean := false;
BEGIN
  FOREACH u IN ARRAY coalesce(_users, '{}') LOOP
    CONTINUE WHEN u IS NULL;
    any_party := true;
    ended := public.relationship_end(u);
    IF ended IS NULL OR ended + make_interval(years => public.retention_years()) > now() THEN RETURN false; END IF;
  END LOOP;
  RETURN any_party;
END $$;
REVOKE ALL ON FUNCTION public.retention_years() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.relationship_end(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.retention_expired(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.retention_years() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.relationship_end(uuid), public.retention_expired(uuid[]) TO service_role;

CREATE OR REPLACE FUNCTION public.guard_record_retention() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE parties uuid[]; deal_id uuid; o jsonb;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    IF coalesce(current_setting('insight.demo_reset', true), 'off') = 'on' AND TG_TABLE_NAME NOT LIKE 'aml\_%' AND TG_TABLE_NAME NOT IN ('audit_logs', 'mfa_reset_requests') THEN RETURN NULL; END IF;
    RAISE EXCEPTION 'Retained record: % cannot be truncated (record retention policy)', TG_TABLE_NAME;
  END IF;
  -- Never deleted by the application.
  IF TG_TABLE_NAME IN ('audit_logs', 'mfa_reset_requests') OR TG_TABLE_NAME LIKE 'aml\_%' THEN
    RAISE EXCEPTION 'Retained record: % rows are kept for the retention period and are not deleted by the application', TG_TABLE_NAME;
  END IF;
  IF coalesce(current_setting('insight.demo_reset', true), 'off') = 'on' THEN RETURN OLD; END IF;
  o := to_jsonb(OLD);
  IF TG_TABLE_NAME = 'kyc_documents' THEN
    IF OLD.status = 'pending' AND OLD.reviewed_at IS NULL AND OLD.reviewed_by IS NULL THEN RETURN OLD; END IF;
    parties := ARRAY[OLD.user_id];
  ELSIF TG_TABLE_NAME = 'profiles' THEN parties := ARRAY[OLD.id];
  ELSIF TG_TABLE_NAME IN ('business_profiles', 'payout_accounts') THEN parties := ARRAY[(o->>'user_id')::uuid];
  ELSIF TG_TABLE_NAME = 'deals' THEN parties := ARRAY[OLD.buyer_id, OLD.seller_id];
  ELSE
    deal_id := nullif(o->>'deal_id', '')::uuid;
    IF deal_id IS NULL AND TG_TABLE_NAME = 'dispute_evidence' THEN SELECT d.deal_id INTO deal_id FROM public.disputes d WHERE d.id = (o->>'dispute_id')::uuid; END IF;
    SELECT ARRAY[buyer_id, seller_id] INTO parties FROM public.deals WHERE id = deal_id;
  END IF;
  IF public.retention_expired(parties) THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Retained record: % cannot be deleted during the record retention period (% years after the relationship ends)', TG_TABLE_NAME, public.retention_years();
END $$;
REVOKE EXECUTE ON FUNCTION public.guard_record_retention() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['deals', 'deal_transactions', 'ledger_entries', 'tax_invoices', 'deal_events', 'disputes', 'dispute_evidence', 'deal_attachments',
                           'kyc_documents', 'profiles', 'business_profiles', 'payout_accounts', 'audit_logs',
                           'aml_list_uploads', 'aml_screenings', 'aml_alerts', 'aml_cases', 'aml_case_notes', 'aml_case_files', 'mfa_reset_requests'] LOOP
    IF to_regclass('public.' || t) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'retention_guard_' || t, t);
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.guard_record_retention()', 'retention_guard_' || t, t);
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'retention_guard_truncate_' || t, t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.guard_record_retention()', 'retention_guard_truncate_' || t, t);
    -- TRUNCATE ignores row-level security: browsers never need it.
    EXECUTE format('REVOKE TRUNCATE ON public.%I FROM PUBLIC, anon, authenticated', t);
  END LOOP;
END $$;

-- Storage: a customer could delete ANY of their own identity files (kyc_objects_delete_own), including reviewed ones,
-- which removes retained KYC evidence. Now only a file whose document row is still pending and unreviewed (or has no row,
-- e.g. an upload whose row insert failed) can be removed. Skipped where the storage schema is absent (tests).
DO $$
BEGIN
  IF to_regclass('storage.objects') IS NULL THEN RETURN; END IF;
  EXECUTE 'DROP POLICY IF EXISTS kyc_objects_delete_own ON storage.objects';
  EXECUTE $p$CREATE POLICY kyc_objects_delete_own ON storage.objects FOR DELETE TO authenticated USING (
    bucket_id = 'kyc-documents' AND (storage.foldername(name))[1] = auth.uid()::text
    AND NOT EXISTS (SELECT 1 FROM public.kyc_documents k WHERE k.file_path = name AND (k.status <> 'pending' OR k.reviewed_at IS NOT NULL OR k.reviewed_by IS NOT NULL)))$p$;
END $$;
