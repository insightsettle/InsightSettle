-- 0054 (security review 23 Dec 2026, journal idx 42): money races. Requires 0051 (AML: aml_refund_frozen, aml_deal_auto_release_blocked).
-- F-02  One whole-deal release per deal, one retention release per deal, one release per milestone; one ledger posting
--       per (transaction, account, currency). Buyer release goes through a locked, idempotent RPC.
-- F-11  Cancelling an unfunded deal locks the deal row and re-checks funding (single function aml_cancel_pending_deal,
--       consolidated with 0051); a funding row can no longer be recorded on a cancelled or closed deal; cancelled and
--       refunded deals are final; no whole-deal release while a refund covers the funding (except dispute splits).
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
    raise exception 'A deal already has more than one open or succeeded release; resolve it before applying 0054';
  end if;
  if exists (select 1 from public.deal_transactions
             where kind = 'release' and milestone_id is not null and status in ('pending', 'processing', 'succeeded')
             group by milestone_id having count(*) > 1) then
    raise exception 'A milestone already has more than one open or succeeded release; resolve it before applying 0054';
  end if;
  if exists (select 1 from public.ledger_entries where transaction_id is not null
             group by transaction_id, account, currency having count(*) > 1) then
    raise exception 'A transaction already has a duplicate ledger posting; resolve it before applying 0054';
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

