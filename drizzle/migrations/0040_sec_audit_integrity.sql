-- 0040 (security review 23 Dec 2026): audit integrity.
-- F-08  Every audit row gets an actor where one is known: the signed-in user (auth.uid()), or, for writes made by the
--       server with the service role, the verified staff/member id the server sends in the x-insight-actor header
--       (trusted ONLY on service-role requests). The end user's IP address and user agent are recorded when known.
-- F-09  audit_logs, ledger_entries, tax_invoices and finance_records are append-only: UPDATE, DELETE and TRUNCATE are
--       refused. Controlled exceptions: the staff demo reset may delete ledger rows and invoices (insight.demo_reset), and
--       a future service-only retention purge may delete expired rows (insight.retention_purge). Corrections are new rows.
--       Full ID numbers and IBANs are masked (last 4 only) in audit copies, including existing rows.
--       Audit triggers are added to the business, money, auction, settings and evidence tables that had none.
-- Idempotent.

alter table public.audit_logs add column if not exists user_agent text;
alter table public.audit_logs add column if not exists actor_source text;

-- Masks values of sensitive keys (any depth) to their last 4 characters.
create or replace function public.sec_mask_pii(j jsonb)
returns jsonb language plpgsql immutable set search_path = public as $$
declare k text; v jsonb; result jsonb;
begin
  if j is null then return null; end if;
  if jsonb_typeof(j) = 'array' then
    select coalesce(jsonb_agg(public.sec_mask_pii(e)), '[]'::jsonb) into result from jsonb_array_elements(j) e;
    return result;
  end if;
  if jsonb_typeof(j) <> 'object' then return j; end if;
  result := '{}'::jsonb;
  for k, v in select * from jsonb_each(j) loop
    if k in ('id_number', 'iban', 'national_id', 'passport_number') and jsonb_typeof(v) = 'string' and length(v #>> '{}') > 4
       and left(v #>> '{}', 4) <> '••••' then
      result := result || jsonb_build_object(k, '••••' || right(v #>> '{}', 4));
    else
      result := result || jsonb_build_object(k, public.sec_mask_pii(v));
    end if;
  end loop;
  return result;
end $$;

-- One-time redaction of existing audit copies (before the append-only guard exists).
update public.audit_logs
  set old_value = public.sec_mask_pii(old_value), new_value = public.sec_mask_pii(new_value)
  where (old_value::text ~ '"(id_number|iban|national_id|passport_number)"' or new_value::text ~ '"(id_number|iban|national_id|passport_number)"')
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
