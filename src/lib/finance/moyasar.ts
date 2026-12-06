/**
 * Moyasar — TEST MODE ONLY (sandbox). Pure, browser-safe rules; no secrets and no network here.
 * Source: docs.moyasar.com (payment form, fetch payment, webhook reference). Live keys are never accepted.
 */
export const MOYASAR_CODE = 'moyasar';
export const MOYASAR_API = 'https://api.moyasar.com/v1';
export const TEST_KEYS_ONLY = 'Only Moyasar test keys (pk_test_ / sk_test_) are accepted. Live keys are refused.';

const clean = (k: unknown) => (typeof k === 'string' ? k.trim() : '');
export const isTestPublishable = (k: unknown) => /^pk_test_\S{8,}$/.test(clean(k));
export const isTestSecret = (k: unknown) => /^sk_test_\S{8,}$/.test(clean(k));

export type KeyState = 'ready' | 'not_configured' | 'invalid';
/** not_configured = neither key present; invalid = a key is missing or is not a test key (for example pk_live_ / sk_live_). */
export function keyState(publishable: unknown, secret: unknown): KeyState {
  if (!clean(publishable) && !clean(secret)) return 'not_configured';
  return isTestPublishable(publishable) && isTestSecret(secret) ? 'ready' : 'invalid';
}
/** Throws unless both keys are test keys. The message never contains a key. */
export function assertTestKeys(publishable: unknown, secret: unknown) {
  if (!isTestPublishable(publishable) || !isTestSecret(secret)) throw new Error(TEST_KEYS_ONLY);
}
export function assertTestSecret(secret: unknown) {
  if (!isTestSecret(secret)) throw new Error(TEST_KEYS_ONLY);
}

/** SAR quote total → halalas, exactly. Refuses anything that is not a whole number of halalas. */
export function toHalalas(total: number | string): number {
  const s = typeof total === 'number' ? total.toFixed(2) : String(total).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(s)) throw new Error('Amount is not a valid SAR amount');
  const [whole = '0', fraction = ''] = s.split('.');
  const n = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(n) || n < 100) throw new Error('Amount is below the card minimum');
  return n;
}

/** Constant-time string comparison (both sides hashed first, so length does not leak either). */
export async function safeEqual(a: string, b: string) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))]);
  const u = new Uint8Array(x), v = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < u.length; i++) diff |= u[i]! ^ v[i]!;
  return diff === 0;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

export type MoyasarPayment = {
  id: string; status: string; amount: number; currency: string;
  live?: boolean; message?: string | null; metadata?: Record<string, unknown> | null;
  [k: string]: unknown;
};
export type Expected = { amountMinor: number; currency: string; dealId: string; quoteId: string; milestoneId: string | null };
export type Check = { ok: true } | { ok: false; kind: 'failed' | 'pending' | 'reversed' | 'rejected'; reason: string };

/** The server-side verification of a fetched payment against the accepted quote. Every condition must hold. */
export function checkPayment(p: MoyasarPayment, e: Expected): Check {
  if (p.live === true) return { ok: false, kind: 'rejected', reason: 'live_payment_rejected' };
  if (p.status === 'failed') return { ok: false, kind: 'failed', reason: `payment_failed: ${String(p.message ?? 'declined').slice(0, 200)}` };
  if (p.status === 'initiated') return { ok: false, kind: 'pending', reason: 'payment_not_completed' };
  if (p.status === 'refunded' || p.status === 'voided') return { ok: false, kind: 'reversed', reason: `payment_${p.status}` };
  if (p.status !== 'paid') return { ok: false, kind: 'rejected', reason: `unexpected_status_${String(p.status).slice(0, 30)}` };
  if (!Number.isInteger(p.amount) || p.amount !== e.amountMinor) return { ok: false, kind: 'rejected', reason: 'amount_mismatch' };
  if (String(p.currency).toUpperCase() !== e.currency) return { ok: false, kind: 'rejected', reason: 'currency_mismatch' };
  const md = p.metadata ?? {};
  if (md['deal_id'] !== e.dealId || md['quote_id'] !== e.quoteId) return { ok: false, kind: 'rejected', reason: 'metadata_mismatch' };
  const milestone = md['milestone_id'] == null || md['milestone_id'] === '' ? null : md['milestone_id'];
  if (milestone !== e.milestoneId) return { ok: false, kind: 'rejected', reason: 'metadata_mismatch' };
  return { ok: true };
}

