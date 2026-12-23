import { disputeSplit, fundingLedger, releaseLedger, type FeeBreakdown, type PayInQuote } from "@/lib/fees";
import { formatMoney, roundMoney } from "@/lib/money";
import { TEST_CARD_REF_PREFIX } from "@/lib/test-card";

export async function lockedPricing(admin: any, dealId: string): Promise<{ breakdown: FeeBreakdown; payIn: PayInQuote } | null> {
  const { data: fund } = await admin
    .from("deal_transactions")
    .select("fx_quote_id")
    .eq("deal_id", dealId)
    .eq("kind", "funding")
    .eq("status", "succeeded")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!fund?.fx_quote_id) return null;
  const { data: q } = await admin.from("fx_quotes").select("breakdown").eq("id", fund.fx_quote_id).maybeSingle();
  return q?.breakdown?.breakdown ? q.breakdown : null;
}

/**
 * Tax invoice for one funding, from the locked quote numbers: one per deal for whole-deal funding, one per
 * milestone for per-milestone funding. A repeat confirmation never issues a second invoice.
 */
export async function issueFundingInvoice(admin: any, dealId: string, milestoneId: string | null, b: FeeBreakdown, payIn: PayInQuote) {
  const lines = [
    { party: "buyer", fee: payIn.insightFee, vat_rate: b.buyerVatRate, vat: payIn.vatPayable, currency: payIn.payCurrency },
    { party: "supplier", fee: b.sellerShare, vat_rate: b.sellerVatRate, vat: b.sellerVat, currency: b.currency },
  ].filter((l) => l.fee > 0);
  const first = lines[0];
  if (!first) return;
  const { error } = await admin.from("tax_invoices").insert({
    deal_id: dealId,
    milestone_id: milestoneId,
    fee: first.fee,
    vat_rate: first.vat_rate,
    vat: first.vat,
    total: roundMoney(first.fee + first.vat, first.currency),
    currency: first.currency,
    lines,
  });
  if (error && String(error.code) !== "23505") throw error;
}

/** Closed deal statuses: no more money moves on the whole deal. */
const CLOSED_DEAL = ["released", "completed", "refunded", "partially_refunded", "cancelled", "rejected"];
const OPEN_TX = ["pending", "processing"];

/** Missing column or relation: the migration that adds credit notes (0046) is not applied yet. */
function schemaMissing(error: any) {
  const code = String(error?.code ?? "");
  return code === "42703" || code === "42P01" || code === "PGRST204" || code === "PGRST205" || /credit_note_of/.test(String(error?.message ?? ""));
}

/**
 * Credit notes (negative tax invoices linked to the original) for every fee share invoiced but not kept: a dispute
 * decision that pro-rates the supplier share, a full refund with no release, or a refunded fee. Runs after each
 * confirmed settlement and is a no-op until the deal (or the milestone) is final. Numbers name the original,
 * e.g. INV-1007-R-CN1; a repeat run finds nothing due, and the unique number stops a concurrent duplicate.
 * Never fails the settlement: the money has already moved; R4 flags any invoice/ledger difference.
 */
