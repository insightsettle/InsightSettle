import { describe, expect, it } from "vitest";

import { MONEY_HOLD_MESSAGE } from "./aml/cases";
import { amlMoneyGate, heldDealIds, isAmlNotInstalled, RESCREEN_BATCH, runAmlJobs, screenBeforeVerification, screenParty } from "./aml.server";
import { amlTables, fakeDataApi } from "./test-support/fake-data-api";

// Fictional people and lists only.
const BUYER = "buyer-1", SELLER = "seller-1", STAFF = "staff-1";
const DOB = "1980-01-01";
const list = (name: string, category = "sanctions", date_of_birth: string | null = DOB) => ({ id: crypto.randomUUID(), list_code: "test_list", category, name, aliases: [], country: null, date_of_birth, reference: "REF-T", active: true });
function setup(sellerName = "Layla Nour Trading", entries = [list("Zaid Qamar")], sellerDob: string | null = DOB) {
  const api = amlTables({
    aml_list_entries: entries,
    profiles: [
      { id: BUYER, full_name: "Fictional Buyer", verification_status: "verified", country: "SA", created_at: "2025-01-01T00:00:00Z" },
      { id: SELLER, full_name: sellerName, verification_status: "verified", country: "SA", date_of_birth: sellerDob, created_at: "2025-01-01T00:00:00Z" },
    ],
    deals: [{ id: "deal-1", ref: "DL-1", buyer_id: BUYER, seller_id: SELLER, amount: 1000, currency: "SAR", created_at: new Date().toISOString(), supplier_country: "SA", delivery_country: "SA", status: "held" }],
  });
  const sent: { recipients: unknown[]; title: string }[] = [];
  const notify = { notifyUsers: async (_a: unknown, n: { recipients: unknown[]; title: string }) => { sent.push(n); }, staffUserIds: async () => [STAFF] };
  return { api, notify, sent };
}

describe("AML money gate", () => {
  it("clear parties: the release goes ahead; both screenings and ratings are recorded", async () => {
    const { api } = setup();
    expect(await amlMoneyGate(api, { userIds: [BUYER, SELLER], step: "release", screen: [BUYER, SELLER] })).toEqual({ ok: true, installed: true });
    expect(api.tables["aml_screenings"]!.map((s) => [s["subject_user_id"], s["trigger"], s["result"]])).toEqual([[BUYER, "pre_release", "clear"], [SELLER, "pre_release", "clear"]]);
    expect(api.tables["party_risk_ratings"]!.map((r) => r["level"])).toEqual(["low", "low"]);
  });

  it("a strong match (Arabic spelling of a listed name, same date of birth) holds the money step, opens one case and tells staff only", async () => {
    const { api, notify, sent } = setup("زيد قمر");
    const r = await screenParty(api, SELLER, "pre_release", BUYER, notify);
    expect(r.result).toBe("potential_match");
    expect(api.tables["aml_cases"]).toHaveLength(1);
    expect(api.tables["aml_cases"]![0]).toMatchObject({ subject_user_id: SELLER, holds_money: true, origin: "screening" });
    expect(sent.map((n) => n.recipients)).toEqual([[STAFF]]);
    const gate = await amlMoneyGate(api, { userIds: [BUYER, SELLER], step: "release", screen: [SELLER] });
    expect(gate).toEqual({ ok: false, message: MONEY_HOLD_MESSAGE });
    expect(api.tables["aml_cases"]).toHaveLength(1);
    expect(MONEY_HOLD_MESSAGE).not.toMatch(/sanction|match|list/i);
  });

  it("a match staff already discounted (same listed name, same screened name) is not raised again", async () => {
    const { api } = setup("Zaid Qamar");
    await screenParty(api, SELLER, "pre_release", null);
    const s = api.tables["aml_screenings"]![0]!; s["disposition"] = "discounted";
    const c = api.tables["aml_cases"]![0]!; c["status"] = "closed"; c["holds_money"] = false;
    const again = await screenParty(api, SELLER, "rescreen", null);
    expect(again.result).toBe("clear");
    expect(api.tables["aml_screenings"]![1]!["matches"][0]).toMatchObject({ suppressed: true });
  });

  it("funding screens only parties never screened before", async () => {
    const { api } = setup();
    await amlMoneyGate(api, { userIds: [BUYER, SELLER], step: "funding", screenIfNever: [BUYER, SELLER] });
    await amlMoneyGate(api, { userIds: [BUYER, SELLER], step: "funding", screenIfNever: [BUYER, SELLER] });
    expect(api.tables["aml_screenings"]!.map((s) => s["trigger"])).toEqual(["pre_funding", "pre_funding"]);
  });

  it("before migration 0051 the gate is skipped (no change to today's flows); any other error fails closed", async () => {
    const none = fakeDataApi({ platform_settings: [{ id: true }], profiles: [] });
    expect(await amlMoneyGate(none, { userIds: [BUYER], step: "release", screen: [BUYER] })).toEqual({ ok: true, installed: false });
    const { api } = setup();
    const broken = { ...api, from: (t: string) => (t === "aml_cases" ? { select: () => ({ in: () => ({ eq: async () => ({ data: null, error: { message: "connection reset" } }) }) }) } : api.from(t)) };
    const gate = await amlMoneyGate(broken, { userIds: [BUYER], step: "payout" });
    expect(gate.ok).toBe(false);
  });

  it("staff verification is stopped by a potential match and names the case", async () => {
    const { api, notify } = setup("Zaid Qamar");
    await expect(screenBeforeVerification(api, SELLER, "payout_verification", STAFF, notify)).rejects.toThrow(/potential match. Case AML-1/);
    expect(await heldDealIds(api, ["deal-1"])).toEqual(new Set(["deal-1"]));
  });
});

