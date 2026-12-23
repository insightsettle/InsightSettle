/**
 * Who may see AML data: admins, operations, finance and view-only staff. Support-level staff talk to customers, so they
 * never see screening matches, cases or alerts (avoids tipping off) — not in the AML queue, not in the staff history and
 * not in verification messages.
 */
import type { StaffLevel } from "@/lib/staff-levels";

export function canReadAml(level: StaffLevel | null): boolean {
  return level === "admin" || level === "operations" || level === "finance" || level === "viewer";
}

const AML_ENTITIES = new Set(["aml_cases", "aml_screenings", "aml_alerts", "aml_case_notes", "aml_case_files", "aml_list_entries", "aml_list_uploads", "party_risk_ratings"]);

/** An audit_logs row that is about AML (table copies or AML_* actions). */
export function isAmlAuditRow(row: { entity?: string | null; action?: string | null }): boolean {
  return AML_ENTITIES.has(String(row.entity ?? "")) || /^AML_/.test(String(row.action ?? ""));
}

/** Neutral wording for staff without AML access when a verification is stopped by screening. */
export const VERIFICATION_PAUSED_MESSAGE =
  "Verification is paused for review by the compliance team. No action is needed from you. · التوثيق متوقف مؤقتًا لمراجعة فريق الامتثال. لا يلزمك أي إجراء.";
