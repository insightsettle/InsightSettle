/**
 * Insight revenue report (pure; used by the staff console overview, the Reports page and its CSV export).
 *
 * - Insight fee revenue is the ledger account insight_fee_revenue, ex-VAT, net of debits (fee refunds; credit notes
 *   mirror them), per currency. It includes the payer's share booked at funding AND the payee's share booked at
 *   release (pro-rated by a dispute decision).
 * - VAT collected (vat_payable) is a pass-through to the tax authority, never revenue.
 * - The FX spread (provider_fx_spread) is kept by the executing payment provider (FX-B): shown, never revenue.
 * - Funded volume = confirmed funding payments, per pay-in currency.
 * Amounts in different currencies are never added together: each currency is reported on its own, and a separate
 * SAR total converts each currency at the stored fx_rates.provider_rate (SAR per 1 unit), labelled as such.
 */
import { roundMoney } from "@/lib/money";

export type ReportLedgerRow = { account: string; debit: number | string; credit: number | string; currency: string; created_at?: string | null };
export type ReportTx = { kind: string; status: string; amount: number | string; currency: string; created_at: string };
export type ReportRate = { code: string; provider_rate: number | string };
/** One confirmed funding payment's provisional provider cost in SAR (null = no price known). */
export type ProviderCostEstimate = { costSar: number | null };

export type RevenueFigures = { fundedVolume: number; feeRevenue: number; vatCollected: number; providerFxSpread: number };
export type CurrencyRevenue = RevenueFigures & { currency: string; payments: number; sarRate: number | null };
export type MonthlyRevenue = RevenueFigures & { month: string; currency: string; transactions: number; sarRate: number | null; sar: RevenueFigures | null };
export type RevenueReport = {
  byCurrency: CurrencyRevenue[];
  /** Every currency converted at the stored rates and added up; currencies without a rate are left out and listed. */
  sar: RevenueFigures & { missingRates: string[] };
  monthly: MonthlyRevenue[];
  /** Fee − provisional provider cost (SAR), only when provider cost data exists in the code. */
  provisional: { providerCostSar: number; estimatedNetSar: number; unpricedPayments: number; source: string } | null;
};

const ZERO = (): RevenueFigures => ({ fundedVolume: 0, feeRevenue: 0, vatCollected: 0, providerFxSpread: 0 });
const ACCOUNT: Record<string, keyof RevenueFigures> = { insight_fee_revenue: "feeRevenue", vat_payable: "vatCollected", provider_fx_spread: "providerFxSpread" };

export function sarRates(rates: ReportRate[]) {
  const out: Record<string, number> = { SAR: 1 };
  for (const r of rates) if (Number(r.provider_rate) > 0) out[r.code] = Number(r.provider_rate);
  return out;
}

function round(f: RevenueFigures, currency: string): RevenueFigures {
  return { fundedVolume: roundMoney(f.fundedVolume, currency), feeRevenue: roundMoney(f.feeRevenue, currency), vatCollected: roundMoney(f.vatCollected, currency), providerFxSpread: roundMoney(f.providerFxSpread, currency) };
}
function toSar(f: RevenueFigures, rate: number): RevenueFigures {
  return round({ fundedVolume: f.fundedVolume * rate, feeRevenue: f.feeRevenue * rate, vatCollected: f.vatCollected * rate, providerFxSpread: f.providerFxSpread * rate }, "SAR");
}

