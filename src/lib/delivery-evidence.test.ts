import { describe, expect, it } from "vitest";

import { hasDeliveryEvidence } from "./delivery-evidence";

describe("F-16 delivery evidence (mirrors sec_has_delivery_evidence)", () => {
  const deal = { buyer_id: "b", shipping_status: "delivered", shipped_at: "2026-12-01T00:00:00Z", shipping_tracking: "" };
  it("the seller's confirmation alone is not evidence", () => expect(hasDeliveryEvidence(deal, [])).toBe(false));
  it("tracking recorded with the shipment is evidence", () => expect(hasDeliveryEvidence({ ...deal, shipping_tracking: " TRK-100 " }, [])).toBe(true));
  it("L1: a tracking value needs at least 6 letters or digits", () => expect(hasDeliveryEvidence({ ...deal, shipping_tracking: "x-1" }, [])).toBe(false));
  it("tracking on a no-shipping deal is not", () => expect(hasDeliveryEvidence({ ...deal, shipping_status: "not_required", shipping_tracking: "x" }, [])).toBe(false));
  it("a proof of delivery from the seller is evidence; one from the buyer or another category is not", () => {
    expect(hasDeliveryEvidence(deal, [{ category: "delivery_proof", uploaded_by: "s" }])).toBe(true);
    expect(hasDeliveryEvidence(deal, [{ category: "shipping_document", uploaded_by: "s" }])).toBe(true);
    expect(hasDeliveryEvidence(deal, [{ category: "delivery_proof", uploaded_by: "b" }])).toBe(false);
    expect(hasDeliveryEvidence(deal, [{ category: "invoice", uploaded_by: "s" }])).toBe(false);
  });
});
