-- 0051 (journal idx 39): AML screening, transaction-monitoring alerts, cases, case files and party risk ratings.
-- Additive and idempotent. NOT applied by this branch. Requires 0047/0048 (run_auto_release patch technique).
--
-- Business framing: the licensed partner (bank or PSP) holds funds and owns the AML/CFT programme. Insight collects data,
-- screens, flags and gives the partner and staff evidence and case tools. A prepared case file is "prepared, not filed";
-- filing with the Financial Intelligence Unit is decided by the responsible compliance officer outside Insight.
--
-- Access: RLS on, no party access, staff read by role (admins; operations, finance and view-only staff; NOT support-only
-- staff, who talk to customers: avoids tipping off). Writes only by the server with the service role. Audit triggers.
-- Case decisions (discount / confirm match / close / lift hold) only through aml_case_decide: four-eyes in the database.

CREATE OR REPLACE FUNCTION public.aml_staff_reader(_uid uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT _uid IS NOT NULL AND (public.has_role(_uid, 'admin') OR public.has_role(_uid, 'super_admin')
    OR (public.has_role(_uid, 'staff') AND NOT (public.has_role(_uid, 'support') AND NOT public.has_role(_uid, 'finance'))))
$$;
REVOKE ALL ON FUNCTION public.aml_staff_reader(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.aml_staff_reader(uuid) TO authenticated, service_role;

-- Screening input: nationality as an ISO 3166 alpha-2 code (chosen from a list in the personal-details form). The
-- free-text nationality column stays for display; residence (profiles.country) is never used as nationality.
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS nationality_code text;
ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_nationality_code_check;
ALTER TABLE public.profiles ADD CONSTRAINT profiles_nationality_code_check CHECK (nationality_code IS NULL OR nationality_code ~ '^[A-Z]{2}$');
-- (Locking identity fields after verification is PR #4's F-04 trigger; nationality_code is a plain column it can include.)

-- ── Lists (staff-managed, uploaded as CSV; every upload audited) ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.aml_list_uploads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  list_code text NOT NULL CHECK (list_code ~ '^[a-z0-9_]{2,40}$'),
  file_name text NOT NULL CHECK (length(file_name) <= 200),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  row_count integer NOT NULL,
  replaced_count integer NOT NULL DEFAULT 0,
  uploaded_by uuid NOT NULL,
  reason text NOT NULL CHECK (length(trim(reason)) >= 3 AND length(reason) <= 1000),
  -- append: applied at once (audited); replace / deactivate: proposed, applied only when a second admin approves.
  mode text NOT NULL DEFAULT 'append',
  status text NOT NULL DEFAULT 'applied',
  decided_by uuid,
  decided_at timestamptz,
  decision_note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.aml_list_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  list_code text NOT NULL CHECK (list_code ~ '^[a-z0-9_]{2,40}$'),
  category text NOT NULL CHECK (category IN ('sanctions', 'pep', 'internal_watchlist', 'high_risk_country')),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 300),
  name_normalized text NOT NULL DEFAULT '',
  aliases text[] NOT NULL DEFAULT '{}',
  country text CHECK (country IS NULL OR country ~ '^[A-Z]{2}$'),
  date_of_birth date,
  reference text CHECK (reference IS NULL OR length(reference) <= 300),
  active boolean NOT NULL DEFAULT true,
  upload_id uuid REFERENCES public.aml_list_uploads(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  deactivated_at timestamptz,
  CONSTRAINT aml_country_row_has_country CHECK (category <> 'high_risk_country' OR country IS NOT NULL)
);
-- Upgrade-safe over the first version of this file (columns added later; CHECK constraints re-added by name).
ALTER TABLE public.aml_list_uploads ADD COLUMN IF NOT EXISTS mode text NOT NULL DEFAULT 'append';
ALTER TABLE public.aml_list_uploads ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'applied';
ALTER TABLE public.aml_list_uploads ADD COLUMN IF NOT EXISTS decided_by uuid;
ALTER TABLE public.aml_list_uploads ADD COLUMN IF NOT EXISTS decided_at timestamptz;
ALTER TABLE public.aml_list_uploads ADD COLUMN IF NOT EXISTS decision_note text;
ALTER TABLE public.aml_list_uploads DROP CONSTRAINT IF EXISTS aml_list_uploads_row_count_check;
ALTER TABLE public.aml_list_uploads ADD CONSTRAINT aml_list_uploads_row_count_check CHECK (row_count BETWEEN 0 AND 5000);
ALTER TABLE public.aml_list_uploads DROP CONSTRAINT IF EXISTS aml_list_uploads_mode_check;
ALTER TABLE public.aml_list_uploads ADD CONSTRAINT aml_list_uploads_mode_check CHECK (mode IN ('append', 'replace', 'deactivate'));
ALTER TABLE public.aml_list_uploads DROP CONSTRAINT IF EXISTS aml_list_uploads_status_check;
ALTER TABLE public.aml_list_uploads ADD CONSTRAINT aml_list_uploads_status_check CHECK (status IN ('applied', 'proposed', 'rejected'));
ALTER TABLE public.aml_list_uploads DROP CONSTRAINT IF EXISTS aml_list_maker_checker;
ALTER TABLE public.aml_list_uploads ADD CONSTRAINT aml_list_maker_checker CHECK (decided_by IS NULL OR decided_by <> uploaded_by);
ALTER TABLE public.aml_list_uploads DROP CONSTRAINT IF EXISTS aml_list_mode_status;
ALTER TABLE public.aml_list_uploads ADD CONSTRAINT aml_list_mode_status CHECK (mode <> 'append' OR status = 'applied');
CREATE INDEX IF NOT EXISTS aml_list_entries_active ON public.aml_list_entries(category, active);
CREATE INDEX IF NOT EXISTS aml_list_entries_list ON public.aml_list_entries(list_code, active);

-- ── Cases ───────────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.aml_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref text NOT NULL UNIQUE DEFAULT ('AML-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8))),
  subject_user_id uuid NOT NULL,
  origin text NOT NULL CHECK (origin IN ('screening', 'alert', 'manual')),
  title text NOT NULL CHECK (length(title) BETWEEN 3 AND 300),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'under_review', 'escalated', 'closed')),
  holds_money boolean NOT NULL DEFAULT false,
  assignee_id uuid,
  opened_by uuid,
  decision text CHECK (decision IS NULL OR decision IN ('discounted', 'confirmed_match', 'closed_no_action')),
  proposed_decision text,
  proposed_by uuid,
  proposed_at timestamptz,
  proposed_reason text,
  proposal_version integer NOT NULL DEFAULT 0,
  decided_by uuid,
  decision_proposed_by uuid,
  decided_at timestamptz,
  decision_reason text,
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT aml_case_four_eyes CHECK (decided_by IS NULL OR decision_proposed_by IS NULL OR decided_by <> decision_proposed_by),
  CONSTRAINT aml_case_proposal_complete CHECK ((proposed_decision IS NULL) = (proposed_by IS NULL))
);
CREATE INDEX IF NOT EXISTS aml_cases_subject ON public.aml_cases(subject_user_id, status);
CREATE INDEX IF NOT EXISTS aml_cases_hold ON public.aml_cases(subject_user_id) WHERE holds_money;
CREATE UNIQUE INDEX IF NOT EXISTS aml_one_open_screening_case ON public.aml_cases(subject_user_id) WHERE origin = 'screening' AND status <> 'closed';
-- refund_only (four-eyes): the buyer's refund may go ahead while the release/payout hold on the matched party stays.
ALTER TABLE public.aml_cases ADD COLUMN IF NOT EXISTS refund_allowed boolean NOT NULL DEFAULT false;
-- refund_only is scoped to deals: the deals where the matched subject is the seller or a payout beneficiary (never the
-- buyer, who would receive the refund), fixed when the decision is proposed; future deals are not covered.
ALTER TABLE public.aml_cases ADD COLUMN IF NOT EXISTS refund_deal_ids uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE public.aml_cases ADD COLUMN IF NOT EXISTS proposed_refund_deal_ids uuid[];
ALTER TABLE public.aml_cases DROP CONSTRAINT IF EXISTS aml_cases_proposed_decision_check;
ALTER TABLE public.aml_cases ADD CONSTRAINT aml_cases_proposed_decision_check CHECK (proposed_decision IS NULL OR proposed_decision IN ('discount', 'confirm_match', 'close', 'lift_hold', 'refund_only'));

