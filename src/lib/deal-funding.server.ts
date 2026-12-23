/**
 * Deal funding (server only). One function funds a deal for the simulated provider and, after server-side
 * verification of the provider payment, for a connected sandbox card provider. Money rules are unchanged.
 */
import type { PaymentResult } from "@/lib/payments.functions";

export async function loadDealForParty(context: { supabase: any; userId: string }, dealId: string) {
  const { data, error } = await context.supabase
    .from("deals")
    .select("id, ref, amount, currency, status, buyer_id, seller_id, fee_override_percent, fee_override_flat, fee_payer, terms_version, deal_type, auction_lot_id, funding_mode, frozen, payment_deadline_at")
    .eq("id", dealId)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("This deal is not available for your account.");
  if (data.buyer_id !== context.userId && data.seller_id !== context.userId)
    throw new Error("You are not a party to this deal.");
  return data;
}

export async function serverDeps() {
  const [{ supabaseAdmin }, { getPaymentProvider }, notify] = await Promise.all([
    import("@/integrations/supabase/client.server"),
    import("@/lib/payment-provider.server"),
    import("@/lib/notify.server"),
  ]);
  return { admin: supabaseAdmin as any, provider: getPaymentProvider(), notify };
}

export type Deps = Awaited<ReturnType<typeof serverDeps>>;

/** Set only by the server after a provider payment was verified (see src/lib/finance/moyasar*.ts). */
export type FundingOpts = { providerVerified?: boolean | undefined; paymentCreatedAt?: string | undefined };

/** Neutral wording for a verified sandbox card payment (no provider name, D-68; not "simulated"). */
const TEST_CARD_NOTICE = "Card payment in test mode, verified with the payment provider. No real money moves.";

/**
 * The time at which a funding quote must still be valid. Normally now. For a provider payment the server verified,
 * it is the provider's own creation time of that payment: a buyer who paid before the quote expired is not refused
 * because the confirmation arrived later. A missing, unreadable or future time falls back to now.
 */
export function quoteCheckTime(opts: FundingOpts, now = Date.now()): number {
  if (!opts.providerVerified || !opts.paymentCreatedAt) return now;
  const t = Date.parse(opts.paymentCreatedAt);
  return Number.isFinite(t) && t <= now ? t : now;
}

/**
 * A verified card payment whose earlier apply stopped after its funding row was created (still `processing`) is
 * confirmed now, for the same quote only, instead of being left for the simulation sweep.
 */
async function finishInterruptedTestPayment(existing: { id: string; status: string; fx_quote_id?: string | null }, quoteId: string | undefined,
  opts: FundingOpts, { admin, notify }: Pick<Deps, "admin" | "notify">): Promise<boolean> {
  if (!opts.providerVerified || existing.status !== "processing" || !quoteId || existing.fx_quote_id !== quoteId) return false;
  const { confirmVerifiedTestPayment } = await import("@/lib/settlement.server");
  await confirmVerifiedTestPayment(admin, notify, [existing.id]);
  return true;
}

/**
 * Per-milestone funding (D-43): the buyer funds the next milestone from a live quote for that milestone.
 * Same rules as whole-deal funding: one live funding per milestone, the quote is claimed once, a repeat click
 * returns the funding already recorded, and the simulated provider confirms (or declines on request).
 */
