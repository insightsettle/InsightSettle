/**
 * Independent approver rule for every two-person (four-eyes) approval: finance_records proposals and staff dispute
 * decisions. The rule is pure apart from an injected history loader, so it is unit-tested; the server loader lives in
 * approver-independence.server.ts.
 *
 * An approval is refused when:
 *  - the approver is the proposer;
 *  - the approver's current staff access is not at least 24 hours older than the proposal;
 *  - anyone in the approver's grant chain (who granted the approver in ANY period, who granted that person, … up to
 *    MAX_CHAIN_DEPTH) is the proposer; re-saving one's own level or a cycle back to the approver cannot hide a grant.
 *    Grants are read from both kinds of audit row: the `audit_roles` trigger rows (INSERT/UPDATE on user_roles,
 *    actor = auth.uid() of whoever wrote the row) and the STAFF_LEVEL rows written by setStaffRole;
 *  - the reverse: the approver appears anywhere in the PROPOSER's grant chain (the approver granted, directly or
 *    through other staff, the proposer's access in any period), walked the same way;
 *  - the proposer's access was less than 24 hours old when the proposal was created (covers every propose path);
 *  - any of that history is missing, truncated, deeper than MAX_CHAIN_DEPTH, or explains someone's access only by
 *    themselves (fail closed).
 * A role row written outside the app (no actor on its trigger row and no STAFF_LEVEL row next to it) is a platform
 * grant: it ends the chain.
 */
export const APPROVER_COOLING_OFF_MS = 24 * 60 * 60 * 1000;
export const MAX_CHAIN_DEPTH = 10;
/** A STAFF_LEVEL row written within this window after a role row was inserted names who granted that row. */
export const GRANT_MATCH_WINDOW_MS = 120_000;
const MATCH_SKEW_MS = 5_000;

/** Every role name that is part of a staff level. */
export const STAFF_ROLE_SET: ReadonlySet<string> = new Set(["admin", "super_admin", "staff", "support", "finance", "compliance"]);

/** The approver's current user_roles rows. */
export type RoleRow = { id: string; role: string; created_at: string };
/** An `audit_roles` trigger row (INSERT or UPDATE) that gave a role to the user. actor_id = auth.uid() of the writer, null for the server or SQL. */
export type RoleGrant = { role_row_id: string | null; role: string; actor_id: string | null; created_at: string };
/** A STAFF_LEVEL audit row about the user (written by setStaffRole): who set which level, and when. */
export type LevelChange = { actor_id: string | null; created_at: string; level: string | null };
/** complete = false when the loader could not read the whole history (for example more rows than it may read). */
export type UserHistory = { grants: RoleGrant[]; levels: LevelChange[]; complete: boolean };

export type IndependenceReason = "same_person" | "granted_recently" | "granted_by_proposer" | "approver_granted_proposer" | "proposer_recent" | "history_incomplete";
export type IndependenceCheck = { ok: true } | { ok: false; reason: IndependenceReason; message: string };

export const APPROVER_MESSAGES: Record<IndependenceReason, string> = {
  same_person: "Approval refused: you made this proposal. A different admin must approve it.",
  granted_by_proposer: "Approval refused: your staff access was granted, directly or through other staff, by the person who made this proposal. An admin whose access does not come from them must approve it.",
  granted_recently: "Approval refused: your staff access must be at least 24 hours older than this proposal. Another admin must approve it.",
  approver_granted_proposer: "Approval refused: you granted the staff access of the person who made this proposal, directly or through other staff. An admin who did not grant their access must approve it.",
  proposer_recent: "Approval refused: the person who made this proposal had held their staff access for less than 24 hours when they made it. It must be proposed again by someone whose access is at least 24 hours old.",
  history_incomplete: "Approval refused: the record of how the staff access of you or the proposer was granted is incomplete, so independence cannot be confirmed. Another admin must approve it.",
};

/** Message for refusing a new proposal from someone whose access is less than 24 hours old. */
export const PROPOSER_TOO_NEW = "Your staff access is less than 24 hours old. You can make proposals once it is 24 hours old.";

const time = (s: string | null | undefined) => { const t = s ? Date.parse(s) : NaN; return Number.isFinite(t) ? t : NaN; };
const refuse = (reason: IndependenceReason): IndependenceCheck => ({ ok: false, reason, message: APPROVER_MESSAGES[reason] });

/** Who granted this role row: the trigger row's actor, plus the actor of a STAFF_LEVEL row written right after it. */
export function grantersOf(grant: RoleGrant, levels: readonly LevelChange[]): string[] {
  const out = new Set<string>();
  if (grant.actor_id) out.add(grant.actor_id);
  const at = time(grant.created_at);
  for (const l of levels) {
    if (!l.actor_id || !l.level || l.level === "none") continue;
    const lt = time(l.created_at);
    if (Number.isNaN(at) || Number.isNaN(lt) || (lt >= at - MATCH_SKEW_MS && lt <= at + GRANT_MATCH_WINDOW_MS)) out.add(l.actor_id);
  }
  return [...out];
}

