/**
 * Staff AML console: overview, alerts, cases, lists and compliance settings. Server functions only; the service role
 * writes after the staff guard (two-step required). Support-only staff cannot see AML data (they talk to customers).
 * Insight prepares evidence for the licensed partner's compliance officer; it never files reports itself.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { CASE_DECISIONS, caseDecisionStep, canMoveStatus, type CaseRow } from "./aml/cases";
import { rulesSchema } from "./aml/rules";

const uuid = z.string().uuid();
const NOT_INSTALLED = "The AML tables are not installed yet: database migrations 0050-0052 must be applied. · جداول مكافحة غسل الأموال غير مثبتة بعد: يجب تطبيق الترحيلات 0050-0052.";

async function amlStaff(context: any, capability: "read" | "finance" | "admin" = "read") {
  const { requireStaffAccess, staffLevelFor } = await import("./staff-auth.server");
  const db = (await requireStaffAccess(context, capability)) as any;
  const { canReadAml } = await import("./aml/access");
  if (capability === "read" && !canReadAml(await staffLevelFor(context))) throw new Error("AML data is not available to the support level. · بيانات مكافحة غسل الأموال غير متاحة لمستوى الدعم.");
  return db;
}
async function must<T = any>(p: PromiseLike<{ data: any; error: any }>): Promise<T> {
  const r = await p;
  if (r.error) {
    const { isAmlNotInstalled } = await import("./aml.server");
    if (isAmlNotInstalled(r.error)) throw new Error(NOT_INSTALLED);
    throw new Error(String(r.error.message ?? "Request failed"));
  }
  return r.data as T;
}
async function names(db: any, ids: (string | null | undefined)[]) {
  const list = [...new Set(ids.filter((x): x is string => !!x))];
  if (!list.length) return {} as Record<string, string>;
  const rows = await must<{ id: string; full_name: string | null }[]>(db.from("profiles").select("id, full_name").in("id", list.slice(0, 1000)));
  return Object.fromEntries(rows.map((r) => [r.id, r.full_name?.trim() || r.id.slice(0, 8)]));
}
async function note(db: any, caseId: string, authorId: string | null, kind: string, body: string, url: string | null = null) {
  await must(db.from("aml_case_notes").insert({ case_id: caseId, author_id: authorId, kind, body: body.slice(0, 4000), url }));
}

// ── Overview ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export const amlOverview = createServerFn({ method: "GET" }).middleware([requireSupabaseAuth]).handler(async ({ context }) => {
  const db = await amlStaff(context);
  const { loadRules } = await import("./aml.server");
  const settings = await loadRules(db);
  const probe = await db.from("aml_cases").select("id", { count: "exact", head: true });
  const { isAmlNotInstalled } = await import("./aml.server");
  if (probe.error && isAmlNotInstalled(probe.error)) return { installed: false as const, settings, actorId: context.userId as string };
  const [alerts, cases, ratings, entries, uploads, proposals] = await Promise.all([
    must<any[]>(db.from("aml_alerts").select("severity, status, rule_code").neq("status", "closed").limit(5000)),
    must<any[]>(db.from("aml_cases").select("status, holds_money, proposed_decision").limit(5000)),
    must<any[]>(db.from("party_risk_ratings").select("user_id, level, score, factors, edd_required, next_rescreen_at, last_screened_at").order("score", { ascending: false }).limit(2000)),
    must<any[]>(db.from("aml_list_entries").select("list_code, category").eq("active", true).limit(50000)),
    must<any[]>(db.from("aml_list_uploads").select("id, list_code, file_name, row_count, replaced_count, uploaded_by, reason, created_at, sha256, mode, status, decided_by").order("created_at", { ascending: false }).limit(30)),
    must<any[]>(db.from("finance_records").select("id, actor_id, kind, subject_id, payload, reason, created_at").in("kind", ["compliance_settings_proposal", "approval", "rejection"]).order("created_at", { ascending: false }).limit(500)),
  ]);
  const decided = new Set(proposals.filter((p) => p.kind !== "compliance_settings_proposal").map((p) => p.subject_id));
  const pending = proposals.filter((p) => p.kind === "compliance_settings_proposal" && !decided.has(p.id));
  const count = <T,>(rows: T[], key: (r: T) => string) => rows.reduce<Record<string, number>>((m, r) => { const k = key(r); m[k] = (m[k] ?? 0) + 1; return m; }, {});
  const high = ratings.filter((r) => r.level === "high").slice(0, 50);
  const who = await names(db, [...high.map((r) => r.user_id), ...uploads.map((u) => u.uploaded_by), ...pending.map((p) => p.actor_id)]);
  return {
    installed: true as const, settings, actorId: context.userId as string,
    alertsBySeverity: count(alerts.filter((a) => a.status === "open"), (a) => a.severity),
    alertsByRule: count(alerts, (a) => a.rule_code),
    casesByStatus: count(cases, (c) => c.status),
    holds: cases.filter((c) => c.holds_money).length,
    awaitingSecondApproval: cases.filter((c) => c.proposed_decision).length,
    ratings: count(ratings, (r) => r.level),
    highRisk: high.map((r) => ({ ...r, name: who[r.user_id] ?? r.user_id.slice(0, 8) })),
    lists: count(entries, (e) => `${e.list_code} · ${e.category}`),
    uploads: uploads.map((u) => ({ ...u, uploaded_by_name: who[u.uploaded_by] ?? "" })),
    pendingSettings: pending.map((p) => ({ ...p, actor_name: who[p.actor_id] ?? "" })),
    providers: [{ id: "local_list", label: "Insight local lists", connected: true }, { id: "external_vendor", label: "External screening vendor", connected: false }],
  };
});

// ── Alerts ───────────────────────────────────────────────────────────────────────────────────────────────────────────
export const amlAlerts = createServerFn({ method: "GET" }).middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ status: z.enum(["open", "in_case", "closed", "all"]).default("open") }).parse(i ?? {}))
  .handler(async ({ context, data }) => {
    const db = await amlStaff(context);
    let q = db.from("aml_alerts").select("*").order("created_at", { ascending: false }).limit(300);
    if (data.status !== "all") q = q.eq("status", data.status);
    const rows = await must<any[]>(q);
    const who = await names(db, rows.map((r) => r.subject_user_id));
    const dealIds = [...new Set(rows.map((r) => r.deal_id).filter(Boolean))];
    const deals = dealIds.length ? await must<{ id: string; ref: string }[]>(db.from("deals").select("id, ref").in("id", dealIds)) : [];
    return rows.map((r) => ({ ...r, subject_name: who[r.subject_user_id] ?? "", deal_ref: deals.find((d) => d.id === r.deal_id)?.ref ?? null }));
  });

/** Groups open alerts of one party into a case (reuses the party's open alert case). */
export const amlOpenCaseFromAlerts = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ alertIds: z.array(uuid).min(1).max(100), title: z.string().trim().min(3).max(300) }).parse(i))
  .handler(async ({ context, data }) => {
    const db = await amlStaff(context, "finance");
    const alerts = await must<any[]>(db.from("aml_alerts").select("id, subject_user_id, status, rule_code").in("id", data.alertIds));
    const subjects = [...new Set(alerts.map((a) => a.subject_user_id))];
    if (alerts.length !== data.alertIds.length || subjects.length !== 1) throw new Error("Choose open alerts of one party.");
    if (alerts.some((a) => a.status !== "open")) throw new Error("Only open alerts can be added to a case.");
    const existing = await must<any[]>(db.from("aml_cases").select("id").eq("subject_user_id", subjects[0]).eq("origin", "alert").neq("status", "closed").limit(1));
    const caseId: string = existing[0]?.id ?? String(await must(db.rpc("aml_case_create", { _actor: context.userId, _subject: subjects[0], _origin: "alert", _title: data.title })));
    await must(db.from("aml_alerts").update({ status: "in_case", case_id: caseId, updated_at: new Date().toISOString() }).in("id", data.alertIds).eq("status", "open"));
    await note(db, caseId, context.userId, "alert_linked", `Alerts added: ${alerts.map((a) => a.rule_code).join(", ")}`);
    return { caseId };
  });

