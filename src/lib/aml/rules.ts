/**
 * Transaction monitoring rules (extends the FR-075 deal risk flags into configurable rules).
 * Thresholds live in platform_settings.aml_rules and change only through an approved compliance_settings_proposal
 * (four-eyes). Each rule produces alerts with a stable dedupe key, so the scheduled job can run repeatedly.
 * Alerts are signals for staff review; they never move or stop money by themselves.
 */
import { z } from "zod";

import { nameSimilarity, normalizeName } from "./normalize";

export const RULE_CODES = [
  "large_deal", "velocity", "structuring", "repeat_counterparties", "high_risk_cross_border",
  "new_account_high_amount", "failed_payments", "quick_refund_after_funding", "payout_name_mismatch",
] as const;
export type RuleCode = (typeof RULE_CODES)[number];

/** Alert codes: the monitoring rules plus "screening_review" (a weaker screening match, reviewed without a money hold). */
export type AlertCode = RuleCode | "screening_review";
export const RULE_LABELS: Record<AlertCode, readonly [string, string]> = {
  screening_review: ["Screening match for review (no hold)", "تطابق فحص للمراجعة (دون إيقاف)"],
  large_deal: ["Large single deal", "صفقة واحدة كبيرة"],
  velocity: ["Many deals in a short time", "صفقات كثيرة في وقت قصير"],
  structuring: ["Deals split just under a threshold", "تقسيم الصفقات تحت الحد مباشرة"],
  repeat_counterparties: ["Same counterparties repeatedly", "الأطراف نفسها بشكل متكرر"],
  high_risk_cross_border: ["Cross-border with a high-risk country", "عبر الحدود مع دولة عالية المخاطر"],
  new_account_high_amount: ["New account, high amount", "حساب جديد بمبلغ مرتفع"],
  failed_payments: ["Repeated failed payments", "محاولات دفع فاشلة متكررة"],
  quick_refund_after_funding: ["Quick cancel or refund after funding", "إلغاء أو استرداد سريع بعد التمويل"],
  payout_name_mismatch: ["Payout account name differs from verified name", "اسم حساب الصرف يختلف عن الاسم الموثّق"],
};

const currencies = ["SAR", "BHD", "KWD", "OMR", "AED", "QAR", "USD"] as const;
export const rulesSchema = z.object({
  matchThreshold: z.number().min(0.7).max(1),
  holdThreshold: z.number().min(0.85).max(1),
  crossScriptReviewThreshold: z.number().min(0.7).max(1),
  largeDealSar: z.number().positive().max(1e10),
  largeDealByCurrency: z.partialRecord(z.enum(currencies), z.number().positive().max(1e10)),
  velocityCount: z.number().int().min(2).max(1000),
  velocityHours: z.number().int().min(1).max(24 * 30),
  structuringThresholdSar: z.number().positive().max(1e10),
  structuringBandPct: z.number().min(1).max(50),
  structuringCount: z.number().int().min(2).max(100),
  structuringDays: z.number().int().min(1).max(90),
  repeatPairCount: z.number().int().min(2).max(1000),
  repeatPairDays: z.number().int().min(1).max(365),
  highRiskCountries: z.array(z.string().regex(/^[A-Z]{2}$/)).max(250),
  newAccountDays: z.number().int().min(1).max(365),
  newAccountAmountSar: z.number().positive().max(1e10),
  failedPaymentCount: z.number().int().min(2).max(100),
  failedPaymentHours: z.number().int().min(1).max(24 * 30),
  quickRefundHours: z.number().int().min(1).max(24 * 90),
  payoutNameMinScore: z.number().min(0.5).max(1),
  rescreenDays: z.object({ low: z.number().int().min(30).max(730), medium: z.number().int().min(7).max(365), high: z.number().int().min(1).max(180) }),
}).strict();
export type AmlRules = z.infer<typeof rulesSchema>;