describe("scheduled AML jobs", () => {
  it("screens new parties (onboarding), raises monitoring alerts once, and stays idempotent", async () => {
    const { api } = setup();
    api.tables["deals"]!.push({ id: "deal-2", ref: "DL-2", buyer_id: BUYER, seller_id: SELLER, amount: 400_000, currency: "SAR", created_at: new Date().toISOString(), supplier_country: "SA", delivery_country: "SA", status: "held" });
    const first = await runAmlJobs(api);
    expect(first).toMatchObject({ installed: true, screened: 2, matches: 0, alerts: 1 });
    expect(api.tables["aml_screenings"]!.map((s) => s["trigger"])).toEqual(["onboarding", "onboarding"]);
    expect(api.tables["aml_alerts"]![0]).toMatchObject({ rule_code: "large_deal", subject_user_id: BUYER, deal_id: "deal-2" });
    const second = await runAmlJobs(api);
    expect(second).toMatchObject({ screened: 0, alerts: 0 });
    expect(api.tables["aml_alerts"]).toHaveLength(1);
  });

  it("reports not installed instead of failing before migration 0051", async () => {
    expect(await runAmlJobs(fakeDataApi({ platform_settings: [{ id: true }] }))).toEqual({ installed: false, screened: 0, matches: 0, alerts: 0 });
  });
});

