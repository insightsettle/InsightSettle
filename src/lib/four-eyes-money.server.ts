/**
 * Four-eyes for single-person money controls (security review F-12).
 * - A special fee offer (fee waiver) is a fee_override_proposal; it is applied by finance_append_record only when a second,
 *   independent admin approves it (financeApprove -> assertIndependentApprover). Removing an offer restores the standard
 *   fee and needs no second approver.
 * - Once a payment provider is connected, a staff confirmation that a payout or refund succeeded is a settlement_proposal;
 *   the settlement runs only after an independent approval. Provider-verified confirmations (sandbox card webhook) and the
 *   simulated provider are unchanged.
 * - A payment confirmed on a deal that was already closed (cancelled, refunded, ...) is refunded through a refund_proposal;
 *   the database creates the refund in the same transaction as the independent approval.
 * At most one open proposal per item (database). If the follow-up step after an approval fails (settlement or the
 * simulated confirmation of the refund), the approval stays recorded and the item is listed for a retry.
 */
import { formatMoney } from "@/lib/money";

/** Deal statuses in which a confirmed payment is refunded through a refund proposal. */
export const CLOSED_DEAL_STATUSES = ["cancelled", "rejected", "refunded", "partially_refunded", "released", "completed"];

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
  if (error) throw new Error(proposalErrorMessage(error));
  return String(data);
}

export const NEEDS_0057 = "Four-eyes approval needs database migration 0057. Nothing was changed.";

/**
 * The message shown for a refused proposal. Only a genuinely missing migration (the function is missing, or the kind is
 * not yet allowed by finance_records_kind_check) becomes the migration notice; every database refusal ("An open proposal
 * already exists…", "Fee proposal must name its deal", …) is passed through unchanged (QA final L1). Pure, for tests.
 */
export function proposalErrorMessage(error: { code?: unknown; message?: unknown } | null | undefined): string {
  const code = String(error?.code ?? "");
  const message = String(error?.message ?? "The proposal could not be recorded.");
  if (code === "PGRST202" || code === "42883") return NEEDS_0057;
  if (code === "23514" && message.includes("finance_records_kind_check")) return NEEDS_0057;
  return message;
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

export async function proposeLateRefund(db: any, actorId: string, transactionId: string, note: string) {
  const { data: tx, error } = await db.from("deal_transactions").select("id, kind, status, deal_id, amount, currency").eq("id", transactionId).maybeSingle();
  if (error) throw error;
  if (!tx || tx.kind !== "funding" || tx.status !== "succeeded") throw new Error("Only a confirmed payment can be refunded this way.");
  const { data: deal, error: dealError } = await db.from("deals").select("id, ref, status").eq("id", tx.deal_id).maybeSingle();
  if (dealError) throw dealError;
  if (!deal || !CLOSED_DEAL_STATUSES.includes(deal.status)) throw new Error("Only a payment confirmed on a closed deal is refunded this way.");
  const { data: refunds, error: refundError } = await db.from("deal_transactions").select("id").eq("original_transaction_id", tx.id).eq("kind", "refund").in("status", ["pending", "processing", "succeeded"]).limit(1);
  if (refundError) throw refundError;
  if ((refunds ?? []).length) throw new Error("A refund already exists for this payment.");
  const payload = { environment: "sandbox", live: false, transaction_id: tx.id, deal_id: deal.id, amount: String(tx.amount), currency: tx.currency };
  const id = await appendRecord(db, actorId, "refund_proposal", tx.id, payload,
    `Refund ${formatMoney(Number(tx.amount), tx.currency)} paid on ${deal.ref} after the deal was ${deal.status} · ${note}`.slice(0, 2000));
  return { ok: true, pending: true, proposalId: id };
}

/** Side effects after an independent approval of a money proposal (called by financeApprove and the retry). */
export async function afterMoneyApproval(db: any, approverId: string, proposal: { id: string; kind: string; payload: any; actor_id: string }) {
  if (proposal.kind === "fee_override_proposal") {
    await db.from("deal_events").insert({
      deal_id: proposal.payload?.deal_id, actor_id: approverId,
      title: "Insight applied a special fee offer (approved by a second staff member)",
      note: proposal.payload?.note ?? null,
    });
    return;
  }
  if (proposal.kind === "refund_proposal") {
    // The refund row was created with the approval (0057); confirm it like every other refund (simulated provider).
    const { data: refund, error } = await db.from("deal_transactions").select("id, status").eq("original_transaction_id", String(proposal.payload?.transaction_id))
      .eq("kind", "refund").in("status", ["pending", "processing"]).limit(1).maybeSingle();
    if (error) throw error;
    if (refund?.id) {
      const [{ simulateProviderConfirm }, notify] = await Promise.all([import("@/lib/settlement.server"), import("@/lib/notify.server")]);
      await simulateProviderConfirm(db, notify, [refund.id], 0);
    }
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

/** Approved money proposals whose follow-up has not completed yet (transaction still pending or processing). */
export async function unappliedMoneyApprovals(db: any) {
  const { data: records, error } = await db.from("finance_records").select("id, kind, subject_id, payload, reason, created_at, actor_id")
    .in("kind", ["settlement_proposal", "refund_proposal", "approval"]).order("created_at", { ascending: false }).limit(1000);
  if (error) throw error;
  const rows = (records ?? []) as any[];
  const approved = new Set(rows.filter((r) => r.kind === "approval").map((r) => r.subject_id));
  const candidates = rows.filter((r) => r.kind !== "approval" && approved.has(r.id));
  if (!candidates.length) return [];
  const txIds = candidates.map((r) => String(r.payload?.transaction_id));
  const [{ data: settle }, { data: refunds }] = await Promise.all([
    db.from("deal_transactions").select("id, status").in("id", txIds),
    db.from("deal_transactions").select("id, status, original_transaction_id").eq("kind", "refund").in("original_transaction_id", txIds),
  ]);
  const open = (s: string) => ["pending", "processing"].includes(s);
  return candidates.filter((r) => r.kind === "settlement_proposal"
    ? (settle ?? []).some((t: any) => t.id === r.payload?.transaction_id && open(t.status))
    : (refunds ?? []).some((t: any) => t.original_transaction_id === r.payload?.transaction_id && open(t.status)))
    .map((r) => ({ id: r.id as string, kind: r.kind as string, reason: r.reason as string, created_at: r.created_at as string }));
}
