import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { disputeSplit, feeRefundLedger, fundingLedger, payInQuote, splitFee } from "./fees";
import { creditNotesDue, creditReasonFor, invoiceLedgerExceptions, splitFeeInvoices, type BillTo, type InvoiceRecord } from "./fee-invoice";
import { issueDueCreditNotes } from "./settlement.server";
import { roundMoney } from "./money";

// In-memory Data API substitute (same shape as settlement.test.ts).
function database(tables: Record<string, any[]>) {
  return { from(table: string) {
    const filters: ((r: any) => boolean)[] = [];
    let inserted: any;
    const q: any = {
      select() { return q; }, order() { return q; }, limit() { return q; },
      eq(k: string, v: any) { filters.push(r => r[k] === v); return q; },
      in(k: string, v: any[]) { filters.push(r => v.includes(r[k])); return q; },
      insert(v: any) { inserted = (Array.isArray(v) ? v : [v]).map((r: any) => ({ id: `id-${Math.random().toString(16).slice(2)}`, issued_at: "2026-12-06T10:00:00Z", ...r })); return q; },
      async maybeSingle() { const r = await q; return { data: r.data[0] ?? null, error: null }; },
      then(resolve: any) {
        const rows = (tables[table] ?? []).filter(r => filters.every(f => f(r)));
        if (inserted) (tables[table] ??= []).push(...inserted);
        return Promise.resolve({ data: rows, error: null }).then(resolve);
      },
    };
    return q;
  } };
}

// Scenario 5 of the simulation: services deal KWD 50,659.324, fee split, UAE buyer pays in AED, Kuwait supplier (0% VAT).
const b = splitFee({ amount: 50_659.324, currency: "KWD", fee: 1_237.01, feePayer: "split", buyerCountry: "AE", supplierCountry: "KW" });
const payIn = payInQuote(b, "AED", 11.843862, 11.950457);
const person: BillTo = { name: "Fictional Co", country: "KW", taxNumber: null, registrationNumber: null, isBusiness: false };
const original = (): InvoiceRecord => ({
  id: "inv-1", credit_note_of: null, invoice_number: "INV-1007", milestone_id: null, issued_at: "2026-12-06T09:00:00Z",
  fee: payIn.insightFee, vat_rate: b.buyerVatRate, vat: payIn.vatPayable, total: payIn.insightFee + payIn.vatPayable, currency: "AED",
  lines: [
    { party: "buyer", fee: payIn.insightFee, vat_rate: b.buyerVatRate, vat: payIn.vatPayable, currency: "AED" },
    { party: "supplier", fee: b.sellerShare, vat_rate: b.sellerVatRate, vat: b.sellerVat, currency: "KWD" },
  ],
});
const ledgerOf = (txId: string, rows: { account: string; debit: number; credit: number; currency: string }[]) => rows.map(r => ({ ...r, transaction_id: txId, deal_id: "deal" }));

function disputedDeal(buyerPercent: number, releaseStatus = "succeeded") {
  const p = disputeSplit(b, buyerPercent);
  const txs = [
    { id: "fund", deal_id: "deal", kind: "funding", status: "succeeded", milestone_id: null, idempotency_key: "DL-5-FUND" },
    { id: "refund", deal_id: "deal", kind: "refund", status: "succeeded", milestone_id: null, idempotency_key: "DL-5-REFUND-1a2b3c4d" },
    ...(p.releaseGross > 0 ? [{ id: "release", deal_id: "deal", kind: "release", status: releaseStatus, milestone_id: null, release_part: "dispute", idempotency_key: "DL-5-RELEASE-1a2b3c4d" }] : []),
  ];
  const ledger = [
    ...ledgerOf("fund", fundingLedger(b, payIn)),
    ...ledgerOf("refund", [{ account: "escrow_held", debit: p.refund, credit: 0, currency: "KWD" }, { account: "buyer_refund_payable", debit: 0, credit: p.refund, currency: "KWD" }]),
    ...(releaseStatus === "succeeded" ? ledgerOf("release", p.ledger) : []),
  ];
  return { p, txs, ledger };
}

