import { describe, expect, it } from "vitest";
import { capInCurrency, crossRate, dealFee, payInFeeLimit, payInQuote, PROVISIONAL_SCHEDULE, splitFee } from "@/lib/fees";
import { auctionFee } from "@/lib/auction-fees";
import { feeCapInPayCurrency } from "@/lib/pricing.server";
import { minorUnitsFor } from "@/lib/money";

/** SAR per 1 unit (fx_rates.provider_rate as seeded); spreads as in fx_rates. */
const RATE: Record<string, number> = { SAR: 1, BHD: 9.9734, KWD: 12.09375, OMR: 9.752926, AED: 1.021102, USD: 3.75 };
const SPREAD: Record<string, number> = { SAR: 0, BHD: 0.0105, KWD: 0.0105, OMR: 0.01, AED: 0.009, USD: 0.0105 };
const CAP = PROVISIONAL_SCHEDULE.maxFee!; // BHD 1,500 (D-71), bank transfer only
const CAP_CCY = PROVISIONAL_SCHEDULE.currency;
const decimals = (n: number, c: string) => Math.abs(Math.round(n * 10 ** minorUnitsFor(c)) - n * 10 ** minorUnitsFor(c)) < 1e-6;

/** The same steps as loadPricingInputs + priceDeal, for a deal whose fee is capped. */
function price(dealCcy: string, payCcy: string, amount: number, feePayer: "buyer" | "split" = "buyer") {
  const basePerUnit = RATE[dealCcy]! / RATE[CAP_CCY]!;
  const fee = dealFee(amount, dealCcy, basePerUnit, PROVISIONAL_SCHEDULE);
  const b = splitFee({ amount, currency: dealCcy, fee, feePayer, buyerCountry: "SA", supplierCountry: "SA" });
  const { providerRate, customerRate } = crossRate({ code: dealCcy, rate: RATE[dealCcy]!, spread: SPREAD[dealCcy]! }, { code: payCcy, rate: RATE[payCcy]!, spread: SPREAD[payCcy]! });
  const capPay = feeCapInPayCurrency(
    { basePerPayUnit: RATE[payCcy]! / RATE[CAP_CCY]!, usdPerPayUnit: RATE[payCcy]! / RATE["USD"]!, payCurrency: payCcy },
    PROVISIONAL_SCHEDULE, null, { percent: null, flat: null }, "bank_transfer",
  );
  const payIn = payInQuote(b, payCcy, providerRate, customerRate, payInFeeLimit(b.buyerShare, b.fee, capPay, payCcy));
  return { basePerUnit, fee, b, payIn, capPay: capPay! };
}

