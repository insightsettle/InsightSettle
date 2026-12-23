import { describe, expect, it } from "vitest";

import { allowedDecisions, applyDecision, caseDecisionStep, canMoveStatus, type CaseRow } from "./cases";
import { nameSimilarity, normalizeName, skeleton, tokenSimilarity } from "./normalize";
import { rateParty } from "./risk-rating";
import { retentionUntil, underRetention } from "./retention";
import { DEFAULT_AML_RULES, effectiveRules, evaluateMonitoringRules, type MonDeal, type MonParty } from "./rules";
import { buildCaseFile, caseFileLines, maskIban } from "./sar";
import { DEFAULT_MATCH_THRESHOLD, externalVendorStub, localListProvider, matchKey, matchStrength, parseListCsv, runScreening, type ListEntry } from "./screening";

// Every name, list and country here is fictional ("XA"/"XB" are not real country codes).
const entry = (over: Partial<ListEntry>): ListEntry => ({ id: crypto.randomUUID(), list_code: "test_list", category: "sanctions", name: "", aliases: [], country: null, date_of_birth: null, reference: "REF-1", active: true, ...over });

describe("name normalisation (Arabic and Latin)", () => {
  it("unifies Arabic letter forms, removes diacritics, tatweel and the article", () => {
    expect(normalizeName("أَحْمَـــد الْقَمَرِي")).toBe(normalizeName("احمد القمري"));
    expect(normalizeName("Zaïd  Al-Qamar")).toBe("zaid qamar");
    expect(normalizeName("فاطمة")).toBe("فاطمه");
  });
  it("matches across scripts through consonant skeletons, capped so a cross-script match is never certain", () => {
    expect(skeleton("zaid")).toBe(skeleton("زيد"));
    expect(skeleton("qamar")).toBe(skeleton("قمر"));
    expect(nameSimilarity("Zaid Qamar", "زيد قمر")).toBeGreaterThanOrEqual(0.8);
    expect(nameSimilarity("Zaid Qamar", "زيد قمر")).toBeLessThan(0.95);
    expect(nameSimilarity("Abdulrahman Mansoori", "عبدالرحمن المنصوري")).toBeGreaterThanOrEqual(0.9);
    expect(nameSimilarity("Abdulrahman Mansoori", "عبدالرحمن المنصوري")).toBeLessThan(1);
  });
  it("H3: short cross-script skeletons never score 1.0 (QA: عمر علي vs Amir Ali)", () => {
    expect(skeleton("عمر")).toBe(skeleton("amir"));
    expect(tokenSimilarity("عمر", "Amir")).toBeLessThanOrEqual(0.8);
    expect(nameSimilarity("عمر علي", "Amir Ali")).toBeLessThan(DEFAULT_MATCH_THRESHOLD);
  });
  it("normalises Persian yeh and kaf (ی ک) like Arabic ي ك", () => {
    expect(normalizeName("علی کریم")).toBe(normalizeName("علي كريم"));
  });
  it("tolerates spelling variants but separates different names", () => {
    expect(nameSimilarity("Mohammed Fictional Trader", "Mohamed Fictional Trader")).toBeGreaterThan(0.9);
    expect(nameSimilarity("Zaid Qamar", "Layla Nour")).toBeLessThan(0.6);
  });
});

