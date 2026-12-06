-- Cancellation review for funded deals (fix: a held deal could not be cancelled with a refund; the "cancellation
-- review" named by the staff status control did not exist).
-- A party's cancellation request on a held deal (before shipment) is stored here and shown in the staff console.
-- One staff member proposes "cancel with a full refund to the buyer"; a second, independent staff member approves it
-- (four-eyes, assertIndependentApprover). Approval creates the refund through the normal settlement path.
-- Service-role only: parties follow the request through deal events and notifications. Idempotent.

create table if not exists public.cancellation_requests (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid not null references public.deals(id) on delete cascade,
  requested_by uuid not null,
  requester_side text not null check (requester_side in ('buyer', 'seller')),
  reason text not null check (length(btrim(reason)) >= 3),
  status text not null default 'requested' check (status in ('requested', 'proposed', 'approved', 'rejected')),
  proposed_by uuid,
  proposed_at timestamptz,
  proposed_note text,
  proposed_insight_fault boolean not null default false,
  decided_by uuid,
  decided_at timestamptz,
  decision_note text,
  fee_policy text check (fee_policy in ('retained', 'refunded')),
  refund_transaction_id uuid references public.deal_transactions(id) on delete set null,
  fee_refund_transaction_id uuid references public.deal_transactions(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- An approval is never made by the proposer (the server also checks approver independence).
  constraint cancellation_requests_four_eyes check (status <> 'approved' or (proposed_by is not null and decided_by is not null and decided_by <> proposed_by))
);

-- At most one open request per deal.
create unique index if not exists cancellation_requests_one_open on public.cancellation_requests (deal_id) where status in ('requested', 'proposed');
create index if not exists cancellation_requests_status on public.cancellation_requests (status, created_at desc);

alter table public.cancellation_requests enable row level security;
revoke all on public.cancellation_requests from public, anon, authenticated;
grant all on public.cancellation_requests to service_role;
