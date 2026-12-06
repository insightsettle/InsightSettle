/**
 * Cancellation review (server side). Every money step reuses existing code: the locked funding price
 * (lockedPricing), the dispute-decision arithmetic (disputeSplit via cancellationRefundPlan), the four-eyes rule
 * (fourEyesStep, assertIndependentApprover, assertEstablishedProposer) and the single settlement path
 * (simulateProviderConfirm -> settleTransactionCore), which writes the ledger and issues any credit note.
 */
import { OPEN_CANCELLATION, cancellableWithRefund, cancellationRefundPlan, cancellationStep } from "@/lib/cancellation-review";

/** The table is added by migration 0047; until it is applied the request is recorded as a deal event only. */
function tableMissing(error: any) {
  const code = String(error?.code ?? "");
  return code === "42P01" || code === "PGRST205" || /cancellation_requests/.test(String(error?.message ?? "")) && /exist|find/i.test(String(error?.message ?? ""));
}

/** Message shown to the buyer (EN · AR) when a release is attempted during a cancellation review. */
export const RELEASE_PAUSED_MESSAGE =
  "Release is paused while Insight reviews a cancellation request on this deal. · الإفراج متوقف أثناء مراجعة إنسايت لطلب إلغاء هذه الصفقة.";

/** True when the deal has a cancellation request that is open (requested or proposed) or approved; false before 0047. */
export async function cancellationBlocksRelease(db: any, dealId: string) {
  const { data, error } = await db.from("cancellation_requests").select("id").eq("deal_id", dealId).in("status", ["requested", "proposed", "approved"]).limit(1);
  if (error) { if (tableMissing(error)) return false; throw error; }
  return (data ?? []).length > 0;
}

/** Any release, payout or refund in a non-failed state: the held amount is already moving. */
export async function moneyMovingOut(db: any, dealId: string) {
  const { data, error } = await db.from("deal_transactions").select("id").eq("deal_id", dealId).in("kind", ["release", "refund"]).in("status", ["pending", "processing", "succeeded"]).limit(1);
  if (error) throw error;
  return (data ?? []).length > 0;
}

function rpcMissing(error: any) {
  const code = String(error?.code ?? "");
  return code === "PGRST202" || code === "42883" || /apply_cancellation_refund|proposal_version/.test(String(error?.message ?? "")) && /exist|find|schema cache/i.test(String(error?.message ?? ""));
}
const NEEDS_0048 = "Cancellation approvals need database migration 0048_cancellation_release_guard. Nothing was changed.";

export async function recordCancellationRequest(db: any, input: { dealId: string; userId: string; side: "buyer" | "seller"; reason: string }): Promise<"created" | "exists" | "unavailable"> {
  const { data: open, error: readError } = await db.from("cancellation_requests").select("id").eq("deal_id", input.dealId).in("status", [...OPEN_CANCELLATION]).limit(1);
  if (readError) { if (tableMissing(readError)) return "unavailable"; throw readError; }
  if (open?.length) return "exists";
  const { error } = await db.from("cancellation_requests").insert({ deal_id: input.dealId, requested_by: input.userId, requester_side: input.side, reason: input.reason });
  if (error) {
    if (String(error.code) === "23505") return "exists";
    if (tableMissing(error)) return "unavailable";
    throw error;
  }
  return "created";
}

export type CancellationDecision = { requestId: string; action: "refund" | "reject"; insightFault: boolean; note: string; proposalVersion?: number | undefined };

