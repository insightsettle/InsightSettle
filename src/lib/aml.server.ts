/**
 * AML orchestration on the database (service role, after the staff guard or inside server-owned money steps).
 *
 * - screenParty: builds subjects (person, business, authorised person, payout account holder), runs every connected
 *   screening provider, records aml_screenings, and on a potential match opens/reuses a case with a money hold.
 * - amlMoneyGate: called before funding acceptance, release and payout; refuses while a party is on hold.
 * - runAmlJobs: scheduled (10-minute job): rescreen parties that are due, run the monitoring rules, refresh ratings.
 *
 * Until migration 0051 is applied the tables do not exist: the gate then skips with a warning (no change to today's money
 * flows) and staff screens say "not installed". Any other database error FAILS CLOSED for money steps.
 */
import { normalizeName } from "./aml/normalize";
import { rateParty } from "./aml/risk-rating";
import { effectiveRules, evaluateMonitoringRules, type AmlRules, type MonDeal, type MonParty } from "./aml/rules";
import { externalVendorStub, localListProvider, matchKey, runScreening, type ListEntry, type ScreeningMatch, type ScreeningSubject } from "./aml/screening";
import { MONEY_HOLD_MESSAGE } from "./aml/cases";
import { VERIFICATION_PAUSED_MESSAGE } from "./aml/access";

class VerificationPaused extends Error {}

type Admin = any;
/** A missing AML relation/function error (only these can mean "not installed"; everything else fails closed). */
export function isAmlNotInstalled(error: unknown): boolean {
  const e = error as { message?: string; code?: string } | null;
  if (!e) return false;
  const msg = String(e.message ?? "");
  if (e.code === "42P01" || e.code === "PGRST205") return /\b(aml_[a-z_]+|party_risk_ratings)\b/.test(msg);
  if (e.code === "PGRST202" || e.code === "42883") return /\baml_[a-z_]+\b/.test(msg);
  return false;
}
/** Thrown when an AML table or function looked missing; confirmed with confirmNotInstalled before failing open. */
export class AmlNotInstalled extends Error { constructor() { super("AML tables are not installed yet (migration 0051)."); } }

function must<T>(r: { data: T; error: any }): T {
  if (r.error) { if (isAmlNotInstalled(r.error)) throw new AmlNotInstalled(); throw new Error(String(r.error.message ?? "Database error")); }
  return r.data;
}

/**
 * Explicit check (to_regclass on every AML table, migration 0051): true only when the AML tables are really absent.
 * If the probe function itself is missing the migration is not applied. Any other answer means installed: fail closed.
 */
export async function confirmNotInstalled(admin: Admin): Promise<boolean> {
  try {
    // 'all' | 'none' | 'partial' over every required AML table; only 'none' means "not installed". Partial fails closed.
    const { data, error } = await admin.rpc("aml_install_state");
    if (error) return (error.code === "PGRST202" || error.code === "42883") && /aml_install_state/.test(String(error.message ?? ""));
    return data === "none";
  } catch {
    return false;
  }
}
async function notInstalled(admin: Admin, e: unknown) {
  return e instanceof AmlNotInstalled && (await confirmNotInstalled(admin));
}

export async function loadRules(admin: Admin): Promise<{ rules: AmlRules; valid: boolean; retentionYears: number; mfaReleaseThresholdSar: number | null; installed: boolean }> {
  const { data, error } = await admin.from("platform_settings").select("aml_rules, record_retention_years, customer_mfa_release_threshold_sar").eq("id", true).maybeSingle();
  if (error) return { ...effectiveRules(null), retentionYears: 10, mfaReleaseThresholdSar: null, installed: false };
  return { ...effectiveRules(data?.aml_rules), retentionYears: Number(data?.record_retention_years ?? 10), mfaReleaseThresholdSar: data?.customer_mfa_release_threshold_sar == null ? null : Number(data.customer_mfa_release_threshold_sar), installed: true };
}

