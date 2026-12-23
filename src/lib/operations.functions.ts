import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { roundMoney } from "@/lib/money";
import { disputeSplit } from "@/lib/fees";

type Ctx = { supabase: any; userId: string; claims?: any };

async function admin() {
  const [{ supabaseAdmin }, notify] = await Promise.all([
    import("@/integrations/supabase/client.server"),
    import("@/lib/notify.server"),
  ]);
  return { db: supabaseAdmin as any, notify };
}

async function requireStaff(ctx: Ctx, capability: "read" | "support" | "finance" | "admin" = "read") {
  const { requireStaffAccess } = await import("@/lib/staff-auth.server");
  await requireStaffAccess(ctx, capability);
}

async function simConfirm(db: any, notify: any, ids: string[]) {
  const { simulateProviderConfirm } = await import("@/lib/settlement.server");
  await simulateProviderConfirm(db, notify, ids);
}

async function partyDeal(ctx: Ctx, dealId: string) {
  const { data, error } = await ctx.supabase.from("deals").select("*").eq("id", dealId).maybeSingle();
  if (error) throw error;
  if (!data || (data.buyer_id !== ctx.userId && data.seller_id !== ctx.userId))
    throw new Error("You are not a party to this deal.");
  return data;
}

const HOURS = 3_600_000;

export const disputeReasons = [
  "not_received",
  "wrong_item",
  "damaged",
  "quantity_mismatch",
  "quality_issue",
  "late_delivery",
  "other",
] as const;

/** Party opens a dispute: funds are frozen, supplier notified, staff alerted. */
export const openDisputeCase = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: { dealId: string; reason: string; details: string; milestoneId?: string }) =>
    z
      .object({
        dealId: z.string().uuid(),
        milestoneId: z.string().uuid().optional(),
        reason: z.enum(disputeReasons),
        details: z.string().trim().min(10).max(3000),
      })
      .parse(i),
  )
  .handler(async ({ data, context }) => {
    const deal = await partyDeal(context, data.dealId);
    const { db, notify } = await admin();
    let milestone: any = null;
    if (data.milestoneId) {
      if (deal.status !== "in_progress") throw new Error("A dispute can only be opened while the funds are protected.");
      const { data: m } = await db.from("deal_milestones").select("*").eq("id", data.milestoneId).eq("deal_id", deal.id).maybeSingle();
      if (!m || !["funded", "submitted", "revision_requested"].includes(m.status))
        throw new Error("A dispute can be opened on a funded milestone that has not been released.");
      milestone = m;
    } else if (!["held", "delivered", "under_review"].includes(deal.status))
      throw new Error("A dispute can only be opened while the funds are protected.");
    let openQ = db.from("disputes").select("id").eq("deal_id", deal.id).neq("status", "resolved");
    openQ = milestone ? openQ.eq("milestone_id", milestone.id) : openQ.is("milestone_id", null);
    const { data: open } = await openQ.limit(1).maybeSingle();
    if (open) throw new Error(milestone ? "A dispute is already open on this milestone." : "A dispute is already open on this deal.");

    if (!milestone) {
      const { cancellationBlocksRelease } = await import("@/lib/cancellation-review.server");
      if (await cancellationBlocksRelease(db, deal.id))
        throw new Error("Insight is reviewing a cancellation request on this deal. Wait for that decision before opening a dispute.");
    }
    const now = Date.now();
    const { data: dispute, error } = await db
      .from("disputes")
      .insert({
        deal_id: deal.id,
        milestone_id: milestone?.id ?? null,
        opened_by: context.userId,
        reason: data.reason,
        details: data.details,
        status: "supplier_notified",
        response_deadline: new Date(now + 48 * HOURS).toISOString(),
        evidence_deadline: new Date(now + 72 * HOURS).toISOString(),
        resolution_deadline: new Date(now + 7 * 24 * HOURS).toISOString(),
      })
      .select("id")
      .single();
    if (error) throw error;
    if (milestone)
      await db.from("deal_milestones").update({ status: "disputed", auto_release_at: null }).eq("id", milestone.id);
    else
      await db
        .from("deals")
        .update({ status: "disputed", disputed_reason: `${data.reason}: ${data.details}`.slice(0, 500) })
        .eq("id", deal.id);
    await db.from("deal_events").insert({
      deal_id: deal.id,
      actor_id: context.userId,
      title: milestone ? `Dispute opened on milestone ${milestone.seq} — its release is blocked` : "Dispute opened — release blocked",
      note: `${data.reason.replace(/_/g, " ")} · the other party has 48 hours to respond`,
    });
    await notify.notifyDealParties(db, deal.id, {
      title: `Dispute opened on ${deal.ref}`,
      body: "Funds are frozen until Insight reviews the case. Upload evidence within 72 hours.",
      kind: "dispute",
    });
    await notify.notifyUsers(db, {
      dealId: deal.id,
      title: `New dispute — ${deal.ref}`,
      body: data.details.slice(0, 200),
      kind: "dispute",
      recipients: await notify.staffUserIds(db),
    });
    return { id: dispute.id };
  });