export const WEBHOOK_PAYMENT_EVENTS = ['payment_paid', 'payment_failed', 'payment_refunded', 'payment_voided'] as const;
export type WebhookDecision =
  | { ok: false; status: number; reason: string }
  | { ok: true; kind: 'verification'; eventId: string; code: string }
  | { ok: true; kind: 'payment'; eventId: string; type: string; paymentId: string }
  | { ok: true; kind: 'ignored'; eventId: string; type: string };

/** Decides what a webhook request is. The secret token is checked first, in constant time; live events are refused. */
export async function checkWebhook(body: unknown, secret: string | undefined): Promise<WebhookDecision> {
  if (!secret || secret.length < 8) return { ok: false, status: 503, reason: 'webhook_secret_not_configured' };
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const token = typeof b['secret_token'] === 'string' ? b['secret_token'] : '';
  if (!(await safeEqual(token, secret))) return { ok: false, status: 401, reason: 'bad_token' };
  const type = typeof b['type'] === 'string' ? b['type'].slice(0, 60) : '';
  const eventId = typeof b['id'] === 'string' && b['id'] ? b['id'].slice(0, 80) : '';
  if (!type || !eventId) return { ok: false, status: 400, reason: 'malformed_event' };
  const data = (b['data'] && typeof b['data'] === 'object' ? b['data'] : {}) as Record<string, unknown>;
  if (type === 'webhook_verification') {
    const code = typeof data['verification_code'] === 'string' ? data['verification_code'] : '';
    return /^\d{4,10}$/.test(code) ? { ok: true, kind: 'verification', eventId, code } : { ok: false, status: 400, reason: 'malformed_event' };
  }
  // Test mode only: the event must say live=false explicitly.
  if (b['live'] !== false) return { ok: false, status: 400, reason: 'live_event_rejected' };
  if (!(WEBHOOK_PAYMENT_EVENTS as readonly string[]).includes(type)) return { ok: true, kind: 'ignored', eventId, type };
  if (!isUuid(data['id'])) return { ok: false, status: 400, reason: 'malformed_event' };
  return { ok: true, kind: 'payment', eventId, type, paymentId: data['id'] };
}

export type StoredPayment = { status: string; deal_id: string | null; transaction_id: string | null; updated_at?: string | null };

/** A claim in `applying` older than this is treated as abandoned and may be taken over by the next callback or webhook. */
export const APPLYING_TAKEOVER_MS = 120_000;

/**
 * What is kept of a provider payment object (D-68, data minimisation): no card token, transaction URL or issuer
 * details. Only id, status, amount, currency, our own metadata keys, created_at and a masked last 4 digits.
 */
