import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { feeRefundLedger, fundingLedger, payInQuote, releaseLedger, releasePortion, splitFee } from "./fees";
import { buildRevenueReport, revenueCsvRows } from "./revenue-report";
import { provisionalProviderCosts } from "./revenue-report.server";
import { roundMoney } from "./money";

const rates = [{ code: "BHD", provider_rate: 9.9734 }, { code: "AED", provider_rate: 1.021102 }, { code: "KWD", provider_rate: 12.09375 }, { code: "USD", provider_rate: 3.75 }];
const at = (m: string) => `2026-${m}-15T10:00:00Z`;
const rows = (r: { account: string; debit: number; credit: number; currency: string }[], m: string) => r.map((x) => ({ ...x, created_at: at(m) }));

// 1) SAR deal, buyer pays; 2) SAR deal paid in BHD (provider FX spread); 3) KWD deal paid in AED, split fee, released.
const b1 = splitFee({ amount: 250_000, currency: "SAR", fee: 7_500, feePayer: "buyer", buyerCountry: "SA", supplierCountry: "SA" });
const p1 = payInQuote(b1, "SAR", 1, 1);
const b2 = splitFee({ amount: 797_872, currency: "SAR", fee: 14_960.1, feePayer: "buyer", buyerCountry: "BH", supplierCountry: "SA" });
const p2 = payInQuote(b2, "BHD", 0.100267, 0.101320, 1500);
const b3 = splitFee({ amount: 50_659.324, currency: "KWD", fee: 1_237.01, feePayer: "split", buyerCountry: "AE", supplierCountry: "KW" });
const p3 = payInQuote(b3, "AED", 11.843862, 11.950457);
const rel3 = releasePortion(b3, roundMoney(b3.amount * 0.3, "KWD")); // dispute: 30% to the supplier

const ledger = [
  ...rows(fundingLedger(b1, p1), "10"), ...rows(releaseLedger(b1), "10"),
  ...rows(fundingLedger(b2, p2), "11"), ...rows(releaseLedger(b2), "11"),
  ...rows(fundingLedger(b3, p3), "11"), ...rows(rel3.ledger, "12"),
];
const transactions = [
  { kind: "funding", status: "succeeded", amount: p1.total, currency: "SAR", created_at: at("10") },
  { kind: "release", status: "succeeded", amount: b1.supplierNet, currency: "SAR", created_at: at("10") },
  { kind: "funding", status: "succeeded", amount: p2.total, currency: "BHD", created_at: at("11") },
  { kind: "funding", status: "failed", amount: 999, currency: "BHD", created_at: at("11") },
  { kind: "funding", status: "succeeded", amount: p3.total, currency: "AED", created_at: at("11") },
  { kind: "release", status: "succeeded", amount: rel3.supplierNet, currency: "KWD", created_at: at("12") },
];

