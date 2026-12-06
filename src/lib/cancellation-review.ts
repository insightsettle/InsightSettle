/**
 * Cancellation review for a funded deal (pure; unit-tested). A party's cancellation request on a held deal
 * (before shipment) is reviewed by staff: one staff member proposes "cancel with a full refund to the buyer";
 * a second, independent staff member approves it (four-eyes, same rule as dispute decisions). Money uses the
 * dispute-decision arithmetic (disputeSplit at 100% to the buyer), so the ledger and R1/R2 stay correct.
 */
import { cancellationFeePolicy, disputeSplit, type FeeBreakdown, type FeeOnCancellation, type PayInQuote } from "@/lib/fees";
import { fourEyesStep, type FourEyesStep } from "@/lib/dispute-four-eyes";
import { roundMoney } from "@/lib/money";

export type CancellationRequest = {
  status: string;
  proposed_by?: string | null;
  proposed_insight_fault?: boolean | null;
};

export const OPEN_CANCELLATION = ["requested", "proposed"] as const;

/** Statuses and shipping states from which a funded deal can still be cancelled with a refund (PRD §36). */
export function cancellableWithRefund(deal: { status: string; shipped_at?: string | null; shipping_status?: string | null }) {
  if (deal.status !== "held") return false;
  return !deal.shipped_at && !["shipped", "in_transit", "out_for_delivery", "delivered"].includes(deal.shipping_status ?? "");
}

/**
 * The four-eyes step for one staff decision. The proposal is always "full refund to the buyer"; it is identified by
 * the dispute rule's outcome and percent, plus whether Insight failed to perform (which refunds the fee).
 */
export function cancellationStep(req: CancellationRequest, staffId: string, insightFault: boolean): FourEyesStep {
  const step = fourEyesStep(
    { proposed_by: req.proposed_by ?? null, proposed_outcome: req.proposed_by ? "full_refund" : null, proposed_buyer_percent: req.proposed_by ? 100 : null },
    staffId, "full_refund", 100,
  );
  if (step.kind === "approve" && !!req.proposed_insight_fault !== insightFault) return { kind: "mismatch", pct: 100 };
  return step;
}

export type CancellationPlan = {
  /** Held amount back to the buyer, in the deal currency. */
  refund: number;
  currency: string;
  feePolicy: FeeOnCancellation;
  /** Fee + VAT back to the buyer in the pay-in currency they paid it in; null when the fee is retained. */
  feeRefund: { fee: number; vat: number; total: number; currency: string } | null;
};

export function cancellationRefundPlan(b: FeeBreakdown, payIn: PayInQuote, insightFault: boolean, policy?: FeeOnCancellation): CancellationPlan {
  const split = disputeSplit(b, 100); // whole held amount to the buyer; no release, so no payee fee is collected
  const feePolicy = cancellationFeePolicy(insightFault, policy);
  const c = payIn.payCurrency;
  const feeRefund = feePolicy === "refunded" && (payIn.insightFee > 0 || payIn.vatPayable > 0)
    ? { fee: payIn.insightFee, vat: payIn.vatPayable, total: roundMoney(payIn.insightFee + payIn.vatPayable, c), currency: c }
    : null;
  return { refund: split.refund, currency: b.currency, feePolicy, feeRefund };
}
