import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export type DealTransaction = {
  id: string;
  deal_id: string;
  kind: string;
  amount: number;
  fee: number;
  currency: string;
  status: string;
  provider: string;
  provider_ref: string | null;
  error_message: string | null;
  note: string | null;
  created_at: string;
};

export type PaymentResult = {
  ok: boolean;
  status: string;
  provider: string;
  providerLabel: string;
  message: string;
  transactionId?: string;
  /** Set when this deal must be paid in the card form on the payment page. */
  checkout?: "card_form";
};

function mapTransaction(row: any): DealTransaction {
  return {
    id: row.id,
    deal_id: row.deal_id,
    kind: row.kind,
    amount: Number(row.amount),
    fee: Number(row.fee ?? 0),
    currency: row.currency,
    status: row.status,
    provider: row.provider,
    provider_ref: row.provider_ref ?? null,
    error_message: row.error_message ?? null,
    note: row.note ?? null,
    created_at: row.created_at,
  };
}

/** Supplier net and supplier fee share from the locked funding quote. */
async function releaseFigures(admin: any, deal: any) {
  const { getDealPricingLocked } = await import("@/lib/deal-rules.server");
  const b = await getDealPricingLocked(admin, deal);
  return { amount: b.supplierNet, fee: b.sellerShare, currency: b.currency };
}

async function loadDealForParty(context: { supabase: any; userId: string }, dealId: string) {
  return (await import("@/lib/deal-funding.server")).loadDealForParty(context, dealId);
}

async function serverDeps() {
  return (await import("@/lib/deal-funding.server")).serverDeps();
}


/** Buyer starts funding the escrow. The money movement is always recorded. */
export const startDealFunding = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { dealId: string; fee?: number; quoteId?: string; simulateDecline?: boolean }) =>
    z
      .object({
        dealId: z.string().uuid(),
        fee: z.number().min(0).max(1_000_000).optional(),
        quoteId: z.string().uuid().optional(),
        simulateDecline: z.boolean().optional(),
      })
      .parse(input),
  )
  .handler(async ({ data, context }): Promise<PaymentResult> => {
    const { fundDealCore } = await import("@/lib/deal-funding.server");
    return fundDealCore(context, data);
  });

