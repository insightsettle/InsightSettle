-- Moyasar sandbox (test mode only). Provider payment ids and provider responses live only here (D-68): service role only.
CREATE TABLE public.provider_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL,
  provider_payment_id text NOT NULL,
  environment text NOT NULL DEFAULT 'sandbox' CHECK (environment = 'sandbox'),
  deal_id uuid,
  fx_quote_id uuid,
  milestone_id uuid,
  status text NOT NULL CHECK (status IN ('received','applying','applied','failed','rejected','needs_review','refunded','voided')),
  provider_status text,
  amount_minor bigint,
  currency text,
  reason text,
  transaction_id uuid,
  source text,
  response jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_payment_id)
);
REVOKE ALL ON public.provider_payments FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.provider_payments TO service_role;
ALTER TABLE public.provider_payments ENABLE ROW LEVEL SECURITY;
CREATE INDEX provider_payments_deal_idx ON public.provider_payments (deal_id, created_at DESC);
-- One quote can be funded by one provider payment only.
CREATE UNIQUE INDEX provider_payments_one_applied_per_quote ON public.provider_payments (fx_quote_id) WHERE status = 'applied';

CREATE TABLE public.provider_webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL,
  environment text NOT NULL DEFAULT 'sandbox' CHECK (environment = 'sandbox'),
  event_id text NOT NULL,
  event_type text NOT NULL,
  provider_payment_id text,
  outcome text NOT NULL DEFAULT 'received',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, event_id)
);
REVOKE ALL ON public.provider_webhook_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.provider_webhook_events TO service_role;
ALTER TABLE public.provider_webhook_events ENABLE ROW LEVEL SECURITY;
CREATE INDEX provider_webhook_events_recent_idx ON public.provider_webhook_events (provider, received_at DESC);