export async function decideCancellationCore(db: any, notify: any, actorId: string, input: CancellationDecision) {
  const { data: req, error } = await db.from("cancellation_requests").select("*").eq("id", input.requestId).maybeSingle();
  if (error) throw tableMissing(error) ? new Error("Cancellation reviews are not available until migration 0047 is applied.") : error;
  if (!req || !(OPEN_CANCELLATION as readonly string[]).includes(req.status)) throw new Error("This cancellation request is already closed.");
  const { data: deal, error: dealError } = await db.from("deals").select("*").eq("id", req.deal_id).single();
  if (dealError) throw dealError;
  const now = new Date().toISOString();
  const audit = (action: string, value: Record<string, unknown>) =>
    db.from("audit_logs").insert({ user_id: actorId, action, entity: "deals", entity_id: deal.id, new_value: { cancellation_request: req.id, ...value } });

  if (input.action === "reject") {
    // Declining moves no money, so one staff member may decide it; it is audited.
    const { data: closed, error: rErr } = await db.from("cancellation_requests")
      .update({ status: "rejected", decided_by: actorId, decided_at: now, decision_note: input.note, updated_at: now })
      .eq("id", req.id).in("status", [...OPEN_CANCELLATION]).select("id");
    if (rErr) throw rErr;
    if (!closed?.length) throw new Error("This cancellation request is already closed.");
    await db.from("deal_events").insert({ deal_id: deal.id, actor_id: actorId, title: "Cancellation request declined by Insight — the deal continues", note: input.note });
    await audit("CANCELLATION_REJECT", { note: input.note });
    await notify.notifyDealParties(db, deal.id, { title: `Cancellation request on ${deal.ref} was declined`, body: input.note.slice(0, 300), kind: "deal" });
    return { ok: true, status: "rejected" as const };
  }

  if (!cancellableWithRefund(deal))
    throw new Error("This deal can no longer be cancelled with a refund: the funds are not held or the item has shipped. Use a dispute instead.");
  if (deal.deal_type === "auction") throw new Error("Auction deals follow the auction rules. Use a dispute decision instead.");
  const { data: openDispute } = await db.from("disputes").select("id").eq("deal_id", deal.id).neq("status", "resolved").limit(1).maybeSingle();
  if (openDispute) throw new Error("A dispute is open on this deal. Decide the dispute instead.");
  // (a) Never refund what is already moving out: any release, payout or refund that has not failed blocks the review.
  if (await moneyMovingOut(db, deal.id)) throw new Error("A release, payout or refund already exists for this deal. The cancellation cannot be applied.");

  const step = cancellationStep(req, actorId, input.insightFault);
  if (step.kind === "mismatch") throw new Error("The approval must match the proposal, including whether Insight failed to perform. Propose again instead.");
  const { assertEstablishedProposer, assertIndependentApprover } = await import("@/lib/approver-independence.server");
  if (step.kind === "propose") {
    await assertEstablishedProposer(db, actorId);
    const { data: saved, error: pErr } = await db.from("cancellation_requests")
      .update({ status: "proposed", proposed_by: actorId, proposed_at: now, proposed_note: input.note, proposed_insight_fault: input.insightFault, proposal_version: Number(req.proposal_version ?? 0) + 1, updated_at: now })
      .eq("id", req.id).in("status", [...OPEN_CANCELLATION]).select("id");
    if (pErr) throw rpcMissing(pErr) ? new Error(NEEDS_0048) : pErr;
    if (!saved?.length) throw new Error("This cancellation request is already closed.");
    await db.from("deal_events").insert({
      deal_id: deal.id, actor_id: actorId,
      title: "Cancellation with a full refund to the buyer proposed — awaiting a second staff approval",
      note: input.note,
    });
    await audit("CANCELLATION_PROPOSE", { note: input.note, insight_fault: input.insightFault });
    return { ok: true, pending: true as const };
  }

  // The approver must approve exactly the proposal they reviewed.
  if (input.proposalVersion == null || Number(input.proposalVersion) !== Number(req.proposal_version ?? 0))
    throw new Error("The proposal changed since you loaded it. Review the current proposal and approve again.");
  // Independent approver: access at least 24h older than the proposal, no grant in its chain by the proposer.
  await assertIndependentApprover(db, req.proposed_by, actorId, req.proposed_at);
  const { lockedPricing, simulateProviderConfirm } = await import("@/lib/settlement.server");
  const pricing = await lockedPricing(db, deal.id);
  if (!pricing) throw new Error("The locked funding price for this deal is missing.");
  const plan = cancellationRefundPlan(pricing.breakdown, pricing.payIn, !!req.proposed_insight_fault);
  const { data: funding } = await db.from("deal_transactions").select("id").eq("deal_id", deal.id).eq("kind", "funding").eq("status", "succeeded").is("milestone_id", null).limit(1).maybeSingle();
  if (!funding) throw new Error("No confirmed funding was found for this deal.");

  // (b) One locked database transaction re-checks everything (proposal version, held, not shipped, no dispute, no
  // release/payout/refund in a non-failed state), creates the refund rows, approves the request and moves the deal
  // to refunded only if it is still held. A concurrent release waits on the same deal row lock and is then refused.
  const decisionNote = `${req.proposed_note ?? ""}${input.note && input.note !== req.proposed_note ? ` · Approval note: ${input.note}` : ""}`.slice(0, 2000);
  const key = req.id.slice(0, 8);
  const note = `Cancellation review: ${decisionNote}`.slice(0, 500);
  const { data: applied, error: aErr } = await db.rpc("apply_cancellation_refund", {
    _request: req.id, _actor: actorId, _proposal_version: Number(input.proposalVersion), _decision_note: decisionNote, _fee_policy: plan.feePolicy,
    _funding: funding.id, _refund_amount: plan.refund, _refund_currency: plan.currency, _refund_key: `${deal.ref}-REFUND-CANCEL-${key}`,
    _fee_total: plan.feeRefund?.total ?? null, _fee: plan.feeRefund?.fee ?? null, _fee_currency: plan.feeRefund?.currency ?? null,
    _fee_key: plan.feeRefund ? `${deal.ref}-FEEREFUND-${req.proposed_insight_fault ? "FAULT" : "CANCEL"}-${key}` : null, _note: note,
  });
  if (aErr) throw rpcMissing(aErr) ? new Error(NEEDS_0048) : new Error(String(aErr.message ?? aErr));
  const ids = [applied?.refund_id, applied?.fee_refund_id].filter(Boolean) as string[];
  const feeLine = plan.feeRefund ? "Insight fee and VAT refunded" : "Insight fee retained (fee-on-cancellation policy)";
  await db.from("deal_events").insert({ deal_id: deal.id, actor_id: actorId, title: "Deal cancelled — full refund to the buyer (approved by two staff members)", note: `${decisionNote} · ${feeLine}`.slice(0, 2000) });
  await audit("CANCELLATION_REFUND", { refund: plan.refund, currency: plan.currency, fee_policy: plan.feePolicy, fee_refund: plan.feeRefund, proposed_by: req.proposed_by, approved_by: actorId, transactions: ids });
  await notify.notifyDealParties(db, deal.id, { title: `Deal ${deal.ref} was cancelled with a full refund to the buyer`, body: `${decisionNote.slice(0, 240)} · ${feeLine}`, kind: "deal" });
  await simulateProviderConfirm(db, notify, ids);
  return { ok: true, status: "approved" as const, refund: plan.refund, currency: plan.currency, feePolicy: plan.feePolicy };
}

