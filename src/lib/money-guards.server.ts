/**
 * Money race guards (security review F-02, F-11).
 * - Buyer release: one locked, idempotent database call (request_buyer_release, migration 0054). A repeated or concurrent
 *   request returns the release that already exists instead of creating a second payout.
 * - Ledger: one posting per (transaction, account, currency); a repeat write is skipped (unique index, 0054).
 * - Cancelling an unfunded deal: one locked database call (aml_cancel_pending_deal, 0051 + 0054) so a payment cannot be
 *   confirmed on a deal that was cancelled a moment earlier.
 * Until 0054 is applied each helper falls back to the previous query path, guarded by the deterministic idempotency key
 * and the existing unique index on (deal_id, kind, idempotency_key).
 */

export type ReleaseRow = { id: string; status: string; replayed: boolean };

/** PostgREST "function not found" (PGRST202) or PostgreSQL undefined_function (42883). */
export function rpcMissing(error: any, name: string) {
  const code = String(error?.code ?? "");
  const message = String(error?.message ?? "");
  return code === "PGRST202" || code === "42883" || (message.includes(name) && /exist|find|schema cache/i.test(message));
}

const OPEN_OR_DONE = ["pending", "processing", "succeeded"];

/** Deterministic key for the buyer's release: one per attempt; a failed release lets the buyer try again with the next number. */
export async function buyerReleaseKey(admin: any, deal: { id: string; ref: string }) {
  const { count, error } = await admin.from("deal_transactions").select("id", { count: "exact", head: true })
    .eq("deal_id", deal.id).eq("kind", "release").is("milestone_id", null).in("status", ["failed", "cancelled"]);
  if (error) throw error;
  return `${deal.ref}-RELEASE-BUYER-${(count ?? 0) + 1}`;
}

/** The whole-deal release that is open or already paid, if any (not milestone, retention or auction legs). */
export async function existingDealRelease(admin: any, dealId: string): Promise<{ id: string; status: string } | null> {
  const { data, error } = await admin.from("deal_transactions").select("id, status, release_part, payout_split_id, auction_dispute_id")
    .eq("deal_id", dealId).eq("kind", "release").is("milestone_id", null).in("status", OPEN_OR_DONE).order("created_at").limit(5);
  if (error) throw error;
  const row = (data ?? []).find((t: any) => t.release_part !== "retention" && !t.payout_split_id && !t.auction_dispute_id);
  return row ? { id: row.id, status: row.status } : null;
}

export type BuyerReleaseInput = {
  dealId: string; ref: string; actorId: string; amount: number; fee: number; currency: string; provider: string; note: string | null;
};

/** Creates the buyer's release exactly once. Replays (returns the existing row) on a repeated or concurrent request. */
export async function createBuyerRelease(admin: any, input: BuyerReleaseInput): Promise<ReleaseRow> {
  const key = await buyerReleaseKey(admin, { id: input.dealId, ref: input.ref });
  const { data, error } = await admin.rpc("request_buyer_release", {
    _deal: input.dealId, _actor: input.actorId, _amount: input.amount, _fee: input.fee, _currency: input.currency,
    _provider: input.provider, _note: input.note ?? "", _key: key,
  });
  if (!error) {
    const row = (typeof data === "string" ? JSON.parse(data) : data) as { id: string; status: string; replayed: boolean };
    return { id: row.id, status: row.status, replayed: !!row.replayed };
  }
  if (!rpcMissing(error, "request_buyer_release")) throw error;
  // Before 0054: check, then insert with the deterministic key; a concurrent twin hits the unique key and replays.
  const before = await existingDealRelease(admin, input.dealId);
  if (before) return { ...before, replayed: true };
  const { data: tx, error: insertError } = await admin.from("deal_transactions").insert({
    deal_id: input.dealId, kind: "release", amount: input.amount, fee: input.fee, currency: input.currency,
    status: "processing", provider: input.provider, note: input.note, created_by: input.actorId, idempotency_key: key,
  }).select("id, status").maybeSingle();
  if (insertError) {
    if (String(insertError.code) === "23505") {
      const winner = await existingDealRelease(admin, input.dealId);
      if (winner) return { ...winner, replayed: true };
    }
    throw insertError;
  }
  return { id: tx.id, status: tx.status ?? "processing", replayed: false };
}

export type LedgerPosting = { account: string; debit: number; credit: number; currency: string; deal_id: string; transaction_id: string; reference: string };

/**
 * Writes one transaction's ledger rows once. Returns false when that transaction already has a posting (a repeated
 * settlement), so the ledger can never be credited twice for the same money movement.
 */