export async function loadListEntries(admin: Admin): Promise<ListEntry[]> {
  const rows: ListEntry[] = [];
  for (let from = 0; ; from += 1000) {
    const data = must(await admin.from("aml_list_entries").select("id, list_code, category, name, aliases, country, date_of_birth, reference, active").eq("active", true).order("id").range(from, from + 999)) as ListEntry[];
    rows.push(...data);
    if (data.length < 1000 || rows.length >= 50_000) return rows;
  }
}

/** Everything about a party that is screened. Beneficial-owner fields do not exist yet; the authorised person is screened. */
export async function subjectsFor(admin: Admin, userId: string, kinds?: ScreeningSubject["kind"][]): Promise<ScreeningSubject[]> {
  const [p, b, pay] = await Promise.all([
    admin.from("profiles").select("full_name, country, nationality, nationality_code, date_of_birth, account_type").eq("id", userId).maybeSingle(),
    admin.from("business_profiles").select("legal_name, country, authorized_person").eq("user_id", userId).maybeSingle(),
    admin.from("payout_accounts").select("account_name, country").eq("user_id", userId).maybeSingle(),
  ]);
  const out: ScreeningSubject[] = [];
  const want = (k: ScreeningSubject["kind"]) => !kinds || kinds.includes(k);
  // Nationality: the ISO code from the form (or a free-text value that already is a 2-letter code); never the residence.
  const nationality = p.data?.nationality_code ?? (/^[A-Za-z]{2}$/.test(String(p.data?.nationality ?? "").trim()) ? String(p.data!.nationality).trim().toUpperCase() : null);
  if (p.data?.full_name && want("person")) out.push({ userId, kind: "person", name: p.data.full_name, country: p.data.country ?? null, nationality, dateOfBirth: p.data.date_of_birth ?? null });
  if (b.data?.legal_name && want("business")) out.push({ userId, kind: "business", name: b.data.legal_name, country: b.data.country ?? null });
  if (b.data?.authorized_person && want("authorised_person")) out.push({ userId, kind: "authorised_person", name: b.data.authorized_person, country: b.data.country ?? null });
  if (pay.data?.account_name && want("payout_account")) out.push({ userId, kind: "payout_account", name: pay.data.account_name, country: pay.data.country ?? null });
  return out;
}

export type Trigger = "onboarding" | "identity_verification" | "business_verification" | "payout_verification" | "pre_funding" | "pre_release" | "rescreen" | "manual";
export type ScreenResult = { result: "clear" | "potential_match"; screeningId: string; caseId: string | null; caseRef: string | null; flags: { pep: boolean; highRiskCountry: boolean } };

/** Lists and rules loaded ONCE and indexed, then reused for every party of a job run or a money step. */
export type ScreeningContext = { rules: AmlRules; entries: ListEntry[]; provider: ReturnType<typeof localListProvider> };
export async function screeningContext(admin: Admin): Promise<ScreeningContext> {
  const [{ rules }, entries] = await Promise.all([loadRules(admin), loadListEntries(admin)]);
  return { rules, entries, provider: localListProvider(entries, { threshold: rules.matchThreshold, holdThreshold: rules.holdThreshold, crossScriptReviewThreshold: rules.crossScriptReviewThreshold, cache: true }) };
}

