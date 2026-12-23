/**
 * Session lifetime policy (security review F-07). Browser-safe and pure.
 * - Inactivity: the app signs out after 15 minutes without activity for staff and 30 minutes for members.
 * - Absolute lifetime: staff must sign in again after 12 hours, members after 7 days, counted from the time of the last
 *   authentication (the newest `amr` timestamp in the access token, which token refreshes do not change).
 * The server enforces the staff absolute lifetime and the staff inactivity limit (per session id, sec_staff_session_touch)
 * on every staff server call; a staff token without a sign-in time or session id is refused. The Supabase Auth "Time-box user sessions"
 * and "Inactivity timeout" settings (see STATUS.md) enforce the limits on refresh tokens themselves.
 */
export const SESSION_LIMITS = {
  staff: { idleMinutes: 15, absoluteHours: 12 },
  member: { idleMinutes: 30, absoluteHours: 24 * 7 },
} as const;

export type SessionKind = keyof typeof SESSION_LIMITS;

/** Newest authentication time (seconds) from the `amr` claim, or null when the token has none. */
export function authTimeFromClaims(claims: { amr?: unknown } | null | undefined): number | null {
  const amr = Array.isArray(claims?.amr) ? (claims!.amr as { timestamp?: unknown }[]) : [];
  const times = amr.map((a) => Number(a?.timestamp)).filter((t) => Number.isFinite(t) && t > 0);
  return times.length ? Math.max(...times) : null;
}

/**
 * True when the session is older than the absolute lifetime for its kind. An unknown authentication time counts as
 * expired for staff (fail closed) and as not expired for members.
 */
export function sessionTooOld(claims: { amr?: unknown } | null | undefined, kind: SessionKind, nowMs = Date.now()) {
  const t = authTimeFromClaims(claims);
  if (t === null) return kind === "staff";
  return nowMs - t * 1000 > SESSION_LIMITS[kind].absoluteHours * 3_600_000;
}

/**
 * Last activity to judge inactivity by: the stored activity time, but never earlier than the current sign-in (a fresh
 * sign-in after a long absence is not idle).
 */
export function effectiveLastActivity(storedMs: number | null, authTimeSeconds: number | null): number | null {
  const signIn = authTimeSeconds ? authTimeSeconds * 1000 : null;
  if (storedMs && signIn) return Math.max(storedMs, signIn);
  return storedMs ?? signIn;
}

/** True when the last recorded activity is older than the inactivity limit. */
export function idleTooLong(lastActivityMs: number | null, kind: SessionKind, nowMs = Date.now()) {
  if (!lastActivityMs) return false;
  return nowMs - lastActivityMs > SESSION_LIMITS[kind].idleMinutes * 60_000;
}

/** Decodes the payload of a JWT without verifying it (display/timeout use only; the server verifies tokens). */
export function decodeJwtPayload(token: string | null | undefined): Record<string, unknown> | null {
  const part = token?.split(".")[1];
  if (!part) return null;
  try {
    const json = atob(part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "="));
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export const STAFF_SESSION_EXPIRED = "Your staff session has expired. Please sign in again.";
