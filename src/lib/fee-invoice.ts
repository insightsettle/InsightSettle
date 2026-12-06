import { normalizeCountry } from "@/lib/fees";
import { roundMoney } from "@/lib/money";

/**
 * Insight fee invoices (presentation only). Each tax_invoices row stores one line per fee payer
 * (payer side and payee side), each already priced at that party's country VAT rate by fees.ts.
 * This module turns those stored lines into one invoice per paying party; it never recalculates fees.
 */

export type StoredLine = {
  party: "buyer" | "supplier"; fee: number; vat_rate: number; vat: number; currency: string;
  /** Credit notes only: the number of the invoice it corrects (as the customer sees it) and why. */
  credit_note_of?: string; reason?: CreditReason;
};
export type StoredInvoice = {
  invoice_number: string; fee: number; vat_rate: number; vat: number; total: number; currency: string;
  issued_at: string; milestone_id: string | null; lines: StoredLine[] | null;
};

/** Why a credit note was issued (one reason per credit note line). */
export type CreditReason = "dispute_decision" | "cancellation" | "fee_refund" | "fee_refund_fault" | "adjustment";
export const CREDIT_REASON_LABEL: Record<CreditReason, readonly [en: string, ar: string]> = {
  dispute_decision: ["Fee reduced by dispute decision", "خُفّضت الرسوم بقرار النزاع"],
  cancellation: ["Supplier fee share not collected (cancellation)", "لم تُحصَّل حصة المورد من الرسوم (إلغاء)"],
  fee_refund: ["Fee refunded (cancellation policy)", "رُدّت الرسوم (سياسة الإلغاء)"],
  fee_refund_fault: ["Fee refunded (Insight failed to perform)", "رُدّت الرسوم (قصور من إنسايت في الأداء)"],
  adjustment: ["Fee adjusted after settlement", "تعديل الرسوم بعد التسوية"],
};

export type BillTo = { name: string; country: string | null; taxNumber: string | null; registrationNumber: string | null; isBusiness: boolean };

export type FeeInvoice = {
  number: string;
  baseNumber: string;
  party: "buyer" | "supplier";
  issuedAt: string;
  milestoneId: string | null;
  currency: string;
  fee: number;
  vatRate: number;
  vat: number;
  total: number;
  /** Standard tax invoice for a VAT-registered business, simplified otherwise. */
  kind: "standard" | "simplified";
  billTo: BillTo;
  /** Set on a credit note (negative amounts): the invoice number it corrects. */
  creditNoteOf: string | null;
  creditReason: CreditReason | null;
};

/** Bilingual document title: tax invoice, simplified tax invoice, or (tax) credit note. */
export function invoiceTitle(inv: Pick<FeeInvoice, "kind" | "creditNoteOf">): { ar: string; en: string } {
  if (inv.creditNoteOf) return inv.kind === "standard" ? { ar: "إشعار دائن ضريبي", en: "Tax credit note" } : { ar: "إشعار دائن ضريبي مبسط", en: "Simplified tax credit note" };
  return inv.kind === "standard" ? { ar: "فاتورة ضريبية", en: "Tax invoice" } : { ar: "فاتورة ضريبية مبسطة", en: "Simplified tax invoice" };
}

export const COUNTRY_LABEL: Record<string, readonly [string, string]> = {
  SA: ["Saudi Arabia", "السعودية"],
  BH: ["Bahrain", "البحرين"],
  AE: ["United Arab Emirates", "الإمارات"],
  OM: ["Oman", "عُمان"],
  QA: ["Qatar", "قطر"],
  KW: ["Kuwait", "الكويت"],
  OTHER: ["Outside the Gulf", "خارج دول الخليج"],
};

export function countryLabel(country: string | null | undefined): readonly [string, string] {
  const code = normalizeCountry(country) ?? "OTHER";
  return COUNTRY_LABEL[code] ?? COUNTRY_LABEL["OTHER"]!;
}

function linesOf(row: StoredInvoice): StoredLine[] {
  // Invoices carry positive lines; credit notes carry negative lines (never zero lines).
  if (Array.isArray(row.lines) && row.lines.length) return row.lines.filter((l) => Number(l.fee) !== 0 || Number(l.vat) !== 0);
  // Older rows without lines: the stored totals are the payer's invoice.
  return [{ party: "buyer", fee: Number(row.fee), vat_rate: Number(row.vat_rate), vat: Number(row.vat), currency: row.currency }];
}