describe("screening providers", () => {
  const lists = [
    entry({ name: "Zaid Qamar", aliases: ["Zayd Kamar"], date_of_birth: "1980-01-01" }),
    entry({ name: "Huda Fictional", category: "pep", list_code: "pep_test" }),
    entry({ name: "Testland", category: "high_risk_country", country: "XA" }),
    entry({ name: "Inactive Person", active: false }),
  ];
  it("H3: an Arabic spelling with the SAME date of birth holds (strong); without a date of birth it is review-only", async () => {
    const r = await localListProvider(lists).screen([{ userId: "u", kind: "person", name: "زيد قمر", country: "SA", dateOfBirth: "1980-01-01" }]);
    expect(r.connected && r.result).toBe("potential_match");
    if (r.connected) expect(r.matches[0]).toMatchObject({ category: "sanctions", basis: "name", strength: "strong", dob: "match" });
    const noDob = await localListProvider(lists).screen([{ userId: "u", kind: "person", name: "زيد قمر", country: "SA" }]);
    expect(noDob.connected && noDob.result).toBe("clear");
  });
  it("H3: strength rules — corroboration needed for short names, contradictions never hold, PEP never holds", () => {
    const exact2 = { score: 1, entryCoverage: 1, entryTokens: 2, crossScript: false };
    const base = { category: "sanctions" as const, holdThreshold: 0.95, reviewThreshold: 0.88 };
    expect(matchStrength(exact2, { ...base, dob: "unknown", nationality: "unknown" })).toBe("review");
    expect(matchStrength(exact2, { ...base, dob: "match", nationality: "unknown" })).toBe("strong");
    expect(matchStrength(exact2, { ...base, dob: "unknown", nationality: "match" })).toBe("strong");
    expect(matchStrength(exact2, { ...base, dob: "conflict", nationality: "match" })).toBeNull();
    expect(matchStrength(exact2, { ...base, dob: "unknown", nationality: "conflict" })).toBe("review");
    expect(matchStrength({ ...exact2, entryTokens: 3 }, { ...base, dob: "unknown", nationality: "unknown" })).toBe("strong");
    expect(matchStrength({ ...exact2, entryTokens: 3, crossScript: true }, { ...base, dob: "unknown", nationality: "unknown" })).toBe("review");
    expect(matchStrength({ ...exact2, entryCoverage: 0.85 }, { ...base, dob: "match", nationality: "unknown" })).toBe("strong");
    expect(matchStrength({ ...exact2, entryCoverage: 0.7 }, { ...base, dob: "match", nationality: "unknown" })).toBeNull();
    expect(matchStrength(exact2, { ...base, category: "pep", dob: "match", nationality: "match" })).toBe("review");
  });
  it("M1: the suppression key is list + listed name + screened name (stable across a list replace)", () => {
    const a = { listCode: "l", entryName: "Zaid Qamar", matchedName: "Zayd", subjectKind: "person" as const, subjectName: "ZAID  qamar" };
    expect(matchKey(a)).toBe(matchKey({ ...a, subjectName: "Zaid Qamar" }));
    expect(matchKey(a)).not.toBe(matchKey({ ...a, listCode: "other" }));
  });
  it("PEP and high-risk country are flags; a country alone does not open a review", async () => {
    const pep = await localListProvider(lists).screen([{ userId: "u", kind: "person", name: "Huda Fictional", country: "SA" }]);
    expect(pep.connected && pep.flags.pep).toBe(true);
    const country = await localListProvider(lists).screen([{ userId: "u", kind: "business", name: "Unrelated Trading Co", country: "XA" }]);
    expect(country.connected && country.result).toBe("clear");
    expect(country.connected && country.flags.highRiskCountry).toBe(true);
  });
  it("a different date of birth lowers the score; inactive entries are ignored", async () => {
    const p = localListProvider(lists);
    const diff = await p.screen([{ userId: "u", kind: "person", name: "Zaid Qamar", country: null, dateOfBirth: "1999-05-05" }]);
    const same = await p.screen([{ userId: "u", kind: "person", name: "Zaid Qamar", country: null, dateOfBirth: "1980-01-01" }]);
    expect(diff.connected && same.connected && diff.topScore < same.topScore).toBe(true);
    const inactive = await p.screen([{ userId: "u", kind: "person", name: "Inactive Person", country: null }]);
    expect(inactive.connected && inactive.result).toBe("clear");
  });
  it("the external vendor stub is not connected, never clear, and is not trusted alone", async () => {
    expect(externalVendorStub.connected).toBe(false);
    expect((await externalVendorStub.screen([])).result).toBe("not_connected");
    await expect(runScreening([externalVendorStub], [])).rejects.toThrow(/No connected/);
    const r = await runScreening([localListProvider(lists), externalVendorStub], [{ userId: "u", kind: "person", name: "Layla Nour", country: null }]);
    expect(r.result).toBe("clear");
    expect(r.providers.find((p) => p.id === "external_vendor")).toEqual({ id: "external_vendor", connected: false, result: "not_connected" });
  });
});