// ── Cases ────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const amlCases = createServerFn({ method: "GET" }).middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ status: z.enum(["active", "open", "under_review", "escalated", "closed", "all"]).default("active") }).parse(i ?? {}))
  .handler(async ({ context, data }) => {
    const db = await amlStaff(context);
    let q = db.from("aml_cases").select("*").order("updated_at", { ascending: false }).limit(300);
    if (data.status === "active") q = q.neq("status", "closed"); else if (data.status !== "all") q = q.eq("status", data.status);
    const rows = await must<any[]>(q);
    const who = await names(db, rows.flatMap((r) => [r.subject_user_id, r.assignee_id]));
    return rows.map((r) => ({ ...r, subject_name: who[r.subject_user_id] ?? "", assignee_name: r.assignee_id ? who[r.assignee_id] ?? "" : null }));
  });

/** Deals a refund_only decision would cover now; undefined when the check is unavailable (the database still decides). */
async function refundOnlyDeals(db: any, caseId: string): Promise<string[] | undefined> {
  const { data, error } = await db.rpc("aml_case_refund_only_deals", { _case: caseId });
  if (error) return undefined;
  return Array.isArray(data) ? (data as string[]) : [];
}

async function loadCaseBundle(db: any, caseId: string) {
  const c = await must<any>(db.from("aml_cases").select("*").eq("id", caseId).maybeSingle());
  if (!c) throw new Error("AML case not found.");
  c.refund_only_deals = await refundOnlyDeals(db, caseId);
  const uid = c.subject_user_id as string;
  const [notes, screenings, alerts, files, profile, business, payout, rating, deals, kyc] = await Promise.all([
    must<any[]>(db.from("aml_case_notes").select("*").eq("case_id", caseId).order("created_at")),
    must<any[]>(db.from("aml_screenings").select("id, trigger, result, disposition, top_score, subjects, matches, flags, providers, created_at").eq("subject_user_id", uid).order("created_at", { ascending: false }).limit(50)),
    must<any[]>(db.from("aml_alerts").select("*").eq("subject_user_id", uid).order("created_at", { ascending: false }).limit(100)),
    must<any[]>(db.from("aml_case_files").select("id, prepared_by, sha256, status, created_at").eq("case_id", caseId).order("created_at", { ascending: false })),
    must<any>(db.from("profiles").select("id, full_name, country, nationality, date_of_birth, account_type, verification_status, account_state, created_at").eq("id", uid).maybeSingle()),
    must<any>(db.from("business_profiles").select("legal_name, registration_number, country, authorized_person, verification_status").eq("user_id", uid).maybeSingle()),
    must<any>(db.from("payout_accounts").select("account_name, bank_name, iban, country, verified").eq("user_id", uid).maybeSingle()),
    must<any>(db.from("party_risk_ratings").select("*").eq("user_id", uid).maybeSingle()),
    must<any[]>(db.from("deals").select("id, ref, title, amount, currency, status, buyer_id, seller_id, supplier_country, delivery_country, created_at").or(`buyer_id.eq.${uid},seller_id.eq.${uid}`).order("created_at", { ascending: false }).limit(200)),
    must<any[]>(db.from("kyc_documents").select("doc_type, file_name, status, created_at").eq("user_id", uid)),
  ]);
  return { c, notes, screenings, alerts, files, profile, business, payout, rating, deals, kyc };
}