export async function issueDueCreditNotes(admin: any, dealId: string) {
  try {
    const { data: invoices, error: invError } = await admin.from("tax_invoices")
      .select("id,invoice_number,fee,vat_rate,vat,total,currency,issued_at,milestone_id,lines,credit_note_of").eq("deal_id", dealId);
    if (invError) {
      if (schemaMissing(invError)) { console.warn(`[credit-notes] migration 0046_fee_credit_notes is not applied; no credit note for deal ${dealId}`); return []; }
      throw invError;
    }
    if (!invoices?.length) return [];
    const [{ data: deal, error: dErr }, { data: txs, error: tErr }, { data: ledger, error: lErr }, { data: milestones, error: mErr }] = await Promise.all([
      admin.from("deals").select("id,status").eq("id", dealId).maybeSingle(),
      admin.from("deal_transactions").select("id,kind,status,milestone_id,idempotency_key,release_part").eq("deal_id", dealId),
      admin.from("ledger_entries").select("account,debit,credit,currency,transaction_id").eq("deal_id", dealId).in("account", ["insight_fee_revenue", "vat_payable"]),
      admin.from("deal_milestones").select("id,status").eq("deal_id", dealId),
    ]);
    for (const e of [dErr, tErr, lErr, mErr]) if (e) throw e;
    if (!deal) return [];
    const all = (txs ?? []) as any[];
    const isFinal = (milestoneId: string | null) => milestoneId == null
      ? CLOSED_DEAL.includes(deal.status) && !all.some((t) => OPEN_TX.includes(t.status))
      : ["released", "refunded"].includes((milestones ?? []).find((m: any) => m.id === milestoneId)?.status) && !all.some((t) => t.milestone_id === milestoneId && OPEN_TX.includes(t.status));
    const { creditNotesDue } = await import("@/lib/fee-invoice");
    const due = creditNotesDue({ invoices, ledger: ledger ?? [], transactions: all, isFinal });
    for (const n of due) {
      const { error } = await admin.from("tax_invoices").insert({
        deal_id: dealId, milestone_id: n.milestoneId, invoice_number: n.number, credit_note_of: n.originalId,
        fee: n.fee, vat_rate: n.vatRate, vat: n.vat, total: n.total, currency: n.currency,
        lines: [{ party: n.party, fee: n.fee, vat_rate: n.vatRate, vat: n.vat, currency: n.currency, credit_note_of: n.originalNumber, reason: n.reason }],
      });
      if (error && String(error.code) !== "23505") {
        if (schemaMissing(error)) { console.warn(`[credit-notes] migration 0046_fee_credit_notes is not applied; credit note ${n.number} not issued`); return []; }
        throw error;
      }
      if (!error) await admin.from("deal_events").insert({
        deal_id: dealId, actor_id: null,
        title: `Credit note ${n.number} issued for invoice ${n.originalNumber}`,
        note: `${n.party === "buyer" ? "Paying party" : "Receiving party"} · fee ${formatMoney(n.fee, n.currency)} · VAT ${formatMoney(n.vat, n.currency)} · total ${formatMoney(n.total, n.currency)}`,
      });
    }
    return due;
  } catch (e) {
    console.error(`[credit-notes] deal ${dealId}: ${e instanceof Error ? e.message : String(e)}`);
    return [];
  }
}

/** A fee refund (policy "refunded" or Insight's failure to perform): its idempotency key carries -FEEREFUND-. */
export function isFeeRefund(tx: { kind: string; idempotency_key?: string | null }) {
  return tx.kind === "refund" && String(tx.idempotency_key ?? "").includes("-FEEREFUND-");
}

