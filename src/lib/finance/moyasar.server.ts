/**
 * Moyasar — TEST MODE ONLY. Server side: keys from project secrets, API calls, the service-only payment store,
 * and the bridge to the existing funding function. Never log keys, tokens or card data.
 */
import { liveFlags } from './providers';
import { APPLYING_TAKEOVER_MS, MOYASAR_API, MOYASAR_CODE, assertTestSecret, keyState, processPayment, sweepUnappliedPayments, type KeyState, type MoyasarPayment, type PaymentDeps, type PaymentFields, type PaymentOutcome } from './moyasar';

const env = (name: string) => { const v = process.env[name]?.trim(); return v ? v : undefined; };
export function readMoyasarKeys() {
  const publishable = env('MOYASAR_TEST_PUBLISHABLE_KEY'), secret = env('MOYASAR_TEST_SECRET_KEY'), webhookSecret = env('MOYASAR_WEBHOOK_SECRET');
  return { publishable, secret, webhookSecret, state: keyState(publishable, secret) as KeyState };
}

/** Authenticated GET. Refuses to send anything unless the key is a test key and live money is locked. */
export async function moyasarGet(path: string, secret: string | undefined) {
  if (liveFlags.payments) throw new Error('Sandbox integration is disabled while live payments are enabled');
  assertTestSecret(secret);
  const res = await fetch(`${MOYASAR_API}${path}`, { method: 'GET', redirect: 'manual', headers: { authorization: `Basic ${btoa(`${secret}:`)}`, accept: 'application/json' } });
  let json: any = null;
  try { json = await res.json(); } catch { /* non-JSON reply */ }
  return { status: res.status, ok: res.status >= 200 && res.status < 300, json };
}

export async function fetchMoyasarPayment(id: string): Promise<MoyasarPayment> {
  const r = await moyasarGet(`/payments/${encodeURIComponent(id)}`, readMoyasarKeys().secret);
  if (!r.ok || !r.json || typeof r.json.id !== 'string') throw new Error(`provider_http_${r.status}`);
  return r.json as MoyasarPayment;
}

/**
 * Does this quote have to be paid in the provider's own card form?
 * required = routed to Moyasar and test keys are set. blocked = routed to Moyasar but the keys are wrong (for example live keys).
 * With no keys at all the provider is "not connected" and the deal behaves like every other candidate route (simulated).
 */
export async function externalCheckoutFor(admin: any, dealId: string, quoteId: string) {
  const { data: route } = await admin.from('fx_quote_routes').select('provider').eq('fx_quote_id', quoteId).eq('deal_id', dealId).maybeSingle();
  if (route?.provider !== MOYASAR_CODE) return { required: false, blocked: false };
  const { state } = readMoyasarKeys();
  return { required: state === 'ready', blocked: state === 'invalid' };
}

const TABLE = 'provider_payments';
function store(admin: any): PaymentDeps['store'] {
  const row = (id: string, f: PaymentFields) => ({ provider: MOYASAR_CODE, provider_payment_id: id, environment: 'sandbox', ...f, updated_at: new Date().toISOString() });
  const mine = (q: any, id: string) => q.eq('provider', MOYASAR_CODE).eq('provider_payment_id', id);
  return {
    async get(id) {
      const { data } = await mine(admin.from(TABLE).select('status,deal_id,transaction_id,updated_at'), id).maybeSingle();
      return data ?? null;
    },
    async claim(id, f) {
      const ins = await admin.from(TABLE).insert(row(id, f));
      if (!ins.error) return true;
      if (String(ins.error.code) !== '23505') throw new Error(ins.error.message);
      // Take over only a row nobody is applying (or one stuck for longer than the takeover window).
      const stale = new Date(Date.now() - APPLYING_TAKEOVER_MS).toISOString();
      const { data, error } = await mine(admin.from(TABLE).update(row(id, f)), id)
        .or(`status.in.(received,failed,rejected,needs_review),and(status.eq.applying,updated_at.lt.${stale})`).select('id');
      if (error) throw new Error(error.message);
      return (data?.length ?? 0) > 0;
    },
    async record(id, f, reversal = false) {
      const ins = await admin.from(TABLE).insert(row(id, f));
      if (!ins.error) return;
      if (String(ins.error.code) !== '23505') throw new Error(ins.error.message);
      const { transaction_id: _keep, ...rest } = f;
      const patch = f.transaction_id === undefined ? { ...rest, updated_at: new Date().toISOString() } : row(id, f);
      let q = mine(admin.from(TABLE).update(patch), id);
      if (!reversal) q = q.neq('status', 'applied');
      const { error } = await q;
      if (error) throw new Error(error.message);
    },
    async otherAppliedForQuote(quoteId, id) {
      const { data } = await admin.from(TABLE).select('id').eq('fx_quote_id', quoteId).eq('status', 'applied').neq('provider_payment_id', id).limit(1);
      return (data?.length ?? 0) > 0;
    },
  };
}

