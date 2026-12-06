/** Currency minor units (decimal places). Server code prefers fx_rates.minor_units when available. */
export const DEFAULT_MINOR_UNITS: Record<string, number> = {
  SAR: 2,
  USD: 2,
  AED: 2,
  QAR: 2,
  BHD: 3,
  KWD: 3,
  OMR: 3,
};

export function minorUnitsFor(currency: string, table?: Record<string, number>) {
  return table?.[currency] ?? DEFAULT_MINOR_UNITS[currency] ?? 2;
}

/** Minimum positive amount and input step share the currency's minor unit. */
export function moneyInputStep(currency: string) {
  return 10 ** -minorUnitsFor(currency);
}

/** Rounds an amount to the currency's minor units (half away from zero). */
export function roundMoney(amount: number, currency: string, table?: Record<string, number>) {
  const f = 10 ** minorUnitsFor(currency, table);
  return (Math.sign(amount) * Math.round(Math.abs(amount) * f + 1e-9)) / f;
}

/** Rounds a non-negative amount DOWN to the currency's minor units (never above `amount`, beyond float noise). */
export function floorMoney(amount: number, currency: string, table?: Record<string, number>) {
  const f = 10 ** minorUnitsFor(currency, table);
  // The tiny epsilon only absorbs binary noise such as 14960.099999999998; it is far below one minor unit.
  return Math.floor(amount * f + 1e-6) / f;
}

/** Supported deal currencies shown to users. */
export const SUPPORTED_CURRENCIES = ["BHD", "SAR", "AED", "QAR", "KWD", "OMR", "USD"] as const; // BHD first: Insight launches from Bahrain (D-69)

/** Formats an amount in its own currency with that currency's minor units, e.g. "BHD 1,000.000". */
export function formatMoney(amount: number, currency: string) {
  const d = minorUnitsFor(currency);
  return `${currency} ${Number(amount).toLocaleString("en-GB", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
}
