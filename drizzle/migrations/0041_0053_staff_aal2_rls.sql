-- 0053 (journal idx 41): staff need two-step verification (aal2) in the DATABASE too, not only in server functions.
-- Additive and idempotent. NOT applied by this branch. Requires 0050 (platform_settings.staff_mfa_break_glass_until).
--
-- Before: a password-only (aal1) staff session could read and write through the Data API wherever an RLS policy has a
-- staff branch (e.g. change a verified payout IBAN, edit fee rules, approve identity documents, read AML and KYC rows).
-- Now every RLS-protected table in public, and storage.objects, gets one RESTRICTIVE policy for the authenticated role:
-- a staff session (admin, super_admin or staff role) passes only with aal = 'aal2' in its JWT, or during a time-limited
-- break-glass window set in platform_settings from the database SQL editor. Customers (non-staff) are unaffected: the
-- policy is true for them, so their existing permissive policies decide as before. anon and service_role are unaffected.
-- New tables must call public.apply_staff_aal2_policy('public.<table>') after enabling RLS.

CREATE OR REPLACE FUNCTION public.staff_session_ok() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE
    WHEN auth.uid() IS NULL THEN true
    WHEN NOT (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'super_admin') OR public.has_role(auth.uid(), 'staff')) THEN true
    ELSE coalesce(auth.jwt()->>'aal', '') = 'aal2'
      OR coalesce((SELECT staff_mfa_break_glass_until > now() FROM public.platform_settings WHERE id = true), false)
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