CREATE TABLE IF NOT EXISTS public.aml_screenings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_user_id uuid NOT NULL,
  trigger text NOT NULL CHECK (trigger IN ('onboarding', 'identity_verification', 'business_verification', 'payout_verification', 'pre_funding', 'pre_release', 'rescreen', 'manual')),
  result text NOT NULL CHECK (result IN ('clear', 'potential_match', 'confirmed_match')),
  disposition text CHECK (disposition IS NULL OR disposition IN ('discounted', 'confirmed_match')),
  top_score numeric NOT NULL DEFAULT 0,
  subjects jsonb NOT NULL DEFAULT '[]'::jsonb,
  matches jsonb NOT NULL DEFAULT '[]'::jsonb,
  flags jsonb NOT NULL DEFAULT '{}'::jsonb,
  providers jsonb NOT NULL DEFAULT '[]'::jsonb,
  case_id uuid REFERENCES public.aml_cases(id),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS aml_screenings_subject ON public.aml_screenings(subject_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.aml_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_code text NOT NULL,
  subject_user_id uuid NOT NULL,
  deal_id uuid,
  severity text NOT NULL CHECK (severity IN ('low', 'medium', 'high')),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_case', 'closed')),
  case_id uuid REFERENCES public.aml_cases(id),
  dedupe_key text NOT NULL UNIQUE CHECK (length(dedupe_key) <= 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.aml_alerts DROP CONSTRAINT IF EXISTS aml_alerts_rule_code_check;
ALTER TABLE public.aml_alerts ADD CONSTRAINT aml_alerts_rule_code_check CHECK (rule_code IN ('large_deal', 'velocity', 'structuring', 'repeat_counterparties', 'high_risk_cross_border', 'new_account_high_amount', 'failed_payments', 'quick_refund_after_funding', 'payout_name_mismatch', 'screening_review'));
CREATE INDEX IF NOT EXISTS aml_alerts_open ON public.aml_alerts(status, created_at DESC);
CREATE INDEX IF NOT EXISTS aml_alerts_subject ON public.aml_alerts(subject_user_id);

-- Append-only case history: notes, evidence links, assignments, status moves, decisions, prepared case files.
CREATE TABLE IF NOT EXISTS public.aml_case_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id uuid NOT NULL REFERENCES public.aml_cases(id),
  author_id uuid,
  kind text NOT NULL CHECK (kind IN ('note', 'evidence_link', 'status_change', 'assignment', 'decision_proposed', 'decision_approved', 'decision_withdrawn', 'alert_linked', 'case_file_prepared', 'system')),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  url text CHECK (url IS NULL OR (url ~ '^https://' AND length(url) <= 1000)),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS aml_case_notes_case ON public.aml_case_notes(case_id, created_at);

-- "Prepare suspicious-activity report": a compiled case file. Recorded as prepared, NEVER as filed.
CREATE TABLE IF NOT EXISTS public.aml_case_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id uuid NOT NULL REFERENCES public.aml_cases(id),
  prepared_by uuid NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'prepared_not_filed' CHECK (status = 'prepared_not_filed'),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Customer risk rating (staff only). Drives rescreen frequency and enhanced-due-diligence prompts.
CREATE TABLE IF NOT EXISTS public.party_risk_ratings (
  id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  user_id uuid PRIMARY KEY,
  level text NOT NULL CHECK (level IN ('low', 'medium', 'high')),
  score integer NOT NULL CHECK (score BETWEEN 0 AND 100),
  factors jsonb NOT NULL DEFAULT '[]'::jsonb,
  edd_required boolean NOT NULL DEFAULT false,
  last_screened_at timestamptz,
  next_rescreen_at timestamptz NOT NULL DEFAULT now(),
  computed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS party_risk_ratings_due ON public.party_risk_ratings(next_rescreen_at);

-- Minimal audit rows for AML tables: identifiers, action and actor only. No names, matches, notes or reasons are copied
-- into audit_logs (every staff level can read the staff history; AML content stays in the RLS-protected AML tables).
CREATE OR REPLACE FUNCTION public.write_aml_audit_log() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r jsonb := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END; ids jsonb;
BEGIN
  ids := jsonb_strip_nulls(jsonb_build_object('id', r->'id', 'case_id', r->'case_id', 'subject_user_id', r->'subject_user_id',
    'user_id', r->'user_id', 'upload_id', r->'upload_id'));
  INSERT INTO public.audit_logs(user_id, action, entity, entity_id, old_value, new_value)
  VALUES (auth.uid(), TG_OP, TG_TABLE_NAME, coalesce(r->>'id', r->>'user_id', ''), CASE WHEN TG_OP <> 'INSERT' THEN ids END, CASE WHEN TG_OP <> 'DELETE' THEN ids END);
  RETURN COALESCE(NEW, OLD);
END $$;
REVOKE EXECUTE ON FUNCTION public.write_aml_audit_log() FROM PUBLIC, anon, authenticated;

-- ── Access: RLS on, staff read by role, no party access, writes by the service role only ─────────────────────────────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['aml_list_uploads', 'aml_list_entries', 'aml_cases', 'aml_screenings', 'aml_alerts', 'aml_case_notes', 'aml_case_files', 'party_risk_ratings'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_staff_read', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (public.aml_staff_reader(auth.uid()))', t || '_staff_read', t);
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', 'audit_' || t, t);
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.write_aml_audit_log()', 'audit_' || t, t);
  END LOOP;
END $$;
REVOKE ALL ON public.aml_case_notes, public.aml_case_files FROM service_role;
GRANT SELECT, INSERT ON public.aml_case_notes, public.aml_case_files TO service_role;  -- append-only
REVOKE ALL ON public.aml_screenings, public.aml_alerts, public.party_risk_ratings FROM service_role;
GRANT SELECT, INSERT, UPDATE ON public.aml_screenings, public.aml_alerts, public.party_risk_ratings TO service_role;  -- no DELETE
-- Cases and lists change only through the SECURITY DEFINER functions below (the server cannot UPDATE them directly, so the
-- transaction flag that lets those functions pass the case guard cannot be used from a plain service-role session).
REVOKE ALL ON public.aml_cases, public.aml_list_entries, public.aml_list_uploads FROM service_role;
GRANT SELECT ON public.aml_cases, public.aml_list_entries, public.aml_list_uploads TO service_role;

-- ── Case guard: closing, decisions and lifting a money hold happen only inside aml_case_decide (four-eyes) ───────────
CREATE OR REPLACE FUNCTION public.aml_cases_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF coalesce(current_setting('insight.aml_decision', true), 'off') = 'on' THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'closed' OR NEW.decision IS NOT NULL OR NEW.decided_by IS NOT NULL THEN RAISE EXCEPTION 'A new AML case starts open and undecided'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'closed' AND NEW.status <> 'closed' THEN RAISE EXCEPTION 'A closed AML case cannot be reopened; open a new case'; END IF;
  IF NEW.status = 'closed' AND OLD.status <> 'closed' THEN RAISE EXCEPTION 'Closing an AML case needs a second staff member (four-eyes)'; END IF;
  IF OLD.holds_money AND NOT NEW.holds_money THEN RAISE EXCEPTION 'Lifting a money hold needs a second staff member (four-eyes)'; END IF;
  IF NEW.decision IS DISTINCT FROM OLD.decision OR NEW.decided_by IS DISTINCT FROM OLD.decided_by OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
     OR NEW.decision_proposed_by IS DISTINCT FROM OLD.decision_proposed_by THEN
    RAISE EXCEPTION 'AML case decisions are recorded only through the four-eyes decision step';
  END IF;
  IF NEW.refund_allowed IS DISTINCT FROM OLD.refund_allowed OR NEW.refund_deal_ids IS DISTINCT FROM OLD.refund_deal_ids OR NEW.proposed_refund_deal_ids IS DISTINCT FROM OLD.proposed_refund_deal_ids THEN
    RAISE EXCEPTION 'Allowing refunds needs a second staff member (four-eyes)';
  END IF;
  IF NEW.proposed_decision IS DISTINCT FROM OLD.proposed_decision OR NEW.proposed_by IS DISTINCT FROM OLD.proposed_by OR NEW.proposal_version IS DISTINCT FROM OLD.proposal_version THEN
    RAISE EXCEPTION 'AML case proposals are recorded only through the proposal step';
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.aml_cases_guard() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS aml_cases_guard ON public.aml_cases;
CREATE TRIGGER aml_cases_guard BEFORE INSERT OR UPDATE ON public.aml_cases FOR EACH ROW EXECUTE FUNCTION public.aml_cases_guard();

-- Opens (or reuses) the open screening case of a subject, puts a money hold on it and links the screening.
CREATE OR REPLACE FUNCTION public.aml_open_screening_case(_subject uuid, _screening uuid, _title text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE cid uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('aml_case:' || _subject::text));
  SELECT id INTO cid FROM public.aml_cases WHERE subject_user_id = _subject AND origin = 'screening' AND status <> 'closed' FOR UPDATE;
  IF cid IS NULL THEN
    INSERT INTO public.aml_cases(subject_user_id, origin, title, holds_money) VALUES (_subject, 'screening', left(_title, 300), true) RETURNING id INTO cid;
    INSERT INTO public.aml_case_notes(case_id, kind, body) VALUES (cid, 'system', 'Opened automatically: potential screening match. Money steps for this party are on hold until a four-eyes decision.');
  ELSE
    UPDATE public.aml_cases SET holds_money = true, updated_at = now() WHERE id = cid;
    INSERT INTO public.aml_case_notes(case_id, kind, body) VALUES (cid, 'system', 'New potential screening match added to this case.');
  END IF;
  UPDATE public.aml_screenings SET case_id = cid WHERE id = _screening;
  RETURN cid;
END $$;
REVOKE ALL ON FUNCTION public.aml_open_screening_case(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.aml_open_screening_case(uuid, uuid, text) TO service_role;

-- Deals a refund_only decision can cover: the subject is the seller or a payout beneficiary, never the buyer (the refund
-- recipient), the deal is not finished, and it is not covered yet.
CREATE OR REPLACE FUNCTION public.aml_refund_only_deals(c public.aml_cases) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(array_agg(d.id ORDER BY d.created_at), '{}') FROM public.deals d
  WHERE d.buyer_id IS DISTINCT FROM c.subject_user_id
    AND (d.seller_id = c.subject_user_id OR EXISTS (SELECT 1 FROM public.deal_payout_splits s WHERE s.deal_id = d.id AND s.beneficiary_id = c.subject_user_id))
    AND d.status::text NOT IN ('released', 'completed', 'refunded', 'partially_refunded', 'cancelled', 'rejected', 'expired', 'closed')
    AND NOT (d.id = ANY(c.refund_deal_ids))
$$;
REVOKE ALL ON FUNCTION public.aml_refund_only_deals(public.aml_cases) FROM PUBLIC, anon, authenticated;
-- For the console (server, service role): the deals a refund_only decision on this case would cover now.
CREATE OR REPLACE FUNCTION public.aml_case_refund_only_deals(_case uuid) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE WHEN c.holds_money AND c.decision IS NOT DISTINCT FROM 'confirmed_match' THEN public.aml_refund_only_deals(c) ELSE '{}'::uuid[] END
  FROM public.aml_cases c WHERE c.id = _case
$$;
REVOKE ALL ON FUNCTION public.aml_case_refund_only_deals(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.aml_case_refund_only_deals(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.aml_decision_allowed(c public.aml_cases, _decision text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(CASE _decision
    WHEN 'discount' THEN c.origin = 'screening' AND c.decision IS NULL AND c.status <> 'closed'
    WHEN 'confirm_match' THEN c.origin = 'screening' AND c.decision IS NULL AND c.status <> 'closed'
    WHEN 'close' THEN c.status <> 'closed'
    WHEN 'lift_hold' THEN c.holds_money AND c.decision IS NOT DISTINCT FROM 'confirmed_match'
    WHEN 'refund_only' THEN c.holds_money AND c.decision IS NOT DISTINCT FROM 'confirmed_match' AND cardinality(public.aml_refund_only_deals(c)) > 0
    ELSE false END, false)
$$;

-- Step 1 of four-eyes: a staff member proposes a decision with a reason (bumps proposal_version).
CREATE OR REPLACE FUNCTION public.aml_case_propose(_case uuid, _actor uuid, _decision text, _reason text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c public.aml_cases; v integer;
BEGIN
  IF NOT public.aml_staff_reader(_actor) OR public.has_role(_actor, 'compliance') AND NOT (public.has_role(_actor, 'admin') OR public.has_role(_actor, 'super_admin')) THEN
    RAISE EXCEPTION 'Your team level cannot decide AML cases';
  END IF;
  IF length(trim(coalesce(_reason, ''))) < 10 THEN RAISE EXCEPTION 'A reason of at least 10 characters is required'; END IF;
  SELECT * INTO c FROM public.aml_cases WHERE id = _case FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'AML case not found'; END IF;
  IF c.subject_user_id = _actor THEN RAISE EXCEPTION 'You cannot decide a case about yourself'; END IF;
  IF c.proposed_decision IS NOT NULL THEN RAISE EXCEPTION 'A decision is already proposed on this case'; END IF;
  IF NOT public.aml_decision_allowed(c, _decision) THEN RAISE EXCEPTION 'This decision is not available for the case in its current state'; END IF;
  PERFORM set_config('insight.aml_decision', 'on', true);
  UPDATE public.aml_cases SET proposed_decision = _decision, proposed_by = _actor, proposed_at = now(), proposed_reason = left(_reason, 2000),
    proposed_refund_deal_ids = CASE WHEN _decision = 'refund_only' THEN public.aml_refund_only_deals(c) ELSE NULL END,
    proposal_version = proposal_version + 1, status = CASE WHEN status = 'open' THEN 'under_review' ELSE status END, updated_at = now()
    WHERE id = c.id RETURNING proposal_version INTO v;
  PERFORM set_config('insight.aml_decision', 'off', true);
  INSERT INTO public.aml_case_notes(case_id, author_id, kind, body) VALUES (c.id, _actor, 'decision_proposed', _decision || ': ' || left(_reason, 3000));
  PERFORM public.staff_control_audit(_actor, 'AML_CASE_PROPOSE', 'aml_cases', c.id::text, NULL, jsonb_build_object('decision', _decision, 'version', v), _reason);
  RETURN v;
END $$;
REVOKE ALL ON FUNCTION public.aml_case_propose(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.aml_case_propose(uuid, uuid, text, text) TO service_role;

-- Step 2: a DIFFERENT staff member approves the exact proposal (version), or the proposal is withdrawn/declined.
CREATE OR REPLACE FUNCTION public.aml_case_decide(_case uuid, _actor uuid, _version integer, _approve boolean, _note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c public.aml_cases; d text; new_status text; new_hold boolean; new_decision text;
BEGIN
  IF NOT public.aml_staff_reader(_actor) OR public.has_role(_actor, 'compliance') AND NOT (public.has_role(_actor, 'admin') OR public.has_role(_actor, 'super_admin')) THEN
    RAISE EXCEPTION 'Your team level cannot decide AML cases';
  END IF;
  IF length(trim(coalesce(_note, ''))) < 3 THEN RAISE EXCEPTION 'A note is required'; END IF;
  SELECT * INTO c FROM public.aml_cases WHERE id = _case FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'AML case not found'; END IF;
  IF c.subject_user_id = _actor THEN RAISE EXCEPTION 'You cannot decide a case about yourself'; END IF;
  IF c.proposed_decision IS NULL THEN RAISE EXCEPTION 'No decision is proposed on this case'; END IF;
  IF c.proposal_version IS DISTINCT FROM _version THEN RAISE EXCEPTION 'The proposal changed since it was reviewed. Review it again'; END IF;
  d := c.proposed_decision;
  PERFORM set_config('insight.aml_decision', 'on', true);
  IF NOT _approve THEN
    UPDATE public.aml_cases SET proposed_decision = NULL, proposed_by = NULL, proposed_at = NULL, proposed_reason = NULL, proposed_refund_deal_ids = NULL, updated_at = now() WHERE id = c.id;
    PERFORM set_config('insight.aml_decision', 'off', true);
    INSERT INTO public.aml_case_notes(case_id, author_id, kind, body) VALUES (c.id, _actor, 'decision_withdrawn', d || ': ' || left(_note, 3000));
    PERFORM public.staff_control_audit(_actor, 'AML_CASE_DECLINE', 'aml_cases', c.id::text, NULL, jsonb_build_object('decision', d), _note);
    RETURN jsonb_build_object('approved', false, 'decision', d);
  END IF;
  IF c.proposed_by = _actor THEN PERFORM set_config('insight.aml_decision', 'off', true); RAISE EXCEPTION 'A second staff member must approve this decision'; END IF;
  IF NOT public.aml_decision_allowed(c, d) THEN PERFORM set_config('insight.aml_decision', 'off', true); RAISE EXCEPTION 'This decision is no longer available for the case'; END IF;
  new_status := CASE d WHEN 'discount' THEN 'closed' WHEN 'confirm_match' THEN 'escalated' WHEN 'close' THEN 'closed' ELSE c.status END;
  new_hold := CASE d WHEN 'discount' THEN false WHEN 'confirm_match' THEN true WHEN 'lift_hold' THEN false
    ELSE (c.decision IS NOT DISTINCT FROM 'confirmed_match' AND c.holds_money) END;
  new_decision := CASE d WHEN 'discount' THEN 'discounted' WHEN 'confirm_match' THEN 'confirmed_match' WHEN 'close' THEN coalesce(c.decision, 'closed_no_action') ELSE c.decision END;
  UPDATE public.aml_cases SET status = new_status, holds_money = new_hold, decision = new_decision, decided_by = _actor, decision_proposed_by = c.proposed_by,
    refund_allowed = CASE WHEN d = 'refund_only' THEN true ELSE refund_allowed END,
    refund_deal_ids = CASE WHEN d = 'refund_only' THEN (SELECT coalesce(array_agg(DISTINCT x), '{}') FROM unnest(refund_deal_ids || coalesce(c.proposed_refund_deal_ids, '{}')) x) ELSE refund_deal_ids END,
    proposed_refund_deal_ids = NULL,
    decided_at = now(), decision_reason = left(_note, 2000), closed_at = CASE WHEN new_status = 'closed' THEN now() ELSE closed_at END,
    proposed_decision = NULL, proposed_by = NULL, proposed_at = NULL, proposed_reason = NULL, updated_at = now() WHERE id = c.id;
  PERFORM set_config('insight.aml_decision', 'off', true);
  IF d = 'discount' THEN UPDATE public.aml_screenings SET disposition = 'discounted' WHERE case_id = c.id AND result = 'potential_match' AND disposition IS NULL; END IF;
  IF d = 'confirm_match' THEN UPDATE public.aml_screenings SET disposition = 'confirmed_match', result = 'confirmed_match' WHERE case_id = c.id AND result = 'potential_match' AND disposition IS NULL; END IF;
  IF new_status = 'closed' THEN UPDATE public.aml_alerts SET status = 'closed', updated_at = now() WHERE case_id = c.id AND status <> 'closed'; END IF;
  INSERT INTO public.aml_case_notes(case_id, author_id, kind, body) VALUES (c.id, _actor, 'decision_approved', d || ' (proposed by another staff member): ' || left(_note, 3000));
  PERFORM public.staff_control_audit(_actor, 'AML_CASE_DECIDE', 'aml_cases', c.id::text, jsonb_build_object('status', c.status, 'holds_money', c.holds_money, 'decision', c.decision),
    jsonb_build_object('status', new_status, 'holds_money', new_hold, 'decision', new_decision, 'proposed_by', c.proposed_by), _note);
  RETURN jsonb_build_object('approved', true, 'decision', d, 'status', new_status, 'holds_money', new_hold);
END $$;
REVOKE ALL ON FUNCTION public.aml_case_decide(uuid, uuid, integer, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.aml_case_decide(uuid, uuid, integer, boolean, text) TO service_role;

-- ── Money hold: a party with an open potential or confirmed match cannot fund, be paid out or be released to ─────────
CREATE OR REPLACE FUNCTION public.aml_party_on_hold(_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT _user IS NOT NULL AND EXISTS (SELECT 1 FROM public.aml_cases WHERE subject_user_id = _user AND holds_money)
$$;
REVOKE ALL ON FUNCTION public.aml_party_on_hold(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.aml_party_on_hold(uuid) TO service_role;

-- A confirmed match still on hold freezes refunds on a deal (pending the compliance officer); potential matches do not.
--  * the refund recipient (the buyer) has a confirmed match: ALWAYS frozen (refund_only never covers this);
--  * the seller or a payout beneficiary has one: frozen unless a four-eyes refund_only decision covers THIS deal.
CREATE OR REPLACE FUNCTION public.aml_refund_frozen(_deal uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.deals d JOIN public.aml_cases c ON c.holds_money AND c.decision = 'confirmed_match'
    WHERE d.id = _deal AND (
      c.subject_user_id = d.buyer_id
      OR ((c.subject_user_id = d.seller_id OR EXISTS (SELECT 1 FROM public.deal_payout_splits s WHERE s.deal_id = d.id AND s.beneficiary_id = c.subject_user_id))
          AND NOT (_deal = ANY(c.refund_deal_ids)))))
$$;
REVOKE ALL ON FUNCTION public.aml_refund_frozen(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.aml_refund_frozen(uuid) TO service_role;
-- Kept for compatibility with the first versions (any confirmed match on hold, ignoring refund_only).
CREATE OR REPLACE FUNCTION public.aml_party_frozen(_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT _user IS NOT NULL AND EXISTS (SELECT 1 FROM public.aml_cases WHERE subject_user_id = _user AND holds_money AND decision = 'confirmed_match')
$$;
REVOKE ALL ON FUNCTION public.aml_party_frozen(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.aml_party_frozen(uuid) TO service_role;

-- Buyer, seller or any payout-split beneficiary (auction owner and organiser legs) on hold.
CREATE OR REPLACE FUNCTION public.aml_deal_on_hold(_deal uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.deals d WHERE d.id = _deal AND (public.aml_party_on_hold(d.buyer_id) OR public.aml_party_on_hold(d.seller_id)))
      OR EXISTS (SELECT 1 FROM public.deal_payout_splits s WHERE s.deal_id = _deal AND public.aml_party_on_hold(s.beneficiary_id))
$$;
REVOKE ALL ON FUNCTION public.aml_deal_on_hold(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.aml_deal_on_hold(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.guard_money_during_aml_hold() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d record; beneficiary uuid;
BEGIN
  IF NEW.status NOT IN ('pending', 'processing', 'succeeded') THEN RETURN NEW; END IF;
  IF NEW.kind = 'refund' THEN
    IF TG_OP = 'UPDATE' THEN RETURN NEW; END IF;
    IF public.aml_refund_frozen(NEW.deal_id) THEN
      RAISE EXCEPTION 'Refund frozen: a confirmed compliance match is waiting for the compliance officer';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.kind NOT IN ('funding', 'release') THEN RETURN NEW; END IF;
  -- Automatic releases (no actor, or the auto-release job's key) never pay a deal with a confirmed-match party, even after
  -- lift_hold: milestone and retention jobs included, not only run_auto_release.
  IF TG_OP = 'INSERT' AND NEW.kind = 'release' AND (NEW.created_by IS NULL OR coalesce(NEW.idempotency_key, '') LIKE '%-RELEASE-AUTO')
     AND public.aml_deal_auto_release_blocked(NEW.deal_id) THEN
    RAISE EXCEPTION 'Money step paused: automatic release is not allowed for this deal (compliance review)';
  END IF;
  -- Release confirmations: only the change to succeeded is checked (a payout cannot complete while on hold).
  IF TG_OP = 'UPDATE' AND (NEW.kind <> 'release' OR NEW.status <> 'succeeded' OR OLD.status = 'succeeded') THEN RETURN NEW; END IF;
  SELECT buyer_id, seller_id INTO d FROM public.deals WHERE id = NEW.deal_id;
  IF NEW.payout_split_id IS NOT NULL THEN SELECT beneficiary_id INTO beneficiary FROM public.deal_payout_splits WHERE id = NEW.payout_split_id; END IF;
  IF public.aml_party_on_hold(d.buyer_id) OR public.aml_party_on_hold(d.seller_id) OR public.aml_party_on_hold(beneficiary) THEN
    RAISE EXCEPTION 'Money step paused: compliance review in progress for a party of this deal';
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.guard_money_during_aml_hold() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS guard_money_during_aml_hold ON public.deal_transactions;
CREATE TRIGGER guard_money_during_aml_hold BEFORE INSERT OR UPDATE OF status ON public.deal_transactions
  FOR EACH ROW EXECUTE FUNCTION public.guard_money_during_aml_hold();

-- Automatic release never pays a party with a confirmed match (even after lift_hold: a person then releases by hand).
CREATE OR REPLACE FUNCTION public.aml_party_confirmed(_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT _user IS NOT NULL AND EXISTS (SELECT 1 FROM public.aml_cases WHERE subject_user_id = _user AND decision = 'confirmed_match')
$$;
CREATE OR REPLACE FUNCTION public.aml_deal_auto_release_blocked(_deal uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.aml_deal_on_hold(_deal)
      OR EXISTS (SELECT 1 FROM public.deals d WHERE d.id = _deal AND (public.aml_party_confirmed(d.seller_id) OR public.aml_party_confirmed(d.buyer_id)))
      OR EXISTS (SELECT 1 FROM public.deal_payout_splits s WHERE s.deal_id = _deal AND public.aml_party_confirmed(s.beneficiary_id))
$$;
REVOKE ALL ON FUNCTION public.aml_party_confirmed(uuid), public.aml_deal_auto_release_blocked(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.aml_party_confirmed(uuid), public.aml_deal_auto_release_blocked(uuid) TO service_role;

-- Auto-release skips such deals, so one held party never aborts the whole job (0006/0048 technique: patch the live
-- definition). Matches the deadline condition in any letter case/spacing, so it also applies to a later rewrite of
-- run_auto_release; re-run this block after any migration that replaces the function. Upgrades the first version.
DO $$
DECLARE def text; patched text;
BEGIN
  SELECT pg_get_functiondef(oid) INTO def FROM pg_proc WHERE oid = 'public.run_auto_release()'::regprocedure;
  IF position('aml_deal_auto_release_blocked' in def) > 0 THEN RETURN; END IF;
  -- First version of this file added a buyer/seller-only clause: remove it (the new check covers it).
  def := replace(def, E'\n           AND NOT public.aml_party_on_hold(deals.buyer_id) AND NOT public.aml_party_on_hold(deals.seller_id)', '');
  IF position('aml_deal_on_hold(deals.id)' in def) > 0 THEN
    patched := replace(def, 'aml_deal_on_hold(deals.id)', 'aml_deal_auto_release_blocked(deals.id)');
  ELSE
    patched := regexp_replace(def, '(auto_release_at\s*<=\s*now\(\))', '\1 AND NOT public.aml_deal_auto_release_blocked(deals.id)', 'i');
  END IF;
  IF patched = def OR position('aml_deal_auto_release_blocked' in patched) = 0 THEN RAISE EXCEPTION 'Unexpected auto-release function; refusing to alter it'; END IF;
  EXECUTE patched;
END $$;

-- ── Case changes outside decisions (server calls these; the service role has no direct UPDATE on aml_cases) ─────────
CREATE OR REPLACE FUNCTION public.aml_case_staff_check(_actor uuid) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.aml_staff_reader(_actor) OR (public.has_role(_actor, 'compliance') AND NOT (public.has_role(_actor, 'admin') OR public.has_role(_actor, 'super_admin'))) THEN
    RAISE EXCEPTION 'Your team level cannot work on AML cases';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.aml_case_create(_actor uuid, _subject uuid, _origin text, _title text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE cid uuid;
BEGIN
  PERFORM public.aml_case_staff_check(_actor);
  IF _origin NOT IN ('alert', 'manual') THEN RAISE EXCEPTION 'Screening cases are opened by screening'; END IF;
  INSERT INTO public.aml_cases(subject_user_id, origin, title, opened_by) VALUES (_subject, _origin, left(_title, 300), _actor) RETURNING id INTO cid;
  RETURN cid;
END $$;

CREATE OR REPLACE FUNCTION public.aml_case_assign(_actor uuid, _case uuid, _assignee uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.aml_case_staff_check(_actor);
  IF _assignee IS NOT NULL AND NOT public.aml_staff_reader(_assignee) THEN RAISE EXCEPTION 'Assign the case to a staff member with AML access'; END IF;
  UPDATE public.aml_cases SET assignee_id = _assignee, updated_at = now() WHERE id = _case AND status <> 'closed';
  IF NOT FOUND THEN RAISE EXCEPTION 'AML case not found or closed'; END IF;
  INSERT INTO public.aml_case_notes(case_id, author_id, kind, body) VALUES (_case, _actor, 'assignment', CASE WHEN _assignee IS NULL THEN 'Unassigned' ELSE 'Assigned to ' || _assignee::text END);
END $$;

CREATE OR REPLACE FUNCTION public.aml_case_set_status(_actor uuid, _case uuid, _status text, _reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE old_status text;
BEGIN
  PERFORM public.aml_case_staff_check(_actor);
  IF _status NOT IN ('open', 'under_review', 'escalated') THEN RAISE EXCEPTION 'Closing a case needs a four-eyes decision'; END IF;
  IF length(trim(coalesce(_reason, ''))) < 3 THEN RAISE EXCEPTION 'A reason is required'; END IF;
  SELECT status INTO old_status FROM public.aml_cases WHERE id = _case FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'AML case not found'; END IF;
  IF old_status = 'closed' THEN RAISE EXCEPTION 'A closed AML case cannot be reopened; open a new case'; END IF;
  UPDATE public.aml_cases SET status = _status, updated_at = now() WHERE id = _case;
  INSERT INTO public.aml_case_notes(case_id, author_id, kind, body) VALUES (_case, _actor, 'status_change', old_status || ' -> ' || _status || ': ' || left(_reason, 3000));
END $$;

CREATE OR REPLACE FUNCTION public.aml_case_touch(_case uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$ UPDATE public.aml_cases SET updated_at = now() WHERE id = _case $$;

REVOKE ALL ON FUNCTION public.aml_case_staff_check(uuid), public.aml_case_create(uuid, uuid, text, text), public.aml_case_assign(uuid, uuid, uuid),
  public.aml_case_set_status(uuid, uuid, text, text), public.aml_case_touch(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.aml_case_create(uuid, uuid, text, text), public.aml_case_assign(uuid, uuid, uuid),
  public.aml_case_set_status(uuid, uuid, text, text), public.aml_case_touch(uuid) TO service_role;

-- ── Lists: one atomic function per change; replace and deactivate need a second admin (maker-checker) ──────────────
-- _rows: jsonb array of {name, category, country, aliases[], date_of_birth, reference, name_normalized}.
CREATE OR REPLACE FUNCTION public.aml_list_stage(_actor uuid, _list_code text, _file_name text, _sha256 text, _reason text, _mode text, _rows jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE up uuid; n integer := coalesce(jsonb_array_length(_rows), 0);
BEGIN
  IF NOT (public.has_role(_actor, 'admin') OR public.has_role(_actor, 'super_admin')) THEN RAISE EXCEPTION 'Only an admin can change screening lists'; END IF;
  IF _mode NOT IN ('append', 'replace', 'deactivate') THEN RAISE EXCEPTION 'Unknown list change'; END IF;
  IF _mode = 'deactivate' AND n > 0 THEN RAISE EXCEPTION 'Deactivating a list takes no rows'; END IF;
  IF _mode <> 'deactivate' AND n = 0 THEN RAISE EXCEPTION 'The file has no rows'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('aml_list:' || _list_code));
  IF _mode <> 'append' AND EXISTS (SELECT 1 FROM public.aml_list_uploads WHERE list_code = _list_code AND status = 'proposed') THEN
    RAISE EXCEPTION 'A change to this list is already waiting for a second admin';
  END IF;
  INSERT INTO public.aml_list_uploads(list_code, file_name, sha256, row_count, uploaded_by, reason, mode, status)
    VALUES (_list_code, _file_name, _sha256, n, _actor, _reason, _mode, CASE WHEN _mode = 'append' THEN 'applied' ELSE 'proposed' END) RETURNING id INTO up;
  INSERT INTO public.aml_list_entries(list_code, category, name, name_normalized, aliases, country, date_of_birth, reference, active, upload_id)
    SELECT _list_code, r->>'category', r->>'name', coalesce(r->>'name_normalized', ''),
      coalesce(ARRAY(SELECT jsonb_array_elements_text(coalesce(r->'aliases', '[]'::jsonb))), '{}'),
      nullif(r->>'country', ''), nullif(r->>'date_of_birth', '')::date, nullif(r->>'reference', ''), _mode = 'append', up
    FROM jsonb_array_elements(coalesce(_rows, '[]'::jsonb)) r;
  PERFORM public.staff_control_audit(_actor, 'AML_LIST_' || upper(_mode), 'aml_list_uploads', up::text, NULL,
    jsonb_build_object('list_code', _list_code, 'rows', n, 'sha256', _sha256, 'status', CASE WHEN _mode = 'append' THEN 'applied' ELSE 'proposed' END), _reason);
  RETURN up;
END $$;

CREATE OR REPLACE FUNCTION public.aml_list_decide(_actor uuid, _upload uuid, _approve boolean, _note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE u public.aml_list_uploads; replaced integer := 0;
BEGIN
  IF NOT (public.has_role(_actor, 'admin') OR public.has_role(_actor, 'super_admin')) THEN RAISE EXCEPTION 'Only an admin can change screening lists'; END IF;
  IF length(trim(coalesce(_note, ''))) < 3 THEN RAISE EXCEPTION 'A note is required'; END IF;
  SELECT * INTO u FROM public.aml_list_uploads WHERE id = _upload FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'List change not found'; END IF;
  IF u.status <> 'proposed' THEN RAISE EXCEPTION 'This list change was already decided'; END IF;
  IF _approve AND u.uploaded_by = _actor THEN RAISE EXCEPTION 'A second admin must approve this list change'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('aml_list:' || u.list_code));
  IF _approve THEN
    UPDATE public.aml_list_entries SET active = false, deactivated_at = now() WHERE list_code = u.list_code AND active AND upload_id IS DISTINCT FROM u.id;
    GET DIAGNOSTICS replaced = ROW_COUNT;
    UPDATE public.aml_list_entries SET active = true WHERE upload_id = u.id;
  ELSE
    UPDATE public.aml_list_entries SET deactivated_at = now() WHERE upload_id = u.id AND NOT active;
  END IF;
  UPDATE public.aml_list_uploads SET status = CASE WHEN _approve THEN 'applied' ELSE 'rejected' END, decided_by = CASE WHEN _approve THEN _actor END,
    decided_at = now(), decision_note = left(_note, 1000), replaced_count = replaced WHERE id = u.id;
  PERFORM public.staff_control_audit(_actor, CASE WHEN _approve THEN 'AML_LIST_APPROVE' ELSE 'AML_LIST_REJECT' END, 'aml_list_uploads', u.id::text, NULL,
    jsonb_build_object('list_code', u.list_code, 'mode', u.mode, 'deactivated', replaced), _note);
  RETURN jsonb_build_object('approved', _approve, 'deactivated', replaced, 'activated', CASE WHEN _approve THEN u.row_count ELSE 0 END);
END $$;
REVOKE ALL ON FUNCTION public.aml_list_stage(uuid, text, text, text, text, text, jsonb), public.aml_list_decide(uuid, uuid, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.aml_list_stage(uuid, text, text, text, text, text, jsonb), public.aml_list_decide(uuid, uuid, boolean, text) TO service_role;

-- Explicit installation probe for the server: 'all' / 'none' / 'partial' over EVERY required AML table. The server
-- fails open only for 'none' (migration not applied); 'partial' fails closed.
CREATE OR REPLACE FUNCTION public.aml_install_state() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN n = 8 THEN 'all' WHEN n = 0 THEN 'none' ELSE 'partial' END FROM (
    SELECT count(*) FILTER (WHERE to_regclass('public.' || t) IS NOT NULL) AS n
    FROM unnest(ARRAY['aml_list_uploads', 'aml_list_entries', 'aml_cases', 'aml_screenings', 'aml_alerts', 'aml_case_notes', 'aml_case_files', 'party_risk_ratings']) t) x
$$;
CREATE OR REPLACE FUNCTION public.aml_installed() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT public.aml_install_state() = 'all' $$;
REVOKE ALL ON FUNCTION public.aml_install_state(), public.aml_installed() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.aml_install_state(), public.aml_installed() TO service_role;

-- Cancelling a deal that is still waiting for funding, with the refund of any funding already received, in ONE locked
-- step: either the deal is cancelled AND the refund is recorded, or nothing changes. If a confirmed compliance match
-- freezes the refund, the deal stays as it is (the server alerts staff). Isolated from other cancellation code.
CREATE OR REPLACE FUNCTION public.aml_cancel_pending_deal(_deal uuid, _actor uuid, _refund_key text, _note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d public.deals; f record; refunds uuid[] := '{}'; rid uuid; n integer := 0; pending integer;
BEGIN
  SELECT * INTO d FROM public.deals WHERE id = _deal FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Deal not found'; END IF;
  IF d.status::text <> 'pending_funding' THEN RAISE EXCEPTION 'This deal is no longer waiting for funding'; END IF;
  -- Lock every money-in row of the deal (a confirmation cannot land halfway), refuse while one is still in progress.
  PERFORM 1 FROM public.deal_transactions WHERE deal_id = _deal AND kind = 'funding' FOR UPDATE;
  SELECT count(*) INTO pending FROM public.deal_transactions WHERE deal_id = _deal AND kind = 'funding' AND status IN ('pending', 'processing');
  IF pending > 0 THEN RAISE EXCEPTION 'Funding in progress, try again in a few minutes'; END IF;
  IF EXISTS (SELECT 1 FROM public.deal_transactions WHERE deal_id = _deal AND kind = 'funding' AND status = 'succeeded') AND public.aml_refund_frozen(_deal) THEN
    RETURN jsonb_build_object('status', 'refund_frozen');
  END IF;
  UPDATE public.deals SET status = 'cancelled', cancelled_at = now() WHERE id = _deal;
  -- One refund per succeeded money-in (keys stay stable for retries).
  FOR f IN SELECT id, amount, currency FROM public.deal_transactions WHERE deal_id = _deal AND kind = 'funding' AND status = 'succeeded' ORDER BY created_at, id LOOP
    n := n + 1;
    INSERT INTO public.deal_transactions(deal_id, kind, amount, currency, status, provider, original_transaction_id, idempotency_key, note, created_by)
      VALUES (_deal, 'refund', f.amount, f.currency, 'processing', 'manual', f.id, CASE WHEN n = 1 THEN _refund_key ELSE _refund_key || '-' || n END, left(_note, 500), _actor)
      RETURNING id INTO rid;
    refunds := refunds || rid;
  END LOOP;
  RETURN jsonb_build_object('status', 'cancelled', 'refund_id', refunds[1], 'refund_ids', to_jsonb(refunds));
END $$;
REVOKE ALL ON FUNCTION public.aml_cancel_pending_deal(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.aml_cancel_pending_deal(uuid, uuid, text, text) TO service_role;

-- A change of name, date of birth or nationality code asks for a rescreen at the next scheduled run (marker: the rating's
-- next_rescreen_at moves to now; parties without a rating are already due).
CREATE OR REPLACE FUNCTION public.aml_profile_rescreen_marker() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.full_name IS DISTINCT FROM OLD.full_name OR NEW.date_of_birth IS DISTINCT FROM OLD.date_of_birth OR NEW.nationality_code IS DISTINCT FROM OLD.nationality_code THEN
    UPDATE public.party_risk_ratings SET next_rescreen_at = now() WHERE user_id = NEW.id;
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.aml_profile_rescreen_marker() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS aml_profile_rescreen_marker ON public.profiles;
CREATE TRIGGER aml_profile_rescreen_marker AFTER UPDATE OF full_name, date_of_birth, nationality_code ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.aml_profile_rescreen_marker();

-- Parties due for (re)screening: never rated, or past next_rescreen_at (used by the scheduled job, oldest first).
CREATE OR REPLACE FUNCTION public.aml_parties_due(_limit integer) RETURNS TABLE(user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p.id FROM public.profiles p LEFT JOIN public.party_risk_ratings r ON r.user_id = p.id
  WHERE coalesce(trim(p.full_name), '') <> '' AND (r.user_id IS NULL OR r.next_rescreen_at <= now())
  ORDER BY r.next_rescreen_at NULLS FIRST, p.created_at
  LIMIT least(greatest(_limit, 1), 200)
$$;
REVOKE ALL ON FUNCTION public.aml_parties_due(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.aml_parties_due(integer) TO service_role;