async function fundNextMilestone(
  userId: string,
  deal: any,
  data: { quoteId?: string | undefined; simulateDecline?: boolean | undefined },
  { admin, provider, notify }: Deps,
  opts: FundingOpts = {},
): Promise<PaymentResult> {
  const notice = opts.providerVerified ? TEST_CARD_NOTICE : provider.notice;
  const fail = (message: string): PaymentResult => ({ ok: false, status: "failed", provider: provider.id, providerLabel: provider.label, message });
  const { data: full } = await admin.from("deals").select("*").eq("id", deal.id).single();
  const { milestoneFundingGuard } = await import("@/lib/deal-rules.server");
  const blocked = await milestoneFundingGuard(admin, full);
  if (blocked) return fail(blocked);
  if (!data.quoteId) return fail("Please request an exchange-rate quote before paying.");
  const { data: q } = await admin.from("fx_quotes").select("*").eq("id", data.quoteId).eq("deal_id", deal.id).maybeSingle();
  if (!q || new Date(q.expires_at).getTime() <= quoteCheckTime(opts) || q.used_at || !q.breakdown?.milestone || Number(q.breakdown.terms_version) !== Number(full.terms_version))
    return fail("Your exchange rate has expired. Please request a new quote.");
  const { nextUnfundedMilestone } = await import("@/lib/milestones.server");
  const next = await nextUnfundedMilestone(admin, deal.id);
  const m = next?.milestone;
  if (!m || m.id !== q.breakdown.milestone.id || Number(m.amount) !== Number(q.breakdown.milestone.amount))
    return fail("This quote is for a milestone that is no longer waiting for funding. Please request a new quote.");

  // A second click returns the funding already in progress for this milestone.
  const { data: existing } = await admin.from("deal_transactions").select("id, status, fx_quote_id").eq("milestone_id", m.id)
    .eq("kind", "funding").in("status", ["pending", "processing", "succeeded"]).limit(1).maybeSingle();
  if (existing && (await finishInterruptedTestPayment(existing, data.quoteId, opts, { admin, notify })))
    return { ok: true, status: "succeeded", provider: provider.id, providerLabel: provider.label, transactionId: existing.id,
      message: "This funding is already recorded — no second payment was created." };
  if (existing)
    return { ok: true, status: existing.status, provider: provider.id, providerLabel: provider.label, transactionId: existing.id,
      message: "This funding is already recorded — no second payment was created." };

  const { data: claimed } = await admin.from("fx_quotes").update({ used_at: new Date().toISOString() }).eq("id", q.id).is("used_at", null).select("id");
  if (!claimed?.length) return fail("This exchange-rate quote was already used. Please request a new quote.");
  const { count: failedAttempts } = await admin.from("deal_transactions").select("id", { count: "exact", head: true })
    .eq("milestone_id", m.id).eq("kind", "funding").in("status", ["failed", "cancelled"]);
  const attempt = String((failedAttempts ?? 0) + 1).padStart(3, "0");
  const { data: tx, error } = await admin.from("deal_transactions").insert({
    deal_id: deal.id, kind: "funding", milestone_id: m.id, amount: Number(q.total), fee: Number(q.fee), currency: q.target_currency,
    status: "processing", provider: provider.id, note: `${notice} · Payment method: ${q.breakdown?.method ?? "mada"}`, created_by: userId,
    idempotency_key: `${deal.ref}-M${m.seq}-PAYMENT-${attempt}`, fx_quote_id: q.id,
  }).select().maybeSingle();
  if (error) {
    if (String(error.code) === "23505")
      return { ok: true, status: "processing", provider: provider.id, providerLabel: provider.label, message: "This funding is already recorded — no second payment was created." };
    throw error;
  }
  await admin.from("deal_events").insert({ deal_id: deal.id, actor_id: userId, title: `Buyer started funding milestone ${m.seq}`, note: `${m.title} · ${notice}` });
  await notify.notifyDealParties(admin, deal.id, { title: `Milestone ${m.seq} funding started for ${deal.ref}`, body: notice, kind: "payment" });
  if (provider.connected) {
    const staff = await notify.staffUserIds(admin);
    await notify.notifyUsers(admin, { dealId: deal.id, title: `Milestone funding started — ${deal.ref}`, body: `The buyer started funding milestone ${m.seq}. The payment provider will confirm it.`, kind: "payment", recipients: staff });
    return { ok: true, status: "processing", provider: provider.id, providerLabel: provider.label, transactionId: tx?.id,
      message: "Payment submitted to the payment provider (simulated in this demo). Insight records the provider's confirmation." };
  }
  if (opts.providerVerified && tx?.id) {
    const { confirmVerifiedTestPayment } = await import("@/lib/settlement.server");
    await confirmVerifiedTestPayment(admin, notify, [tx.id]);
    return { ok: true, status: "succeeded", provider: provider.id, providerLabel: provider.label, transactionId: tx.id,
      message: `Milestone ${m.seq} card payment confirmed by the payment provider (test mode). No real money moves.` };
  }
  const { settleTransactionCore, simulateProviderConfirm } = await import("@/lib/settlement.server");
  if (data.simulateDecline && tx?.id) {
    await settleTransactionCore(admin, notify, {
      transactionId: tx.id, outcome: "failed", providerRef: `SIM-DECLINE-${String(tx.id).replace(/-/g, "").slice(0, 8).toUpperCase()}`,
      reason: "The payment provider declined the payment (simulated decline). No money moved; request a new quote to try again.", actorId: null,
    });
    return { ok: false, status: "failed", provider: provider.id, providerLabel: provider.label, transactionId: tx.id,
      message: "Payment declined by the payment provider (simulated). No money moved. Request a new quote to try again." };
  }
  if (tx?.id) await simulateProviderConfirm(admin, notify, [tx.id]);
  return { ok: true, status: "succeeded", provider: provider.id, providerLabel: provider.label, transactionId: tx?.id,
    message: `Milestone ${m.seq} funding confirmed by the payment provider (simulated). In this demo no real money moves.` };
}

