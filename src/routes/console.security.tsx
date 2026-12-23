import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";

import { ShieldCheck } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useLocale } from "@/lib/locale";
import { decideMfaReset, listStaffSecurity, proposeMfaReset, retryMfaReset } from "@/lib/security.functions";

export const Route = createFileRoute("/console/security")({
  head: () => ({ meta: [{ title: "Security | Insight staff console" }, { name: "description", content: "Staff two-step verification and resets." }, { name: "robots", content: "noindex" }] }),
  component: SecurityConsole,
});

function SecurityConsole() {
  const { text } = useLocale();
  const qc = useQueryClient();
  const load = useServerFn(listStaffSecurity);
  const propose = useServerFn(proposeMfaReset);
  const decide = useServerFn(decideMfaReset);
  const retry = useServerFn(retryMfaReset);
  const q = useQuery({ queryKey: ["staff-security"], queryFn: () => load() });
  const [reason, setReason] = useState<Record<string, string>>({});
  const [note, setNote] = useState<Record<string, string>>({});
  const run = useMutation({ mutationFn: (f: () => Promise<unknown>) => f(), onSettled: () => void qc.invalidateQueries({ queryKey: ["staff-security"] }) });
  const name = (id: string) => q.data?.names[id] ?? id.slice(0, 8);
  const [email, setEmail] = useState("");
  const [customerReason, setCustomerReason] = useState("");
  const statusLabel = (s: string, done: boolean, revoked: boolean) => s === "proposed" ? text("Waiting for a second admin", "بانتظار مدير ثانٍ") : s === "rejected" ? text("Declined", "مرفوض") : done && revoked ? text("Factor removed, sessions ended", "أُزيل العامل وأُنهيت الجلسات") : done ? text("Approved, factor removed, sessions NOT revoked — retry", "موافق عليه، أُزيل العامل، لم تُنهَ الجلسات — أعد المحاولة") : text("Approved, removal pending", "موافق عليه، الإزالة معلّقة");

  return (
    <div data-no-localize className="mt-6 space-y-5">
      <div className="flex items-center gap-2"><ShieldCheck className="size-5 text-primary" /><h2 className="text-xl font-semibold">{text("Security: two-step verification", "الأمان: التحقق بخطوتين")}</h2></div>
      <p className="text-sm text-muted-foreground">{text(
        "Every staff member must use an authenticator app; staff functions and the database refuse staff sessions without it. If someone loses their phone, they ask for a reset from the two-step screen (or an admin proposes one), and an admin who is neither the proposer nor the person approves it after confirming who they are. Their sessions are ended and they enrol again at next sign-in. Every step is recorded in Staff history.",
        "يجب على كل عضو في الفريق استخدام تطبيق مصادقة؛ وترفض وظائف الفريق وقاعدة البيانات جلسات الفريق بدونه. إذا فقد أحدهم هاتفه، يطلب إعادة الضبط من شاشة التحقق (أو يقترحها مدير)، ويوافق مدير ليس المقترح ولا الشخص نفسه بعد التأكد من هويته. تُنهى جلساته ويسجّل من جديد عند الدخول التالي. تُسجَّل كل خطوة في سجل الفريق.")}</p>
      {q.isError && <p role="alert" className="text-sm text-destructive">{(q.error as Error).message}</p>}
      {run.error && <p role="alert" className="text-sm text-destructive">{(run.error as Error).message}</p>}
      {q.data && !q.data.installed && <p className="rounded-md bg-warning/10 p-3 text-sm text-warning">{text("Resets need database migration 0050 (not applied yet). Status below is read from the authentication service.", "تتطلب إعادة الضبط تطبيق الترحيل 0050 (لم يُطبَّق بعد). الحالة أدناه مقروءة من خدمة المصادقة.")}</p>}

      {q.data?.isAdmin && <Card><CardContent className="overflow-x-auto p-0"><table className="w-full text-sm"><thead className="bg-muted text-xs text-muted-foreground"><tr>
        {[text("Staff member", "عضو الفريق"), text("Roles", "الأدوار"), text("Two-step", "التحقق بخطوتين"), text("Reset (reason, at least 10 characters)", "إعادة الضبط (السبب، 10 أحرف على الأقل)")].map((h, i) => <th key={i} className="p-4 text-start font-medium">{h}</th>)}
      </tr></thead><tbody>
        {(q.data?.staff ?? []).map((s) => <tr key={s.userId} className="border-t align-top">
          <td className="p-4">{s.name}<p className="font-mono text-xs text-muted-foreground" dir="ltr">{s.userId.slice(0, 8)}</p></td>
          <td className="p-4 text-xs">{s.roles.join(", ")}</td>
          <td className="p-4">{s.lookupFailed ? <span className="text-xs text-warning">{text("Unknown", "غير معروف")}</span> : s.verifiedFactors > 0
            ? <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs text-primary">{text("On", "مفعّل")}</span>
            : <span className="rounded-full bg-warning/10 px-2 py-0.5 text-xs text-warning">{text("Not enrolled: console shows enrolment only", "غير مسجّل: تظهر شاشة التسجيل فقط")}</span>}</td>
          <td className="p-4">{s.userId === q.data?.actorId ? <span className="text-xs text-muted-foreground">{text("Not for your own account", "ليس لحسابك")}</span> : s.verifiedFactors > 0 && <div className="flex gap-2">
            <Input value={reason[s.userId] ?? ""} onChange={(e) => setReason({ ...reason, [s.userId]: e.target.value })} placeholder={text("Why (e.g. lost phone, confirmed by video call)", "السبب (مثل فقدان الهاتف، تم التأكد عبر مكالمة فيديو)")} />
            <Button size="sm" variant="outline" disabled={run.isPending || (reason[s.userId] ?? "").trim().length < 10 || !q.data?.installed} onClick={() => run.mutate(() => propose({ data: { targetUserId: s.userId, reason: reason[s.userId]! } }))}>{text("Propose reset", "اقتراح إعادة الضبط")}</Button>
          </div>}</td>
        </tr>)}
      </tbody></table></CardContent></Card>}

      <Card><CardContent className="space-y-2 p-4 text-sm">
        <h3 className="font-semibold">{text("Customer two-step reset", "إعادة ضبط التحقق بخطوتين لعميل")}</h3>
        <p className="text-xs text-muted-foreground">{text("Only after confirming the customer's identity (for example a video call against their verified ID). An admin who did not propose it must approve. The customer's sessions are ended.", "فقط بعد التأكد من هوية العميل (مثل مكالمة فيديو مقابل هويته الموثّقة). يجب أن يوافق مدير لم يقترحها. تُنهى جلسات العميل.")}</p>
        <div className="grid gap-2 sm:grid-cols-2">
          <Input dir="ltr" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={text("Customer email", "بريد العميل")} />
          <Input value={customerReason} onChange={(e) => setCustomerReason(e.target.value)} placeholder={text("How the identity was confirmed (10+ characters)", "كيف تم التأكد من الهوية (10 أحرف أو أكثر)")} />
        </div>
        <Button size="sm" variant="outline" disabled={run.isPending || !email.includes("@") || customerReason.trim().length < 10 || !q.data?.installed} onClick={() => run.mutate(async () => { await propose({ data: { targetEmail: email.trim(), reason: customerReason } }); setEmail(""); setCustomerReason(""); })}>{text("Propose customer reset", "اقتراح إعادة الضبط للعميل")}</Button>
      </CardContent></Card>

      <h3 className="text-lg font-semibold">{text("Reset requests", "طلبات إعادة الضبط")}</h3>
      <div className="space-y-3">
        {(q.data?.requests ?? []).map((r) => <Card key={r.id}><CardContent className="space-y-2 p-4 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-semibold">{name(r.target_user_id)} · {r.target_kind === "customer" ? text("customer", "عميل") : text("staff", "فريق")}{r.proposed_by === r.target_user_id ? ` · ${text("asked for own reset", "طلب إعادة ضبط لنفسه")}` : ""}</span><span className="text-xs text-muted-foreground">{statusLabel(r.status, !!r.completed_at, !!r.sessions_revoked_at)}</span></div>
          <p className="text-xs text-muted-foreground">{text("Proposed by", "اقترحه")} {name(r.proposed_by)} · <bdi dir="ltr">{r.created_at.slice(0, 16).replace("T", " ")}</bdi> · {r.reason}</p>
          {r.decided_by && <p className="text-xs text-muted-foreground">{text("Decided by", "قرّره")} {name(r.decided_by)}: {r.decision_note}</p>}
          {q.data?.isAdmin && r.status === "proposed" && r.proposed_by !== q.data?.actorId && r.target_user_id !== q.data?.actorId && <div className="flex flex-wrap gap-2">
            <Input className="max-w-sm" value={note[r.id] ?? ""} onChange={(e) => setNote({ ...note, [r.id]: e.target.value })} placeholder={text("Note (how you confirmed the person)", "ملاحظة (كيف تأكدت من الشخص)")} />
            <Button size="sm" disabled={run.isPending || (note[r.id] ?? "").trim().length < 3} onClick={() => run.mutate(() => decide({ data: { requestId: r.id, approve: true, note: note[r.id]! } }))}>{text("Approve and remove factor", "الموافقة وإزالة العامل")}</Button>
            <Button size="sm" variant="outline" disabled={run.isPending || (note[r.id] ?? "").trim().length < 3} onClick={() => run.mutate(() => decide({ data: { requestId: r.id, approve: false, note: note[r.id]! } }))}>{text("Decline", "رفض")}</Button>
          </div>}
          {r.status === "proposed" && r.proposed_by === q.data?.actorId && <p className="text-xs text-muted-foreground">{text("You proposed this; a different admin must approve it.", "أنت اقترحت هذا؛ يجب أن يوافق مدير آخر.")}</p>}
          {q.data?.isAdmin && r.status === "approved" && !(r.completed_at && r.sessions_revoked_at) && r.target_user_id !== q.data?.actorId && <Button size="sm" variant="outline" disabled={run.isPending} onClick={() => run.mutate(() => retry({ data: { requestId: r.id } }))}>{r.completed_at ? text("Retry ending sessions", "إعادة محاولة إنهاء الجلسات") : text("Retry factor removal", "إعادة محاولة الإزالة")}</Button>}
        </CardContent></Card>)}
        {q.data && !q.data.requests.length && <p className="text-sm text-muted-foreground">{text("No reset requests.", "لا توجد طلبات.")}</p>}
      </div>
    </div>
  );
}