/** Staff decision: full release, full refund, or split settlement. */
export const resolveDisputeCase = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (i: { disputeId: string; outcome: string; buyerPercent?: number; note: string }) =>
      z
        .object({
          disputeId: z.string().uuid(),
          outcome: z.enum(["full_release", "full_refund", "partial_settlement"]),
          buyerPercent: z.number().min(0).max(100).optional(),
          note: z.string().trim().min(5).max(2000),
        })
        .parse(i),
  )
  .handler(async ({ data, context }) => {
    await requireStaff(context, "finance");
    const { db, notify } = await admin();
    const { data: dispute } = await db.from("disputes").select("*").eq("id", data.disputeId).maybeSingle();
    if (!dispute || dispute.status === "resolved") throw new Error("This dispute is already closed.");
    const { data: deal } = await db.from("deals").select("*").eq("id", dispute.deal_id).single();
    // Four-eyes (CL-10): the first staff decision is a proposal; a different staff member applies it.
    const { fourEyesStep } = await import("@/lib/dispute-four-eyes");
    const step = fourEyesStep(dispute, context.userId, data.outcome, data.buyerPercent);
    if (step.kind === "mismatch") throw new Error("The approval must match the proposed decision. Propose a new decision instead.");
    if (step.kind === "approve") {
      // Independent approver: access at least 24h older than the proposal, no grant in its chain by the proposer.
      const { assertIndependentApprover } = await import("@/lib/approver-independence.server");
      await assertIndependentApprover(db, dispute.proposed_by, context.userId, dispute.proposed_at);
    }
    if (step.kind === "propose") {
      const { assertEstablishedProposer } = await import("@/lib/approver-independence.server");
      await assertEstablishedProposer(db, context.userId);
      const now = new Date().toISOString();
      const { error: pErr } = await db.from("disputes").update({
        proposed_outcome: data.outcome, proposed_buyer_percent: step.pct, proposed_note: data.note, proposed_by: context.userId,
        proposed_at: now, status: "under_review", review_started_at: dispute.review_started_at ?? now,
      }).eq("id", dispute.id).neq("status", "resolved");
      if (pErr) throw pErr;
      await db.from("deal_events").insert({
        deal_id: deal.id, actor_id: context.userId,
        title: `Dispute decision proposed — buyer ${step.pct}% · supplier ${100 - step.pct}% — awaiting a second staff approval`,
        note: data.note,
      });
      return { ok: true, pending: true };
    }
    data.note = `${dispute.proposed_note}${data.note && data.note !== dispute.proposed_note ? ` · Approval note: ${data.note}` : ""}`.slice(0, 2000);
    if (deal.deal_type === 'auction') {
      const { createAuctionRelease } = await import('./auction-settlement.server');
      const pct = data.outcome === 'full_refund' ? 100 : data.outcome === 'full_release' ? 0 : (data.buyerPercent ?? 50);
      const legs = await createAuctionRelease(db, deal.id, context.userId, { id: dispute.id, outcome: data.outcome, buyerPercent: pct, note: data.note });
      await notify.notifyDealParties(db, deal.id, { title: `Dispute decision on ${deal.ref}`, body: data.note.slice(0,300), kind: 'dispute' });
      await simConfirm(db, notify, legs.map(l => l.id));
      return { ok: true };
    }
    if (dispute.milestone_id) {
      const pct =
        data.outcome === "full_refund" ? 100 : data.outcome === "full_release" ? 0 : (data.buyerPercent ?? 50);
      const { data: m } = await db.from("deal_milestones").select("*").eq("id", dispute.milestone_id).single();
      const ids: string[] = [];
      // C09-D15: refund = milestone amount − released gross, so escrow for this milestone nets to exactly 0.
      let refund = Number(m.amount);
      if (pct < 100) {
        const { createMilestoneRelease } = await import("@/lib/milestones.server");
        const tx = await createMilestoneRelease(db, deal, m.id, context.userId, `Dispute decision: ${data.note}`, (100 - pct) / 100);
        ids.push(tx.id);
        refund = roundMoney(Number(m.amount) - tx.gross, deal.currency);
      }
      if (refund > 0) {
        const { data: r, error: refundError } = await db.from("deal_transactions").insert({
          deal_id: deal.id, kind: "refund", milestone_id: m.id, amount: refund, currency: deal.currency, status: "processing",
          provider: "manual", note: `Dispute decision: ${data.note}`.slice(0, 500), created_by: context.userId,
          idempotency_key: `${deal.ref}-M${m.seq}-REFUND-${dispute.id.slice(0, 8)}`,
        }).select("id").single();
        // e.g. a refund frozen by a confirmed compliance match (database guard): report it instead of crashing on r.id.
        if (refundError || !r) throw new Error(refundError?.message ?? "The refund could not be recorded.");
        ids.unshift(r.id);
      }
      await db.from("disputes").update({
        status: "resolved", outcome: data.outcome, buyer_percent: pct, resolution_note: data.note, resolved_by: context.userId,
        resolved_at: new Date().toISOString(), review_started_at: dispute.review_started_at ?? new Date().toISOString(),
      }).eq("id", dispute.id);
      await db.from("deal_events").insert({
        deal_id: deal.id, actor_id: context.userId,
        title: `Milestone ${m.seq} dispute resolved — buyer ${pct}% · supplier ${100 - pct}%`, note: data.note,
      });
      await notify.notifyDealParties(db, deal.id, { title: `Dispute decision on ${deal.ref} (milestone ${m.seq})`, body: data.note.slice(0, 300), kind: "dispute" });
      await simConfirm(db, notify, ids);
      return { ok: true };
    }
    const { data: funding } = await db
      .from("deal_transactions")
      .select("id")
      .eq("deal_id", deal.id)
      .eq("kind", "funding")
      .eq("status", "succeeded")
      .maybeSingle();

    const pct =
      data.outcome === "full_refund" ? 100 : data.outcome === "full_release" ? 0 : (data.buyerPercent ?? 50);
    const { getDealPricingLocked } = await import("@/lib/deal-rules.server");
    const split = disputeSplit(await getDealPricingLocked(db, deal), pct);
    const refund = split.refund;
    const release = split.releaseGross;
    const rows: any[] = [];
    if (refund > 0)
      rows.push({
        kind: "refund",
        amount: refund,
        fee: 0,
        release_part: null,
        idempotency_key: `${deal.ref}-REFUND-${dispute.id.slice(0, 8)}`,
        original_transaction_id: funding?.id ?? null,
      });
    if (release > 0)
      // Same keys on every row: a bulk insert sends NULL for missing keys, and fee is NOT NULL (C09-D27).
      rows.push({ kind: "release", amount: split.supplierNet, fee: split.sellerShare, release_part: "dispute", idempotency_key: `${deal.ref}-RELEASE-${dispute.id.slice(0, 8)}`, original_transaction_id: null });
    let createdIds: string[] = [];
    if (rows.length) {
      const { data: created, error: insertError } = await db
        .from("deal_transactions")
        .insert(
          rows.map((r) => ({
            ...r,
            deal_id: deal.id,
            currency: deal.currency,
            status: "processing",
            provider: "manual",
            note: `Dispute decision: ${data.note}`.slice(0, 500),
            created_by: context.userId,
          })),
        )
        .select("id");
      // C09-D27: never mark a dispute resolved unless its refund/release rows were created.
      if (insertError) throw new Error(`Could not record the dispute payments: ${insertError.message}`);
      createdIds = (created ?? []).map((r: any) => r.id);
    }

    await db
      .from("disputes")
      .update({
        status: "resolved",
        outcome: data.outcome,
        buyer_percent: pct,
        resolution_note: data.note,
        resolved_by: context.userId,
        resolved_at: new Date().toISOString(),
        review_started_at: dispute.review_started_at ?? new Date().toISOString(),
      })
      .eq("id", dispute.id);
    await db
      .from("deals")
      .update({
        status: pct === 100 ? "refunded" : pct === 0 ? "released" : "partially_refunded",
        refunded_amount: refund,
        ...(pct < 100 ? { released_at: new Date().toISOString() } : {}),
      })
      .eq("id", deal.id);
    const label =
      pct === 100 ? "Full refund to the buyer" : pct === 0 ? "Full release to the seller" : `Split: buyer ${pct}% · seller ${100 - pct}%`;
    await db.from("deal_events").insert({
      deal_id: deal.id,
      actor_id: context.userId,
      title: `Dispute resolved — ${label}`,
      note: data.note,
    });
    await notify.notifyDealParties(db, deal.id, {
      title: `Dispute decision on ${deal.ref}`,
      body: data.note.slice(0, 300),
      kind: "dispute",
    });
    await simConfirm(db, notify, createdIds);
    return { ok: true };
  });

