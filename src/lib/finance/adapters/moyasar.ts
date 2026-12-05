import { MOYASAR_API, TEST_KEYS_ONLY, isTestPublishable, isTestSecret } from '../moyasar';
import type { AdapterDefinition } from './types';
/**
 * Moyasar — TEST MODE ONLY. Keys are project secrets (never typed in the console): MOYASAR_TEST_PUBLISHABLE_KEY,
 * MOYASAR_TEST_SECRET_KEY, MOYASAR_WEBHOOK_SECRET. Card pay-in and status are built; refunds and payouts are not.
 */
export const moyasarAdapter: AdapterDefinition = {
  code: 'moyasar', implemented: true, credentialFields: [], baseUrls: { sandbox: [MOYASAR_API], production: [] },
  capabilities: { checkout: 'unverified', status: 'unverified', webhooks: 'unverified', refund: 'unverified', payout: 'simulated', escrow: 'pending_approval' },
  secretsNote: ['Keys are kept in Project Settings → Secrets, not here: MOYASAR_TEST_PUBLISHABLE_KEY, MOYASAR_TEST_SECRET_KEY, MOYASAR_WEBHOOK_SECRET. Only test keys (pk_test_ / sk_test_) are accepted.',
    'تُحفظ المفاتيح في إعدادات المشروع ← الأسرار وليس هنا: MOYASAR_TEST_PUBLISHABLE_KEY و MOYASAR_TEST_SECRET_KEY و MOYASAR_WEBHOOK_SECRET. تُقبل مفاتيح الاختبار فقط (pk_test_ / sk_test_).'],
  webhookReady: true,
  /** Real authenticated call: GET /v1/payments?limit=1 with the test secret key. Reports the exact reply; never echoes a key. */
  async testConnection(c, environment) {
    if (environment !== 'sandbox') return { ok: false, implemented: true, message: ['Production is locked.', 'بيئة الإنتاج مقفلة.'] };
    const secret = c['secret_key'] ?? '', publishable = c['public_key'] ?? '';
    if (!secret) return { ok: false, implemented: true, message: ['MOYASAR_TEST_SECRET_KEY is not set in Project Settings → Secrets.', 'لم يُضبط MOYASAR_TEST_SECRET_KEY في إعدادات المشروع ← الأسرار.'] };
    if (!isTestSecret(secret) || (publishable && !isTestPublishable(publishable))) return { ok: false, implemented: true, message: [TEST_KEYS_ONLY, 'تُقبل مفاتيح اختبار ميسّر فقط (pk_test_ / sk_test_). تُرفض المفاتيح الحية.'] };
    try {
      const res = await fetch(`${MOYASAR_API}/payments?limit=1`, { method: 'GET', redirect: 'manual', headers: { authorization: `Basic ${btoa(`${secret}:`)}`, accept: 'application/json' } });
      if (res.status >= 200 && res.status < 300) {
        const note = publishable ? '' : ' Publishable key is not set yet.';
        return { ok: true, implemented: true, message: [`Connected to Moyasar test mode (HTTP ${res.status}).${note}`, `تم الاتصال بميسّر في وضع الاختبار (HTTP ${res.status}).${publishable ? '' : ' المفتاح العام غير مضبوط بعد.'}`] };
      }
      let detail = '';
      try { const j: any = await res.json(); detail = [j?.type, j?.message].filter(x => typeof x === 'string').join(' — ').slice(0, 300); } catch { /* no JSON body */ }
      const msg = `Moyasar replied HTTP ${res.status}${detail ? `: ${detail}` : ''}`;
      return { ok: false, implemented: true, message: [msg, `ردّ ميسّر: HTTP ${res.status}${detail ? `: ${detail}` : ''}`] };
    } catch (e) {
      const why = e instanceof Error ? e.message.slice(0, 200) : 'network error';
      return { ok: false, implemented: true, message: [`Could not reach Moyasar: ${why}`, `تعذّر الوصول إلى ميسّر: ${why}`] };
    }
  },
};
