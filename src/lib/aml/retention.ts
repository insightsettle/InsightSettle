/**
 * Record retention. Deal, ledger, KYC, AML and audit records are kept for RECORD_RETENTION_YEARS after the relationship
 * ends (the latest of: last deal activity, account closure, last AML case activity). The setting
 * platform_settings.record_retention_years (default 10, never below 10) changes only through an approved proposal.
 * A deletion request never deletes a record under retention: the database guard (migration 0052) refuses it.
 */
export const RECORD_RETENTION_YEARS = 10;
export const RETAINED_RECORD_TABLES = [
  "deals", "deal_transactions", "ledger_entries", "tax_invoices", "deal_events", "disputes", "dispute_evidence", "deal_attachments",
  "kyc_documents", "profiles", "business_profiles", "payout_accounts", "audit_logs",
  "aml_screenings", "aml_alerts", "aml_cases", "aml_case_notes", "aml_case_files", "aml_list_uploads",
] as const;

export function retentionUntil(relationshipEnd: Date | string, years = RECORD_RETENTION_YEARS): Date {
  const d = new Date(relationshipEnd);
  const out = new Date(d.getTime());
  out.setUTCFullYear(d.getUTCFullYear() + Math.max(RECORD_RETENTION_YEARS, years));
  return out;
}

export function underRetention(relationshipEnd: Date | string | null, now = new Date(), years = RECORD_RETENTION_YEARS): boolean {
  // Unknown or still-active relationship: always retained.
  if (relationshipEnd == null) return true;
  return retentionUntil(relationshipEnd, years).getTime() > now.getTime();
}