describe("list CSV upload", () => {
  const header = "name,category,country,aliases,date_of_birth,reference";
  it("parses rows with quoted values and aliases", () => {
    const rows = parseListCsv(`${header}\n"Qamar, Zaid",sanctions,,Zayd Kamar|زيد قمر,1980-01-01,REF-9\nTestland,high_risk_country,xa,,,`);
    expect(rows).toEqual([
      { name: "Qamar, Zaid", category: "sanctions", country: null, aliases: ["Zayd Kamar", "زيد قمر"], date_of_birth: "1980-01-01", reference: "REF-9" },
      { name: "Testland", category: "high_risk_country", country: "XA", aliases: [], date_of_birth: null, reference: null },
    ]);
  });
  it("refuses a wrong header, category, country or date", () => {
    expect(() => parseListCsv("name,category\nA,sanctions")).toThrow(/template header/);
    expect(() => parseListCsv(`${header}\nA,terrorist,,,,`)).toThrow(/category/);
    expect(() => parseListCsv(`${header}\nA,sanctions,SAU,,,`)).toThrow(/two-letter/);
    expect(() => parseListCsv(`${header}\n,high_risk_country,,,,`)).toThrow(/country code/);
    expect(() => parseListCsv(`${header}\nA,pep,,,01/01/1980,`)).toThrow(/YYYY-MM-DD/);
  });
});

describe("transaction monitoring rules", () => {
  const H = 3_600_000, D = 24 * H, now = Date.parse("2026-12-20T12:00:00Z");
  const at = (msAgo: number) => new Date(now - msAgo).toISOString();
  let n = 0;
  const deal = (o: Partial<MonDeal>): MonDeal => ({ id: `d${++n}`, ref: `DL-${n}`, buyer_id: "b", seller_id: "s", amount: 1000, currency: "SAR", created_at: at(D), supplier_country: "SA", delivery_country: "SA", status: "held", ...o });
  const parties = new Map<string, MonParty>([
    ["b", { id: "b", created_at: at(400 * D), country: "SA", verifiedName: "Fictional Buyer", payoutName: null }],
    ["s", { id: "s", created_at: at(400 * D), country: "SA", verifiedName: "Fictional Seller Trading", payoutName: "Fictional Seller Trading" }],
  ]);
  const withNew = new Map(parties).set("new", { id: "new", created_at: at(3 * D), country: "SA", verifiedName: "New Fictional", payoutName: "Someone Else Entirely" });
  const run = (deals: MonDeal[], extra: Partial<Parameters<typeof evaluateMonitoringRules>[0]> = {}) =>
    evaluateMonitoringRules({ deals, transactions: [], parties, failedPayments: [], sarPerUnit: { SAR: 1, BHD: 9.9734 }, highRiskCountries: new Set(), rules: DEFAULT_AML_RULES, ...extra });
  const rules = (a: ReturnType<typeof run>) => a.map((x) => x.rule).sort();

  it("large deal by SAR equivalent and by a per-currency threshold", () => {
    expect(rules(run([deal({ amount: 40_000, currency: "BHD" })]))).toEqual(["large_deal"]);
    const perCurrency = { ...DEFAULT_AML_RULES, largeDealByCurrency: { BHD: 10_000 } };
    expect(rules(run([deal({ amount: 12_000, currency: "BHD" })], { rules: perCurrency }))).toEqual(["large_deal"]);
  });
  it("velocity, structuring and repeat counterparties", () => {
    const fast = Array.from({ length: 5 }, (_, i) => deal({ created_at: at(i * H), amount: 500 }));
    expect(rules(run(fast))).toContain("velocity");
    const split = Array.from({ length: 3 }, (_, i) => deal({ created_at: at(i * D), amount: 57_000, buyer_id: "b", seller_id: `x${i}` }));
    expect(rules(run(split))).toEqual(["structuring"]);
    const pair = Array.from({ length: 5 }, (_, i) => deal({ created_at: at(i * 3 * D), amount: 100 }));
    expect(rules(run(pair))).toEqual(["repeat_counterparties"]);
  });
  it("cross-border with a high-risk country, new account with a high amount, payout name mismatch", () => {
    expect(rules(run([deal({ supplier_country: "XA", delivery_country: "SA" })], { highRiskCountries: new Set(["XA"]) }))).toEqual(["high_risk_cross_border"]);
    // Domestic deal (all SA) with XA on the list: no cross-border alert.
    expect(rules(run([deal({})], { highRiskCountries: new Set(["XA"]) }))).toEqual([]);
    const a = run([deal({ buyer_id: "new", amount: 80_000, created_at: at(H) })], { parties: withNew });
    expect(rules(a)).toEqual(["new_account_high_amount", "payout_name_mismatch"]);
  });
  it("repeated failed payments and a quick refund after funding", () => {
    const failed = [1, 2, 3].map((i) => ({ user_id: "b", deal_id: null, created_at: at(i * H) }));
    expect(rules(run([], { failedPayments: failed }))).toEqual(["failed_payments"]);
    const d = deal({});
    const tx = [{ deal_id: d.id, kind: "funding", status: "succeeded", created_at: at(10 * H) }, { deal_id: d.id, kind: "refund", status: "succeeded", created_at: at(2 * H) }];
    expect(rules(run([d], { transactions: tx }))).toEqual(["quick_refund_after_funding"]);
  });
  it("dedupe keys are stable so the scheduled job can run repeatedly", () => {
    const d = deal({ amount: 400_000 });
    expect(run([d]).map((x) => x.dedupeKey)).toEqual(run([d]).map((x) => x.dedupeKey));
  });
  it("stored thresholds merge over defaults; invalid ones fall back to defaults", () => {
    expect(effectiveRules({ velocityCount: 9 }).rules.velocityCount).toBe(9);
    expect(effectiveRules({ velocityCount: -1 })).toEqual({ rules: DEFAULT_AML_RULES, valid: false });
    expect(effectiveRules({ unknownKey: 1 }).valid).toBe(false);
  });
});

