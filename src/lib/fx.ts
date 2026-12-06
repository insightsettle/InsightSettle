/**
 * Currency conversion model (sample data).
 * Deals can be priced in the supplier's currency while the buyer pays in SAR.
 * `baseRate` is the mid-market rate in SAR per 1 unit of the supplier currency.
 * FX-B (decided): the executing payment provider converts and quotes the buyer a slightly higher rate;
 * that difference is the provider's FX spread, kept by the provider. It is NOT Insight revenue: Insight's
 * only income is its disclosed service fee (no FX fee, no share of the spread), and refunds re-convert
 * with no Insight margin. Live pricing is in src/lib/fees.ts (payInQuote, ledger account provider_fx_spread).
 */
export const SPREAD = 0.0105;

export type FxCurrency = "AED" | "BHD" | "QAR" | "KWD" | "OMR" | "USD" | "EUR" | "GBP";

export const baseRates: Record<FxCurrency, number> = {
  AED: 1.021102,
  BHD: 9.9734,
  QAR: 1.03022,
  KWD: 12.09375,
  OMR: 9.752926,
  USD: 3.75,
  EUR: 4.09,
  GBP: 4.78,
};

export const currencyNames: Record<FxCurrency, string> = {
  AED: "UAE dirham",
  BHD: "Bahraini dinar",
  QAR: "Qatari riyal",
  KWD: "Kuwaiti dinar",
  OMR: "Omani rial",
  USD: "US dollar",
  EUR: "Euro",
  GBP: "British pound",
};

/** Currencies offered to users: the GCC currencies plus USD (EUR and GBP are inactive). */
export const fxCurrencies: FxCurrency[] = ["AED", "BHD", "QAR", "KWD", "OMR", "USD"];

export type FxQuote = {
  currency: FxCurrency;
  /** Deal value in the supplier currency. */
  amountForeign: number;
  /** Mid-market rate, SAR per 1 unit. */
  baseRate: number;
  /** Rate quoted to the buyer, SAR per 1 unit. */
  customerRate: number;
  spread: number;
  /** The conversion at mid-market, in SAR. */
  baseCostSAR: number;
  /** What the buyer pays, in SAR. */
  customerChargeSAR: number;
  /** The rate difference, in SAR: the payment provider's FX spread (FX-B), not Insight revenue. */
  providerSpreadSAR: number;
};

export function quoteFx(amountForeign: number, currency: FxCurrency, spread = SPREAD): FxQuote {
  const baseRate = baseRates[currency];
  const customerRate = baseRate * (1 + spread);
  const baseCostSAR = amountForeign * baseRate;
  const customerChargeSAR = amountForeign * customerRate;
  return {
    currency,
    amountForeign,
    baseRate,
    customerRate,
    spread,
    baseCostSAR,
    customerChargeSAR,
    providerSpreadSAR: customerChargeSAR - baseCostSAR,
  };
}

export function formatForeign(amount: number, currency: FxCurrency) {
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency,
    maximumFractionDigits: ["BHD", "KWD", "OMR"].includes(currency) ? 3 : 2,
  }).format(amount);
}

export function formatRate(rate: number) {
  return rate.toLocaleString("en-GB", { minimumFractionDigits: 5, maximumFractionDigits: 5 });
}
