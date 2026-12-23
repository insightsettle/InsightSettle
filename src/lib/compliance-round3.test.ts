import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { complianceDb } from "./test-support/compliance-db";

/** QA round 3 regressions on the real migrations (PGlite). Fictional data only. */
const A = "00000000-0000-4000-8000-0000000003a1", B = "00000000-0000-4000-8000-0000000003b1";
let n = 0;
const uid = () => `00000000-0000-4000-8000-0000000039${(++n).toString(16).padStart(2, "0")}`;

let db: PGlite;
let q: <R = any>(text: string, params?: unknown[]) => Promise<R[]>;
beforeAll(async () => {
  ({ db, q } = await complianceDb());
  await q(`INSERT INTO user_roles(user_id, role) VALUES ($1,'admin'),($1,'staff'),($2,'admin'),($2,'staff')`, [A, B]);
}, 60_000);
afterAll(async () => { await db.close(); });

async function party(name = "Fictional Party") { const id = uid(); await q(`INSERT INTO profiles(id, full_name) VALUES ($1,$2)`, [id, name]); return id; }
async function decide(caseId: string, d: string) {
  const [{ v }] = await q<{ v: number }>(`SELECT aml_case_propose($1,$2,$3,'Fictional reason for the decision') AS v`, [caseId, A, d]) as [{ v: number }];
  return (await q<{ r: any }>(`SELECT aml_case_decide($1,$2,$3,true,'Approved after review') AS r`, [caseId, B, v]))[0]!.r;
}
async function confirmedCase(subject: string) {
  const [s] = await q<{ id: string }>(`INSERT INTO aml_screenings(subject_user_id, trigger, result, top_score) VALUES ($1,'pre_release','potential_match',0.97) RETURNING id`, [subject]);
  const [{ id }] = await q<{ id: string }>(`SELECT aml_open_screening_case($1,$2,'Potential match (fictional)') AS id`, [subject, s!.id]) as [{ id: string }];
  await decide(id, "confirm_match");
  return id;
}
const deal = async (buyer: string, seller: string, status = "held") =>
  (await q<{ id: string }>(`INSERT INTO deals(ref, status, amount, currency, buyer_id, seller_id) VALUES ('DL-R3',$1,100,'SAR',$2,$3) RETURNING id`, [status, buyer, seller]))[0]!.id;
const refund = (d: string) => q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency, created_by) VALUES ($1,'refund','processing',1,'SAR',$2)`, [d, A]);
const tx = (d: string, kind: string, by: string | null, extra: { key?: string; status?: string } = {}) =>
  q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency, created_by, idempotency_key) VALUES ($1,$2,$3,1,'SAR',$4,$5)`, [d, kind, extra.status ?? "processing", by, extra.key ?? null]);

describe("M2: refund_only only when the matched party is the seller or beneficiary, scoped to the case's deals", () => {
  it("a confirmed BUYER: refund_only is refused and the refund to them stays frozen", async () => {
    const buyer = await party("Fictional Matched Buyer"), seller = await party();
    const d = await deal(buyer, seller);
    const caseId = await confirmedCase(buyer);
    await expect(refund(d)).rejects.toThrow(/Refund frozen/);
    expect((await q(`SELECT aml_case_refund_only_deals($1) AS ids`, [caseId]))[0]).toEqual({ ids: [] });
    await expect(q(`SELECT aml_case_propose($1,$2,'refund_only','Refund the matched buyer please')`, [caseId, A])).rejects.toThrow(/not available/);
    await expect(refund(d)).rejects.toThrow(/Refund frozen/);
  });

  it("a confirmed SELLER: the refund is allowed only on the deals listed at the decision; a new deal stays frozen", async () => {
    const buyer = await party(), seller = await party("Fictional Matched Seller");
    const d1 = await deal(buyer, seller);
    const caseId = await confirmedCase(seller);
    await expect(refund(d1)).rejects.toThrow(/Refund frozen/);
    expect((await q(`SELECT aml_case_refund_only_deals($1) AS ids`, [caseId]))[0]).toEqual({ ids: [d1] });
    await decide(caseId, "refund_only");
    expect((await q(`SELECT refund_deal_ids, refund_allowed, holds_money FROM aml_cases WHERE id=$1`, [caseId]))[0]).toEqual({ refund_deal_ids: [d1], refund_allowed: true, holds_money: true });
    await refund(d1);
    await expect(tx(d1, "release", A)).rejects.toThrow(/compliance review/);
    const d2 = await deal(buyer, seller); // created after the decision
    await expect(refund(d2)).rejects.toThrow(/Refund frozen/);
    // A second refund_only decision covers the new deal (four-eyes again); then nothing is left to cover.
    await decide(caseId, "refund_only");
    await refund(d2);
    await expect(q(`SELECT aml_case_propose($1,$2,'refund_only','Nothing left to cover here')`, [caseId, A])).rejects.toThrow(/not available/);
  });

  it("the refund-scope columns cannot be changed outside the four-eyes functions", async () => {
    const caseId = await confirmedCase(await party("Fictional Matched Seller Two"));
    await expect(q(`UPDATE aml_cases SET refund_deal_ids = ARRAY[gen_random_uuid()] WHERE id=$1`, [caseId])).rejects.toThrow(/four-eyes|permission denied/);
  });
});