export function sanitizePayment(p: unknown): Record<string, unknown> {
  const o = (p && typeof p === 'object' ? p : {}) as Record<string, unknown>;
  const md = (o['metadata'] && typeof o['metadata'] === 'object' ? o['metadata'] : {}) as Record<string, unknown>;
  const metadata: Record<string, string> = {};
  for (const k of ['deal_id', 'quote_id', 'milestone_id']) if (typeof md[k] === 'string') metadata[k] = String(md[k]).slice(0, 64);
  const src = (o['source'] && typeof o['source'] === 'object' ? o['source'] : {}) as Record<string, unknown>;
  const digits = typeof src['number'] === 'string' ? /(\d{4})\s*$/.exec(src['number'])?.[1] : typeof src['last4'] === 'string' ? /^(\d{4})$/.exec(src['last4'])?.[1] : undefined;
  const out: Record<string, unknown> = {};
  if (typeof o['id'] === 'string') out['id'] = o['id'].slice(0, 64);
  if (typeof o['status'] === 'string') out['status'] = o['status'].slice(0, 30);
  if (typeof o['amount'] === 'number') out['amount'] = o['amount'];
  if (typeof o['currency'] === 'string') out['currency'] = o['currency'].slice(0, 3);
  out['metadata'] = metadata;
  if (typeof o['created_at'] === 'string') out['created_at'] = o['created_at'].slice(0, 40);
  if (digits) out['card_last4'] = `•••• ${digits}`;
  return out;
}

/**
 * What is kept of ANY stored webhook event, whatever its type: id, type, created_at, live, and its data minimised
 * (the one-time verification code for `webhook_verification`, sanitizePayment for everything else). The secret token
 * and every card detail are dropped.
 */
export function sanitizeWebhookEvent(body: unknown): Record<string, unknown> {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (typeof b['id'] === 'string') out['id'] = b['id'].slice(0, 80);
  if (typeof b['type'] === 'string') out['type'] = b['type'].slice(0, 60);
  if (typeof b['created_at'] === 'string') out['created_at'] = b['created_at'].slice(0, 40);
  if (typeof b['live'] === 'boolean') out['live'] = b['live'];
  const data = (b['data'] && typeof b['data'] === 'object' ? b['data'] : {}) as Record<string, unknown>;
  if (out['type'] === 'webhook_verification') {
    const v: Record<string, string> = {};
    if (typeof data['verification_code'] === 'string') v['verification_code'] = data['verification_code'].slice(0, 20);
    if (typeof data['webhook_id'] === 'string') v['webhook_id'] = data['webhook_id'].slice(0, 80);
    out['data'] = v;
  } else out['data'] = sanitizePayment(data);
  return out;
}

/** The provider's own creation time of a payment, when it is a readable time not in the future (small clock skew allowed). */
export function paymentCreatedAt(p: MoyasarPayment, now = Date.now()): string | undefined {
  const raw = p['created_at'];
  if (typeof raw !== 'string') return undefined;
  const t = Date.parse(raw);
  if (!Number.isFinite(t) || t > now + 5 * 60_000) return undefined;
  return new Date(t).toISOString();
}

/**
 * Webhook reply for an outcome. `processing` means another request holds the apply claim right now: answer non-2xx
 * so the provider retries later (the retry is idempotent and finishes or takes over a stale claim).
 */
export function webhookReply(outcome: PaymentOutcome['outcome']): { status: number; body: { accepted: boolean; reason?: string } } {
  return outcome === 'processing' ? { status: 503, body: { accepted: false, reason: 'processing_retry' } } : { status: 200, body: { accepted: true } };
}
export type QuoteInfo = { id: string; dealId: string; buyerId: string; total: number | string; currency: string; milestoneId: string | null; routeProvider: string };
export type PaymentFields = { status: string; provider_status: string; deal_id: string | null; fx_quote_id: string | null; milestone_id: string | null; amount_minor: number | null; currency: string | null; reason: string | null; transaction_id?: string | null; response: unknown; source: string };
export type PaymentDeps = {
  fetchPayment(id: string): Promise<MoyasarPayment>;
  loadQuote(quoteId: string): Promise<QuoteInfo | null>;
  store: {
    get(paymentId: string): Promise<StoredPayment | null>;
    /** Atomically takes the right to apply this payment; false when another request holds it or it is already applied. */
    claim(paymentId: string, fields: PaymentFields): Promise<boolean>;
    /** Saves a state. Must never overwrite an applied payment unless `reversal` is true. */
    record(paymentId: string, fields: PaymentFields, reversal?: boolean): Promise<void>;
    otherAppliedForQuote(quoteId: string, paymentId: string): Promise<boolean>;
  };
  /** The SAME funding function the simulated provider uses. */
  fund(input: { dealId: string; quoteId: string; buyerId: string; paymentCreatedAt?: string | undefined }): Promise<{ ok: boolean; message: string; transactionId?: string | undefined }>;
  alertStaff?(dealId: string | null, title: string, body: string): Promise<void>;
};
export type PaymentOutcome = { outcome: 'applied' | 'failed' | 'pending' | 'rejected' | 'needs_review' | 'reversed' | 'processing'; dealId: string | null; transactionId?: string | null; reason?: string; idempotent?: boolean };