describe("customer risk rating", () => {
  const base = { kycStatus: "verified", highRiskCountry: false, pep: false, confirmedMatch: false, openPotentialMatch: false, maxDealSar: 1000, openAlerts: 0, highAlerts: 0 };
  it("low for a verified ordinary customer; high with PEP, high-risk country or confirmed match; drives rescreen days and EDD", () => {
    expect(rateParty(base, DEFAULT_AML_RULES)).toMatchObject({ level: "low", eddRequired: false, rescreenDays: 365 });
    expect(rateParty({ ...base, pep: true }, DEFAULT_AML_RULES)).toMatchObject({ level: "high", eddRequired: true, rescreenDays: 30 });
    expect(rateParty({ ...base, highRiskCountry: true }, DEFAULT_AML_RULES).level).toBe("high");
    expect(rateParty({ ...base, confirmedMatch: true }, DEFAULT_AML_RULES)).toMatchObject({ level: "high", score: 100 });
    expect(rateParty({ ...base, kycStatus: "pending", openAlerts: 1 }, DEFAULT_AML_RULES)).toMatchObject({ level: "medium", rescreenDays: 180 });
  });
});

describe("case four-eyes rules (mirror of the database step)", () => {
  const c = (o: Partial<CaseRow>): CaseRow => ({ id: "c", status: "open", origin: "screening", holds_money: true, decision: null, proposed_decision: null, proposed_by: null, proposal_version: 0, ...o });
  it("available decisions follow the case state", () => {
    expect(allowedDecisions(c({}))).toEqual(["discount", "confirm_match", "close"]);
    expect(allowedDecisions(c({ origin: "alert", holds_money: false }))).toEqual(["close"]);
    expect(allowedDecisions(c({ status: "escalated", decision: "confirmed_match" }))).toEqual(["close", "lift_hold", "refund_only"]);
    // refund_only only while there are open deals where the matched party is the seller/beneficiary not yet covered (QA round 3 M2).
    expect(allowedDecisions(c({ status: "escalated", decision: "confirmed_match", refund_only_deals: [] }))).toEqual(["close", "lift_hold"]);
    expect(allowedDecisions(c({ status: "escalated", decision: "confirmed_match", refund_allowed: true, refund_only_deals: ["deal-2"] }))).toEqual(["close", "lift_hold", "refund_only"]);
    expect(applyDecision(c({ status: "escalated", decision: "confirmed_match" }), "refund_only")).toEqual({ status: "escalated", holds_money: true, decision: "confirmed_match" });
  });
  it("propose, then only a different person approves the same version", () => {
    expect(caseDecisionStep({ actorId: "a", decision: "discount", c: c({}) }).kind).toBe("propose");
    const proposed = c({ proposed_decision: "discount", proposed_by: "a", proposal_version: 2 });
    expect(caseDecisionStep({ actorId: "a", decision: "discount", c: proposed }).kind).toBe("refuse");
    expect(caseDecisionStep({ actorId: "b", decision: "discount", c: proposed, version: 1 }).kind).toBe("refuse");
    expect(caseDecisionStep({ actorId: "b", decision: "confirm_match", c: proposed }).kind).toBe("refuse");
    expect(caseDecisionStep({ actorId: "b", decision: "discount", c: proposed, version: 2 }).kind).toBe("approve");
  });
  it("outcomes: discount lifts the hold, confirm escalates and keeps it, close keeps a confirmed hold", () => {
    expect(applyDecision(c({}), "discount")).toEqual({ status: "closed", holds_money: false, decision: "discounted" });
    expect(applyDecision(c({}), "confirm_match")).toEqual({ status: "escalated", holds_money: true, decision: "confirmed_match" });
    expect(applyDecision(c({ status: "escalated", decision: "confirmed_match" }), "close")).toEqual({ status: "closed", holds_money: true, decision: "confirmed_match" });
    expect(applyDecision(c({ origin: "alert", holds_money: false }), "close")).toEqual({ status: "closed", holds_money: false, decision: "closed_no_action" });
    expect(canMoveStatus("open", "closed")).toBe(false);
    expect(canMoveStatus("open", "escalated")).toBe(true);
  });
});

