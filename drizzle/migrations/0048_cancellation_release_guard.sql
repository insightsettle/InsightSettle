-- QA fix (critical): a cancellation review could pay out twice. While a review was open the buyer could still
-- release, and approval neither checked for a release in flight nor made the deal transition conditional.
-- 1. proposal_version: approval must name the exact proposal it approves (changed proposals are refused).
-- 2. apply_cancellation_refund: ONE locked transaction (request row, then deal row FOR UPDATE) that re-checks the
--    proposal, the deal (held, not shipped, no open dispute) and that NO release or refund exists in a non-failed
--    state, then inserts the refund rows, approves the request and moves the deal to refunded.
-- 3. guard_release_during_cancellation: a release cannot be inserted while a cancellation request is open (requested
--    or proposed) or approved; it takes a share lock on the deal row, so it serialises with step 2.
-- 4. run_auto_release skips deals with such a request (the guard would otherwise abort the whole job).
-- Idempotent. Requires 0047.

alter table public.cancellation_requests add column if not exists proposal_version integer not null default 0;

create or replace function public.apply_cancellation_refund(
  _request uuid, _actor uuid, _proposal_version integer, _decision_note text, _fee_policy text, _funding uuid,
  _refund_amount numeric, _refund_currency text, _refund_key text,
  _fee_total numeric, _fee numeric, _fee_currency text, _fee_key text, _note text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r public.cancellation_requests; d public.deals; main_id uuid; fee_id uuid;
begin
  select * into r from public.cancellation_requests where id = _request for update;
  if not found then raise exception 'Cancellation request not found'; end if;
  select * into d from public.deals where id = r.deal_id for update;
  if r.status <> 'proposed' then raise exception 'This cancellation request was already decided or is not proposed'; end if;
  if r.proposal_version is distinct from _proposal_version then raise exception 'The proposal changed since it was reviewed. Review it again'; end if;
  if r.proposed_by is null or r.proposed_by = _actor then raise exception 'A second staff member must approve the proposal'; end if;
  if d.status <> 'held' or d.shipped_at is not null or coalesce(d.shipping_status, '') in ('shipped', 'in_transit', 'out_for_delivery', 'delivered') then
    raise exception 'This deal can no longer be cancelled with a refund';
  end if;
  if exists (select 1 from public.disputes where deal_id = d.id and status <> 'resolved') then raise exception 'A dispute is open on this deal'; end if;
  if exists (select 1 from public.deal_transactions where deal_id = d.id and kind in ('release', 'refund') and status in ('pending', 'processing', 'succeeded')) then
    raise exception 'A release, payout or refund already exists for this deal; the cancellation cannot be applied';
  end if;
  if not exists (select 1 from public.deal_transactions where id = _funding and deal_id = d.id and kind = 'funding' and status = 'succeeded') then
    raise exception 'No confirmed funding was found for this deal';
  end if;
  insert into public.deal_transactions(deal_id, kind, amount, fee, currency, status, provider, original_transaction_id, idempotency_key, note, created_by)
    values (d.id, 'refund', _refund_amount, 0, _refund_currency, 'processing', 'manual', _funding, _refund_key, _note, _actor)
    returning id into main_id;
  if coalesce(_fee_total, 0) > 0 then
    insert into public.deal_transactions(deal_id, kind, amount, fee, currency, status, provider, original_transaction_id, idempotency_key, note, created_by)
      values (d.id, 'refund', _fee_total, _fee, _fee_currency, 'processing', 'manual', _funding, _fee_key, left(_note || ' · Insight fee and VAT refunded', 500), _actor)
      returning id into fee_id;
  end if;
  update public.cancellation_requests set status = 'approved', decided_by = _actor, decided_at = now(), decision_note = _decision_note,
    fee_policy = _fee_policy, refund_transaction_id = main_id, fee_refund_transaction_id = fee_id, updated_at = now() where id = r.id;
  update public.deals set status = 'refunded', cancelled_at = now(), refunded_amount = _refund_amount where id = d.id and status = 'held';
  return jsonb_build_object('refund_id', main_id, 'fee_refund_id', fee_id);
end $$;
revoke all on function public.apply_cancellation_refund(uuid, uuid, integer, text, text, uuid, numeric, text, text, numeric, numeric, text, text, text) from public, anon, authenticated;
grant execute on function public.apply_cancellation_refund(uuid, uuid, integer, text, text, uuid, numeric, text, text, numeric, numeric, text, text, text) to service_role;

create or replace function public.guard_release_during_cancellation()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.kind <> 'release' or new.status not in ('pending', 'processing', 'succeeded') then return new; end if;
  -- Waits for an approval in progress (it holds the deal row FOR UPDATE), then sees its outcome.
  perform 1 from public.deals where id = new.deal_id for share;
  if exists (select 1 from public.cancellation_requests c where c.deal_id = new.deal_id and c.status in ('requested', 'proposed', 'approved')) then
    raise exception 'Release is paused while Insight reviews a cancellation request on this deal';
  end if;
  return new;
end $$;
revoke execute on function public.guard_release_during_cancellation() from public, anon, authenticated;
drop trigger if exists guard_release_during_cancellation on public.deal_transactions;
create trigger guard_release_during_cancellation before insert on public.deal_transactions
  for each row execute function public.guard_release_during_cancellation();

-- Auto-release skips a deal under cancellation review (same technique as 0006: patch the live definition, refuse if unexpected).
do $$
declare def text; needle text := 'AND auto_release_at IS NOT NULL AND auto_release_at <= now()';
begin
  select pg_get_functiondef(oid) into def from pg_proc where oid = 'public.run_auto_release()'::regprocedure;
  if position('cancellation_requests' in def) > 0 then return; end if;
  if position(needle in def) = 0 then raise exception 'Unexpected auto-release function; refusing to alter it'; end if;
  def := replace(def, needle, needle || E'\n           AND NOT EXISTS (SELECT 1 FROM cancellation_requests c WHERE c.deal_id=deals.id AND c.status IN (''requested'',''proposed'',''approved''))');
  execute def;
end $$;
