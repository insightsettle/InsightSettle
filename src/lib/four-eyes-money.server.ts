/**
 * Four-eyes for single-person money controls (security review F-12).
 * - A special fee offer (fee waiver) is a fee_override_proposal; it is applied by finance_append_record only when a second,
 *   independent admin approves it (financeApprove -> assertIndependentApprover). Removing an offer restores the standard
 *   fee and needs no second approver.
 * - Once a payment provider is connected, a staff confirmation that a payout or refund succeeded is a settlement_proposal;
 *   the settlement runs only after an independent approval. Provider-verified confirmations (sandbox card webhook) and the
 *   simulated provider are unchanged.
 */
import { formatMoney } from "@/lib/money";

export type FeeOfferInput = { dealId: string; percent: number | null; flat: number | null; note: string | null };

/** The finance_records payload of a fee proposal. Pure, for tests. */
export function feeProposalPayload(input: FeeOfferInput) {
  return { environment: "sandbox", live: false, deal_id: input.dealId, percent: input.percent, flat: input.flat, note: input.note };
}

/** Human-readable summary shown in the approvals inbox (the proposal's reason). */
export function feeProposalReason(ref: string, currency: string, input: FeeOfferInput) {
  const parts = [input.percent != null ? `${input.percent}%` : null, input.flat != null ? `flat ${formatMoney(input.flat, currency)}` : null].filter(Boolean);
  return `Special fee offer for ${ref}: ${parts.join(" + ")}${input.note ? ` · ${input.note}` : ""}`.slice(0, 2000);
}

async function appendRecord(db: any, actorId: string, kind: string, subject: string, payload: unknown, reason: string) {
  const { assertEstablishedProposer } = await import("@/lib/approver-independence.server");
  await assertEstablishedProposer(db, actorId);
  const { data, error } = await db.rpc("finance_append_record", {
    _actor: actorId, _kind: kind, _subject: subject, _payload: payload, _reason: reason, _key: crypto.randomUUID(),
  });
  if (error) throw new Error(/finance_records_kind_check|Proposal|function/i.test(String(error.message))
    ? "Four-eyes approval needs database migration 0041. Nothing was changed."
    : String(error.message));
  return String(data);
}

export async function proposeFeeOverride(db: any, actorId: string, deal: { id: string; ref: string; currency: string; status: string }, input: FeeOfferInput) {
  if (deal.status !== "pending_funding") throw new Error("The fee can change only while the deal is waiting for funding.");
  const id = await appendRecord(db, actorId, "fee_override_proposal", deal.id, feeProposalPayload(input), feeProposalReason(deal.ref, deal.currency, input));
  return { ok: true, pending: true, proposalId: id };
}

export async function proposeSettlement(db: any, actorId: string, tx: { id: string; kind: string; deal_id: string }, input: { providerRef: string | null; reason: string | null }) {
  const payload = { environment: "sandbox", live: false, transaction_id: tx.id, kind: tx.kind, provider_ref: input.providerRef, note: input.reason };
  const id = await appendRecord(db, actorId, "settlement_proposal", tx.id, payload,
    `Confirm ${tx.kind} ${tx.id.slice(0, 8)} as paid by the provider${input.providerRef ? ` (ref ${input.providerRef})` : ""}${input.reason ? ` · ${input.reason}` : ""}`);
  return { ok: true, status: "pending_approval", proposalId: id };
}

/** Side effects after an independent approval of a money proposal (called by financeApprove). */
export async function afterMoneyApproval(db: any, approverId: string, proposal: { id: string; kind: string; payload: any; actor_id: string }) {
  if (proposal.kind === "fee_override_proposal") {
    await db.from("deal_events").insert({
      deal_id: proposal.payload?.deal_id, actor_id: approverId,
      title: "Insight applied a special fee offer (approved by a second staff member)",
      note: proposal.payload?.note ?? null,
    });
    return;
  }
  if (proposal.kind === "settlement_proposal") {
    const [{ settleTransactionCore }, notify] = await Promise.all([import("@/lib/settlement.server"), import("@/lib/notify.server")]);
    await settleTransactionCore(db, notify, {
      transactionId: String(proposal.payload?.transaction_id), outcome: "succeeded",
      providerRef: proposal.payload?.provider_ref ?? null, reason: proposal.payload?.note ?? null, actorId: approverId,
    });
  }
}
