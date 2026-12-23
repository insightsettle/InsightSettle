/**
 * Staff two-step verification status and the recovery path for a lost authenticator: an admin proposes a reset with a
 * reason, an independent admin approves (assertIndependentApprover + database four-eyes check), then the server removes
 * the factor through the Auth admin API. Every step is audited. The staff member enrols again at next sign-in.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { mfaResetStep } from "./mfa";

const uuid = z.string().uuid();
const MISSING = /relation .*mfa_reset_requests.* does not exist|Could not find the table|mfa_reset_(propose|decide)/i;
const NOT_INSTALLED = "Two-step resets need database migration 0050 (not applied yet). · تتطلب إعادة الضبط تطبيق ترحيل قاعدة البيانات 0050.";

async function admin(context: any) {
  const { requireStaffAccess } = await import("./staff-auth.server");
  return (await requireStaffAccess(context, "admin")) as any;
}
function check<T extends { error: any; data?: any }>(r: T, missingOk = false) {
  if (r.error) {
    if (MISSING.test(String(r.error.message ?? ""))) { if (missingOk) return null; throw new Error(NOT_INSTALLED); }
    throw new Error(String(r.error.message ?? "Request failed"));
  }
  return r.data;
}

export type StaffSecurityRow = { userId: string; name: string; roles: string[]; factors: number; verifiedFactors: number; lookupFailed: boolean };
export type MfaResetRow = { id: string; target_user_id: string; proposed_by: string; reason: string; status: string; decided_by: string | null; decided_at: string | null; decision_note: string | null; completed_at: string | null; factors_removed: number | null; created_at: string };

export const listStaffSecurity = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const db = await admin(context);
    const roles = check(await db.from("user_roles").select("user_id, role").in("role", ["admin", "super_admin", "staff", "support", "finance", "compliance"])) as { user_id: string; role: string }[];
    const ids = [...new Set(roles.filter((r) => ["admin", "super_admin", "staff"].includes(r.role)).map((r) => r.user_id))].slice(0, 200);
    const profiles = ids.length ? (check(await db.from("profiles").select("id, full_name").in("id", ids)) as { id: string; full_name: string | null }[]) : [];
    const staff: StaffSecurityRow[] = [];
    for (const id of ids) {
      let factors = 0, verified = 0, lookupFailed = false;
      try {
        const { data, error } = await db.auth.admin.mfa.listFactors({ userId: id });
        if (error) lookupFailed = true;
        const list = (data?.factors ?? []) as { status: string; factor_type: string }[];
        factors = list.length; verified = list.filter((f) => f.status === "verified").length;
      } catch { lookupFailed = true; }
      staff.push({ userId: id, name: profiles.find((p) => p.id === id)?.full_name?.trim() || "Staff member", roles: roles.filter((r) => r.user_id === id).map((r) => r.role), factors, verifiedFactors: verified, lookupFailed });
    }
    const requests = (check(await db.from("mfa_reset_requests").select("*").order("created_at", { ascending: false }).limit(100), true) ?? null) as MfaResetRow[] | null;
    return { staff, requests: requests ?? [], installed: requests !== null, actorId: context.userId as string };
  });

export const proposeMfaReset = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ targetUserId: uuid, reason: z.string().trim().min(10).max(1000) }).parse(i))
  .handler(async ({ context, data }) => {
    const db = await admin(context);
    const step = mfaResetStep({ actorId: context.userId, targetId: data.targetUserId, request: null });
    if (step.kind === "refuse") throw new Error(step.message);
    const { assertEstablishedProposer } = await import("./approver-independence.server");
    await assertEstablishedProposer(db, context.userId);
    const id = check(await db.rpc("mfa_reset_propose", { _actor: context.userId, _target: data.targetUserId, _reason: data.reason }));
    return { id: String(id) };
  });

/** Removes every authenticator factor of the target and marks the approved request completed (idempotent, retryable). */
async function completeReset(db: any, actorId: string, request: MfaResetRow) {
  const { data, error } = await db.auth.admin.mfa.listFactors({ userId: request.target_user_id });
  if (error) throw new Error(`Factor lookup failed: ${error.message}. The reset stays approved; retry it.`);
  let removed = 0;
  for (const f of (data?.factors ?? []) as { id: string }[]) {
    const del = await db.auth.admin.mfa.deleteFactor({ userId: request.target_user_id, id: f.id });
    if (del.error) throw new Error(`Factor removal failed: ${del.error.message}. The reset stays approved; retry it.`);
    removed += 1;
  }
  const now = new Date().toISOString();
  check(await db.from("mfa_reset_requests").update({ completed_at: now, factors_removed: removed, updated_at: now }).eq("id", request.id).eq("status", "approved"));
  check(await db.from("audit_logs").insert({ user_id: actorId, action: "MFA_RESET_COMPLETED", entity: "mfa_reset_requests", entity_id: request.id, new_value: { target: request.target_user_id, factors_removed: removed }, created_at: now }));
  return removed;
}

export const decideMfaReset = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ requestId: uuid, approve: z.boolean(), note: z.string().trim().min(3).max(1000) }).parse(i))
  .handler(async ({ context, data }) => {
    const db = await admin(context);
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
    if (!data.approve) return { status: "rejected" as const, removed: 0 };
    const removed = await completeReset(db, context.userId, { ...request, status: "approved" });
    return { status: "approved" as const, removed };
  });

export const retryMfaReset = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ requestId: uuid }).parse(i))
  .handler(async ({ context, data }) => {
    const db = await admin(context);
    const request = check(await db.from("mfa_reset_requests").select("*").eq("id", data.requestId).maybeSingle()) as MfaResetRow | null;
    if (!request || request.status !== "approved" || request.completed_at) throw new Error("Only an approved, unfinished reset can be retried.");
    if (request.target_user_id === context.userId) throw new Error("You cannot finish your own reset.");
    return { removed: await completeReset(db, context.userId, request) };
  });
