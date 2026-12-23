-- 0056 (security review 23 Dec 2026, journal idx 44): audit integrity. Requires 0052 (retention guard) and 0053.
-- F-08  Every audit row gets an actor where one is known: the signed-in user (auth.uid()), or, for writes made by the
--       server with the service role, the verified staff/member id the server sends in the x-insight-actor header
--       (trusted ONLY on service-role requests). The end user's IP address and user agent are recorded when known.
-- F-09  audit_logs, ledger_entries, tax_invoices and finance_records are append-only: UPDATE, DELETE and TRUNCATE are
--       refused. Controlled exceptions: the staff demo reset may delete ledger rows and invoices (insight.demo_reset), and
--       a future service-only retention purge may delete expired rows (insight.retention_purge). Corrections are new rows.
--       ID numbers, IBANs, registration and tax numbers are masked to their last 4 characters and dates of birth hidden in
--       audit copies (existing rows included), each with a keyed hash so a changed value stays detectable.
--       Audit triggers are added to the business, money, auction, settings and evidence tables that had none.
-- Idempotent.

alter table public.audit_logs add column if not exists user_agent text;
alter table public.audit_logs add column if not exists actor_source text;

-- Audit pepper (QA L4): a random secret for keyed hashes in audit copies, so a changed IBAN or ID number stays detectable
-- without storing it. A Vault secret named insight_audit_pepper takes precedence when it exists. Service-only.
create table if not exists public.sec_audit_secret (id boolean primary key default true check (id), pepper text not null);
alter table public.sec_audit_secret enable row level security;
do $$ begin if to_regprocedure('public.apply_staff_aal2_policy(regclass)') is not null then perform public.apply_staff_aal2_policy('public.sec_audit_secret'); end if; end $$;
revoke all on table public.sec_audit_secret from public, anon, authenticated;
insert into public.sec_audit_secret(id, pepper)
  values (true, encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text || clock_timestamp()::text, 'UTF8')), 'hex'))
  on conflict (id) do nothing;

create or replace function public.sec_audit_pepper()
returns text language plpgsql stable security definer set search_path = public as $$
declare p text;
begin
  if to_regclass('vault.decrypted_secrets') is not null then
    begin
      execute 'select decrypted_secret from vault.decrypted_secrets where name = $1 limit 1' into p using 'insight_audit_pepper';
    exception when others then p := null;
    end;
  end if;
  if p is null or p = '' then select pepper into p from public.sec_audit_secret where id; end if;
  return p;
end $$;
revoke all on function public.sec_audit_pepper() from public, anon, authenticated;

-- Keyed hash (first 16 hex characters of SHA-256 over pepper and value) of a sensitive value.
create or replace function public.sec_pii_hash(v text)
returns text language sql stable security definer set search_path = public as $$
  select left(encode(sha256(convert_to(coalesce(public.sec_audit_pepper(), '') || ':' || v, 'UTF8')), 'hex'), 16);
$$;
revoke all on function public.sec_pii_hash(text) from public, anon, authenticated;

-- Masks sensitive keys (any depth): ID numbers, IBANs, registration and tax numbers keep their last 4 characters, dates of
-- birth are fully hidden; each masked value gets a sibling "<key>_hash" keyed hash so a change remains visible.
create or replace function public.sec_mask_pii(j jsonb)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare k text; v jsonb; raw text; result jsonb;
begin
  if j is null then return null; end if;
  if jsonb_typeof(j) = 'array' then
    select coalesce(jsonb_agg(public.sec_mask_pii(e)), '[]'::jsonb) into result from jsonb_array_elements(j) e;
    return result;
  end if;
  if jsonb_typeof(j) <> 'object' then return j; end if;
  result := '{}'::jsonb;
  for k, v in select * from jsonb_each(j) loop
    raw := case when jsonb_typeof(v) = 'string' then v #>> '{}' end;
    if k in ('id_number', 'iban', 'national_id', 'passport_number', 'registration_number', 'tax_number', 'date_of_birth')
       and raw is not null and raw <> '' and left(raw, 4) <> '••••' then
      result := result || jsonb_build_object(k,
          case when k = 'date_of_birth' or length(raw) <= 4 then '••••' else '••••' || right(raw, 4) end,
        k || '_hash', public.sec_pii_hash(upper(regexp_replace(raw, '\s', '', 'g'))));
    elsif k like '%\_hash' and j ? left(k, length(k) - 5) then
      -- A hash next to a value that is masked here is recomputed with it; next to an already masked value it is kept.
      if left(coalesce(j ->> left(k, length(k) - 5), ''), 4) = '••••' then result := result || jsonb_build_object(k, v); end if;
    else
      result := result || jsonb_build_object(k, public.sec_mask_pii(v));
    end if;
  end loop;
  return result;
end $$;
revoke all on function public.sec_mask_pii(jsonb) from public, anon, authenticated;