describe("fee cap never exceeded after rounding (BHD 1,500, D-71)", () => {
  it("reproduces and fixes the simulation's scenario 3: SAR deal paid in BHD was charged BHD 1,500.004", () => {
    const amount = 797_872; // SAR (= BHD 80,000)
    const { fee, payIn, capPay } = price("SAR", "BHD", amount);
    expect(fee).toBe(14_960.1);
    // Before the fix: 14,960.10 × 0.100267 (6-decimal cross rate) = 1,500.0044 → 1,500.004.
    const { providerRate } = crossRate({ code: "SAR", rate: 1, spread: 0 }, { code: "BHD", rate: RATE.BHD!, spread: SPREAD.BHD! });
    expect(Math.round(fee * providerRate * 1000) / 1000).toBe(1500.004);
    expect(capPay).toBe(1500);
    expect(payIn.insightFee).toBe(1500);
    // The buyer's total is unchanged; the 0.004 rounding remainder stays in the provider's conversion (FX-B).
    expect(payIn.escrowConversion + payIn.insightFee + payIn.vatPayable + payIn.fxSpread).toBeCloseTo(payIn.total, 6);
  });

  const deals = ["BHD", "KWD", "OMR", "SAR", "AED"] as const;
  for (const dealCcy of deals) {
    for (const payCcy of deals) {
      it(`${dealCcy} deal paid in ${payCcy}: fee ≤ cap in the cap currency, the deal currency and the pay-in currency`, () => {
        // Far above the cap: 3% of this is ~5x the cap.
        const amount = Math.round((250_000 * RATE[CAP_CCY]!) / RATE[dealCcy]!);
        for (const payer of ["buyer", "split"] as const) {
          const { basePerUnit, fee, b, payIn, capPay } = price(dealCcy, payCcy, amount, payer);
          expect(decimals(fee, dealCcy)).toBe(true);
          // In the cap's own currency.
          expect(fee * basePerUnit).toBeLessThanOrEqual(CAP + 1e-9);
          // In the deal currency: the cap converted and rounded down.
          expect(fee).toBeLessThanOrEqual(capInCurrency(CAP, basePerUnit, dealCcy));
          // In the pay-in currency, converted back to BHD at the stored rates.
          expect(decimals(payIn.insightFee, payCcy)).toBe(true);
          expect(payIn.insightFee).toBeLessThanOrEqual(capPay);
          expect((payIn.insightFee * RATE[payCcy]!) / RATE[CAP_CCY]!).toBeLessThanOrEqual(CAP + 1e-9);
          // Buyer's part in pay-in currency + supplier's part in deal currency, both in BHD, stay within the cap.
          const totalBhd = (payIn.insightFee * RATE[payCcy]!) / RATE[CAP_CCY]! + b.sellerShare * basePerUnit;
          expect(totalBhd).toBeLessThanOrEqual(CAP + 1e-9);
          // Still the cap, give or take one minor unit (no under-charging beyond rounding).
          expect(CAP - fee * basePerUnit).toBeLessThan(basePerUnit * 10 ** -minorUnitsFor(dealCcy) + 1e-9);
        }
      });
    }
  }

  it("capInCurrency rounds down and never converts back above the cap", () => {
    expect(capInCurrency(1500, 1, "BHD")).toBe(1500);
    expect(capInCurrency(1500, RATE.KWD! / RATE.BHD!, "KWD")).toBe(1237.01); // 1,237.0108… → 1,237.010
    expect(capInCurrency(1500, RATE.OMR! / RATE.BHD!, "OMR")).toBe(1533.908); // 1,533.9089… → 1,533.908
    expect(capInCurrency(1500, 1 / RATE.BHD!, "SAR")).toBe(14960.1);
    expect(capInCurrency(1500, RATE.AED! / RATE.BHD!, "AED")).toBe(14650.93); // 14,650.9359… → 14,650.93
  });

  it("an uncapped fee is unchanged by the clamp", () => {
    expect(dealFee(10_000, "BHD", 1, PROVISIONAL_SCHEDULE)).toBe(300);
    expect(dealFee(100, "BHD", 1, PROVISIONAL_SCHEDULE)).toBe(15);
    const b = splitFee({ amount: 10_000, currency: "BHD", fee: 300, feePayer: "buyer", buyerCountry: "BH", supplierCountry: "BH" });
    expect(payInQuote(b, "SAR", 9.9734, 9.9734 * 1.0105, payInFeeLimit(300, 300, capInCurrency(1500, 1 / 9.9734, "SAR"), "SAR")).insightFee).toBe(2992.02);
  });

  it("no cap for card methods or special offers", () => {
    const inputs = { basePerPayUnit: 1, usdPerPayUnit: 2.659, payCurrency: "BHD" };
    expect(feeCapInPayCurrency(inputs, { ...PROVISIONAL_SCHEDULE, maxFee: null }, null, { percent: null, flat: null }, "mada")).toBeNull();
    expect(feeCapInPayCurrency(inputs, PROVISIONAL_SCHEDULE, null, { percent: 1, flat: null }, "bank_transfer")).toBeNull();
  });

  it("auction percentage fee is clamped to max_usd in USD after rounding", () => {
    const settings = { mode: "percentage" as const, percent: 3, min_usd: 39.893617, max_usd: 3989.361702, fixed_usd: 0, default_commission: 15, max_commission: 100 };
    for (const c of ["BHD", "KWD", "OMR", "SAR", "AED"]) {
      const usdPerUnit = RATE[c]! / RATE.USD!;
      const fee = auctionFee(Math.round(10_000_000 / RATE[c]!), c, usdPerUnit, PROVISIONAL_SCHEDULE, settings);
      expect(fee * usdPerUnit).toBeLessThanOrEqual(settings.max_usd + 1e-9);
    }
  });
});