export const amlCaseDetail = createServerFn({ method: "GET" }).middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ caseId: uuid }).parse(i))
  .handler(async ({ context, data }) => {
    const db = await amlStaff(context);
    const b = await loadCaseBundle(db, data.caseId);
    const who = await names(db, [b.c.subject_user_id, b.c.assignee_id, b.c.proposed_by, b.c.decided_by, ...b.notes.map((n) => n.author_id), ...b.files.map((f) => f.prepared_by)]);
    const { maskIban } = await import("./aml/sar");
    const staffRows = await must<{ user_id: string; role: string }[]>(db.from("user_roles").select("user_id, role").in("role", ["admin", "super_admin", "staff"]));
    const staffIds = [...new Set(staffRows.map((r) => r.user_id))];
    const staffNames = await names(db, staffIds);
    return {
      ...b, payout: b.payout ? { ...b.payout, iban: maskIban(b.payout.iban) } : null, names: who, actorId: context.userId as string,
      staff: staffIds.map((id) => ({ id, name: staffNames[id] ?? id.slice(0, 8) })),
    };
  });

export const amlCaseAssign = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ caseId: uuid, assigneeId: uuid.nullable() }).parse(i))
  .handler(async ({ context, data }) => {
    const db = await amlStaff(context, "finance");
    await must(db.rpc("aml_case_assign", { _actor: context.userId, _case: data.caseId, _assignee: data.assigneeId }));
    return { ok: true };
  });

