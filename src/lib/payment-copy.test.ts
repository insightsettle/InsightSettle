import { describe, expect, it } from "vitest";
import { translateText } from "./locale";
import { APPROVER_MESSAGES } from "./approver-independence";
import { TEST_CARD_CONFIRMATION } from "./settlement.server";

const arabic = (s: string) => /[؀-ۿ]/.test(s);

describe("Arabic copy for the new payment and approval messages", () => {
  it("the failed card payment message on the pay page has Arabic", () => {
    const ar = translateText("The card payment was declined. Check the card details or try another card.");
    expect(arabic(ar)).toBe(true);
  });
  it("test-mode card labels have Arabic and never say simulated", () => {
    for (const s of [TEST_CARD_CONFIRMATION, "Card payment in test mode, verified with the payment provider. No real money moves.", "Funding confirmed by the payment provider (test mode)", "Milestone funding confirmed by the payment provider (test mode)", "Funding confirmed by the payment provider (test mode) — DL-12345", "Card payment in test mode, verified with the payment provider. No real money moves. · Payment method: credit_card"]) {
      const ar = translateText(s);
      expect(arabic(ar)).toBe(true);
      expect(ar).not.toContain("محاكا");
    }
  });
  it("approval refusal messages have Arabic", () => {
    for (const m of Object.values(APPROVER_MESSAGES)) expect(arabic(translateText(m))).toBe(true);
  });
});
