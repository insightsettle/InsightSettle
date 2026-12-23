import { describe, expect, it } from "vitest";

import { MONEY_HOLD_MESSAGE } from "./aml/cases";
import { amlMoneyGate, heldDealIds, runAmlJobs, screenBeforeVerification, screenParty } from "./aml.server";
import { amlTables, fakeDataApi } from "./test-support/fake-data-api";

// Fictional people and lists only.
const BUYER = "buyer-1", SELLER = "seller-1", STAFF = "staff-1";
const list = (name: string, category = "sanctions") => ({ id: crypto.randomUUID(), list_code: "test_list", category, name, aliases: [], country: null, date_of_birth: null, reference: "REF-T", active: true });
function setup(sellerName = "Layla Nour Trading", entries = [list("Zaid Qamar")]) {
  const api = amlTables({
    aml_list_entries: entries,
    profiles: [
      { id: BUYER, full_name: "Fictional Buyer", verification_status: "verified", country: "SA", created_at: "2025-01-01T00:00:00Z" },
      { id: SELLER, full_name: sellerName, verification_status: "verified", country: "SA", created_at: "2025-01-01T00:00:00Z" },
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

  it("a potential match (Arabic spelling of a listed name) holds the money step, opens one case and tells staff only", async () => {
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

  it("a match staff already discounted (same entry, same name) is not raised again", async () => {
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