describe("credit notes when the fee kept is lower than invoiced", () => {
  it("scenario 5 (dispute 70% buyer): supplier invoice corrected by INV-1007-R-CN1 for the pro-rated difference", () => {
    const { p, txs, ledger } = disputedDeal(70);
    const due = creditNotesDue({ invoices: [original()], ledger, transactions: txs, isFinal: () => true });
    expect(due).toHaveLength(1);
    expect(due[0]).toMatchObject({ number: "INV-1007-R-CN1", originalNumber: "INV-1007-R", party: "supplier", currency: "KWD" });
    expect(due[0]!.fee).toBe(-roundMoney(b.sellerShare - p.sellerShare, "KWD"));
    expect(due[0]!.vat).toBe(-roundMoney(b.sellerVat - p.sellerVat, "KWD"));
    expect(due[0]!.vatRate).toBe(b.sellerVatRate);
  });

  it("nothing is due before the deal is final (the release is still processing)", () => {
    const { txs, ledger } = disputedDeal(70, "processing");
    expect(creditNotesDue({ invoices: [original()], ledger, transactions: txs, isFinal: () => false })).toEqual([]);
  });

  it("full refund: the uncollected supplier share is credited in full; the buyer's collected share is kept", () => {
    const { txs, ledger } = disputedDeal(100);
    const due = creditNotesDue({ invoices: [original()], ledger, transactions: txs, isFinal: () => true });
    expect(due.map(d => [d.number, d.fee, d.vat])).toEqual([["INV-1007-R-CN1", -b.sellerShare, -b.sellerVat]]);
  });

  it("full release: nothing is due", () => {
    const { txs, ledger } = disputedDeal(0);
    expect(creditNotesDue({ invoices: [original()], ledger, transactions: txs, isFinal: () => true })).toEqual([]);
  });

  it("refunded fee (policy 'refunded'): the buyer's invoice is credited in full, VAT reversed", () => {
    const { txs, ledger } = disputedDeal(100);
    const feeTx = { id: "feeref", deal_id: "deal", kind: "refund", status: "succeeded", milestone_id: null, idempotency_key: "DL-5-FEEREFUND-CANCEL-1a2b3c4d" };
    const all = [...txs, feeTx];
    const rows = [...ledger, ...ledgerOf("feeref", feeRefundLedger(payIn.insightFee, payIn.vatPayable, "AED"))];
    const due = creditNotesDue({ invoices: [original()], ledger: rows, transactions: all, isFinal: () => true });
    expect(due.map(d => [d.number, d.party, d.fee, d.vat, d.reason])).toEqual([
      ["INV-1007-P-CN1", "buyer", -payIn.insightFee, -payIn.vatPayable, "fee_refund"],
      ["INV-1007-R-CN1", "supplier", -b.sellerShare, -b.sellerVat, "dispute_decision"],
    ]);
  });

  it("issues once through the settlement helper; invoice totals then equal ledger totals per currency (R4)", async () => {
    const { txs, ledger } = disputedDeal(70);
    const tables: Record<string, any[]> = {
      tax_invoices: [{ ...original(), deal_id: "deal" }], deals: [{ id: "deal", status: "partially_refunded" }],
      deal_transactions: txs, ledger_entries: ledger, deal_milestones: [], deal_events: [],
    };
    const db = database(tables);
    await issueDueCreditNotes(db, "deal");
    await issueDueCreditNotes(db, "deal"); // repeat: nothing more is due
    const notes = tables["tax_invoices"]!.filter(r => r.credit_note_of);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ invoice_number: "INV-1007-R-CN1", credit_note_of: "inv-1", currency: "KWD" });
    expect(notes[0].fee).toBeLessThan(0);
    expect(tables["deal_events"]![0].title).toBe("Credit note INV-1007-R-CN1 issued for invoice INV-1007-R");
    for (const c of ["AED", "KWD"]) {
      const billed = tables["tax_invoices"]!.flatMap(r => r.lines).filter((l: any) => l.currency === c).reduce((s: number, l: any) => s + l.fee + l.vat, 0);
      const kept = ledger.filter(l => l.currency === c && ["insight_fee_revenue", "vat_payable"].includes(l.account)).reduce((s, l) => s + l.credit - l.debit, 0);
      expect(roundMoney(billed - kept, c)).toBe(0);
    }
    // Shown in invoice lists and downloads as a credit note linked to the supplier invoice.
    const shown = splitFeeInvoices(tables["tax_invoices"]!, { buyer: person, supplier: person });
    expect(shown.map(i => [i.number, i.party, i.creditNoteOf])).toEqual([
      ["INV-1007-P", "buyer", null], ["INV-1007-R", "supplier", null], ["INV-1007-R-CN1", "supplier", "INV-1007-R"],
    ]);
    expect(shown[2]!.total).toBeLessThan(0);
    expect(shown[2]!.creditReason).toBe("dispute_decision");
  });

  it("gives each credit note line its own reason", () => {
    const cancel = [{ kind: "refund", idempotency_key: "DL-6-REFUND-CANCEL-1a2b3c4d" }];
    expect(creditReasonFor("supplier", cancel)).toBe("cancellation");
    expect(creditReasonFor("buyer", [...cancel, { kind: "refund", idempotency_key: "DL-6-FEEREFUND-FAULT-1a2b3c4d" }])).toBe("fee_refund_fault");
    expect(creditReasonFor("buyer", [...cancel, { kind: "refund", idempotency_key: "DL-6-FEEREFUND-CANCEL-1a2b3c4d" }])).toBe("fee_refund");
    expect(creditReasonFor("supplier", [{ kind: "release", release_part: "dispute", idempotency_key: "DL-5-RELEASE-1a2b3c4d" }])).toBe("dispute_decision");
    expect(creditReasonFor("supplier", [{ kind: "refund", idempotency_key: "DL-5-REFUND-1a2b3c4d" }])).toBe("dispute_decision");
  });

  it("does not fail the settlement when migration 0046 is not applied", async () => {
    const db = { from: () => { const q: any = { select: () => q, eq: () => Promise.resolve({ data: null, error: { code: "42703", message: 'column tax_invoices.credit_note_of does not exist' } }) }; return q; } };
    await expect(issueDueCreditNotes(db, "deal")).resolves.toEqual([]);
  });
});

