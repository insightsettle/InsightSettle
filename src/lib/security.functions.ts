/**
 * Two-step verification status and the recovery path for a lost authenticator (staff and customers), four-eyes:
 *  - a staff member may request a reset of their OWN factor from the two-step screen (aal1 on purpose: they lost it);
 *  - an admin proposes a reset for another staff member; support-capable staff propose one for a customer;
 *  - an admin who is neither the proposer nor the target approves (assertIndependentApprover + database check);
 *  - the server removes the factors (Auth admin API) and revokes the target's sessions. Every step is audited.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { mfaResetStep } from "./mfa";

const uuid = z.string().uuid();
// Only "this does not exist" errors mean the migration is missing; a permission error (e.g. on auth.sessions) is not.
const MISSING = /relation "?(public\.)?mfa_reset_requests"? does not exist|Could not find the (table 'public\.mfa_reset_requests'|function public\.(mfa_reset_(propose|decide)|revoke_user_sessions))/i;
const NOT_INSTALLED = "Two-step resets need database migration 0050 (not applied yet). · تتطلب إعادة الضبط تطبيق ترحيل قاعدة البيانات 0050.";

async function staff(context: any, capability: "support" | "admin") {
  const { requireStaffAccess } = await import("./staff-auth.server");
  return (await requireStaffAccess(context, capability)) as any;
}
/** True only for "missing migration" errors (exported for tests). */
export function isMissingResetMigration(message: string): boolean {
  return MISSING.test(message);
}
function check<T extends { error: any; data?: any }>(r: T, missingOk = false) {
  if (r.error) {
    if (MISSING.test(String(r.error.message ?? ""))) { if (missingOk) return null; throw new Error(NOT_INSTALLED); }
    throw new Error(String(r.error.message ?? "Request failed"));
  }
  return r.data;
}

export type StaffSecurityRow = { userId: string; name: string; roles: string[]; factors: number; verifiedFactors: number; lookupFailed: boolean };
export type MfaResetRow = { id: string; target_user_id: string; target_kind: string; proposed_by: string; reason: string; status: string; decided_by: string | null; decided_at: string | null; decision_note: string | null; completed_at: string | null; factors_removed: number | null; sessions_revoked_at?: string | null; sessions_error?: string | null; created_at: string };

/** Tells the account owner (in-app, and by email when the email service is configured). Never throws. */
async function notifyOwner(db: any, userId: string, event: "requested" | "completed") {
  try {
    const notify = await import("./notify.server");
    await notify.notifyUsers(db, {
      title: event === "completed" ? "Two-step verification was removed from your account · أُزيل التحقق بخطوتين من حسابك" : "A two-step reset was requested for your account · طُلبت إعادة ضبط التحقق بخطوتين لحسابك",
      body: event === "completed" ? "Two staff members approved it and your sessions were ended. If you did not ask for this, contact Insight support now." : "Nothing changes until a second staff member confirms who you are. If you did not ask for this, contact Insight support now.",
      kind: "system", recipients: [userId],
    });
    const { data } = await db.auth.admin.getUserById(userId);
    const email = data?.user?.email as string | undefined;
    if (email && process.env["LOVABLE_API_KEY"]) {
      const { sendTemplateEmail } = await import("./email-templates/send-email");
      await sendTemplateEmail("security-notice", email, { templateData: { event }, idempotencyKey: `security-notice-${userId}-${event}-${Math.floor(Date.now() / 600_000)}` });
    }
  } catch (e) {
    console.warn("security notice not sent", e instanceof Error ? e.message : "error");
  }
}

