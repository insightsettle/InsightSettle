-- 0050 (journal idx 38): staff two-step reset requests (four-eyes) and compliance settings changed only through
-- approved finance proposals. Additive and idempotent. NOT applied by this branch.
--
-- 1. mfa_reset_requests: removing someone's authenticator factor (lost phone) needs a reason and two people:
--    - a staff member may request a reset of their OWN factor (works with only two admins: the other admin approves);
--    - an admin proposes a reset for another staff member; support-capable staff propose one for a customer;
--    - an admin who is neither the proposer nor the target approves (server also runs assertIndependentApprover).
--    The server then removes the factor through the Auth admin API, revokes the target's sessions (revoke_user_sessions)
--    and marks the request completed. Service role writes only; admins read.
-- 2. platform_settings: customer_mfa_release_threshold_sar (NULL = off), aml_rules (monitoring thresholds; {} = code
--    defaults), record_retention_years (default 10, never below 10).
-- 3. finance_records kind 'compliance_settings_proposal'; finance_append_record applies it on approval.

CREATE TABLE IF NOT EXISTS public.mfa_reset_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_user_id uuid NOT NULL,
  proposed_by uuid NOT NULL,
  reason text NOT NULL CHECK (length(trim(reason)) >= 10 AND length(reason) <= 1000),
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'rejected')),
  decided_by uuid,
  decided_at timestamptz,
  decision_note text CHECK (decision_note IS NULL OR length(decision_note) <= 1000),
  factors_removed integer,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  target_kind text NOT NULL DEFAULT 'staff' CHECK (target_kind IN ('staff', 'customer')),
  CONSTRAINT mfa_reset_four_eyes CHECK (status <> 'approved' OR (decided_by IS NOT NULL AND decided_by <> proposed_by AND decided_by <> target_user_id)),
  CONSTRAINT mfa_reset_completed_only_approved CHECK (completed_at IS NULL OR status = 'approved')
);
CREATE UNIQUE INDEX IF NOT EXISTS mfa_reset_one_open ON public.mfa_reset_requests(target_user_id) WHERE status = 'proposed';
ALTER TABLE public.mfa_reset_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mfa_reset_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.mfa_reset_requests TO authenticated;
GRANT ALL ON public.mfa_reset_requests TO service_role;
DROP POLICY IF EXISTS mfa_reset_admin_read ON public.mfa_reset_requests;
CREATE POLICY mfa_reset_admin_read ON public.mfa_reset_requests FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'super_admin'));
DROP TRIGGER IF EXISTS audit_mfa_reset_requests ON public.mfa_reset_requests;
CREATE TRIGGER audit_mfa_reset_requests AFTER INSERT OR UPDATE OR DELETE ON public.mfa_reset_requests FOR EACH ROW EXECUTE FUNCTION public.write_audit_log();

-- Upgrade-safe over the first version of this file: add new columns and re-add the CHECK constraints by name.
ALTER TABLE public.mfa_reset_requests ADD COLUMN IF NOT EXISTS target_kind text NOT NULL DEFAULT 'staff';
ALTER TABLE public.mfa_reset_requests ADD COLUMN IF NOT EXISTS sessions_revoked_at timestamptz;
ALTER TABLE public.mfa_reset_requests ADD COLUMN IF NOT EXISTS sessions_error text;
ALTER TABLE public.mfa_reset_requests DROP CONSTRAINT IF EXISTS mfa_reset_not_self;
ALTER TABLE public.mfa_reset_requests DROP CONSTRAINT IF EXISTS mfa_reset_requests_target_kind_check;
ALTER TABLE public.mfa_reset_requests ADD CONSTRAINT mfa_reset_requests_target_kind_check CHECK (target_kind IN ('staff', 'customer'));
ALTER TABLE public.mfa_reset_requests DROP CONSTRAINT IF EXISTS mfa_reset_four_eyes;
ALTER TABLE public.mfa_reset_requests ADD CONSTRAINT mfa_reset_four_eyes CHECK (status <> 'approved' OR (decided_by IS NOT NULL AND decided_by <> proposed_by AND decided_by <> target_user_id));
ALTER TABLE public.mfa_reset_requests DROP CONSTRAINT IF EXISTS mfa_reset_completed_only_approved;
ALTER TABLE public.mfa_reset_requests ADD CONSTRAINT mfa_reset_completed_only_approved CHECK (completed_at IS NULL OR status = 'approved');