describe("R4: invoices vs ledger per deal and currency (QA #3)", () => {
  const closed = new Set(["deal"]);
  it("a dispute credit note: no exception (the per-row comparison flagged it)", () => {
    const { txs, ledger } = disputedDeal(70);
    const [cn] = creditNotesDue({ invoices: [original()], ledger, transactions: txs, isFinal: () => true });
    const rows = [{ ...original(), deal_id: "deal" }, { deal_id: "deal", currency: "KWD", fee: cn!.fee, vat: cn!.vat, lines: [{ party: "supplier" as const, fee: cn!.fee, vat_rate: 0, vat: cn!.vat, currency: "KWD" }] }];
    expect(invoiceLedgerExceptions(rows, ledger, closed)).toEqual([]);
    // Without the credit note the deal is (correctly) an exception.
    expect(invoiceLedgerExceptions([rows[0]!], ledger, closed)).toEqual(["deal"]);
  });
  it("two credit notes (payer fee refunded, payee share not collected): no exception", () => {
    const { txs, ledger } = disputedDeal(100);
    const feeTx = { id: "feeref", deal_id: "deal", kind: "refund", status: "succeeded", milestone_id: null, idempotency_key: "DL-5-FEEREFUND-FAULT-1a2b3c4d" };
    const all = [...txs, feeTx];
    const rows = [...ledger, ...ledgerOf("feeref", feeRefundLedger(payIn.insightFee, payIn.vatPayable, "AED"))];
    const notes = creditNotesDue({ invoices: [original()], ledger: rows, transactions: all, isFinal: () => true });
    expect(notes).toHaveLength(2);
    const invoices = [{ ...original(), deal_id: "deal" }, ...notes.map(n => ({ deal_id: "deal", currency: n.currency, fee: n.fee, vat: n.vat, lines: [{ party: n.party, fee: n.fee, vat_rate: n.vatRate, vat: n.vat, currency: n.currency }] }))];
    expect(invoiceLedgerExceptions(invoices, rows, closed)).toEqual([]);
    expect(invoiceLedgerExceptions(invoices, rows, new Set())).toEqual([]); // open deals are not compared
  });
});

