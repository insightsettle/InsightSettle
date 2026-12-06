import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FEE_ON_CANCELLATION_AFTER_FUNDING, fundingLedger, ledgerBalance, payInQuote, splitFee } from "./fees";
import { cancellableWithRefund, cancellationRefundPlan, cancellationStep } from "./cancellation-review";
import { roundMoney } from "./money";

const approver = vi.hoisted(() => ({ independent: [] as unknown[][], established: [] as unknown[][] }));
vi.mock("@/lib/approver-independence.server", () => ({
  assertIndependentApprover: async (...a: unknown[]) => { approver.independent.push(a); },
  assertEstablishedProposer: async (...a: unknown[]) => { approver.established.push(a); },
}));

// Column defaults the database would apply.
const DEFAULTS: Record<string, Record<string, unknown>> = { cancellation_requests: { status: "requested", proposed_insight_fault: false } };
// In-memory Data API substitute with the filters these code paths use.
function database(tables: Record<string, any[]>) {
  let seq = 0;
  return { from(table: string) {
    const filters: ((r: any) => boolean)[] = [];
    let patch: any; let inserted: any;
    const q: any = {
      select() { return q; }, order() { return q; }, limit() { return q; },
      eq(k: string, v: any) { filters.push(r => r[k] === v); return q; },
      neq(k: string, v: any) { filters.push(r => r[k] !== v); return q; },
      is(k: string, v: any) { filters.push(r => (r[k] ?? null) === v); return q; },
      in(k: string, v: any[]) { filters.push(r => v.includes(r[k])); return q; },
      lt() { return q; },
      update(v: any) { patch = v; return q; },
      insert(v: any) { inserted = (Array.isArray(v) ? v : [v]).map((r: any) => ({ id: `${table}-${++seq}`, created_at: new Date(Date.now() + seq).toISOString(), ...(DEFAULTS[table] ?? {}), ...r })); return q; },
      async maybeSingle() { const r = await q; return { data: r.data[0] ?? null, error: null }; },
      async single() { return q.maybeSingle(); },
      then(resolve: any) {
        if (inserted) { (tables[table] ??= []).push(...inserted); return Promise.resolve({ data: inserted, error: null }).then(resolve); }
        const rows = (tables[table] ?? []).filter(r => filters.every(f => f(r)));
        if (patch) rows.forEach(r => Object.assign(r, patch));
        return Promise.resolve({ data: rows, error: null }).then(resolve);
      },
    };
    return q;
  } };
}
const notify = { notifyDealParties: async () => {}, notifyUsers: async () => {}, staffUserIds: async () => [] };

// Scenario 6 of the simulation: goods SAR 150,000, buyer pays the fee (3%) + 15% VAT, cancelled after funding.
const b = splitFee({ amount: 150_000, currency: "SAR", fee: 4_500, feePayer: "buyer", buyerCountry: "SA", supplierCountry: "SA" });
const payIn = payInQuote(b, "SAR", 1, 1);
const split = splitFee({ amount: 150_000, currency: "SAR", fee: 4_500, feePayer: "split", buyerCountry: "SA", supplierCountry: "SA" });
const splitPayIn = payInQuote(split, "SAR", 1, 1);

