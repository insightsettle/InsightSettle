import { describe, expect, it } from 'vitest';
import { APPLYING_TAKEOVER_MS, assertTestKeys, checkPayment, checkWebhook, isTestPublishable, isTestSecret, keyState, paymentCreatedAt, processPayment, safeEqual, sanitizePayment, sweepUnappliedPayments, toHalalas, webhookReply, type MoyasarPayment, type PaymentDeps, type PaymentFields, type PaymentOutcome, type QuoteInfo } from './finance/moyasar';
import { moyasarAdapter } from './finance/adapters/moyasar';
import { liveFlags } from './finance/providers';
import { SEED_PROVIDERS } from './finance/provider-config';
import { SEED_PRICE_BOOK, SEED_ROUTING, resolveRoute } from './finance/price-book';

const DEAL = '11111111-1111-4111-8111-111111111111', QUOTE = '22222222-2222-4222-8222-222222222222', PAY = '33333333-3333-4333-8333-333333333333', MILESTONE = '44444444-4444-4444-8444-444444444444';
const expected = { amountMinor: 206000, currency: 'SAR', dealId: DEAL, quoteId: QUOTE, milestoneId: null };
const paid = (over: Partial<MoyasarPayment> = {}): MoyasarPayment => ({ id: PAY, status: 'paid', amount: 206000, currency: 'SAR', metadata: { deal_id: DEAL, quote_id: QUOTE }, ...over });

describe('Moyasar key-prefix guard (test mode only)', () => {
  it('accepts only pk_test_ and sk_test_', () => {
    expect(isTestPublishable('pk_test_AQpxBV31a29qhkhUYF')).toBe(true);
    expect(isTestSecret('sk_test_AQpxBV31a29qhkhUYF')).toBe(true);
    expect(keyState('pk_test_AQpxBV31a29qhkhUYF', 'sk_test_AQpxBV31a29qhkhUYF')).toBe('ready');
    expect(() => assertTestKeys('pk_test_AQpxBV31a29qhkhUYF', 'sk_test_AQpxBV31a29qhkhUYF')).not.toThrow();
  });
  it('refuses live keys, swapped keys and missing keys', () => {
    expect(isTestPublishable('pk_live_AQpxBV31a29qhkhUYF')).toBe(false);
    expect(isTestSecret('sk_live_AQpxBV31a29qhkhUYF')).toBe(false);
    expect(isTestSecret('pk_test_AQpxBV31a29qhkhUYF')).toBe(false);
    expect(keyState('pk_live_AQpxBV31a29qhkhUYF', 'sk_live_AQpxBV31a29qhkhUYF')).toBe('invalid');
    expect(keyState('pk_test_AQpxBV31a29qhkhUYF', 'sk_live_AQpxBV31a29qhkhUYF')).toBe('invalid');
    expect(keyState('pk_test_AQpxBV31a29qhkhUYF', undefined)).toBe('invalid');
    expect(keyState(undefined, undefined)).toBe('not_configured');
    expect(() => assertTestKeys('pk_live_AQpxBV31a29qhkhUYF', 'sk_live_AQpxBV31a29qhkhUYF')).toThrow('test keys');
  });
  it('the error never repeats the key', () => {
    try { assertTestKeys('pk_live_SECRETVALUE123', 'sk_live_SECRETVALUE456'); } catch (e) { expect(String(e)).not.toContain('SECRETVALUE'); }
  });
  it('connection test refuses a live key without calling the provider, and production stays locked', async () => {
    const live = await moyasarAdapter.testConnection({ secret_key: 'sk_live_AQpxBV31a29qhkhUYF' }, 'sandbox');
    expect(live.ok).toBe(false); expect(live.message[0]).toContain('test keys');
    expect((await moyasarAdapter.testConnection({ secret_key: 'sk_test_AQpxBV31a29qhkhUYF' }, 'production')).ok).toBe(false);
    expect((await moyasarAdapter.testConnection({}, 'sandbox')).ok).toBe(false);
    expect(Object.values(liveFlags)).toEqual([false, false, false, false]);
  });
});

