import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { complianceDb } from "./test-support/compliance-db";

/** Real migrations 0050 (MFA reset, compliance settings), 0051 (AML) and 0052 (retention) on PGlite. Fictional data only. */
const A = "00000000-0000-4000-8000-00000000000a", B = "00000000-0000-4000-8000-00000000000b", T = "00000000-0000-4000-8000-00000000000c";
const SUPPORT = "00000000-0000-4000-8000-00000000000d", VIEWER = "00000000-0000-4000-8000-00000000000e";
const BUYER = "00000000-0000-4000-8000-0000000000b1", SELLER = "00000000-0000-4000-8000-0000000000c1";

let db: PGlite;
let q: <R = any>(text: string, params?: unknown[]) => Promise<R[]>;
beforeAll(async () => {
  ({ db, q } = await complianceDb());
  await q(`INSERT INTO user_roles(user_id, role) VALUES ($1,'admin'),($1,'staff'),($2,'admin'),($2,'staff'),($3,'staff'),($4,'staff'),($4,'support'),($5,'staff'),($5,'compliance')`, [A, B, T, SUPPORT, VIEWER]);
  await q(`INSERT INTO profiles(id, full_name, verification_status) VALUES ($1,'Fictional Buyer','verified'),($2,'Fictional Seller','verified')`, [BUYER, SELLER]);
}, 60_000);
afterAll(async () => { await db.close(); });

async function heldDeal(status = "held") {
  const [d] = await q<{ id: string }>(`INSERT INTO deals(ref, status, amount, currency, buyer_id, seller_id) VALUES ('DL-T', $1, 1000, 'SAR', $2, $3) RETURNING id`, [status, BUYER, SELLER]);
  return d!.id;
}
async function screeningCase(subject = SELLER) {
  const [s] = await q<{ id: string }>(`INSERT INTO aml_screenings(subject_user_id, trigger, result, top_score) VALUES ($1, 'pre_release', 'potential_match', 0.93) RETURNING id`, [subject]);
  const [c] = await q<{ id: string }>(`SELECT aml_open_screening_case($1, $2, 'Potential match (fictional)') AS id`, [subject, s!.id]);
  return { screening: s!.id, caseId: c!.id };
}

describe("0050 two-step reset requests (four-eyes)", () => {
  it("one admin proposes, a different admin approves; self and proposer approval refused", async () => {
    await expect(q(`SELECT mfa_reset_propose($1,$1,'Lost phone, confirmed by video')`, [A])).rejects.toThrow(/own two-step/);
    await expect(q(`SELECT mfa_reset_propose($1,$2,'Lost phone, confirmed by video')`, [A, BUYER])).rejects.toThrow(/staff accounts/);
    const [r] = await q<{ id: string }>(`SELECT mfa_reset_propose($1,$2,'Lost phone, confirmed by video') AS id`, [A, T]);
    await expect(q(`SELECT mfa_reset_propose($1,$2,'Lost phone again, second try')`, [B, T])).rejects.toThrow(/already waiting/);
    await expect(q(`SELECT mfa_reset_decide($1,$2,true,'ok')`, [A, r!.id])).rejects.toThrow(/second admin/);
    await expect(q(`SELECT mfa_reset_decide($1,$2,true,'ok')`, [T, r!.id])).rejects.toThrow(/Only an admin|second admin|own reset/);
    await q(`SELECT mfa_reset_decide($1,$2,true,'Called the person back')`, [B, r!.id]);
    expect((await q(`SELECT status, decided_by FROM mfa_reset_requests WHERE id=$1`, [r!.id]))[0]).toEqual({ status: "approved", decided_by: B });
    await expect(q(`SELECT mfa_reset_decide($1,$2,true,'again')`, [B, r!.id])).rejects.toThrow(/already decided/);
    expect((await q(`SELECT action FROM audit_logs WHERE entity='mfa_reset_requests' AND action LIKE 'MFA_%' ORDER BY created_at`)).map((x: any) => x.action)).toEqual(["MFA_RESET_PROPOSE", "MFA_RESET_APPROVE"]);
    await expect(q(`UPDATE mfa_reset_requests SET decided_by = proposed_by WHERE id=$1`, [r!.id])).rejects.toThrow(/mfa_reset_four_eyes/);
  });
});

