-- 0057 (security review 23 Dec 2026, journal idx 45): four-eyes money controls, per-user rate limits, leftover cleanup.
-- Requires 0050 (compliance_settings_proposal) and 0053 (apply_staff_aal2_policy).
-- F-12  Fee waivers (special fee offers), settlement confirmations and refunds of payments confirmed on closed deals
--       become maker-checker proposals in finance_records (at most one open proposal per item):
--       finance staff propose, a second, independent admin approves (assertIndependentApprover in the server, proposer
--       never approves in this function). The approved fee offer is applied here, only while the deal awaits funding.
-- F-14/F-15  Service-only per-user rate limit (AI endpoints, party notifications).
-- F-10  The temporary marketing endpoint is removed in code; its job table is dropped and its bucket made private.
-- F-23  sec_cron_secret_to_vault() moves the cron bearer secret out of cron.job into Supabase Vault (run by the founder
--       after creating the Vault secret; see docs/finance-center/STATUS.md). Lovable's managed cron jobs may be rewritten
--       with a plaintext secret when Lovable regenerates them: run the function again after any such change.
-- Idempotent.

-- F-12: new proposal kinds.
-- Same NOT VALID technique as 0050: new rows are checked; kinds outside the list are reported, not rejected.
do $$
declare allowed text[] := array['provider_proposal','routing_proposal','approval','reconciliation_import','reconciliation_resolution','routing_simulation','export','price_book_proposal','routing_table_proposal','routing_mode_proposal','provider_profile_proposal','provider_jobs_proposal','provider_limits_proposal','credential_proposal','rejection','connection_test','compliance_settings_proposal','fee_override_proposal','settlement_proposal','refund_proposal'];
  unknown text;
begin
  select string_agg(distinct kind, ', ') into unknown from public.finance_records where not (kind = any(allowed));
  alter table public.finance_records drop constraint if exists finance_records_kind_check;
  if unknown is null then
    execute format('alter table public.finance_records add constraint finance_records_kind_check check (kind = any (%L::text[]))', allowed);
  else
    raise warning 'finance_records has kinds outside the known list (%); constraint added NOT VALID', unknown;
    execute format('alter table public.finance_records add constraint finance_records_kind_check check (kind = any (%L::text[])) not valid', allowed);
  end if;
end $$;

