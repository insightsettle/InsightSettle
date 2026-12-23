import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { transpileModule, ModuleKind } from 'typescript';

/**
 * Funding path for a provider payment the server verified (sandbox card provider), loaded the same way as
 * payment-suspension.test.ts: the real deal-funding.server.ts with its server imports replaced by fakes.
 */
const NOW = Date.now();
const iso = (msFromNow: number) => new Date(NOW + msFromNow).toISOString();
const MIN = 60_000;

function setup(quoteExpiresAt: string, existing: { id: string; status: string; fx_quote_id: string } | null = null) {
  const calls = { confirmed: [] as string[][], simulated: [] as string[][], inserted: [] as any[], claimed: 0 };
  const deal = { id: 'deal', ref: 'DL-1', buyer_id: 'buyer', seller_id: 'seller', funding_mode: 'upfront', status: 'pending_funding', frozen: false, payment_deadline_at: null, deal_type: 'goods', terms_version: 1 };
  const quote = { id: 'quote', deal_id: 'deal', expires_at: quoteExpiresAt, used_at: null, total: 2060, fee: 60, target_currency: 'SAR', breakdown: { terms_version: 1, method: 'credit_card' } };
  const db = {
    from(table: string) {
      const ops: string[] = [];
      let payload: any = null;
      const result = () => {
        if (table === 'deals') return { data: deal, error: null };
        if (table === 'profiles') return { data: { account_state: 'active' }, error: null };
        if (table === 'fx_quotes') { if (ops.includes('update')) { calls.claimed++; return { data: [{ id: 'quote' }], error: null }; } return { data: quote, error: null }; }
        if (table === 'deal_transactions') {
          if (ops.includes('insert')) { calls.inserted.push(payload); return { data: { id: 'tx-1' }, error: null }; }
          if (ops.includes('head')) return { count: 0, data: null, error: null };
          return { data: existing, error: null };
        }
        return { data: null, error: null };
      };
      const q: any = {
        select: (_c?: string, o?: { head?: boolean }) => { if (o?.head) ops.push('head'); return q; },
        eq: () => q, in: () => q, is: () => q, limit: () => q, order: () => q,
        update: (p: unknown) => { ops.push('update'); payload = p; return q; },
        insert: (p: unknown) => { ops.push('insert'); payload = p; return q; },
        maybeSingle: async () => result(), single: async () => result(),
        then: (res: any, rej: any) => Promise.resolve(result()).then(res, rej),
      };
      return q;
    },
  };
  const notify = { notifyDealParties: async () => {}, staffUserIds: async () => [], notifyUsers: async () => {} };
  const settlement = {
    confirmVerifiedTestPayment: async (_a: unknown, _n: unknown, ids: string[]) => { calls.confirmed.push(ids); return ids.length; },
    simulateProviderConfirm: async (_a: unknown, _n: unknown, ids: string[]) => { calls.simulated.push(ids); return ids.length; },
    settleTransactionCore: async () => ({ ok: true }),
  };
  const importDependency = async (name: string) =>
    name.endsWith('client.server') ? { supabaseAdmin: db }
    : name.endsWith('payment-provider.server') ? { getPaymentProvider: () => ({ id: 'manual', label: 'Payment provider simulation', connected: false, notice: 'Escrow demo. The payment provider is simulated and no real money moves.' }) }
    : name.endsWith('notify.server') ? notify
    : name.endsWith('deal-rules.server') ? { fundingGuard: async () => null }
    : name.endsWith('settlement.server') ? settlement
    : name.endsWith('moyasar.server') ? { externalCheckoutFor: async () => ({ required: false, blocked: false }) }
    // New gates (two-step step-up, AML money hold): pass here; they have their own tests (mfa.test.ts, aml-gates.test.ts).
    : name.endsWith('mfa.server') ? { customerMoneyStepUp: async () => null }
    : name.endsWith('aml.server') ? { amlMoneyGate: async () => ({ ok: true, installed: true }) }
    : {};
  const src = transpileModule(readFileSync(new URL('./deal-funding.server.ts', import.meta.url), 'utf8').replace(/^import .*;\r?\n/gm, '').replace(/\bimport\(/g, 'importDependency('), { compilerOptions: { module: ModuleKind.CommonJS } }).outputText;
  const mod: any = {};
  new Function('exports', 'importDependency', src)(mod, importDependency);
  const fund = (opts?: { providerVerified?: boolean; paymentCreatedAt?: string }) =>
    mod.fundDealCore({ supabase: db, userId: 'buyer' }, { dealId: 'deal', quoteId: 'quote' }, opts) as Promise<{ ok: boolean; status: string; message: string; transactionId?: string }>;
  return { mod, fund, calls };
}

describe('quote validity time for a verified provider payment', () => {
  const { mod } = setup(iso(MIN));
  it('is now for the simulated provider and for any unverified call', () => {
    expect(mod.quoteCheckTime({}, NOW)).toBe(NOW);
    expect(mod.quoteCheckTime({ paymentCreatedAt: iso(-10 * MIN) }, NOW)).toBe(NOW);
  });
  it("is the provider's verified creation time when given", () => expect(mod.quoteCheckTime({ providerVerified: true, paymentCreatedAt: iso(-10 * MIN) }, NOW)).toBe(NOW - 10 * MIN));
  it('falls back to now for a missing, unreadable or future time', () => {
    expect(mod.quoteCheckTime({ providerVerified: true }, NOW)).toBe(NOW);
    expect(mod.quoteCheckTime({ providerVerified: true, paymentCreatedAt: 'yesterday' }, NOW)).toBe(NOW);
    expect(mod.quoteCheckTime({ providerVerified: true, paymentCreatedAt: iso(10 * MIN) }, NOW)).toBe(NOW);
  });
});

describe('paid at the provider before the quote expired, applied after', () => {
  it('funds the deal and confirms it as a test-mode card payment, not through the simulation', async () => {
    const { fund, calls } = setup(iso(-1 * MIN)); // the quote expired a minute ago
    const r = await fund({ providerVerified: true, paymentCreatedAt: iso(-5 * MIN) }); // paid five minutes ago
    expect(r).toMatchObject({ ok: true, status: 'succeeded', transactionId: 'tx-1' });
    expect(r.message).not.toMatch(/simulated/i);
    expect(calls.claimed).toBe(1);
    expect(calls.confirmed).toEqual([['tx-1']]);
    expect(calls.simulated).toEqual([]);
    expect(calls.inserted[0]).toMatchObject({ provider: 'manual', amount: 2060, fee: 60, currency: 'SAR', fx_quote_id: 'quote' });
    expect(String(calls.inserted[0].note)).not.toMatch(/simulated|moyasar/i);
  });
  it('is refused when the provider payment was created after the quote expired (held for review upstream)', async () => {
    const { fund, calls } = setup(iso(-5 * MIN));
    const r = await fund({ providerVerified: true, paymentCreatedAt: iso(-1 * MIN) });
    expect(r).toMatchObject({ ok: false });
    expect(r.message).toContain('expired');
    expect(calls.claimed).toBe(0); expect(calls.inserted).toEqual([]);
  });
  it('is refused without a verified payment time (wall clock), exactly as before', async () => {
    const { fund } = setup(iso(-1 * MIN));
    expect((await fund({ providerVerified: true })).message).toContain('expired');
  });
  it('the simulated provider is unchanged: an expired quote is refused, a live quote is simulated', async () => {
    const expired = setup(iso(-1 * MIN));
    expect((await expired.fund({ paymentCreatedAt: iso(-5 * MIN) } as any)).message).toContain('expired');
    const live = setup(iso(5 * MIN));
    const r = await live.fund();
    expect(r).toMatchObject({ ok: true, status: 'succeeded' });
    expect(r.message).toContain('simulated');
    expect(live.calls.simulated).toEqual([['tx-1']]); expect(live.calls.confirmed).toEqual([]);
  });
});

describe('a verified payment whose earlier apply stopped after the funding row was created', () => {
  it('confirms that processing funding row (same quote) instead of leaving it to the simulation sweep', async () => {
    const { fund, calls } = setup(iso(5 * MIN), { id: 'tx-0', status: 'processing', fx_quote_id: 'quote' });
    expect(await fund({ providerVerified: true, paymentCreatedAt: iso(-1 * MIN) })).toMatchObject({ ok: true, status: 'succeeded', transactionId: 'tx-0' });
    expect(calls.confirmed).toEqual([['tx-0']]); expect(calls.inserted).toEqual([]); expect(calls.claimed).toBe(0);
  });
  it('never confirms a row for another quote, nor anything for an unverified call', async () => {
    const other = setup(iso(5 * MIN), { id: 'tx-0', status: 'processing', fx_quote_id: 'other-quote' });
    expect(await other.fund({ providerVerified: true })).toMatchObject({ ok: true, status: 'processing', transactionId: 'tx-0' });
    expect(other.calls.confirmed).toEqual([]);
    const plain = setup(iso(5 * MIN), { id: 'tx-0', status: 'processing', fx_quote_id: 'quote' });
    expect(await plain.fund()).toMatchObject({ ok: true, status: 'processing' });
    expect(plain.calls.confirmed).toEqual([]);
  });
});