describe("0050 compliance settings change only through an approved proposal", () => {
  it("approval by a second admin applies thresholds, step-up amount and retention; the proposer cannot approve", async () => {
    const payload = JSON.stringify({ environment: "sandbox", live: false, settings: { aml_rules: { largeDealSar: 500000 }, customer_mfa_release_threshold_sar: 100000, record_retention_years: 12 } });
    const [p] = await q<{ id: string }>(`SELECT finance_append_record($1,'compliance_settings_proposal','compliance_settings',$2::jsonb,'Calibrate thresholds (fictional)',gen_random_uuid()) AS id`, [A, payload]);
    await expect(q(`SELECT finance_append_record($1,'approval',$2,'{"environment":"sandbox"}'::jsonb,'self',gen_random_uuid())`, [A, p!.id])).rejects.toThrow(/Independent approver/);
    await q(`SELECT finance_append_record($1,'approval',$2,'{"environment":"sandbox"}'::jsonb,'Reviewed',gen_random_uuid())`, [B, p!.id]);
    const [s] = await q(`SELECT aml_rules, customer_mfa_release_threshold_sar::float8 AS t, record_retention_years AS y FROM platform_settings`);
    expect(s).toEqual({ aml_rules: { largeDealSar: 500000 }, t: 100000, y: 12 });
  });
  it("retention can never be set below 10 years", async () => {
    await expect(q(`UPDATE platform_settings SET record_retention_years = 5`)).rejects.toThrow(/record_retention_years/);
  });
});