/** Buyer releases the protected funds to the seller. */
export const requestFundsRelease = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { dealId: string; fee?: number }) =>
    z
      .object({ dealId: z.string().uuid(), fee: z.number().min(0).max(1_000_000).optional() })
      .parse(input),
  )
  .handler(async ({ data, context }): Promise<PaymentResult> => {
    const deal = await loadDealForParty(context, data.dealId);
    const { admin, provider, notify } = await serverDeps();

    if (deal.buyer_id !== context.userId)
      return {
        ok: false,
        status: "failed",
        provider: provider.id,
        providerLabel: provider.label,
        message: "Only the buyer can release the funds.",
      };
    if (!["held", "delivered", "under_review"].includes(deal.status))
      return {
        ok: false,
        status: "failed",
        provider: provider.id,
        providerLabel: provider.label,
        message: "Funds can only be released while they are protected in escrow.",
      };

    // (c) Like an open dispute, an open cancellation review freezes the release (the database also refuses it, 0048).
    const { cancellationBlocksRelease, RELEASE_PAUSED_MESSAGE } = await import("./cancellation-review.server");
    if (await cancellationBlocksRelease(admin, deal.id))
      return { ok: false, status: "failed", provider: provider.id, providerLabel: provider.label, message: RELEASE_PAUSED_MESSAGE };

    // Two-step step-up (customer extra protection, or the release-amount setting when it is turned on).
    {
      const { data: rate } = await admin.from("fx_rates").select("provider_rate").eq("code", deal.currency).maybeSingle();
      const { customerMoneyStepUp } = await import("./mfa.server");
      const stepUp = await customerMoneyStepUp(admin, context, "release", Number(deal.amount) * Number(rate?.provider_rate ?? 0));
      if (stepUp) return { ok: false, status: "failed", provider: provider.id, providerLabel: provider.label, message: stepUp };
    }
    // AML: both parties are screened again before a release; a potential match holds the money step.
    {
      const { amlMoneyGate } = await import("./aml.server");
      const gate = await amlMoneyGate(admin, { userIds: [deal.buyer_id, deal.seller_id], step: "release", screen: [deal.buyer_id, deal.seller_id].filter(Boolean), actorId: context.userId });
      if (!gate.ok) return { ok: false, status: "failed", provider: provider.id, providerLabel: provider.label, message: gate.message };
    }

    if (deal.deal_type === 'auction') {
      const { createAuctionRelease } = await import('./auction-settlement.server');
      const { data: inspection } = await admin.from('deals').select('status,frozen,auto_release_at').eq('id', deal.id).single();
      const { auctionCompletionState } = await import('./auction-completion');
      if (!inspection || !auctionCompletionState(inspection, true, false, Date.now()).accept) throw new Error('Accept the auction lot during its inspection window.');
      const legs = await createAuctionRelease(admin, deal.id, context.userId);
      if (!provider.connected) {
        const { simulateProviderConfirm } = await import('./settlement.server');
        await simulateProviderConfirm(admin, notify, legs.map(l => l.id));
      }
      return { ok: true, status: provider.connected ? 'processing' : 'succeeded', provider: provider.id,
        providerLabel: provider.label, ...(legs[0] ? { transactionId: legs[0].id } : {}),
        message: 'Separate owner and organiser payouts submitted to the payment provider.' };
    }

    // F-02: one locked, idempotent call. A double click, a retry or a concurrent request (web, mobile API) gets the
    // release that already exists; the database allows only one open or paid whole-deal release (0054).
    const { createBuyerRelease } = await import("./money-guards.server");
    let tx: { id: string; status: string; replayed: boolean };
    try {
      tx = await createBuyerRelease(admin, {
        dealId: deal.id, ref: deal.ref, actorId: context.userId, ...(await releaseFigures(admin, deal)),
        provider: provider.id, note: provider.notice ?? null,
      });
    } catch (error: any) {
      // The database guard (0048) refuses a release that races a cancellation approval.
      if (/cancellation request/i.test(String(error?.message ?? "")))
        return { ok: false, status: "failed", provider: provider.id, providerLabel: provider.label, message: RELEASE_PAUSED_MESSAGE };
      if (/on hold by Insight/i.test(String(error?.message ?? "")))
        return { ok: false, status: "failed", provider: provider.id, providerLabel: provider.label, message: "This deal is on hold by Insight, so funds cannot be released now. Contact support." };
      if (/only be released while/i.test(String(error?.message ?? "")))
        return { ok: false, status: "failed", provider: provider.id, providerLabel: provider.label, message: "Funds can only be released while they are protected in escrow." };
      throw error;
    }
    if (tx.replayed)
      return {
        ok: true, status: tx.status, provider: provider.id, providerLabel: provider.label, transactionId: tx.id,
        message: "This release is already recorded — no second payout was created.",
      };

    await admin.from("deal_events").insert({
      deal_id: deal.id,
      actor_id: context.userId,
      title: "Buyer approved the release of funds",
      note: provider.notice,
    });
    await notify.notifyDealParties(admin, deal.id, {
      title: `Release approved for ${deal.ref}`,
      body: "The payout to the seller is processed by the payment provider (simulated in this demo).",
      kind: "payment",
    });
    if (provider.connected) {
      const staff = await notify.staffUserIds(admin);
      await notify.notifyUsers(admin, {
        dealId: deal.id,
        title: `Payout started — ${deal.ref}`,
        body: "The buyer approved a release. The payment provider will confirm the payout.",
        kind: "payment",
        recipients: staff,
      });
    } else if (tx?.id) {
      const { simulateProviderConfirm } = await import("@/lib/settlement.server");
      await simulateProviderConfirm(admin, notify, [tx.id]);
    }

    return {
      ok: true,
      status: provider.connected ? "processing" : "succeeded",
      provider: provider.id,
      providerLabel: provider.label,
      transactionId: tx?.id,
      message: provider.connected
        ? "Payout submitted to the provider."
        : "Payout confirmed by the payment provider (simulated). In this demo no real money moves.",
    };
  });