describe("cancellation review rules (pure)", () => {
  it("defaults to fee retained (C05 proposed default)", () => {
    expect(FEE_ON_CANCELLATION_AFTER_FUNDING).toBe("retained");
  });
  it("refunds the whole held amount and retains the fee by default", () => {
    expect(cancellationRefundPlan(b, payIn, false)).toEqual({ refund: 150_000, currency: "SAR", feePolicy: "retained", feeRefund: null });
  });
  it("refunds fee + VAT when Insight failed to perform, or when the policy is set to refunded", () => {
    const refunded = { refund: 150_000, currency: "SAR", feePolicy: "refunded", feeRefund: { fee: 4_500, vat: 675, total: 5_175, currency: "SAR" } };
    expect(cancellationRefundPlan(b, payIn, true)).toEqual(refunded);
    expect(cancellationRefundPlan(b, payIn, false, "refunded")).toEqual(refunded);
  });
  it("only a held deal that has not shipped can be cancelled with a refund", () => {
    expect(cancellableWithRefund({ status: "held" })).toBe(true);
    expect(cancellableWithRefund({ status: "held", shipping_status: "shipped" })).toBe(false);
    expect(cancellableWithRefund({ status: "held", shipped_at: "2026-12-01" })).toBe(false);
    expect(cancellableWithRefund({ status: "delivered" })).toBe(false);
    expect(cancellableWithRefund({ status: "pending_funding" })).toBe(false);
  });
  it("four-eyes: first call proposes, the proposer re-proposes, another staff member approves only the same decision", () => {
    expect(cancellationStep({ status: "requested" }, "A", false).kind).toBe("propose");
    expect(cancellationStep({ status: "proposed", proposed_by: "A" }, "A", true).kind).toBe("propose");
    expect(cancellationStep({ status: "proposed", proposed_by: "A", proposed_insight_fault: false }, "B", false).kind).toBe("approve");
    expect(cancellationStep({ status: "proposed", proposed_by: "A", proposed_insight_fault: false }, "B", true).kind).toBe("mismatch");
  });
});

function heldDeal(breakdown = b, quote = payIn) {
  const tables: Record<string, any[]> = {
    deals: [{ id: "deal", ref: "DL-6", status: "held", buyer_id: "buyer", seller_id: "seller", amount: 150_000, currency: "SAR", shipping_status: null, shipped_at: null }],
    deal_transactions: [{ id: "fund", deal_id: "deal", kind: "funding", status: "succeeded", milestone_id: null, fx_quote_id: "q1", amount: quote.total, currency: "SAR", created_at: "2026-12-01T00:00:00Z" }],
    fx_quotes: [{ id: "q1", breakdown: { breakdown, payIn: quote } }],
    ledger_entries: fundingLedger(breakdown, quote).map(r => ({ ...r, deal_id: "deal", transaction_id: "fund" })),
    tax_invoices: [{ id: "inv", deal_id: "deal", invoice_number: "INV-1008", milestone_id: null, credit_note_of: null, currency: "SAR",
      lines: [{ party: "buyer", fee: quote.insightFee, vat_rate: breakdown.buyerVatRate, vat: quote.vatPayable, currency: "SAR" },
        ...(breakdown.sellerShare > 0 ? [{ party: "supplier", fee: breakdown.sellerShare, vat_rate: breakdown.sellerVatRate, vat: breakdown.sellerVat, currency: "SAR" }] : [])] }],
    disputes: [], deal_milestones: [], deal_events: [], audit_logs: [], profiles: [],
    cancellation_requests: [],
  };
  return { tables, db: database(tables) };
}

