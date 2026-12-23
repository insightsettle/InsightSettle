-- 0055 (security review 23 Dec 2026, journal idx 43): identity assurance and direct-API grants. Requires 0051
-- (profiles.nationality_code; its rescreen trigger is kept) and 0053 (aal2 policies, server-only KYC review trigger).
-- F-03  Business status is server-only: parties cannot set account_type (trigger + column grants); "verified business"
--       (partner API, organising auctions) now needs an approved business verification (KYB), not only personal KYC.
-- F-04  Identity fields (including 0051's nationality_code) are locked once KYC is verified; a change needs a
--       re-verification request (server function).
-- F-05  Legacy direct-write policies removed: parties no longer insert deals, term versions or KYC records and admins no
--       longer review KYC documents or update deals from the browser. Writes go through server functions.
--       Kept (reviewed): business_profiles / payout_accounts own-row writes (triggers force pending / unverified and reset
--       verification when key fields change), deal attachments, messages, ratings, notifications read flag, dispute
--       evidence, auction organiser CRUD (auction triggers), staff settings tables.
-- F-17  Storage buckets get server-side size limits and a file-type allowlist (deal files also accept dispute videos).
-- F-21  has_role() answers about another user only for staff or the server; trigger functions and the beneficiary check
--       are no longer executable through the API.
-- F-22  anon and authenticated lose TRUNCATE, TRIGGER and REFERENCES everywhere, and anon loses all table writes.
-- Idempotent.

-- F-03 / F-04: protected profile fields.
create or replace function public.protect_profile_fields()
returns trigger language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid();
begin
  -- Only the server (service role, no signed-in user) changes protected fields; staff use server functions (L3).
  if uid is null then return new; end if;
  if tg_op = 'INSERT' then
    new.verification_status := 'pending';
    new.account_state := 'active';
    new.account_type := 'individual';
    new.organises_auctions := false;
    return new;
  end if;
  if new.verification_status is distinct from old.verification_status or new.account_state is distinct from old.account_state then
    raise exception 'Only Insight staff can change verification or account state.';
  end if;
  if new.account_type is distinct from old.account_type then
    raise exception 'The account type is set by Insight when your business details are verified.';
  end if;
  if old.verification_status = 'verified' and (
       new.full_name is distinct from old.full_name or new.id_number is distinct from old.id_number
    or new.id_type is distinct from old.id_type or new.date_of_birth is distinct from old.date_of_birth
    or new.nationality is distinct from old.nationality or new.nationality_code is distinct from old.nationality_code
    or new.country is distinct from old.country
    or new.address is distinct from old.address) then
    raise exception 'Your identity is verified, so these details are locked. Ask for re-verification to change them.';
  end if;
  return new;
end $$;
drop trigger if exists protect_profile_fields on public.profiles;
create trigger protect_profile_fields before insert or update on public.profiles
  for each row execute function public.protect_profile_fields();

-- Staff no longer edit other members' profiles from the browser (L3): staff changes go through audited server functions.
drop policy if exists profiles_update_staff on public.profiles;
-- Column-level grants: what a member may change on their own row (RLS still limits it to their own row).
alter table public.profiles add column if not exists nationality_code text; -- added by 0051; kept here for ordering safety
revoke update on public.profiles from anon, authenticated;
grant update (full_name, phone, nationality, nationality_code, date_of_birth, id_type, id_number, address, country, organises_auctions)
  on public.profiles to authenticated;

-- F-03: staff (even admins) never verify their own business or bank account from the browser.
create or replace function public.protect_business_verification()
returns trigger language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid();
begin
  -- Business verification is decided only by the server (verifyBusinessProfile, audited); browser writes never change it.
  if uid is null then return new; end if;
  if tg_op = 'INSERT' then
    new.verification_status := 'pending';
    return new;
  end if;
  if new.verification_status is distinct from old.verification_status then
    raise exception 'Only Insight staff can verify a business.';
  end if;
  if old.verification_status = 'verified' and (new.legal_name is distinct from old.legal_name
     or new.registration_number is distinct from old.registration_number or new.country is distinct from old.country
     or new.authorized_person is distinct from old.authorized_person or new.tax_number is distinct from old.tax_number) then
    new.verification_status := 'pending';
  end if;
  return new;
end $$;

-- M1: for every signed-in caller (members and staff alike) a change of IBAN, holder name, currency or country resets the
-- verification, and nobody verifies a bank account from the browser. Only the server (service role) verifies.
create or replace function public.protect_payout_verified()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null then
    if tg_op = 'INSERT' then
      new.verified := false;
    elsif new.iban is distinct from old.iban or new.account_name is distinct from old.account_name
       or new.currency is distinct from old.currency or new.country is distinct from old.country then
      new.verified := false;
    elsif new.verified and not old.verified then
      raise exception 'Only Insight staff can verify a bank account.';
    end if;
  end if;
  return new;
end $$;
-- Members edit only their own payout account and business details; the staff branch of the policies is removed, so a
-- staff change goes through a server function (verification: verifyPayoutAccount / verifyBusinessProfile, audited).
drop policy if exists pa_upd on public.payout_accounts;
create policy pa_upd on public.payout_accounts for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists bp_upd on public.business_profiles;
create policy bp_upd on public.business_profiles for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop trigger if exists protect_payout_verified on public.payout_accounts;
create trigger protect_payout_verified before insert or update on public.payout_accounts
  for each row execute function public.protect_payout_verified();

-- F-03: a verified business = verified personal KYC + approved business verification (KYB).
create or replace function public.auction_is_verified_business(uid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles p join public.business_profiles b on b.user_id = p.id
    where p.id = uid and p.verification_status = 'verified' and b.verification_status = 'verified')
  and (auth.uid() is null or auth.uid() = uid
       or exists (select 1 from public.user_roles s where s.user_id = auth.uid() and s.role in ('admin', 'staff', 'super_admin')));
$$;
revoke all on function public.auction_is_verified_business(uuid) from public, anon;
grant execute on function public.auction_is_verified_business(uuid) to authenticated, service_role;

-- A member's own auction edits need the verified business; server-side changes (settlement, demo reset) are not blocked
-- when a business verification lapses later.
create or replace function public.guard_auction_business()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.auction_is_verified_business(new.organiser_id) then
    raise exception 'Organisers require a verified business account';
  end if;
  return new;
end $$;

-- F-05: legacy direct-write policies and grants.
drop policy if exists deals_insert_party on public.deals;
drop policy if exists deals_update_staff on public.deals;
revoke insert, update, delete on public.deals from anon, authenticated;
drop policy if exists dtv_insert on public.deal_term_versions;
revoke insert, update, delete on public.deal_term_versions from anon, authenticated;
drop policy if exists kyc_documents_insert_own on public.kyc_documents;
drop policy if exists kyc_documents_update_staff on public.kyc_documents;
revoke insert, update on public.kyc_documents from anon, authenticated;
-- Defence in depth: money tables have no party write policy; remove the table grants as well.
do $$
declare t text;
begin
  foreach t in array array['deal_transactions', 'ledger_entries', 'fx_quotes', 'tax_invoices', 'deal_milestones',
                           'deal_payout_splits', 'finance_records', 'audit_logs', 'user_roles']
  loop
    if to_regclass('public.' || t) is not null then
      execute format('revoke insert, update, delete on public.%I from anon, authenticated', t);
    end if;
  end loop;
end $$;

-- A KYC document row always starts pending with no reviewer, whoever writes it.
create or replace function public.validate_kyc_document()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.status not in ('pending', 'approved', 'rejected') then raise exception 'Invalid document status: %', new.status; end if;
  if new.doc_type not in ('national_id', 'passport', 'commercial_register', 'bank_statement', 'other') then
    raise exception 'Invalid document type: %', new.doc_type;
  end if;
  if tg_op = 'INSERT' then
    new.status := 'pending'; new.reviewed_by := null; new.reviewed_at := null; new.review_note := null;
  end if;
  return new;
end $$;

-- F-22: broad default grants.
do $$
declare r record;
begin
  for r in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm')
  loop
    execute format('revoke truncate, trigger, references on public.%I from anon, authenticated', r.relname);
    execute format('revoke insert, update, delete on public.%I from anon', r.relname);
  end loop;
end $$;
alter default privileges in schema public revoke truncate, trigger, references on tables from anon, authenticated;

-- F-21: has_role answers about another user only for staff or the server.
create or replace function public.has_role(_user_id uuid, _role app_role)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.user_roles where user_id = _user_id and role = _role)
    and (auth.uid() is null or auth.uid() = _user_id
         or exists (select 1 from public.user_roles s where s.user_id = auth.uid() and s.role in ('admin', 'staff', 'super_admin')));
