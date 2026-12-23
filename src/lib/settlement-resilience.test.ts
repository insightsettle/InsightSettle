import { describe, expect, it, vi } from "vitest";

// H1: one failing payment confirmation must not stop the others, and held payouts are skipped (fictional data).
vi.mock("@/lib/payment-provider.server", () => ({ getPaymentProvider: () => ({ id: "manual", label: "Simulation", connected: false }) }));
vi.mock("./aml.server", () => ({ heldDealIds: async () => new Set(["deal-held"]) }));

import { simulateProviderConfirm } from "./settlement.server";

describe("simulated confirmation loop", () => {
  it("skips payouts of held deals and keeps going after a confirmation fails", async () => {
    const attempted: string[] = [];
    const rows = [
      { id: "tx-held", kind: "release", deal_id: "deal-held", created_at: "1" },
      { id: "tx-broken", kind: "release", deal_id: "deal-a", created_at: "2" },
      { id: "tx-next", kind: "funding", deal_id: "deal-b", created_at: "3" },
    ];
    const admin = {
      from: (_table: string) => {
        let single = "";
        const q: any = {
          select: () => q, in: () => q, order: () => Promise.resolve({ data: rows, error: null }),
          eq: (_c: string, v: string) => { single = v; return q; },
          // settleTransactionCore reads the transaction first: one read fails, the other has no row (both throw).
          maybeSingle: async () => { attempted.push(single); return single === "tx-broken" ? { data: null, error: { message: "connection reset" } } : { data: null, error: null }; },
        };
        return q;
      },
    };
    const n = await simulateProviderConfirm(admin, {}, rows.map((r) => r.id), 0);
    expect(n).toBe(0);
    expect(attempted).toEqual(["tx-broken", "tx-next"]);
  });
});
