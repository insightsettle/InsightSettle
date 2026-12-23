/**
 * Two-step verification (TOTP through Supabase Auth MFA). Pure rules shared by the server guard and the console.
 *
 * Staff and admins: REQUIRED. Every staff, finance and approval server function goes through requireStaffAccess,
 * which refuses a session whose JWT `aal` claim is not "aal2" (SRS SEC-1; restores the guard removed under D-11/D-62).
 * Customers: optional ("extra protection"); a platform setting can later require it for large releases (default off).
 */

export const STAFF_MFA_REQUIRED = true;

/**
 * Break-glass (server only): STAFF_MFA_REQUIRED=off in the project secrets turns the staff two-step requirement off for
 * server functions until it is removed. Anything else (unset included) keeps it on. Procedure in STATUS.md.
 */
export function staffMfaRequiredFromEnv(value: string | undefined): boolean {
  return String(value ?? "").trim().toLowerCase() !== "off";
}

export type Aal = "aal1" | "aal2";

/** The assurance level carried by a verified Supabase JWT (getClaims). Anything unknown counts as aal1. */
export function aalFromClaims(claims: unknown): Aal {
  const aal = claims && typeof claims === "object" ? (claims as Record<string, unknown>)["aal"] : undefined;
  return aal === "aal2" ? "aal2" : "aal1";
}

export const MFA_REQUIRED_MESSAGE =
  "Two-step verification is required for staff work. Sign in with your authenticator code and try again. · التحقق بخطوتين مطلوب لأعمال الفريق. سجّل الدخول برمز تطبيق المصادقة وحاول مجددًا.";

export type StaffMfaState = "not_staff" | "enroll" | "verify" | "ok";

/**
 * What the console shows. While a staff member has no verified factor, the console shows ONLY the enrolment screen
 * (no lockout during rollout); with a factor but an aal1 session, only the code screen.
 */
export function staffMfaState(input: { isStaff: boolean; aal: Aal; hasVerifiedFactor: boolean; required?: boolean }): StaffMfaState {
  if (!input.isStaff) return "not_staff";
  if (!(input.required ?? STAFF_MFA_REQUIRED) || input.aal === "aal2") return "ok";
  return input.hasVerifiedFactor ? "verify" : "enroll";
}

/** Customers: optional. Someone who turned extra protection on must enter the code before the app opens. */
export function customerMfaState(input: { aal: Aal; hasVerifiedFactor: boolean }): "verify" | "ok" {
  return input.hasVerifiedFactor && input.aal !== "aal2" ? "verify" : "ok";
}

/** Server rule for customer money steps: once a customer turned extra protection on, funding and release need aal2. */
export function customerStepUpRequired(aal: Aal, hasVerifiedFactor: boolean): boolean {
  return hasVerifiedFactor && aal !== "aal2";
}

export const CUSTOMER_STEP_UP_MESSAGE =
  "Your account has extra protection on. Sign in again with your authenticator code, then try again. · حسابك محمي بالتحقق بخطوتين. سجّل الدخول مجددًا برمز تطبيق المصادقة ثم حاول مرة أخرى.";

/** Server rule: a staff guard passes only with an aal2 session. */
export function staffSessionAllowed(aal: Aal, required: boolean = STAFF_MFA_REQUIRED): boolean {
  return !required || aal === "aal2";
}

/** A 6-digit TOTP code as typed (spaces allowed). */
export function cleanTotpCode(raw: string): string | null {
  const code = raw.replace(/\s+/g, "");
  return /^\d{6}$/.test(code) ? code : null;
}

/**
 * Customer release step-up: when the platform setting `customer_mfa_release_threshold_sar` is set (default null = off),
 * a release whose SAR equivalent is above it needs an aal2 session.
 */
export function releaseNeedsMfa(amountSar: number, thresholdSar: number | null | undefined, aal: Aal): boolean {
  if (thresholdSar == null || !Number.isFinite(thresholdSar) || thresholdSar <= 0) return false;
  return amountSar > thresholdSar && aal !== "aal2";
}

export const RELEASE_MFA_MESSAGE =
  "Releases of this size need two-step verification. Turn it on under Account & verification → Extra protection, sign in with your code, then release. · المبالغ بهذا الحجم تتطلب التحقق بخطوتين. فعّله من الحساب والتحقق ← حماية إضافية، ثم سجّل الدخول بالرمز وأكمل الإفراج.";

/**
 * Factor reset (lost phone), four-eyes:
 *  - anyone may propose for someone else within their role (admins for staff, support-capable staff for customers);
 *  - a staff member may request a reset of their OWN factor (works with only two admins);
 *  - approval by an admin who is neither the proposer nor the target.
 */
export type MfaResetStep = { kind: "propose" } | { kind: "approve" } | { kind: "refuse"; message: string };

export function mfaResetStep(input: { actorId: string; targetId: string; request: { status: string; proposed_by: string } | null }): MfaResetStep {
  if (!input.request) return { kind: "propose" };
  if (input.request.status !== "proposed") return { kind: "refuse", message: "This reset request was already decided." };
  if (input.actorId === input.targetId) return { kind: "refuse", message: "You cannot approve a reset of your own two-step verification. Another admin must approve it." };
  if (input.request.proposed_by === input.actorId) return { kind: "refuse", message: "A second admin must approve this reset." };
  return { kind: "approve" };
}

/**
 * In-app text of the owner's security notice. "Sessions were ended" is said only when revoking them succeeded; otherwise
 * the owner is told that open sessions end within an hour (the access-token lifetime).
 */
export function mfaOwnerNotice(event: "requested" | "completed", sessionsEnded = false): { title: string; body: string } {
  if (event === "requested") return {
    title: "A two-step reset was requested for your account · طُلبت إعادة ضبط التحقق بخطوتين لحسابك",
    body: "Nothing changes until a second staff member confirms who you are. If you did not ask for this, contact Insight support now.",
  };
  return {
    title: "Two-step verification was removed from your account · أُزيل التحقق بخطوتين من حسابك",
    body: sessionsEnded
      ? "Two staff members approved it and your sessions were ended. If you did not ask for this, contact Insight support now."
      : "Two staff members approved it. Any session still open will end within an hour. If you did not ask for this, contact Insight support now.",
  };
}
