/**
 * Single staff authorisation check used by every staff-only server function.
 * Reads need any staff level; writes name the capability they need (support, finance or admin).
 * Every staff function also needs a two-step verified session (JWT aal = aal2): see src/lib/mfa.ts.
 */
import { aalFromClaims, MFA_REQUIRED_MESSAGE, staffMfaRequiredFromEnv, staffSessionAllowed } from "@/lib/mfa";
import { CAPABILITY_DENIED, levelAllows, levelFromRoles, STAFF_ROLE_NAMES, type StaffCapability, type StaffLevel } from "@/lib/staff-levels";


export const STAFF_ROLES = ["admin", "staff"] as const;

type StaffCtx = { supabase: any; userId: string; claims?: any };

/** Staff two-step requirement; only the break-glass secret STAFF_MFA_REQUIRED=off turns it off. */
export function staffMfaRequired(): boolean {
  const required = staffMfaRequiredFromEnv(process.env["STAFF_MFA_REQUIRED"]);
  if (!required) console.warn("BREAK-GLASS: STAFF_MFA_REQUIRED=off, staff two-step is not enforced by server functions");
  return required;
}

/**
 * True when the signed-in user holds a staff role. Role only: the console uses it to decide whether to show the
 * two-step enrolment screen. Never use it alone to authorise staff data access; use requireStaffAccess or isStaffWithMfa.
 */
export async function isStaffUser(ctx: StaffCtx): Promise<boolean> {
  for (const role of STAFF_ROLES) {
    const { data, error } = await ctx.supabase.rpc("has_role", { _user_id: ctx.userId, _role: role });
    if (error) throw error;
    if (data === true) return true;
  }
  return false;
}

/** Staff role AND a two-step verified (aal2) session. For staff read paths that do not need the privileged client. */
export async function isStaffWithMfa(ctx: StaffCtx): Promise<boolean> {
  if (!staffSessionAllowed(aalFromClaims(ctx.claims), staffMfaRequired())) return false;
  if (!(await isStaffUser(ctx))) return false;
  // F-07: the same session age and inactivity limits as requireStaffAccess.
  try {
    const { assertStaffSessionFresh } = await import("@/lib/staff-session.server");
    await assertStaffSessionFresh(ctx.claims);
  } catch {
    return false;
  }
  return true;
}

/** The caller's staff level, or null when not staff. */
export async function staffLevelFor(ctx: StaffCtx): Promise<StaffLevel | null> {
  const roles: string[] = [];
  for (const role of STAFF_ROLE_NAMES) {
    const { data, error } = await ctx.supabase.rpc("has_role", { _user_id: ctx.userId, _role: role });
    if (error) throw error;
    if (data === true) roles.push(role);
  }
  return levelFromRoles(roles);
}

/** Throws unless the caller is staff with the capability and an aal2 session. Returns the privileged client for staff work. */
export async function requireStaffAccess(ctx: StaffCtx, capability: StaffCapability = "read") {
  if (!(await isStaffUser(ctx))) throw new Error("Forbidden");
  // SEC-1: staff work needs two-step verification. Checked on the server from the verified JWT, never from the browser.
  if (!staffSessionAllowed(aalFromClaims(ctx.claims), staffMfaRequired())) throw new Error(MFA_REQUIRED_MESSAGE);
  // F-07: staff sessions have an absolute lifetime (12 h from the last sign-in) and a server-side inactivity limit
  // (15 min, per session id), checked on every staff call; a token without sign-in time or session id is refused.
  const { assertStaffSessionFresh } = await import("@/lib/staff-session.server");
  await assertStaffSessionFresh(ctx.claims);
  if (capability !== "read") {
    const level = await staffLevelFor(ctx);
    if (!levelAllows(level, capability)) throw new Error(CAPABILITY_DENIED[capability]);
  }
  // F-08: staff writes carry the staff member's id (and request IP / user agent) into the audit trail.
  const { actorAdminClient } = await import("@/lib/audit-actor.server");
  return actorAdminClient(ctx.userId);
}
