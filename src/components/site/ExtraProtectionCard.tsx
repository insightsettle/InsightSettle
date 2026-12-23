import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { ShieldCheck } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { useLocale } from "@/lib/locale";
import { cleanTotpCode } from "@/lib/mfa";

type Enrolment = { factorId: string; qr: string; secret: string };

/**
 * Customer "extra protection": optional two-step verification with an authenticator app (Supabase Auth MFA, TOTP).
 * When on: the app asks for the code after sign-in; funding, card checkout and releases need an aal2 session (server).
 * Turning it off needs a fresh code (an aal2 session).
 */
export function ExtraProtectionCard() {
  const { text } = useLocale();
  const qc = useQueryClient();
  const [enrolment, setEnrolment] = useState<Enrolment | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const state = useQuery({
    queryKey: ["mfa-state"],
    queryFn: async () => {
      const [{ data: factors, error: e1 }, { data: aal, error: e2 }] = await Promise.all([supabase.auth.mfa.listFactors(), supabase.auth.mfa.getAuthenticatorAssuranceLevel()]);
      if (e1) throw e1;
      if (e2) throw e2;
      return { verified: factors?.totp?.find((f) => f.status === "verified") ?? null, pending: (factors?.all ?? []).filter((f) => f.status !== "verified"), aal: aal?.currentLevel ?? "aal1" };
    },
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ["mfa-state"] });

  async function start() {
    setError(null); setBusy(true);
    for (const f of state.data?.pending ?? []) await supabase.auth.mfa.unenroll({ factorId: f.id });
    const { data, error: e } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: `Insight ${new Date().toISOString().slice(0, 10)}`, issuer: "Insight" });
    setBusy(false);
    if (e || !data) return setError(e?.message ?? text("Extra protection is unavailable right now.", "الحماية الإضافية غير متاحة حاليًا."));
    setEnrolment({ factorId: data.id, qr: data.totp.qr_code, secret: data.totp.secret });
  }

  async function confirm(factorId: string) {
    const clean = cleanTotpCode(code);
    if (!clean) return;
    setError(null); setBusy(true);
    const { error: e } = await supabase.auth.mfa.challengeAndVerify({ factorId, code: clean });
    setBusy(false);
    if (e) return setError(text("That code is not correct. Check the time on your phone and try again.", "الرمز غير صحيح. تحقق من الوقت في هاتفك وحاول مجددًا."));
    setEnrolment(null); setCode(""); await refresh();
  }

  async function turnOff(factorId: string) {
    setError(null); setBusy(true);
    const { error: e } = await supabase.auth.mfa.unenroll({ factorId });
    setBusy(false);
    if (e) return setError(text("Enter a fresh code first (sign in again with your code), then turn it off.", "أدخل رمزًا جديدًا أولاً (سجّل الدخول مجددًا بالرمز)، ثم أوقفها."));
    await refresh();
  }

  const verified = state.data?.verified ?? null;
  const needsCode = verified && state.data?.aal !== "aal2";
  return (
    <Card className="mt-4" data-no-localize>
      <CardContent className="p-6">
        <div className="flex items-start gap-3">
          <ShieldCheck className="mt-0.5 size-5 shrink-0 text-primary" />
          <div className="min-w-0 flex-1">
            <h2 className="font-bold">{text("Extra protection (two-step verification)", "حماية إضافية (التحقق بخطوتين)")}</h2>
            <p className="mt-2 text-xs leading-6 text-muted-foreground">
              {text(
                "Optional. When it is on, the app asks for a 6-digit code from an authenticator app on your phone after your password, and Insight refuses funding, card payments and releases from a session without that code. Someone who only knows your password cannot move money in your deals.",
                "اختيارية. عند تفعيلها يطلب التطبيق بعد كلمة المرور رمزًا من 6 أرقام من تطبيق مصادقة على هاتفك، ويرفض إنسايت التمويل والدفع بالبطاقة والإفراج من أي جلسة بدون هذا الرمز. من يعرف كلمة مرورك فقط لا يستطيع تحريك أموال صفقاتك.",
              )}
            </p>
            {state.isLoading && <p className="mt-3 text-sm text-muted-foreground">{text("Checking…", "جارٍ التحقق…")}</p>}
            {verified && (
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <span className="rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">{text("On", "مفعّلة")}</span>
                <Button size="sm" variant="outline" disabled={busy || !!needsCode} onClick={() => void turnOff(verified.id)}>{text("Turn off", "إيقاف")}</Button>
                {needsCode && <span className="text-xs text-muted-foreground">{text("To turn it off, sign in again with your code first.", "لإيقافها، سجّل الدخول مجددًا بالرمز أولاً.")}</span>}
              </div>
            )}
            {!verified && !enrolment && state.data && (
              <Button className="mt-3" size="sm" disabled={busy} onClick={() => void start()}>{text("Turn on extra protection", "تفعيل الحماية الإضافية")}</Button>
            )}
            {enrolment && (
              <div className="mt-3">
                <p className="text-xs text-muted-foreground">{text("Scan with your authenticator app, then enter the 6 digits it shows.", "امسح الرمز بتطبيق المصادقة، ثم أدخل الأرقام الستة الظاهرة.")}</p>
                <img src={enrolment.qr} alt={text("Authenticator QR code", "رمز QR لتطبيق المصادقة")} className="mt-3 size-40 bg-background" />
                <p className="mt-2 break-all font-mono text-xs text-muted-foreground" dir="ltr">{enrolment.secret}</p>
                <form className="mt-3 flex max-w-xs gap-2" onSubmit={(e) => { e.preventDefault(); void confirm(enrolment.factorId); }}>
                  <Input value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={7} placeholder="123456" dir="ltr" aria-label={text("Authenticator code", "رمز المصادقة")} />
                  <Button type="submit" disabled={busy || !cleanTotpCode(code)}>{text("Confirm", "تأكيد")}</Button>
                </form>
              </div>
            )}
            {error && <p role="alert" className="mt-2 text-xs text-destructive">{error}</p>}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