export async function postLedgerOnce(admin: any, rows: LedgerPosting[]): Promise<boolean> {
  const postings = rows.filter((r) => r.debit !== 0 || r.credit !== 0);
  if (!postings.length) return true;
  const txIds = Array.from(new Set(postings.map((r) => r.transaction_id).filter(Boolean)));
  if (txIds.length) {
    const existing = await admin.from("ledger_entries").select("id").in("transaction_id", txIds).limit(1);
    if (existing?.error) throw existing.error;
    if ((existing?.data ?? []).length) {
      console.warn(`[ledger] posting for transaction ${txIds.join(",")} already exists; repeat skipped`);
      return false;
    }
  }
  const result = await admin.from("ledger_entries").insert(postings);
  const error = result?.error;
  if (error) {
    if (String(error.code) === "23505") {
      console.warn(`[ledger] concurrent posting for transaction ${txIds.join(",")} already exists; repeat skipped`);
      return false;
    }
    throw error;
  }
  return true;
}

export type CancelUnfundedInput = { dealId: string; ref: string; actorId: string; staff: boolean; note: string };
export type CancelUnfundedResult = { status: "cancelled" | "refund_frozen"; refundIds: string[] };

/**
 * Cancels a deal that is still waiting for funding through the single locked database function aml_cancel_pending_deal
 * (migrations 0051 + 0054): deal and funding rows locked, a payment in progress refuses the cancel, staff cancels refuse
 * any recorded payment, an AML-frozen refund leaves the deal unchanged ("refund_frozen"), otherwise one refund per
 * confirmed funding is recorded in the same step.
 */
export async function cancelUnfundedDeal(admin: any, input: CancelUnfundedInput): Promise<CancelUnfundedResult> {
  const refundKey = `${input.ref}-REFUND-CANCEL`;
  const { data, error } = await admin.rpc("aml_cancel_pending_deal", {
    _deal: input.dealId, _actor: input.actorId, _refund_key: refundKey, _note: input.note, _staff: input.staff,
  });
  if (!error) {
    const row = (typeof data === "string" ? JSON.parse(data) : data) as { status: "cancelled" | "refund_frozen"; refund_id?: string | null; refund_ids?: string[] | null };
    const refundIds = row?.refund_ids?.length ? row.refund_ids : row?.refund_id ? [row.refund_id] : [];
    return { status: row?.status === "refund_frozen" ? "refund_frozen" : "cancelled", refundIds };
  }
  if (!rpcMissing(error, "aml_cancel_pending_deal")) throw new Error(String(error.message ?? error));
  // Before 0051/0054: re-check, then a status-guarded update (no row lock available through the REST API).
  const { data: money, error: moneyError } = await admin.from("deal_transactions").select("id, kind, status, amount, currency")
    .eq("deal_id", input.dealId).in("status", OPEN_OR_DONE);
  if (moneyError) throw moneyError;
  const rows = (money ?? []) as any[];
  if (input.staff && rows.length) throw new Error("This deal has a recorded payment. A funded deal is cancelled with a refund through the cancellation review.");
  if (rows.some((t) => t.kind === "funding" && t.status !== "succeeded")) throw new Error(PAYMENT_IN_PROGRESS);
  const paid = rows.filter((t) => t.kind === "funding" && t.status === "succeeded");
  const { data: updated, error: updateError } = await admin.from("deals").update({ status: "cancelled", cancelled_at: new Date().toISOString() })
    .eq("id", input.dealId).eq("status", "pending_funding").select("id");
  if (updateError) throw updateError;
  if (!updated?.length) throw new Error("This deal is no longer waiting for funding");
  const refundIds: string[] = [];
  for (const [i, p] of paid.entries()) {
    const { data: refund, error: refundError } = await admin.from("deal_transactions").insert({
      deal_id: input.dealId, kind: "refund", amount: p.amount, currency: p.currency, status: "processing", provider: "manual",
      original_transaction_id: p.id, idempotency_key: i === 0 ? refundKey : `${refundKey}-${i + 1}`, note: input.note.slice(0, 500), created_by: input.actorId,
    }).select("id").maybeSingle();
    if (refundError && String(refundError.code) !== "23505") throw refundError;
    if (refund?.id) refundIds.push(refund.id);
  }
  return { status: "cancelled", refundIds };
}

export const PAYMENT_IN_PROGRESS = "Funding in progress, try again in a few minutes (a payment is being confirmed on this deal).";

/** Deal statuses in which a confirmed payment must not reopen the deal: it needs a refund review instead. */
export const CLOSED_FOR_FUNDING = ["cancelled", "rejected", "refunded", "partially_refunded", "released", "completed"];
