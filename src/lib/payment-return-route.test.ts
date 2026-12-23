import { beforeEach, describe, expect, it, vi } from "vitest";

import { autoShowDecision, detectDevice, isPaymentReturn } from "./install-app";

/** The real payment-return route with the provider check replaced by a fake (fictional ids only). */
let result: Record<string, unknown> | Error = {};
vi.mock("@/lib/finance/moyasar.server", () => ({
  handleMoyasarPayment: async () => {
    if (result instanceof Error) throw result;
    return result;
  },
}));
const { Route } = await import("../routes/api/public/payment-return");
const get = (Route as any).options.server.handlers.GET as (a: {
  request: Request;
}) => Promise<Response>;
const land = async () =>
  (
    await get({
      request: new Request("https://x.test/api/public/payment-return?id=pay_fictional_1"),
    })
  ).headers.get("location") ?? "";

describe("payment return redirect", () => {
  beforeEach(() => {
    result = {};
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("an unverified payment lands on Home with the payment marker", async () => {
    result = { outcome: "failed", dealRef: null };
    expect(await land()).toBe("/dashboard?payment=unverified");
    result = new Error("provider unreachable");
    expect(await land()).toBe("/dashboard?payment=unverified");
  });

  it("a verified payment still goes to its deal's pay page, unchanged", async () => {
    result = { outcome: "applied", dealRef: "DL-FICT-1", transactionId: "tx-1", method: "card" };
    expect(await land()).toBe("/pay/DL-FICT-1?result=ok&tx=tx-1&m=card");
    result = { outcome: "failed", dealRef: "DL-FICT-1" };
    expect(await land()).toBe("/pay/DL-FICT-1?result=failed");
  });

  it("the install popup does not open over that landing", async () => {
    result = { outcome: "failed", dealRef: null };
    const url = new URL(await land(), "https://x.test");
    expect(isPaymentReturn(url.search)).toBe(true);
    const decision = autoShowDecision({
      device: detectDevice({
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1",
      }),
      standalone: false,
      userId: "user-fictional",
      isStaff: false,
      storageAvailable: true,
      pathname: url.pathname,
      search: url.search,
      welcomePending: false,
      state: null,
      now: Date.now(),
    });
    expect(decision).toEqual({ show: false, reason: "payment-return" });
  });
});