-- Same as 0050 (compliance_settings_proposal branch kept) plus the money proposal kinds.
create or replace function public.finance_append_record(_actor uuid, _kind text, _subject text, _payload jsonb, _reason text, _key uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare result uuid; proposed public.finance_records; oldrecord public.finance_records; admin_role boolean; changed integer;
  ftx public.deal_transactions; d public.deals; s jsonb;
  admin_proposal_kinds text[] := array['provider_proposal','routing_proposal','price_book_proposal','routing_table_proposal','routing_mode_proposal','provider_profile_proposal','provider_jobs_proposal','provider_limits_proposal','credential_proposal','compliance_settings_proposal'];
  money_proposal_kinds text[] := array['fee_override_proposal','settlement_proposal','refund_proposal'];
  proposal_kinds text[] := admin_proposal_kinds || money_proposal_kinds;
begin
admin_role := public.has_role(_actor,'admin') or public.has_role(_actor,'super_admin');
if not (admin_role or public.has_role(_actor,'staff')) then raise exception 'Forbidden'; end if;
if not admin_role and (public.has_role(_actor,'compliance') or (public.has_role(_actor,'support') and not public.has_role(_actor,'finance'))) then raise exception 'Finance capability required'; end if;
if (_kind = any(admin_proposal_kinds) or _kind in ('approval','rejection','connection_test')) and not admin_role then raise exception 'Admin capability required'; end if;
if length(trim(_reason))<3 or length(_reason)>2000 then raise exception 'Reason required'; end if;
if octet_length(_payload::text)>500000 then raise exception 'Record too large'; end if;
perform pg_advisory_xact_lock(hashtext(_actor::text||_key::text));
select * into oldrecord from public.finance_records where actor_id=_actor and idempotency_key=_key;
if found then if oldrecord.kind<>_kind or oldrecord.subject_id<>_subject or oldrecord.payload<>_payload or oldrecord.reason<>_reason then raise exception 'Idempotency conflict'; end if; return oldrecord.id; end if;
if _kind in ('approval','rejection') then
 select * into proposed from public.finance_records where id::text=_subject for update;
 if not found or not (proposed.kind = any(proposal_kinds)) then raise exception 'Proposal missing'; end if;
 if exists (select 1 from public.finance_records where subject_id=_subject and kind in ('approval','rejection')) then raise exception 'Proposal already decided'; end if;
 if _kind='approval' and proposed.actor_id=_actor then raise exception 'Independent approver required'; end if;
end if;
if (_kind = any(proposal_kinds)) and (_payload->>'environment' is distinct from 'sandbox' or coalesce((_payload->>'live')::boolean,false)) then raise exception 'Live operations disabled'; end if;
if _kind = 'fee_override_proposal' and (_payload->>'deal_id' is null or _payload->>'deal_id' <> _subject) then raise exception 'Fee proposal must name its deal'; end if;
if _kind in ('settlement_proposal', 'refund_proposal') and (_payload->>'transaction_id' is null or _payload->>'transaction_id' <> _subject) then
  raise exception 'Money proposal must name its transaction';
end if;
-- L5: at most one open (undecided) money proposal per kind and subject.
if _kind = any(money_proposal_kinds) then
  perform pg_advisory_xact_lock(hashtext('sec-money-proposal:' || _kind || ':' || _subject));
  if exists (select 1 from public.finance_records p where p.kind = _kind and p.subject_id = _subject
             and not exists (select 1 from public.finance_records x where x.subject_id = p.id::text and x.kind in ('approval', 'rejection'))) then
    raise exception 'An open proposal already exists for this item; approve or reject it first';
  end if;
end if;
insert into public.finance_records(actor_id,kind,subject_id,payload,reason,idempotency_key) values(_actor,_kind,_subject,_payload,_reason,_key) returning id into result;
if _kind='approval' and proposed.kind='routing_mode_proposal' then
  update public.platform_settings set routing_mode = proposed.payload->>'mode', updated_at = now() where id = true;
end if;
if _kind='approval' and proposed.kind='compliance_settings_proposal' then
  s := coalesce(proposed.payload->'settings', '{}'::jsonb);
  update public.platform_settings set
    aml_rules = case when s ? 'aml_rules' then s->'aml_rules' else aml_rules end,
    customer_mfa_release_threshold_sar = case when s ? 'customer_mfa_release_threshold_sar' then (s->>'customer_mfa_release_threshold_sar')::numeric else customer_mfa_release_threshold_sar end,
    record_retention_years = case when s ? 'record_retention_years' then (s->>'record_retention_years')::integer else record_retention_years end,
    updated_at = now()
  where id = true;
end if;
if _kind='approval' and proposed.kind='fee_override_proposal' then
  update public.deals set fee_override_percent = nullif(proposed.payload->>'percent','')::numeric,
    fee_override_flat = nullif(proposed.payload->>'flat','')::numeric, fee_override_note = proposed.payload->>'note',
    fee_override_by = proposed.actor_id
    where id = (proposed.payload->>'deal_id')::uuid and status = 'pending_funding';
  get diagnostics changed = row_count;
  if changed = 0 then raise exception 'The deal is no longer waiting for funding, so its fee can no longer change'; end if;
end if;
-- L6: refund of a payment confirmed after the deal was closed, created in the same transaction as the approval.
if _kind='approval' and proposed.kind='refund_proposal' then
  select * into ftx from public.deal_transactions where id = (proposed.payload->>'transaction_id')::uuid for update;
  if not found or ftx.kind <> 'funding' or ftx.status <> 'succeeded' then raise exception 'The confirmed payment was not found'; end if;
  select * into d from public.deals where id = ftx.deal_id for update;
  if d.status not in ('cancelled', 'rejected', 'refunded', 'partially_refunded', 'released', 'completed') then
    raise exception 'Only a payment confirmed on a closed deal is refunded this way';
  end if;
  if exists (select 1 from public.deal_transactions where original_transaction_id = ftx.id and kind = 'refund' and status in ('pending', 'processing', 'succeeded')) then
    raise exception 'A refund already exists for this payment';
  end if;
  insert into public.deal_transactions(deal_id, kind, amount, fee, currency, status, provider, original_transaction_id, idempotency_key, note, created_by)
    values (ftx.deal_id, 'refund', ftx.amount, 0, ftx.currency, 'processing', 'manual', ftx.id, d.ref || '-REFUND-LATE-' || left(ftx.id::text, 8),
      'Refund of a payment confirmed after the deal closed (approved by a second staff member)', _actor);
end if;
if proposed.kind='credential_proposal' and _kind='approval' then
  if proposed.payload->>'action' = 'remove' then
    update public.finance_provider_credentials set status='removed' where provider=proposed.payload->>'provider' and environment=proposed.payload->>'credential_environment' and field=proposed.payload->>'field' and status='active';
  else
    update public.finance_provider_credentials set status='superseded' where provider=proposed.payload->>'provider' and environment=proposed.payload->>'credential_environment' and field=proposed.payload->>'field' and status='active';
    update public.finance_provider_credentials set status='active' where proposal_id=proposed.id and status='pending';
  end if;
end if;
if proposed.kind='credential_proposal' and _kind='rejection' then
  update public.finance_provider_credentials set status='rejected' where proposal_id=proposed.id and status='pending';
end if;
perform public.staff_control_audit(_actor,'FINANCE_'||upper(_kind),'finance_records',result::text,null,_payload||jsonb_build_object('subject',_subject),_reason);
return result; end $$;
revoke all on function public.finance_append_record(uuid, text, text, jsonb, text, uuid) from public, anon, authenticated;
grant execute on function public.finance_append_record(uuid, text, text, jsonb, text, uuid) to service_role;

-- F-14 / F-15: per-user rate limit (sliding window), service-only.
create table if not exists public.sec_rate_limit_events (
  id bigserial primary key, user_id uuid not null, bucket text not null, created_at timestamptz not null default now());
create index if not exists sec_rate_limit_events_lookup on public.sec_rate_limit_events (user_id, bucket, created_at desc);
alter table public.sec_rate_limit_events enable row level security;
-- 0053 rule: every RLS table gets the staff two-step restrictive policy (no permissive policy exists: service only).
do $$ begin if to_regprocedure('public.apply_staff_aal2_policy(regclass)') is not null then perform public.apply_staff_aal2_policy('public.sec_rate_limit_events'); end if; end $$;
revoke all on table public.sec_rate_limit_events from public, anon, authenticated;
grant select, insert, delete on table public.sec_rate_limit_events to service_role;

create or replace function public.sec_rate_limit_hit(_user uuid, _bucket text, _limit integer, _window_seconds integer)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if _user is null or _bucket is null or _limit < 1 or _window_seconds < 1 then raise exception 'Invalid rate limit'; end if;
  perform pg_advisory_xact_lock(hashtext('sec-rate:' || _user::text || ':' || _bucket));
  if (select count(*) from public.sec_rate_limit_events
      where user_id = _user and bucket = _bucket and created_at > now() - make_interval(secs => _window_seconds)) >= _limit then
    return false;
  end if;
  insert into public.sec_rate_limit_events(user_id, bucket) values (_user, _bucket);
  delete from public.sec_rate_limit_events where user_id = _user and bucket = _bucket and created_at < now() - interval '2 days';
  return true;
end $$;
revoke all on function public.sec_rate_limit_hit(uuid, text, integer, integer) from public, anon, authenticated;
grant execute on function public.sec_rate_limit_hit(uuid, text, integer, integer) to service_role;

-- F-10: leftover marketing job table and public bucket (the bucket's files stay, but are no longer public).
drop table if exists public.ad_media_jobs;
do $$
begin
  if to_regclass('storage.buckets') is not null then
    update storage.buckets set public = false where id = 'ad-media';
  end if;
end $$;

-- F-23: move the cron bearer secret into Vault. Run once by the founder after creating the Vault secret:
--   select vault.create_secret('<the cron secret>', 'insight_cron_secret');
--   select public.sec_cron_secret_to_vault();
create or replace function public.sec_cron_secret_to_vault(_secret_name text default 'insight_cron_secret')
returns integer language plpgsql security definer set search_path = public as $$
declare j record; n integer := 0; new_cmd text; has_secret boolean;
  pattern text := '''\{"Authorization":"Bearer [^"]+"(,"Content-Type":"application/json")?\}''::jsonb';
begin
  if to_regclass('vault.decrypted_secrets') is null or to_regclass('cron.job') is null then
    raise exception 'Supabase Vault and pg_cron are required';
  end if;
  execute 'select exists (select 1 from vault.decrypted_secrets where name = $1)' into has_secret using _secret_name;
  if not has_secret then raise exception 'Create the Vault secret % first', _secret_name; end if;
  for j in execute 'select jobid, command from cron.job where command ~ $1' using pattern loop
    new_cmd := regexp_replace(j.command, pattern,
      format('jsonb_build_object(''Authorization'', ''Bearer '' || (select decrypted_secret from vault.decrypted_secrets where name = %L), ''Content-Type'', ''application/json'')', _secret_name));
    execute 'select cron.alter_job(job_id := $1, command := $2)' using j.jobid, new_cmd;
    n := n + 1;
  end loop;
  return n;
end $$;
-- Run only by the founder in the SQL editor (as postgres); not callable through the API, not even with the service key.
revoke all on function public.sec_cron_secret_to_vault(text) from public, anon, authenticated, service_role;

-- F-14: a party's chat message is always recorded as a party message under the party's own profile name; only staff
-- (server or admin) messages can carry the staff label.
create or replace function public.sec_guard_party_message()
returns trigger language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); profile_name text;
begin
  if uid is null or public.has_role(uid, 'admin') or public.has_role(uid, 'staff') then return new; end if;
  select full_name into profile_name from public.profiles where id = uid;
  new.author_id := uid;
  new.author_kind := 'party';
  new.author_name := left(coalesce(nullif(trim(profile_name), ''), nullif(trim(new.author_name), ''), 'Deal party'), 80);
  return new;
end $$;
revoke execute on function public.sec_guard_party_message() from public, anon, authenticated;
do $$
begin
  if to_regclass('public.deal_messages') is not null then
    drop trigger if exists sec_guard_party_message on public.deal_messages;
    create trigger sec_guard_party_message before insert on public.deal_messages for each row execute function public.sec_guard_party_message();
  end if;
end $$;

-- F-07 / QA M3: server-side inactivity limit for staff sessions, per Supabase session id. Once a session has been idle
-- longer than the limit it stays expired; the staff member signs in again (a new session id).
create table if not exists public.sec_staff_sessions (
  session_id text primary key, user_id uuid not null, first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(), expired_at timestamptz);
alter table public.sec_staff_sessions enable row level security;
do $$ begin if to_regprocedure('public.apply_staff_aal2_policy(regclass)') is not null then perform public.apply_staff_aal2_policy('public.sec_staff_sessions'); end if; end $$;
revoke all on table public.sec_staff_sessions from public, anon, authenticated;
grant select, insert, update, delete on table public.sec_staff_sessions to service_role;

create or replace function public.sec_staff_session_touch(_session text, _user uuid, _idle_seconds integer)
returns boolean language plpgsql security definer set search_path = public as $$
declare s public.sec_staff_sessions;
begin
  if _session is null or _user is null or _idle_seconds < 60 then return false; end if;
  select * into s from public.sec_staff_sessions where session_id = _session for update;
  if not found then
    insert into public.sec_staff_sessions(session_id, user_id) values (_session, _user) on conflict (session_id) do nothing;
    return true;
  end if;
  if s.user_id <> _user or s.expired_at is not null then return false; end if;
  if s.last_seen < now() - make_interval(secs => _idle_seconds) then
    update public.sec_staff_sessions set expired_at = now() where session_id = _session;
    return false;
  end if;
  update public.sec_staff_sessions set last_seen = now() where session_id = _session;
  delete from public.sec_staff_sessions where last_seen < now() - interval '30 days';
  return true;
end $$;
revoke all on function public.sec_staff_session_touch(text, uuid, integer) from public, anon, authenticated;
grant execute on function public.sec_staff_session_touch(text, uuid, integer) to service_role;
