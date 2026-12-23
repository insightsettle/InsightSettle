import { readFileSync } from "node:fs";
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

describe("0050 two-step reset requests (four-eyes, works with two admins)", () => {
  it("an admin proposes a reset for another staff member; only a third admin (not proposer, not target) approves", async () => {
    const [r] = await q<{ id: string }>(`SELECT mfa_reset_propose($1,$2,'Lost phone, confirmed by video') AS id`, [A, T]);
    await expect(q(`SELECT mfa_reset_propose($1,$2,'Lost phone again, second try')`, [B, T])).rejects.toThrow(/already waiting/);
    await expect(q(`SELECT mfa_reset_decide($1,$2,true,'okay')`, [A, r!.id])).rejects.toThrow(/second admin/);
    await expect(q(`SELECT mfa_reset_decide($1,$2,true,'okay')`, [T, r!.id])).rejects.toThrow(/Only an admin|own reset/);
    await q(`SELECT mfa_reset_decide($1,$2,true,'Called the person back')`, [B, r!.id]);
    expect((await q(`SELECT status, decided_by, target_kind FROM mfa_reset_requests WHERE id=$1`, [r!.id]))[0]).toEqual({ status: "approved", decided_by: B, target_kind: "staff" });
    await expect(q(`SELECT mfa_reset_decide($1,$2,true,'again')`, [B, r!.id])).rejects.toThrow(/already decided/);
    await expect(q(`UPDATE mfa_reset_requests SET decided_by = proposed_by WHERE id=$1`, [r!.id])).rejects.toThrow(/mfa_reset_four_eyes/);
  });

  it("with only two admins: an admin who lost the phone asks for their own reset and the OTHER admin approves", async () => {
    const [r] = await q<{ id: string }>(`SELECT mfa_reset_propose($1,$1,'Lost my phone, call me to confirm') AS id`, [B]);
    await expect(q(`SELECT mfa_reset_decide($1,$2,true,'self approve')`, [B, r!.id])).rejects.toThrow(/second admin/);
    await q(`SELECT mfa_reset_decide($1,$2,true,'Video call with the person')`, [A, r!.id]);
    expect((await q(`SELECT status, decided_by FROM mfa_reset_requests WHERE id=$1`, [r!.id]))[0]).toEqual({ status: "approved", decided_by: A });
    const [w] = await q<{ id: string }>(`SELECT mfa_reset_propose($1,$1,'Lost my phone, call me to confirm') AS id`, [A]);
    await q(`SELECT mfa_reset_decide($1,$2,false,'Found it again')`, [A, w!.id]);
    expect((await q(`SELECT status FROM mfa_reset_requests WHERE id=$1`, [w!.id]))[0]).toEqual({ status: "rejected" });
    expect((await q(`SELECT action FROM audit_logs WHERE action LIKE 'MFA_RESET_%' ORDER BY created_at`)).map((x: any) => x.action)).toContain("MFA_RESET_APPROVE");
  });

  it("customer factor reset: support-capable staff propose, an admin approves; customers cannot self-request; view-only staff cannot propose", async () => {
    await expect(q(`SELECT mfa_reset_propose($1,$1,'I lost my phone please')`, [BUYER])).rejects.toThrow(/support/);
    await expect(q(`SELECT mfa_reset_propose($1,$2,'Identity checked on a video call')`, [VIEWER, BUYER])).rejects.toThrow(/cannot propose/);
    await expect(q(`SELECT mfa_reset_propose($1,$2,'Identity checked on a video call')`, [SUPPORT, T])).rejects.toThrow(/Only an admin/);
    const [r] = await q<{ id: string }>(`SELECT mfa_reset_propose($1,$2,'Identity checked on a video call') AS id`, [SUPPORT, BUYER]);
    await q(`SELECT mfa_reset_decide($1,$2,true,'Checked the ID document')`, [A, r!.id]);
    expect((await q(`SELECT status, target_kind FROM mfa_reset_requests WHERE id=$1`, [r!.id]))[0]).toEqual({ status: "approved", target_kind: "customer" });
  });

  it("revoke_user_sessions ends the target's sessions (no-op where auth.sessions is absent)", async () => {
    expect((await q(`SELECT revoke_user_sessions($1) AS n`, [T]))[0]).toEqual({ n: 0 });
    await q(`CREATE TABLE auth.sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid)`);
    await q(`INSERT INTO auth.sessions(user_id) VALUES ($1),($1),($2)`, [T, A]);
    expect((await q(`SELECT revoke_user_sessions($1) AS n`, [T]))[0]).toEqual({ n: 2 });
    expect((await q(`SELECT count(*)::int AS n FROM auth.sessions`))[0]).toEqual({ n: 1 });
  });

  it("re-applying 0050 with an unknown finance_records kind does not fail (constraint added NOT VALID)", async () => {
    await q(`ALTER TABLE finance_records DROP CONSTRAINT finance_records_kind_check`);
    await q(`INSERT INTO finance_records(actor_id, kind, subject_id, reason, idempotency_key) VALUES ($1,'legacy_kind_x','s','Fictional legacy row',gen_random_uuid())`, [A]);
    await db.exec(readFileSync(new URL("../../drizzle/migrations/0038_0050_mfa_reset_and_compliance_settings.sql", import.meta.url), "utf8"));
    expect((await q(`SELECT convalidated FROM pg_constraint WHERE conname='finance_records_kind_check'`))[0]).toEqual({ convalidated: false });
    await expect(q(`INSERT INTO finance_records(actor_id, kind, subject_id, reason, idempotency_key) VALUES ($1,'other_unknown','s','x y z',gen_random_uuid())`, [A])).rejects.toThrow(/finance_records_kind_check/);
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
    // Started by a person (created_by set): automatic releases (no actor) are refused earlier when a party has a confirmed match.
    const [{ id }] = await q<{ id: string }>(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency, created_by) VALUES ($1,'release','processing',1000,'SAR',$2) RETURNING id`, [deal, A]) as [{ id: string }];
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

describe("QA fixes on the AML database layer", () => {
  const asUser = async <R = any>(uid: string, aal: "aal1" | "aal2", sql: string, params: unknown[] = []) => db.transaction(async (tx) => {
    await tx.query(`SELECT set_config('test.uid', $1, true), set_config('test.aal', $2, true)`, [uid, aal]);
    await tx.query(`SET LOCAL ROLE authenticated`);
    return (await tx.query<R>(sql, params)).rows;
  });

  it("C1: a password-only (aal1) admin cannot read AML/KYC rows or change payout IBANs, fee rules or identity reviews; aal2 can; customers unaffected", async () => {
    await q(`INSERT INTO payout_accounts(user_id, account_name, iban, verified) VALUES ($1,'Fictional Seller','SA0000000000000000000001',true) ON CONFLICT (user_id) DO UPDATE SET iban=excluded.iban, verified=true`, [SELLER]);
    await q(`INSERT INTO fee_rules(currency, percent) VALUES ('SAR', 3)`);
    const [doc] = await q<{ id: string }>(`INSERT INTO kyc_documents(user_id, file_path) VALUES ($1,'x/c1.pdf') RETURNING id`, [BUYER]);
    // aal1 admin: nothing visible, nothing changed.
    expect(await asUser(A, "aal1", `SELECT (SELECT count(*) FROM aml_cases)::int AS c, (SELECT count(*) FROM kyc_documents)::int AS k, (SELECT count(*) FROM payout_accounts)::int AS p`)).toEqual([{ c: 0, k: 0, p: 0 }]);
    expect(await asUser(A, "aal1", `UPDATE payout_accounts SET iban='SA9999' WHERE user_id=$1 RETURNING 1`, [SELLER])).toEqual([]);
    expect(await asUser(A, "aal1", `UPDATE kyc_documents SET status='approved' WHERE id=$1 RETURNING 1`, [doc!.id])).toEqual([]);
    expect(await asUser(A, "aal1", `UPDATE fee_rules SET percent=0 RETURNING 1`)).toEqual([]);
    await expect(asUser(A, "aal1", `INSERT INTO fee_rules(currency, percent) VALUES ('BHD', 0)`)).rejects.toThrow(/row-level security/);
    expect((await q(`SELECT iban FROM payout_accounts WHERE user_id=$1`, [SELLER]))[0]).toEqual({ iban: "SA0000000000000000000001" });
    // aal2 admin: the existing staff branches work again.
    expect((await asUser(A, "aal2", `SELECT (SELECT count(*) FROM aml_cases)::int AS c`))[0]!.c).toBeGreaterThan(0);
    // aal2 passes RLS, but identity reviews are server-only since QA round 3 (L-c): the staff console's server function does it.
    await expect(asUser(A, "aal2", `UPDATE kyc_documents SET status='approved' WHERE id=$1 RETURNING 1 AS ok`, [doc!.id])).rejects.toThrow(/staff console only/);
    expect(await asUser(A, "aal2", `UPDATE kyc_documents SET file_name = file_name WHERE id=$1 RETURNING 1 AS ok`, [doc!.id])).toEqual([{ ok: 1 }]);
    // Customers (non-staff) keep their own access with an aal1 session.
    expect(await asUser(SELLER, "aal1", `UPDATE payout_accounts SET account_name='Fictional Seller Co' WHERE user_id=$1 RETURNING 1 AS ok`, [SELLER])).toEqual([{ ok: 1 }]);
    expect((await asUser(BUYER, "aal1", `SELECT count(*)::int AS k FROM kyc_documents`))[0]!.k).toBeGreaterThan(0);
    // Storage (identity files): staff aal1 sees nothing.
    await q(`INSERT INTO storage.objects(bucket_id, name) VALUES ('kyc-documents', $1)`, [`${A}/staff-own.pdf`]);
    expect(await asUser(A, "aal1", `SELECT name FROM storage.objects`)).toEqual([]);
    expect((await asUser(A, "aal2", `SELECT count(*)::int AS n FROM storage.objects`))[0]!.n).toBe(1);
  });

  it("C1 break-glass: a time-limited platform setting lets aal1 staff through; it expires by itself", async () => {
    await q(`UPDATE platform_settings SET staff_mfa_break_glass_until = now() + interval '1 hour'`);
    expect((await asUser(A, "aal1", `SELECT count(*)::int AS c FROM aml_cases`))[0]!.c).toBeGreaterThan(0);
    await q(`UPDATE platform_settings SET staff_mfa_break_glass_until = now() - interval '1 minute'`);
    expect(await asUser(A, "aal1", `SELECT count(*)::int AS c FROM aml_cases`)).toEqual([{ c: 0 }]);
  });

  it("LOW: the subject of a case cannot propose or approve decisions on it", async () => {
    const { caseId } = await screeningCase(B);
    await expect(q(`SELECT aml_case_propose($1,$2,'discount','It is not me, other DOB')`, [caseId, B])).rejects.toThrow(/about yourself/);
    const [{ v }] = await q<{ v: number }>(`SELECT aml_case_propose($1,$2,'discount','Namesake with another DOB') AS v`, [caseId, A]) as [{ v: number }];
    await expect(q(`SELECT aml_case_decide($1,$2,$3,true,'Not me')`, [caseId, B, v])).rejects.toThrow(/about yourself/);
  });

  it("LOW: the service role cannot change cases directly, even with the decision flag set (only the definer functions can)", async () => {
    const { caseId } = await screeningCase(T);
    await expect(db.transaction(async (tx) => {
      await tx.query(`SET LOCAL ROLE service_role`);
      await tx.query(`SELECT set_config('insight.aml_decision','on',true)`);
      await tx.query(`UPDATE aml_cases SET holds_money=false, status='closed' WHERE id=$1`, [caseId]);
    })).rejects.toThrow(/permission denied/);
    await q(`SELECT aml_case_set_status($1,$2,'escalated','Needs the compliance officer')`, [A, caseId]);
    await q(`SELECT aml_case_assign($1,$2,$3)`, [A, caseId, B]);
    await expect(q(`SELECT aml_case_set_status($1,$2,'closed','skip four eyes')`, [A, caseId])).rejects.toThrow(/four-eyes/);
    await expect(q(`SELECT aml_case_assign($1,$2,$3)`, [SUPPORT, caseId, A])).rejects.toThrow(/cannot work/);
    expect((await q(`SELECT status, assignee_id FROM aml_cases WHERE id=$1`, [caseId]))[0]).toEqual({ status: "escalated", assignee_id: B });
  });

  it("H1: a held auction organiser (split beneficiary) is skipped by auto-release; other deals still release", async () => {
    const ORG = "00000000-0000-4000-8000-0000000000e1";
    const [auction] = await q<{ id: string }>(`INSERT INTO deals(ref, status, deal_type, amount, currency, buyer_id, seller_id, auto_release_at) VALUES ('DL-AUC','delivered','auction',2000,'SAR',$1,$2, now() - interval '1 day') RETURNING id`, [BUYER, SELLER]);
    await q(`INSERT INTO deal_payout_splits(deal_id, beneficiary_id) VALUES ($1,$2)`, [auction!.id, ORG]);
    // Fresh parties (BUYER has a confirmed match from an earlier test, which auto-release never pays).
    const [plain] = await q<{ id: string }>(`INSERT INTO deals(ref, status, amount, currency, buyer_id, seller_id, auto_release_at) VALUES ('DL-PLAIN','delivered',500,'SAR',gen_random_uuid(),gen_random_uuid(), now() - interval '1 day') RETURNING id`);
    await screeningCase(ORG);
    await q(`SELECT run_auto_release()`);
    expect((await q(`SELECT count(*)::int AS n FROM deal_transactions WHERE deal_id=$1 AND kind='release'`, [auction!.id]))[0]).toEqual({ n: 0 });
    expect((await q(`SELECT count(*)::int AS n FROM deal_transactions WHERE deal_id=$1 AND kind='release'`, [plain!.id]))[0]).toEqual({ n: 1 });
  });

  it("M8: refunds are frozen only while a CONFIRMED match is on hold (not for potential matches, not after lift_hold)", async () => {
    const P = "00000000-0000-4000-8000-0000000000f2";
    await q(`INSERT INTO profiles(id, full_name) VALUES ($1,'Fictional Refund Buyer')`, [P]);
    const { caseId } = await screeningCase(P);
    const [d] = await q<{ id: string }>(`INSERT INTO deals(ref, status, amount, currency, buyer_id, seller_id) VALUES ('DL-REF','held',100,'SAR',$1,$2) RETURNING id`, [P, SELLER]);
    const refund = () => q(`INSERT INTO deal_transactions(deal_id, kind, status, amount, currency) VALUES ($1,'refund','processing',1,'SAR')`, [d!.id]);
    await refund(); // potential match: refunds allowed
    const step = async (dec: string, by: string, ok: string) => { const [{ v }] = await q<{ v: number }>(`SELECT aml_case_propose($1,$2,$3,'Fictional reason for the decision') AS v`, [caseId, by, dec]) as [{ v: number }]; await q(`SELECT aml_case_decide($1,$2,$3,true,'Approved after review')`, [caseId, ok, v]); };
    await step("confirm_match", A, B);
    await expect(refund()).rejects.toThrow(/Refund frozen/);
    await step("lift_hold", B, A);
    await refund();
  });

  it("M7: list replace is atomic and needs a second admin; append applies at once; every change is audited", async () => {
    const rows = (names: string[]) => JSON.stringify(names.map((n) => ({ name: n, category: "internal_watchlist", name_normalized: n.toLowerCase(), aliases: [] })));
    await q(`SELECT aml_list_stage($1,'qa_list','a.csv',repeat('a',64),'Initial fictional list','append',$2::jsonb)`, [A, rows(["Old One", "Old Two"])]);
    const active = async () => (await q(`SELECT name FROM aml_list_entries WHERE list_code='qa_list' AND active ORDER BY name`)).map((r: any) => r.name);
    expect(await active()).toEqual(["Old One", "Old Two"]);
    const [{ id: up }] = await q<{ id: string }>(`SELECT aml_list_stage($1,'qa_list','b.csv',repeat('b',64),'Replace with v2','replace',$2::jsonb) AS id`, [A, rows(["New One"])]) as [{ id: string }];
    expect(await active()).toEqual(["Old One", "Old Two"]);
    await expect(q(`SELECT aml_list_stage($1,'qa_list','c.csv',repeat('c',64),'Another replace','replace',$2::jsonb)`, [B, rows(["X"])])).rejects.toThrow(/already waiting/);
    await expect(q(`SELECT aml_list_decide($1,$2,true,'self')`, [A, up])).rejects.toThrow(/second admin/);
    await q(`SELECT aml_list_decide($1,$2,true,'Checked the source file')`, [B, up]);
    expect(await active()).toEqual(["New One"]);
    const [{ id: del }] = await q<{ id: string }>(`SELECT aml_list_stage($1,'qa_list','-',repeat('d',64),'List withdrawn by source','deactivate','[]'::jsonb) AS id`, [B]) as [{ id: string }];
    await q(`SELECT aml_list_decide($1,$2,true,'Agreed')`, [A, del]);
    expect(await active()).toEqual([]);
    await expect(q(`UPDATE aml_list_entries SET active=true WHERE list_code='qa_list'`)).resolves.toBeDefined(); // owner (tests) only
    const g = await q(`SELECT has_table_privilege('service_role','aml_list_entries','UPDATE') AS u, has_table_privilege('service_role','aml_list_uploads','INSERT') AS i`);
    expect(g[0]).toEqual({ u: false, i: false });
    expect((await q(`SELECT action FROM audit_logs WHERE action LIKE 'AML_LIST_%' ORDER BY created_at`)).map((r: any) => r.action)).toEqual(["AML_LIST_APPEND", "AML_LIST_REPLACE", "AML_LIST_APPROVE", "AML_LIST_DEACTIVATE", "AML_LIST_APPROVE"]);
  });

  it("H2: audit rows written for AML tables carry identifiers only (no names, titles, matches or notes)", async () => {
    const rows = await q(`SELECT old_value, new_value FROM audit_logs WHERE entity IN ('aml_cases','aml_screenings','aml_case_notes','aml_list_entries') AND action IN ('INSERT','UPDATE')`);
    expect(rows.length).toBeGreaterThan(0);
    const text = JSON.stringify(rows);
    expect(text).not.toMatch(/title|Potential match|matches|body|Old One|New One|fictional/i);
    for (const r of rows) for (const v of [r.old_value, r.new_value]) if (v) expect(Object.keys(v).every((k) => ["id", "case_id", "subject_user_id", "user_id", "upload_id"].includes(k))).toBe(true);
  });

  it("LOW retention: an open deal keeps everything retained; with no open deal the last activity counts; reset requests are retained", async () => {
    const OLD = "00000000-0000-4000-8000-0000000000f3";
    await q(`INSERT INTO profiles(id, full_name, updated_at) VALUES ($1,'Dormant Customer', now() - interval '13 years')`, [OLD]);
    await q(`INSERT INTO payout_accounts(user_id, account_name) VALUES ($1,'Dormant Customer')`, [OLD]);
    const [d] = await q<{ id: string }>(`INSERT INTO deals(ref, status, amount, currency, buyer_id, updated_at) VALUES ('DL-OLD','held',1,'SAR',$1, now() - interval '13 years') RETURNING id`, [OLD]);
    await expect(q(`DELETE FROM payout_accounts WHERE user_id=$1`, [OLD])).rejects.toThrow(/Retained record/);
    await q(`UPDATE deals SET status='completed', updated_at = now() - interval '13 years' WHERE id=$1`, [d!.id]);
    await q(`UPDATE profiles SET updated_at = now() - interval '13 years' WHERE id=$1`, [OLD]);
    await q(`DELETE FROM payout_accounts WHERE user_id=$1`, [OLD]);
    await expect(q(`DELETE FROM mfa_reset_requests WHERE true`)).rejects.toThrow(/Retained record/);
  });
});