CREATE OR REPLACE FUNCTION public.mfa_is_staff(_u uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.has_role(_u, 'admin') OR public.has_role(_u, 'super_admin') OR public.has_role(_u, 'staff')
$$;
REVOKE ALL ON FUNCTION public.mfa_is_staff(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mfa_is_staff(uuid) TO service_role;

-- _actor = _target: a staff member asks for a reset of their own factor (the only option when they lost their phone
-- and there are only two admins). Otherwise: admins for staff targets, support-capable staff for customer targets.
CREATE OR REPLACE FUNCTION public.mfa_reset_propose(_actor uuid, _target uuid, _reason text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE result uuid; target_staff boolean; actor_admin boolean;
BEGIN
  target_staff := public.mfa_is_staff(_target);
  actor_admin := public.has_role(_actor, 'admin') OR public.has_role(_actor, 'super_admin');
  IF _actor = _target THEN
    IF NOT target_staff THEN RAISE EXCEPTION 'Customers ask Insight support to reset their two-step verification'; END IF;
  ELSIF target_staff THEN
    IF NOT actor_admin THEN RAISE EXCEPTION 'Only an admin can propose a reset for a staff member'; END IF;
  ELSE
    IF NOT (actor_admin OR (public.has_role(_actor, 'staff') AND NOT public.has_role(_actor, 'compliance')
            AND NOT (public.has_role(_actor, 'finance') AND NOT public.has_role(_actor, 'support')))) THEN
      RAISE EXCEPTION 'Your team level cannot propose a customer two-step reset';
    END IF;
  END IF;
  IF length(trim(coalesce(_reason, ''))) < 10 THEN RAISE EXCEPTION 'A reason of at least 10 characters is required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('mfa_reset:' || _target::text));
  IF EXISTS (SELECT 1 FROM public.mfa_reset_requests WHERE target_user_id = _target AND status = 'proposed') THEN
    RAISE EXCEPTION 'A reset for this person is already waiting for approval';
  END IF;
  INSERT INTO public.mfa_reset_requests(target_user_id, proposed_by, reason, target_kind)
    VALUES (_target, _actor, _reason, CASE WHEN target_staff THEN 'staff' ELSE 'customer' END) RETURNING id INTO result;
  PERFORM public.staff_control_audit(_actor, 'MFA_RESET_PROPOSE', 'mfa_reset_requests', result::text, NULL, jsonb_build_object('target', _target, 'self', _actor = _target), _reason);
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.mfa_reset_propose(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mfa_reset_propose(uuid, uuid, text) TO service_role;

-- After an approved reset: end every session of the target (refresh tokens go with their sessions). Access tokens already
-- issued stay valid until they expire (at most the project's JWT lifetime, one hour by default).
CREATE OR REPLACE FUNCTION public.revoke_user_sessions(_user uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE n integer := 0;
BEGIN
  IF to_regclass('auth.sessions') IS NULL THEN RETURN 0; END IF;
  EXECUTE 'DELETE FROM auth.sessions WHERE user_id = $1' USING _user;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.revoke_user_sessions(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_user_sessions(uuid) TO service_role;

-- Locks the request, re-checks the four-eyes rule and decides it once.
CREATE OR REPLACE FUNCTION public.mfa_reset_decide(_actor uuid, _request uuid, _approve boolean, _note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.mfa_reset_requests;
BEGIN
  SELECT * INTO r FROM public.mfa_reset_requests WHERE id = _request FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reset request not found'; END IF;
  IF NOT (public.has_role(_actor, 'admin') OR public.has_role(_actor, 'super_admin') OR (NOT _approve AND r.proposed_by = _actor)) THEN RAISE EXCEPTION 'Only an admin can do this'; END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reset request not found'; END IF;
  IF r.status <> 'proposed' THEN RAISE EXCEPTION 'This reset request was already decided'; END IF;
  IF _approve AND (r.proposed_by = _actor OR r.target_user_id = _actor) THEN RAISE EXCEPTION 'A second admin must approve this reset'; END IF;
  -- The target may only withdraw a reset they asked for themselves.
  IF r.target_user_id = _actor AND r.proposed_by <> _actor THEN RAISE EXCEPTION 'You cannot decide your own reset'; END IF;
  IF length(trim(coalesce(_note, ''))) < 3 THEN RAISE EXCEPTION 'A note is required'; END IF;
  UPDATE public.mfa_reset_requests SET status = CASE WHEN _approve THEN 'approved' ELSE 'rejected' END, decided_by = _actor,
    decided_at = now(), decision_note = _note, updated_at = now() WHERE id = r.id;
  PERFORM public.staff_control_audit(_actor, CASE WHEN _approve THEN 'MFA_RESET_APPROVE' ELSE 'MFA_RESET_REJECT' END, 'mfa_reset_requests', r.id::text,
    jsonb_build_object('status', r.status), jsonb_build_object('target', r.target_user_id, 'proposed_by', r.proposed_by), _note);
  RETURN jsonb_build_object('target', r.target_user_id, 'status', CASE WHEN _approve THEN 'approved' ELSE 'rejected' END);
END $$;
REVOKE ALL ON FUNCTION public.mfa_reset_decide(uuid, uuid, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mfa_reset_decide(uuid, uuid, boolean, text) TO service_role;

-- Compliance settings (changed only through an approved compliance_settings_proposal).
ALTER TABLE public.platform_settings ADD COLUMN IF NOT EXISTS customer_mfa_release_threshold_sar numeric
  CHECK (customer_mfa_release_threshold_sar IS NULL OR customer_mfa_release_threshold_sar > 0);
ALTER TABLE public.platform_settings ADD COLUMN IF NOT EXISTS aml_rules jsonb NOT NULL DEFAULT '{}'::jsonb
  CHECK (jsonb_typeof(aml_rules) = 'object');
ALTER TABLE public.platform_settings ADD COLUMN IF NOT EXISTS record_retention_years integer NOT NULL DEFAULT 10
  CHECK (record_retention_years BETWEEN 10 AND 30);

-- Break-glass for staff two-step (with env STAFF_MFA_REQUIRED=off on the server): while this is in the future, the
-- database also accepts staff sessions without aal2 (migration 0053). Set only from the database SQL editor; see STATUS.md.
ALTER TABLE public.platform_settings ADD COLUMN IF NOT EXISTS staff_mfa_break_glass_until timestamptz;

-- Break-glass guard: the window is at most 4 hours ahead, and every set or clear is written to audit_logs with the
-- database role and the signed-in user (if any). Only admin-level staff pass during the window (migration 0053).
CREATE OR REPLACE FUNCTION public.guard_staff_break_glass() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE old_until timestamptz;
BEGIN
  -- The settings row is a singleton: deleting it (to re-insert it without these checks) is refused.
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'The platform settings row cannot be deleted'; END IF;
  old_until := CASE WHEN TG_OP = 'UPDATE' THEN OLD.staff_mfa_break_glass_until END;
  IF NEW.staff_mfa_break_glass_until IS NOT DISTINCT FROM old_until THEN RETURN NEW; END IF;
  IF NEW.staff_mfa_break_glass_until IS NOT NULL AND NEW.staff_mfa_break_glass_until > now() + interval '4 hours' THEN
    RAISE EXCEPTION 'Break-glass window can be at most 4 hours ahead';
  END IF;
  INSERT INTO public.audit_logs(user_id, action, entity, entity_id, old_value, new_value)
  VALUES (auth.uid(), CASE WHEN NEW.staff_mfa_break_glass_until IS NULL OR NEW.staff_mfa_break_glass_until <= now() THEN 'STAFF_MFA_BREAK_GLASS_CLEAR' ELSE 'STAFF_MFA_BREAK_GLASS_SET' END,
    'platform_settings', 'true', jsonb_build_object('until', old_until, 'op', TG_OP),
    jsonb_build_object('until', NEW.staff_mfa_break_glass_until, 'db_role', session_user::text));
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.guard_staff_break_glass() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS guard_staff_break_glass ON public.platform_settings;
CREATE TRIGGER guard_staff_break_glass BEFORE INSERT OR UPDATE OF staff_mfa_break_glass_until OR DELETE ON public.platform_settings
  FOR EACH ROW EXECUTE FUNCTION public.guard_staff_break_glass();

-- Migration-safe: rows of a kind this list does not know (added outside these files) must not make the migration fail.
-- Then the constraint is added NOT VALID (new rows checked, old rows kept) and the unknown kinds are reported.
DO $$
DECLARE allowed text[] := ARRAY['provider_proposal','routing_proposal','approval','reconciliation_import','reconciliation_resolution','routing_simulation','export','price_book_proposal','routing_table_proposal','routing_mode_proposal','provider_profile_proposal','provider_jobs_proposal','provider_limits_proposal','credential_proposal','rejection','connection_test','compliance_settings_proposal'];
  unknown text;
BEGIN
  SELECT string_agg(DISTINCT kind, ', ') INTO unknown FROM public.finance_records WHERE NOT (kind = ANY(allowed));
  ALTER TABLE public.finance_records DROP CONSTRAINT IF EXISTS finance_records_kind_check;
  IF unknown IS NULL THEN
    EXECUTE format('ALTER TABLE public.finance_records ADD CONSTRAINT finance_records_kind_check CHECK (kind = ANY (%L::text[]))', allowed);
  ELSE
    RAISE WARNING 'finance_records has kinds outside the known list (%); constraint added NOT VALID', unknown;
    EXECUTE format('ALTER TABLE public.finance_records ADD CONSTRAINT finance_records_kind_check CHECK (kind = ANY (%L::text[])) NOT VALID', allowed);
  END IF;
END $$;

-- Same as 0030 plus compliance_settings_proposal (proposal kind; applied to platform_settings on approval).
CREATE OR REPLACE FUNCTION public.finance_append_record(_actor uuid,_kind text,_subject text,_payload jsonb,_reason text,_key uuid) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE result uuid; proposed public.finance_records; oldrecord public.finance_records; admin_role boolean; s jsonb;
  proposal_kinds text[] := ARRAY['provider_proposal','routing_proposal','price_book_proposal','routing_table_proposal','routing_mode_proposal','provider_profile_proposal','provider_jobs_proposal','provider_limits_proposal','credential_proposal','compliance_settings_proposal'];
BEGIN
admin_role := public.has_role(_actor,'admin') OR public.has_role(_actor,'super_admin');
IF NOT(admin_role OR public.has_role(_actor,'staff')) THEN RAISE EXCEPTION 'Forbidden'; END IF;
IF NOT admin_role AND (public.has_role(_actor,'compliance') OR (public.has_role(_actor,'support') AND NOT public.has_role(_actor,'finance'))) THEN RAISE EXCEPTION 'Finance capability required'; END IF;
IF (_kind = ANY(proposal_kinds) OR _kind IN ('approval','rejection','connection_test')) AND NOT admin_role THEN RAISE EXCEPTION 'Admin capability required'; END IF;
IF length(trim(_reason))<3 OR length(_reason)>2000 THEN RAISE EXCEPTION 'Reason required'; END IF;
IF octet_length(_payload::text)>500000 THEN RAISE EXCEPTION 'Record too large'; END IF;
PERFORM pg_advisory_xact_lock(hashtext(_actor::text||_key::text));
SELECT * INTO oldrecord FROM public.finance_records WHERE actor_id=_actor AND idempotency_key=_key;
IF FOUND THEN IF oldrecord.kind<>_kind OR oldrecord.subject_id<>_subject OR oldrecord.payload<>_payload OR oldrecord.reason<>_reason THEN RAISE EXCEPTION 'Idempotency conflict'; END IF; RETURN oldrecord.id; END IF;
IF _kind IN ('approval','rejection') THEN
 SELECT * INTO proposed FROM public.finance_records WHERE id::text=_subject FOR UPDATE;
 IF NOT FOUND OR NOT (proposed.kind = ANY(proposal_kinds)) THEN RAISE EXCEPTION 'Proposal missing'; END IF;
 IF EXISTS (SELECT 1 FROM public.finance_records WHERE subject_id=_subject AND kind IN ('approval','rejection')) THEN RAISE EXCEPTION 'Proposal already decided'; END IF;
 IF _kind='approval' AND proposed.actor_id=_actor THEN RAISE EXCEPTION 'Independent approver required'; END IF;
END IF;
IF (_kind = ANY(proposal_kinds)) AND (_payload->>'environment' IS DISTINCT FROM 'sandbox' OR coalesce((_payload->>'live')::boolean,false)) THEN RAISE EXCEPTION 'Live operations disabled'; END IF;
INSERT INTO public.finance_records(actor_id,kind,subject_id,payload,reason,idempotency_key) VALUES(_actor,_kind,_subject,_payload,_reason,_key) RETURNING id INTO result;
IF _kind='approval' AND proposed.kind='routing_mode_proposal' THEN
  UPDATE public.platform_settings SET routing_mode = proposed.payload->>'mode', updated_at = now() WHERE id = true;
END IF;
IF _kind='approval' AND proposed.kind='compliance_settings_proposal' THEN
  s := coalesce(proposed.payload->'settings', '{}'::jsonb);
  UPDATE public.platform_settings SET
    aml_rules = CASE WHEN s ? 'aml_rules' THEN s->'aml_rules' ELSE aml_rules END,
    customer_mfa_release_threshold_sar = CASE WHEN s ? 'customer_mfa_release_threshold_sar' THEN (s->>'customer_mfa_release_threshold_sar')::numeric ELSE customer_mfa_release_threshold_sar END,
    record_retention_years = CASE WHEN s ? 'record_retention_years' THEN (s->>'record_retention_years')::integer ELSE record_retention_years END,
    updated_at = now()
  WHERE id = true;
END IF;
IF proposed.kind='credential_proposal' AND _kind='approval' THEN
  IF proposed.payload->>'action' = 'remove' THEN
    UPDATE public.finance_provider_credentials SET status='removed' WHERE provider=proposed.payload->>'provider' AND environment=proposed.payload->>'credential_environment' AND field=proposed.payload->>'field' AND status='active';
  ELSE
    UPDATE public.finance_provider_credentials SET status='superseded' WHERE provider=proposed.payload->>'provider' AND environment=proposed.payload->>'credential_environment' AND field=proposed.payload->>'field' AND status='active';
    UPDATE public.finance_provider_credentials SET status='active' WHERE proposal_id=proposed.id AND status='pending';
  END IF;
END IF;
IF proposed.kind='credential_proposal' AND _kind='rejection' THEN
  UPDATE public.finance_provider_credentials SET status='rejected' WHERE proposal_id=proposed.id AND status='pending';
END IF;
PERFORM public.staff_control_audit(_actor,'FINANCE_'||upper(_kind),'finance_records',result::text,NULL,_payload||jsonb_build_object('subject',_subject),_reason);
RETURN result; END $$;
REVOKE ALL ON FUNCTION public.finance_append_record(uuid,text,text,jsonb,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finance_append_record(uuid,text,text,jsonb,text,uuid) TO service_role;