describe('amount in halalas', () => {
  it('converts the quote total exactly', () => {
    expect(toHalalas(2060)).toBe(206000); expect(toHalalas('2060.5')).toBe(206050); expect(toHalalas(48919.19)).toBe(4891919); expect(toHalalas(0.1 + 0.2 + 1)).toBe(130);
  });
  it('refuses invalid or sub-minimum amounts', () => {
    expect(() => toHalalas('10.123')).toThrow(); expect(() => toHalalas(0.5)).toThrow(); expect(() => toHalalas(-5)).toThrow(); expect(() => toHalalas('abc')).toThrow();
  });
});

describe('server-side payment verification', () => {
  it('accepts a paid test payment that matches the quote', () => expect(checkPayment(paid(), expected)).toEqual({ ok: true }));
  it('rejects an amount mismatch', () => {
    expect(checkPayment(paid({ amount: 205999 }), expected)).toMatchObject({ ok: false, kind: 'rejected', reason: 'amount_mismatch' });
    expect(checkPayment(paid({ amount: 2060 }), expected)).toMatchObject({ ok: false, reason: 'amount_mismatch' });
  });
  it('rejects a currency mismatch', () => expect(checkPayment(paid({ currency: 'USD' }), expected)).toMatchObject({ ok: false, reason: 'currency_mismatch' }));
  it('rejects metadata for another deal, quote or milestone', () => {
    expect(checkPayment(paid({ metadata: { deal_id: QUOTE, quote_id: QUOTE } }), expected)).toMatchObject({ ok: false, reason: 'metadata_mismatch' });
    expect(checkPayment(paid({ metadata: { deal_id: DEAL, quote_id: DEAL } }), expected)).toMatchObject({ ok: false, reason: 'metadata_mismatch' });
    expect(checkPayment(paid({ metadata: null }), expected)).toMatchObject({ ok: false, reason: 'metadata_mismatch' });
    expect(checkPayment(paid({ metadata: { deal_id: DEAL, quote_id: QUOTE, milestone_id: MILESTONE } }), expected)).toMatchObject({ ok: false, reason: 'metadata_mismatch' });
    expect(checkPayment(paid(), { ...expected, milestoneId: MILESTONE })).toMatchObject({ ok: false, reason: 'metadata_mismatch' });
    expect(checkPayment(paid({ metadata: { deal_id: DEAL, quote_id: QUOTE, milestone_id: MILESTONE } }), { ...expected, milestoneId: MILESTONE })).toEqual({ ok: true });
  });
  it('rejects live=true even when everything else matches', () => expect(checkPayment(paid({ live: true }), expected)).toMatchObject({ ok: false, kind: 'rejected', reason: 'live_payment_rejected' }));
  it('does not treat failed, initiated, authorized or refunded as paid', () => {
    expect(checkPayment(paid({ status: 'failed', message: 'DECLINED' }), expected)).toMatchObject({ ok: false, kind: 'failed' });
    expect(checkPayment(paid({ status: 'initiated' }), expected)).toMatchObject({ ok: false, kind: 'pending' });
    expect(checkPayment(paid({ status: 'authorized' }), expected)).toMatchObject({ ok: false, kind: 'rejected' });
    expect(checkPayment(paid({ status: 'refunded' }), expected)).toMatchObject({ ok: false, kind: 'reversed' });
  });
});