/** Cancellation follows the stage of the deal (PRD §36). */
export const cancelDeal = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: { dealId: string; reason: string }) =>
    z.object({ dealId: z.string().uuid(), reason: z.string().trim().min(3).max(1000) }).parse(i),
  )
  .handler(async ({ data, context }) => {
    const deal = await partyDeal(context, data.dealId);
    const { db, notify } = await admin();
    if (deal.status === "disputed") throw new Error("Cancellation is disabled while a dispute is open.");
    if (deal.shipped_at || ["shipped", "in_transit", "out_for_delivery", "delivered"].includes(deal.shipping_status ?? ""))
      throw new Error("The item has shipped, so the deal can no longer be cancelled. Open a dispute instead.");

    if (deal.status === "pending_funding") {
      // Cancel + refund in ONE locked database step (0051). If a confirmed compliance match freezes the refund, the deal
      // is NOT cancelled (the money would otherwise be stuck) and staff are alerted. Falls back to the previous steps only
      // while migration 0051 is not applied (then no refund can be frozen).
      const atomic = await db.rpc("aml_cancel_pending_deal", { _deal: deal.id, _actor: context.userId, _refund_key: `${deal.ref}-REFUND-CANCEL`, _note: "Full refund after cancellation" });
      const missing = atomic.error && /aml_cancel_pending_deal/.test(String(atomic.error.message ?? "")) && ["PGRST202", "42883"].includes(String(atomic.error.code ?? ""));
      if (atomic.error && !missing) throw new Error(String(atomic.error.message ?? "The deal could not be cancelled."));
      if (!missing) {
        // One refund per confirmed funding (refund_ids); a funding still in progress makes the database refuse the cancel
        // with "Funding in progress, try again in a few minutes" (shown as is).
        const result = atomic.data as { status: "cancelled" | "refund_frozen"; refund_id?: string | null; refund_ids?: string[] | null };
        if (result.status === "refund_frozen") {
          await db.from("deal_events").insert({ deal_id: deal.id, actor_id: context.userId, title: "Cancellation requested — paused for review", note: data.reason });
          await notify.notifyUsers(db, { dealId: deal.id, title: `Cancellation paused for compliance review — ${deal.ref}`, body: "A party asked to cancel; the refund is frozen by a confirmed compliance match. Decide with the compliance officer (AML queue: refund only).", kind: "system", recipients: await notify.staffUserIds(db) });
          const { MONEY_HOLD_MESSAGE } = await import("./aml/cases");
          throw new Error(MONEY_HOLD_MESSAGE);
        }
        await db.from("deal_events").insert({ deal_id: deal.id, actor_id: context.userId, title: "Deal cancelled", note: data.reason });
        await notify.notifyDealParties(db, deal.id, { title: `Deal ${deal.ref} was cancelled`, body: data.reason, kind: "deal" });
        const refundIds = result.refund_ids?.length ? result.refund_ids : result.refund_id ? [result.refund_id] : [];
        if (refundIds.length) await simConfirm(db, notify, refundIds);
        return { status: "cancelled" as const };
      }
      const { data: paid } = await db
        .from("deal_transactions")
        .select("id, amount, currency")
        .eq("deal_id", deal.id)
        .eq("kind", "funding")
        .in("status", ["processing", "succeeded"])
        .maybeSingle();
      await db.from("deals").update({ status: "cancelled", cancelled_at: new Date().toISOString() }).eq("id", deal.id);
      let refundId: string | null = null;
      if (paid) {
        const { data: created } = await db.from("deal_transactions").insert({
          deal_id: deal.id,
          kind: "refund",
          amount: paid.amount,
          currency: paid.currency,
          status: "processing",
          provider: "manual",
          original_transaction_id: paid.id,
          idempotency_key: `${deal.ref}-REFUND-CANCEL`,
          note: "Full refund after cancellation",
          created_by: context.userId,
        }).select("id").maybeSingle();
        refundId = created?.id ?? null;
      }
      await db.from("deal_events").insert({ deal_id: deal.id, actor_id: context.userId, title: "Deal cancelled", note: data.reason });
      await notify.notifyDealParties(db, deal.id, { title: `Deal ${deal.ref} was cancelled`, body: data.reason, kind: "deal" });
      if (refundId) await simConfirm(db, notify, [refundId]);
      return { status: "cancelled" as const };
    }

    if (deal.status === "held") {
      // Recorded for the staff cancellation review (Disputes › Cancellation reviews): a refund needs two staff approvals.
      const { recordCancellationRequest, moneyMovingOut } = await import("@/lib/cancellation-review.server");
      if (await moneyMovingOut(db, deal.id)) throw new Error("A release or refund is already in progress on this deal, so it can no longer be cancelled.");
      const recorded = await recordCancellationRequest(db, {
        dealId: deal.id, userId: context.userId, side: deal.buyer_id === context.userId ? "buyer" : "seller", reason: data.reason,
      });
      if (recorded === "exists") throw new Error("A cancellation request is already open on this deal. Insight is reviewing it.");
      await db.from("deal_events").insert({
        deal_id: deal.id,
        actor_id: context.userId,
        title: "Cancellation requested before shipment",
        note: `${data.reason}${deal.cancellation_conditions ? ` · Agreed terms: ${deal.cancellation_conditions}` : ""}`,
      });
      await notify.notifyDealParties(db, deal.id, { title: `Cancellation requested on ${deal.ref}`, body: data.reason, kind: "deal" });
      await notify.notifyUsers(db, {
        dealId: deal.id,
        title: `Cancellation to review — ${deal.ref}`,
        body: "Funds are secured and the item has not shipped. Review it under Disputes › Cancellation reviews; a refund needs two staff approvals.",
        kind: "deal",
        recipients: await notify.staffUserIds(db),
      });
      return { status: "requested" as const };
    }
    throw new Error("This deal can no longer be cancelled.");
  });