/** Staff list: open requests first, then the latest decisions; with the held amount and the fee at stake. */
export async function listCancellationReviewsCore(db: any) {
  const { data, error } = await db.from("cancellation_requests").select("*").order("created_at", { ascending: false }).limit(100);
  if (error) { if (tableMissing(error)) return { available: false as const, rows: [] }; throw error; }
  const reqs = (data ?? []) as any[];
  const dealIds = [...new Set(reqs.map((r) => r.deal_id))];
  const people = [...new Set(reqs.flatMap((r) => [r.requested_by, r.proposed_by, r.decided_by]).filter(Boolean))];
  const [{ data: deals }, { data: profiles }] = await Promise.all([
    dealIds.length ? db.from("deals").select("id,ref,title,amount,currency,status,shipping_status,shipped_at").in("id", dealIds) : { data: [] },
    people.length ? db.from("profiles").select("id,full_name").in("id", people) : { data: [] },
  ]);
  const { lockedPricing } = await import("@/lib/settlement.server");
  const name = (id: string | null) => (id ? ((profiles ?? []).find((p: any) => p.id === id)?.full_name ?? null) : null);
  const rows = [];
  for (const r of reqs) {
    const deal = (deals ?? []).find((d: any) => d.id === r.deal_id);
    const open = (OPEN_CANCELLATION as readonly string[]).includes(r.status);
    const pricing = open && deal ? await lockedPricing(db, deal.id) : null;
    const plan = pricing ? cancellationRefundPlan(pricing.breakdown, pricing.payIn, false) : null;
    rows.push({
      id: r.id as string, status: r.status as string, reason: r.reason as string, requesterSide: r.requester_side as "buyer" | "seller",
      requestedBy: name(r.requested_by), createdAt: r.created_at as string,
      proposedBy: r.proposed_by as string | null, proposedByName: name(r.proposed_by), proposedAt: r.proposed_at as string | null,
      proposedNote: r.proposed_note as string | null, proposedInsightFault: !!r.proposed_insight_fault, proposalVersion: Number(r.proposal_version ?? 0),
      decidedByName: name(r.decided_by), decidedAt: r.decided_at as string | null, decisionNote: r.decision_note as string | null, feePolicy: r.fee_policy as string | null,
      deal: deal ? { ref: deal.ref as string, title: deal.title as string, amount: Number(deal.amount), currency: deal.currency as string, status: deal.status as string, cancellable: cancellableWithRefund(deal) } : null,
      refund: plan ? { amount: plan.refund, currency: plan.currency } : null,
      fee: pricing ? { fee: pricing.payIn.insightFee, vat: pricing.payIn.vatPayable, currency: pricing.payIn.payCurrency, defaultPolicy: plan!.feePolicy } : null,
    });
  }
  rows.sort((a, z) => Number((OPEN_CANCELLATION as readonly string[]).includes(z.status)) - Number((OPEN_CANCELLATION as readonly string[]).includes(a.status)));
  return { available: true as const, rows };
}