export async function screenParty(admin: Admin, userId: string, trigger: Trigger, actorId: string | null, notify?: { notifyUsers: Function; staffUserIds: Function }, context?: ScreeningContext): Promise<ScreenResult> {
  const [ctx, subjects] = await Promise.all([context ?? screeningContext(admin), subjectsFor(admin, userId)]);
  const { rules, entries } = ctx;
  const outcome = await runScreening([ctx.provider, externalVendorStub], subjects);
  // Matches two staff members already decided (discounted, or confirmed and then handled) are recorded but never re-raised:
  // keyed by list + listed name + screened name, so a list replace (new entry ids) or a lifted hold does not undo the decision.
  const decided = must(await admin.from("aml_screenings").select("matches").eq("subject_user_id", userId).in("disposition", ["discounted", "confirmed_match"]).limit(500)) as { matches: ScreeningMatch[] }[];
  const known = new Set(decided.flatMap((s) => (s.matches ?? []).filter((m) => m.basis === "name").map(matchKey)));
  const matches = outcome.matches.map((m) => ({ ...m, suppressed: m.basis === "name" && known.has(matchKey(m)) }));
  const strong = matches.filter((m) => m.basis === "name" && m.strength === "strong" && !m.suppressed);
  const review = matches.filter((m) => m.basis === "name" && m.strength === "review" && !m.suppressed);
  const result = strong.length ? "potential_match" : "clear";
  const [row] = must(await admin.from("aml_screenings").insert({
    subject_user_id: userId, trigger, result, top_score: strong.reduce((x, m) => Math.max(x, m.score), 0),
    subjects: subjects.map((s) => ({ kind: s.kind, name: s.name, country: s.country })), matches, flags: outcome.flags,
    providers: [...outcome.providers, { id: "lists", entries: entries.length }], created_by: actorId,
  }).select("id")) as { id: string }[];
  let caseId: string | null = null, caseRef: string | null = null;
  if (strong.length) {
    caseId = String(must(await admin.rpc("aml_open_screening_case", { _subject: userId, _screening: row!.id, _title: `High: potential ${strong[0]!.category} match${strong.some((m) => m.dob === "match") ? " (same date of birth)" : ""}, ${trigger.replace(/_/g, " ")}` })));
    const c = must(await admin.from("aml_cases").select("ref").eq("id", caseId).maybeSingle()) as { ref: string } | null;
    caseRef = c?.ref ?? null;
    if (notify) {
      // Staff only. The customer is never told about a screening match (no tipping off).
      await notify.notifyUsers(admin, { title: `AML review needed — ${caseRef ?? "new case"}`, body: "A potential screening match is waiting for review by two staff members. Money steps for this party are on hold.", kind: "system", recipients: await notify.staffUserIds(admin) }).catch(() => undefined);
    }
  }
  if (review.length) {
    // Weaker matches: one alert per listed name for staff review; money is not held.
    must(await admin.from("aml_alerts").upsert(review.map((m) => ({
      rule_code: "screening_review", subject_user_id: userId, deal_id: null, severity: m.category === "pep" ? "medium" : "low",
      details: { screening_id: row!.id, list_code: m.listCode, category: m.category, score: m.score, dob: m.dob ?? "unknown", nationality: m.nationality ?? "unknown" },
      dedupe_key: `screening:${userId}:${matchKey(m)}`.slice(0, 300),
    })), { onConflict: "dedupe_key", ignoreDuplicates: true }));
  }
  await rateAndStore(admin, userId, rules, true).catch((e) => console.warn("risk rating failed", e instanceof Error ? e.message : "error"));
  return { result, screeningId: row!.id, caseId, caseRef, flags: outcome.flags };
}

/** Parties among userIds whose money steps are on hold (an AML case with holds_money). */
export async function partiesOnHold(admin: Admin, userIds: (string | null | undefined)[]): Promise<Set<string>> {
  const ids = [...new Set(userIds.filter((x): x is string => !!x))];
  if (!ids.length) return new Set();
  const rows = must(await admin.from("aml_cases").select("subject_user_id").in("subject_user_id", ids).eq("holds_money", true)) as { subject_user_id: string }[];
  return new Set(rows.map((r) => r.subject_user_id));
}

export type GateResult = { ok: true; installed: boolean } | { ok: false; message: string };

/**
 * Money step gate (funding acceptance, release, payout). Optionally screens parties first:
 *  - screen: always rescreen these parties now (before a release);
 *  - screenIfNever: screen only parties never screened (before funding).
 */
export async function amlMoneyGate(admin: Admin, input: { userIds: (string | null | undefined)[]; step: "funding" | "release" | "payout"; screen?: string[]; screenIfNever?: string[]; actorId?: string | null; trigger?: Trigger }): Promise<GateResult> {
  try {
    const trigger: Trigger = input.trigger ?? (input.step === "funding" ? "pre_funding" : "pre_release");
    let ctx: ScreeningContext | undefined;
    const context = async () => (ctx ??= await screeningContext(admin));
    for (const uid of new Set(input.screen ?? [])) await screenParty(admin, uid, trigger, input.actorId ?? null, undefined, await context());
    for (const uid of new Set(input.screenIfNever ?? [])) {
      const prior = must(await admin.from("aml_screenings").select("id").eq("subject_user_id", uid).limit(1)) as unknown[];
      if (!prior.length) await screenParty(admin, uid, trigger, input.actorId ?? null, undefined, await context());
    }
    const held = await partiesOnHold(admin, input.userIds);
    return held.size ? { ok: false, message: MONEY_HOLD_MESSAGE } : { ok: true, installed: true };
  } catch (e) {
    if (await notInstalled(admin, e)) { console.warn("AML gate skipped: migration 0051 not applied"); return { ok: true, installed: false }; }
    console.error("AML gate failed closed", e instanceof Error ? e.message : "error");
    return { ok: false, message: "A compliance check could not be completed right now. Please try again shortly. · تعذّر إكمال فحص الامتثال الآن. حاول مجددًا بعد قليل." };
  }
}

