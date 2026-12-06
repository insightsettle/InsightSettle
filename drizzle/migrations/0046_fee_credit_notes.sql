-- Fee credit notes (fix: the supplier fee invoice was not corrected after a dispute decision).
-- A credit note is a negative tax_invoices row linked to the invoice it corrects (credit_note_of). It is issued by the
-- server when the fee actually kept is lower than what was invoiced: a dispute decision that pro-rates the supplier
-- share, a full refund with no release, or a refunded fee. Its number names the original, e.g. INV-1007-R-CN1, and
-- its single line keeps the original VAT rate. Existing invoices are unchanged. Idempotent.

alter table public.tax_invoices add column if not exists credit_note_of uuid references public.tax_invoices(id) on delete cascade;

-- Still one original invoice per deal (whole-deal funding) or per milestone; credit notes are extra rows.
drop index if exists public.tax_invoices_one_per_deal;
drop index if exists public.tax_invoices_one_per_milestone;
create unique index if not exists tax_invoices_one_per_deal on public.tax_invoices (deal_id) where milestone_id is null and credit_note_of is null;
create unique index if not exists tax_invoices_one_per_milestone on public.tax_invoices (deal_id, milestone_id) where milestone_id is not null and credit_note_of is null;
create index if not exists tax_invoices_credit_note_of on public.tax_invoices (credit_note_of) where credit_note_of is not null;

-- A credit note carries only negative (or zero) amounts; an invoice never does.
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'tax_invoices_credit_note_sign' and conrelid = 'public.tax_invoices'::regclass) then
    alter table public.tax_invoices add constraint tax_invoices_credit_note_sign
      check (credit_note_of is null or (fee <= 0 and vat <= 0 and total <= 0 and (fee < 0 or vat < 0)));
  end if;
end $$;

-- A credit note corrects an original invoice of the same deal, never another credit note.
create or replace function public.tax_invoice_credit_note_guard()
returns trigger language plpgsql set search_path = public as $$
declare o record;
begin
  if new.credit_note_of is null then return new; end if;
  select deal_id, credit_note_of into o from public.tax_invoices where id = new.credit_note_of;
  if not found or o.deal_id <> new.deal_id or o.credit_note_of is not null then
    raise exception 'A credit note must correct an original invoice of the same deal';
  end if;
  return new;
end $$;
revoke execute on function public.tax_invoice_credit_note_guard() from public, anon, authenticated;
drop trigger if exists tax_invoice_credit_note_guard on public.tax_invoices;
create trigger tax_invoice_credit_note_guard before insert or update of credit_note_of, deal_id on public.tax_invoices
  for each row execute function public.tax_invoice_credit_note_guard();
