import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Download } from "@/components/icons";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { getReportData } from "@/lib/admin.functions";
import { downloadCsv } from "@/lib/csv";
import { formatMoney } from "@/lib/money";
import { revenueCsvRows } from "@/lib/revenue-report";
import { useLocale } from "@/lib/locale";

export const Route = createFileRoute("/console/reports")({
  head: () => ({ meta: [
    { title: "Finance reports | Insight staff console" },
    { name: "description", content: "Review Insight operational and financial reports." },
    { property: "og:title", content: "Finance reports | Insight staff console" },
    { property: "og:description", content: "Review Insight operational and financial reports." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
    { name: "robots", content: "noindex" },
  ] }),
  component: ReportsPage,
});

function ReportsPage() {
  const { text } = useLocale();
  const fetchData = useServerFn(getReportData);
  const report = useQuery({ queryKey: ["console-report"], queryFn: () => fetchData() });
  const deals = report.data?.deals ?? [];
  const revenue = report.data?.revenue;
  const monthly = revenue?.monthly ?? [];
  const today = new Date().toISOString().slice(0, 10);
  const sar = (n: number) => formatMoney(n, "SAR");

  return (
    <div className="mt-8 grid gap-6 md:grid-cols-2" data-no-localize>
      <Card>
        <CardContent className="p-5">
          <h2 className="text-lg font-bold">{text("Deals report", "تقرير الصفقات")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {text("All deals with parties, amount, status and dates.", "كل الصفقات مع أطرافها ومبالغها وحالاتها وتواريخها.")}
          </p>
          <p className="mt-4 text-3xl font-extrabold">{report.isLoading ? "…" : deals.length}</p>
          <Button className="mt-4" disabled={!deals.length} onClick={() => downloadCsv(`deals-${today}.csv`, deals)}>
            <Download /> {text("Export CSV", "تصدير CSV")}
          </Button>
        </CardContent>
      </Card>
      <Card>
        <CardContent className="p-5">
          <h2 className="text-lg font-bold">{text("Revenue report", "تقرير الإيرادات")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {text("Insight fee revenue, excluding VAT, net of credit notes and fee refunds, from the ledger. Payer and payee fee shares are both included.", "إيرادات رسوم إنسايت دون الضريبة، بعد خصم الإشعارات الدائنة والرسوم المردودة، من دفتر القيود. تشمل حصتي الرسوم على الدافع والمستلم.")}
          </p>
          <p className="mt-4 text-3xl font-extrabold tabular-nums"><bdi>{revenue ? sar(revenue.sar.feeRevenue) : "…"}</bdi></p>
          <p className="mt-1 text-xs text-muted-foreground">{text("SAR equivalent, each currency converted at the stored currency rates (not an amount received in SAR).", "ما يعادلها بالريال: كل عملة محوّلة بأسعار العملات المخزنة (ليس مبلغاً مستلماً بالريال).")}{revenue?.sar.missingRates.length ? ` ${text("Not converted (no rate):", "لم تُحوّل (لا يوجد سعر):")} ${revenue.sar.missingRates.join(", ")}` : ""}</p>
          <ul className="mt-3 space-y-1 text-sm">{revenue?.byCurrency.filter((c) => c.feeRevenue !== 0).map((c) => <li key={c.currency} className="flex justify-between gap-3"><span className="text-muted-foreground">{c.currency}</span><bdi className="tabular-nums">{formatMoney(c.feeRevenue, c.currency)}</bdi></li>)}</ul>
          {revenue?.provisional && <div className="mt-4 rounded-lg border border-dashed border-warning p-3 text-sm">
            <p className="font-semibold">{text("Estimated net after provider cost (provisional)", "الصافي التقديري بعد تكلفة المزوّد (مؤقت)")}: <bdi className="tabular-nums">{sar(revenue.provisional.estimatedNetSar)}</bdi></p>
            <p className="mt-1 text-xs text-muted-foreground">{text(`Fee revenue minus a provisional provider cost of ${sar(revenue.provisional.providerCostSar)}, from the code's assumed prices, not provider quotes.`, `إيرادات الرسوم ناقص تكلفة مزوّد مؤقتة قدرها ${sar(revenue.provisional.providerCostSar)}، من أسعار افتراضية في النظام وليست عروض أسعار المزوّدين.`)}{revenue.provisional.unpricedPayments ? ` ${text(`${revenue.provisional.unpricedPayments} payments have no price and are not included.`, `${revenue.provisional.unpricedPayments} دفعات بلا سعر ولم تُحتسب.`)}` : ""}</p>
          </div>}
          <Button className="mt-4" disabled={!monthly.length} onClick={() => revenue && downloadCsv(`revenue-${today}.csv`, revenueCsvRows(revenue))}>
            <Download /> {text("Export CSV", "تصدير CSV")}
          </Button>
        </CardContent>
      </Card>
      <Card className="min-w-0 md:col-span-2">
        <CardContent className="overflow-x-auto p-0">
          <h3 className="px-5 pt-5 font-semibold">{text("By currency", "حسب العملة")}</h3>
          <table className="mt-3 w-full text-sm">
            <thead className="bg-secondary text-xs text-muted-foreground">
              <tr>
                <th className="p-3 text-start">{text("Currency", "العملة")}</th>
                <th className="p-3 text-start">{text("Funded volume", "حجم التمويل")}</th>
                <th className="p-3 text-start">{text("Insight fee revenue (ex-VAT)", "إيرادات رسوم إنسايت (دون الضريبة)")}</th>
                <th className="p-3 text-start">{text("VAT collected (pass-through, not revenue)", "الضريبة المحصّلة (تُورَّد، ليست إيراداً)")}</th>
                <th className="p-3 text-start">{text("FX spread kept by the payment provider (not Insight revenue)", "هامش الصرف لمزوّد الدفع (ليس إيراداً لإنسايت)")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {revenue?.byCurrency.map((c) => (
                <tr key={c.currency}>
                  <td className="p-3">{c.currency}</td>
                  <td className="p-3 tabular-nums"><bdi>{formatMoney(c.fundedVolume, c.currency)}</bdi></td>
                  <td className="p-3 font-semibold tabular-nums"><bdi>{formatMoney(c.feeRevenue, c.currency)}</bdi></td>
                  <td className="p-3 tabular-nums"><bdi>{formatMoney(c.vatCollected, c.currency)}</bdi></td>
                  <td className="p-3 tabular-nums"><bdi>{formatMoney(c.providerFxSpread, c.currency)}</bdi></td>
                </tr>
              ))}
              {revenue && revenue.byCurrency.length > 0 && (
                <tr className="bg-muted/40">
                  <td className="p-3 text-xs">{text("SAR equivalent (stored rates)", "ما يعادلها بالريال (الأسعار المخزنة)")}</td>
                  <td className="p-3 tabular-nums"><bdi>{sar(revenue.sar.fundedVolume)}</bdi></td>
                  <td className="p-3 font-semibold tabular-nums"><bdi>{sar(revenue.sar.feeRevenue)}</bdi></td>
                  <td className="p-3 tabular-nums"><bdi>{sar(revenue.sar.vatCollected)}</bdi></td>
                  <td className="p-3 tabular-nums"><bdi>{sar(revenue.sar.providerFxSpread)}</bdi></td>
                </tr>
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>
      <Card className="min-w-0 md:col-span-2">
        <CardContent className="overflow-x-auto p-0">
          <h3 className="px-5 pt-5 font-semibold">{text("By month", "حسب الشهر")}</h3>
          <table className="mt-3 w-full text-sm">
            <thead className="bg-secondary text-xs text-muted-foreground">
              <tr>
                <th className="p-3 text-start">{text("Month", "الشهر")}</th>
                <th className="p-3 text-start">{text("Currency", "العملة")}</th>
                <th className="p-3 text-start">{text("Funded volume", "حجم التمويل")}</th>
                <th className="p-3 text-start">{text("Insight fee revenue (ex-VAT)", "إيرادات رسوم إنسايت (دون الضريبة)")}</th>
                <th className="p-3 text-start">{text("VAT (pass-through)", "الضريبة (تُورَّد)")}</th>
                <th className="p-3 text-start">{text("Provider FX spread", "هامش صرف المزوّد")}</th>
                <th className="p-3 text-start">{text("Transactions", "المعاملات")}</th>
                <th className="p-3 text-start">{text("Fee revenue, SAR equivalent", "إيرادات الرسوم بما يعادلها بالريال")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {monthly.map((r) => (
                <tr key={`${r.month}-${r.currency}`}>
                  <td className="p-3" dir="ltr">{r.month}</td>
                  <td className="p-3">{r.currency}</td>
                  <td className="p-3 tabular-nums"><bdi>{formatMoney(r.fundedVolume, r.currency)}</bdi></td>
                  <td className="p-3 font-semibold tabular-nums"><bdi>{formatMoney(r.feeRevenue, r.currency)}</bdi></td>
                  <td className="p-3 tabular-nums"><bdi>{formatMoney(r.vatCollected, r.currency)}</bdi></td>
                  <td className="p-3 tabular-nums"><bdi>{formatMoney(r.providerFxSpread, r.currency)}</bdi></td>
                  <td className="p-3">{r.transactions}</td>
                  <td className="p-3 tabular-nums"><bdi>{r.sar ? sar(r.sar.feeRevenue) : "—"}</bdi></td>
                </tr>
              ))}
              {monthly.length === 0 && (
                <tr><td colSpan={8} className="p-5 text-muted-foreground">
                  {report.isError ? text("Could not load the report.", "تعذّر تحميل التقرير.") : text("No completed payments yet.", "لا توجد دفعات مكتملة بعد.")}
                </td></tr>
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}