/** One invoice per paying party per stored row. Suffix -P (payer) / -R (payee) keeps numbers unique. */
export function splitFeeInvoices(rows: StoredInvoice[], billing: Record<"buyer" | "supplier", BillTo>): FeeInvoice[] {
  const out: FeeInvoice[] = [];
  for (const row of rows) {
    const lines = linesOf(row);
    for (const l of lines) {
      const fee = Number(l.fee);
      const vat = Number(l.vat);
      const billTo = billing[l.party];
      out.push({
        // A credit note's stored number already names the invoice it corrects, e.g. INV-1007-R-CN1.
        number: l.credit_note_of ? row.invoice_number : lines.length > 1 ? `${row.invoice_number}-${l.party === "buyer" ? "P" : "R"}` : row.invoice_number,
        baseNumber: row.invoice_number,
        party: l.party,
        issuedAt: row.issued_at,
        milestoneId: row.milestone_id,
        currency: l.currency,
        fee,
        vatRate: Number(l.vat_rate),
        vat,
        total: roundMoney(fee + vat, l.currency),
        kind: billTo.isBusiness && billTo.taxNumber ? "standard" : "simplified",
        billTo,
        creditNoteOf: l.credit_note_of ?? null,
        creditReason: l.credit_note_of ? (l.reason ?? "adjustment") : null,
      });
    }
  }
  return out;
}

/* ------------------------------ credit notes ------------------------------ */

export type InvoiceRecord = StoredInvoice & { id: string; credit_note_of: string | null };
export type FeeLedgerRow = { account: string; debit: number | string; credit: number | string; currency: string; transaction_id: string | null };
export type FeeTx = { id: string; kind: string; status: string; milestone_id: string | null };
export type CreditNoteDraft = {
  originalId: string; originalNumber: string; number: string; milestoneId: string | null;
  party: "buyer" | "supplier"; currency: string; fee: number; vatRate: number; vat: number; total: number; reason: CreditReason;
};

/** The number a party sees for one line of a stored invoice (base, or base-P / base-R when both parties pay). */
export function displayNumber(row: Pick<StoredInvoice, "invoice_number" | "lines">, party: "buyer" | "supplier") {
  const lines = (row.lines ?? []).filter((l) => Number(l.fee) > 0);
  return lines.length > 1 ? `${row.invoice_number}-${party === "buyer" ? "P" : "R"}` : row.invoice_number;
}

/**
 * Credit notes owed for one deal (pure). For each original invoice whose scope is final (the whole deal, or its
 * milestone), each party's line is compared with what the ledger actually kept for that party in that scope:
 * the payer's share is booked by funding (and reversed by a fee refund), the payee's share by releases
 * (pro-rated by a dispute decision, absent after a full refund). When the fee or VAT kept is lower than what was
 * invoiced (less earlier credit notes), a credit note for the difference is due, with VAT reversed by the same
 * amount the ledger reversed (so invoice and ledger totals agree; the rate is the original line's rate).
 */
export function creditNotesDue(input: {
  invoices: InvoiceRecord[];
  ledger: FeeLedgerRow[];
  transactions: FeeTx[];
  /** Whether no further money can move in a scope: null = the whole deal, otherwise a milestone id. */
  isFinal: (milestoneId: string | null) => boolean;
}): CreditNoteDraft[] {
  const out: CreditNoteDraft[] = [];
  const originals = input.invoices.filter((i) => !i.credit_note_of);
  for (const o of originals) {
    if (!input.isFinal(o.milestone_id)) continue;
    const scope = input.transactions.filter((t) => t.status === "succeeded" && (o.milestone_id == null || t.milestone_id === o.milestone_id));
    const notes = input.invoices.filter((i) => i.credit_note_of === o.id);
    for (const l of (o.lines ?? []).filter((x) => Number(x.fee) > 0)) {
      const kinds = l.party === "buyer" ? ["funding", "refund"] : ["release"];
      const txIds = new Set(scope.filter((t) => kinds.includes(t.kind)).map((t) => t.id));
      const kept = (account: string) => roundMoney(input.ledger
        .filter((r) => r.account === account && r.currency === l.currency && r.transaction_id && txIds.has(r.transaction_id))
        .reduce((s, r) => s + Number(r.credit) - Number(r.debit), 0), l.currency);
      const mine = notes.flatMap((n) => (n.lines ?? []).filter((x) => x.party === l.party && x.currency === l.currency));
      const invoicedFee = roundMoney(Number(l.fee) + mine.reduce((s, x) => s + Number(x.fee), 0), l.currency);
      const invoicedVat = roundMoney(Number(l.vat) + mine.reduce((s, x) => s + Number(x.vat), 0), l.currency);
      const fee = Math.max(0, roundMoney(invoicedFee - kept("insight_fee_revenue"), l.currency));
      const vat = Math.max(0, roundMoney(invoicedVat - kept("vat_payable"), l.currency));
      if (fee === 0 && vat === 0) continue;
      const originalNumber = displayNumber(o, l.party);
      out.push({
        originalId: o.id, originalNumber, number: `${originalNumber}-CN${mine.length + 1}`, milestoneId: o.milestone_id,
        party: l.party, currency: l.currency, fee: -fee, vatRate: Number(l.vat_rate), vat: -vat,
        total: -roundMoney(fee + vat, l.currency), reason: creditReasonFor(l.party, scope),
      });
    }
  }
  return out;
}