describe('webhook', () => {
  const SECRET = 'a-long-random-webhook-secret';
  const event = (over: Record<string, unknown> = {}) => ({ id: 'evt-1', type: 'payment_paid', secret_token: SECRET, live: false, data: { id: PAY }, ...over });
  it('compares in constant-time form and is exact', async () => {
    expect(await safeEqual(SECRET, SECRET)).toBe(true); expect(await safeEqual(SECRET, SECRET + 'x')).toBe(false); expect(await safeEqual('', SECRET)).toBe(false);
  });
  it('rejects a bad or missing token before reading anything else', async () => {
    expect(await checkWebhook(event({ secret_token: 'wrong' }), SECRET)).toEqual({ ok: false, status: 401, reason: 'bad_token' });
    expect(await checkWebhook({ type: 'payment_paid', live: false, data: { id: PAY } }, SECRET)).toMatchObject({ ok: false, status: 401 });
    expect(await checkWebhook(event({ secret_token: '' }), SECRET)).toMatchObject({ ok: false, status: 401 });
  });
  it('refuses everything while no webhook secret is configured', async () => {
    expect(await checkWebhook(event({ secret_token: '' }), undefined)).toMatchObject({ ok: false, status: 503 });
    expect(await checkWebhook(event({ secret_token: '' }), '')).toMatchObject({ ok: false, status: 503 });
  });
  it('rejects live=true and a missing live flag', async () => {
    expect(await checkWebhook(event({ live: true }), SECRET)).toEqual({ ok: false, status: 400, reason: 'live_event_rejected' });
    const { live: _l, ...noFlag } = event();
    expect(await checkWebhook(noFlag, SECRET)).toMatchObject({ ok: false, reason: 'live_event_rejected' });
  });
  it('accepts the four payment events and the one-time verification code', async () => {
    for (const type of ['payment_paid', 'payment_failed', 'payment_refunded', 'payment_voided'])
      expect(await checkWebhook(event({ type }), SECRET)).toEqual({ ok: true, kind: 'payment', eventId: 'evt-1', type, paymentId: PAY });
    expect(await checkWebhook(event({ type: 'payment_authorized' }), SECRET)).toMatchObject({ ok: true, kind: 'ignored' });
    expect(await checkWebhook({ id: 'evt-2', type: 'webhook_verification', secret_token: SECRET, data: { webhook_id: 'w', verification_code: '482913' } }, SECRET)).toEqual({ ok: true, kind: 'verification', eventId: 'evt-2', code: '482913' });
  });
});

function harness(payment: MoyasarPayment, quote: Partial<QuoteInfo> | null = {}, fundOk = true) {
  const rows = new Map<string, PaymentFields & { transaction_id?: string | null }>();
  const calls = { fund: 0, fetch: 0, alerts: 0 };
  const q: QuoteInfo | null = quote === null ? null : { id: QUOTE, dealId: DEAL, buyerId: 'buyer', total: 2060, currency: 'SAR', milestoneId: null, routeProvider: 'moyasar', ...quote };
  const deps: PaymentDeps = {
    async fetchPayment() { calls.fetch++; return payment; },
    async loadQuote(id) { return q && id === q.id ? q : null; },
    store: {
      async get(id) { const r = rows.get(id); return r ? { status: r.status, deal_id: r.deal_id, transaction_id: r.transaction_id ?? null } : null; },
      async claim(id, f) { const r = rows.get(id); if (r && ['applying', 'applied'].includes(r.status)) return false; rows.set(id, { ...r, ...f }); return true; },
      async record(id, f, reversal) { const r = rows.get(id); if (r?.status === 'applied' && !reversal) return; rows.set(id, { ...r, ...f }); },
      async otherAppliedForQuote(quoteId, id) { return [...rows].some(([k, r]) => k !== id && r.fx_quote_id === quoteId && r.status === 'applied'); },
    },
    async fund() { calls.fund++; return fundOk ? { ok: true, message: 'ok', transactionId: 'tx-1' } : { ok: false, message: 'Your exchange rate has expired.' }; },
    async alertStaff() { calls.alerts++; },
  };
  return { deps, rows, calls };
}