export type FundingInput = { dealId: string; fee?: number | undefined; quoteId?: string | undefined; simulateDecline?: boolean | undefined };

/** Buyer funds the escrow. `providerVerified` is set only by the server after a provider payment was verified. */
export async function fundDealCore(context: { supabase: any; userId: string }, data: FundingInput, opts: FundingOpts = {}): Promise<PaymentResult> {
  const deal = await loadDealForParty(context, data.dealId);
  const { admin, provider, notify } = await serverDeps();
  const notice = opts.providerVerified ? TEST_CARD_NOTICE : provider.notice;
  // Account support restrictions must reject before consuming a funding quote.
  const { data: profile, error: profileError } = await admin.from('profiles').select('account_state').eq('id', context.userId).maybeSingle();
  if (profileError || !profile || profile.account_state !== 'active')
    return { ok: false, status: 'failed', provider: provider.id, providerLabel: provider.label, message: 'Your account cannot fund deals while suspended or restricted. Contact Insight support.' };
  if (deal.frozen)
    return { ok: false, status: 'failed', provider: provider.id, providerLabel: provider.label, message: 'This deal is frozen by Insight. Contact support.' };
  // Two-step: a buyer who turned extra protection on funds only from an aal2 session (not for a provider-verified card
  // payment, which the buyer already started from such a session).
  if (!opts.providerVerified) {
    const { customerMoneyStepUp } = await import('./mfa.server');
    const stepUp = await customerMoneyStepUp(admin, context as { userId: string; claims?: unknown }, 'funding', 0);
    if (stepUp) return { ok: false, status: 'failed', provider: provider.id, providerLabel: provider.label, message: stepUp };
  }
  // AML: no funding while a party has a screening match under review (parties never screened are screened now).
  {
    const { amlMoneyGate } = await import('./aml.server');
    const gate = await amlMoneyGate(admin, { userIds: [deal.buyer_id, deal.seller_id], step: 'funding', screenIfNever: [deal.buyer_id, deal.seller_id].filter(Boolean), actorId: context.userId });
    if (!gate.ok) return { ok: false, status: 'failed', provider: provider.id, providerLabel: provider.label, message: gate.message };
  }
  if (deal.status === 'pending_funding' && deal.payment_deadline_at && Date.parse(deal.payment_deadline_at) <= Date.now())
    return { ok: false, status: 'failed', provider: provider.id, providerLabel: provider.label, message: 'The payment deadline has ended. Contact Insight support.' };
  // T2: the demo provider can decline a payment on request; never available with a live provider.
  if (data.simulateDecline && (provider.connected || deal.deal_type === "auction"))
    return { ok: false, status: "failed", provider: provider.id, providerLabel: provider.label, message: "A simulated decline is only available in the demo." };

  if (deal.buyer_id !== context.userId)
    return {
      ok: false,
      status: "failed",
      provider: provider.id,
      providerLabel: provider.label,
      message: "Only the buyer can fund this deal.",
    };
  // A deal routed to a connected card provider is funded only after that provider's payment is verified server-side.
  if (!opts.providerVerified && data.quoteId) {
    const { externalCheckoutFor } = await import("@/lib/finance/moyasar.server");
    const external = await externalCheckoutFor(admin, deal.id, data.quoteId);
    if (external.required)
      return { ok: false, status: "failed", provider: provider.id, providerLabel: provider.label, checkout: "card_form", message: "Card payments for this deal are completed on the secure payment page." };
    if (external.blocked)
      return { ok: false, status: "failed", provider: provider.id, providerLabel: provider.label, message: "This payment method is temporarily unavailable. Please contact Insight support." };
  }
  if (deal.funding_mode === "per_milestone" && deal.deal_type !== "auction")
    return fundNextMilestone(context.userId, deal, data, { admin, provider, notify }, opts);
  if (deal.status !== "pending_funding")
    return {
      ok: false,
      status: "failed",
      provider: provider.id,
      providerLabel: provider.label,
      message: `This deal is already at the “${String(deal.status).replace("_", " ")}” stage, so it cannot be funded again.`,
    };

  // Idempotency: a second click returns the funding already in progress.
  const { data: existing } = await admin
    .from("deal_transactions")
    .select("id, status, fx_quote_id")
    .eq("deal_id", deal.id)
    .eq("kind", "funding")
    .in("status", ["pending", "processing", "succeeded"])
    .limit(1)
    .maybeSingle();
  if (existing && (await finishInterruptedTestPayment(existing, data.quoteId, opts, { admin, notify })))
    return { ok: true, status: "succeeded", provider: provider.id, providerLabel: provider.label, transactionId: existing.id,
      message: "This funding is already recorded — no second payment was created." };
  if (existing)
    return {
      ok: true,
      status: existing.status,
      provider: provider.id,
      providerLabel: provider.label,
      transactionId: existing.id,
      message: "This funding is already recorded — no second payment was created.",
    };

  // Terms and payout-account rules are enforced here, not only in the screen.
  const { fundingGuard } = await import("@/lib/deal-rules.server");
  const blocked = await fundingGuard(admin, deal.id);
  if (blocked)
    return { ok: false, status: "failed", provider: provider.id, providerLabel: provider.label, message: blocked };

  // Every funding uses a live, unexpired quote (SAR deals at rate 1) so all numbers match.
  let quote: any = null;
  {
    if (!data.quoteId)
      return {
        ok: false,
        status: "failed",
        provider: provider.id,
        providerLabel: provider.label,
        message: "Please request an exchange-rate quote before paying.",
      };
    const { data: q } = await admin
      .from("fx_quotes")
      .select("*")
      .eq("id", data.quoteId)
      .eq("deal_id", deal.id)
      .maybeSingle();
    if (!q || new Date(q.expires_at).getTime() <= quoteCheckTime(opts) || q.used_at || !q.breakdown || Number(q.breakdown.terms_version) !== Number(deal.terms_version))
      return {
        ok: false,
        status: "failed",
        provider: provider.id,
        providerLabel: provider.label,
        message: "Your exchange rate has expired. Please request a new quote.",
      };
    quote = q;
  }

  if (deal.deal_type === 'auction') {
    const { data: transactionId, error: reserveError } = await admin.rpc('reserve_auction_funding', {
      _deal: deal.id, _buyer: context.userId, _quote: quote.id, _provider: provider.id, _note: notice,
    });
    if (reserveError) throw reserveError;
    if (!transactionId) throw new Error('Auction payment was not reserved.');
    await notify.notifyDealParties(admin, deal.id, { title: `Funding started for ${deal.ref}`, body: notice, kind: 'payment' });
    if (opts.providerVerified) {
      const { confirmVerifiedTestPayment } = await import('@/lib/settlement.server');
      await confirmVerifiedTestPayment(admin, notify, [transactionId]);
      return { ok: true, status: 'succeeded', provider: provider.id, providerLabel: provider.label, transactionId,
        message: 'Card payment confirmed by the payment provider (test mode). Paying accepts the lot terms; no real money moves.' };
    }
    if (!provider.connected) {
      const { simulateProviderConfirm } = await import('@/lib/settlement.server');
      await simulateProviderConfirm(admin, notify, [transactionId]);
    }
    return { ok: true, status: provider.connected ? 'processing' : 'succeeded', provider: provider.id, providerLabel: provider.label, transactionId,
      message: provider.connected ? 'Payment submitted. Paying accepts the lot terms.' : 'Payment confirmed (simulated). Paying accepts the lot terms; no real money moves.' };
  }

  // Claim the quote atomically so one quote can never fund two payments.
  if (quote) {
    const { data: claimed } = await admin
      .from("fx_quotes")
      .update({ used_at: new Date().toISOString() })
      .eq("id", quote.id)
      .is("used_at", null)
      .select("id");
    if (!claimed?.length)
      return {
        ok: false,
        status: "failed",
        provider: provider.id,
        providerLabel: provider.label,
        message: "This exchange-rate quote was already used. Please request a new quote.",
      };
  }
  // A new attempt number after failed/cancelled attempts; repeat clicks reuse the same key.
  const { count: failedAttempts } = await admin
    .from("deal_transactions")
    .select("id", { count: "exact", head: true })
    .eq("deal_id", deal.id)
    .eq("kind", "funding")
    .in("status", ["failed", "cancelled"]);
  const attempt = String((failedAttempts ?? 0) + 1).padStart(3, "0");

  const status = "processing";
  const { data: tx, error } = await admin
    .from("deal_transactions")
    .insert({
      deal_id: deal.id,
      kind: "funding",
      amount: Number(quote.total),
      fee: Number(quote.fee),
      currency: quote.target_currency,
      status,
      provider: provider.id,
      note: `${notice} · Payment method: ${quote?.breakdown?.method ?? "mada"}`,
      created_by: context.userId,
      idempotency_key: `${deal.ref}-PAYMENT-${attempt}`,
      fx_quote_id: quote?.id ?? null,
    })
    .select()
    .maybeSingle();
  if (error) {
    if (String(error.code) === "23505")
      return {
        ok: true,
        status,
        provider: provider.id,
        providerLabel: provider.label,
        message: "This funding is already recorded — no second payment was created.",
      };
    throw error;
  }

  await admin.from("deal_events").insert({
    deal_id: deal.id,
    actor_id: context.userId,
    title: "Buyer started funding the escrow",
    note: `${notice} · Payment method: ${quote?.breakdown?.method ?? "mada"}`,
  });
  await notify.notifyDealParties(admin, deal.id, {
    title: `Funding started for ${deal.ref}`,
    body: notice,
    kind: "payment",
  });
  if (opts.providerVerified && tx?.id) {
    const { confirmVerifiedTestPayment } = await import("@/lib/settlement.server");
    await confirmVerifiedTestPayment(admin, notify, [tx.id]);
    return { ok: true, status: "succeeded", provider: provider.id, providerLabel: provider.label, transactionId: tx.id,
      message: "Card payment confirmed by the payment provider (test mode). No real money moves." };
  }
  if (provider.connected) {
    const staff = await notify.staffUserIds(admin);
    await notify.notifyUsers(admin, {
      dealId: deal.id,
      title: `Funding started — ${deal.ref}`,
      body: "A buyer started funding this deal. The payment provider will confirm it.",
      kind: "payment",
      recipients: staff,
    });
  } else if (tx?.id && data.simulateDecline) {
    const { settleTransactionCore } = await import("@/lib/settlement.server");
    await settleTransactionCore(admin, notify, {
      transactionId: tx.id,
      outcome: "failed",
      providerRef: `SIM-DECLINE-${String(tx.id).replace(/-/g, "").slice(0, 8).toUpperCase()}`,
      reason: "The payment provider declined the payment (simulated decline). No money moved; request a new quote to try again.",
      actorId: null,
    });
    return {
      ok: false,
      status: "failed",
      provider: provider.id,
      providerLabel: provider.label,
      transactionId: tx.id,
      message: "Payment declined by the payment provider (simulated). No money moved. Request a new quote to try again.",
    };
  } else if (tx?.id) {
    const { simulateProviderConfirm } = await import("@/lib/settlement.server");
    await simulateProviderConfirm(admin, notify, [tx.id]);
  }

  return {
    ok: true,
    status: provider.connected ? status : "succeeded",
    provider: provider.id,
    providerLabel: provider.label,
    transactionId: tx?.id,
    message: provider.connected
      ? "Payment submitted to the payment provider (simulated in this demo). Insight records the provider's confirmation."
      : "Payment confirmed by the payment provider (simulated). In this demo no real money moves.",
  };
}