/**
 * The reason for one credit note line, from the transactions that settled its scope: the payer's fee comes back only
 * through a fee refund (Insight's failure to perform, or the cancellation policy); the payee's share is reduced by a
 * dispute decision, or never collected because the deal was cancelled and fully refunded.
 */
export function creditReasonFor(party: "buyer" | "supplier", txs: { kind: string; idempotency_key?: string | null; release_part?: string | null }[]): CreditReason {
  const keys = txs.map((t) => String(t.idempotency_key ?? ""));
  const dispute = txs.some((t) => t.release_part === "dispute") || keys.some((k) => /-(REFUND|RELEASE)-[0-9a-f]{8}$/.test(k));
  if (party === "buyer") {
    if (keys.some((k) => k.includes("-FEEREFUND-FAULT-"))) return "fee_refund_fault";
    if (keys.some((k) => k.includes("-FEEREFUND-"))) return "fee_refund";
    return dispute ? "dispute_decision" : "adjustment";
  }
  if (dispute) return "dispute_decision";
  if (keys.some((k) => /-REFUND-CANCEL/.test(k))) return "cancellation";
  return "adjustment";
}

/**
 * R4 reconciliation: for each closed deal, per currency, the sum of ALL its invoice rows (originals and credit notes)
 * must equal what the ledger kept in insight_fee_revenue + vat_payable. Returns the deals that differ (a deal with
 * ledger fee rows but no invoice also differs). Comparing one invoice row with the whole deal's ledger would flag
 * every deal that has a credit note or per-milestone invoices.
 */
export function invoiceLedgerExceptions(
  invoices: { deal_id: string; currency: string; fee: number | string; vat: number | string; lines: StoredLine[] | null }[],
  ledger: { deal_id: string; account: string; currency: string; debit: number | string; credit: number | string }[],
  closedDealIds: Set<string>,
): string[] {
  const billed: Record<string, Record<string, number>> = {};
  const kept: Record<string, Record<string, number>> = {};
  const add = (m: Record<string, Record<string, number>>, deal: string, c: string, v: number) => { (m[deal] ??= {})[c] = ((m[deal] ??= {})[c] ?? 0) + v; };
  for (const inv of invoices) {
    if (!closedDealIds.has(inv.deal_id)) continue;
    const lines = Array.isArray(inv.lines) && inv.lines.length ? inv.lines : [{ currency: inv.currency, fee: Number(inv.fee), vat: Number(inv.vat) } as StoredLine];
    for (const l of lines) add(billed, inv.deal_id, l.currency, Number(l.fee) + Number(l.vat));
  }
  for (const l of ledger) {
    if (!closedDealIds.has(l.deal_id) || !["insight_fee_revenue", "vat_payable"].includes(l.account)) continue;
    add(kept, l.deal_id, l.currency, Number(l.credit) - Number(l.debit));
  }
  const out: string[] = [];
  for (const deal of new Set([...Object.keys(billed), ...Object.keys(kept)])) {
    const currencies = new Set([...Object.keys(billed[deal] ?? {}), ...Object.keys(kept[deal] ?? {})]);
    if ([...currencies].some((c) => roundMoney((billed[deal]?.[c] ?? 0) - (kept[deal]?.[c] ?? 0), c) !== 0)) out.push(deal);
  }
  return out.sort();
}

/** ZATCA phase-1 style QR payload: TLV of seller, VAT number, timestamp, total, VAT (base64). */
export function zatcaTlv(values: string[]) {
  const enc = new TextEncoder();
  const bytes: number[] = [];
  values.forEach((v, i) => {
    const b = enc.encode(v);
    bytes.push(i + 1, b.length, ...b);
  });
  let bin = "";
  bytes.forEach((x) => (bin += String.fromCharCode(x)));
  return btoa(bin);
}
