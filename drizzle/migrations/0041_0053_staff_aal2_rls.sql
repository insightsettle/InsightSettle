-- 0053 (journal idx 41): staff need two-step verification (aal2) in the DATABASE too, not only in server functions.
-- Additive and idempotent. NOT applied by this branch. Requires 0050 (platform_settings.staff_mfa_break_glass_until).
--
-- Before: a password-only (aal1) staff session could read and write through the Data API wherever an RLS policy has a
-- staff branch (e.g. change a verified payout IBAN, edit fee rules, approve identity documents, read AML and KYC rows).
-- Now every RLS-protected table in public, and storage.objects, gets one RESTRICTIVE policy for the authenticated role:
-- a staff session (admin, super_admin or staff role) passes only with aal = 'aal2' in its JWT, or during a time-limited
-- break-glass window (admin-level staff only) set in platform_settings from the database SQL editor. Customers (non-staff) are unaffected: the
-- policy is true for them, so their existing permissive policies decide as before. anon and service_role are unaffected.
-- New tables must call public.apply_staff_aal2_policy('public.<table>') after enabling RLS.

CREATE OR REPLACE FUNCTION public.staff_session_ok() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE
    WHEN auth.uid() IS NULL THEN true
    WHEN NOT (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'super_admin') OR public.has_role(auth.uid(), 'staff')) THEN true
    ELSE coalesce(auth.jwt()->>'aal', '') = 'aal2'
      -- Break-glass (at most 4 hours, audited, see 0050) lets ADMIN-level staff through only.
      OR ((public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'super_admin'))
          AND coalesce((SELECT staff_mfa_break_glass_until > now() FROM public.platform_settings WHERE id = true), false))
  END
$$;
REVOKE ALL ON FUNCTION public.staff_session_ok() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.staff_session_ok() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.apply_staff_aal2_policy(_table regclass) RETURNS void
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  EXECUTE format('DROP POLICY IF EXISTS staff_requires_aal2 ON %s', _table);
  -- (SELECT ...) is evaluated once per statement, not per row.
  EXECUTE format('CREATE POLICY staff_requires_aal2 ON %s AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT public.staff_session_ok())) WITH CHECK ((SELECT public.staff_session_ok()))', _table);
END $$;
REVOKE ALL ON FUNCTION public.apply_staff_aal2_policy(regclass) FROM PUBLIC, anon, authenticated;

DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT c.oid::regclass AS rel FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relrowsecurity LOOP
    PERFORM public.apply_staff_aal2_policy(t.rel);
  END LOOP;
  -- Identity documents, deal files and auction photos in storage.
  IF to_regclass('storage.objects') IS NOT NULL THEN PERFORM public.apply_staff_aal2_policy('storage.objects'::regclass); END IF;
END $$;

-- Performance: a permissive policy that calls auth.uid() bare is evaluated per row; next to the restrictive policy this
-- stopped index use on large tables. Every policy in public and storage that calls auth.uid() bare is rewritten to
-- (SELECT auth.uid()), which PostgreSQL evaluates once per statement. Idempotent (already wrapped calls are kept).
DO $$
DECLARE p record; q text; c text; stmt text;
  wrapped constant text := '( SELECT auth.uid() AS uid)';
BEGIN
  FOR p IN SELECT schemaname, tablename, policyname, qual, with_check FROM pg_policies
           WHERE schemaname IN ('public', 'storage') AND (coalesce(qual, '') ~ 'auth\.uid\(\)' OR coalesce(with_check, '') ~ 'auth\.uid\(\)') LOOP
    q := CASE WHEN p.qual IS NULL THEN NULL ELSE replace(replace(replace(p.qual, wrapped, '@@UID@@'), 'auth.uid()', '(SELECT auth.uid())'), '@@UID@@', wrapped) END;
    c := CASE WHEN p.with_check IS NULL THEN NULL ELSE replace(replace(replace(p.with_check, wrapped, '@@UID@@'), 'auth.uid()', '(SELECT auth.uid())'), '@@UID@@', wrapped) END;
    IF q IS NOT DISTINCT FROM p.qual AND c IS NOT DISTINCT FROM p.with_check THEN CONTINUE; END IF;
    stmt := format('ALTER POLICY %I ON %I.%I', p.policyname, p.schemaname, p.tablename);
    IF q IS NOT NULL THEN stmt := stmt || format(' USING (%s)', q); END IF;
    IF c IS NOT NULL THEN stmt := stmt || format(' WITH CHECK (%s)', c); END IF;
    EXECUTE stmt;
  END LOOP;
END $$;

-- Identity-document reviews are written only by the server (staffReviewKycDocument: no self-review, reason and audit for
-- a changed review). Browser roles cannot change the review fields, whatever their RLS policies allow.
CREATE OR REPLACE FUNCTION public.guard_kyc_review_server_only() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon')
     AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.reviewed_by IS DISTINCT FROM OLD.reviewed_by
          OR NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at OR NEW.review_note IS DISTINCT FROM OLD.review_note) THEN
    RAISE EXCEPTION 'Identity documents are reviewed in the staff console only';
  END IF;
  RETURN NEW;
END $$;
DO $$
BEGIN
  IF to_regclass('public.kyc_documents') IS NULL THEN RETURN; END IF;
  DROP TRIGGER IF EXISTS guard_kyc_review_server_only ON public.kyc_documents;
  CREATE TRIGGER guard_kyc_review_server_only BEFORE UPDATE ON public.kyc_documents FOR EACH ROW EXECUTE FUNCTION public.guard_kyc_review_server_only();
END $$;