export const amlCaseAddNote = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ caseId: uuid, kind: z.enum(["note", "evidence_link"]), body: z.string().trim().min(2).max(4000), url: z.string().url().startsWith("https://").max(1000).optional() }).parse(i))
  .handler(async ({ context, data }) => {
    const db = await amlStaff(context, "finance");
    if (data.kind === "evidence_link" && !data.url) throw new Error("An evidence link needs an https:// address.");
    await note(db, data.caseId, context.userId, data.kind, data.body, data.url ?? null);
    await must(db.rpc("aml_case_touch", { _case: data.caseId }));
    return { ok: true };
  });

export const amlCaseSetStatus = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ caseId: uuid, status: z.enum(["open", "under_review", "escalated"]), reason: z.string().trim().min(3).max(1000) }).parse(i))
  .handler(async ({ context, data }) => {
    const db = await amlStaff(context, "finance");
    const c = await must<any>(db.from("aml_cases").select("status").eq("id", data.caseId).maybeSingle());
    if (!c) throw new Error("AML case not found.");
    if (!canMoveStatus(c.status, data.status)) throw new Error("Closing a case needs a four-eyes decision; a closed case cannot be reopened.");
    await must(db.rpc("aml_case_set_status", { _actor: context.userId, _case: data.caseId, _status: data.status, _reason: data.reason }));
    return { ok: true };
  });

export const amlCaseCreateManual = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ userId: uuid, title: z.string().trim().min(3).max(300), reason: z.string().trim().min(10).max(2000) }).parse(i))
  .handler(async ({ context, data }) => {
    const db = await amlStaff(context, "finance");
    const caseId = String(await must(db.rpc("aml_case_create", { _actor: context.userId, _subject: data.userId, _origin: "manual", _title: data.title })));
    await note(db, caseId, context.userId, "note", data.reason);
    return { caseId };
  });

/** Four-eyes step 1: propose a decision with a reason. */
export const amlCasePropose = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ caseId: uuid, decision: z.enum(CASE_DECISIONS), reason: z.string().trim().min(10).max(2000) }).parse(i))
  .handler(async ({ context, data }) => {
    const db = await amlStaff(context, "finance");
    const c = await must<CaseRow | null>(db.from("aml_cases").select("id, subject_user_id, status, origin, holds_money, decision, proposed_decision, proposed_by, proposal_version, refund_allowed").eq("id", data.caseId).maybeSingle());
    if (!c) throw new Error("AML case not found.");
    c.refund_only_deals = await refundOnlyDeals(db, c.id);
    if ((c as any).subject_user_id === context.userId) throw new Error("You cannot decide a case about yourself.");
    const step = caseDecisionStep({ actorId: context.userId, decision: data.decision, c });
    if (step.kind !== "propose") throw new Error(step.kind === "refuse" ? step.message : "A decision is already proposed.");
    const { assertEstablishedProposer } = await import("./approver-independence.server");
    await assertEstablishedProposer(db, context.userId);
    const version = await must<number>(db.rpc("aml_case_propose", { _case: data.caseId, _actor: context.userId, _decision: data.decision, _reason: data.reason }));
    return { version };
  });

/** Four-eyes step 2: a different, independent staff member approves the exact proposal; or the proposal is withdrawn. */
export const amlCaseDecide = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ caseId: uuid, version: z.number().int().min(1), approve: z.boolean(), note: z.string().trim().min(3).max(2000) }).parse(i))
  .handler(async ({ context, data }) => {
    const db = await amlStaff(context, "finance");
    const c = await must<any>(db.from("aml_cases").select("id, subject_user_id, status, origin, holds_money, decision, proposed_decision, proposed_by, proposed_at, proposal_version, refund_allowed, proposed_refund_deal_ids").eq("id", data.caseId).maybeSingle());
    if (!c) throw new Error("AML case not found.");
    c.refund_only_deals = await refundOnlyDeals(db, c.id);
    if (c.subject_user_id === context.userId) throw new Error("You cannot decide a case about yourself.");
    if (data.approve) {
      const step = caseDecisionStep({ actorId: context.userId, decision: c.proposed_decision, c, version: data.version });
      if (step.kind !== "approve") throw new Error(step.kind === "refuse" ? step.message : "Nothing to approve.");
      const { assertIndependentApprover } = await import("./approver-independence.server");
      await assertIndependentApprover(db, c.proposed_by, context.userId, c.proposed_at);
    }
    return await must(db.rpc("aml_case_decide", { _case: data.caseId, _actor: context.userId, _version: data.version, _approve: data.approve, _note: data.note }));
  });