/** Starting values (fictional calibration, to be set by the compliance officer through an approved proposal). */
export const DEFAULT_AML_RULES: AmlRules = {
  matchThreshold: 0.88,
  holdThreshold: 0.95,
  crossScriptReviewThreshold: 0.8,
  largeDealSar: 375_000,
  largeDealByCurrency: {},
  velocityCount: 5, velocityHours: 24,
  structuringThresholdSar: 60_000, structuringBandPct: 10, structuringCount: 3, structuringDays: 7,
  repeatPairCount: 5, repeatPairDays: 30,
  highRiskCountries: [],
  newAccountDays: 14, newAccountAmountSar: 50_000,
  failedPaymentCount: 3, failedPaymentHours: 24,
  quickRefundHours: 72,
  payoutNameMinScore: 0.8,
  rescreenDays: { low: 365, medium: 180, high: 30 },
};

/** Stored settings merged over the defaults; an invalid stored object falls back to the defaults (reported). */
export function effectiveRules(stored: unknown): { rules: AmlRules; valid: boolean } {
  if (!stored || typeof stored !== "object" || !Object.keys(stored as object).length) return { rules: DEFAULT_AML_RULES, valid: true };
  const merged = { ...DEFAULT_AML_RULES, ...(stored as object) };
  const parsed = rulesSchema.safeParse(merged);
  return parsed.success ? { rules: parsed.data, valid: true } : { rules: DEFAULT_AML_RULES, valid: false };
}

export type MonDeal = { id: string; ref: string; buyer_id: string | null; seller_id: string | null; amount: number; currency: string; created_at: string; supplier_country: string | null; delivery_country: string | null; status: string };
export type MonTx = { deal_id: string; kind: string; status: string; created_at: string };
export type MonParty = { id: string; created_at: string; country: string | null; verifiedName: string | null; payoutName: string | null };
export type MonFailedPayment = { user_id: string; deal_id: string | null; created_at: string };
export type Severity = "low" | "medium" | "high";
export type AlertDraft = { rule: RuleCode; subjectUserId: string; dealId: string | null; severity: Severity; dedupeKey: string; details: Record<string, unknown> };

const HOUR = 3_600_000, DAY = 24 * HOUR;
const day = (t: number) => new Date(t).toISOString().slice(0, 10);
const bucket = (t: number, ms: number) => Math.floor(t / ms);
const cc = (c: string | null | undefined) => { const v = String(c ?? "").trim().toUpperCase(); return /^[A-Z]{2}$/.test(v) ? v : null; };

