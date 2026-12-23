import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { complianceDb } from "./test-support/compliance-db";

/** QA round 2 regressions on the real migrations (PGlite). Fictional data only. */
const A = "00000000-0000-4000-8000-0000000002a1", B = "00000000-0000-4000-8000-0000000002b1", SUPPORT = "00000000-0000-4000-8000-0000000002c1";
const BUYER = "00000000-0000-4000-8000-0000000002d1", SELLER = "00000000-0000-4000-8000-0000000002e1";

let db: PGlite;
let q: <R = any>(text: string, params?: unknown[]) => Promise<R[]>;
beforeAll(async () => {
  ({ db, q } = await complianceDb());
  await q(`INSERT INTO user_roles(user_id, role) VALUES ($1,'admin'),($1,'staff'),($2,'admin'),($2,'staff'),($3,'staff'),($3,'support')`, [A, B, SUPPORT]);
  await q(`INSERT INTO profiles(id, full_name) VALUES ($1,'Fictional Buyer'),($2,'Fictional Seller')`, [BUYER, SELLER]);
}, 60_000);
afterAll(async () => { await db.close(); });

async function confirmedCase(subject: string) {
  const [s] = await q<{ id: string }>(`INSERT INTO aml_screenings(subject_user_id, trigger, result, top_score) VALUES ($1,'pre_release','potential_match',0.97) RETURNING id`, [subject]);
  const [{ id }] = await q<{ id: string }>(`SELECT aml_open_screening_case($1,$2,'Potential match (fictional)') AS id`, [subject, s!.id]) as [{ id: string }];
  await decide(id, "confirm_match");
  return id;
}
async function decide(caseId: string, d: string) {
  const [{ v }] = await q<{ v: number }>(`SELECT aml_case_propose($1,$2,$3,'Fictional reason for the decision') AS v`, [caseId, A, d]) as [{ v: number }];
  await q(`SELECT aml_case_decide($1,$2,$3,true,'Approved after review')`, [caseId, B, v]);
}
const deal = async (status = "held", extra = "") => (await q<{ id: string }>(`INSERT INTO deals(ref, status, amount, currency, buyer_id, seller_id${extra ? ", auto_release_at" : ""}) VALUES ('DL-R2',$1,100,'SAR',$2,$3${extra ? ", now() - interval '1 day'" : ""}) RETURNING id`, [status, BUYER, SELLER]))[0]!.id;
const refund = (d: string) => q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency) VALUES ($1,'refund','processing',1,'SAR')`, [d]);
/** A release started by a person (created_by set); automatic releases have no actor. */
const release = (d: string, by: string | null = A) => q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency, created_by) VALUES ($1,'release','processing',1,'SAR',$2)`, [d, by]);

describe("N4: refund-only exit for a confirmed match", () => {
  it("refund_only (four-eyes) lets the buyer's refund through while release/payout stay held; auto-release never pays the confirmed party", async () => {
    const caseId = await confirmedCase(SELLER);
    const d = await deal();
    await expect(refund(d)).rejects.toThrow(/Refund frozen/);
    const [{ v }] = await q<{ v: number }>(`SELECT aml_case_propose($1,$2,'refund_only','Compliance officer: refund the buyer') AS v`, [caseId, A]) as [{ v: number }];
    await expect(q(`SELECT aml_case_decide($1,$2,$3,true,'self')`, [caseId, A, v])).rejects.toThrow(/second staff member/);
    await q(`SELECT aml_case_decide($1,$2,$3,true,'Per the compliance officer')`, [caseId, B, v]);
    await refund(d);
    await expect(release(d)).rejects.toThrow(/compliance review/);
    await expect(q(`UPDATE aml_cases SET refund_allowed=false WHERE id=$1`, [caseId])).rejects.toThrow(/permission denied|four-eyes/);
    // Even after lift_hold, automatic release never pays the confirmed party.
    await decide(caseId, "lift_hold");
    const auto = await deal("delivered", "auto");
    await q(`SELECT run_auto_release()`);
    expect((await q(`SELECT count(*)::int AS n FROM deal_transactions WHERE deal_id=$1 AND kind='release'`, [auto]))[0]).toEqual({ n: 0 });
    await release(auto); // a person can still release by hand after the lift_hold
  });
});

describe("N5: cancel + refund is one locked step", () => {
  it("cancels and records the refund together; a frozen refund leaves the deal unchanged", async () => {
    const P = "00000000-0000-4000-8000-0000000002f1", Q = "00000000-0000-4000-8000-0000000002f2";
    const [d1] = await q<{ id: string }>(`INSERT INTO deals(ref, status, amount, currency, buyer_id, seller_id) VALUES ('DL-C1','pending_funding',100,'SAR',$1,$2) RETURNING id`, [P, Q]);
    await q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency) VALUES ($1,'funding','succeeded',103,'SAR')`, [d1!.id]);
    const [r1] = await q(`SELECT aml_cancel_pending_deal($1,$2,'DL-C1-REFUND-CANCEL','Full refund after cancellation') AS r`, [d1!.id, P]);
    expect(r1.r.status).toBe("cancelled");
    expect((await q(`SELECT status FROM deals WHERE id=$1`, [d1!.id]))[0]).toEqual({ status: "cancelled" });
    expect((await q(`SELECT amount::float8 AS a FROM deal_transactions WHERE deal_id=$1 AND kind='refund'`, [d1!.id]))[0]).toEqual({ a: 103 });
    await expect(q(`SELECT aml_cancel_pending_deal($1,$2,'k','n')`, [d1!.id, P])).rejects.toThrow(/no longer waiting/);
    const [d2] = await q<{ id: string }>(`INSERT INTO deals(ref, status, amount, currency, buyer_id, seller_id) VALUES ('DL-C2','pending_funding',100,'SAR',$1,$2) RETURNING id`, [P, Q]);
    await q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency) VALUES ($1,'funding','succeeded',103,'SAR')`, [d2!.id]);
    await confirmedCase(Q); // the match is confirmed after the money arrived
    const [r2] = await q(`SELECT aml_cancel_pending_deal($1,$2,'DL-C2-REFUND-CANCEL','Full refund after cancellation') AS r`, [d2!.id, P]);
    expect(r2.r.status).toBe("refund_frozen");
    expect((await q(`SELECT status FROM deals WHERE id=$1`, [d2!.id]))[0]).toEqual({ status: "pending_funding" });
    expect((await q(`SELECT count(*)::int AS n FROM deal_transactions WHERE deal_id=$1 AND kind='refund'`, [d2!.id]))[0]).toEqual({ n: 0 });
  });
});