describe("cancellation review flow (server core, in-memory Data API)", () => {
  beforeEach(() => { approver.independent.length = 0; approver.established.length = 0; });

  it("buyer request → staff A proposes → staff B approves: full refund, fee retained, ledger balanced, no held balance", async () => {
    const { recordCancellationRequest, decideCancellationCore } = await import("./cancellation-review.server");
    const { tables, db } = heldDeal();
    expect(await recordCancellationRequest(db, { dealId: "deal", userId: "buyer", side: "buyer", reason: "Store opening postponed (fictional)." })).toBe("created");
    expect(await recordCancellationRequest(db, { dealId: "deal", userId: "buyer", side: "buyer", reason: "Again" })).toBe("exists");
    const id = tables["cancellation_requests"]![0].id;
    expect(await decideCancellationCore(db, notify, "staffA", { requestId: id, action: "refund", insightFault: false, note: "Not shipped; agreed terms allow it." })).toMatchObject({ pending: true });
    expect(tables["deal_transactions"]).toHaveLength(1); // a proposal moves no money
    expect(approver.established).toHaveLength(1);
    await expect(decideCancellationCore(db, notify, "staffB", { requestId: id, action: "refund", insightFault: true, note: "Different decision" })).rejects.toThrow(/must match/);
    const res = await decideCancellationCore(db, notify, "staffB", { requestId: id, action: "refund", insightFault: false, note: "Not shipped; agreed terms allow it." });
    expect(res).toMatchObject({ status: "approved", refund: 150_000, feePolicy: "retained" });
    expect(approver.independent[0]?.slice(1, 3)).toEqual(["staffA", "staffB"]);
    const refund = tables["deal_transactions"]!.filter(t => t.kind === "refund");
    expect(refund.map(t => [t.amount, t.currency, t.status, t.idempotency_key])).toEqual([[150_000, "SAR", "succeeded", `DL-6-REFUND-CANCEL-${id.slice(0, 8)}`]]);
    expect(tables["deals"]![0]).toMatchObject({ status: "refunded", refunded_amount: 150_000 });
    expect(tables["deals"]![0].cancelled_at).toBeTruthy();
    expect(tables["cancellation_requests"]![0]).toMatchObject({ status: "approved", proposed_by: "staffA", decided_by: "staffB", fee_policy: "retained" });
    const rows = tables["ledger_entries"]!;
    expect(ledgerBalance(rows)).toEqual({ SAR: 0 }); // R1
    expect(roundMoney(rows.filter(r => r.account === "escrow_held").reduce((s, r) => s + r.credit - r.debit, 0), "SAR")).toBe(0); // R5
    expect(rows.filter(r => r.account === "insight_fee_revenue").reduce((s, r) => s + r.credit - r.debit, 0)).toBe(4_500); // retained
    expect(tables["tax_invoices"]!.filter(r => r.credit_note_of)).toHaveLength(0); // buyer fee kept: no credit note
    expect(tables["audit_logs"]!.map(a => a.action)).toEqual(["CANCELLATION_PROPOSE", "CANCELLATION_REFUND"]);
    await expect(decideCancellationCore(db, notify, "staffC", { requestId: id, action: "refund", insightFault: false, note: "Again please" })).rejects.toThrow(/already closed/);
  }, 15_000);

  it("Insight fault: fee + VAT refunded in the pay-in currency, buyer credit note issued; split payer's supplier share credited", async () => {
    const { recordCancellationRequest, decideCancellationCore } = await import("./cancellation-review.server");
    const { tables, db } = heldDeal(split, splitPayIn);
    await recordCancellationRequest(db, { dealId: "deal", userId: "seller", side: "seller", reason: "Cannot supply (fictional)." });
    const id = tables["cancellation_requests"]![0].id;
    await decideCancellationCore(db, notify, "staffA", { requestId: id, action: "refund", insightFault: true, note: "Insight onboarding error." });
    await decideCancellationCore(db, notify, "staffB", { requestId: id, action: "refund", insightFault: true, note: "Insight onboarding error." });
    const refunds = tables["deal_transactions"]!.filter(t => t.kind === "refund");
    expect(refunds.map(t => [t.amount, t.fee, t.status])).toEqual([[150_000, 0, "succeeded"], [splitPayIn.insightFee + splitPayIn.vatPayable, splitPayIn.insightFee, "succeeded"]]);
    const rows = tables["ledger_entries"]!;
    expect(ledgerBalance(rows)).toEqual({ SAR: 0 });
    expect(rows.filter(r => r.account === "insight_fee_revenue").reduce((s, r) => s + r.credit - r.debit, 0)).toBe(0);
    expect(rows.filter(r => r.account === "vat_payable").reduce((s, r) => s + r.credit - r.debit, 0)).toBe(0);
    const notes = tables["tax_invoices"]!.filter(r => r.credit_note_of).map(r => [r.invoice_number, r.fee, r.vat, r.lines[0].reason]);
    expect(notes).toEqual([
      ["INV-1008-P-CN1", -splitPayIn.insightFee, -splitPayIn.vatPayable, "fee_refund"],
      ["INV-1008-R-CN1", -split.sellerShare, -split.sellerVat, "cancellation"],
    ]);
    expect(tables["cancellation_requests"]![0].fee_policy).toBe("refunded");
  }, 15_000);

  it("declining moves no money; a shipped deal cannot be refunded through the review", async () => {
    const { recordCancellationRequest, decideCancellationCore } = await import("./cancellation-review.server");
    const { tables, db } = heldDeal();
    await recordCancellationRequest(db, { dealId: "deal", userId: "buyer", side: "buyer", reason: "Changed plans." });
    const id = tables["cancellation_requests"]![0].id;
    tables["deals"]![0].shipping_status = "shipped";
    await expect(decideCancellationCore(db, notify, "staffA", { requestId: id, action: "refund", insightFault: false, note: "Try to refund" })).rejects.toThrow(/no longer be cancelled/);
    expect(await decideCancellationCore(db, notify, "staffA", { requestId: id, action: "reject", insightFault: false, note: "Already shipped." })).toMatchObject({ status: "rejected" });
    expect(tables["deal_transactions"]).toHaveLength(1);
    expect(tables["deals"]![0].status).toBe("held");
  });
});