describe('one idempotent path for the callback and the webhook', () => {
  it('funds once; a double callback and a later webhook do not fund again', async () => {
    const h = harness(paid());
    expect(await processPayment(h.deps, PAY, 'callback')).toMatchObject({ outcome: 'applied', transactionId: 'tx-1' });
    expect(await processPayment(h.deps, PAY, 'callback')).toMatchObject({ outcome: 'applied', idempotent: true, transactionId: 'tx-1' });
    expect(await processPayment(h.deps, PAY, 'webhook')).toMatchObject({ outcome: 'applied', idempotent: true });
    expect(h.calls.fund).toBe(1);
    expect(h.calls.fetch).toBe(3); // the payment is fetched again from the provider every time
    expect(h.rows.get(PAY)).toMatchObject({ status: 'applied', transaction_id: 'tx-1', amount_minor: 206000 });
  });
  it('two simultaneous callbacks fund once', async () => {
    const h = harness(paid());
    const out = await Promise.all([processPayment(h.deps, PAY, 'callback'), processPayment(h.deps, PAY, 'webhook')]);
    expect(h.calls.fund).toBe(1);
    expect(out.map(o => o.outcome).sort()).toEqual(['applied', 'processing']);
  });
  it('a failed payment is logged as a failed attempt and the deal is not funded', async () => {
    const h = harness(paid({ status: 'failed', message: 'INSUFFICIENT FUNDS' }));
    expect(await processPayment(h.deps, PAY, 'callback')).toMatchObject({ outcome: 'failed' });
    expect(h.calls.fund).toBe(0);
    expect(h.rows.get(PAY)).toMatchObject({ status: 'failed', provider_status: 'failed' });
  });
  it('amount, currency, metadata and live mismatches never reach funding', async () => {
    for (const bad of [paid({ amount: 100 }), paid({ currency: 'USD' }), paid({ metadata: { deal_id: QUOTE, quote_id: QUOTE } }), paid({ live: true }), paid({ metadata: {} })]) {
      const h = harness(bad);
      expect((await processPayment(h.deps, PAY, 'callback')).outcome).toBe('rejected');
      expect(h.calls.fund).toBe(0);
    }
  });
  it('a deal that is not routed to this provider is never funded by it', async () => {
    const h = harness(paid(), { routeProvider: 'manual' });
    expect(await processPayment(h.deps, PAY, 'callback')).toMatchObject({ outcome: 'rejected', reason: 'deal_not_routed_to_provider' });
    expect(h.calls.fund).toBe(0);
  });
  it('a second paid payment for the same quote is held for review, not applied', async () => {
    const h = harness(paid());
    await processPayment(h.deps, PAY, 'callback');
    const other = '55555555-5555-4555-8555-555555555555';
    const h2: typeof h = { ...h, deps: { ...h.deps, async fetchPayment() { return paid({ id: other }); } } };
    expect(await processPayment(h2.deps, other, 'callback')).toMatchObject({ outcome: 'needs_review', reason: 'duplicate_payment_for_quote' });
    expect(h.calls.fund).toBe(1); expect(h.calls.alerts).toBe(1);
  });
  it('paid but refused by the funding rules is held for review and staff are told', async () => {
    const h = harness(paid(), {}, false);
    expect(await processPayment(h.deps, PAY, 'callback')).toMatchObject({ outcome: 'needs_review' });
    expect(h.rows.get(PAY)?.status).toBe('needs_review'); expect(h.calls.alerts).toBe(1);
  });
  it('a refund or void after funding is recorded and flagged; the deal is not changed automatically', async () => {
    const h = harness(paid());
    await processPayment(h.deps, PAY, 'callback');
    const later: typeof h = { ...h, deps: { ...h.deps, async fetchPayment() { return paid({ status: 'refunded' }); } } };
    expect(await processPayment(later.deps, PAY, 'webhook')).toMatchObject({ outcome: 'reversed' });
    expect(h.rows.get(PAY)?.status).toBe('refunded'); expect(h.calls.fund).toBe(1); expect(h.calls.alerts).toBe(1);
  });
  it('rejects a malformed payment id without calling the provider', async () => {
    const h = harness(paid());
    expect(await processPayment(h.deps, "x' or 1=1", 'callback')).toMatchObject({ outcome: 'rejected', reason: 'invalid_payment_id' });
    expect(h.calls.fetch).toBe(0);
  });
});

