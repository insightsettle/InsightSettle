import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";

import { useSessionUser } from "@/hooks/use-session";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { ListSkeleton } from "@/components/motion/Motion";
import { decideCancellation, listCancellationReviews } from "@/lib/operations.functions";
import { useLocale } from "@/lib/locale";
import { formatMoney } from "@/lib/money";

const fmt = (iso: string) => new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
const STATUS: Record<string, readonly [string, string]> = {
  requested: ["Waiting for a proposal", "بانتظار اقتراح"],
  proposed: ["Waiting for a second approval", "بانتظار اعتماد ثانٍ"],
  approved: ["Cancelled with a full refund", "أُلغيت مع استرداد كامل"],
  rejected: ["Declined", "مرفوض"],
};

/**
 * Staff cancellation review: a party's request to cancel a funded deal before shipment. One staff member proposes
 * "cancel with a full refund to the buyer"; a second, independent staff member approves it (four-eyes). Declining
 * moves no money. All money rules are on the server (decideCancellation).
 */
export function CancellationReviews() {
  const { text } = useLocale();
  const qc = useQueryClient();
  const listFn = useServerFn(listCancellationReviews);
  const decide = useServerFn(decideCancellation);
  const list = useQuery({ queryKey: ["cancellation-reviews"], queryFn: () => listFn() });
  const { user } = useSessionUser();
  const [form, setForm] = useState<Record<string, { note: string; insightFault: boolean }>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const rows = list.data?.rows ?? [];

  async function run(id: string, action: "refund" | "reject", note: string, insightFault: boolean, proposalVersion?: number) {
    setSaving(true); setError(null);
    try { await decide({ data: { requestId: id, action, note, insightFault, ...(proposalVersion != null ? { proposalVersion } : {}) } }); await qc.invalidateQueries(); setForm((f) => ({ ...f, [id]: { note: "", insightFault: false } })); }
    catch (e) { setError(e instanceof Error ? e.message : text("Could not save the decision.", "تعذّر حفظ القرار.")); }
    finally { setSaving(false); }
  }

  return <section className="space-y-4" data-no-localize>
    <div>
      <h2 className="text-xl font-semibold">{text("Cancellation reviews", "مراجعات الإلغاء")}</h2>
      <p className="mt-1 max-w-3xl text-sm leading-6 text-muted-foreground">{text("Requests to cancel a funded deal before shipment. Cancelling refunds the whole held amount to the buyer; it needs a proposal and a second, independent staff approval.", "طلبات إلغاء صفقة ممولة قبل الشحن. يعيد الإلغاء كامل المبلغ المحتجز إلى المشتري، ويتطلب اقتراحاً ثم اعتماد موظف ثانٍ مستقل.")}</p>
    </div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {list.isLoading && <ListSkeleton label={text("Loading…", "جارٍ التحميل…")} />}
    {list.isError && <p role="alert" className="text-destructive">{text("Could not load cancellation requests.", "تعذّر تحميل طلبات الإلغاء.")}</p>}
    {list.data && !list.data.available && <Card><CardContent className="p-5 text-sm text-muted-foreground">{text("Cancellation reviews become available once database migration 0047 is applied.", "تتاح مراجعات الإلغاء بعد تطبيق ترحيل قاعدة البيانات 0047.")}</CardContent></Card>}
    {list.data?.available && rows.length === 0 && <Card><CardContent className="p-5 text-sm text-muted-foreground">{text("No cancellation requests.", "لا توجد طلبات إلغاء.")}</CardContent></Card>}
    {rows.map((r) => {
      const f = form[r.id] ?? { note: "", insightFault: false };
      const open = r.status === "requested" || r.status === "proposed";
      const mine = r.proposedBy === user?.id;
      const feeTotal = r.fee ? r.fee.fee + r.fee.vat : 0;
      const [stEn, stAr] = STATUS[r.status] ?? [r.status, r.status];
      return <Card key={r.id}><CardContent className="space-y-4 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>{r.deal ? <Link to="/console/deals/$dealId" params={{ dealId: r.deal.ref }} className="font-semibold text-primary">{r.deal.ref} — {r.deal.title}</Link> : <span>—</span>}
            <p className="mt-1 text-xs text-muted-foreground">{r.requesterSide === "buyer" ? text("Requested by the buyer", "بطلب من المشتري") : text("Requested by the supplier", "بطلب من المورد")}{r.requestedBy ? ` · ${r.requestedBy}` : ""} · <bdi>{fmt(r.createdAt)}</bdi></p></div>
          <span className={`rounded-full px-2 py-1 text-xs ${open ? "bg-warning-subtle text-warning" : "bg-muted text-muted-foreground"}`}>{text(stEn, stAr)}</span>
        </div>
        <p className="text-sm"><span className="text-muted-foreground">{text("Reason", "السبب")}: </span>{r.reason}</p>
        {open && r.refund && <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <div className="flex justify-between gap-2 rounded-lg bg-muted/50 p-3"><dt>{text("Refund to the buyer (held amount)", "استرداد للمشتري (المبلغ المحتجز)")}</dt><dd className="font-semibold tabular-nums"><bdi>{formatMoney(r.refund.amount, r.refund.currency)}</bdi></dd></div>
          {r.fee && <div className="flex justify-between gap-2 rounded-lg bg-muted/50 p-3"><dt>{r.fee.defaultPolicy === "retained" ? text("Insight fee + VAT retained (policy)", "رسوم إنسايت والضريبة محتفظ بها (السياسة)") : text("Insight fee + VAT refunded (policy)", "تُرد رسوم إنسايت والضريبة (السياسة)")}</dt><dd className="font-semibold tabular-nums"><bdi>{formatMoney(feeTotal, r.fee.currency)}</bdi></dd></div>}
        </dl>}
        {open && r.deal && !r.deal.cancellable && <p className="text-sm text-warning">{text("The funds are no longer held or the item has shipped: this request can only be declined. Use a dispute instead.", "لم تعد الأموال محتجزة أو شُحن المنتج: يمكن رفض هذا الطلب فقط. استخدم النزاع بدلاً منه.")}</p>}
        {r.status === "proposed" && <div className="rounded-lg border border-border bg-warning-subtle p-3 text-xs leading-5">
          <p className="font-semibold">{text("Proposed: cancel with a full refund to the buyer", "المقترح: الإلغاء مع استرداد كامل للمشتري")}{r.proposedInsightFault ? ` · ${text("Insight failed to perform: fee refunded", "قصور من إنسايت: تُرد الرسوم")}` : ""}</p>
          <p className="mt-1">{r.proposedByName ?? "—"} · <bdi>{r.proposedAt ? fmt(r.proposedAt) : ""}</bdi></p>
          <p className="mt-1">{r.proposedNote}</p>
          {mine ? <p className="mt-2 text-warning">{text("Awaiting approval by a second staff member. You can revise it below.", "بانتظار اعتماد موظف ثانٍ. يمكنك تعديله أدناه.")}</p>
            : <Button size="sm" className="mt-3" disabled={saving || !r.deal?.cancellable} onClick={() => void run(r.id, "refund", r.proposedNote ?? "", r.proposedInsightFault, r.proposalVersion)}>{text("Approve cancellation and refund (second staff member)", "اعتماد الإلغاء والاسترداد (موظف ثانٍ)")}</Button>}
        </div>}
        {!open && <p className="text-sm text-muted-foreground">{r.decidedByName ?? "—"}{r.decidedAt ? <> · <bdi>{fmt(r.decidedAt)}</bdi></> : null}{r.feePolicy ? ` · ${r.feePolicy === "retained" ? text("fee retained", "الرسوم محتفظ بها") : text("fee refunded", "رُدّت الرسوم")}` : ""}{r.decisionNote ? ` · ${r.decisionNote}` : ""}</p>}
        {open && <div className="space-y-3">
          <label className="block text-sm">{text("Decision reason (required)", "سبب القرار (مطلوب)")}<Textarea className="mt-2" value={f.note} onChange={(e) => setForm({ ...form, [r.id]: { ...f, note: e.target.value } })} /></label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.insightFault} onChange={(e) => setForm({ ...form, [r.id]: { ...f, insightFault: e.target.checked } })} />{text("Insight failed to perform (refund the fee and VAT too)", "قصور من إنسايت في الأداء (رد الرسوم والضريبة أيضاً)")}</label>
          <div className="flex flex-wrap gap-2">
            <Button disabled={saving || f.note.trim().length < 5 || !r.deal?.cancellable} onClick={() => void run(r.id, "refund", f.note.trim(), f.insightFault)}>{text("Propose cancellation with full refund", "اقتراح الإلغاء مع استرداد كامل")}</Button>
            <Button variant="outline" disabled={saving || f.note.trim().length < 5} onClick={() => void run(r.id, "reject", f.note.trim(), false)}>{text("Decline request", "رفض الطلب")}</Button>
          </div>
        </div>}
      </CardContent></Card>;
    })}
  </section>;
}