describe("QA fixes in the AML server layer", () => {
  it("H3: a weaker match (same 2-token name, no date of birth) creates a review alert but no case and no hold", async () => {
    const { api } = setup("Zaid Qamar", [list("Zaid Qamar", "sanctions", null)], null);
    const gate = await amlMoneyGate(api, { userIds: [BUYER, SELLER], step: "release", screen: [SELLER] });
    expect(gate).toEqual({ ok: true, installed: true });
    expect(api.tables["aml_cases"]).toHaveLength(0);
    expect(api.tables["aml_alerts"]!.map((a) => a.rule_code)).toEqual(["screening_review"]);
    await amlMoneyGate(api, { userIds: [SELLER], step: "release", screen: [SELLER] });
    expect(api.tables["aml_alerts"]).toHaveLength(1);
  });

  it("M1: after a list REPLACE (same person, new entry id) a discounted false positive stays discounted", async () => {
    const { api } = setup("Zaid Qamar");
    await screenParty(api, SELLER, "pre_release", null);
    api.tables["aml_screenings"]![0]!["disposition"] = "discounted";
    Object.assign(api.tables["aml_cases"]![0]!, { status: "closed", holds_money: false, decision: "discounted" });
    api.tables["aml_list_entries"]![0]!["active"] = false;
    api.tables["aml_list_entries"]!.push(list("Zaid Qamar"));
    expect((await screenParty(api, SELLER, "rescreen", null)).result).toBe("clear");
    expect((await amlMoneyGate(api, { userIds: [BUYER, SELLER], step: "release" })).ok).toBe(true);
  });

  it("M2: lifting the hold of a confirmed match survives the next rescreen; a NEW different match holds again", async () => {
    const { api } = setup("Zaid Qamar");
    await screenParty(api, SELLER, "pre_release", null);
    Object.assign(api.tables["aml_screenings"]![0]!, { disposition: "confirmed_match", result: "confirmed_match" });
    Object.assign(api.tables["aml_cases"]![0]!, { status: "escalated", decision: "confirmed_match", holds_money: false });
    expect(await amlMoneyGate(api, { userIds: [BUYER, SELLER], step: "release", screen: [BUYER, SELLER] })).toEqual({ ok: true, installed: true });
    expect(api.tables["aml_cases"]![0]!["holds_money"]).toBe(false);
    api.tables["aml_list_entries"]!.push({ ...list("Zaid Qamar"), list_code: "another_list" });
    expect((await amlMoneyGate(api, { userIds: [SELLER], step: "release", screen: [SELLER] })).ok).toBe(false);
  });

  it("H1: deals whose auction organiser (split beneficiary) is on hold are held; others are not", async () => {
    const ORG = "organiser-1";
    const { api } = setup();
    api.tables["deal_payout_splits"]!.push({ deal_id: "deal-auction", beneficiary_id: ORG });
    api.tables["deals"]!.push({ id: "deal-auction", buyer_id: BUYER, seller_id: SELLER });
    api.tables["aml_cases"]!.push({ id: "c-org", subject_user_id: ORG, holds_money: true, status: "open", origin: "screening" });
    expect(await heldDealIds(api, ["deal-1", "deal-auction"])).toEqual(new Set(["deal-auction"]));
  });

  it("LOW: fail-open only for a confirmed missing AML install; other schema errors fail closed", async () => {
    expect(isAmlNotInstalled({ code: "42703", message: "column deals.foo does not exist" })).toBe(false);
    expect(isAmlNotInstalled({ code: "PGRST202", message: "Could not find the function public.anything in the schema cache" })).toBe(false);
    expect(isAmlNotInstalled({ code: "PGRST204", message: "Could not find the 'x' column of 'deals' in the schema cache" })).toBe(false);
    expect(isAmlNotInstalled({ code: "PGRST205", message: "Could not find the table 'public.aml_cases' in the schema cache" })).toBe(true);
    // Tables installed (probe says so) but one query reports a missing relation: refuse the money step.
    const { api } = setup();
    const odd = { ...api, from: (t: string) => (t === "aml_cases" ? { select: () => ({ in: () => ({ eq: async () => ({ data: null, error: { code: "42P01", message: 'relation "aml_cases" does not exist' } }) }) }) } : api.from(t)) };
    expect((await amlMoneyGate(odd, { userIds: [BUYER], step: "payout" })).ok).toBe(false);
    // Really not installed (no AML tables, no probe function): skipped.
    const none = fakeDataApi({ platform_settings: [{ id: true }], profiles: [] });
    expect(await amlMoneyGate(none, { userIds: [BUYER], step: "release", screen: [BUYER] })).toEqual({ ok: true, installed: false });
  });

  it("M6: staff without AML access get a neutral message (no match, no case reference)", async () => {
    const { api, notify } = setup("Zaid Qamar");
    const err = await screenBeforeVerification(api, SELLER, "identity_verification", STAFF, notify, { actorSeesAml: false }).catch((e) => e as Error);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/paused for review/);
    expect((err as Error).message).not.toMatch(/match|AML-|case/i);
  });
});

describe("QA round 2 in the server layer", () => {
  it("L6: a partial AML install fails closed (only 'none' skips the gate)", async () => {
    const api = amlTables({ profiles: [], deals: [] } as any);
    delete (api.tables as any)["aml_cases"];
    expect((await amlMoneyGate(api, { userIds: [BUYER, SELLER], step: "release" })).ok).toBe(false);
  });

  it("N1: the nationality CODE is screened; residence is not used as nationality", async () => {
    const entry = { ...list("Zaid Qamar", "sanctions", null), country: "SY" };
    const api = amlTables({ aml_list_entries: [entry], profiles: [{ id: SELLER, full_name: "Zaid Qamar", country: "SY", nationality: "Syrian", nationality_code: null, created_at: "2025-01-01T00:00:00Z" }], deals: [] });
    expect((await screenParty(api, SELLER, "rescreen", null)).result).toBe("clear"); // residence SY, no code: review only
    api.tables["profiles"]![0]!["nationality_code"] = "SY";
    api.tables["aml_screenings"]!.length = 0; api.tables["aml_alerts"]!.length = 0;
    expect((await screenParty(api, SELLER, "rescreen", null)).result).toBe("potential_match");
    expect(api.tables["aml_cases"]![0]!["title"]).toMatch(/^High:/);
  });

  it("N6: the scheduled job loads and indexes the lists once per run and screens a small batch", async () => {
    const { api } = setup();
    let listReads = 0;
    const counting = { ...api, from: (t: string) => { if (t === "aml_list_entries") listReads++; return api.from(t); } };
    for (let i = 0; i < 15; i++) api.tables["profiles"]!.push({ id: `p${i}`, full_name: `Fictional Person ${i}`, created_at: "2025-01-01T00:00:00Z" });
    const r = await runAmlJobs(counting);
    expect(r.screened).toBe(RESCREEN_BATCH);
    // one read for the screening context + the rating's high-risk-country lookups (no per-party list reload)
    expect(listReads).toBeLessThanOrEqual(1 + RESCREEN_BATCH + 1);
  });
});