/** Throwing variant for server functions that report errors by throwing. */
export async function assertAmlMoneyStep(admin: Admin, input: Parameters<typeof amlMoneyGate>[1]) {
  const g = await amlMoneyGate(admin, input);
  if (!g.ok) throw new Error(g.message);
}

/** Deal ids whose buyer or seller is on hold (used to keep held payouts out of the confirmation sweep). */
export async function heldDealIds(admin: Admin, dealIds: string[]): Promise<Set<string>> {
  if (!dealIds.length) return new Set();
  try {
    const deals = must(await admin.from("deals").select("id, buyer_id, seller_id").in("id", dealIds)) as { id: string; buyer_id: string | null; seller_id: string | null }[];
    // Auction payouts: the owner and organiser legs (split beneficiaries) count too.
    const splits = must(await admin.from("deal_payout_splits").select("deal_id, beneficiary_id").in("deal_id", dealIds)) as { deal_id: string; beneficiary_id: string | null }[];
    const held = await partiesOnHold(admin, [...deals.flatMap((d) => [d.buyer_id, d.seller_id]), ...splits.map((x) => x.beneficiary_id)]);
    const heldIds = new Set(deals.filter((d) => (d.buyer_id && held.has(d.buyer_id)) || (d.seller_id && held.has(d.seller_id))).map((d) => d.id));
    for (const x of splits) if (x.beneficiary_id && held.has(x.beneficiary_id)) heldIds.add(x.deal_id);
    return heldIds;
  } catch (e) {
    if (await notInstalled(admin, e)) return new Set();
    throw e;
  }
}

async function sarRates(admin: Admin): Promise<Record<string, number>> {
  const rows = must(await admin.from("fx_rates").select("code, provider_rate")) as { code: string; provider_rate: number }[];
  return Object.fromEntries(rows.map((r) => [r.code, Number(r.provider_rate)]));
}