describe('provider registry', () => {
  const m = SEED_PROVIDERS.find(p => p.code === 'moyasar')!;
  it('Moyasar: mada and credit card On in SA/SAR only; Apple Pay and the rest Off; no refunds', () => {
    expect(m.status).toBe('not_connected');
    expect(m.jobs.payin.mada).toMatchObject({ on: true, countries: ['SA'], currencies: ['SAR'] });
    expect(m.jobs.payin.credit_card).toMatchObject({ on: true, countries: ['SA'], currencies: ['SAR'] });
    expect(m.jobs.payin.apple_pay.on).toBe(false); expect(m.jobs.payin.bank_transfer.on).toBe(false);
    expect(m.jobs.refunds).toEqual({ full: false, partial: false });
  });
  it('price rows are provisional and equal to the simulated provider cost', () => {
    for (const method of ['mada', 'credit_card'] as const) {
      const row = SEED_PRICE_BOOK.find(r => r.provider === 'moyasar' && r.method === method)!;
      const sim = SEED_PRICE_BOOK.find(r => r.provider === 'manual' && r.method === method && r.country === 'SA' && r.currency === 'SAR')!;
      expect(row.evidence).toContain('Provisional'); expect([row.percent, row.fixed, row.cap]).toEqual([sim.percent, sim.fixed, sim.cap]);
    }
  });
  it('a Saudi SAR credit-card deal routes to Moyasar under the existing cheapest-card rule (R2)', () => {
    const r = resolveRoute(SEED_PRICE_BOOK, SEED_ROUTING, { dealType: 'goods', payerCountry: 'SA', payInCurrency: 'SAR', method: 'credit_card', payeeCountry: 'SA', payoutCurrency: 'SAR', amountSar: 20000, holdingDays: 7 }, null, SEED_PROVIDERS);
    expect(r).toMatchObject({ provider: 'moyasar', ruleId: 'R2', costSar: 381 });
  });
  it('never routes outside SA/SAR', () => {
    const r = resolveRoute(SEED_PRICE_BOOK, SEED_ROUTING, { dealType: 'goods', payerCountry: 'BH', payInCurrency: 'BHD', method: 'credit_card', payeeCountry: 'BH', payoutCurrency: 'BHD', amountSar: 5000, holdingDays: 7 }, null, SEED_PROVIDERS);
    expect(r.provider).not.toBe('moyasar');
  });
});

/** A store that behaves like the server one: an `applying` claim younger than the takeover window cannot be taken. */
function timedHarness(payment: MoyasarPayment, opts: { fundOk?: boolean } = {}) {
  const rows = new Map<string, PaymentFields & { transaction_id?: string | null; updated_at: number }>();
  const calls = { fund: 0, alerts: [] as string[], fundInput: [] as unknown[] };
  const q: QuoteInfo = { id: QUOTE, dealId: DEAL, buyerId: 'buyer', total: 2060, currency: 'SAR', milestoneId: null, routeProvider: 'moyasar' };
  const deps: PaymentDeps = {
    async fetchPayment() { return payment; },
    async loadQuote(id) { return id === q.id ? q : null; },
    store: {
      async get(id) { const r = rows.get(id); return r ? { status: r.status, deal_id: r.deal_id, transaction_id: r.transaction_id ?? null, updated_at: new Date(r.updated_at).toISOString() } : null; },
      async claim(id, f) {
        const r = rows.get(id);
        const free = !r || ['received', 'failed', 'rejected', 'needs_review'].includes(r.status) || (r.status === 'applying' && r.updated_at < Date.now() - APPLYING_TAKEOVER_MS);
        if (!free) return false; rows.set(id, { ...r, ...f, updated_at: Date.now() }); return true;
      },
      async record(id, f, reversal) { const r = rows.get(id); if (r?.status === 'applied' && !reversal) return; rows.set(id, { ...r, ...f, updated_at: Date.now() }); },
      async otherAppliedForQuote(quoteId, id) { return [...rows].some(([k, r]) => k !== id && r.fx_quote_id === quoteId && r.status === 'applied'); },
    },
    async fund(input) { calls.fund++; calls.fundInput.push(input); return opts.fundOk === false ? { ok: false, message: 'Your exchange rate has expired. Please request a new quote.' } : { ok: true, message: 'ok', transactionId: 'tx-1' }; },
    async alertStaff(_d, title) { calls.alerts.push(title); },
  };
  const applying = (ageMs: number) => rows.set(PAY, { status: 'applying', provider_status: 'paid', deal_id: DEAL, fx_quote_id: QUOTE, milestone_id: null, amount_minor: 206000, currency: 'SAR', reason: null, response: {}, source: 'callback', updated_at: Date.now() - ageMs });
  return { deps, rows, calls, applying };
}

