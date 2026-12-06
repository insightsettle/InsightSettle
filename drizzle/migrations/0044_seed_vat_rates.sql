-- Fresh environments only: seed the provisional VAT rates on the Insight fee that the code already uses
-- (src/lib/fees.ts VAT_RATES). Until now the migrations seeded only OTHER (0025), so a database built from the
-- migrations priced Bahrain, UAE and Kuwait VAT at the 15% fallback. Production already has these rows.
-- Idempotent and non-destructive: an existing row is never changed (ON CONFLICT DO NOTHING).
insert into public.vat_rates (country_code, rate) values
  ('SA', 0.15),
  ('BH', 0.10),
  ('AE', 0.05),
  ('OM', 0.05),
  ('QA', 0),
  ('KW', 0),
  ('OTHER', 0)
on conflict (country_code) do nothing;
