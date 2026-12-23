-- 0038 (security review 23 Dec 2026): money races.
-- F-02  One whole-deal release per deal, one retention release per deal, one release per milestone; one ledger posting
--       per (transaction, account, currency). Buyer release goes through a locked, idempotent RPC.
-- F-11  Cancelling an unfunded deal locks the deal row and re-checks funding; a funding row can no longer be recorded
--       on a deal that is cancelled or otherwise closed.
-- F-16  Automatic release after the inspection period needs delivery evidence (tracking recorded with the shipment, or a
--       proof-of-delivery / shipping document uploaded by the seller). Without it the funds wait for the buyer.
--       A tracking value needs at least 6 letters or digits. After a failed automatic release the next run retries with a
--       new attempt key (<ref>-RELEASE-AUTO-<n>) instead of skipping the deal forever.
-- Idempotent. Refuses to run (and changes nothing) when existing rows already break one of the new unique rules.

do $$
begin
  if exists (select 1 from public.deal_transactions
             where kind = 'release' and milestone_id is null and payout_split_id is null and auction_dispute_id is null
               and release_part is distinct from 'retention' and status in ('pending', 'processing', 'succeeded')
             group by deal_id having count(*) > 1) then
    raise exception 'A deal already has more than one open or succeeded release; resolve it before applying 0038';
  end if;
  if exists (select 1 from public.deal_transactions
             where kind = 'release' and milestone_id is not null and status in ('pending', 'processing', 'succeeded')
             group by milestone_id having count(*) > 1) then
    raise exception 'A milestone already has more than one open or succeeded release; resolve it before applying 0038';
  end if;
  if exists (select 1 from public.ledger_entries where transaction_id is not null
             group by transaction_id, account, currency having count(*) > 1) then
    raise exception 'A transaction already has a duplicate ledger posting; resolve it before applying 0038';
  end if;
end $$;

-- F-02: database uniqueness guards (the last line of defence behind the RPC and the idempotency keys).
create unique index if not exists deal_transactions_one_deal_release on public.deal_transactions (deal_id)
  where kind = 'release' and milestone_id is null and payout_split_id is null and auction_dispute_id is null
    and release_part is distinct from 'retention' and status in ('pending', 'processing', 'succeeded');
create unique index if not exists deal_transactions_one_retention_release on public.deal_transactions (deal_id)
  where kind = 'release' and release_part = 'retention' and status in ('pending', 'processing', 'succeeded');
create unique index if not exists deal_transactions_one_milestone_release on public.deal_transactions (milestone_id)
  where kind = 'release' and milestone_id is not null and status in ('pending', 'processing', 'succeeded');
-- Not partial, so ON CONFLICT (transaction_id, account, currency) can use it; rows without a transaction never collide.
create unique index if not exists ledger_entries_one_posting on public.ledger_entries (transaction_id, account, currency);