/** Ledger rows (balanced per currency) and the tax invoice, from the same locked quote numbers. */
async function writeLedgerAndInvoice(admin: any, tx: any, ref: string) {
  const pricing = tx.kind === "refund" ? null : await lockedPricing(admin, tx.deal_id);
  let rows: { account: string; debit: number; credit: number; currency: string }[];
  if (isFeeRefund(tx)) {
    // The Insight fee and its VAT go back to the buyer in the pay-in currency they were collected in.
    const { feeRefundLedger } = await import("@/lib/fees");
    rows = feeRefundLedger(Number(tx.fee), roundMoney(Number(tx.amount) - Number(tx.fee), tx.currency), tx.currency);
  } else if (tx.kind === "funding" && pricing) {
    rows = fundingLedger(pricing.breakdown, pricing.payIn);
    await issueFundingInvoice(admin, tx.deal_id, null, pricing.breakdown, pricing.payIn);
  } else if (tx.kind === "release" && pricing) {
    const b = pricing.breakdown;
    // C09-D15: never infer gross from amount: newly created dispute payouts already contain net.
    const decisionKey = /-RELEASE-([0-9a-f]{8})$/.exec(String(tx.idempotency_key ?? ""));
    if (tx.release_part === "dispute" || decisionKey) {
      const { data: decisions, error } = await admin.from("disputes").select("id, buyer_percent, outcome")
        .eq("deal_id", tx.deal_id).is("milestone_id", null).eq("status", "resolved");
      if (error) throw error;
      const decisionPrefix = decisionKey?.[1];
      const decision = decisions?.find((d: any) => decisionPrefix && String(d.id).startsWith(decisionPrefix));
      if (!decision) throw new Error("The locked dispute decision is missing.");
      const pct = decision.outcome === "full_release" ? 0 : decision.outcome === "full_refund" ? 100 : Number(decision.buyer_percent);
      const p = disputeSplit(b, pct);
      await admin.from("deal_transactions").update({ amount: p.supplierNet, fee: p.sellerShare, currency: b.currency }).eq("id", tx.id);
      rows = p.ledger;
    } else {
      // The supplier receives the deal amount less its fee share and VAT; keep the record consistent.
      await admin.from("deal_transactions").update({ amount: b.supplierNet, fee: b.sellerShare, currency: b.currency }).eq("id", tx.id);
      rows = releaseLedger(b);
    }
  } else {
    const amt = Number(tx.amount);
    rows = [
      { account: "escrow_held", debit: amt, credit: 0, currency: tx.currency },
      { account: tx.kind === "release" ? "supplier_payable" : "buyer_refund_payable", debit: 0, credit: amt, currency: tx.currency },
    ];
  }
  // F-02: one posting per transaction; a repeated settlement never credits the ledger twice.
  const { postLedgerOnce } = await import("@/lib/money-guards.server");
  await postLedgerOnce(admin, rows.map((r) => ({ ...r, deal_id: tx.deal_id, transaction_id: tx.id, reference: ref })));
}

export const SIMULATED_CONFIRMATION = "Confirmed by the payment provider (simulated)";
export const TEST_CARD_CONFIRMATION = "Card payment confirmed by the payment provider (test mode). No real money moves.";

type SettleInput = {
  transactionId: string;
  outcome: "succeeded" | "failed";
  providerRef?: string | null | undefined;
  reason?: string | null | undefined;
  actorId: string | null;
  /** Set only for a sandbox card payment that the server verified at the provider: labelled "test mode", not "simulated". */
  testCard?: boolean | undefined;
};