/** Insight team settles a recorded payment: success or clearly explained failure. */
export const settleTransaction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (input: {
      transactionId: string;
      outcome: "succeeded" | "failed";
      providerRef?: string | null;
      reason?: string | null;
    }) =>
      z
        .object({
          transactionId: z.string().uuid(),
          outcome: z.enum(["succeeded", "failed"]),
          providerRef: z.string().max(120).nullable().optional(),
          reason: z.string().max(500).nullable().optional(),
        })
        .parse(input),
  )
  .handler(async ({ data, context }) => {
    const { requireStaffAccess } = await import("@/lib/staff-auth.server");
    await requireStaffAccess(context, "finance");
    const { admin, provider, notify } = await serverDeps();
    const { settleTransactionCore } = await import("@/lib/settlement.server");
    if (!provider.connected) {
      // Simulation: the simulated provider confirms money steps; staff can only simulate a decline of a pending funding.
      if (data.outcome === "succeeded")
        throw new Error("In this demo the simulated payment provider confirms payments automatically.");
      const { data: tx } = await admin.from("deal_transactions").select("kind, status").eq("id", data.transactionId).maybeSingle();
      if (!tx || tx.kind !== "funding" || !["pending", "processing"].includes(tx.status))
        throw new Error("Only a pending funding can be declined with the testing tool.");
    }
    // F-12: with a connected provider, one staff member can no longer mark a payout or refund as paid on their own:
    // the confirmation becomes a proposal that a second, independent admin approves (Finance › Operations & approvals).
    if (provider.connected && data.outcome === "succeeded") {
      const { data: tx } = await admin.from("deal_transactions").select("id, kind, deal_id, status").eq("id", data.transactionId).maybeSingle();
      if (tx && ["release", "refund"].includes(tx.kind) && ["pending", "processing"].includes(tx.status)) {
        const { proposeSettlement } = await import("@/lib/four-eyes-money.server");
        return proposeSettlement(admin, context.userId, tx, { providerRef: data.providerRef ?? null, reason: data.reason ?? null });
      }
    }
    return settleTransactionCore(admin, notify, { ...data, actorId: context.userId });
  });

/** Staff add an internal reconciliation note to a transaction (no money movement). */
export const addReconciliationNote = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { transactionId: string; note: string }) =>
    z.object({ transactionId: z.string().uuid(), note: z.string().trim().min(2).max(400) }).parse(input),
  )
  .handler(async ({ data, context }) => {
    const { requireStaffAccess } = await import("@/lib/staff-auth.server");
    const admin = await requireStaffAccess(context, "finance");
    const { data: tx } = await admin.from("deal_transactions").select("id, deal_id").eq("id", data.transactionId).maybeSingle();
    if (!tx) throw new Error("Transaction not found.");
    const { error } = await admin.from("deal_events").insert({
      deal_id: tx.deal_id,
      actor_id: context.userId,
      title: "Internal reconciliation note",
      note: `[internal] ${data.note}`,
    });
    if (error) throw error;
    return { ok: true };
  });

/** Every recorded money movement for a deal, for the Insight console. */
export const listDealTransactionsForStaff = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { dealId: string }) =>
    z.object({ dealId: z.string().uuid() }).parse(input),
  )
  .handler(async ({ data, context }): Promise<DealTransaction[]> => {
    const { requireStaffAccess } = await import("@/lib/staff-auth.server");
    const admin = await requireStaffAccess(context);
    const { data: rows, error } = await admin
      .from("deal_transactions")
      .select("*")
      .eq("deal_id", data.dealId)
      .order("created_at", { ascending: false });
    if (error) throw error;
    return (rows ?? []).map(mapTransaction);
  });

export const getPaymentProviderStatus = createServerFn({ method: "GET" }).handler(async () => {
  const { getPaymentProvider } = await import("@/lib/payment-provider.server");
  const provider = getPaymentProvider();
  return { id: provider.id, label: provider.label, connected: provider.connected };
});