$$;
revoke all on function public.auction_require_beneficiary(uuid, text) from public, anon, authenticated;
grant execute on function public.auction_require_beneficiary(uuid, text) to service_role;
do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.prorettype = 'trigger'::regtype
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', r.sig);
  end loop;
  -- The snapshot helper takes the deals row type (partner_deal_snapshot(deals)); guard both possible signatures.
  if to_regprocedure('public.partner_deal_snapshot(public.deals)') is not null then
    revoke execute on function public.partner_deal_snapshot(public.deals) from public, anon, authenticated;
  end if;
  if to_regprocedure('public.partner_deal_snapshot(uuid)') is not null then
    revoke execute on function public.partner_deal_snapshot(uuid) from public, anon, authenticated;
  end if;
end $$;

-- F-17: server-side upload limits (10 MB; documents and images only, no HTML or executables).
do $$
begin
  if to_regclass('storage.buckets') is not null then
    -- Deal files include dispute evidence videos (M2): the bucket limit is 100 MB; the app keeps documents and images
    -- at 10 MB (a bucket has one size limit). Same list as src/lib/upload-policy.ts.
    update storage.buckets set file_size_limit = 104857600,
      allowed_mime_types = array['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/gif',
        'video/mp4', 'video/quicktime', 'video/webm',
        'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']
      where id = 'deal-files';
    update storage.buckets set file_size_limit = 10485760,
      allowed_mime_types = array['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic']
      where id = 'kyc-documents';
    update storage.buckets set file_size_limit = 10485760,
      allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/heic']
      where id = 'auction-photos';
  end if;
end $$;