describe('webhook while the same payment is being applied', () => {
  it('processing answers 503 processing_retry so the provider retries; every other outcome answers 200', () => {
    expect(webhookReply('processing')).toEqual({ status: 503, body: { accepted: false, reason: 'processing_retry' } });
    for (const o of ['applied', 'failed', 'pending', 'rejected', 'needs_review', 'reversed'] as PaymentOutcome['outcome'][])
      expect(webhookReply(o)).toEqual({ status: 200, body: { accepted: true } });
  });
  it('a fresh claim held by the callback makes the webhook answer processing (retry), and the retry sees it applied', async () => {
    const h = timedHarness(paid());
    h.applying(1_000);
    const first = await processPayment(h.deps, PAY, 'webhook');
    expect(first.outcome).toBe('processing'); expect(webhookReply(first.outcome).status).toBe(503); expect(h.calls.fund).toBe(0);
    h.rows.set(PAY, { ...h.rows.get(PAY)!, status: 'applied', transaction_id: 'tx-1' }); // the callback finishes
    const retry = await processPayment(h.deps, PAY, 'webhook');
    expect(retry).toMatchObject({ outcome: 'applied', idempotent: true, transactionId: 'tx-1' }); expect(webhookReply(retry.outcome).status).toBe(200);
  });
  it('a stale applying claim (older than the takeover window) is recovered by the next webhook and staff are told', async () => {
    const h = timedHarness(paid());
    h.applying(APPLYING_TAKEOVER_MS + 5_000);
    expect(await processPayment(h.deps, PAY, 'webhook')).toMatchObject({ outcome: 'applied', transactionId: 'tx-1' });
    expect(h.calls.fund).toBe(1);
    expect(h.calls.alerts).toEqual(['Provider payment apply resumed (sandbox)']);
    expect(h.rows.get(PAY)).toMatchObject({ status: 'applied', transaction_id: 'tx-1' });
  });
  it('a claim just inside the window is not taken over', async () => {
    const h = timedHarness(paid());
    h.applying(APPLYING_TAKEOVER_MS - 5_000);
    expect((await processPayment(h.deps, PAY, 'callback')).outcome).toBe('processing'); expect(h.calls.fund).toBe(0);
  });
});

describe('scheduled safety net for payments that stay unapplied', () => {
  it('retries each stale claim, alerts staff once for one that is still unapplied, and never twice', async () => {
    const alerts: string[] = [], marked: string[] = [];
    const outcomes: Record<string, PaymentOutcome['outcome'] | 'throw'> = { a: 'applied', b: 'throw', c: 'throw', d: 'needs_review', e: 'processing' };
    const out = await sweepUnappliedPayments({
      async listStale(olderThan) { expect(Date.parse(olderThan)).toBeLessThanOrEqual(Date.now() - APPLYING_TAKEOVER_MS); return [
        { paymentId: 'a', dealId: DEAL, alerted: false }, { paymentId: 'b', dealId: DEAL, alerted: false }, { paymentId: 'c', dealId: DEAL, alerted: true },
        { paymentId: 'd', dealId: DEAL, alerted: false }, { paymentId: 'e', dealId: DEAL, alerted: false }]; },
      async retry(id) { const o = outcomes[id]!; if (o === 'throw') throw new Error('provider_http_503'); return { outcome: o, dealId: DEAL }; },
      async markAlerted(id) { marked.push(id); },
      async alertStaff(_d, title) { alerts.push(title); },
    });
    expect(out).toEqual({ checked: 5, applied: 1, alerted: 2 });
    expect(marked).toEqual(['b', 'e']);
    expect(alerts).toEqual(['Provider payment still not applied (sandbox)', 'Provider payment still not applied (sandbox)']);
  });
});

