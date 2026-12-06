/**
 * Server loader for the independent-approver rule. Reads the approver's role rows (user_roles.created_at = when the
 * role was granted) and the STAFF_LEVEL audit entries written by setStaffRole (audit_logs.user_id = who granted it).
 * Uses the service client; call it only after the staff guard.
 */
import { checkApproverIndependence, type GrantEntry, type RoleRow } from "./approver-independence";

export async function assertIndependentApprover(admin: any, proposerId: string | null | undefined, approverId: string) {
  const [roles, grants] = await Promise.all([
    admin.from("user_roles").select("role, created_at").eq("user_id", approverId),
    admin.from("audit_logs").select("user_id, created_at, new_value").eq("action", "STAFF_LEVEL").eq("entity", "user_roles")
      .eq("entity_id", approverId).order("created_at", { ascending: false }).limit(200),
  ]);
  if (roles.error) throw new Error(roles.error.message);
  if (grants.error) throw new Error(grants.error.message);
  const check = checkApproverIndependence({
    proposerId,
    approverId,
    roles: (roles.data ?? []) as RoleRow[],
    grants: ((grants.data ?? []) as any[]).map((g): GrantEntry => ({
      actor_id: g.user_id ?? null, created_at: String(g.created_at), level: typeof g.new_value?.level === "string" ? g.new_value.level : null,
    })),
  });
  if (!check.ok) throw new Error(check.message);
}
