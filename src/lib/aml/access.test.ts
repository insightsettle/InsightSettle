import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { canReadAml, isAmlAuditRow, VERIFICATION_PAUSED_MESSAGE } from "./access";

describe("H2/M6: who sees AML data", () => {
  it("support level never sees AML; admin, operations, finance and view-only do", () => {
    expect(canReadAml("support")).toBe(false);
    expect(canReadAml(null)).toBe(false);
    for (const l of ["admin", "operations", "finance", "viewer"] as const) expect(canReadAml(l)).toBe(true);
  });
  it("AML audit rows are recognised by table or AML_* action (filtered from the staff history for support)", () => {
    expect(isAmlAuditRow({ entity: "aml_cases", action: "UPDATE" })).toBe(true);
    expect(isAmlAuditRow({ entity: "party_risk_ratings", action: "INSERT" })).toBe(true);
    expect(isAmlAuditRow({ entity: "finance_records", action: "AML_LIST_APPEND" })).toBe(true);
    expect(isAmlAuditRow({ entity: "deals", action: "UPDATE" })).toBe(false);
  });
  it("the neutral verification message says nothing about matches or cases", () => {
    expect(VERIFICATION_PAUSED_MESSAGE).not.toMatch(/match|case|AML|sanction/i);
  });
  it("listAuditLog applies the filter for staff without AML access", () => {
    const src = readFileSync(new URL("../admin.functions.ts", import.meta.url), "utf8");
    const fn = src.slice(src.indexOf("export const listAuditLog"), src.indexOf("export const getReportData"));
    expect(fn).toMatch(/canReadAml/);
    expect(fn).toMatch(/isAmlAuditRow/);
  });
});

describe("C1: the console KYC review runs on the server", () => {
  it("the browser library no longer reads all documents or writes reviews; the console uses the staff server functions", () => {
    const kyc = readFileSync(new URL("../kyc.ts", import.meta.url), "utf8");
    expect(kyc).not.toMatch(/listAllKycDocuments|reviewKycDocument|reviewed_by/);
    const page = readFileSync(new URL("../../routes/console.kyc.tsx", import.meta.url), "utf8");
    expect(page).toMatch(/staffReviewKycDocument/);
    expect(page).not.toMatch(/from "@\/integrations\/supabase\/client"/);
    const fns = readFileSync(new URL("../kyc-review.functions.ts", import.meta.url), "utf8");
    expect(fns.match(/requireStaffAccess\(context, capability\)/g)?.length).toBe(1);
    expect(fns).toMatch(/staff\(context, "support"\)/);
  });
});
