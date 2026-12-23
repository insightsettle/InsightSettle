import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useMemo, useState } from "react";

import { Download, ShieldAlert } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { allowedDecisions, DECISION_LABELS, STATUS_LABELS, type CaseDecision, type CaseStatus } from "@/lib/aml/cases";
import { RISK_FACTOR_LABELS } from "@/lib/aml/risk-rating";
import { RULE_LABELS, type RuleCode } from "@/lib/aml/rules";
import { caseFileLines, SAR_DISCLAIMER_AR, SAR_DISCLAIMER_EN, type CaseFile } from "@/lib/aml/sar";
import { LIST_CSV_HEADER } from "@/lib/aml/screening";
import {
  amlAlerts, amlCaseAddNote, amlCaseAssign, amlCaseDecide, amlCaseDetail, amlCasePropose, amlCases, amlCaseSetStatus, amlListDecide, amlListDeactivate, amlListEntries,
  amlOpenCaseFromAlerts, amlOverview, amlPrepareCaseFile, amlScreenNow, amlSettingsDecide, amlSettingsPropose, amlUploadList,
} from "@/lib/aml.functions";
import { useLocale } from "@/lib/locale";

export const Route = createFileRoute("/console/aml")({
  head: () => ({ meta: [{ title: "AML queue | Insight staff console" }, { name: "description", content: "Screening, monitoring alerts and cases." }, { name: "robots", content: "noindex" }] }),
  component: AmlConsole,
});

const sev: Record<string, string> = { high: "bg-destructive/10 text-destructive", medium: "bg-warning/10 text-warning", low: "bg-muted text-muted-foreground" };
const day = (s: string | null | undefined) => (s ? s.slice(0, 16).replace("T", " ") : "");
function download(name: string, body: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([body], { type }));
  const a = document.createElement("a"); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url);
}
async function downloadPdf(file: CaseFile) {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "pt", format: "a4" });
  let y = 40;
  for (const line of caseFileLines(file)) {
    for (const part of doc.splitTextToSize(line, 515) as string[]) {
      if (y > 800) { doc.addPage(); y = 40; }
      doc.setFontSize(8); doc.text(part, 40, y); y += 11;
    }
  }
  doc.save(`${String(file.case["ref"] ?? "case")}-case-file.pdf`);
}

function AmlConsole() {
  const { text } = useLocale();
  const [tab, setTab] = useState("overview");
  const [openCase, setOpenCase] = useState<string | null>(null);
  return (
    <div data-no-localize className="mt-6 space-y-5">
      <div className="flex items-center gap-2"><ShieldAlert className="size-5 text-primary" /><h2 className="text-xl font-semibold">{text("AML queue", "قائمة مكافحة غسل الأموال")}</h2></div>
      <p className="rounded-md border border-border bg-muted/40 p-3 text-xs leading-6 text-muted-foreground">{text(
        "The partner bank or payment provider (the licensed party) holds the funds and owns the AML/CFT programme. Insight screens, flags and prepares evidence. Every decision to discount, confirm, close or lift a hold needs two staff members. Case files are prepared for review by the compliance officer; Insight never files reports.",
        "البنك أو مزود الدفع الشريك (الجهة المرخّصة) يحتفظ بالأموال ويملك برنامج مكافحة غسل الأموال وتمويل الإرهاب. إنسايت يفحص وينبّه ويُعدّ الأدلة. كل قرار استبعاد أو تأكيد أو إغلاق أو رفع إيقاف يحتاج موظفَين. ملفات القضايا تُعدّ لمراجعة مسؤول الامتثال؛ ولا يرفع إنسايت أي بلاغ.")}</p>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="overview">{text("Overview", "نظرة عامة")}</TabsTrigger>
          <TabsTrigger value="alerts">{text("Alerts", "التنبيهات")}</TabsTrigger>
          <TabsTrigger value="cases">{text("Cases", "القضايا")}</TabsTrigger>
          <TabsTrigger value="lists">{text("Lists", "القوائم")}</TabsTrigger>
        </TabsList>
        <TabsContent value="overview"><Overview /></TabsContent>
        <TabsContent value="alerts"><Alerts onCase={(id) => { setOpenCase(id); setTab("cases"); }} /></TabsContent>
        <TabsContent value="cases"><Cases openCase={openCase} setOpenCase={setOpenCase} /></TabsContent>
        <TabsContent value="lists"><Lists /></TabsContent>
      </Tabs>
    </div>
  );
}

function ErrorLine({ error }: { error: unknown }) {
  return error ? <p role="alert" className="text-sm text-destructive">{(error as Error).message}</p> : null;
}