/** "Prepare suspicious-activity report": compiles the case file for the compliance officer. Recorded as prepared, not filed. */
export const amlPrepareCaseFile = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ caseId: uuid }).parse(i))
  .handler(async ({ context, data }) => {
    const db = await amlStaff(context, "finance");
    const b = await loadCaseBundle(db, data.caseId);
    const dealIds = b.deals.map((d) => d.id);
    const chunks = Array.from({ length: Math.ceil(dealIds.length / 100) }, (_, i) => dealIds.slice(i * 100, i * 100 + 100));
    const transactions: any[] = [], ledger: any[] = [], events: any[] = [], attachments: any[] = [];
    for (const ids of chunks) {
      transactions.push(...(await must<any[]>(db.from("deal_transactions").select("id, deal_id, kind, status, amount, fee, currency, provider_ref, release_part, created_at").in("deal_id", ids))));
      ledger.push(...(await must<any[]>(db.from("ledger_entries").select("deal_id, account, debit, credit, currency, reference, created_at").in("deal_id", ids))));
      events.push(...(await must<any[]>(db.from("deal_events").select("deal_id, title, note, created_at").in("deal_id", ids))));
      attachments.push(...(await must<any[]>(db.from("deal_attachments").select("deal_id, category, file_name, created_at").in("deal_id", ids))));
    }
    const { buildCaseFile } = await import("./aml/sar");
    const file = buildCaseFile({
      case: { id: b.c.id, ref: b.c.ref, title: b.c.title, origin: b.c.origin, status: b.c.status, decision: b.c.decision, holds_money: b.c.holds_money, opened_at: b.c.created_at },
      subject: { id: b.c.subject_user_id, profile: b.profile, business: b.business, payout: b.payout, rating: b.rating },
      deals: b.deals, transactions, ledger, events,
      documents: [...b.kyc.map((k) => ({ ...k, kind: `kyc:${k.doc_type}` })), ...attachments.map((a) => ({ ...a, kind: `deal:${a.category ?? "attachment"}` }))],
      screenings: b.screenings, alerts: b.alerts, notes: b.notes.map((n) => ({ kind: n.kind, body: n.body, url: n.url, created_at: n.created_at, author_id: n.author_id })),
      preparedBy: context.userId, preparedAt: new Date().toISOString(),
    });
    const { createHash } = await import("node:crypto");
    const sha256 = createHash("sha256").update(JSON.stringify(file)).digest("hex");
    await must(db.from("aml_case_files").insert({ case_id: b.c.id, prepared_by: context.userId, sha256, summary: { deals: file.totals.deals, by_currency: file.totals.by_currency, alerts: b.alerts.length, screenings: b.screenings.length } }));
    await note(db, b.c.id, context.userId, "case_file_prepared", `Case file prepared for review by the compliance officer (not filed). SHA-256 ${sha256}`);
    // Plain JSON for the browser (the case file is already JSON-safe).
    return { file: file as any, sha256 };
  });

export const amlScreenNow = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ userId: uuid }).parse(i))
  .handler(async ({ context, data }) => {
    const db = await amlStaff(context, "finance");
    const [{ screenParty, AmlNotInstalled }, notify] = await Promise.all([import("./aml.server"), import("./notify.server")]);
    try { return await screenParty(db, data.userId, "manual", context.userId, notify); }
    catch (e) { if (e instanceof AmlNotInstalled) throw new Error(NOT_INSTALLED); throw e; }
  });

// ── Lists ────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const amlListEntries = createServerFn({ method: "GET" }).middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ listCode: z.string().regex(/^[a-z0-9_]{2,40}$/).optional() }).parse(i ?? {}))
  .handler(async ({ context, data }) => {
    const db = await amlStaff(context);
    let q = db.from("aml_list_entries").select("id, list_code, category, name, aliases, country, date_of_birth, reference, active, created_at").eq("active", true).order("created_at", { ascending: false }).limit(500);
    if (data.listCode) q = q.eq("list_code", data.listCode);
    return await must<any[]>(q);
  });