/** Staff console: cancellation requests on funded deals (open first), with the refund and the fee at stake. */
export const listCancellationReviews = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireStaff(context);
    const { db } = await admin();
    const { listCancellationReviewsCore } = await import("@/lib/cancellation-review.server");
    return listCancellationReviewsCore(db);
  });

/**
 * Staff cancellation review: "refund" proposes (first staff member) or approves (a second, independent one) the
 * cancellation with a full refund to the buyer; "reject" declines the request and moves no money.
 */
export const decideCancellation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: { requestId: string; action: "refund" | "reject"; insightFault?: boolean; note: string; proposalVersion?: number }) =>
    z.object({
      requestId: z.string().uuid(),
      action: z.enum(["refund", "reject"]),
      insightFault: z.boolean().optional().default(false),
      /** Approval only: the proposal version the approver reviewed. */
      proposalVersion: z.number().int().min(0).optional(),
      note: z.string().trim().min(5).max(2000),
    }).parse(i),
  )
  .handler(async ({ data, context }) => {
    await requireStaff(context, "finance");
    const { db, notify } = await admin();
    const { decideCancellationCore } = await import("@/lib/cancellation-review.server");
    return decideCancellationCore(db, notify, context.userId, data);
  });

/** Staff operational actions with audit trail. */
export const staffAction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (i: {
      action: "freeze" | "unfreeze" | "request_documents" | "internal_note" | "account_state" | "cancel";
      dealId?: string;
      userId?: string;
      state?: "active" | "restricted" | "suspended";
      note: string;
    }) =>
      z
        .object({
          action: z.enum(["freeze", "unfreeze", "request_documents", "internal_note", "account_state", "cancel"]),
          dealId: z.string().uuid().optional(),
          userId: z.string().uuid().optional(),
          state: z.enum(["active", "restricted", "suspended"]).optional(),
          note: z.string().trim().min(3).max(2000),
        })
        .parse(i),
  )
  .handler(async ({ data, context }) => {
    await requireStaff(context, data.action === "cancel" ? "finance" : "support");
    const { db, notify } = await admin();
    const log = (entity: string, id: string, value: any) =>
      db.from("audit_logs").insert({
        user_id: context.userId,
        action: data.action.toUpperCase(),
        entity,
        entity_id: id,
        new_value: value,
      });

    if (data.action === "account_state") {
      if (!data.userId || !data.state) throw new Error("Choose a member and a state.");
      const { error } = await db.rpc("staff_account_state", { _actor: context.userId, _user: data.userId, _state: data.state, _reason: data.note });
      if (error) throw error;
      await notify.notifyUsers(db, {
        title: data.state === "active" ? "Your account is active again" : `Your account is ${data.state}`,
        body: data.note,
        kind: "account",
        recipients: [data.userId],
      });
      return { ok: true };
    }
    if (!data.dealId) throw new Error("Choose a deal.");
    const { data: deal } = await db.from("deals").select("id, ref, status").eq("id", data.dealId).single();

    if (data.action === "cancel") {
      if (deal.status !== "pending_funding") throw new Error("Staff can cancel only a deal that is still waiting for funding.");
      const { data: money } = await db.from("deal_transactions").select("id").eq("deal_id", deal.id).in("status", ["pending", "processing", "succeeded"]).limit(1);
      if (money?.length) throw new Error("This deal has a recorded payment. A funded deal is cancelled with a refund through the cancellation review (two staff approvals) after a party asks to cancel, or through a dispute decision.");
      await db.from("deals").update({ status: "cancelled", cancelled_at: new Date().toISOString() }).eq("id", deal.id);
      await db.from("deal_events").insert({ deal_id: deal.id, actor_id: context.userId, title: "Deal cancelled by Insight (no money moved)", note: data.note });
      await log("deals", deal.id, { status: "cancelled", note: data.note });
      await notify.notifyDealParties(db, deal.id, { title: `Deal ${deal.ref} was cancelled`, body: data.note, kind: "deal" });
      return { ok: true };
    }

    if (data.action === "freeze" || data.action === "unfreeze") {
      const frozen = data.action === "freeze";
      const { error } = await db.rpc("staff_operational_update", { _actor: context.userId, _deal: deal.id, _action: data.action, _value: "", _reason: data.note });
      if (error) throw error;
      await db.from("deal_events").insert({
        deal_id: deal.id,
        actor_id: context.userId,
        title: frozen ? "Deal frozen by Insight" : "Deal unfrozen by Insight",
        note: data.note,
      });
      await notify.notifyDealParties(db, deal.id, {
        title: frozen ? `Deal ${deal.ref} is on hold` : `Deal ${deal.ref} is active again`,
        body: data.note,
        kind: "deal",
      });
    } else if (data.action === "request_documents") {
      await db.from("deal_events").insert({
        deal_id: deal.id,
        actor_id: context.userId,
        title: "Insight requested documents",
        note: data.note,
      });
      await notify.notifyDealParties(db, deal.id, {
        title: `Documents requested on ${deal.ref}`,
        body: data.note,
        kind: "deal",
      });
    } else {
      await log("deals", deal.id, { internal_note: data.note });
    }
    return { ok: true };
  });

export const listInternalNotes = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: { dealId: string }) => z.object({ dealId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    await requireStaff(context);
    const { data: rows } = await context.supabase
      .from("audit_logs")
      .select("id, created_at, new_value, user_id")
      .eq("entity", "deals")
      .eq("entity_id", data.dealId)
      .eq("action", "INTERNAL_NOTE")
      .order("created_at", { ascending: false });
    return (rows ?? []).map((r: any) => ({
      id: r.id as string,
      created_at: r.created_at as string,
      note: String(r.new_value?.internal_note ?? ""),
    }));
  });

/** Every deal's disputes for the Insight console. */
export const listDisputeCases = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireStaff(context);
    const { data } = await context.supabase
      .from("disputes")
      .select("*, deals(ref, title, amount, currency)")
      .order("created_at", { ascending: false });
    return (data ?? []) as any[];
  });