function Overview() {
  const { text } = useLocale();
  const qc = useQueryClient();
  const load = useServerFn(amlOverview);
  const propose = useServerFn(amlSettingsPropose);
  const decide = useServerFn(amlSettingsDecide);
  const q = useQuery({ queryKey: ["aml-overview"], queryFn: () => load() });
  const [rulesJson, setRulesJson] = useState("");
  const [threshold, setThreshold] = useState("");
  const [years, setYears] = useState("");
  const [reason, setReason] = useState("");
  const [decisionNote, setDecisionNote] = useState<Record<string, string>>({});
  const run = useMutation({ mutationFn: (f: () => Promise<unknown>) => f(), onSettled: () => void qc.invalidateQueries({ queryKey: ["aml-overview"] }) });
  const d = q.data;
  if (q.isError) return <ErrorLine error={q.error} />;
  if (!d) return <p className="text-sm text-muted-foreground">{text("Loading…", "جارٍ التحميل…")}</p>;
  const kpi = (label: string, value: number | string) => <Card><CardContent className="p-4"><p className="text-xs text-muted-foreground">{label}</p><p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p></CardContent></Card>;
  function submitSettings() {
    const settings: Record<string, unknown> = {};
    if (rulesJson.trim()) settings["aml_rules"] = JSON.parse(rulesJson);
    if (threshold.trim()) settings["customer_mfa_release_threshold_sar"] = threshold.trim().toLowerCase() === "off" ? null : Number(threshold);
    if (years.trim()) settings["record_retention_years"] = Number(years);
    return propose({ data: { settings: settings as never, reason, key: crypto.randomUUID() } });
  }
  return (
    <div className="mt-4 space-y-5">
      {!d.installed && <p className="rounded-md bg-warning/10 p-3 text-sm text-warning">{text("AML tables are not installed yet: database migrations 0050-0052 must be applied. Money steps run without AML holds until then.", "جداول مكافحة غسل الأموال غير مثبتة بعد: يجب تطبيق الترحيلات 0050-0052. تعمل خطوات الأموال دون إيقاف حتى ذلك الحين.")}</p>}
      {d.installed && <>
        <div className="grid gap-3 sm:grid-cols-4">
          {kpi(text("Open alerts (high)", "تنبيهات مفتوحة (عالية)"), `${Object.values(d.alertsBySeverity).reduce((a, b) => a + b, 0)} (${d.alertsBySeverity["high"] ?? 0})`)}
          {kpi(text("Active cases", "قضايا نشطة"), Object.entries(d.casesByStatus).filter(([k]) => k !== "closed").reduce((a, [, b]) => a + b, 0))}
          {kpi(text("Parties on money hold", "أطراف بأموال موقوفة"), d.holds)}
          {kpi(text("Waiting for a second approval", "بانتظار موافقة ثانية"), d.awaitingSecondApproval)}
        </div>
        <Card><CardContent className="space-y-2 p-4 text-sm">
          <h3 className="font-semibold">{text("Screening providers", "مزودو الفحص")}</h3>
          {d.providers.map((p) => <p key={p.id} className="flex justify-between"><span>{p.label}</span><span className={p.connected ? "text-primary" : "text-warning"}>{p.connected ? text("Connected", "متصل") : text("Not connected (needs a vendor subscription)", "غير متصل (يحتاج اشتراكًا لدى مزود)")}</span></p>)}
          <p className="text-xs text-muted-foreground">{text("Active list entries:", "قيود القوائم النشطة:")} {Object.entries(d.lists).map(([k, v]) => `${k}: ${v}`).join(" · ") || text("none — upload lists under Lists", "لا يوجد — ارفع القوائم من تبويب القوائم")}</p>
        </CardContent></Card>
        <Card><CardContent className="p-4">
          <h3 className="text-sm font-semibold">{text("Customer risk ratings (staff only)", "تصنيف مخاطر العملاء (للفريق فقط)")}</h3>
          <p className="mt-1 text-xs text-muted-foreground">{text("High", "عالٍ")}: {d.ratings["high"] ?? 0} · {text("Medium", "متوسط")}: {d.ratings["medium"] ?? 0} · {text("Low", "منخفض")}: {d.ratings["low"] ?? 0}. {text("High-risk parties need enhanced due diligence and are rescreened more often.", "الأطراف عالية المخاطر تحتاج عناية واجبة معززة وتُفحص بتكرار أعلى.")}</p>
          <table className="mt-3 w-full text-sm"><tbody>{d.highRisk.map((r) => <tr key={r.user_id} className="border-t"><td className="py-2">{r.name}</td><td className="py-2 text-xs">{(r.factors as string[]).map((f) => text(...(RISK_FACTOR_LABELS[f] ?? [f, f]) as [string, string])).join(", ")}</td><td className="py-2 text-xs">{r.edd_required && <span className="rounded-full bg-warning/10 px-2 py-0.5 text-warning">{text("EDD required", "عناية معززة مطلوبة")}</span>}</td><td className="py-2 text-xs text-muted-foreground">{text("Next rescreen", "الفحص التالي")} <bdi dir="ltr">{day(r.next_rescreen_at)}</bdi></td></tr>)}</tbody></table>
        </CardContent></Card>
      </>}
      <Card><CardContent className="space-y-3 p-4">
        <h3 className="text-sm font-semibold">{text("Compliance settings (change only through an approved proposal)", "إعدادات الامتثال (تتغير فقط بمقترح معتمد)")}</h3>
        <p className="text-xs text-muted-foreground">{text("Two-step required for releases above (SAR)", "التحقق بخطوتين مطلوب للإفراج عن مبالغ تزيد على (بالريال)")}: <b>{d.settings.mfaReleaseThresholdSar ?? text("off", "متوقف")}</b> · {text("Record retention", "مدة الاحتفاظ بالسجلات")}: <b>{d.settings.retentionYears} {text("years after the relationship ends", "سنوات بعد انتهاء العلاقة")}</b>{!d.settings.valid && <> · <span className="text-destructive">{text("Stored thresholds are invalid; defaults in use.", "الحدود المخزنة غير صالحة؛ تُستخدم الافتراضية.")}</span></>}</p>
        <details><summary className="cursor-pointer text-xs">{text("Current monitoring thresholds", "حدود المراقبة الحالية")}</summary><pre className="mt-2 overflow-x-auto rounded bg-muted p-2 text-xs" dir="ltr">{JSON.stringify(d.settings.rules, null, 2)}</pre></details>
        <Textarea dir="ltr" rows={4} value={rulesJson} onChange={(e) => setRulesJson(e.target.value)} placeholder={text("New thresholds as the full JSON object above (leave empty to keep)", "الحدود الجديدة ككائن JSON كامل كما في الأعلى (اتركه فارغًا للإبقاء)")} />
        <div className="grid gap-2 sm:grid-cols-2">
          <Input value={threshold} onChange={(e) => setThreshold(e.target.value)} placeholder={text("Amount in SAR above which releases need two-step, or 'off'", "المبلغ بالريال الذي يتطلب الإفراج فوقه التحقق بخطوتين، أو off")} />
          <Input value={years} onChange={(e) => setYears(e.target.value)} placeholder={text("Retention years (10-30)", "سنوات الاحتفاظ (10-30)")} />
        </div>
        <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={text("Reason (at least 10 characters)", "السبب (10 أحرف على الأقل)")} />
        <Button size="sm" disabled={run.isPending || reason.trim().length < 10 || (!rulesJson.trim() && !threshold.trim() && !years.trim())} onClick={() => run.mutate(submitSettings)}>{text("Propose change", "اقتراح التغيير")}</Button>
        <ErrorLine error={run.error} />
        {(d.installed ? d.pendingSettings : []).map((p) => <div key={p.id} className="rounded-md border border-border p-3 text-xs">
          <p>{text("Proposed by", "اقترحه")} {p.actor_name} · <bdi dir="ltr">{day(p.created_at)}</bdi> · {p.reason}</p>
          <pre className="mt-1 overflow-x-auto" dir="ltr">{JSON.stringify(p.payload?.settings ?? {}, null, 1)}</pre>
          {p.actor_id === d.actorId ? <p className="mt-1 text-muted-foreground">{text("A different admin must approve it.", "يجب أن يوافق مدير آخر.")}</p> : <div className="mt-2 flex gap-2">
            <Input className="max-w-xs" value={decisionNote[p.id] ?? ""} onChange={(e) => setDecisionNote({ ...decisionNote, [p.id]: e.target.value })} placeholder={text("Note", "ملاحظة")} />
            <Button size="sm" disabled={(decisionNote[p.id] ?? "").trim().length < 3} onClick={() => run.mutate(() => decide({ data: { id: p.id, approve: true, reason: decisionNote[p.id]!, key: crypto.randomUUID() } }))}>{text("Approve", "موافقة")}</Button>
            <Button size="sm" variant="outline" disabled={(decisionNote[p.id] ?? "").trim().length < 3} onClick={() => run.mutate(() => decide({ data: { id: p.id, approve: false, reason: decisionNote[p.id]!, key: crypto.randomUUID() } }))}>{text("Decline", "رفض")}</Button>
          </div>}
        </div>)}
      </CardContent></Card>
    </div>
  );
}

