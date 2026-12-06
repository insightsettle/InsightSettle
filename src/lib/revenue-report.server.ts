/** Loads the revenue report from the ledger (staff only: call after the shared staff guard). */
import { buildRevenueReport, type ProviderCostEstimate, type RevenueReport } from "@/lib/revenue-report";

async function readAll(db: any, table: string, columns: string, apply?: (q: any) => any) {
  const rows: any[] = [];
  for (let offset = 0; ; offset += 1000) {
    let q = db.from(table).select(columns);
    if (apply) q = apply(q);
    const { data, error } = await q.order("id").range(offset, offset + 999);
    if (error) throw error;
    rows.push(...(data ?? []));
    if ((data ?? []).length < 1000) return rows;
  }
}

/**
 * Provisional provider cost per confirmed funding payment, from the code's own price data: PROVIDER_COST for the
 * simulated provider (D-71 temporary optimistic assumption) and the seed price book for a routed provider
 * (PROVISIONAL, not provider prices). Basis = the deal (or milestone) value in SAR, as the D-66 margin check uses.
 */
export async function provisionalProviderCosts(db: any, fundings: { fx_quote_id: string | null }[], rate: Record<string, number>): Promise<ProviderCostEstimate[]> {
  const ids = [...new Set(fundings.map((f) => f.fx_quote_id).filter(Boolean))] as string[];
  const quotes: any[] = [];
  const routes: any[] = [];
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    const [{ data: q, error: qe }, { data: r, error: re }] = await Promise.all([
      db.from("fx_quotes").select("id, source_currency, breakdown").in("id", part),
      db.from("fx_quote_routes").select("fx_quote_id, provider").in("fx_quote_id", part),
    ]);
    if (qe) throw qe;
    if (re) throw re;
    quotes.push(...(q ?? [])); routes.push(...(r ?? []));
  }
  const [{ providerCostSar }, { SEED_PRICE_BOOK, rowCost }] = await Promise.all([import("@/lib/payment-methods"), import("@/lib/finance/price-book")]);
  return fundings.map((f) => {
    const q = quotes.find((x) => x.id === f.fx_quote_id);
    const method = q?.breakdown?.method;
    const dealCurrency = q?.breakdown?.breakdown?.currency ?? q?.source_currency;
    const amount = Number(q?.breakdown?.milestone ? q.breakdown.milestone.amount : q?.breakdown?.breakdown?.amount);
    const sarPerUnit = dealCurrency ? rate[dealCurrency] : undefined;
    if (!q || !method || !(amount > 0) || !sarPerUnit) return { costSar: null };
    const basis = amount * sarPerUnit;
    const provider = routes.find((r) => r.fx_quote_id === q.id)?.provider ?? "manual";
    if (provider === "manual") return { costSar: Math.round(providerCostSar(basis, method) * 100) / 100 };
    const row = SEED_PRICE_BOOK.find((r) => r.provider === provider && r.method === method && r.country === "SA" && r.currency === "SAR");
    return { costSar: row ? rowCost(row, basis) : null };
  });
}

export async function loadRevenueReport(db: any): Promise<RevenueReport> {
  const [ledger, transactions, { data: rates, error: rateError }] = await Promise.all([
    readAll(db, "ledger_entries", "id,account,debit,credit,currency,created_at", (q) => q.in("account", ["insight_fee_revenue", "vat_payable", "provider_fx_spread"])),
    readAll(db, "deal_transactions", "id,kind,status,amount,currency,created_at,fx_quote_id", (q) => q.in("kind", ["funding", "release"]).eq("status", "succeeded")),
    db.from("fx_rates").select("code, provider_rate"),
  ]);
  if (rateError) throw rateError;
  const rate: Record<string, number> = { SAR: 1 };
  for (const r of rates ?? []) if (Number(r.provider_rate) > 0) rate[r.code] = Number(r.provider_rate);
  const fundings = transactions.filter((t) => t.kind === "funding");
  const providerCosts = await provisionalProviderCosts(db, fundings, rate);
  return buildRevenueReport({
    ledger, transactions, rates: rates ?? [], providerCosts,
    providerCostSource: "PROVIDER_COST (payment-methods.ts, D-71 temporary optimistic assumption) and the seed price book (price-book.ts, provisional)",
  });
}
