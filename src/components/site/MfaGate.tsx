import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";

import { ShieldCheck } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { useLocale } from "@/lib/locale";
import { cleanTotpCode, customerMfaState, staffMfaState, type Aal } from "@/lib/mfa";

type Phase = "loading" | "ok" | "enroll" | "verify" | "error";

/**
 * Staff two-step verification (authenticator app, TOTP). While a staff member has no verified factor the console shows
 * ONLY this enrolment screen; with a factor but a one-step session, only the code screen. The server guard refuses
 * every staff function without an aal2 session regardless of what this screen does.
 */
export function MfaGate({ children, audience = "staff" }: { children: ReactNode; audience?: "staff" | "customer" }) {
  const { text } = useLocale();
  const queryClient = useQueryClient();
  const [phase, setPhase] = useState<Phase>("loading");
  const [factorId, setFactorId] = useState<string | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data: aal, error: aalError } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (aalError) { if (!cancelled) { setError(aalError.message); setPhase("error"); } return; }
      const { data: factors, error: listError } = await supabase.auth.mfa.listFactors();
      if (listError) { if (!cancelled) { setError(listError.message); setPhase("error"); } return; }
      const verified = factors?.totp?.find((f) => f.status === "verified") ?? null;
      const level = (aal?.currentLevel ?? "aal1") as Aal;
      // Customers: optional. Only someone who turned extra protection on is asked for the code; nobody is enrolled here.
      const state = audience === "customer" ? customerMfaState({ aal: level, hasVerifiedFactor: !!verified }) : staffMfaState({ isStaff: true, aal: level, hasVerifiedFactor: !!verified });
      if (cancelled) return;
      if (state === "ok") return setPhase("ok");
      if (state === "verify" && verified) { setFactorId(verified.id); return setPhase("verify"); }
      // Remove half-finished enrolments (never a verified factor), then start a fresh one.
      for (const f of factors?.all ?? []) if (f.status !== "verified") await supabase.auth.mfa.unenroll({ factorId: f.id });
      const { data, error: e } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: `Insight staff ${new Date().toISOString().slice(0, 10)}`, issuer: "Insight" });
      if (cancelled) return;
      if (e || !data) { setError(e?.message ?? "Two-step setup is unavailable."); return setPhase("error"); }
      setFactorId(data.id);
      setQr(data.totp.qr_code);
      setSecret(data.totp.secret);
      setPhase("enroll");
    })();
    return () => { cancelled = true; };
  }, [audience]);

  if (phase === "ok") return <>{children}</>;
  // Customers without extra protection should not see a security screen flash while this is checked.
  if (phase === "loading" && audience === "customer") return null;

  async function submit() {
    const clean = cleanTotpCode(code);
    if (!factorId || !clean) return;
    setBusy(true);
    setError(null);
    const { error: e } = await supabase.auth.mfa.challengeAndVerify({ factorId, code: clean });
    setBusy(false);
    if (e) return setError(text("That code is not correct. Check the time on your phone and try again.", "الرمز غير صحيح. تحقق من الوقت في هاتفك وحاول مجددًا."));
    // The session is now aal2: reload every staff query with the upgraded token.
    await queryClient.invalidateQueries();
    setPhase("ok");
  }

  return (
    <div className="mx-auto max-w-md px-4 py-20" data-no-localize>
      <Card>
        <CardContent className="p-6 text-center">
          <ShieldCheck className="mx-auto size-8 text-primary" />
          <h1 className="mt-3 text-xl font-extrabold">{text("Two-step verification", "التحقق بخطوتين")}</h1>
          {phase === "loading" && <p className="mt-3 text-sm text-muted-foreground">{text("Checking…", "جارٍ التحقق…")}</p>}
          {phase === "enroll" && (
            <>
              <p className="mt-2 text-sm text-muted-foreground">
                {text(
                  "Staff accounts need an authenticator app before the console opens. Scan the code with your app (for example Google Authenticator, Microsoft Authenticator or 1Password), then enter the 6 digits.",
                  "حسابات الفريق تحتاج تطبيق مصادقة قبل فتح لوحة التحكم. امسح الرمز بالتطبيق (مثل Google Authenticator أو Microsoft Authenticator أو 1Password)، ثم أدخل الأرقام الستة.",
                )}
              </p>
              {qr && <img src={qr} alt={text("Authenticator QR code", "رمز QR لتطبيق المصادقة")} className="mx-auto mt-4 size-44 bg-background" />}
              {secret && <p className="mt-2 break-all font-mono text-xs text-muted-foreground" dir="ltr">{secret}</p>}
            </>
          )}
          {phase === "verify" && <p className="mt-2 text-sm text-muted-foreground">{text("Enter the 6-digit code from your authenticator app.", "أدخل الرمز المكوّن من 6 أرقام من تطبيق المصادقة.")}</p>}
          {(phase === "enroll" || phase === "verify") && (
            <form className="mt-4 flex gap-2" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
              <Input value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" maxLength={7} placeholder="123456" dir="ltr" aria-label={text("Authenticator code", "رمز المصادقة")} />
              <Button type="submit" disabled={busy || !cleanTotpCode(code)}>{text("Verify", "تحقق")}</Button>
            </form>
          )}
          {error && <p className="mt-3 text-sm text-destructive" role="alert">{error}</p>}
          {audience === "customer" ? <p className="mt-5 text-xs text-muted-foreground">
            {text("Lost your phone? Contact Insight support. We confirm your identity before removing the extra protection.", "فقدت هاتفك؟ تواصل مع دعم إنسايت. نتحقق من هويتك قبل إزالة الحماية الإضافية.")}
          </p> : <p className="mt-5 text-xs text-muted-foreground">
            {text(
              "Lost your phone? Ask an admin to start a two-step reset in the console (Security). A second admin must approve it, and the reset is recorded.",
              "فقدت هاتفك؟ اطلب من مدير بدء إعادة ضبط التحقق بخطوتين من لوحة التحكم (الأمان). يجب أن يوافق مدير ثانٍ، وتُسجَّل العملية.",
            )}
          </p>}
        </CardContent>
      </Card>
    </div>
  );
}
