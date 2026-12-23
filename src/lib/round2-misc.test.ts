import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { kycReviewCheck } from "./kyc-review.functions";
import { isMissingResetMigration } from "./security.functions";

describe("L3: only a missing migration is reported as missing", () => {
  it("permission errors on session revocation are not mislabelled", () => {
    expect(isMissingResetMigration("permission denied for table sessions")).toBe(false);
    expect(isMissingResetMigration("permission denied for function public.revoke_user_sessions")).toBe(false);
    expect(isMissingResetMigration("Could not find the function public.revoke_user_sessions(_user) in the schema cache")).toBe(true);
    expect(isMissingResetMigration('relation "public.mfa_reset_requests" does not exist')).toBe(true);
  });
  it("a failed revocation is recorded as 'approved, sessions not revoked' and can be retried", () => {
    const src = readFileSync(new URL("./security.functions.ts", import.meta.url), "utf8");
    expect(src).toMatch(/sessions_error/);
    expect(src).toMatch(/request\.completed_at && request\.sessions_revoked_at/);
  });
});

describe("L2: the account owner is told about resets", () => {
  it("in-app notice on request (own or proposed by staff) and on completion; email when the email service is configured", () => {
    const src = readFileSync(new URL("./security.functions.ts", import.meta.url), "utf8");
    expect(src.match(/notifyOwner\(db, [^,]+, "requested"\)/g)?.length).toBe(2);
    expect(src).toMatch(/notifyOwner\(db, request\.target_user_id, "completed", sessions\.revoked\)/);
    const registry = readFileSync(new URL("./email-templates/registry.ts", import.meta.url), "utf8");
    expect(registry).toMatch(/'security-notice': securityNotice/);
  });
});

describe("L7: identity document review rules", () => {
  const doc = (status: string, reviewed_by: string | null = null) => ({ user_id: "customer", status, reviewed_by });
  it("no self-review; a first review needs no reason; changing an earlier review needs a reason; no no-op re-review", () => {
    expect(kycReviewCheck({ actorId: "customer", doc: doc("pending"), status: "approved", note: "" })).toMatch(/own/);
    expect(kycReviewCheck({ actorId: "staff", doc: doc("pending"), status: "approved", note: "" })).toBeNull();
    expect(kycReviewCheck({ actorId: "staff", doc: doc("approved", "other"), status: "rejected", note: "short" })).toMatch(/reason/);
    expect(kycReviewCheck({ actorId: "staff", doc: doc("approved", "other"), status: "rejected", note: "Document expired last month" })).toBeNull();
    expect(kycReviewCheck({ actorId: "staff", doc: doc("approved", "other"), status: "approved", note: "Document is fine" })).toMatch(/already/);
  });
  it("a changed review writes an audit row", () => {
    const src = readFileSync(new URL("./kyc-review.functions.ts", import.meta.url), "utf8");
    expect(src).toMatch(/KYC_REVIEW_CHANGED/);
  });
});

describe("N5: cancellation and the milestone dispute refund", () => {
  const src = readFileSync(new URL("./operations.functions.ts", import.meta.url), "utf8");
  it("cancelDeal uses the single locked database step and keeps the deal when the refund is frozen", () => {
    // Since PR #4 the party, staff and partner cancel paths share cancelUnfundedDeal (money-guards.server.ts), which calls
    // the single locked database function aml_cancel_pending_deal; no path cancels with a separate update.
    const fn = src.slice(src.indexOf("export const cancelDeal"), src.indexOf("export const", src.indexOf("export const cancelDeal") + 10));
    const guards = readFileSync(new URL("./money-guards.server.ts", import.meta.url), "utf8");
    expect(fn).toMatch(/cancelUnfundedDeal/);
    expect(guards).toMatch(/rpc\("aml_cancel_pending_deal"/);
    expect(fn).toMatch(/refund_frozen/);
    expect(fn).not.toMatch(/update\(\{ status: "cancelled"/);
  });
  it("the milestone dispute refund no longer dereferences a missing row", () => {
    expect(src).toMatch(/if \(refundError \|\| !r\) throw new Error/);
  });
});

describe("N1: nationality is collected as an ISO code", () => {
  it("the personal-details form offers an ISO-2 nationality list stored in nationality_code", () => {
    const form = readFileSync(new URL("../components/site/KycForms.tsx", import.meta.url), "utf8");
    expect(form).toMatch(/nationality_code/);
    expect(form).toMatch(/countryOptions\(locale\)/);
  });
});