export async function checkApproverIndependence(input: {
  proposerId: string | null | undefined;
  approverId: string;
  proposalCreatedAt: string | null | undefined;
  currentRoles: readonly RoleRow[];
  history: (userId: string) => Promise<UserHistory>;
}): Promise<IndependenceCheck> {
  const { proposerId, approverId } = input;
  if (!proposerId) return refuse("history_incomplete");
  if (proposerId === approverId) return refuse("same_person");

  // 1. Current access must be at least 24 hours older than the proposal.
  const roles = input.currentRoles.filter((r) => STAFF_ROLE_SET.has(String(r.role)));
  if (!roles.length) return refuse("history_incomplete");
  const stamps = roles.map((r) => time(r.created_at));
  const proposalAt = time(input.proposalCreatedAt);
  if (stamps.some(Number.isNaN) || Number.isNaN(proposalAt)) return refuse("history_incomplete");
  if (proposalAt - Math.max(...stamps) < APPROVER_COOLING_OFF_MS) return refuse("granted_recently");

  // 2. The proposer's access was at least 24 hours old when the proposal was created (any propose path).
  const proposerHistory = await input.history(proposerId);
  if (!proposerHistory.complete) return refuse("history_incomplete");
  const grantedBefore = [
    ...proposerHistory.grants.filter((g) => STAFF_ROLE_SET.has(String(g.role))).map((g) => time(g.created_at)),
    ...proposerHistory.levels.filter((l) => l.level && l.level !== "none").map((l) => time(l.created_at)),
  ].map((t) => (Number.isNaN(t) ? Infinity : t)).filter((t) => t <= proposalAt + MATCH_SKEW_MS);
  if (!grantedBefore.length) return refuse("history_incomplete"); // no recorded access when they proposed
  if (proposalAt - Math.max(...grantedBefore) < APPROVER_COOLING_OFF_MS) return refuse("proposer_recent");

  // 3. Nobody in the approver's grant chain may be the proposer. The approver's WHOLE history counts (every grant they
  //    ever received, in any period), so re-saving one's own level or a cycle back to the approver cannot hide a grant.
  const own = await input.history(approverId);
  if (!own.complete) return refuse("history_incomplete");
  for (const r of roles) if (!own.grants.some((g) => g.role_row_id === r.id)) return refuse("history_incomplete"); // current role without an audit row
  const forward = await chainContains(approverId, own, proposerId, input.history);
  if (forward !== "clear") return refuse(forward === "found" ? "granted_by_proposer" : "history_incomplete");

  // 4. The reverse: the approver must not appear anywhere in the proposer's grant chain (an admin promoting a
  //    controlled account that then proposes). Same full-history walk, own visited set, same caps, fail closed.
  const reverse = await chainContains(proposerId, proposerHistory, approverId, input.history);
  if (reverse !== "clear") return refuse(reverse === "found" ? "approver_granted_proposer" : "history_incomplete");
  return { ok: true };
}

/**
 * Walks `start`'s grant chain: every grant `start` ever received (any period), then, for each granter, every grant they
 * had received by the time they granted, up to MAX_CHAIN_DEPTH. "found" when `target` granted anything on the way;
 * "incomplete" for missing/truncated/too-deep history or access explained only by self-grants (fail closed).
 */
export async function chainContains(start: string, startHistory: UserHistory, target: string, history: (userId: string) => Promise<UserHistory>): Promise<"found" | "clear" | "incomplete"> {
  const queue: { user: string; at: number; depth: number }[] = [{ user: start, at: Infinity, depth: 0 }];
  const seen = new Map<string, number>();
  while (queue.length) {
    const item = queue.shift()!;
    if ((seen.get(item.user) ?? -Infinity) >= item.at) continue; // visited (cycles end here)
    seen.set(item.user, item.at);
    if (item.depth > MAX_CHAIN_DEPTH || Number.isNaN(item.at)) return "incomplete";
    const h = item.user === start ? startHistory : await history(item.user);
    if (!h.complete) return "incomplete";
    // Every staff grant this person had received by the time they granted (the starting person: all of them).
    const grants = h.grants.filter((g) => STAFF_ROLE_SET.has(String(g.role)) && !(time(g.created_at) > item.at + MATCH_SKEW_MS));
    let rooted = false;
    for (const g of grants) {
      const by = grantersOf(g, h.levels);
      // A platform grant (no actor) or one by somebody else explains the access; a self-grant alone does not.
      if (!by.length || by.some((a) => a !== item.user)) rooted = true;
      for (const a of by) {
        if (a === target) return "found";
        if (a !== item.user) queue.push({ user: a, at: time(g.created_at), depth: item.depth + 1 });
      }
    }
    if (!rooted) return "incomplete";
  }
  return "clear";
}