function Alerts({ onCase }: { onCase: (id: string) => void }) {
  const { text } = useLocale();
  const qc = useQueryClient();
  const [status, setStatus] = useState<"open" | "in_case" | "closed" | "all">("open");
  const [picked, setPicked] = useState<string[]>([]);
  const load = useServerFn(amlAlerts);
  const open = useServerFn(amlOpenCaseFromAlerts);
  const q = useQuery({ queryKey: ["aml-alerts", status], queryFn: () => load({ data: { status } }) });
  const run = useMutation({ mutationFn: async () => {
    const rows = (q.data ?? []).filter((a) => picked.includes(a.id));
    return open({ data: { alertIds: picked, title: `Monitoring alerts: ${rows[0]?.subject_name ?? ""}`.slice(0, 300) } });
  }, onSuccess: (r) => { setPicked([]); void qc.invalidateQueries({ queryKey: ["aml-alerts"] }); onCase(r.caseId); } });
  return (
    <div className="mt-4 space-y-3">
      <div className="flex flex-wrap gap-2">{(["open", "in_case", "closed", "all"] as const).map((s) => <Button key={s} size="sm" variant={s === status ? "default" : "outline"} onClick={() => { setStatus(s); setPicked([]); }}>{s === "open" ? text("Open", "مفتوحة") : s === "in_case" ? text("In a case", "ضمن قضية") : s === "closed" ? text("Closed", "مغلقة") : text("All", "الكل")}</Button>)}
        <Button size="sm" disabled={!picked.length || run.isPending} onClick={() => run.mutate()}>{text("Open case for selected (one party)", "فتح قضية للمحدد (طرف واحد)")}</Button></div>
      <ErrorLine error={q.error ?? run.error} />
      <Card><CardContent className="overflow-x-auto p-0"><table className="w-full text-sm"><thead className="bg-muted text-xs text-muted-foreground"><tr>{["", text("Rule", "القاعدة"), text("Party", "الطرف"), text("Deal", "الصفقة"), text("Severity", "الخطورة"), text("Details", "التفاصيل"), text("Raised", "التاريخ")].map((h, i) => <th key={i} className="p-3 text-start font-medium">{h}</th>)}</tr></thead><tbody>
        {(q.data ?? []).map((a) => <tr key={a.id} className="border-t align-top">
          <td className="p-3">{a.status === "open" && <input type="checkbox" aria-label={text("Select", "تحديد")} checked={picked.includes(a.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, a.id] : picked.filter((x) => x !== a.id))} />}</td>
          <td className="p-3">{text(...(RULE_LABELS[a.rule_code as RuleCode] ?? [a.rule_code, a.rule_code]) as [string, string])}</td>
          <td className="p-3">{a.subject_name}</td><td className="p-3"><bdi dir="ltr">{a.deal_ref ?? ""}</bdi></td>
          <td className="p-3"><span className={`rounded-full px-2 py-0.5 text-xs ${sev[a.severity] ?? ""}`}>{a.severity}</span></td>
          <td className="max-w-xs p-3 font-mono text-xs" dir="ltr">{JSON.stringify(a.details)}</td>
          <td className="p-3 text-xs"><bdi dir="ltr">{day(a.created_at)}</bdi>{a.case_id && <Button size="sm" variant="link" onClick={() => onCase(a.case_id)}>{text("Case", "القضية")}</Button>}</td>
        </tr>)}
        {q.data && !q.data.length && <tr><td colSpan={7} className="p-4 text-muted-foreground">{text("No alerts.", "لا توجد تنبيهات.")}</td></tr>}
      </tbody></table></CardContent></Card>
    </div>
  );
}