describe("0047_cancellation_reviews migration (PGlite)", () => {
  it("one open request per deal, approvals need two people, service-role only, survives transaction cleanup", async () => {
    const db = new PGlite();
    await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;");
    await db.exec("CREATE TABLE public.deals (id uuid PRIMARY KEY); CREATE TABLE public.deal_transactions (id uuid PRIMARY KEY);");
    const m = readFileSync(new URL("../../drizzle/migrations/0047_cancellation_reviews.sql", import.meta.url), "utf8");
    await db.exec(m); await db.exec(m);
    const d = "00000000-0000-0000-0000-00000000000d", t = "00000000-0000-0000-0000-00000000000e", u = "00000000-0000-0000-0000-0000000000a1", v = "00000000-0000-0000-0000-0000000000b2";
    await db.exec(`INSERT INTO deals VALUES ('${d}'); INSERT INTO deal_transactions VALUES ('${t}');`);
    await db.exec(`INSERT INTO cancellation_requests(deal_id, requested_by, requester_side, reason) VALUES ('${d}', '${u}', 'buyer', 'Changed plans')`);
    await expect(db.exec(`INSERT INTO cancellation_requests(deal_id, requested_by, requester_side, reason) VALUES ('${d}', '${u}', 'buyer', 'Again')`)).rejects.toThrow(/one_open/);
    await expect(db.exec(`UPDATE cancellation_requests SET status='approved', proposed_by='${u}', decided_by='${u}'`)).rejects.toThrow(/four_eyes/);
    await db.exec(`UPDATE cancellation_requests SET status='approved', proposed_by='${u}', decided_by='${v}', refund_transaction_id='${t}'`);
    await db.exec(`DELETE FROM deal_transactions WHERE true`); // demo reset order: transactions before deals
    expect((await db.query(`SELECT refund_transaction_id FROM cancellation_requests`)).rows).toEqual([{ refund_transaction_id: null }]);
    const grants = (await db.query<{ grantee: string }>(`SELECT DISTINCT grantee FROM information_schema.role_table_grants WHERE table_name='cancellation_requests'`)).rows.map(r => r.grantee);
    expect(grants).not.toContain("authenticated");
    expect(grants).not.toContain("anon");
    await db.exec(`DELETE FROM deals WHERE true`);
    expect((await db.query(`SELECT 1 FROM cancellation_requests`)).rows).toHaveLength(0);
    await db.close();
  });
});