/**
 * One path for the browser callback and the webhook. Always re-fetches the payment from the provider, verifies it
 * against the accepted quote, and funds the deal at most once per provider payment id.
 * A failed payment is recorded as a failed attempt; the deal is not touched.
 */
export async function processPayment(deps: PaymentDeps, paymentId: string, source: 'callback' | 'webhook' | 'sweep'): Promise<PaymentOutcome> {
  if (!isUuid(paymentId)) return { outcome: 'rejected', dealId: null, reason: 'invalid_payment_id' };
  const p = await deps.fetchPayment(paymentId);
  if (p.id !== paymentId) return { outcome: 'rejected', dealId: null, reason: 'payment_id_mismatch' };
  const existing = await deps.store.get(paymentId);
  const md = p.metadata ?? {};
  const quote = isUuid(md['quote_id']) ? await deps.loadQuote(md['quote_id']) : null;
  const base: PaymentFields = {
    status: 'rejected', provider_status: String(p.status).slice(0, 30), deal_id: quote?.dealId ?? null, fx_quote_id: quote?.id ?? null, milestone_id: quote?.milestoneId ?? null,
    amount_minor: Number.isInteger(p.amount) ? p.amount : null, currency: typeof p.currency === 'string' ? p.currency.slice(0, 3).toUpperCase() : null, reason: null, response: sanitizePayment(p), source,
  };
  const dealId = quote?.dealId ?? existing?.deal_id ?? null;
  if (!quote || quote.routeProvider !== MOYASAR_CODE || quote.currency !== 'SAR') {
    const reason = !quote ? 'quote_not_found' : quote.routeProvider !== MOYASAR_CODE ? 'deal_not_routed_to_provider' : 'currency_mismatch';
    if (existing?.status !== 'applied') await deps.store.record(paymentId, { ...base, reason });
    return { outcome: 'rejected', dealId, reason };
  }
  let expected: Expected;
  try { expected = { amountMinor: toHalalas(quote.total), currency: 'SAR', dealId: quote.dealId, quoteId: quote.id, milestoneId: quote.milestoneId }; }
  catch { await deps.store.record(paymentId, { ...base, reason: 'quote_amount_invalid' }); return { outcome: 'rejected', dealId, reason: 'quote_amount_invalid' }; }
  const check = checkPayment(p, expected);
  if (!check.ok) {
    if (check.kind === 'reversed') {
      await deps.store.record(paymentId, { ...base, status: p.status === 'refunded' ? 'refunded' : 'voided', reason: check.reason }, true);
      if (existing?.status === 'applied') await deps.alertStaff?.(dealId, 'Provider payment reversed (sandbox)', `A payment already applied to a deal is now ${p.status} at the provider. No automatic change was made to the deal.`);
      return { outcome: 'reversed', dealId, reason: check.reason };
    }
    if (existing?.status === 'applied') return { outcome: 'applied', dealId, transactionId: existing.transaction_id, idempotent: true };
    const status = check.kind === 'failed' ? 'failed' : check.kind === 'pending' ? 'received' : 'rejected';
    await deps.store.record(paymentId, { ...base, status, reason: check.reason });
    return { outcome: check.kind === 'failed' ? 'failed' : check.kind === 'pending' ? 'pending' : 'rejected', dealId, reason: check.reason };
  }
  // Verified paid. Idempotent on the provider payment id.
  if (existing?.status === 'applied') return { outcome: 'applied', dealId, transactionId: existing.transaction_id, idempotent: true };
  if (!(await deps.store.claim(paymentId, { ...base, status: 'applying', reason: null }))) {
    const now = await deps.store.get(paymentId);
    return now?.status === 'applied' ? { outcome: 'applied', dealId, transactionId: now.transaction_id, idempotent: true } : { outcome: 'processing', dealId };
  }
  // We took over a claim another request abandoned (older than APPLYING_TAKEOVER_MS): say so, then finish the apply.
  if (existing?.status === 'applying')
    await deps.alertStaff?.(dealId, 'Provider payment apply resumed (sandbox)', 'An earlier attempt to apply a verified test payment stopped before finishing. It was resumed automatically; no second payment is created.');
  const review = async (reason: string): Promise<PaymentOutcome> => {
    await deps.store.record(paymentId, { ...base, status: 'needs_review', reason });
    await deps.alertStaff?.(dealId, 'Provider payment needs review (sandbox)', `A test payment was paid at the provider but was not applied to the deal: ${reason}`);
    return { outcome: 'needs_review', dealId, reason };
  };
  if (await deps.store.otherAppliedForQuote(quote.id, paymentId)) return review('duplicate_payment_for_quote');
  let funded: Awaited<ReturnType<PaymentDeps['fund']>>;
  // The quote must have been valid when the buyer paid at the provider (its verified created_at), not when we apply.
  try { funded = await deps.fund({ dealId: quote.dealId, quoteId: quote.id, buyerId: quote.buyerId, paymentCreatedAt: paymentCreatedAt(p) }); }
  catch (e) { return review(`funding_error: ${e instanceof Error ? e.message.slice(0, 200) : 'unknown'}`); }
  if (!funded.ok) return review(`funding_refused: ${funded.message.slice(0, 200)}`);
  try { await deps.store.record(paymentId, { ...base, status: 'applied', reason: null, transaction_id: funded.transactionId ?? null }); }
  catch { return review('duplicate_payment_for_quote'); }
  return { outcome: 'applied', dealId, transactionId: funded.transactionId ?? null };
}