describe("M1: automatic releases (no actor, or the auto-release key) never pay a deal with a confirmed-match party", () => {
  it("after confirm + lift_hold: milestone/retention rows without an actor are refused; a person can still release", async () => {
    const buyer = await party(), seller = await party("Fictional Confirmed Seller");
    const caseId = await confirmedCase(seller);
    await decide(caseId, "lift_hold");
    const d = await deal(buyer, seller, "in_progress");
    await expect(tx(d, "release", null, { key: "DL-R3-M1-RELEASE" })).rejects.toThrow(/automatic release is not allowed/);
    await expect(tx(d, "release", null, { key: "DL-R3-RETENTION-RELEASE" })).rejects.toThrow(/automatic release is not allowed/);
    await expect(tx(d, "release", A, { key: "DL-R3-RELEASE-AUTO" })).rejects.toThrow(/automatic release is not allowed/);
    await tx(d, "release", A, { key: "DL-R3-RELEASE-MANUAL" });
    expect((await q(`SELECT aml_deal_auto_release_blocked($1) AS b`, [d]))[0]).toEqual({ b: true });
  });
  it("clear parties: automatic release rows are accepted", async () => {
    const d = await deal(await party(), await party(), "in_progress");
    await tx(d, "release", null, { key: "DL-R3-OK-RETENTION-RELEASE" });
  });
});

describe("M4: a change to name, date of birth or nationality code queues a rescreen", () => {
  it("sets next_rescreen_at to now for that party only on those fields", async () => {
    const p = await party("Fictional Rescreen Person");
    await q(`INSERT INTO party_risk_ratings(user_id, level, score, factors, next_rescreen_at) VALUES ($1,'low',0,'[]'::jsonb, now() + interval '300 days')`, [p]);
    const due = async () => (await q<{ due: boolean }>(`SELECT next_rescreen_at <= now() AS due FROM party_risk_ratings WHERE user_id=$1`, [p]))[0]!.due;
    await q(`UPDATE profiles SET country='SA' WHERE id=$1`, [p]);
    expect(await due()).toBe(false);
    for (const [col, val] of [["nationality_code", "YE"], ["date_of_birth", "1970-01-01"], ["full_name", "Fictional Renamed Person"]] as const) {
      await q(`UPDATE party_risk_ratings SET next_rescreen_at = now() + interval '300 days' WHERE user_id=$1`, [p]);
      await q(`UPDATE profiles SET ${col} = $2 WHERE id=$1`, [p, val]);
      expect(await due(), col).toBe(true);
    }
    expect((await q(`SELECT count(*)::int AS n FROM aml_parties_due(200) WHERE user_id=$1`, [p]))[0]).toEqual({ n: 1 });
  });
});