/** Recomputes and stores a party's risk rating; sets the next rescreen date. */
export async function rateAndStore(admin: Admin, userId: string, rules: AmlRules, screenedNow = false) {
  const since = new Date(Date.now() - 365 * 86_400_000).toISOString();
  const [p, b, screenings, cases, alerts, deals, prior, rates, lists] = await Promise.all([
    admin.from("profiles").select("verification_status, account_type, country, nationality, nationality_code").eq("id", userId).maybeSingle(),
    admin.from("business_profiles").select("verification_status, country").eq("user_id", userId).maybeSingle(),
    admin.from("aml_screenings").select("flags, result, disposition, created_at").eq("subject_user_id", userId).order("created_at", { ascending: false }).limit(20),
    admin.from("aml_cases").select("status, decision, holds_money, origin").eq("subject_user_id", userId),
    admin.from("aml_alerts").select("severity, status").eq("subject_user_id", userId).neq("status", "closed"),
    admin.from("deals").select("amount, currency").or(`buyer_id.eq.${userId},seller_id.eq.${userId}`).gte("created_at", since).limit(1000),
    admin.from("party_risk_ratings").select("last_screened_at").eq("user_id", userId).maybeSingle(),
    sarRates(admin),
    admin.from("aml_list_entries").select("country").eq("category", "high_risk_country").eq("active", true),
  ]);
  for (const r of [screenings, cases, alerts, prior, lists]) must(r as any);
  const hrc = new Set([...rules.highRiskCountries, ...((lists.data ?? []) as { country: string }[]).map((x) => x.country)]);
  const countries = [p.data?.country, p.data?.nationality_code, p.data?.nationality, b.data?.country].map((c) => String(c ?? "").toUpperCase());
  const latest = (screenings.data ?? [])[0] as { flags?: { pep?: boolean; highRiskCountry?: boolean } } | undefined;
  const rating = rateParty({
    kycStatus: p.data?.verification_status ?? null,
    businessStatus: p.data?.account_type === "business" ? (b.data?.verification_status ?? "pending") : null,
    highRiskCountry: countries.some((c) => hrc.has(c)) || !!latest?.flags?.highRiskCountry,
    pep: (screenings.data ?? []).some((s: any) => s.flags?.pep && s.disposition !== "discounted"),
    confirmedMatch: (cases.data ?? []).some((c: any) => c.decision === "confirmed_match"),
    openPotentialMatch: (cases.data ?? []).some((c: any) => c.origin === "screening" && c.status !== "closed" && !c.decision),
    maxDealSar: ((deals.data ?? []) as { amount: number; currency: string }[]).reduce((m, d) => Math.max(m, Number(d.amount) * (rates[d.currency] ?? 0)), 0),
    openAlerts: (alerts.data ?? []).length,
    highAlerts: (alerts.data ?? []).filter((a: any) => a.severity === "high").length,
  }, rules);
  const lastScreened = screenedNow ? new Date().toISOString() : (prior.data?.last_screened_at ?? null);
  const base = lastScreened ? Date.parse(lastScreened) : Date.now();
  must(await admin.from("party_risk_ratings").upsert({
    user_id: userId, level: rating.level, score: rating.score, factors: rating.factors, edd_required: rating.eddRequired,
    last_screened_at: lastScreened, next_rescreen_at: new Date(base + rating.rescreenDays * 86_400_000).toISOString(), computed_at: new Date().toISOString(),
  }, { onConflict: "user_id" }));
  return rating;
}

/** Scheduled job: rescreen due parties, evaluate monitoring rules, refresh ratings of parties with new alerts. */
/** Parties screened per 10-minute run: small enough for the Workers CPU limit (lists are loaded and indexed once). */
export const RESCREEN_BATCH = 10;

export async function runAmlJobs(admin: Admin, notify?: { notifyUsers: Function; staffUserIds: Function }, opts: { rescreenLimit?: number } = {}) {
  try {
    const { rules } = await loadRules(admin);
    const due = must(await admin.rpc("aml_parties_due", { _limit: opts.rescreenLimit ?? RESCREEN_BATCH })) as { user_id: string }[];
    const ctx = due.length ? await screeningContext(admin) : undefined;
    let screened = 0, matches = 0;
    for (const { user_id } of due) {
      try {
        // Never screened before = onboarding screening; otherwise the periodic rescreen.
        const prior = must(await admin.from("aml_screenings").select("id").eq("subject_user_id", user_id).limit(1)) as unknown[];
        const r = await screenParty(admin, user_id, prior.length ? "rescreen" : "onboarding", null, notify, ctx);
        screened++; if (r.result === "potential_match") matches++;
      } catch (e) { if (e instanceof AmlNotInstalled) throw e; console.error("rescreen failed", user_id, e instanceof Error ? e.message : "error"); }
    }
    const alerts = await runMonitoring(admin, rules);
    return { installed: true, screened, matches, alerts };
  } catch (e) {
    if (await notInstalled(admin, e)) return { installed: false, screened: 0, matches: 0, alerts: 0 };
    throw e;
  }
}