describe("revenue report", () => {
  const r = buildRevenueReport({ ledger, transactions, rates, providerCosts: [{ costSar: 5 }, { costSar: 5 }, { costSar: null }] });
  const by = Object.fromEntries(r.byCurrency.map((c) => [c.currency, c]));

  it("reports Insight fee revenue ex-VAT per currency, including the payee share booked at release", () => {
    expect(by["SAR"]!.feeRevenue).toBe(7_500);
    expect(by["BHD"]!.feeRevenue).toBe(1_500); // capped, never 1,500.004
    expect(by["AED"]!.feeRevenue).toBe(p3.insightFee); // payer share at funding
    expect(by["KWD"]!.feeRevenue).toBe(rel3.sellerShare); // payee share at release, pro-rated by the decision
  });

  it("never counts the provider FX spread or VAT as revenue; shows them separately", () => {
    expect(by["BHD"]!.providerFxSpread).toBe(p2.fxSpread);
    expect(by["BHD"]!.providerFxSpread).toBeGreaterThan(0);
    expect(by["AED"]!.providerFxSpread).toBe(p3.fxSpread);
    expect(by["SAR"]!.vatCollected).toBe(1_125);
    const sarFee = roundMoney(7_500 + 1_500 * 9.9734 + p3.insightFee * 1.021102 + rel3.sellerShare * 12.09375, "SAR");
    expect(r.sar.feeRevenue).toBeCloseTo(sarFee, 1);
    expect(r.sar.providerFxSpread).toBeCloseTo(p2.fxSpread * 9.9734 + p3.fxSpread * 1.021102, 1);
  });

  it("never adds currencies together: funded volume per pay-in currency, plus a labelled SAR conversion", () => {
    expect(by["SAR"]!.fundedVolume).toBe(p1.total);
    expect(by["BHD"]!.fundedVolume).toBe(p2.total); // the failed payment is not counted
    expect(by["AED"]!.fundedVolume).toBe(p3.total);
    expect(by["KWD"]!.fundedVolume).toBe(0);
    expect(r.sar.fundedVolume).toBeCloseTo(p1.total + p2.total * 9.9734 + p3.total * 1.021102, 1);
    expect(r.sar.missingRates).toEqual([]);
  });

  it("nets fee refunds (and so credit notes) out of revenue", () => {
    const refunded = buildRevenueReport({ ledger: [...ledger, ...rows(feeRefundLedger(7_500, 1_125, "SAR"), "12")], transactions, rates });
    expect(refunded.byCurrency.find((c) => c.currency === "SAR")!.feeRevenue).toBe(0);
    expect(refunded.byCurrency.find((c) => c.currency === "SAR")!.vatCollected).toBe(0);
  });

  it("lists currencies without a stored rate instead of converting them at 1", () => {
    const x = buildRevenueReport({ ledger: rows([{ account: "insight_fee_revenue", debit: 0, credit: 10, currency: "EUR" }], "12"), transactions: [], rates });
    expect(x.sar).toMatchObject({ feeRevenue: 0, missingRates: ["EUR"] });
  });

  it("estimated net = fee − provisional provider cost, with unpriced payments counted", () => {
    expect(r.provisional).toMatchObject({ providerCostSar: 10, estimatedNetSar: roundMoney(r.sar.feeRevenue - 10, "SAR"), unpricedPayments: 1 });
    expect(buildRevenueReport({ ledger, transactions, rates }).provisional).toBeNull();
  });

  it("CSV rows add up to the on-screen figures per currency", () => {
    const csv = revenueCsvRows(r);
    for (const c of r.byCurrency) {
      const mine = csv.filter((x) => x.currency === c.currency);
      expect(roundMoney(mine.reduce((s, x) => s + x.insight_fee_revenue_ex_vat, 0), c.currency)).toBe(c.feeRevenue);
      expect(roundMoney(mine.reduce((s, x) => s + x.funded_volume, 0), c.currency)).toBe(c.fundedVolume);
      expect(roundMoney(mine.reduce((s, x) => s + x.provider_fx_spread_kept_by_provider_not_insight_revenue, 0), c.currency)).toBe(c.providerFxSpread);
    }
    expect(Object.keys(csv[0]!)).toContain("vat_collected_pass_through");
    expect(csv.map((x) => `${x.month} ${x.currency}`.slice(0, 13))).toEqual(["2026-12 KWD", "2026-11 AED", "2026-11 BHD", "2026-10 SAR", "TOTAL SAR equ"]);
  });

  it("the CSV SAR column uses exactly the headline total and rounding (QA)", () => {
    // Many small months in a 3-decimal currency: per-row rounding alone would drift from the headline by halalas.
    const many = Array.from({ length: 12 }, (_, i) => ({ account: "insight_fee_revenue", debit: 0, credit: 0.333 + i * 0.001, currency: "BHD", created_at: `2026-${String(i + 1).padStart(2, "0")}-01T00:00:00Z` }));
    const x = buildRevenueReport({ ledger: [...ledger, ...many], transactions, rates });
    const csv = revenueCsvRows(x);
    const rowsOnly = csv.filter((r) => r.month !== "TOTAL");
    const cents = (k: string) => Math.round(rowsOnly.reduce((s, r) => s + Number(r[k] || 0), 0) * 100);
    expect(cents("insight_fee_revenue_sar_equivalent")).toBe(Math.round(x.sar.feeRevenue * 100));
    expect(cents("funded_volume_sar_equivalent")).toBe(Math.round(x.sar.fundedVolume * 100));
    expect(cents("provider_fx_spread_sar_equivalent")).toBe(Math.round(x.sar.providerFxSpread * 100));
    const total = csv.at(-1)!;
    expect(total).toMatchObject({ month: "TOTAL", insight_fee_revenue_sar_equivalent: x.sar.feeRevenue, funded_volume_sar_equivalent: x.sar.fundedVolume });
    // Per currency too: the monthly SAR amounts add up to that currency's SAR conversion.
    for (const c of x.byCurrency) {
      const sum = Math.round(x.monthly.filter((m) => m.currency === c.currency).reduce((s, m) => s + (m.sar?.feeRevenue ?? 0), 0) * 100);
      expect(sum).toBe(Math.round(c.feeRevenue * c.sarRate! * 100));
    }
  });

  it("keeps the staff guard on every report and drops the old FX 'marginRevenue'", () => {
    const src = readFileSync(new URL("./admin.functions.ts", import.meta.url), "utf8");
    for (const fn of ["getPlatformSummary", "getReportData"]) {
      const body = src.slice(src.indexOf(`export const ${fn}`), src.indexOf("});", src.indexOf(`export const ${fn}`)));
      expect(body, fn).toMatch(/await assertStaff\(context\)/);
    }
    expect(src).not.toMatch(/marginRevenue|fx_spread/);
  });
});

describe("provisional provider cost", () => {
  it("uses PROVIDER_COST for the simulated provider and the seed price book for a routed one", async () => {
    const tables: Record<string, any[]> = {
      fx_quotes: [
        { id: "q1", source_currency: "SAR", breakdown: { method: "bank_transfer", breakdown: { amount: 250_000, currency: "SAR" } } },
        { id: "q2", source_currency: "SAR", breakdown: { method: "mada", breakdown: { amount: 40_000, currency: "SAR" } } },
        { id: "q3", source_currency: "SAR", breakdown: { method: "credit_card", breakdown: { amount: 50_000, currency: "SAR" } } },
      ],
      fx_quote_routes: [{ fx_quote_id: "q1", provider: "manual" }, { fx_quote_id: "q2", provider: "manual" }, { fx_quote_id: "q3", provider: "moyasar" }],
    };
    const db = { from: (t: string) => { const q: any = { select: () => q, in: (k: string, v: any[]) => Promise.resolve({ data: tables[t]!.filter((r) => v.includes(r[k])), error: null }) }; return q; } };
    const costs = await provisionalProviderCosts(db, [{ fx_quote_id: "q1" }, { fx_quote_id: "q2" }, { fx_quote_id: "q3" }, { fx_quote_id: null }], { SAR: 1 });
    expect(costs).toEqual([{ costSar: 5 }, { costSar: 321 }, { costSar: 951 }, { costSar: null }]); // same as the simulation's scenarios 1, 8, 7a
  });
});