function Cases({ openCase, setOpenCase }: { openCase: string | null; setOpenCase: (id: string | null) => void }) {
  const { text } = useLocale();
  const [status, setStatus] = useState<"active" | "closed" | "all">("active");
  const load = useServerFn(amlCases);
  const q = useQuery({ queryKey: ["aml-cases", status], queryFn: () => load({ data: { status } }) });
  return (
    <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <div className="space-y-2">
        <div className="flex gap-2">{(["active", "closed", "all"] as const).map((s) => <Button key={s} size="sm" variant={s === status ? "default" : "outline"} onClick={() => setStatus(s)}>{s === "active" ? text("Active", "نشطة") : s === "closed" ? text("Closed", "مغلقة") : text("All", "الكل")}</Button>)}</div>
        <ErrorLine error={q.error} />
        {(q.data ?? []).map((c) => <button key={c.id} type="button" onClick={() => setOpenCase(c.id)} className={`w-full rounded-md border p-3 text-start text-sm ${openCase === c.id ? "border-primary" : "border-border"}`}>
          <div className="flex justify-between gap-2"><span className="font-mono text-xs" dir="ltr">{c.ref}</span><span className="text-xs">{text(...STATUS_LABELS[c.status as CaseStatus])}</span></div>
          <p className="mt-1 font-medium">{c.subject_name}</p><p className="text-xs text-muted-foreground">{c.title}</p>
          <p className="mt-1 flex flex-wrap gap-2 text-xs">{c.holds_money && <span className="rounded-full bg-destructive/10 px-2 py-0.5 text-destructive">{text("Money on hold", "الأموال موقوفة")}</span>}{c.proposed_decision && <span className="rounded-full bg-warning/10 px-2 py-0.5 text-warning">{text("Awaiting second approval", "بانتظار موافقة ثانية")}</span>}{c.assignee_name && <span className="text-muted-foreground">→ {c.assignee_name}</span>}</p>
        </button>)}
        {q.data && !q.data.length && <p className="text-sm text-muted-foreground">{text("No cases.", "لا توجد قضايا.")}</p>}
      </div>
      <div>{openCase ? <CaseDetail id={openCase} /> : <p className="text-sm text-muted-foreground">{text("Choose a case.", "اختر قضية.")}</p>}</div>
    </div>
  );
}