/**
 * Scheduled safety net for verified payments that stay unapplied (an `applying` claim older than the takeover window,
 * for example after the provider stopped retrying). Each one goes through the same idempotent path once more; if it is
 * still not applied, staff are alerted once per stuck claim.
 */
export type SweepDeps = {
  listStale(olderThanIso: string): Promise<{ paymentId: string; dealId: string | null; alerted: boolean }[]>;
  retry(paymentId: string): Promise<PaymentOutcome>;
  markAlerted(paymentId: string): Promise<void>;
  alertStaff(dealId: string | null, title: string, body: string): Promise<void>;
};
export async function sweepUnappliedPayments(deps: SweepDeps, now = Date.now()) {
  const stale = await deps.listStale(new Date(now - APPLYING_TAKEOVER_MS).toISOString());
  let applied = 0, alerted = 0;
  for (const row of stale) {
    let outcome: PaymentOutcome['outcome'] | 'error' = 'error';
    try { outcome = (await deps.retry(row.paymentId)).outcome; } catch { /* alert below */ }
    if (outcome === 'applied') { applied++; continue; }
    // needs_review / failed / rejected / reversed already record and alert on their own.
    if (['needs_review', 'failed', 'rejected', 'reversed'].includes(outcome) || row.alerted) continue;
    await deps.alertStaff(row.dealId, 'Provider payment still not applied (sandbox)', 'A verified test payment is still waiting to be applied to its deal after an interrupted attempt. Check the deal and the provider payment record; the customer was told not to pay again.');
    await deps.markAlerted(row.paymentId);
    alerted++;
  }
  return { checked: stale.length, applied, alerted };
}