/** The one settlement path: used by staff (connected provider) and by the simulated provider. */
export async function settleTransactionCore(admin: any, notify: any, data: SettleInput) {
  const { data: tx, error: txError } = await admin
    .from("deal_transactions")
    .select("*")
    .eq("id", data.transactionId)
    .maybeSingle();
  if (txError) throw txError;
  if (!tx) throw new Error("Transaction not found.");
  if (!["pending", "processing"].includes(tx.status))
    return { ok: true, status: tx.status, dealStatus: null as string | null };
  if (data.outcome === "failed" && !data.reason)
    throw new Error("A failure needs a reason so both parties understand what happened.");
  // AML: a payout cannot be confirmed while the deal's parties (or the split beneficiary) are on hold. The database
  // guard (0051) refuses the same change; this gives a clear message first.
  if (data.outcome === "succeeded" && tx.kind === "release") {
    const { amlMoneyGate } = await import("./aml.server");
    const { data: d } = await admin.from("deals").select("buyer_id, seller_id").eq("id", tx.deal_id).maybeSingle();
    let beneficiary: string | null = null;
    if (tx.payout_split_id) beneficiary = (await admin.from("deal_payout_splits").select("beneficiary_id").eq("id", tx.payout_split_id).maybeSingle()).data?.beneficiary_id ?? null;
    const gate = await amlMoneyGate(admin, { userIds: [d?.buyer_id, d?.seller_id, beneficiary], step: "payout" });
    if (!gate.ok) throw new Error(gate.message);
  }

  let auctionDeal: any = null;
  let auctionAccount: string | null = null;
  if (tx.payout_split_id || tx.auction_dispute_id) {
    const { data: auction, error: auctionError } = await admin.from('deals').select('*').eq('id', tx.deal_id).maybeSingle();
    if (auctionError) throw auctionError;
    if (!auction || auction.deal_type !== 'auction') throw new Error('Auction transaction requires an auction deal.');
    const pricing = await lockedPricing(admin, tx.deal_id);
    if (!pricing) throw new Error('Auction funding pricing is missing.');
    const { validateAuctionLeg } = await import('./auction-settlement.server');
    auctionAccount = await validateAuctionLeg(admin, tx, auction, pricing.breakdown);
    auctionDeal = auction;
  }

  const { data: updated, error } = await admin
    .from("deal_transactions")
    .update({
      status: data.outcome,
      provider_ref: data.providerRef ?? tx.provider_ref,
      error_message: data.outcome === "failed" ? data.reason : null,
      note: data.outcome === "succeeded" ? (data.reason ?? tx.note) : tx.note,
    })
    .eq("id", tx.id)
    .in("status", ["pending", "processing"])
    .select("id");
  if (error) throw error;
  if (!updated?.length) return { ok: true, status: data.outcome, dealStatus: null };

  const { data: deal } = await admin
    .from("deals")
    .select("id, ref, status")
    .eq("id", tx.deal_id)
    .maybeSingle();

  // F-11: a payment confirmed on a deal that was cancelled (or otherwise closed) meanwhile must not reopen the deal.
  // The money is recorded (ledger below) and Insight is asked to review the refund; the deal status stays as it is.
  const { CLOSED_FOR_FUNDING } = await import("@/lib/money-guards.server");
  const fundingOnClosedDeal = data.outcome === "succeeded" && tx.kind === "funding" && !!deal && CLOSED_FOR_FUNDING.includes(deal.status);

  const ref = data.providerRef ?? tx.id;
  let newStatus: string | null = null;
  let milestoneHandled = false;
  if (data.outcome === "succeeded" && (tx.milestone_id || tx.release_part === "retention")) {
    const { settleMilestoneTx } = await import("@/lib/milestones.server");
    milestoneHandled = await settleMilestoneTx(admin, tx, ref);
  }
  if (data.outcome === 'succeeded' && auctionDeal && auctionAccount) {
    const { settleAuctionLeg } = await import('./auction-settlement.server');
    newStatus = await settleAuctionLeg(admin, tx, auctionDeal, auctionAccount, ref);
    milestoneHandled = true;
  }
  if (data.outcome === "succeeded" && !milestoneHandled) {
    if (tx.kind === "funding") newStatus = "held";
    if (tx.kind === "release") newStatus = "released";
    if (tx.kind === "refund") newStatus = "refunded";
  }
  // A staff decision may already have set the final outcome (e.g. a partial refund); do not overwrite it.
  const finalStatuses = ["released", "refunded", "partially_refunded"];
  // F-11 / QA R4-Lb2: a confirmed payment on a deal that was closed meanwhile is recorded and sent to a refund review; the
  // deal is never revived. Used when the deal was already closed when read, and when the guarded update below finds it so.
  const closedDealFunding = async (status: string) => {
    await writeLedgerAndInvoice(admin, tx, ref);
    await admin.from("deal_events").insert({
      deal_id: tx.deal_id, actor_id: null,
      title: "Payment confirmed after the deal was closed — refund review needed",
      note: `Deal status ${status}; the payment was recorded and must be refunded through Insight's review.`,
    });
    await notify.notifyUsers(admin, {
      dealId: tx.deal_id, title: `Refund review needed — ${deal?.ref ?? ""}`.trim(), kind: "payment",
      body: `A payment was confirmed on a deal that is ${status}. Review and refund it.`,
      recipients: await notify.staffUserIds(admin),
    });
    return { ok: true, status: data.outcome, dealStatus: status as string | null };
  };
  if (fundingOnClosedDeal && deal) return closedDealFunding(deal.status);
  let dealStatusDone = false;
  if (newStatus === "held" && deal) {
    // The deal moves out of pending_funding only from pending_funding (conditioned on that status in the database).
    const { markMilestonesFunded } = await import("@/lib/milestones.server");
    const milestones = await markMilestonesFunded(admin, deal.id);
    if (milestones === "funded") {
      await writeLedgerAndInvoice(admin, tx, ref);
      newStatus = "in_progress";
    } else {
      let moved: { id: string }[] = [];
      if (milestones === "none") {
        const { data: rows } = await admin.from("deals").update({ status: "held" }).eq("id", deal.id).eq("status", "pending_funding").select("id");
        moved = (rows ?? []) as { id: string }[];
      }
      if (!moved.length) {
        const { data: now } = await admin.from("deals").select("status").eq("id", deal.id).maybeSingle();
        const current = String(now?.status ?? deal.status);
        if (CLOSED_FOR_FUNDING.includes(current)) return closedDealFunding(current);
      }
      dealStatusDone = true;
    }
  }
  // Closed deals keep their status: a refund on a cancelled deal does not turn it into "refunded" (terminal statuses, 0054).
  const keepStatus = [...finalStatuses, "cancelled", "rejected", "completed"];
  if (!auctionDeal && !dealStatusDone && newStatus && newStatus !== "in_progress" && newStatus !== "held" && deal && !(tx.kind !== "funding" && keepStatus.includes(deal.status))) {
    await admin
      .from("deals")
      .update({
        status: newStatus,
        ...(newStatus === "released" ? { released_at: new Date().toISOString() } : {}),
      })
      .eq("id", deal.id);
  }
  if (!auctionDeal && newStatus && newStatus !== "in_progress" && deal) {
    await writeLedgerAndInvoice(admin, tx, ref);
  }
  // Fee kept lower than invoiced (dispute decision, full refund, refunded fee): issue the credit notes.
  if (data.outcome === "succeeded" && !auctionDeal && deal && tx.kind !== "funding") await issueDueCreditNotes(admin, tx.deal_id);

  const kindLabel =
    tx.release_part === "retention" ? "Retention payout" : tx.milestone_id ? (tx.kind === "release" ? "Milestone payout" : "Milestone refund")
      : tx.kind === "funding" ? "Funding" : tx.kind === "release" ? "Payout" : "Refund";
  const simulated = data.actorId === null && data.outcome === "succeeded";
  const label = simulated
    ? (data.testCard ? `${tx.kind === "funding" ? (tx.milestone_id ? "Milestone funding" : "Funding") : kindLabel} confirmed by the payment provider (test mode)` : SIMULATED_CONFIRMATION)
    : data.outcome === "succeeded"
      ? `${kindLabel} confirmed by the payment provider`
      : `${kindLabel} failed`;

  await admin.from("deal_events").insert({
    deal_id: tx.deal_id,
    actor_id: data.actorId,
    title: label,
    note: simulated ? `${kindLabel} · ${data.providerRef ?? ""}`.trim() : (data.reason ?? data.providerRef ?? null),
  });
  await notify.notifyDealParties(admin, tx.deal_id, {
    title: `${label} — ${deal?.ref ?? ""}`.trim(),
    body: simulated ? kindLabel : (data.reason ?? null),
    kind: "payment",
  });
  return { ok: true, status: data.outcome, dealStatus: newStatus };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Simulated provider: confirms money steps automatically (no staff action). No-op when a real provider is connected. */
export async function simulateProviderConfirm(admin: any, notify: any, transactionIds: string[], delayMs = 1500) {
  const { getPaymentProvider } = await import("@/lib/payment-provider.server");
  if (getPaymentProvider().connected || transactionIds.length === 0) return 0;
  if (delayMs > 0) await sleep(delayMs);
  let n = 0;
  // Funding first, then refunds/releases, in creation order.
  const { data: txs } = await admin
    .from("deal_transactions")
    .select("id, kind, deal_id, created_at")
    .in("id", transactionIds)
    .in("status", ["pending", "processing"])
    .order("created_at");
  // Payouts of deals with a party on AML hold stay processing (confirmed after a four-eyes decision lifts the hold).
  const releaseDeals: string[] = ((txs ?? []) as { kind: string; deal_id: string }[]).filter((t) => t.kind === "release").map((t) => String(t.deal_id));
  const { heldDealIds } = await import("./aml.server");
  // If the hold check itself fails, no payout is confirmed this round (fail closed); they stay processing for the sweep.
  const held = releaseDeals.length ? await heldDealIds(admin, [...new Set(releaseDeals)]).catch(() => new Set(releaseDeals)) : new Set<string>();
  for (const t of txs ?? []) {
    if (t.kind === "release" && held.has(String(t.deal_id))) continue;
    // One failing confirmation (e.g. a payout refused by the AML database guard) must not stop the others; it stays
    // processing and the sweep retries it.
    try {
      await settleTransactionCore(admin, notify, {
        transactionId: t.id,
        outcome: "succeeded",
        providerRef: `SIM-${String(t.id).replace(/-/g, "").slice(0, 8).toUpperCase()}`,
        reason: SIMULATED_CONFIRMATION,
        actorId: null,
      });
      n += 1;
    } catch (e) {
      console.error("simulated confirmation failed", t.id, e instanceof Error ? e.message : "error");
    }
  }
  return n;
}

/**
 * A sandbox card payment verified server-side at the provider confirms its funding here (not through the simulation),
 * with a neutral reference and a "test mode" label. Same settlement path, ledger and invoice as every other funding.
 */
export async function confirmVerifiedTestPayment(admin: any, notify: any, transactionIds: string[]) {
  let n = 0;
  for (const id of transactionIds) {
    await settleTransactionCore(admin, notify, {
      transactionId: id,
      outcome: "succeeded",
      providerRef: `${TEST_CARD_REF_PREFIX}${String(id).replace(/-/g, "").slice(0, 8).toUpperCase()}`,
      reason: TEST_CARD_CONFIRMATION,
      actorId: null,
      testCard: true,
    });
    n += 1;
  }
  return n;
}

/**
 * Sweeps simulated transactions left processing (e.g. created by the auto-release job).
 * A funding row that belongs to a sandbox card payment (a provider payment exists for its quote or its id) is skipped:
 * the card payment's own retry confirms it with test-mode labels, never as "simulated".
 */
export async function sweepSimulatedTransactions(admin: any, notify: any) {
  const { data } = await admin
    .from("deal_transactions")
    .select("id, kind, fx_quote_id, deal_id")
    .eq("provider", "manual")
    .in("status", ["pending", "processing"])
    .lt("created_at", new Date(Date.now() - 10_000).toISOString())
    .order("created_at")
    .limit(200);
  // Payouts held by an AML review are left out before taking this round's 20, so they cannot starve the sweep.
  const all = (data ?? []) as { id: string; kind: string; fx_quote_id: string | null; deal_id: string }[];
  const { heldDealIds } = await import("./aml.server");
  const releaseIds = [...new Set(all.filter((r) => r.kind === "release").map((r) => r.deal_id))];
  const heldReleases = releaseIds.length ? await heldDealIds(admin, releaseIds).catch(() => new Set(releaseIds)) : new Set<string>();
  const rows = all.filter((r) => !(r.kind === "release" && heldReleases.has(r.deal_id))).slice(0, 20);
  const funding = rows.filter((r) => r.kind === "funding");
  let card = new Set<string>();
  if (funding.length) {
    const quoteIds = funding.map((r) => r.fx_quote_id).filter((q): q is string => !!q);
    const [byQuote, byTx] = await Promise.all([
      quoteIds.length ? admin.from("provider_payments").select("fx_quote_id").in("fx_quote_id", quoteIds) : { data: [], error: null },
      admin.from("provider_payments").select("transaction_id").in("transaction_id", funding.map((r) => r.id)),
    ]);
    // If the check cannot be made, confirm no funding rows this round rather than risk a wrong label.
    if (byQuote.error || byTx.error) card = new Set(funding.map((r) => r.id));
    else {
      const quotes = new Set((byQuote.data ?? []).map((p: any) => p.fx_quote_id));
      const txs = new Set((byTx.data ?? []).map((p: any) => p.transaction_id));
      card = new Set(funding.filter((r) => (r.fx_quote_id && quotes.has(r.fx_quote_id)) || txs.has(r.id)).map((r) => r.id));
    }
  }
  return simulateProviderConfirm(admin, notify, rows.filter((r) => !card.has(r.id)).map((r) => r.id), 0);
}