describe("case file (prepared for the compliance officer, not filed)", () => {
  it("compiles parties, deals, ledger, timeline and documents; masks the IBAN; says it is not filed", () => {
    const f = buildCaseFile({
      case: { ref: "AML-TEST" }, subject: { id: "u", profile: { full_name: "Fictional Person" }, business: null, payout: { account_name: "Fictional Person", iban: "SA0000000000001234" }, rating: null },
      deals: [{ id: "d", ref: "DL-1", amount: 100, currency: "SAR" }, { id: "e", ref: "DL-2", amount: 50.5, currency: "SAR" }],
      transactions: [{ deal_id: "d", kind: "funding", amount: 100, currency: "SAR", status: "succeeded", created_at: "2026-12-01T10:00:00Z" }],
      ledger: [{ deal_id: "d", account: "escrow", debit: 100 }], events: [{ deal_id: "d", title: "Deal created", created_at: "2026-12-01T09:00:00Z" }],
      documents: [{ doc_type: "national_id", file_name: "id.pdf", status: "approved", file_path: "secret/path" }],
      screenings: [], alerts: [{ rule_code: "large_deal", severity: "medium", created_at: "2026-12-02T00:00:00Z" }], notes: [],
      preparedBy: "staff-1", preparedAt: "2026-12-20T00:00:00Z",
    });
    expect(f.status).toBe("prepared_not_filed");
    expect(f.disclaimer.en).toMatch(/Not filed/);
    expect(f.disclaimer.en).toMatch(/compliance officer/);
    expect(f.subject.payout?.["iban"]).toBe("••••1234");
    expect(f.documents[0]).not.toHaveProperty("file_path");
    expect(f.timeline.map((x) => x.source)).toEqual(["deal_event", "transaction", "alert"]);
    expect(f.totals.by_currency).toEqual({ SAR: 150.5 });
    expect(caseFileLines(f)[1]).toMatch(/Not filed/);
    expect(maskIban(null)).toBeNull();
    expect(JSON.stringify(f)).not.toMatch(/\breported\b/i);
  });
});

describe("record retention", () => {
  it("10 years after the relationship ends by default, never shorter; an active relationship is always retained", () => {
    expect(retentionUntil("2020-03-01T00:00:00Z").toISOString()).toBe("2030-03-01T00:00:00.000Z");
    expect(retentionUntil("2020-03-01T00:00:00Z", 5).toISOString()).toBe("2030-03-01T00:00:00.000Z");
    expect(underRetention(null)).toBe(true);
    expect(underRetention("2010-01-01T00:00:00Z", new Date("2026-12-20T00:00:00Z"))).toBe(false);
    expect(underRetention("2020-01-01T00:00:00Z", new Date("2026-12-20T00:00:00Z"))).toBe(true);
  });
});