function CaseDetail({ id }: { id: string }) {
  const { text } = useLocale();
  const qc = useQueryClient();
  const load = useServerFn(amlCaseDetail);
  const fns = { assign: useServerFn(amlCaseAssign), note: useServerFn(amlCaseAddNote), status: useServerFn(amlCaseSetStatus), propose: useServerFn(amlCasePropose), decide: useServerFn(amlCaseDecide), file: useServerFn(amlPrepareCaseFile), screen: useServerFn(amlScreenNow) };
  const q = useQuery({ queryKey: ["aml-case", id], queryFn: () => load({ data: { caseId: id } }) });
  const [body, setBody] = useState(""); const [url, setUrl] = useState(""); const [reason, setReason] = useState(""); const [decision, setDecision] = useState<CaseDecision | "">("");
  const [file, setFile] = useState<{ file: CaseFile; sha256: string } | null>(null);
  const run = useMutation({ mutationFn: (f: () => Promise<unknown>) => f(), onSuccess: () => { setBody(""); setUrl(""); setReason(""); setDecision(""); }, onSettled: () => { void qc.invalidateQueries({ queryKey: ["aml-case", id] }); void qc.invalidateQueries({ queryKey: ["aml-cases"] }); void qc.invalidateQueries({ queryKey: ["aml-overview"] }); } });
  const d = q.data;
  const options = useMemo(() => (d ? allowedDecisions(d.c) : []), [d]);
  if (q.isError) return <ErrorLine error={q.error} />;
  if (!d) return <p className="text-sm text-muted-foreground">{text("Loading…", "جارٍ التحميل…")}</p>;
  const c = d.c;
  const mine = c.proposed_by === d.actorId;
  const dealRefs = (ids: string[] | null | undefined) => (ids ?? []).map((x) => d.deals.find((deal) => deal.id === x)?.ref ?? x.slice(0, 8)).join(", ");
  return (
    <Card><CardContent className="space-y-4 p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold"><bdi dir="ltr">{c.ref}</bdi> · {d.names[c.subject_user_id]}</h3><span className="text-xs">{text(...STATUS_LABELS[c.status as CaseStatus])}{c.decision ? ` · ${c.decision}` : ""}</span></div>
      <p className="text-xs text-muted-foreground">{c.title}</p>
      {c.holds_money && <p className="rounded-md bg-destructive/10 p-2 text-xs text-destructive">{text("Funding, release and payout for this party are on hold until a four-eyes decision.", "التمويل والإفراج والصرف لهذا الطرف موقوفة حتى قرار بموافقة موظفَين.")}{c.decision === "confirmed_match" && ((c.refund_deal_ids ?? []).length ? <>{text(" The buyer's refund is allowed (refund only) on: ", " استرداد المشتري مسموح (استرداد فقط) في: ")}<bdi dir="ltr">{dealRefs(c.refund_deal_ids)}</bdi>{text(". Other refunds stay frozen.", ". يبقى أي استرداد آخر مجمّدًا.")}</> : text(" Refunds are frozen until a refund-only or lift-hold decision.", " الاسترداد مجمّد حتى قرار «استرداد فقط» أو «رفع الإيقاف»."))}</p>}
      {c.decision === "confirmed_match" && c.holds_money && Array.isArray(c.refund_only_deals) && <p className="text-xs text-muted-foreground">{c.refund_only_deals.length ? <>{text("A refund-only decision would cover these open deals where this party is the seller or payout beneficiary: ", "قرار «استرداد فقط» يشمل هذه الصفقات المفتوحة التي يكون فيها هذا الطرف بائعًا أو مستفيدًا: ")}<bdi dir="ltr">{dealRefs(c.refund_only_deals)}</bdi></> : text("Refund only is not available: this party is not the seller or payout beneficiary of an open deal that is not already covered. A refund to a matched buyer needs the compliance officer and the partner (lift the hold).", "«استرداد فقط» غير متاح: هذا الطرف ليس بائعًا أو مستفيدًا في صفقة مفتوحة غير مشمولة. الاسترداد لمشترٍ مطابق يحتاج قرار مسؤول الامتثال والشريك (رفع الإيقاف).")}</p>}
      {c.decision === "confirmed_match" && <p className="text-xs text-muted-foreground">{text("Automatic release never pays this party, even after the hold is lifted.", "الإفراج التلقائي لا يدفع لهذا الطرف أبدًا، حتى بعد رفع الإيقاف.")}</p>}
      <ErrorLine error={run.error} />
      <section className="grid gap-2 text-xs sm:grid-cols-2">
        <div><p className="font-semibold">{text("Party", "الطرف")}</p><p>{d.profile?.full_name} · {d.profile?.country ?? ""} · {d.profile?.nationality ?? ""} · {text("KYC", "التحقق")}: {d.profile?.verification_status}</p>{d.business && <p>{d.business.legal_name} · {d.business.country} · {text("Authorised", "المفوّض")}: {d.business.authorized_person ?? "—"}</p>}{d.payout && <p>{text("Payout", "الصرف")}: {d.payout.account_name} · <bdi dir="ltr">{d.payout.iban}</bdi> · {d.payout.verified ? text("verified", "موثّق") : text("not verified", "غير موثّق")}</p>}</div>
        <div><p className="font-semibold">{text("Risk rating (staff only)", "تصنيف المخاطر (للفريق فقط)")}</p>{d.rating ? <p>{d.rating.level} ({d.rating.score}) · {(d.rating.factors as string[]).map((f) => text(...(RISK_FACTOR_LABELS[f] ?? [f, f]) as [string, string])).join(", ")}{d.rating.edd_required && <> · <b className="text-warning">{text("Enhanced due diligence required", "عناية واجبة معززة مطلوبة")}</b></>}</p> : <p>—</p>}
          <Button size="sm" variant="outline" className="mt-1" disabled={run.isPending} onClick={() => run.mutate(() => fns.screen({ data: { userId: c.subject_user_id } }))}>{text("Screen again now", "افحص الآن مجددًا")}</Button></div>
      </section>
      <section><p className="text-xs font-semibold">{text("Screenings", "عمليات الفحص")}</p>{d.screenings.slice(0, 5).map((s) => <div key={s.id} className="mt-1 rounded border border-border p-2 text-xs"><p><bdi dir="ltr">{day(s.created_at)}</bdi> · {s.trigger} · <b>{s.result}</b>{s.disposition ? ` → ${s.disposition}` : ""}</p>{(s.matches as any[]).filter((m) => m.basis === "name").slice(0, 5).map((m, i) => <p key={i} className="text-muted-foreground">{m.subjectKind}: “{m.subjectName}” ≈ “{m.matchedName}” ({m.category}, {m.listCode}, {Math.round(m.score * 100)}%){m.suppressed ? ` · ${text("previously discounted", "استُبعد سابقًا")}` : ""}</p>)}</div>)}</section>
      <section><p className="text-xs font-semibold">{text("Alerts", "التنبيهات")}</p>{d.alerts.slice(0, 10).map((a) => <p key={a.id} className="text-xs">{text(...(RULE_LABELS[a.rule_code as RuleCode] ?? [a.rule_code, a.rule_code]) as [string, string])} · {a.severity} · {a.status} · <bdi dir="ltr">{day(a.created_at)}</bdi></p>)}</section>
      <section><p className="text-xs font-semibold">{text("Deals", "الصفقات")} ({d.deals.length})</p><p className="text-xs text-muted-foreground">{d.deals.slice(0, 8).map((x) => `${x.ref} ${x.amount} ${x.currency} (${x.status})`).join(" · ")}</p></section>

      {c.status !== "closed" && <section className="space-y-2 border-t pt-3">
        <div className="flex flex-wrap gap-2">
          <select className="h-9 rounded-md border border-input bg-background px-2 text-xs" value={c.assignee_id ?? ""} onChange={(e) => run.mutate(() => fns.assign({ data: { caseId: c.id, assigneeId: e.target.value || null } }))} aria-label={text("Assignee", "المسؤول")}>
            <option value="">{text("Unassigned", "غير مُسند")}</option>{d.staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          {(["open", "under_review", "escalated"] as const).filter((s) => s !== c.status).map((s) => <Button key={s} size="sm" variant="outline" disabled={run.isPending || reason.trim().length < 3} onClick={() => run.mutate(() => fns.status({ data: { caseId: c.id, status: s, reason } }))}>{text("Move to", "انقل إلى")} {text(...STATUS_LABELS[s])}</Button>)}
        </div>
        <Textarea rows={2} value={body} onChange={(e) => setBody(e.target.value)} placeholder={text("Note or evidence description", "ملاحظة أو وصف الدليل")} />
        <div className="flex flex-wrap gap-2"><Input className="max-w-sm" dir="ltr" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" />
          <Button size="sm" variant="outline" disabled={run.isPending || body.trim().length < 2} onClick={() => run.mutate(() => fns.note({ data: { caseId: c.id, kind: url ? "evidence_link" : "note", body, ...(url ? { url } : {}) } }))}>{url ? text("Add evidence link", "إضافة رابط دليل") : text("Add note", "إضافة ملاحظة")}</Button></div>
      </section>}

      <section className="space-y-2 border-t pt-3">
        <p className="text-xs font-semibold">{text("Decision (four-eyes)", "القرار (موافقة موظفَين)")}</p>
        <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={text("Reason or note (decisions need at least 10 characters)", "السبب أو الملاحظة (القرارات تحتاج 10 أحرف على الأقل)")} />
        {c.proposed_decision ? <div className="rounded-md bg-warning/10 p-2 text-xs">
          <p>{text("Proposed", "مقترح")}: <b>{text(...DECISION_LABELS[c.proposed_decision as CaseDecision])}</b> {text("by", "من")} {d.names[c.proposed_by]} — {c.proposed_reason}</p>
          <div className="mt-2 flex gap-2">
            {!mine && <Button size="sm" disabled={run.isPending || reason.trim().length < 3} onClick={() => run.mutate(() => fns.decide({ data: { caseId: c.id, version: c.proposal_version, approve: true, note: reason } }))}>{text("Approve as second staff member", "الموافقة كموظف ثانٍ")}</Button>}
            <Button size="sm" variant="outline" disabled={run.isPending || reason.trim().length < 3} onClick={() => run.mutate(() => fns.decide({ data: { caseId: c.id, version: c.proposal_version, approve: false, note: reason } }))}>{mine ? text("Withdraw", "سحب") : text("Decline", "رفض")}</Button>
          </div>
          {mine && <p className="mt-1 text-muted-foreground">{text("You proposed this; a different staff member must approve it.", "أنت اقترحت هذا؛ يجب أن يوافق موظف آخر.")}</p>}
        </div> : options.length > 0 && <div className="flex flex-wrap gap-2">
          <select className="h-9 rounded-md border border-input bg-background px-2 text-xs" value={decision} onChange={(e) => setDecision(e.target.value as CaseDecision)} aria-label={text("Decision", "القرار")}>
            <option value="">{text("Choose a decision", "اختر قرارًا")}</option>{options.map((o) => <option key={o} value={o}>{text(...DECISION_LABELS[o])}</option>)}
          </select>
          <Button size="sm" disabled={run.isPending || !decision || reason.trim().length < 10} onClick={() => run.mutate(() => fns.propose({ data: { caseId: c.id, decision: decision as CaseDecision, reason } }))}>{text("Propose", "اقتراح")}</Button>
        </div>}
      </section>

      <section className="space-y-2 border-t pt-3">
        <p className="text-xs font-semibold">{text("Suspicious-activity report preparation", "إعداد بلاغ النشاط المشبوه")}</p>
        <p className="text-xs text-muted-foreground">{text(SAR_DISCLAIMER_EN, SAR_DISCLAIMER_AR)}</p>
        <Button size="sm" variant="outline" disabled={run.isPending} onClick={() => run.mutate(async () => setFile((await fns.file({ data: { caseId: c.id } })) as { file: CaseFile; sha256: string }))}>{text("Prepare case file for the compliance officer", "إعداد ملف القضية لمسؤول الامتثال")}</Button>
        {file && <div className="flex flex-wrap items-center gap-2 text-xs">
          <span>{text("Prepared (not filed)", "مُعدّ (لم يُرفع)")} · SHA-256 <bdi dir="ltr" className="font-mono">{file.sha256.slice(0, 16)}…</bdi></span>
          <Button size="sm" variant="ghost" onClick={() => download(`${c.ref}-case-file.json`, JSON.stringify(file.file, null, 2), "application/json")}><Download className="size-4" />JSON</Button>
          <Button size="sm" variant="ghost" onClick={() => void downloadPdf(file.file)}><Download className="size-4" />PDF</Button>
        </div>}
        {d.files.map((f) => <p key={f.id} className="text-xs text-muted-foreground">{text("Prepared by", "أعدّه")} {d.names[f.prepared_by]} · <bdi dir="ltr">{day(f.created_at)}</bdi> · {text("for review by the compliance officer", "لمراجعة مسؤول الامتثال")}</p>)}
      </section>

      <section className="border-t pt-3"><p className="text-xs font-semibold">{text("Timeline", "السجل الزمني")}</p>{d.notes.map((n) => <p key={n.id} className="mt-1 text-xs"><bdi dir="ltr" className="text-muted-foreground">{day(n.created_at)}</bdi> · {n.author_id ? d.names[n.author_id] : text("System", "النظام")} · {n.kind}: {n.body}{n.url && <> <a className="text-primary underline" href={n.url} target="_blank" rel="noreferrer noopener">{text("link", "رابط")}</a></>}</p>)}</section>
    </CardContent></Card>
  );
}

function Lists() {
  const { text } = useLocale();
  const qc = useQueryClient();
  const load = useServerFn(amlListEntries);
  const upload = useServerFn(amlUploadList);
  const q = useQuery({ queryKey: ["aml-lists"], queryFn: () => load({ data: {} }) });
  const [listCode, setListCode] = useState("internal_watchlist");
  const [replace, setReplace] = useState(false);
  const [reason, setReason] = useState("");
  const [csv, setCsv] = useState<{ name: string; text: string } | null>(null);
  const run = useMutation({ mutationFn: () => upload({ data: { listCode, fileName: csv!.name, csv: csv!.text, replace, reason } }), onSuccess: () => { setCsv(null); setReason(""); void qc.invalidateQueries({ queryKey: ["aml-lists"] }); void qc.invalidateQueries({ queryKey: ["aml-overview"] }); } });
  const overview = useServerFn(amlOverview);
  const decide = useServerFn(amlListDecide);
  const deactivate = useServerFn(amlListDeactivate);
  const ov = useQuery({ queryKey: ["aml-overview"], queryFn: () => overview() });
  const [note, setNote] = useState<Record<string, string>>({});
  const change = useMutation({ mutationFn: (f: () => Promise<unknown>) => f(), onSettled: () => { void qc.invalidateQueries({ queryKey: ["aml-lists"] }); void qc.invalidateQueries({ queryKey: ["aml-overview"] }); } });
  const uploads = ov.data?.installed ? ov.data.uploads : [];
  return (
    <div className="mt-4 space-y-4">
      {uploads.some((u) => u.status === "proposed") && <Card><CardContent className="space-y-2 p-4 text-sm">
        <h3 className="font-semibold">{text("List changes waiting for a second admin", "تغييرات قوائم بانتظار مدير ثانٍ")}</h3>
        {uploads.filter((u) => u.status === "proposed").map((u) => <div key={u.id} className="rounded-md border border-border p-2 text-xs">
          <p><bdi dir="ltr" className="font-mono">{u.list_code}</bdi> · {u.mode === "replace" ? text("Replace", "استبدال") : text("Deactivate list", "تعطيل القائمة")} · {u.row_count} {text("rows", "صف")} · {u.uploaded_by_name} · {u.reason}</p>
          {u.uploaded_by === ov.data?.actorId ? <p className="mt-1 text-muted-foreground">{text("A different admin must approve it.", "يجب أن يوافق مدير آخر.")}</p> : <div className="mt-2 flex gap-2">
            <Input className="max-w-xs" value={note[u.id] ?? ""} onChange={(e) => setNote({ ...note, [u.id]: e.target.value })} placeholder={text("Note", "ملاحظة")} />
            <Button size="sm" disabled={change.isPending || (note[u.id] ?? "").trim().length < 3} onClick={() => change.mutate(() => decide({ data: { uploadId: u.id, approve: true, note: note[u.id]! } }))}>{text("Approve", "موافقة")}</Button>
            <Button size="sm" variant="outline" disabled={change.isPending || (note[u.id] ?? "").trim().length < 3} onClick={() => change.mutate(() => decide({ data: { uploadId: u.id, approve: false, note: note[u.id]! } }))}>{text("Decline", "رفض")}</Button>
          </div>}
        </div>)}
        <ErrorLine error={change.error} />
      </CardContent></Card>}
      <Card><CardContent className="space-y-3 p-4 text-sm">
        <h3 className="font-semibold">{text("Upload a list (admins; every upload is recorded)", "رفع قائمة (للمديرين؛ يُسجَّل كل رفع)")}</h3>
        <p className="text-xs text-muted-foreground">{text("CSV with the header", "ملف CSV بالترويسة")} <code dir="ltr">{LIST_CSV_HEADER.join(",")}</code>. {text("Categories: sanctions, pep, internal_watchlist, high_risk_country (needs a two-letter country code). Aliases separated by |. Upload only lists Insight has the right to use; a commercial sanctions feed needs a vendor subscription.", "الفئات: sanctions و pep و internal_watchlist و high_risk_country (تحتاج رمز دولة من حرفين). الأسماء البديلة مفصولة بـ |. ارفع فقط القوائم التي يحق لإنسايت استخدامها؛ قوائم العقوبات التجارية تحتاج اشتراكًا لدى مزود.")}</p>
        <Button size="sm" variant="ghost" onClick={() => download("aml-list-template.csv", `${LIST_CSV_HEADER.join(",")}\nFictional Person,internal_watchlist,,Fictional Alias,1980-01-01,INTERNAL-1\n`, "text/csv")}><Download className="size-4" />{text("Template", "القالب")}</Button>
        <div className="grid gap-2 sm:grid-cols-2">
          <Input dir="ltr" value={listCode} onChange={(e) => setListCode(e.target.value.toLowerCase())} placeholder="list_code" aria-label={text("List code", "رمز القائمة")} />
          <Input type="file" accept=".csv,text/csv" onChange={async (e) => { const f = e.target.files?.[0]; setCsv(f ? { name: f.name, text: await f.text() } : null); }} />
        </div>
        <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />{text("Replace this list (a second admin must approve; previous entries are deactivated, never deleted)", "استبدال هذه القائمة (يلزم موافقة مدير ثانٍ؛ تُعطَّل القيود السابقة ولا تُحذف)")}</label>
        <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={text("Reason / source of the list", "السبب / مصدر القائمة")} />
        <Button size="sm" disabled={!csv || reason.trim().length < 3 || !/^[a-z0-9_]{2,40}$/.test(listCode) || run.isPending} onClick={() => run.mutate()}>{text("Upload", "رفع")}</Button>
        {run.data && <p className="text-xs text-primary">{run.data.pendingApproval ? text("Proposed; waiting for a second admin", "مقترح؛ بانتظار مدير ثانٍ") : text("Added", "أُضيف")}: {run.data.rows}</p>}
        <Button size="sm" variant="outline" disabled={change.isPending || reason.trim().length < 10 || !/^[a-z0-9_]{2,40}$/.test(listCode)} onClick={() => change.mutate(() => deactivate({ data: { listCode, reason } }))}>{text("Propose deactivating this list", "اقتراح تعطيل هذه القائمة")}</Button>
        <ErrorLine error={run.error} />
      </CardContent></Card>
      <ErrorLine error={q.error} />
      <Card><CardContent className="overflow-x-auto p-0"><table className="w-full text-sm"><thead className="bg-muted text-xs text-muted-foreground"><tr>{[text("List", "القائمة"), text("Category", "الفئة"), text("Name", "الاسم"), text("Country", "الدولة"), text("Reference", "المرجع")].map((h, i) => <th key={i} className="p-3 text-start font-medium">{h}</th>)}</tr></thead><tbody>
        {(q.data ?? []).map((e) => <tr key={e.id} className="border-t"><td className="p-3 font-mono text-xs" dir="ltr">{e.list_code}</td><td className="p-3 text-xs">{e.category}</td><td className="p-3">{e.name}{e.aliases?.length ? <span className="text-xs text-muted-foreground"> ({e.aliases.join(", ")})</span> : null}</td><td className="p-3">{e.country ?? ""}</td><td className="p-3 text-xs">{e.reference ?? ""}</td></tr>)}
        {q.data && !q.data.length && <tr><td colSpan={5} className="p-4 text-muted-foreground">{text("No active entries.", "لا توجد قيود نشطة.")}</td></tr>}
      </tbody></table></CardContent></Card>
    </div>
  );
}
