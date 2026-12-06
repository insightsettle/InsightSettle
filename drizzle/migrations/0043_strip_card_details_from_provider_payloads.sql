-- Removes card and payer details from provider payloads stored before the application started minimising them
-- (QA, 6 Dec 2026), matching what new rows no longer store.
-- Strips only these keys, at the top level of the payment and inside its `source`:
--   token, transaction_url, issuer_name, issuer_country, issuer_card_type, issuer_card_category,
--   ip, authorization_code, reference_number, response_code, callback_url;
-- and, inside `source` only, `name` (the cardholder name). Everything else is kept.
-- No row is added or removed; status, updated_at and every other column are untouched. Safe to run twice.

UPDATE public.provider_payments
SET response = (response - '{token,transaction_url,issuer_name,issuer_country,issuer_card_type,issuer_card_category,ip,authorization_code,reference_number,response_code,callback_url}'::text[])
  || CASE WHEN jsonb_typeof(response->'source') = 'object'
       THEN jsonb_build_object('source', (response->'source') - '{token,transaction_url,issuer_name,issuer_country,issuer_card_type,issuer_card_category,ip,authorization_code,reference_number,response_code,callback_url,name}'::text[])
       ELSE '{}'::jsonb END
WHERE jsonb_typeof(response) = 'object'
  AND (response ?| '{token,transaction_url,issuer_name,issuer_country,issuer_card_type,issuer_card_category,ip,authorization_code,reference_number,response_code,callback_url}'::text[]
    OR (jsonb_typeof(response->'source') = 'object' AND (response->'source') ?| '{token,transaction_url,issuer_name,issuer_country,issuer_card_type,issuer_card_category,ip,authorization_code,reference_number,response_code,callback_url,name}'::text[]));

UPDATE public.provider_webhook_events
SET payload = payload || jsonb_build_object('data',
    ((payload->'data') - '{token,transaction_url,issuer_name,issuer_country,issuer_card_type,issuer_card_category,ip,authorization_code,reference_number,response_code,callback_url}'::text[])
    || CASE WHEN jsonb_typeof(payload->'data'->'source') = 'object'
         THEN jsonb_build_object('source', (payload->'data'->'source') - '{token,transaction_url,issuer_name,issuer_country,issuer_card_type,issuer_card_category,ip,authorization_code,reference_number,response_code,callback_url,name}'::text[])
         ELSE '{}'::jsonb END)
WHERE jsonb_typeof(payload->'data') = 'object'
  AND ((payload->'data') ?| '{token,transaction_url,issuer_name,issuer_country,issuer_card_type,issuer_card_category,ip,authorization_code,reference_number,response_code,callback_url}'::text[]
    OR (jsonb_typeof(payload->'data'->'source') = 'object' AND (payload->'data'->'source') ?| '{token,transaction_url,issuer_name,issuer_country,issuer_card_type,issuer_card_category,ip,authorization_code,reference_number,response_code,callback_url,name}'::text[]));