describe("L1: break-glass window", () => {
  it("is capped at 4 hours, audited on set and clear, and lets only admin-level staff through", async () => {
    await expect(q(`UPDATE platform_settings SET staff_mfa_break_glass_until = now() + interval '5 hours'`)).rejects.toThrow(/at most 4 hours/);
    await q(`UPDATE platform_settings SET staff_mfa_break_glass_until = now() + interval '1 hour'`);
    const asUser = async (uid: string) => db.transaction(async (tx) => {
      await tx.query(`SELECT set_config('test.uid', $1, true), set_config('test.aal', 'aal1', true)`, [uid]);
      return (await tx.query<{ ok: boolean }>(`SELECT staff_session_ok() AS ok`)).rows[0]!.ok;
    });
    expect(await asUser(A)).toBe(true);
    expect(await asUser(SUPPORT)).toBe(false);
    await q(`UPDATE platform_settings SET staff_mfa_break_glass_until = NULL`);
    expect(await asUser(A)).toBe(false);
    expect((await q(`SELECT action FROM audit_logs WHERE action LIKE 'STAFF_MFA_BREAK_GLASS_%' ORDER BY created_at`)).map((r: any) => r.action)).toEqual(["STAFF_MFA_BREAK_GLASS_SET", "STAFF_MFA_BREAK_GLASS_CLEAR"]);
  });
});

describe("L6 / N3 / N1 database details", () => {
  it("aml_install_state checks every required table: all / partial / none", async () => {
    expect((await q(`SELECT aml_install_state() AS s`))[0]).toEqual({ s: "all" });
    await db.transaction(async (tx) => {
      await tx.query(`ALTER TABLE aml_case_files RENAME TO aml_case_files_x`);
      expect((await tx.query<{ s: string }>(`SELECT aml_install_state() AS s`)).rows[0]).toEqual({ s: "partial" });
      await tx.query(`ALTER TABLE aml_case_files_x RENAME TO aml_case_files`);
    });
  });
  it("no policy calls auth.uid() bare any more (evaluated once per statement)", async () => {
    const bare = await q(`SELECT policyname FROM pg_policies WHERE regexp_replace(coalesce(qual,'')||' '||coalesce(with_check,''), 'SELECT auth\\.uid\\(\\) AS uid', '', 'g') ~ 'auth\\.uid\\(\\)'`);
    expect(bare).toEqual([]);
    const wrapped = await q(`SELECT count(*)::int AS n FROM pg_policies WHERE coalesce(qual,'') ~ 'SELECT auth\\.uid\\(\\) AS uid'`);
    expect(wrapped[0].n).toBeGreaterThan(5);
  });
  it("profiles.nationality_code accepts only ISO alpha-2 codes", async () => {
    await q(`UPDATE profiles SET nationality_code='SY' WHERE id=$1`, [BUYER]);
    await expect(q(`UPDATE profiles SET nationality_code='Syrian' WHERE id=$1`, [BUYER])).rejects.toThrow(/nationality_code/);
  });
});

describe("L4: 0050-0052 apply over their round-1 versions", () => {
  it("adds the later columns and re-adds the CHECK constraints by name", async () => {
    const up = await complianceDb({ round1: true });
    try {
      const cols = await up.q(`SELECT table_name, column_name FROM information_schema.columns WHERE (table_name, column_name) IN (('aml_list_uploads','mode'),('aml_list_uploads','status'),('aml_cases','refund_allowed'),('mfa_reset_requests','target_kind'),('mfa_reset_requests','sessions_revoked_at'),('profiles','nationality_code')) ORDER BY 1, 2`);
      expect(cols).toHaveLength(6);
      const checks = await up.q(`SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname IN ('aml_alerts_rule_code_check','aml_cases_proposed_decision_check','aml_list_uploads_row_count_check','mfa_reset_four_eyes') ORDER BY 1`);
      expect(checks.map((c: any) => c.conname)).toEqual(["aml_alerts_rule_code_check", "aml_cases_proposed_decision_check", "aml_list_uploads_row_count_check", "mfa_reset_four_eyes"]);
      expect(checks.find((c: any) => c.conname === "aml_alerts_rule_code_check").def).toMatch(/screening_review/);
      expect(checks.find((c: any) => c.conname === "aml_cases_proposed_decision_check").def).toMatch(/refund_only/);
      expect(checks.find((c: any) => c.conname === "aml_list_uploads_row_count_check").def).toMatch(/>= 0/);
      expect((await up.q(`SELECT conname FROM pg_constraint WHERE conname='mfa_reset_not_self'`))).toEqual([]);
      const def = (await up.q(`SELECT pg_get_functiondef('public.run_auto_release()'::regprocedure) AS d`))[0].d as string;
      expect(def).toMatch(/aml_deal_auto_release_blocked/);
      expect(def).not.toMatch(/aml_party_on_hold\(deals/);
    } finally { await up.db.close(); }
  }, 60_000);
});