export function buildRevenueReport(input: {
  ledger: ReportLedgerRow[];
  transactions: ReportTx[];
  rates: ReportRate[];
  providerCosts?: ProviderCostEstimate[] | null;
  providerCostSource?: string;
}): RevenueReport {
  const rate = sarRates(input.rates);
  const byCur: Record<string, RevenueFigures & { payments: number }> = {};
  const byMonth: Record<string, RevenueFigures & { transactions: number }> = {};
  const month = (iso?: string | null) => (iso ? String(iso).slice(0, 7) : "—");
  const cur = (c: string) => (byCur[c] ??= { ...ZERO(), payments: 0 });
  const mon = (m: string, c: string) => (byMonth[`${m}|${c}`] ??= { ...ZERO(), transactions: 0 });

  for (const l of input.ledger) {
    const key = ACCOUNT[l.account];
    if (!key) continue;
    const v = Number(l.credit) - Number(l.debit);
    cur(l.currency)[key] += v;
    mon(month(l.created_at), l.currency)[key] += v;
  }
  for (const t of input.transactions) {
    if (t.status !== "succeeded") continue;
    if (t.kind === "funding") {
      cur(t.currency).fundedVolume += Number(t.amount);
      cur(t.currency).payments += 1;
      mon(month(t.created_at), t.currency).fundedVolume += Number(t.amount);
    }
    if (t.kind === "funding" || t.kind === "release") mon(month(t.created_at), t.currency).transactions += 1;
  }

  const byCurrency: CurrencyRevenue[] = Object.entries(byCur).sort(([a], [z]) => a.localeCompare(z))
    .map(([currency, f]) => ({ currency, ...round(f, currency), payments: f.payments, sarRate: rate[currency] ?? null }));
  const sar = ZERO();
  const missingRates: string[] = [];
  for (const c of byCurrency) {
    if (c.sarRate == null) { missingRates.push(c.currency); continue; }
    const s = toSar(c, c.sarRate);
    sar.fundedVolume += s.fundedVolume; sar.feeRevenue += s.feeRevenue; sar.vatCollected += s.vatCollected; sar.providerFxSpread += s.providerFxSpread;
  }
  const monthly: MonthlyRevenue[] = Object.entries(byMonth)
    .map(([k, f]) => {
      const [m, currency] = k.split("|") as [string, string];
      const r = rate[currency] ?? null;
      return { month: m, currency, ...round(f, currency), transactions: f.transactions, sarRate: r, sar: null as RevenueFigures | null };
    })
    .sort((a, z) => z.month.localeCompare(a.month) || a.currency.localeCompare(z.currency));
  // SAR equivalents per month: each currency's SAR total (exactly the one in the headline) is split across its months in
  // whole halalas (largest remainder), so monthly rows and the CSV add up to the headline to the halala.
  for (const c of byCurrency) {
    if (c.sarRate == null) continue;
    const rows = monthly.filter((m) => m.currency === c.currency);
    const target = toSar(c, c.sarRate);
    const parts = Object.fromEntries((Object.keys(target) as (keyof RevenueFigures)[]).map((key) => [key, allocateCents(rows.map((m) => m[key] * c.sarRate!), target[key])])) as Record<keyof RevenueFigures, number[]>;
    rows.forEach((m, i) => { m.sar = { fundedVolume: parts.fundedVolume[i]!, feeRevenue: parts.feeRevenue[i]!, vatCollected: parts.vatCollected[i]!, providerFxSpread: parts.providerFxSpread[i]! }; });
  }

  let provisional: RevenueReport["provisional"] = null;
  if (input.providerCosts) {
    const priced = input.providerCosts.filter((c) => c.costSar != null);
    const providerCostSar = roundMoney(priced.reduce((s, c) => s + Number(c.costSar), 0), "SAR");
    const fee = roundMoney(sar.feeRevenue, "SAR");
    provisional = { providerCostSar, estimatedNetSar: roundMoney(fee - providerCostSar, "SAR"), unpricedPayments: input.providerCosts.length - priced.length, source: input.providerCostSource ?? "provisional" };
  }
  return { byCurrency, sar: { ...round(sar, "SAR"), missingRates }, monthly, provisional };
}

/** Splits `target` (SAR, 2 dp) across `raw` amounts in whole halalas so the parts add up to exactly the target. */
export function allocateCents(raw: number[], target: number): number[] {
  const t = Math.round(target * 100);
  const cents = raw.map((v) => v * 100);
  const base = cents.map((v) => Math.floor(v + 1e-6));
  let left = t - base.reduce((a, b) => a + b, 0);
  const order = cents.map((v, i) => [v - base[i]!, i] as const).sort((a, z) => (left >= 0 ? z[0] - a[0] : a[0] - z[0]));
  for (let k = 0; left !== 0 && order.length; k = (k + 1) % order.length) { const i = order[k]![1]; base[i]! += left > 0 ? 1 : -1; left += left > 0 ? -1 : 1; }
  return base.map((v) => v / 100);
}

/**
 * CSV rows that add up to the figures on screen: one row per month and currency, with the SAR conversion used, then a
 * TOTAL row whose SAR columns are exactly the headline figures (same total, same rounding).
 */
export function revenueCsvRows(report: RevenueReport) {
  const total = {
    month: "TOTAL",
    currency: `SAR equivalent (all currencies${report.sar.missingRates.length ? `; not converted: ${report.sar.missingRates.join(" ")}` : ""})`,
    funded_volume: "", insight_fee_revenue_ex_vat: "", vat_collected_pass_through: "", provider_fx_spread_kept_by_provider_not_insight_revenue: "",
    transactions: report.monthly.reduce((s, m) => s + m.transactions, 0), sar_per_unit_stored_rate: "",
    funded_volume_sar_equivalent: report.sar.fundedVolume, insight_fee_revenue_sar_equivalent: report.sar.feeRevenue,
    vat_collected_sar_equivalent: report.sar.vatCollected, provider_fx_spread_sar_equivalent: report.sar.providerFxSpread,
  };
  return [...report.monthly.map((m) => ({
    month: m.month,
    currency: m.currency,
    funded_volume: m.fundedVolume,
    insight_fee_revenue_ex_vat: m.feeRevenue,
    vat_collected_pass_through: m.vatCollected,
    provider_fx_spread_kept_by_provider_not_insight_revenue: m.providerFxSpread,
    transactions: m.transactions,
    sar_per_unit_stored_rate: m.sarRate ?? "",
    funded_volume_sar_equivalent: m.sar?.fundedVolume ?? "",
    insight_fee_revenue_sar_equivalent: m.sar?.feeRevenue ?? "",
    vat_collected_sar_equivalent: m.sar?.vatCollected ?? "",
    provider_fx_spread_sar_equivalent: m.sar?.providerFxSpread ?? "",
  }) as Record<string, string | number>), total];
}