describe('paid at the provider before the quote expired', () => {
  it("passes the provider's verified created_at into the funding path", async () => {
    const h = timedHarness(paid({ created_at: '2026-12-05T23:30:00.000Z' }));
    expect((await processPayment(h.deps, PAY, 'callback')).outcome).toBe('applied');
    expect(h.calls.fundInput[0]).toEqual({ dealId: DEAL, quoteId: QUOTE, buyerId: 'buyer', paymentCreatedAt: '2026-12-05T23:30:00.000Z' });
  });
  it('an unreadable or future created_at is not used (the funding path then checks against now)', () => {
    expect(paymentCreatedAt(paid({ created_at: 'not a date' }))).toBeUndefined();
    expect(paymentCreatedAt(paid({ created_at: new Date(Date.now() + 3_600_000).toISOString() }))).toBeUndefined();
    expect(paymentCreatedAt(paid())).toBeUndefined();
  });
  it('payment created after expiry is refused by the funding rules and held for review', async () => {
    const h = timedHarness(paid({ created_at: new Date().toISOString() }), { fundOk: false });
    expect(await processPayment(h.deps, PAY, 'callback')).toMatchObject({ outcome: 'needs_review' });
    expect(h.rows.get(PAY)?.status).toBe('needs_review');
  });
  it('a duplicate payment for one quote is still held for review even with a valid created_at', async () => {
    const h = timedHarness(paid({ created_at: new Date().toISOString() }));
    await processPayment(h.deps, PAY, 'callback');
    const other = '55555555-5555-4555-8555-555555555555';
    const h2 = { ...h.deps, async fetchPayment() { return paid({ id: other, created_at: new Date().toISOString() }); } };
    expect(await processPayment(h2, other, 'callback')).toMatchObject({ outcome: 'needs_review', reason: 'duplicate_payment_for_quote' });
    expect(h.calls.fund).toBe(1);
  });
});

describe('stored provider response is minimised', () => {
  const full = paid({
    created_at: '2026-12-05T23:30:00.000Z', description: 'INSIGHT deal DL-1', fee: 1234, refunded: 0, ip: '203.0.113.7', callback_url: 'https://example.test/cb', live: false,
    metadata: { deal_id: DEAL, quote_id: QUOTE, extra: 'x'.repeat(500) },
    source: { type: 'creditcard', company: 'visa', name: 'Test Buyer', number: '4111-11XX-XXXX-1111', token: 'token_fictional_123', transaction_url: 'https://example.test/3ds', gateway_id: 'gw_1', reference_number: 'ref_1', issuer_name: 'Fictional Bank', issuer_country: 'SA', issuer_card_type: 'credit', issuer_card_category: 'classic', message: 'APPROVED' },
  });
  it('keeps only id, status, amount, currency, metadata, created_at and a masked last 4', () => {
    expect(sanitizePayment(full)).toEqual({ id: PAY, status: 'paid', amount: 206000, currency: 'SAR', metadata: { deal_id: DEAL, quote_id: QUOTE }, created_at: '2026-12-05T23:30:00.000Z', card_last4: '•••• 1111' });
    const text = JSON.stringify(sanitizePayment(full));
    for (const secret of ['token_fictional_123', 'example.test', 'Fictional Bank', 'issuer', 'Test Buyer', '203.0.113.7']) expect(text).not.toContain(secret);
  });
  it('what processPayment stores is the minimised object', async () => {
    const h = timedHarness(full);
    await processPayment(h.deps, PAY, 'callback');
    expect(h.rows.get(PAY)?.response).toEqual(sanitizePayment(full));
    expect(JSON.stringify(h.rows.get(PAY))).not.toContain('token_fictional_123');
  });
  it('handles a missing or odd source', () => {
    expect(sanitizePayment(paid())).toEqual({ id: PAY, status: 'paid', amount: 206000, currency: 'SAR', metadata: { deal_id: DEAL, quote_id: QUOTE } });
    expect(sanitizePayment(null)).toEqual({ metadata: {} });
  });
});