-- F-11 + AML: ONE function cancels a deal that is still waiting for funding (consolidates this branch's cancel with 0051's
-- aml_cancel_pending_deal). The deal row and its funding rows are locked; a payment still being confirmed refuses the
-- cancel; a staff cancel (_staff) refuses any recorded payment; a refund frozen by a confirmed compliance match leaves the
-- deal unchanged ('refund_frozen'); otherwise the deal is cancelled and one refund per confirmed funding is recorded.
drop function if exists public.cancel_unfunded_deal(uuid, uuid, boolean, text, text);
drop function if exists public.aml_cancel_pending_deal(uuid, uuid, text, text);
create or replace function public.aml_cancel_pending_deal(_deal uuid, _actor uuid, _refund_key text, _note text, _staff boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare d public.deals; f record; refunds uuid[] := '{}'; rid uuid; n integer := 0;
begin
  select * into d from public.deals where id = _deal for update;
  if not found then raise exception 'Deal not found'; end if;
  if d.status::text <> 'pending_funding' then raise exception 'This deal is no longer waiting for funding, so it cannot be cancelled this way.'; end if;
  perform 1 from public.deal_transactions where deal_id = _deal and kind = 'funding' for update;
  if _staff and exists (select 1 from public.deal_transactions where deal_id = _deal and status in ('pending', 'processing', 'succeeded')) then
    raise exception 'This deal has a recorded payment. A funded deal is cancelled with a refund through the cancellation review.';
  end if;
  if exists (select 1 from public.deal_transactions where deal_id = _deal and kind = 'funding' and status in ('pending', 'processing')) then
    raise exception 'Funding in progress, try again in a few minutes (a payment is being confirmed on this deal).';
  end if;
  if exists (select 1 from public.deal_transactions where deal_id = _deal and kind = 'funding' and status = 'succeeded')
     and public.aml_refund_frozen(_deal) then
    return jsonb_build_object('status', 'refund_frozen');
  end if;
  update public.deals set status = 'cancelled', cancelled_at = now() where id = _deal and status = 'pending_funding';
  for f in select id, amount, currency from public.deal_transactions where deal_id = _deal and kind = 'funding' and status = 'succeeded' order by created_at, id loop
    n := n + 1; rid := null;
    insert into public.deal_transactions(deal_id, kind, amount, fee, currency, status, provider, original_transaction_id, idempotency_key, note, created_by)
      values (_deal, 'refund', f.amount, 0, f.currency, 'processing', 'manual', f.id,
        case when n = 1 then _refund_key else _refund_key || '-' || n end, left(coalesce(_note, 'Full refund after cancellation'), 500), _actor)
      on conflict do nothing
      returning id into rid;
    if rid is not null then refunds := refunds || rid; end if;
  end loop;
  return jsonb_build_object('status', 'cancelled', 'refund_id', refunds[1], 'refund_ids', to_jsonb(refunds));
end $$;
revoke all on function public.aml_cancel_pending_deal(uuid, uuid, text, text, boolean) from public, anon, authenticated;
grant execute on function public.aml_cancel_pending_deal(uuid, uuid, text, text, boolean) to service_role;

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

-- F-02 + F-16: the hourly automatic release. Same rules as before (no cancellation review, no existing release, and
-- 0051's compliance skip aml_deal_auto_release_blocked), plus delivery evidence; a non-auction release locks the deal
-- row like the buyer release and never inserts a second one. Each deal runs in its own sub-transaction, so one deal
-- that fails (e.g. a compliance hold that appears mid-run) never aborts the run for the others.
create or replace function public.run_auto_release()
returns integer language plpgsql security definer set search_path = public as $$
declare r record; n int := 0; tx uuid; attempt int; release_key text;
begin
  for r in select * from deals where status = 'delivered' and auto_release_enabled and not frozen
           and auto_release_at is not null and auto_release_at <= now() and not public.aml_deal_auto_release_blocked(deals.id)
           and not exists (select 1 from cancellation_requests c where c.deal_id = deals.id and c.status in ('requested', 'proposed', 'approved'))
           and not exists (select 1 from deal_transactions t where t.deal_id = deals.id and t.kind = 'release' and t.status in ('pending', 'processing', 'succeeded'))
           and public.sec_has_delivery_evidence(deals.id)
  loop
    begin
      -- Re-checked under the deal row lock (auctions included; create_auction_release locks the deal first too): a freeze
      -- or an auto-release switch-off committed while this run waited wins, and the deal is skipped (QA final L2).
      perform 1 from deals where id = r.id and status = 'delivered' and not frozen and auto_release_enabled for update;
      if not found then continue; end if;
      if r.deal_type::text = 'auction' then
        perform public.create_auction_release(r.id);
      else
        tx := null;
        -- One key per attempt: a failed automatic release is retried on the next run (QA L2).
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
    exception when others then
      raise warning 'run_auto_release: deal % skipped: %', r.ref, sqlerrm;
    end;
  end loop;
  return n;
end $$;
revoke all on function public.run_auto_release() from public, anon, authenticated;
grant execute on function public.run_auto_release() to service_role;

-- 0051's compliance guard refuses automatic releases by key '%-RELEASE-AUTO'; retries now use '-RELEASE-AUTO-<n>' (QA L2),
-- so the pattern is widened (patch of the live definition, like 0048/0051; idempotent). Releases without an actor are
-- covered by the guard's created_by IS NULL condition either way.
do $$
declare def text;
begin
  if to_regprocedure('public.guard_money_during_aml_hold()') is null then return; end if;
  select pg_get_functiondef('public.guard_money_during_aml_hold()'::regprocedure) into def;
  if position($q$LIKE '%-RELEASE-AUTO%'$q$ in def) > 0 then return; end if;
  if position($q$LIKE '%-RELEASE-AUTO'$q$ in def) = 0 then raise exception 'Unexpected compliance guard; refusing to alter it'; end if;
  execute replace(def, $q$LIKE '%-RELEASE-AUTO'$q$, $q$LIKE '%-RELEASE-AUTO%'$q$);
end $$;

-- QA R4-Lb2: cancelled and refunded deals are final. No status change out of them, from anyone (the server included).
create or replace function public.sec_terminal_deal_status()
returns trigger language plpgsql set search_path = public as $$
begin
  if old.status::text in ('cancelled', 'refunded') and new.status is distinct from old.status then
    raise exception 'A % deal is final; its status cannot change (was %, asked %)', old.status, old.status, new.status;
  end if;
  return new;
end $$;
revoke execute on function public.sec_terminal_deal_status() from public, anon, authenticated;
drop trigger if exists sec_terminal_deal_status on public.deals;
create trigger sec_terminal_deal_status before update of status on public.deals
  for each row execute function public.sec_terminal_deal_status();

-- QA R4-Lb2: no whole-deal release while a non-failed whole-deal refund exists (a cancellation refund, a fee refund, a
-- full refund), and none on a cancelled, refunded or rejected deal. The one exception is a dispute split, where the
-- refund and the release carry the same decision key (<ref>-REFUND-<8 hex> / <ref>-RELEASE-<8 hex>). Milestone, retention
-- and auction legs are not affected. Waits for a cancellation in progress (it holds the deal row FOR UPDATE).
create or replace function public.sec_guard_release_vs_refund()
returns trigger language plpgsql security definer set search_path = public as $$
declare s text; decision text;
begin
  if new.kind <> 'release' or new.status not in ('pending', 'processing', 'succeeded') or new.milestone_id is not null
     or new.payout_split_id is not null or new.auction_dispute_id is not null or new.release_part is not distinct from 'retention' then
    return new;
  end if;
  select status::text into s from public.deals where id = new.deal_id for share;
  if s in ('cancelled', 'refunded', 'rejected') then
    raise exception 'This deal is % and its funds are being returned; no release is possible', s;
  end if;
  decision := substring(coalesce(new.idempotency_key, '') from '-RELEASE-([0-9a-f]{8})$');
  if exists (select 1 from public.deal_transactions r
             where r.deal_id = new.deal_id and r.kind = 'refund' and r.status in ('pending', 'processing', 'succeeded')
               and r.milestone_id is null and r.payout_split_id is null and r.auction_dispute_id is null
               and (decision is null or substring(coalesce(r.idempotency_key, '') from '-REFUND-([0-9a-f]{8})$') is distinct from decision)) then
    raise exception 'A refund is recorded for this deal; its funds cannot also be released';
  end if;
  return new;
end $$;
revoke execute on function public.sec_guard_release_vs_refund() from public, anon, authenticated;
drop trigger if exists sec_guard_release_vs_refund on public.deal_transactions;
create trigger sec_guard_release_vs_refund before insert on public.deal_transactions
  for each row execute function public.sec_guard_release_vs_refund();

-- QA final L2: an automatic release (no actor: run_auto_release, the milestone auto-release and the retention release
-- jobs, auction legs from the auto-release run) is refused while the deal is frozen. The deal row is read FOR SHARE, so a
-- freeze still being committed is waited for and then wins. Releases by people (buyer, staff decisions) are unaffected.
create or replace function public.sec_guard_auto_release_frozen()
returns trigger language plpgsql security definer set search_path = public as $$
declare is_frozen boolean;
begin
  if new.kind <> 'release' or new.created_by is not null or new.status not in ('pending', 'processing', 'succeeded') then return new; end if;
  select frozen into is_frozen from public.deals where id = new.deal_id for share;
  if coalesce(is_frozen, false) then
    raise exception 'Automatic release refused: this deal is on hold by Insight';
  end if;
  return new;
end $$;
revoke execute on function public.sec_guard_auto_release_frozen() from public, anon, authenticated;
drop trigger if exists sec_guard_auto_release_frozen on public.deal_transactions;
create trigger sec_guard_auto_release_frozen before insert on public.deal_transactions
  for each row execute function public.sec_guard_auto_release_frozen();