export const listStaffSecurity = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const db = await staff(context, "support");
    const { staffLevelFor } = await import("./staff-auth.server");
    const isAdmin = (await staffLevelFor(context)) === "admin";
    const roles = check(await db.from("user_roles").select("user_id, role").in("role", ["admin", "super_admin", "staff", "support", "finance", "compliance"])) as { user_id: string; role: string }[];
    const ids = isAdmin ? [...new Set(roles.filter((r) => ["admin", "super_admin", "staff"].includes(r.role)).map((r) => r.user_id))].slice(0, 200) : [];
    const requests = (check(await db.from("mfa_reset_requests").select("*").order("created_at", { ascending: false }).limit(100), true) ?? null) as MfaResetRow[] | null;
    const nameIds = [...new Set([...ids, ...(requests ?? []).flatMap((r) => [r.target_user_id, r.proposed_by, r.decided_by].filter((x): x is string => !!x))])];
    const profiles = nameIds.length ? (check(await db.from("profiles").select("id, full_name").in("id", nameIds)) as { id: string; full_name: string | null }[]) : [];
    const name = (id: string) => profiles.find((p) => p.id === id)?.full_name?.trim() || id.slice(0, 8);
    const staffRows: StaffSecurityRow[] = [];
    for (const id of ids) {
      let factors = 0, verified = 0, lookupFailed = false;
      try {
        const { data, error } = await db.auth.admin.mfa.listFactors({ userId: id });
        if (error) lookupFailed = true;
        const list = (data?.factors ?? []) as { status: string }[];
        factors = list.length; verified = list.filter((f) => f.status === "verified").length;
      } catch { lookupFailed = true; }
      staffRows.push({ userId: id, name: name(id), roles: roles.filter((r) => r.user_id === id).map((r) => r.role), factors, verifiedFactors: verified, lookupFailed });
    }
    return { staff: staffRows, requests: requests ?? [], names: Object.fromEntries(nameIds.map((id) => [id, name(id)])), installed: requests !== null, isAdmin, actorId: context.userId as string };
  });

async function userIdByEmail(db: any, email: string): Promise<string | null> {
  const wanted = email.trim().toLowerCase();
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error(error.message);
    const hit = (data?.users ?? []).find((u: any) => String(u.email ?? "").toLowerCase() === wanted);
    if (hit) return hit.id as string;
    if ((data?.users ?? []).length < 1000) return null;
  }
  return null;
}

/** Admin for a staff target, support-capable staff for a customer target (the database checks the role again). */
export const proposeMfaReset = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ targetUserId: uuid.optional(), targetEmail: z.string().email().max(320).optional(), reason: z.string().trim().min(10).max(1000) })
    .refine((x) => !!x.targetUserId !== !!x.targetEmail, "Give the person's user id or email.").parse(i))
  .handler(async ({ context, data }) => {
    const db = await staff(context, "support");
    const target = data.targetUserId ?? (await userIdByEmail(db, data.targetEmail!));
    if (!target) throw new Error("No account with that email.");
    const { assertEstablishedProposer } = await import("./approver-independence.server");
    await assertEstablishedProposer(db, context.userId);
    const id = check(await db.rpc("mfa_reset_propose", { _actor: context.userId, _target: target, _reason: data.reason }));
    await notifyOwner(db, target, "requested");
    return { id: String(id) };
  });

/**
 * A staff member who lost their authenticator asks for a reset of their own factor. Allowed with a password-only (aal1)
 * session on purpose; nothing changes until a different admin approves after confirming the person out of band.
 */
export const requestOwnMfaReset = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ reason: z.string().trim().min(10).max(1000) }).parse(i))
  .handler(async ({ context, data }) => {
    const { isStaffUser } = await import("./staff-auth.server");
    if (!(await isStaffUser(context))) throw new Error("Forbidden");
    const [{ supabaseAdmin }, notify] = await Promise.all([import("@/integrations/supabase/client.server"), import("./notify.server")]);
    const db = supabaseAdmin as any;
    const id = check(await db.rpc("mfa_reset_propose", { _actor: context.userId, _target: context.userId, _reason: data.reason }));
    await notify.notifyUsers(db, { title: "Two-step reset requested", body: "A staff member asked for a reset of their own authenticator. Confirm the person by phone or video before approving (Console → Security).", kind: "system", recipients: await notify.staffUserIds(db), excludeUserId: context.userId }).catch(() => undefined);
    // The account owner is told too (someone with only the password could have sent this).
    await notifyOwner(db, context.userId, "requested");
    return { id: String(id) };
  });

