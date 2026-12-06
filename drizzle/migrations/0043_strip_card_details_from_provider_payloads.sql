-- Removes card details from provider payloads stored before the application started minimising them (QA, 6 Dec 2026).
-- Strips only: token, transaction_url and the issuer fields (issuer_name, issuer_country, issuer_card_type,
-- issuer_card_category), both at the top level of the payment and inside its `source`. Everything else is kept.
-- No row is added or removed; status, updated_at and every other column are untouched.

UPDATE public.provider_payments
SET response = (response - '{token,transaction_url,issuer_name,issuer_country,issuer_card_type,issuer_card_category}'::text[])
  || CASE WHEN jsonb_typeof(response->'source') = 'object'
       THEN jsonb_build_object('source', (response->'source') - '{token,transaction_url,issuer_name,issuer_country,issuer_card_type,issuer_card_category}'::text[])
       ELSE '{}'::jsonb END
WHERE jsonb_typeof(response) = 'object'
  AND (response ?| '{token,transaction_url,issuer_name,issuer_country,issuer_card_type,issuer_card_category}'::text[]
    OR (jsonb_typeof(response->'source') = 'object'
        AND (response->'source') ?| '{token,transaction_url,issuer_name,issuer_country,issuer_card_type,issuer_card_category}'::text[]));

UPDATE public.provider_webhook_events
SET payload = payload || jsonb_build_object('data',
    ((payload->'data') - '{token,transaction_url,issuer_name,issuer_country,issuer_card_type,issuer_card_category}'::text[])
    || CASE WHEN jsonb_typeof(payload->'data'->'source') = 'object'
         THEN jsonb_build_object('source', (payload->'data'->'source') - '{token,transaction_url,issuer_name,issuer_country,issuer_card_type,issuer_card_category}'::text[])
         ELSE '{}'::jsonb END)
WHERE jsonb_typeof(payload->'data') = 'object'
  AND ((payload->'data') ?| '{token,transaction_url,issuer_name,issuer_country,issuer_card_type,issuer_card_category}'::text[]
    OR (jsonb_typeof(payload->'data'->'source') = 'object'
        AND (payload->'data'->'source') ?| '{token,transaction_url,issuer_name,issuer_country,issuer_card_type,issuer_card_category}'::text[]));