-- One-time redaction of existing audit copies (before the append-only guard exists).
update public.audit_logs
  set old_value = public.sec_mask_pii(old_value), new_value = public.sec_mask_pii(new_value)
  where (old_value::text ~ '"(id_number|iban|national_id|passport_number|registration_number|tax_number|date_of_birth)"'
      or new_value::text ~ '"(id_number|iban|national_id|passport_number|registration_number|tax_number|date_of_birth)"')
    and (old_value is distinct from public.sec_mask_pii(old_value) or new_value is distinct from public.sec_mask_pii(new_value));

-- F-08: actor, IP and user agent on every audit row; PII masked.
create or replace function public.sec_audit_enrich()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  claims jsonb; hdr jsonb; is_service boolean; header_actor text; uid uuid;
begin
  begin claims := nullif(current_setting('request.jwt.claims', true), '')::jsonb; exception when others then claims := null; end;
  begin hdr := nullif(current_setting('request.headers', true), '')::jsonb; exception when others then hdr := null; end;
  is_service := coalesce(claims->>'role', '') = 'service_role';
  uid := auth.uid();
  header_actor := case when is_service then hdr->>'x-insight-actor' end;
  if new.user_id is not null then
    new.actor_source := coalesce(new.actor_source, case when uid is not null and new.user_id = uid then 'jwt' else 'server' end);
  elsif uid is not null then
    new.user_id := uid; new.actor_source := 'jwt';
  elsif header_actor ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    new.user_id := header_actor::uuid; new.actor_source := 'server';
  else
    new.actor_source := coalesce(new.actor_source, 'system');
  end if;
  if new.ip is null then
    new.ip := left(nullif(trim(case when is_service then hdr->>'x-insight-ip'
                                    else coalesce(hdr->>'cf-connecting-ip', split_part(coalesce(hdr->>'x-forwarded-for', ''), ',', 1)) end), ''), 45);
  end if;
  if new.user_agent is null then
    new.user_agent := left(nullif(case when is_service then hdr->>'x-insight-ua' else hdr->>'user-agent' end, ''), 300);
  end if;
  new.old_value := public.sec_mask_pii(new.old_value);
  new.new_value := public.sec_mask_pii(new.new_value);
  return new;
end $$;
revoke execute on function public.sec_audit_enrich() from public, anon, authenticated;
drop trigger if exists sec_audit_enrich on public.audit_logs;
create trigger sec_audit_enrich before insert on public.audit_logs for each row execute function public.sec_audit_enrich();

-- Generic row audit: entity id from id or user_id (business profiles, payout accounts have no id column).
create or replace function public.write_audit_log()
returns trigger language plpgsql security definer set search_path = public as $$
declare rec jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
begin
  insert into public.audit_logs(user_id, action, entity, entity_id, old_value, new_value)
  values (auth.uid(), tg_op, tg_table_name, coalesce(rec->>'id', rec->>'user_id', ''),
    case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end,
    case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end);
  return coalesce(new, old);
end $$;
revoke execute on function public.write_audit_log() from public, anon, authenticated;

-- F-09: append-only evidence tables.
create or replace function public.sec_append_only()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'DELETE' and coalesce(current_setting('insight.retention_purge', true), '') = 'on' then return old; end if;
  if tg_op = 'DELETE' and tg_table_name in ('ledger_entries', 'tax_invoices')
     and coalesce(current_setting('insight.demo_reset', true), '') = 'on' then return old; end if;
  raise exception '% is append-only: record a correction as a new row', tg_table_name;
end $$;
create or replace function public.sec_no_truncate()
returns trigger language plpgsql set search_path = public as $$
begin
  raise exception '% is append-only: TRUNCATE is not allowed', tg_table_name;
end $$;
revoke execute on function public.sec_append_only() from public, anon, authenticated;
revoke execute on function public.sec_no_truncate() from public, anon, authenticated;
do $$
declare t text;
begin
  foreach t in array array['audit_logs', 'ledger_entries', 'tax_invoices', 'finance_records'] loop
    if to_regclass('public.' || t) is null then continue; end if;
    execute format('drop trigger if exists sec_append_only on public.%I', t);
    execute format('create trigger sec_append_only before update or delete on public.%I for each row execute function public.sec_append_only()', t);
    execute format('drop trigger if exists sec_no_truncate on public.%I', t);
    execute format('create trigger sec_no_truncate before truncate on public.%I for each statement execute function public.sec_no_truncate()', t);
  end loop;
end $$;

-- F-09: audit coverage for tables that had no audit trigger (insert-only for the append-only tables).
do $$
declare t text; ops text;
begin
  foreach t in array array['business_profiles', 'deal_payout_splits', 'auctions', 'auction_lots', 'lot_bidders', 'platform_settings',
                           'cancellation_requests', 'deal_attachments', 'dispute_evidence', 'ledger_entries', 'tax_invoices'] loop
    if to_regclass('public.' || t) is null then continue; end if;
    ops := case when t in ('ledger_entries', 'tax_invoices') then 'insert' else 'insert or update or delete' end;
    execute format('drop trigger if exists sec_audit_row on public.%I', t);
    execute format('create trigger sec_audit_row after %s on public.%I for each row when (not public.demo_quiet()) execute function public.write_audit_log()', ops, t);
  end loop;
end $$;