describe("0046_fee_credit_notes migration (PGlite)", () => {
  it("allows linked negative credit notes and keeps one original invoice per deal", async () => {
    const db = new PGlite();
    await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;");
    await db.exec(`CREATE TABLE public.deals (id uuid PRIMARY KEY);
      CREATE TABLE public.deal_milestones (id uuid PRIMARY KEY);
      CREATE SEQUENCE public.tax_invoice_seq START 1001;
      CREATE TABLE public.tax_invoices (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), deal_id uuid NOT NULL REFERENCES public.deals(id) UNIQUE,
        invoice_number text NOT NULL UNIQUE DEFAULT ('INV-' || nextval('public.tax_invoice_seq')), fee numeric NOT NULL, vat_rate numeric NOT NULL,
        vat numeric NOT NULL, total numeric NOT NULL, currency text NOT NULL DEFAULT 'SAR', issued_at timestamptz NOT NULL DEFAULT now());
      ALTER TABLE public.tax_invoices ADD COLUMN IF NOT EXISTS lines jsonb;`);
    await db.exec(readFileSync(new URL("../../drizzle/migrations/0023_per_milestone_funding.sql", import.meta.url), "utf8").split("\n").filter(l => /tax_invoices/.test(l)).join("\n"));
    const m = readFileSync(new URL("../../drizzle/migrations/0046_fee_credit_notes.sql", import.meta.url), "utf8");
    await db.exec(m);
    await db.exec(m); // idempotent
    const d1 = "00000000-0000-0000-0000-000000000001", d2 = "00000000-0000-0000-0000-000000000002";
    await db.exec(`INSERT INTO deals VALUES ('${d1}'), ('${d2}')`);
    const orig = (await db.query<{ id: string }>(`INSERT INTO tax_invoices(deal_id, fee, vat_rate, vat, total, currency) VALUES ('${d1}', 618.505, 0, 0, 618.505, 'KWD') RETURNING id`)).rows[0]!.id;
    await db.query(`INSERT INTO tax_invoices(deal_id, invoice_number, credit_note_of, fee, vat_rate, vat, total, currency) VALUES ($1, 'INV-1001-R-CN1', $2, -432.954, 0, 0, -432.954, 'KWD')`, [d1, orig]);
    await expect(db.exec(`INSERT INTO tax_invoices(deal_id, fee, vat_rate, vat, total) VALUES ('${d1}', 1, 0, 0, 1)`)).rejects.toThrow(/tax_invoices_one_per_deal/);
    await expect(db.query(`INSERT INTO tax_invoices(deal_id, invoice_number, credit_note_of, fee, vat_rate, vat, total) VALUES ($1, 'X-CN2', $2, 5, 0, 0, 5)`, [d1, orig])).rejects.toThrow(/credit_note_sign/);
    await expect(db.query(`INSERT INTO tax_invoices(deal_id, invoice_number, credit_note_of, fee, vat_rate, vat, total) VALUES ($1, 'X-CN3', $2, -1, 0, 0, -1)`, [d2, orig])).rejects.toThrow(/original invoice of the same deal/);
    const cn = (await db.query<{ id: string }>(`SELECT id FROM tax_invoices WHERE credit_note_of IS NOT NULL`)).rows[0]!.id;
    await expect(db.query(`INSERT INTO tax_invoices(deal_id, invoice_number, credit_note_of, fee, vat_rate, vat, total) VALUES ($1, 'X-CN4', $2, -1, 0, 0, -1)`, [d1, cn])).rejects.toThrow(/original invoice/);
    expect((await db.query(`SELECT count(*)::int n FROM tax_invoices`)).rows[0]).toEqual({ n: 2 });
    // The demo reset deletes every invoice in one statement.
    await db.exec(`DELETE FROM tax_invoices WHERE true`);
    await db.close();
  }, 30_000);
});
