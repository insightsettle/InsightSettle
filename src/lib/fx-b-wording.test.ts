import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { quoteFx } from "@/lib/fx";

/** FX-B (decided): the FX spread belongs to the executing payment provider; Insight earns only its disclosed fee. */
describe("FX-B wording", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

  it("no source text says the FX difference is platform or Insight revenue", () => {
    for (const file of ["./fx.ts", "./platform-settings.ts", "./locale.tsx", "../routes/console.rates.tsx", "../routes/terms.tsx"]) {
      const src = read(file);
      expect(src, file).not.toMatch(/difference is platform revenue/i);
      expect(src, file).not.toMatch(/Currency margin revenue/i);
      expect(src, file).not.toMatch(/currency conversion margin/i);
      expect(src, file).not.toMatch(/includes a margin shown/i);
      expect(src, file).not.toMatch(/profitSAR/);
    }
  });

  it("the sample FX model names the rate difference as the provider's spread", () => {
    const q = quoteFx(1000, "BHD", 0.01);
    expect(q.providerSpreadSAR).toBeCloseTo(q.customerChargeSAR - q.baseCostSAR, 9);
    expect(q).not.toHaveProperty("profitSAR");
  });
});