-- F-02: the buyer release. Locks the deal row, replays an existing release instead of creating a second one.
create or replace function public.request_buyer_release(
  _deal uuid, _actor uuid, _amount numeric, _fee numeric, _currency text, _provider text, _note text, _key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare d public.deals; existing public.deal_transactions; tx_id uuid;
begin
  select * into d from public.deals where id = _deal for update;
  if not found then raise exception 'Deal not found'; end if;
  if d.buyer_id is distinct from _actor then raise exception 'Only the buyer can release the funds.'; end if;
  select * into existing from public.deal_transactions
    where deal_id = _deal and kind = 'release' and milestone_id is null and payout_split_id is null and auction_dispute_id is null
      and release_part is distinct from 'retention' and status in ('pending', 'processing', 'succeeded')
    order by created_at limit 1;
  if found then
    return jsonb_build_object('id', existing.id, 'status', existing.status, 'replayed', true);
  end if;
  if d.status not in ('held', 'delivered', 'under_review') then
    raise exception 'Funds can only be released while they are protected in escrow.';
  end if;
  if d.frozen then raise exception 'This deal is on hold by Insight, so funds cannot be released now.'; end if;
  if _key is null or length(_key) < 8 then raise exception 'An idempotency key is required'; end if;
  insert into public.deal_transactions(deal_id, kind, amount, fee, currency, status, provider, note, created_by, idempotency_key)
    values (_deal, 'release', _amount, coalesce(_fee, 0), _currency, 'processing', coalesce(_provider, 'manual'), left(_note, 500), _actor, _key)
    returning id into tx_id;
  return jsonb_build_object('id', tx_id, 'status', 'processing', 'replayed', false);
end $$;
revoke all on function public.request_buyer_release(uuid, uuid, numeric, numeric, text, text, text, text) from public, anon, authenticated;
grant execute on function public.request_buyer_release(uuid, uuid, numeric, numeric, text, text, text, text) to service_role;

-- F-11: cancellation of a deal that is still waiting for funding, serialised with funding on the deal row.
-- _staff = true: refused when any money row exists (staff never cancel paid deals this way).
-- _staff = false (a party): refused while a payment is being confirmed; a payment already confirmed is refunded in full.
create or replace function public.cancel_unfunded_deal(_deal uuid, _actor uuid, _staff boolean, _refund_key text, _note text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare d public.deals; paid public.deal_transactions; refund_id uuid;
begin
  select * into d from public.deals where id = _deal for update;
  if not found then raise exception 'Deal not found'; end if;
  if d.status <> 'pending_funding' then
    raise exception 'This deal is no longer waiting for funding, so it cannot be cancelled this way.';
  end if;
  if _staff and exists (select 1 from public.deal_transactions where deal_id = _deal and status in ('pending', 'processing', 'succeeded')) then
    raise exception 'This deal has a recorded payment. A funded deal is cancelled with a refund through the cancellation review.';
  end if;
  if exists (select 1 from public.deal_transactions where deal_id = _deal and kind = 'funding' and status in ('pending', 'processing')) then
    raise exception 'A payment is being confirmed on this deal. Try again in a few minutes.';
  end if;
  select * into paid from public.deal_transactions where deal_id = _deal and kind = 'funding' and status = 'succeeded'
    order by created_at desc limit 1;
  update public.deals set status = 'cancelled', cancelled_at = now() where id = _deal and status = 'pending_funding';
  if paid.id is not null then
    insert into public.deal_transactions(deal_id, kind, amount, fee, currency, status, provider, original_transaction_id, idempotency_key, note, created_by)
      values (_deal, 'refund', paid.amount, 0, paid.currency, 'processing', 'manual', paid.id, _refund_key, left(coalesce(_note, 'Full refund after cancellation'), 500), _actor)
      on conflict do nothing
      returning id into refund_id;
  end if;
  return jsonb_build_object('refund_id', refund_id);
end $$;
revoke all on function public.cancel_unfunded_deal(uuid, uuid, boolean, text, text) from public, anon, authenticated;
grant execute on function public.cancel_unfunded_deal(uuid, uuid, boolean, text, text) to service_role;

-- F-11: a funding row can only be recorded while the deal is open for payment. Waits for a cancellation in progress
-- (it holds the deal row FOR UPDATE) and then sees its outcome.
create or replace function public.sec_guard_funding_open_deal()
returns trigger language plpgsql security definer set search_path = public as $$
declare s text;
begin
  if new.kind <> 'funding' or new.status not in ('pending', 'processing', 'succeeded') then return new; end if;
  select status into s from public.deals where id = new.deal_id for share;
  if s is not null and s not in ('pending_funding', 'in_progress') then
    raise exception 'This deal is no longer open for payment (status %). The payment needs a refund review.', s;
  end if;
  return new;
end $$;
revoke execute on function public.sec_guard_funding_open_deal() from public, anon, authenticated;
drop trigger if exists sec_guard_funding_open_deal on public.deal_transactions;
create trigger sec_guard_funding_open_deal before insert on public.deal_transactions
  for each row execute function public.sec_guard_funding_open_deal();

-- F-16: delivery evidence for the automatic release.
create or replace function public.sec_has_delivery_evidence(_deal uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
      select 1 from public.deals d
      where d.id = _deal and d.shipping_status is distinct from 'not_required' and d.shipped_at is not null
        and length(regexp_replace(coalesce(d.shipping_tracking, ''), '[^A-Za-z0-9]', '', 'g')) >= 6)
    or exists (
      select 1 from public.deal_attachments a join public.deals d on d.id = a.deal_id
      where a.deal_id = _deal and a.uploaded_by is distinct from d.buyer_id
        and a.category in ('delivery_proof', 'shipping_document'));
$$;
revoke all on function public.sec_has_delivery_evidence(uuid) from public, anon, authenticated;
grant execute on function public.sec_has_delivery_evidence(uuid) to service_role;

-- F-02 + F-16: the hourly automatic release. Same rules as before (no cancellation review, no existing release), plus
-- delivery evidence; a non-auction release locks the deal row like the buyer release and never inserts a second one.
create or replace function public.run_auto_release()
returns integer language plpgsql security definer set search_path = public as $$
declare r record; n int := 0; tx uuid; attempt int; release_key text;
begin
  for r in select * from deals where status = 'delivered' and auto_release_enabled and not frozen
           and auto_release_at is not null and auto_release_at <= now()
           and not exists (select 1 from cancellation_requests c where c.deal_id = deals.id and c.status in ('requested', 'proposed', 'approved'))
           and not exists (select 1 from deal_transactions t where t.deal_id = deals.id and t.kind = 'release' and t.status in ('pending', 'processing', 'succeeded'))
           and public.sec_has_delivery_evidence(deals.id)
  loop
    if r.deal_type::text = 'auction' then
      perform public.create_auction_release(r.id);
    else
      perform 1 from deals where id = r.id and status = 'delivered' for update;
      if not found then continue; end if;
      tx := null;
      -- One key per attempt: a failed automatic release is retried on the next run (L2).
      select count(*) + 1 into attempt from deal_transactions
        where deal_id = r.id and kind = 'release' and status in ('failed', 'cancelled') and idempotency_key like r.ref || '-RELEASE-AUTO%';
      release_key := r.ref || '-RELEASE-AUTO' || case when attempt > 1 then '-' || attempt else '' end;
      insert into deal_transactions(deal_id, kind, amount, currency, status, provider, note, idempotency_key)
        values (r.id, 'release', r.amount, r.currency, 'processing', 'manual', 'Automatic release after the inspection period', release_key)
        on conflict do nothing
        returning id into tx;
      if tx is null then continue; end if;
    end if;
    insert into deal_events(deal_id, title, note) values (r.id, 'Inspection period ended — automatic release started', 'No dispute was opened in time. Delivery evidence is on file.');
    insert into notifications(user_id, deal_id, kind, title, body)
      select u, r.id, 'payment', 'Automatic release started for ' || r.ref, 'The inspection period ended without a dispute.'
      from unnest(array[r.buyer_id, r.seller_id]) u where u is not null;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.run_auto_release() from public, anon, authenticated;
grant execute on function public.run_auto_release() to service_role;
