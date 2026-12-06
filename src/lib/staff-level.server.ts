/**
 * Writes a staff level change with its STAFF_LEVEL audit row, atomically.
 * Preferred: the service-only database function staff_set_level (migration 0042), which deletes/inserts the roles and
 * writes the audit row in one transaction. Until that migration is applied the function does not exist; then the
 * audit row is written FIRST and, if the role write fails, the previous roles are restored, so a role change can never
 * exist without its audit row.
 */
import { rolesForLevel } from "@/lib/staff-levels";

const LEVEL_ROLES = ["admin", "staff", "support", "finance", "compliance"] as const;
type LevelRole = (typeof LEVEL_ROLES)[number];

export type StaffLevelWrite = { actorId: string; userId: string; level: string; reason: string; before: string; currentRoles: string[] };

/** PostgREST "function not found" (PGRST202) or PostgreSQL undefined_function (42883). */
export function isMissingFunction(error: { code?: string | null; message?: string | null } | null | undefined) {
  if (!error) return false;
  return error.code === "PGRST202" || error.code === "42883" || /could not find the function/i.test(String(error.message ?? ""));
}

export async function writeStaffLevel(admin: any, w: StaffLevelWrite) {
  const rpc = await admin.rpc("staff_set_level", { _actor: w.actorId, _target: w.userId, _level: w.level, _reason: w.reason });
  if (!rpc.error) return;
  if (!isMissingFunction(rpc.error)) throw new Error(rpc.error.message);

  // Fallback (migration 0042 not applied yet): audit first, then the roles; restore the old roles if that fails.
  const { error: auditError } = await admin.rpc("staff_control_audit", { _actor: w.actorId, _action: "STAFF_LEVEL", _entity: "user_roles", _id: w.userId, _old: { level: w.before }, _new: { level: w.level }, _reason: w.reason });
  if (auditError) throw new Error(auditError.message);
  const replace = async (roles: string[]) => {
    const del = await admin.from("user_roles").delete().eq("user_id", w.userId).in("role", [...LEVEL_ROLES]);
    if (del.error) throw new Error(del.error.message);
    const rows = roles.filter((r): r is LevelRole => (LEVEL_ROLES as readonly string[]).includes(r)).map((role) => ({ user_id: w.userId, role }));
    if (rows.length) { const ins = await admin.from("user_roles").insert(rows); if (ins.error) throw new Error(ins.error.message); }
  };
  try {
    await replace(rolesForLevel(w.level as any));
  } catch (e) {
    try { await replace(w.currentRoles); } catch { /* reported below */ }
    throw new Error(`The staff level was not changed: ${e instanceof Error ? e.message : "role update failed"}. The audit log records the attempt.`);
  }
}