describe("0051 AML access and four-eyes case decisions", () => {
  it("RLS on, browsers cannot write, support-only staff cannot read, notes and case files are append-only", async () => {
    const r = await q(`SELECT relname, relrowsecurity FROM pg_class WHERE relname IN ('aml_cases','aml_alerts','aml_screenings','aml_list_entries','aml_list_uploads','aml_case_notes','aml_case_files','party_risk_ratings') ORDER BY relname`);
    expect(r.every((x: any) => x.relrowsecurity)).toBe(true);
    const [g] = await q(`SELECT has_table_privilege('authenticated','aml_cases','INSERT') AS ai, has_table_privilege('authenticated','aml_cases','UPDATE') AS au,
      has_table_privilege('anon','aml_cases','SELECT') AS ns, has_table_privilege('service_role','aml_case_notes','UPDATE') AS nu,
      has_table_privilege('service_role','aml_case_notes','DELETE') AS nd, has_table_privilege('service_role','aml_cases','DELETE') AS cd`);
    expect(g).toEqual({ ai: false, au: false, ns: false, nu: false, nd: false, cd: false });
    const [roles] = await q(`SELECT aml_staff_reader($1) a, aml_staff_reader($2) s, aml_staff_reader($3) v, aml_staff_reader($4) c`, [A, SUPPORT, VIEWER, BUYER]);
    expect(roles).toEqual({ a: true, s: false, v: true, c: false });
  });

  it("a potential match opens one case with a money hold; closing or lifting it directly is refused", async () => {
    const { caseId } = await screeningCase();
    const again = await screeningCase();
    expect(again.caseId).toBe(caseId);
    expect((await q(`SELECT holds_money, status FROM aml_cases WHERE id=$1`, [caseId]))[0]).toEqual({ holds_money: true, status: "open" });
    await expect(q(`UPDATE aml_cases SET status='closed' WHERE id=$1`, [caseId])).rejects.toThrow(/four-eyes/);
    await expect(q(`UPDATE aml_cases SET holds_money=false WHERE id=$1`, [caseId])).rejects.toThrow(/four-eyes/);
    await expect(q(`UPDATE aml_cases SET decision='discounted' WHERE id=$1`, [caseId])).rejects.toThrow(/four-eyes decision/);
    await expect(q(`INSERT INTO aml_cases(subject_user_id, origin, title, status) VALUES ($1,'manual','x closed','closed')`, [BUYER])).rejects.toThrow(/starts open/);
  });

  it("money steps for the deal are refused while on hold (funding, release, payout confirmation); refunds are not", async () => {
    const deal = await heldDeal();
    await expect(q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency) VALUES ($1,'release','processing',1000,'SAR')`, [deal])).rejects.toThrow(/compliance review/);
    await expect(q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency) VALUES ($1,'funding','processing',1000,'SAR')`, [deal])).rejects.toThrow(/compliance review/);
    await q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency) VALUES ($1,'refund','processing',1000,'SAR')`, [deal]);
    await q(`UPDATE deals SET status='delivered', auto_release_at = now() - interval '1 hour' WHERE id=$1`, [deal]);
    expect((await q(`SELECT run_auto_release() AS n`))[0]).toEqual({ n: 0 });
  });

  it("four-eyes: the proposer cannot approve, a stale version is refused, view-only staff cannot decide; discount lifts the hold", async () => {
    const [{ id: caseId }] = await q<{ id: string }>(`SELECT id FROM aml_cases WHERE subject_user_id=$1 AND status<>'closed'`, [SELLER]) as [{ id: string }];
    await expect(q(`SELECT aml_case_propose($1,$2,'discount','Different date of birth')`, [caseId, VIEWER])).rejects.toThrow(/cannot decide/);
    await expect(q(`SELECT aml_case_propose($1,$2,'lift_hold','Not available before confirm')`, [caseId, A])).rejects.toThrow(/not available/);
    const [{ v }] = await q<{ v: number }>(`SELECT aml_case_propose($1,$2,'discount','Different date of birth and nationality') AS v`, [caseId, A]) as [{ v: number }];
    await expect(q(`SELECT aml_case_decide($1,$2,$3,true,'Looks fine')`, [caseId, A, v])).rejects.toThrow(/second staff member/);
    await expect(q(`SELECT aml_case_decide($1,$2,$3,true,'Looks fine')`, [caseId, B, v + 1])).rejects.toThrow(/proposal changed/);
    await q(`SELECT aml_case_decide($1,$2,$3,true,'Checked the list entry')`, [caseId, B, v]);
    expect((await q(`SELECT status, holds_money, decision, decided_by, decision_proposed_by FROM aml_cases WHERE id=$1`, [caseId]))[0])
      .toEqual({ status: "closed", holds_money: false, decision: "discounted", decided_by: B, decision_proposed_by: A });
    expect((await q(`SELECT DISTINCT disposition FROM aml_screenings WHERE case_id=$1`, [caseId])).map((x: any) => x.disposition)).toEqual(["discounted"]);
    const deal = await heldDeal();
    await q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency) VALUES ($1,'release','processing',1000,'SAR')`, [deal]);
    await expect(q(`UPDATE aml_cases SET status='open' WHERE id=$1`, [caseId])).rejects.toThrow(/cannot be reopened/);
  });

  it("confirm match keeps the hold (escalated); close keeps it; only an approved lift_hold releases it", async () => {
    const { caseId } = await screeningCase(BUYER);
    const deal = await heldDeal();
    const [{ id: tx }] = await q<{ id: string }>(`SELECT gen_random_uuid() AS id`) as [{ id: string }];
    const step = async (d: string, proposer: string, approver: string) => {
      const [{ v }] = await q<{ v: number }>(`SELECT aml_case_propose($1,$2,$3,'Fictional reason for the decision') AS v`, [caseId, proposer, d]) as [{ v: number }];
      await q(`SELECT aml_case_decide($1,$2,$3,true,'Approved after review')`, [caseId, approver, v]);
    };
    await step("confirm_match", A, B);
    expect((await q(`SELECT status, holds_money FROM aml_cases WHERE id=$1`, [caseId]))[0]).toEqual({ status: "escalated", holds_money: true });
    expect((await q(`SELECT result FROM aml_screenings WHERE case_id=$1`, [caseId]))[0]).toEqual({ result: "confirmed_match" });
    await step("close", B, A);
    expect((await q(`SELECT status, holds_money FROM aml_cases WHERE id=$1`, [caseId]))[0]).toEqual({ status: "closed", holds_money: true });
    await expect(q(`INSERT INTO deal_transactions(id, deal_id, kind, status, amount, currency) VALUES ($1,$2,'funding','processing',1000,'SAR')`, [tx, deal])).rejects.toThrow(/compliance review/);
    await step("lift_hold", A, B);
    expect((await q(`SELECT holds_money FROM aml_cases WHERE id=$1`, [caseId]))[0]).toEqual({ holds_money: false });
    await q(`INSERT INTO deal_transactions(id, deal_id, kind, status, amount, currency) VALUES ($1,$2,'funding','processing',1000,'SAR')`, [tx, deal]);
  });

  it("a payout confirmation (release → succeeded) is refused while the beneficiary is on hold", async () => {
    const deal = await heldDeal();
    const [{ id }] = await q<{ id: string }>(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency) VALUES ($1,'release','processing',1000,'SAR') RETURNING id`, [deal]) as [{ id: string }];
    const { caseId } = await screeningCase(SELLER);
    await expect(q(`UPDATE deal_transactions SET status='succeeded' WHERE id=$1`, [id])).rejects.toThrow(/compliance review/);
    const [{ v }] = await q<{ v: number }>(`SELECT aml_case_propose($1,$2,'discount','Namesake, different person') AS v`, [caseId, B]) as [{ v: number }];
    await q(`SELECT aml_case_decide($1,$2,$3,true,'Agreed')`, [caseId, A, v]);
    await q(`UPDATE deal_transactions SET status='succeeded' WHERE id=$1`, [id]);
  });
});

describe("0052 record retention guard", () => {
  it("deal, ledger, KYC, audit and AML records cannot be deleted or truncated during retention", async () => {
    const deal = await heldDeal();
    await q(`INSERT INTO ledger_entries(deal_id, account) VALUES ($1,'escrow')`, [deal]);
    await expect(q(`DELETE FROM deals WHERE id=$1`, [deal])).rejects.toThrow(/Retained record/);
    await expect(q(`DELETE FROM ledger_entries WHERE deal_id=$1`, [deal])).rejects.toThrow(/Retained record/);
    await expect(q(`DELETE FROM profiles WHERE id=$1`, [BUYER])).rejects.toThrow(/Retained record/);
    await expect(q(`DELETE FROM audit_logs WHERE true`)).rejects.toThrow(/Retained record/);
    await expect(q(`DELETE FROM aml_case_notes WHERE true`)).rejects.toThrow(/Retained record/);
    await expect(q(`TRUNCATE ledger_entries`)).rejects.toThrow(/cannot be truncated/);
    const [g] = await q(`SELECT has_table_privilege('authenticated','deals','TRUNCATE') AS t`);
    expect(g).toEqual({ t: false });
  });

  it("an unreviewed identity upload can be withdrawn; a reviewed one cannot", async () => {
    const [p] = await q<{ id: string }>(`INSERT INTO kyc_documents(user_id) VALUES ($1) RETURNING id`, [BUYER]);
    await q(`DELETE FROM kyc_documents WHERE id=$1`, [p!.id]);
    const [r] = await q<{ id: string }>(`INSERT INTO kyc_documents(user_id, status, reviewed_at, reviewed_by) VALUES ($1,'approved',now(),$2) RETURNING id`, [BUYER, A]);
    await expect(q(`DELETE FROM kyc_documents WHERE id=$1`, [r!.id])).rejects.toThrow(/Retained record/);
  });

  it("storage: a customer can remove the file of an unreviewed upload, not of a reviewed identity document", async () => {
    const pending = `${BUYER}/1-pending.pdf`, reviewed = `${BUYER}/2-reviewed.pdf`;
    await q(`INSERT INTO kyc_documents(user_id, file_path) VALUES ($1,$2)`, [BUYER, pending]);
    await q(`INSERT INTO kyc_documents(user_id, file_path, status, reviewed_at, reviewed_by) VALUES ($1,$2,'approved',now(),$3)`, [BUYER, reviewed, A]);
    await q(`INSERT INTO storage.objects(bucket_id, name) VALUES ('kyc-documents',$1),('kyc-documents',$2)`, [pending, reviewed]);
    const removed = await db.transaction(async (tx) => {
      await tx.query(`SELECT set_config('test.uid', $1, true)`, [BUYER]);
      await tx.query(`SET LOCAL ROLE authenticated`);
      return (await tx.query<{ name: string }>(`DELETE FROM storage.objects WHERE bucket_id='kyc-documents' RETURNING name`)).rows.map((r) => r.name);
    });
    expect(removed).toEqual([pending]);
    expect((await q(`SELECT name FROM storage.objects`)).map((r: any) => r.name)).toEqual([reviewed]);
  });

  it("the sandbox demo reset may clear deals; records of a relationship closed longer ago than the retention period (12 years after the approved change) may be deleted", async () => {
    const deal = await heldDeal();
    await db.transaction(async (tx) => {
      await tx.query(`SELECT set_config('insight.demo_reset','on',true)`);
      await tx.query(`DELETE FROM deals WHERE id=$1`, [deal]);
    });
    const OLD = "00000000-0000-4000-8000-0000000000f1";
    await q(`INSERT INTO profiles(id, full_name, account_state, updated_at) VALUES ($1,'Former Customer','closed', now() - interval '13 years')`, [OLD]);
    await q(`INSERT INTO payout_accounts(user_id, account_name) VALUES ($1,'Former Customer')`, [OLD]);
    await q(`DELETE FROM payout_accounts WHERE user_id=$1`, [OLD]);
    await q(`UPDATE profiles SET updated_at = now() - interval '9 years' WHERE id=$1`, [OLD]);
    await expect(q(`DELETE FROM profiles WHERE id=$1`, [OLD])).rejects.toThrow(/Retained record/);
  });
});
