import { useEffect, useRef, useState } from "react";

import { useLocale } from "@/lib/locale";
import type { CheckoutSession } from "@/lib/checkout.functions";

export type CardSession = Extract<CheckoutSession, { mode: "card_form" }>;

/**
 * The payment provider's own embedded card form (sandbox / test mode). Card number, expiry and CVC are typed into the
 * provider's form and sent straight to the provider; Insight's servers never receive them. After the payment the
 * provider sends the browser to Insight's return address, where the payment is verified on the server.
 * The form's library is loaded only here, only when a deal is routed to the card provider.
 */
export function ProviderCardForm({ session }: { session: CardSession }) {
  const { text, locale } = useLocale();
  const host = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const quoteId = session.metadata["quote_id"];

  useEffect(() => {
    let live = true;
    const el = host.current;
    setState("loading");
    (async () => {
      try {
        await import("moyasar-payment-form/dist/moyasar.css");
        const mod: any = await import("moyasar-payment-form");
        const form = [mod?.default, mod?.default?.default, mod, (window as any).Moyasar].find((x) => x && typeof x.init === "function");
        if (!live || !el) return;
        if (!form) throw new Error("form unavailable");
        el.innerHTML = "";
        form.init({
          element: el,
          amount: session.amountMinor,
          currency: session.currency,
          description: session.description,
          publishable_api_key: session.publishableKey,
          callback_url: `${window.location.origin}${session.returnPath}`,
          methods: ["creditcard"],
          supported_networks: session.networks,
          metadata: session.metadata,
          language: locale === "en" ? "en" : "ar",
        });
        setState("ready");
      } catch {
        if (live) setState("error");
      }
    })();
    return () => { live = false; if (el) el.innerHTML = ""; };
  }, [quoteId, session.amountMinor, locale]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="rounded-2xl border bg-card p-5">
      <p className="rounded-lg bg-gold-subtle px-3 py-2 text-xs font-medium text-gold-foreground">
        {text("Test mode: use a test card only. No real money moves and real cards are refused.", "وضع الاختبار: استخدم بطاقة اختبار فقط. لا تتحرك أموال حقيقية وتُرفض البطاقات الحقيقية.")}
      </p>
      {state === "loading" && <div className="mt-4 space-y-3" aria-busy="true"><span className="checkout-skeleton block h-11 rounded-xl" /><span className="checkout-skeleton block h-11 rounded-xl" /><span className="checkout-skeleton block h-12 rounded-xl" /></div>}
      {state === "error" && <p role="alert" className="mt-4 rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">{text("The card form could not be loaded. Refresh the page and try again.", "تعذّر تحميل نموذج البطاقة. حدّث الصفحة وحاول مرة أخرى.")}</p>}
      <div ref={host} dir="ltr" className="mt-4 min-w-0" />
      <p className="mt-3 text-xs leading-5 text-muted-foreground">
        {text("Card details are typed into the payment provider's secure form and never pass through Insight's servers.", "تُدخل بيانات البطاقة في نموذج آمن لمزوّد الدفع، ولا تمر على خوادم إنسايت.")}
      </p>
    </div>
  );
}