/**
 * Admin: list changes, each one atomic in the database (aml_list_stage). Append applies at once (audited). Replace and
 * deactivate are proposals: a second admin applies them with amlListDecide (maker-checker). Entries are never deleted.
 */
export const amlUploadList = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ listCode: z.string().regex(/^[a-z0-9_]{2,40}$/), fileName: z.string().trim().min(1).max(200), csv: z.string().min(1).max(2_100_000), replace: z.boolean(), reason: z.string().trim().min(3).max(1000) }).parse(i))
  .handler(async ({ context, data }) => {
    const db = await amlStaff(context, "admin");
    const [{ parseListCsv }, { normalizeName }, { createHash }] = await Promise.all([import("./aml/screening"), import("./aml/normalize"), import("node:crypto")]);
    const rows = parseListCsv(data.csv);
    const sha256 = createHash("sha256").update(data.csv).digest("hex");
    const uploadId = String(await must(db.rpc("aml_list_stage", {
      _actor: context.userId, _list_code: data.listCode, _file_name: data.fileName, _sha256: sha256, _reason: data.reason, _mode: data.replace ? "replace" : "append",
      _rows: rows.map((r) => ({ ...r, name_normalized: normalizeName(r.name) })),
    })));
    return { uploadId, rows: rows.length, pendingApproval: data.replace };
  });

export const amlListDeactivate = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ listCode: z.string().regex(/^[a-z0-9_]{2,40}$/), reason: z.string().trim().min(10).max(1000) }).parse(i))
  .handler(async ({ context, data }) => {
    const db = await amlStaff(context, "admin");
    const { createHash } = await import("node:crypto");
    const id = await must(db.rpc("aml_list_stage", { _actor: context.userId, _list_code: data.listCode, _file_name: "(deactivate list)", _sha256: createHash("sha256").update(`deactivate:${data.listCode}`).digest("hex"), _reason: data.reason, _mode: "deactivate", _rows: [] }));
    return { uploadId: String(id) };
  });

export const amlListDecide = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ uploadId: uuid, approve: z.boolean(), note: z.string().trim().min(3).max(1000) }).parse(i))
  .handler(async ({ context, data }) => {
    const db = await amlStaff(context, "admin");
    return await must(db.rpc("aml_list_decide", { _actor: context.userId, _upload: data.uploadId, _approve: data.approve, _note: data.note }));
  });

// ── Compliance settings (thresholds, release step-up, retention): approved finance proposals only ────────────────────
const settingsSchema = z.object({
  aml_rules: rulesSchema.optional(),
  customer_mfa_release_threshold_sar: z.number().positive().max(1e10).nullable().optional(),
  record_retention_years: z.number().int().min(10).max(30).optional(),
}).refine((s) => Object.keys(s).length > 0, "Change at least one setting.");

export const amlSettingsPropose = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ settings: settingsSchema, reason: z.string().trim().min(10).max(2000), key: uuid }).parse(i))
  .handler(async ({ context, data }) => {
    const db = await amlStaff(context, "admin");
    const { assertEstablishedProposer } = await import("./approver-independence.server");
    await assertEstablishedProposer(db, context.userId);
    const id = await must(db.rpc("finance_append_record", { _actor: context.userId, _kind: "compliance_settings_proposal", _subject: "compliance_settings", _payload: { environment: "sandbox", live: false, settings: data.settings }, _reason: data.reason, _key: data.key }));
    return { id: String(id) };
  });

export const amlSettingsDecide = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ id: uuid, approve: z.boolean(), reason: z.string().trim().min(3).max(2000), key: uuid }).parse(i))
  .handler(async ({ context, data }) => {
    const db = await amlStaff(context, "admin");
    const p = await must<any>(db.from("finance_records").select("id, kind, actor_id, created_at").eq("id", data.id).maybeSingle());
    if (!p || p.kind !== "compliance_settings_proposal") throw new Error("Proposal not found.");
    if (data.approve) {
      const { assertIndependentApprover } = await import("./approver-independence.server");
      await assertIndependentApprover(db, p.actor_id, context.userId, p.created_at);
    }
    const id = await must(db.rpc("finance_append_record", { _actor: context.userId, _kind: data.approve ? "approval" : "rejection", _subject: data.id, _payload: { environment: "sandbox" }, _reason: data.reason, _key: data.key }));
    return { id: String(id) };
  });
