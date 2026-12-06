/**
 * Server loader for the independent-approver rule. Reads, with the service client and after the staff guard:
 *  - the approver's user_roles rows (created_at = when each role row was written);
 *  - for every user in the grant chain, all `audit_roles` trigger rows that gave them a role (action INSERT/UPDATE,
 *    user_id = actor) and all STAFF_LEVEL rows about them (written by setStaffRole).
 * Reads page by page; a history longer than HISTORY_ROW_CAP is reported incomplete, so the check fails closed.
 */
import { APPROVER_COOLING_OFF_MS, PROPOSER_TOO_NEW, STAFF_ROLE_SET, checkApproverIndependence, type LevelChange, type RoleGrant, type RoleRow, type UserHistory } from "./approver-independence";

export const HISTORY_ROW_CAP = 5000;
const PAGE = 1000;

async function readAll(query: (from: number, to: number) => PromiseLike<{ data: any[] | null; error: { message: string } | null }>) {
  const rows: any[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await query(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if ((data?.length ?? 0) < PAGE) return { rows, complete: true };
    if (rows.length >= HISTORY_ROW_CAP) return { rows, complete: false };
  }
}

export function historyLoader(admin: any) {
  const cache = new Map<string, Promise<UserHistory>>();
  const load = async (userId: string): Promise<UserHistory> => {
    const [grants, levels] = await Promise.all([
      readAll((a, b) => admin.from("audit_logs").select("id, user_id, created_at, new_value").eq("entity", "user_roles").in("action", ["INSERT", "UPDATE"])
        .eq("new_value->>user_id", userId).order("created_at", { ascending: true }).order("id", { ascending: true }).range(a, b)),
      readAll((a, b) => admin.from("audit_logs").select("id, user_id, created_at, new_value").eq("action", "STAFF_LEVEL").eq("entity", "user_roles")
        .eq("entity_id", userId).order("created_at", { ascending: true }).order("id", { ascending: true }).range(a, b)),
    ]);
    return {
      complete: grants.complete && levels.complete,
      grants: grants.rows.map((g): RoleGrant => ({
        role_row_id: typeof g.new_value?.id === "string" ? g.new_value.id : null, role: String(g.new_value?.role ?? ""),
        actor_id: g.user_id ?? null, created_at: String(g.created_at),
      })),
      levels: levels.rows.map((l): LevelChange => ({
        actor_id: l.user_id ?? null, created_at: String(l.created_at), level: typeof l.new_value?.level === "string" ? l.new_value.level : null,
      })),
    };
  };
  return (userId: string) => { let p = cache.get(userId); if (!p) { p = load(userId); cache.set(userId, p); } return p; };
}

export async function assertIndependentApprover(admin: any, proposerId: string | null | undefined, approverId: string, proposalCreatedAt: string | null | undefined) {
  const roles = await admin.from("user_roles").select("id, role, created_at").eq("user_id", approverId);
  if (roles.error) throw new Error(roles.error.message);
  const check = await checkApproverIndependence({
    proposerId, approverId, proposalCreatedAt, currentRoles: (roles.data ?? []) as RoleRow[], history: historyLoader(admin),
  });
  if (!check.ok) throw new Error(check.message);
}

/**
 * Early, clear refusal at propose time: someone whose current staff access is less than 24 hours old cannot propose.
 * (The approval-time check enforces the same rule from the proposal's own created_at for every propose path.)
 */
export async function assertEstablishedProposer(admin: any, proposerId: string, now = Date.now()) {
  const { data, error } = await admin.from("user_roles").select("role, created_at").eq("user_id", proposerId);
  if (error) throw new Error(error.message);
  const stamps = ((data ?? []) as { role: string; created_at: string }[]).filter((r) => STAFF_ROLE_SET.has(String(r.role))).map((r) => Date.parse(r.created_at));
  if (!stamps.length || stamps.some((t) => !Number.isFinite(t)) || now - Math.max(...stamps) < APPROVER_COOLING_OFF_MS) throw new Error(PROPOSER_TOO_NEW);
}
