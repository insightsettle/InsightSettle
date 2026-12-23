/**
 * Server checks for two-step verification of customers (optional feature) and the release step-up setting.
 * Staff two-step is enforced in requireStaffAccess (staff-auth.server.ts).
 */
import { aalFromClaims, customerStepUpRequired, CUSTOMER_STEP_UP_MESSAGE, releaseNeedsMfa, RELEASE_MFA_MESSAGE } from "./mfa";

type Ctx = { userId: string; claims?: unknown };

/** True when the user has a verified authenticator factor (admin API). Unknown → false (optional feature, fails open). */
export async function hasVerifiedFactor(admin: any, userId: string): Promise<boolean> {
  try {
    const { data, error } = await admin.auth.admin.mfa.listFactors({ userId });
    if (error) { console.warn("mfa factor lookup failed", error.message); return false; }
    return ((data?.factors ?? []) as { status: string; factor_type: string }[]).some((f) => f.status === "verified" && f.factor_type === "totp");
  } catch (e) {
    console.warn("mfa factor lookup failed", e instanceof Error ? e.message : "error");
    return false;
  }
}

/**
 * Money steps by a customer (funding, release). Returns a refusal message or null.
 * 1. A customer who turned extra protection on must use an aal2 session.
 * 2. When platform_settings.customer_mfa_release_threshold_sar is set (default null = off), a release above it needs aal2.
 */
export async function customerMoneyStepUp(admin: any, ctx: Ctx, step: "funding" | "release", amountSar: number): Promise<string | null> {
  const aal = aalFromClaims(ctx.claims);
  if (aal === "aal2") return null;
  if (step === "release") {
    const { data, error } = await admin.from("platform_settings").select("customer_mfa_release_threshold_sar").eq("id", true).maybeSingle();
    // Column missing until migration 0050 is applied: the setting is simply off.
    const threshold = error ? null : (data?.customer_mfa_release_threshold_sar == null ? null : Number(data.customer_mfa_release_threshold_sar));
    if (releaseNeedsMfa(amountSar, threshold, aal)) return RELEASE_MFA_MESSAGE;
  }
  if (customerStepUpRequired(aal, await hasVerifiedFactor(admin, ctx.userId))) return CUSTOMER_STEP_UP_MESSAGE;
  return null;
}