export async function runMonitoring(admin: Admin, rules: AmlRules) {
  const lookbackDays = Math.min(90, Math.max(rules.velocityHours / 24, rules.structuringDays, rules.repeatPairDays, rules.quickRefundHours / 24, rules.failedPaymentHours / 24, rules.newAccountDays, 1));
  const since = new Date(Date.now() - lookbackDays * 86_400_000).toISOString();
  const deals = must(await admin.from("deals").select("id, ref, buyer_id, seller_id, amount, currency, created_at, supplier_country, delivery_country, status").gte("created_at", since).order("created_at", { ascending: false }).limit(5000)) as any[];
  const dealIds = deals.map((d) => d.id);
  const partyIds = [...new Set(deals.flatMap((d) => [d.buyer_id, d.seller_id]).filter(Boolean))] as string[];
  const chunk = <T,>(a: T[], n = 200) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
  const txs: any[] = [], profiles: any[] = [], businesses: any[] = [], payouts: any[] = [];
  for (const ids of chunk(dealIds)) txs.push(...(must(await admin.from("deal_transactions").select("deal_id, kind, status, created_at").in("deal_id", ids)) as any[]));
  for (const ids of chunk(partyIds)) {
    profiles.push(...(must(await admin.from("profiles").select("id, created_at, country, full_name, account_type").in("id", ids)) as any[]));
    businesses.push(...(must(await admin.from("business_profiles").select("user_id, legal_name").in("user_id", ids)) as any[]));
    payouts.push(...(must(await admin.from("payout_accounts").select("user_id, account_name").in("user_id", ids)) as any[]));
  }
  const parties = new Map<string, MonParty>(profiles.map((p) => {
    const business = businesses.find((b) => b.user_id === p.id)?.legal_name ?? null;
    return [p.id, { id: p.id, created_at: p.created_at, country: p.country ?? null, verifiedName: p.account_type === "business" && business ? business : (p.full_name ?? null), payoutName: payouts.find((x) => x.user_id === p.id)?.account_name ?? null }];
  }));
  const byDeal = new Map(deals.map((d) => [d.id, d] as const));
  const failedPayments = txs.filter((t) => t.kind === "funding" && t.status === "failed").map((t) => ({ user_id: byDeal.get(t.deal_id)?.buyer_id, deal_id: t.deal_id, created_at: t.created_at })).filter((f) => f.user_id);
  const lists = must(await admin.from("aml_list_entries").select("country").eq("category", "high_risk_country").eq("active", true)) as { country: string }[];
  const drafts = evaluateMonitoringRules({
    deals: deals.map((d): MonDeal => ({ ...d, amount: Number(d.amount) })), transactions: txs, parties, failedPayments,
    sarPerUnit: await sarRates(admin), highRiskCountries: new Set(lists.map((l) => l.country)), rules,
  });
  if (!drafts.length) return 0;
  const rows = drafts.map((a) => ({ rule_code: a.rule, subject_user_id: a.subjectUserId, deal_id: a.dealId, severity: a.severity, details: a.details, dedupe_key: a.dedupeKey }));
  const inserted = must(await admin.from("aml_alerts").upsert(rows, { onConflict: "dedupe_key", ignoreDuplicates: true }).select("subject_user_id")) as { subject_user_id: string }[];
  for (const uid of new Set(inserted.map((r) => r.subject_user_id))) await rateAndStore(admin, uid, rules).catch(() => undefined);
  return inserted.length;
}

/** Screening when staff verify identity, business or payout details. A potential match stops the verification. */
export async function screenBeforeVerification(admin: Admin, userId: string, trigger: Extract<Trigger, "identity_verification" | "business_verification" | "payout_verification">, actorId: string, notify?: { notifyUsers: Function; staffUserIds: Function }, opts: { actorSeesAml?: boolean } = {}) {
  try {
    const r = await screenParty(admin, userId, trigger, actorId, notify);
    // Staff without AML access (support level) get a neutral message: no "match", no case reference.
    if (r.result === "potential_match" && opts.actorSeesAml === false) throw new VerificationPaused();
    if (r.result === "potential_match") throw new Error(`Screening found a potential match. Case ${r.caseRef ?? ""} is open for review by two staff members; verify after a decision. · وجد الفحص تطابقًا محتملًا. الحالة ${r.caseRef ?? ""} مفتوحة للمراجعة من موظفَين؛ وثّق بعد القرار.`);
    return r;
  } catch (e) {
    if (e instanceof VerificationPaused) throw new Error(VERIFICATION_PAUSED_MESSAGE);
    if (await notInstalled(admin, e)) return null;
    if (e instanceof AmlNotInstalled) throw new Error("A compliance check could not be completed right now. Please try again shortly.");
    throw e;
  }
}