describe("L-a: break-glass cannot be bypassed with DELETE + INSERT", () => {
  it("DELETE of the settings row is refused; an upsert is capped and audited like an update", async () => {
    await expect(q(`DELETE FROM platform_settings`)).rejects.toThrow(/cannot be deleted/);
    await expect(q(`INSERT INTO platform_settings(id, staff_mfa_break_glass_until) VALUES (true, now() + interval '100 years') ON CONFLICT (id) DO UPDATE SET staff_mfa_break_glass_until = EXCLUDED.staff_mfa_break_glass_until`)).rejects.toThrow(/at most 4 hours/);
    await q(`INSERT INTO platform_settings(id, staff_mfa_break_glass_until) VALUES (true, now() + interval '1 hour') ON CONFLICT (id) DO UPDATE SET staff_mfa_break_glass_until = EXCLUDED.staff_mfa_break_glass_until`);
    expect((await q(`SELECT new_value->>'db_role' IS NOT NULL AS ok FROM audit_logs WHERE action='STAFF_MFA_BREAK_GLASS_SET' ORDER BY created_at DESC LIMIT 1`))[0]).toEqual({ ok: true });
    await q(`UPDATE platform_settings SET staff_mfa_break_glass_until = NULL`);
  });
  it("an INSERT of a new settings row is checked too (no row yet: cap applies)", async () => {
    await db.transaction(async (t) => {
      await t.query(`ALTER TABLE platform_settings DISABLE TRIGGER guard_staff_break_glass`);
      await t.query(`DELETE FROM platform_settings`);
      await t.query(`ALTER TABLE platform_settings ENABLE TRIGGER guard_staff_break_glass`);
      await expect(t.query(`INSERT INTO platform_settings(id, staff_mfa_break_glass_until) VALUES (true, now() + interval '100 years')`)).rejects.toThrow(/at most 4 hours/);
      await t.rollback();
    });
  });
});

describe("L-b: cancel locks every funding row, refunds each confirmed one, refuses while a funding is in progress", () => {
  it("two succeeded fundings: two refunds (key, key-2); a pending funding: refused, deal unchanged", async () => {
    const buyer = await party(), seller = await party();
    const d = await deal(buyer, seller, "pending_funding");
    await tx(d, "funding", buyer, { status: "succeeded", key: "F1" });
    await tx(d, "funding", buyer, { status: "succeeded", key: "F2" });
    const [{ r }] = await q<{ r: any }>(`SELECT aml_cancel_pending_deal($1,$2,'DL-R3-REFUND-CANCEL','Full refund after cancellation') AS r`, [d, buyer]) as [{ r: any }];
    expect(r.status).toBe("cancelled");
    expect(r.refund_ids).toHaveLength(2);
    expect(await q(`SELECT idempotency_key AS k FROM deal_transactions WHERE deal_id=$1 AND kind='refund' ORDER BY idempotency_key`, [d])).toEqual([{ k: "DL-R3-REFUND-CANCEL" }, { k: "DL-R3-REFUND-CANCEL-2" }]);
    const d2 = await deal(buyer, seller, "pending_funding");
    await tx(d2, "funding", buyer, { status: "succeeded", key: "F3" });
    await tx(d2, "funding", buyer, { status: "pending", key: "F4" });
    await expect(q(`SELECT aml_cancel_pending_deal($1,$2,'DL-R3B-REFUND-CANCEL','n')`, [d2, buyer])).rejects.toThrow(/Funding in progress, try again in a few minutes/);
    expect((await q(`SELECT status FROM deals WHERE id=$1`, [d2]))[0]).toEqual({ status: "pending_funding" });
    expect((await q(`SELECT count(*)::int AS n FROM deal_transactions WHERE deal_id=$1 AND kind='refund'`, [d2]))[0]).toEqual({ n: 0 });
    const d3 = await deal(buyer, seller, "pending_funding");
    expect((await q(`SELECT aml_cancel_pending_deal($1,$2,'DL-R3C-REFUND-CANCEL','n') AS r`, [d3, buyer]))[0]!.r).toEqual({ status: "cancelled", refund_id: null, refund_ids: [] });
  });
});

describe("L-c: identity-document review fields change only on the server", () => {
  it("an aal2 admin cannot approve via the Data API; the server (service role) can", async () => {
    const owner = await party();
    const [{ id }] = await q<{ id: string }>(`INSERT INTO kyc_documents(user_id, status) VALUES ($1,'pending') RETURNING id`, [owner]) as [{ id: string }];
    await expect(db.transaction(async (t) => {
      await t.query(`SELECT set_config('test.uid', $1, true), set_config('test.aal', 'aal2', true)`, [A]);
      await t.query(`SET LOCAL ROLE authenticated`);
      await t.query(`UPDATE kyc_documents SET status='approved', reviewed_by=$2 WHERE id=$1`, [id, A]);
    })).rejects.toThrow(/reviewed in the staff console only/);
    await q(`UPDATE kyc_documents SET status='approved', reviewed_by=$2, reviewed_at=now() WHERE id=$1`, [id, A]);
    expect((await q(`SELECT status FROM kyc_documents WHERE id=$1`, [id]))[0]).toEqual({ status: "approved" });
  });
});