/** Revokes the target's sessions; a failure is recorded (approved, sessions not revoked) and can be retried. */
async function revokeSessions(db: any, request: MfaResetRow) {
  const r = await db.rpc("revoke_user_sessions", { _user: request.target_user_id });
  const now = new Date().toISOString();
  if (r.error) {
    check(await db.from("mfa_reset_requests").update({ sessions_error: String(r.error.message ?? "error").slice(0, 300), updated_at: now }).eq("id", request.id));
    return { revoked: false as const, count: 0 };
  }
  check(await db.from("mfa_reset_requests").update({ sessions_revoked_at: now, sessions_error: null, updated_at: now }).eq("id", request.id));
  return { revoked: true as const, count: Number(r.data ?? 0) };
}

/** Removes every authenticator factor of the target, revokes their sessions and marks the request completed (retryable). */
async function completeReset(db: any, actorId: string, request: MfaResetRow) {
  let removed = request.factors_removed ?? 0;
  if (!request.completed_at) {
    const { data, error } = await db.auth.admin.mfa.listFactors({ userId: request.target_user_id });
    if (error) throw new Error(`Factor lookup failed: ${error.message}. The reset stays approved; retry it.`);
    removed = 0;
    for (const f of (data?.factors ?? []) as { id: string }[]) {
      const del = await db.auth.admin.mfa.deleteFactor({ userId: request.target_user_id, id: f.id });
      if (del.error) throw new Error(`Factor removal failed: ${del.error.message}. The reset stays approved; retry it.`);
      removed += 1;
    }
    const now = new Date().toISOString();
    check(await db.from("mfa_reset_requests").update({ completed_at: now, factors_removed: removed, updated_at: now }).eq("id", request.id).eq("status", "approved"));
  }
  // End the target's sessions so an attacker holding one cannot continue (access tokens expire within the JWT lifetime).
  const sessions = await revokeSessions(db, request);
  check(await db.from("audit_logs").insert({ user_id: actorId, action: "MFA_RESET_COMPLETED", entity: "mfa_reset_requests", entity_id: request.id, new_value: { target: request.target_user_id, factors_removed: removed, sessions_revoked: sessions.revoked, sessions: sessions.count }, created_at: new Date().toISOString() }));
  if (!request.completed_at) await notifyOwner(db, request.target_user_id, "completed");
  return { removed, sessionsRevoked: sessions.revoked };
}

export const decideMfaReset = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ requestId: uuid, approve: z.boolean(), note: z.string().trim().min(3).max(1000) }).parse(i))
  .handler(async ({ context, data }) => {
    const db = await staff(context, "admin");
    const request = check(await db.from("mfa_reset_requests").select("*").eq("id", data.requestId).maybeSingle()) as MfaResetRow | null;
    if (!request) throw new Error("Reset request not found.");
    if (data.approve) {
      const step = mfaResetStep({ actorId: context.userId, targetId: request.target_user_id, request });
      if (step.kind === "refuse") throw new Error(step.message);
      // Same independence rule as every other four-eyes approval (24 h, grant chains, fails closed).
      const { assertIndependentApprover } = await import("./approver-independence.server");
      await assertIndependentApprover(db, request.proposed_by, context.userId, request.created_at);
    }
    check(await db.rpc("mfa_reset_decide", { _actor: context.userId, _request: request.id, _approve: data.approve, _note: data.note }));
    if (!data.approve) return { status: "rejected" as const, removed: 0, sessionsRevoked: false };
    const done = await completeReset(db, context.userId, { ...request, status: "approved" });
    return { status: "approved" as const, ...done };
  });

export const retryMfaReset = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ requestId: uuid }).parse(i))
  .handler(async ({ context, data }) => {
    const db = await staff(context, "admin");
    const request = check(await db.from("mfa_reset_requests").select("*").eq("id", data.requestId).maybeSingle()) as MfaResetRow | null;
    if (!request || request.status !== "approved" || (request.completed_at && request.sessions_revoked_at)) throw new Error("Only an approved, unfinished reset can be retried.");
    if (request.target_user_id === context.userId) throw new Error("You cannot finish your own reset.");
    return await completeReset(db, context.userId, request);
  });
