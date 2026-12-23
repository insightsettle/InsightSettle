/**
 * "Prepare suspicious-activity report": compiles a case file for the compliance officer (JSON, also rendered as PDF in
 * the console). It is recorded as PREPARED, never as filed. Whether to file with the Financial Intelligence Unit is
 * decided by the responsible compliance officer outside Insight; Insight never files automatically.
 */
export const SAR_DISCLAIMER_EN =
  "Case file prepared for review by the compliance officer. Not filed. The decision to file a suspicious-activity report with the Financial Intelligence Unit is made by the responsible compliance officer.";
export const SAR_DISCLAIMER_AR =
  "ملف حالة مُعدّ لمراجعة مسؤول الامتثال. لم يُرفع. قرار رفع بلاغ عن نشاط مشبوه إلى وحدة المعلومات المالية يتخذه مسؤول الامتثال المختص.";

export type CaseFileInput = {
  case: Record<string, unknown>;
  subject: { id: string; profile: Record<string, unknown> | null; business: Record<string, unknown> | null; payout: Record<string, unknown> | null; rating: Record<string, unknown> | null };
  deals: Record<string, unknown>[];
  transactions: Record<string, unknown>[];
  ledger: Record<string, unknown>[];
  events: Record<string, unknown>[];
  documents: Record<string, unknown>[];
  screenings: Record<string, unknown>[];
  alerts: Record<string, unknown>[];
  notes: Record<string, unknown>[];
  preparedBy: string;
  preparedAt: string;
};

/** Masks an IBAN to its last 4 characters; other identifiers are kept for the compliance officer. */
export function maskIban(iban: unknown): string | null {
  const s = String(iban ?? "").replace(/\s+/g, "");
  return s ? `••••${s.slice(-4)}` : null;
}

export function buildCaseFile(i: CaseFileInput) {
  const timeline = [
    ...i.events.map((e) => ({ at: String(e["created_at"] ?? ""), source: "deal_event", text: `${e["title"] ?? ""}${e["note"] ? ` — ${e["note"]}` : ""}`, deal_id: e["deal_id"] ?? null })),
    ...i.transactions.map((t) => ({ at: String(t["created_at"] ?? ""), source: "transaction", text: `${t["kind"]} ${t["amount"]} ${t["currency"]} (${t["status"]})`, deal_id: t["deal_id"] ?? null })),
    ...i.screenings.map((s) => ({ at: String(s["created_at"] ?? ""), source: "screening", text: `${s["trigger"]}: ${s["result"]}${s["disposition"] ? ` → ${s["disposition"]}` : ""}`, deal_id: null })),
    ...i.alerts.map((a) => ({ at: String(a["created_at"] ?? ""), source: "alert", text: `${a["rule_code"]} (${a["severity"]})`, deal_id: a["deal_id"] ?? null })),
    ...i.notes.map((n) => ({ at: String(n["created_at"] ?? ""), source: "case_note", text: `${n["kind"]}: ${n["body"] ?? ""}${n["url"] ? ` ${n["url"]}` : ""}`, deal_id: null })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  return {
    format: "insight-aml-case-file/v1",
    status: "prepared_not_filed" as const,
    disclaimer: { en: SAR_DISCLAIMER_EN, ar: SAR_DISCLAIMER_AR },
    prepared_by: i.preparedBy,
    prepared_at: i.preparedAt,
    case: i.case,
    subject: { ...i.subject, payout: i.subject.payout ? { ...i.subject.payout, iban: maskIban(i.subject.payout["iban"]) } : null },
    deals: i.deals,
    transactions: i.transactions,
    ledger: i.ledger,
    documents: i.documents.map((d) => ({ kind: d["kind"] ?? d["doc_type"] ?? d["category"] ?? null, file_name: d["file_name"] ?? null, status: d["status"] ?? null, created_at: d["created_at"] ?? null, deal_id: d["deal_id"] ?? null })),
    screenings: i.screenings,
    alerts: i.alerts,
    notes: i.notes,
    timeline,
    totals: {
      deals: i.deals.length,
      by_currency: i.deals.reduce<Record<string, number>>((m, d) => { const c = String(d["currency"] ?? ""); m[c] = Math.round(((m[c] ?? 0) + Number(d["amount"] ?? 0)) * 1000) / 1000; return m; }, {}),
    },
  };
}
export type CaseFile = ReturnType<typeof buildCaseFile>;

/** Plain text lines of a case file for the PDF export (the JSON stays the authoritative version). */
export function caseFileLines(f: CaseFile): string[] {
  const lines = [`Insight AML case file · ${String(f.case["ref"] ?? "")}`, f.disclaimer.en, `Prepared ${f.prepared_at} by ${f.prepared_by}`, ""];
  const section = (title: string, rows: unknown[]) => { lines.push(`${title} (${rows.length})`); for (const r of rows) lines.push(`  ${JSON.stringify(r)}`); lines.push(""); };
  lines.push(`Case: ${JSON.stringify(f.case)}`, `Subject: ${JSON.stringify(f.subject)}`, "");
  section("Deals", f.deals); section("Transactions", f.transactions); section("Ledger", f.ledger); section("Documents", f.documents);
  section("Screenings", f.screenings); section("Alerts", f.alerts); section("Notes", f.notes); section("Timeline", f.timeline);
  return lines;
}