/** Callback and webhook both end here. Returns the outcome plus the deal reference for the redirect. */
export async function handleMoyasarPayment(paymentId: string, source: 'callback' | 'webhook' | 'sweep'): Promise<PaymentOutcome & { dealRef: string | null; method: string | null }> {
  const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
  const admin = supabaseAdmin as any;
  let method: string | null = null;
  const deps: PaymentDeps = {
    fetchPayment: fetchMoyasarPayment,
    async loadQuote(quoteId) {
      const { data: q } = await admin.from('fx_quotes').select('id,deal_id,total,target_currency,breakdown').eq('id', quoteId).maybeSingle();
      if (!q) return null;
      const [{ data: route }, { data: deal }] = await Promise.all([
        admin.from('fx_quote_routes').select('provider').eq('fx_quote_id', q.id).maybeSingle(),
        admin.from('deals').select('buyer_id').eq('id', q.deal_id).maybeSingle(),
      ]);
      if (!deal?.buyer_id) return null;
      method = typeof q.breakdown?.method === 'string' ? q.breakdown.method : null;
      return { id: q.id, dealId: q.deal_id, buyerId: deal.buyer_id, total: q.total, currency: q.target_currency, milestoneId: q.breakdown?.milestone?.id ?? null, routeProvider: route?.provider ?? 'manual' };
    },
    store: store(admin),
    async fund({ dealId, quoteId, buyerId, paymentCreatedAt }) {
      // The same funding function the simulated provider uses; the provider payment was verified above.
      // paymentCreatedAt is the provider's verified creation time: the quote must have been valid then.
      const { fundDealCore } = await import('@/lib/deal-funding.server');
      const r = await fundDealCore({ supabase: admin, userId: buyerId }, { dealId, quoteId }, { providerVerified: true, paymentCreatedAt });
      return { ok: r.ok, message: r.message, transactionId: r.transactionId };
    },
    async alertStaff(dealId, title, body) {
      try {
        const notify = await import('@/lib/notify.server');
        await notify.notifyUsers(admin, { dealId, title, body, kind: 'payment', recipients: await notify.staffUserIds(admin) });
      } catch { /* an alert must never break payment handling */ }
    },
  };
  const out = await processPayment(deps, paymentId, source);
  let dealRef: string | null = null;
  if (out.dealId) { const { data } = await admin.from('deals').select('ref').eq('id', out.dealId).maybeSingle(); dealRef = data?.ref ?? null; }
  return { ...out, dealRef, method };
}

const ALERTED = 'unapplied_staff_alerted';
/** Scheduled job hook: retries verified payments whose apply claim was abandoned, and alerts staff once if still unapplied. */
export async function sweepStaleMoyasarPayments() {
  if (readMoyasarKeys().state !== 'ready') return { checked: 0, applied: 0, alerted: 0 };
  const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
  const admin = supabaseAdmin as any;
  return sweepUnappliedPayments({
    async listStale(olderThan) {
      const { data, error } = await admin.from(TABLE).select('provider_payment_id,deal_id,reason').eq('provider', MOYASAR_CODE)
        .eq('status', 'applying').lt('updated_at', olderThan).order('updated_at').limit(10);
      if (error) throw new Error(error.message);
      return (data ?? []).map((r: any) => ({ paymentId: String(r.provider_payment_id), dealId: r.deal_id ?? null, alerted: r.reason === ALERTED }));
    },
    retry: (id) => handleMoyasarPayment(id, 'sweep'),
    async markAlerted(id) {
      // Only the reason changes: the claim's age (updated_at) is kept so the next callback, webhook or sweep can still take it over.
      await admin.from(TABLE).update({ reason: ALERTED }).eq('provider', MOYASAR_CODE).eq('provider_payment_id', id).eq('status', 'applying');
    },
    async alertStaff(dealId, title, body) {
      try {
        const notify = await import('@/lib/notify.server');
        await notify.notifyUsers(admin, { dealId, title, body, kind: 'payment', recipients: await notify.staffUserIds(admin) });
      } catch { /* an alert must never break the job */ }
    },
  });
}
