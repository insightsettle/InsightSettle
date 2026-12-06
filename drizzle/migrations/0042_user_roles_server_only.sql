-- Staff roles change only on the server (QA, 6 Dec 2026).
-- Before: the policies user_roles_insert_staff / user_roles_delete_staff and table grants let any signed-in admin
-- insert or delete user_roles rows straight from the browser, without the STAFF_LEVEL audit row and its reason.
-- After: browsers can only read (own roles; admins all), and setStaffRole changes a level through staff_set_level,
-- which writes the roles and the STAFF_LEVEL audit row in one transaction, and refuses changing one's own level or a
-- no-op re-save of the same level. Nothing else in the app writes user_roles.

DROP POLICY IF EXISTS user_roles_insert_staff ON public.user_roles;
DROP POLICY IF EXISTS user_roles_delete_staff ON public.user_roles;
REVOKE ALL ON public.user_roles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.user_roles TO authenticated;
GRANT ALL ON public.user_roles TO service_role;

CREATE OR REPLACE FUNCTION public.staff_set_level(_actor uuid, _target uuid, _level text, _reason text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  before_roles text[];
  before_level text;
  new_roles text[];
BEGIN
  IF NOT (public.has_role(_actor, 'admin') OR public.has_role(_actor, 'super_admin')) THEN RAISE EXCEPTION 'Admin only'; END IF;
  IF _level IS NULL OR _level NOT IN ('none', 'admin', 'operations', 'support', 'finance', 'viewer') THEN RAISE EXCEPTION 'Unknown staff level'; END IF;
  IF _reason IS NULL OR length(trim(_reason)) < 3 THEN RAISE EXCEPTION 'A reason is required'; END IF;
  -- Nobody changes their own level, in any direction (a self re-save could hide who granted the access).
  IF _target = _actor THEN RAISE EXCEPTION 'You cannot change your own staff level. Ask another admin.'; END IF;
  -- One level change at a time, so the last-admin check cannot race.
  PERFORM pg_advisory_xact_lock(hashtext('public.staff_set_level'));

  SELECT coalesce(array_agg(role::text), ARRAY[]::text[]) INTO before_roles FROM public.user_roles
    WHERE user_id = _target AND role::text IN ('admin', 'super_admin', 'staff', 'support', 'finance', 'compliance');
  -- Same mapping as levelFromRoles in src/lib/staff-levels.ts.
  before_level := CASE
    WHEN 'admin' = ANY(before_roles) OR 'super_admin' = ANY(before_roles) THEN 'admin'
    WHEN NOT ('staff' = ANY(before_roles)) THEN 'none'
    WHEN 'compliance' = ANY(before_roles) THEN 'viewer'
    WHEN 'support' = ANY(before_roles) AND 'finance' = ANY(before_roles) THEN 'operations'
    WHEN 'support' = ANY(before_roles) THEN 'support'
    WHEN 'finance' = ANY(before_roles) THEN 'finance'
    ELSE 'operations' END;
  -- A no-op "re-save" would only rewrite the grant history.
  IF before_level = _level THEN RAISE EXCEPTION 'This person already has that staff level. Nothing was changed.'; END IF;
  IF before_level = 'admin' AND _level <> 'admin'
     AND (SELECT count(DISTINCT user_id) FROM public.user_roles WHERE role::text IN ('admin', 'super_admin')) <= 1 THEN
    RAISE EXCEPTION 'At least one admin must remain.';
  END IF;

  -- Same mapping as rolesForLevel in src/lib/staff-levels.ts.
  new_roles := CASE _level
    WHEN 'admin' THEN ARRAY['admin', 'staff']
    WHEN 'operations' THEN ARRAY['staff']
    WHEN 'support' THEN ARRAY['staff', 'support']
    WHEN 'finance' THEN ARRAY['staff', 'finance']
    WHEN 'viewer' THEN ARRAY['staff', 'compliance']
    ELSE ARRAY[]::text[] END;
  DELETE FROM public.user_roles WHERE user_id = _target AND role::text IN ('admin', 'staff', 'support', 'finance', 'compliance');
  INSERT INTO public.user_roles (user_id, role) SELECT _target, r::public.app_role FROM unnest(new_roles) AS r;
  -- Same transaction: if the audit row cannot be written, the role change is rolled back.
  PERFORM public.staff_control_audit(_actor, 'STAFF_LEVEL', 'user_roles', _target::text,
    jsonb_build_object('level', before_level), jsonb_build_object('level', _level), _reason);
  RETURN _level;
END $$;
REVOKE ALL ON FUNCTION public.staff_set_level(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.staff_set_level(uuid, uuid, text, text) TO service_role;
