-- 0050 (journal idx 38): staff two-step reset requests (four-eyes) and compliance settings changed only through
-- approved finance proposals. Additive and idempotent. NOT applied by this branch.
--
-- 1. mfa_reset_requests: an admin proposes removing a staff member's authenticator factor (lost phone) with a reason;
--    a second, independent admin approves (server also runs assertIndependentApprover). The server then removes the
--    factor through the Auth admin API and marks the request completed. Service role writes only; admins read.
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
  CONSTRAINT mfa_reset_not_self CHECK (proposed_by <> target_user_id),
  CONSTRAINT mfa_reset_four_eyes CHECK (decided_by IS NULL OR (decided_by <> proposed_by AND decided_by <> target_user_id)),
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

CREATE OR REPLACE FUNCTION public.mfa_reset_propose(_actor uuid, _target uuid, _reason text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE result uuid;
BEGIN
  IF NOT (public.has_role(_actor, 'admin') OR public.has_role(_actor, 'super_admin')) THEN RAISE EXCEPTION 'Only an admin can do this'; END IF;
  IF _actor = _target THEN RAISE EXCEPTION 'You cannot reset your own two-step verification'; END IF;
  IF NOT (public.has_role(_target, 'admin') OR public.has_role(_target, 'super_admin') OR public.has_role(_target, 'staff')) THEN
    RAISE EXCEPTION 'Two-step resets are for staff accounts; customers are helped by support after identity checks';
  END IF;
  IF length(trim(coalesce(_reason, ''))) < 10 THEN RAISE EXCEPTION 'A reason of at least 10 characters is required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('mfa_reset:' || _target::text));
  IF EXISTS (SELECT 1 FROM public.mfa_reset_requests WHERE target_user_id = _target AND status = 'proposed') THEN
    RAISE EXCEPTION 'A reset for this person is already waiting for approval';
  END IF;
  INSERT INTO public.mfa_reset_requests(target_user_id, proposed_by, reason) VALUES (_target, _actor, _reason) RETURNING id INTO result;
  PERFORM public.staff_control_audit(_actor, 'MFA_RESET_PROPOSE', 'mfa_reset_requests', result::text, NULL, jsonb_build_object('target', _target), _reason);
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.mfa_reset_propose(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mfa_reset_propose(uuid, uuid, text) TO service_role;

-- Locks the request, re-checks the four-eyes rule and decides it once.
CREATE OR REPLACE FUNCTION public.mfa_reset_decide(_actor uuid, _request uuid, _approve boolean, _note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.mfa_reset_requests;
BEGIN
  IF NOT (public.has_role(_actor, 'admin') OR public.has_role(_actor, 'super_admin')) THEN RAISE EXCEPTION 'Only an admin can do this'; END IF;
  SELECT * INTO r FROM public.mfa_reset_requests WHERE id = _request FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reset request not found'; END IF;
  IF r.status <> 'proposed' THEN RAISE EXCEPTION 'This reset request was already decided'; END IF;
  IF _approve AND (r.proposed_by = _actor OR r.target_user_id = _actor) THEN RAISE EXCEPTION 'A second admin must approve this reset'; END IF;
  IF r.target_user_id = _actor THEN RAISE EXCEPTION 'You cannot decide your own reset'; END IF;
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

ALTER TABLE public.finance_records DROP CONSTRAINT IF EXISTS finance_records_kind_check;
ALTER TABLE public.finance_records ADD CONSTRAINT finance_records_kind_check CHECK (kind IN ('provider_proposal','routing_proposal','approval','reconciliation_import','reconciliation_resolution','routing_simulation','export','price_book_proposal','routing_table_proposal','routing_mode_proposal','provider_profile_proposal','provider_jobs_proposal','provider_limits_proposal','credential_proposal','rejection','connection_test','compliance_settings_proposal'));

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