describe("QA round 2: matching", () => {
  const e = (over: Partial<ListEntry>): ListEntry => ({ id: "x", list_code: "un", category: "sanctions", name: "Khalid Saad Al-Harbi", aliases: [], country: null, date_of_birth: null, reference: null, active: true, ...over });
  const screen = async (entry: ListEntry, s: { name: string; country?: string | null; nationality?: string | null; dateOfBirth?: string }) => {
    const o = await localListProvider([entry]).screen([{ userId: "u", kind: "person", country: null, ...s }]);
    if (!o.connected) throw new Error("not connected");
    return { result: o.result, m: o.matches[0] };
  };

  it("N1: residence is not nationality; a same-DOB sanctions match holds with high severity (QA repros)", async () => {
    const a = await screen(e({ name: "Omar Hussein", country: "SY", date_of_birth: "1970-01-01" }), { name: "Omar Hussein", country: "SA", dateOfBirth: "1970-01-01" });
    expect(a.result).toBe("potential_match");
    expect(a.m).toMatchObject({ strength: "strong", severity: "high", dob: "match", nationality: "unknown" });
    const b = await screen(e({ country: "YE", date_of_birth: "1965-03-12" }), { name: "Khalid Saad Al-Harbi", country: "AE", dateOfBirth: "1965-03-12" });
    expect(b.result).toBe("potential_match");
    // A DOB match outweighs even a different nationality code (dual nationality).
    const c = await screen(e({ name: "Omar Hussein", country: "SY", date_of_birth: "1970-01-01" }), { name: "Omar Hussein", nationality: "SA", dateOfBirth: "1970-01-01" });
    expect(c.result).toBe("potential_match");
  });

  it("N1: the nationality CODE corroborates a name-only match; a different code blocks the hold (alert only)", async () => {
    expect((await screen(e({ name: "Omar Hussein", country: "SY" }), { name: "Omar Hussein", nationality: "SY", country: "SA" })).result).toBe("potential_match");
    const diff = await screen(e({ name: "Omar Hussein", country: "SY" }), { name: "Omar Hussein", nationality: "EG", country: "SY" });
    expect(diff.result).toBe("clear");
    expect(diff.m?.strength).toBe("review");
  });

  it("N2: cross-script matches without a DOB create a review alert (QA repros)", async () => {
    const zq = await screen(e({ name: "Zaid Qamar" }), { name: "زيد قمر" });
    expect(zq).toMatchObject({ result: "clear", m: { strength: "review" } });
    const kh = await screen(e({}), { name: "خالد سعد الحربي" });
    expect(kh).toMatchObject({ result: "clear", m: { strength: "review" } });
  });

  it("L5: swapped name order is alert-only unless the DOB matches", async () => {
    const swapped = await screen(e({ name: "Saad Khalid Al-Harbi" }), { name: "Khalid Saad Al-Harbi" });
    expect(swapped).toMatchObject({ result: "clear", m: { strength: "review" } });
    const withDob = await screen(e({ name: "Saad Khalid Al-Harbi", date_of_birth: "1965-03-12" }), { name: "Khalid Saad Al-Harbi", dateOfBirth: "1965-03-12" });
    expect(withDob.result).toBe("potential_match");
    expect(matchStrength({ score: 1, entryCoverage: 1, entryTokens: 3, crossScript: false, ordered: false }, { category: "sanctions", dob: "unknown", nationality: "unknown", holdThreshold: 0.95, reviewThreshold: 0.88 })).toBe("review");
  });

  it("N6: the pre-filter keeps true matches and drops unrelated names", async () => {
    const entries = [e({ id: "a", name: "Zaid Qamar", aliases: ["Zayd Kamar"] }), e({ id: "b", name: "Layla Nour" })];
    const o = await localListProvider(entries).screen([{ userId: "u", kind: "person", name: "Zayd Qamar", country: null }]);
    expect(o.connected && o.matches.map((m) => m.entryId)).toEqual(["a"]);
  });
});
