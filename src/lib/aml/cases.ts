/**
 * AML case rules (pure). Statuses: open → under_review → escalated → closed.
 * Decisions that need four-eyes (a proposer and a different, independent approver):
 *   discount       potential screening match is a false positive: case closed, money hold lifted
 *   confirm_match  potential match confirmed: case escalated to the compliance officer, money stays on hold
 *   close          close with a reason (a confirmed match keeps its money hold)
 *   lift_hold      lift the money hold of a confirmed match (e.g. after the partner's decision); case unchanged
 *   refund_only    a confirmed match on a SELLER or payout beneficiary: the innocent buyer's refund may go ahead on the
 *                  open deals listed at the decision (refund_deal_ids); release and payout holds stay. Never when the matched
 *                  party is the buyer (the refund would go to them); a new deal needs a new decision.
 * Automatic release never pays a party with a confirmed match, even after lift_hold (database, migration 0051).
 * Insight never files reports itself: a prepared suspicious-activity report is for review by the compliance officer.
 */
export const CASE_STATUSES = ["open", "under_review", "escalated", "closed"] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];
export const CASE_DECISIONS = ["discount", "confirm_match", "close", "lift_hold", "refund_only"] as const;
export type CaseDecision = (typeof CASE_DECISIONS)[number];

export type CaseRow = {
  id: string; status: CaseStatus; origin: "screening" | "alert" | "manual"; holds_money: boolean;
  decision: string | null; proposed_decision: CaseDecision | null; proposed_by: string | null; proposal_version: number;
  refund_allowed?: boolean;
  /** Deals a refund_only decision would cover now (from aml_case_refund_only_deals); undefined = not loaded (the database decides). */
  refund_only_deals?: string[] | undefined;
  refund_deal_ids?: string[];
};

export function allowedDecisions(c: Pick<CaseRow, "status" | "origin" | "holds_money" | "decision"> & { refund_only_deals?: string[] | undefined }): CaseDecision[] {
  const out: CaseDecision[] = [];
  const screeningOpen = c.origin === "screening" && c.decision == null && c.status !== "closed";
  if (screeningOpen) out.push("discount", "confirm_match");
  if (c.status !== "closed") out.push("close");
  if (c.holds_money && c.decision === "confirmed_match") out.push("lift_hold");
  if (c.holds_money && c.decision === "confirmed_match" && (c.refund_only_deals === undefined || c.refund_only_deals.length > 0)) out.push("refund_only");
  return out;
}

export type DecisionStep = { kind: "propose" } | { kind: "approve" } | { kind: "refuse"; message: string };

export function caseDecisionStep(input: { actorId: string; decision: CaseDecision; c: CaseRow; version?: number }): DecisionStep {
  const { c } = input;
  if (!allowedDecisions(c).includes(input.decision)) return { kind: "refuse", message: "This decision is not available for the case in its current state." };
  if (!c.proposed_decision) return { kind: "propose" };
  if (c.proposed_decision !== input.decision) return { kind: "refuse", message: "A different decision is already proposed. Approve it or propose again after it is withdrawn." };
  if (c.proposed_by === input.actorId) return { kind: "refuse", message: "A second staff member must approve this decision." };
  if (input.version != null && input.version !== c.proposal_version) return { kind: "refuse", message: "The proposal changed since you opened it. Review it again." };
  return { kind: "approve" };
}

/** The case after an approved decision (mirrors aml_decide_case in migration 0051). */
export function applyDecision(c: Pick<CaseRow, "status" | "holds_money" | "decision">, d: CaseDecision): { status: CaseStatus; holds_money: boolean; decision: string | null } {
  switch (d) {
    case "discount": return { status: "closed", holds_money: false, decision: "discounted" };
    case "confirm_match": return { status: "escalated", holds_money: true, decision: "confirmed_match" };
    case "close": return { status: "closed", holds_money: c.decision === "confirmed_match" ? c.holds_money : false, decision: c.decision ?? "closed_no_action" };
    case "lift_hold": return { status: c.status, holds_money: false, decision: c.decision };
    case "refund_only": return { status: c.status, holds_money: c.holds_money, decision: c.decision };
  }
}

/** Status moves that do not need four-eyes (closing always does). */
export function canMoveStatus(from: CaseStatus, to: CaseStatus): boolean {
  if (from === "closed" || to === "closed" || from === to) return false;
  return true;
}

export const DECISION_LABELS: Record<CaseDecision, readonly [string, string]> = {
  discount: ["Discount (false positive)", "استبعاد (تطابق خاطئ)"],
  confirm_match: ["Confirm match", "تأكيد التطابق"],
  close: ["Close with reason", "إغلاق مع السبب"],
  lift_hold: ["Lift money hold", "رفع إيقاف الأموال"],
  refund_only: ["Allow the buyer's refund only on this seller's open deals (holds stay)", "السماح باسترداد المشتري فقط في صفقات هذا البائع المفتوحة (يبقى الإيقاف)"],
};
export const STATUS_LABELS: Record<CaseStatus, readonly [string, string]> = {
  open: ["Open", "مفتوحة"], under_review: ["Under review", "قيد المراجعة"], escalated: ["Escalated", "مُصعَّدة"], closed: ["Closed", "مغلقة"],
};

/** Customer- and staff-facing wording for a money step stopped by a screening review (no detail: avoids tipping off). */
export const MONEY_HOLD_MESSAGE =
  "This step is paused while Insight completes a routine compliance review. Please contact Insight support. · هذه الخطوة متوقفة مؤقتًا لحين إكمال إنسايت مراجعة امتثال روتينية. يرجى التواصل مع دعم إنسايت.";