export function evaluateMonitoringRules(input: {
  deals: readonly MonDeal[]; transactions: readonly MonTx[]; parties: ReadonlyMap<string, MonParty>; failedPayments: readonly MonFailedPayment[];
  sarPerUnit: Readonly<Record<string, number>>; highRiskCountries: ReadonlySet<string>; rules: AmlRules;
}): AlertDraft[] {
  const { deals, transactions, parties, rules } = input;
  const out = new Map<string, AlertDraft>();
  const add = (a: AlertDraft) => { if (!out.has(a.dedupeKey)) out.set(a.dedupeKey, a); };
  const sar = (d: MonDeal) => { const r = input.sarPerUnit[d.currency]; return r && Number.isFinite(r) ? d.amount * r : null; };
  const t = (s: string) => Date.parse(s);
  const highRisk = new Set([...input.highRiskCountries, ...rules.highRiskCountries]);
  const live = deals.filter((d) => Number.isFinite(t(d.created_at)) && d.amount > 0);

  for (const d of live) {
    const amountSar = sar(d);
    const payer = d.buyer_id ?? d.seller_id;
    if (!payer) continue;
    // 1. Large single deal: a per-currency threshold when set, otherwise the SAR equivalent.
    const perCurrency = rules.largeDealByCurrency[d.currency as keyof AmlRules["largeDealByCurrency"]];
    if (perCurrency != null ? d.amount >= perCurrency : amountSar != null && amountSar >= rules.largeDealSar)
      add({ rule: "large_deal", subjectUserId: payer, dealId: d.id, severity: "medium", dedupeKey: `large_deal:${d.id}`, details: { ref: d.ref, amount: d.amount, currency: d.currency, amount_sar: amountSar, threshold: perCurrency ?? rules.largeDealSar, counterparty: d.seller_id } });
    // 5. Cross-border with a high-risk country (party countries or the deal's supplier/delivery countries).
    const countries = [cc(d.supplier_country), cc(d.delivery_country), cc(d.buyer_id ? parties.get(d.buyer_id)?.country : null), cc(d.seller_id ? parties.get(d.seller_id)?.country : null)].filter((c): c is string => !!c);
    const crossBorder = new Set(countries).size > 1;
    const risky = countries.filter((c) => highRisk.has(c));
    if (crossBorder && risky.length)
      add({ rule: "high_risk_cross_border", subjectUserId: payer, dealId: d.id, severity: "high", dedupeKey: `high_risk_country:${d.id}`, details: { ref: d.ref, countries: [...new Set(countries)], high_risk: [...new Set(risky)], counterparty: d.seller_id } });
    // 6. New account with a high amount (either party's account younger than newAccountDays when the deal was created).
    for (const pid of [d.buyer_id, d.seller_id]) {
      const p = pid ? parties.get(pid) : undefined;
      if (!p || amountSar == null) continue;
      const age = t(d.created_at) - t(p.created_at);
      if (Number.isFinite(age) && age >= 0 && age < rules.newAccountDays * DAY && amountSar >= rules.newAccountAmountSar)
        add({ rule: "new_account_high_amount", subjectUserId: p.id, dealId: d.id, severity: "medium", dedupeKey: `new_account:${d.id}:${p.id}`, details: { ref: d.ref, account_age_days: Math.floor(age / DAY), amount_sar: Math.round(amountSar) } });
    }
  }

  // Per-party windows.
  const byParty = new Map<string, MonDeal[]>();
  for (const d of live) for (const pid of new Set([d.buyer_id, d.seller_id].filter((x): x is string => !!x))) byParty.set(pid, [...(byParty.get(pid) ?? []), d]);
  for (const [pid, list] of byParty) {
    const sorted = [...list].sort((a, b) => t(a.created_at) - t(b.created_at));
    // 2. Velocity: velocityCount deals within velocityHours.
    for (let i = 0; i < sorted.length; i++) {
      const end = t(sorted[i]!.created_at);
      const inWindow = sorted.filter((x) => t(x.created_at) <= end && t(x.created_at) > end - rules.velocityHours * HOUR);
      if (inWindow.length >= rules.velocityCount) {
        add({ rule: "velocity", subjectUserId: pid, dealId: sorted[i]!.id, severity: "medium", dedupeKey: `velocity:${pid}:${day(end)}`, details: { deals: inWindow.map((x) => x.ref), hours: rules.velocityHours, count: inWindow.length } });
      }
    }
    // 3. Structuring: structuringCount deals within structuringDays, each just under the threshold (band below it).
    const low = rules.structuringThresholdSar * (1 - rules.structuringBandPct / 100);
    const near = sorted.filter((x) => { const s = sar(x); return s != null && s >= low && s < rules.structuringThresholdSar; });
    for (let i = 0; i < near.length; i++) {
      const end = t(near[i]!.created_at);
      const win = near.filter((x) => t(x.created_at) <= end && t(x.created_at) > end - rules.structuringDays * DAY);
      if (win.length >= rules.structuringCount)
        add({ rule: "structuring", subjectUserId: pid, dealId: near[i]!.id, severity: "high", dedupeKey: `structuring:${pid}:${bucket(end, rules.structuringDays * DAY)}`, details: { deals: win.map((x) => x.ref), threshold_sar: rules.structuringThresholdSar, band_pct: rules.structuringBandPct, total_sar: Math.round(win.reduce((s, x) => s + (sar(x) ?? 0), 0)) } });
    }
  }

  // 4. Same counterparties repeatedly (unordered pair) within repeatPairDays.
  const byPair = new Map<string, MonDeal[]>();
  for (const d of live) {
    if (!d.buyer_id || !d.seller_id) continue;
    const key = [d.buyer_id, d.seller_id].sort().join(":");
    byPair.set(key, [...(byPair.get(key) ?? []), d]);
  }
  for (const [key, list] of byPair) {
    const sorted = [...list].sort((a, b) => t(a.created_at) - t(b.created_at));
    for (let i = 0; i < sorted.length; i++) {
      const end = t(sorted[i]!.created_at);
      const win = sorted.filter((x) => t(x.created_at) <= end && t(x.created_at) > end - rules.repeatPairDays * DAY);
      if (win.length >= rules.repeatPairCount) {
        const [a] = key.split(":");
        add({ rule: "repeat_counterparties", subjectUserId: sorted[i]!.buyer_id ?? a!, dealId: sorted[i]!.id, severity: "low", dedupeKey: `repeat_pair:${key}:${bucket(end, rules.repeatPairDays * DAY)}`, details: { deals: win.map((x) => x.ref), days: rules.repeatPairDays, parties: key.split(":") } });
      }
    }
  }

  // 7. Repeated failed payments per payer.
  const failed = new Map<string, number[]>();
  for (const f of input.failedPayments) { const ts = t(f.created_at); if (Number.isFinite(ts)) failed.set(f.user_id, [...(failed.get(f.user_id) ?? []), ts]); }
  for (const [uid, times] of failed) {
    const sorted = times.sort((a, b) => a - b);
    for (const end of sorted) {
      const n = sorted.filter((x) => x <= end && x > end - rules.failedPaymentHours * HOUR).length;
      if (n >= rules.failedPaymentCount) add({ rule: "failed_payments", subjectUserId: uid, dealId: null, severity: "medium", dedupeKey: `failed_payments:${uid}:${day(end)}`, details: { count: n, hours: rules.failedPaymentHours } });
    }
  }

  // 8. Quick cancel/refund after funding (possible layering): a refund within quickRefundHours of a confirmed funding.
  const dealById = new Map(live.map((d) => [d.id, d] as const));
  const fundedAt = new Map<string, number>();
  for (const x of transactions) if (x.kind === "funding" && x.status === "succeeded") { const ts = t(x.created_at); const cur = fundedAt.get(x.deal_id); if (Number.isFinite(ts) && (cur == null || ts < cur)) fundedAt.set(x.deal_id, ts); }
  for (const x of transactions) {
    if (x.kind !== "refund" || !["pending", "processing", "succeeded"].includes(x.status)) continue;
    const f = fundedAt.get(x.deal_id), d = dealById.get(x.deal_id);
    const gap = t(x.created_at) - (f ?? NaN);
    if (d && Number.isFinite(gap) && gap >= 0 && gap <= rules.quickRefundHours * HOUR && (d.buyer_id ?? d.seller_id))
      add({ rule: "quick_refund_after_funding", subjectUserId: (d.buyer_id ?? d.seller_id)!, dealId: d.id, severity: "medium", dedupeKey: `quick_refund:${d.id}`, details: { ref: d.ref, hours_after_funding: Math.round(gap / HOUR) } });
  }

  // 9. Payout account holder name differs from the verified person/business name.
  for (const p of parties.values()) {
    if (!p.payoutName || !p.verifiedName) continue;
    const score = nameSimilarity(p.payoutName, p.verifiedName);
    if (score < rules.payoutNameMinScore)
      add({ rule: "payout_name_mismatch", subjectUserId: p.id, dealId: null, severity: "high", dedupeKey: `payout_name:${p.id}:${normalizeName(p.payoutName).slice(0, 80)}`, details: { payout_name: p.payoutName, verified_name: p.verifiedName, score } });
  }

  return [...out.values()];
}
