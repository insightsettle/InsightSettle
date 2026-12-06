/**
 * Independent approver rule for every two-person (four-eyes) approval: finance_records proposals and staff dispute
 * decisions. Pure, so it is unit-tested; the server loader below reads the role and grant history.
 *
 * An approval is refused when:
 *  - the approver is the proposer (existing rule), or
 *  - the approver's current admin/staff access was granted by the proposer, or
 *  - the approver's admin/staff access was granted less than 24 hours before the approval.
 * This stops one admin promoting a second account, approving their own proposal with it, and removing the role again.
 */
export const APPROVER_COOLING_OFF_MS = 24 * 60 * 60 * 1000;

/** user_roles rows of the approver (role + when the row was created). */
export type RoleRow = { role: string; created_at: string };
/** STAFF_LEVEL audit entries for the approver: who changed their level, when, and to what. */
export type GrantEntry = { actor_id: string | null; created_at: string; level: string | null };

export type IndependenceCheck =
  | { ok: true }
  | { ok: false; reason: "same_person" | "granted_by_proposer" | "granted_recently"; message: string; grantedAt?: string };

const GRANTING_ROLES = new Set(["admin", "super_admin", "staff"]);

export const APPROVER_MESSAGES = {
  same_person: "Approval refused: you made this proposal. A different admin must approve it.",
  granted_by_proposer: "Approval refused: your staff access was granted by the person who made this proposal. An admin whose access was not granted by them must approve it.",
  granted_recently: "Approval refused: your staff access was granted less than 24 hours ago. Another admin must approve it, or try again once your access is 24 hours old.",
} as const;

const time = (s: string) => { const t = Date.parse(s); return Number.isFinite(t) ? t : NaN; };

export function checkApproverIndependence(input: {
  proposerId: string | null | undefined;
  approverId: string;
  roles: readonly RoleRow[];
  grants: readonly GrantEntry[];
  now?: number;
}): IndependenceCheck {
  const now = input.now ?? Date.now();
  if (input.proposerId && input.proposerId === input.approverId)
    return { ok: false, reason: "same_person", message: APPROVER_MESSAGES.same_person };

  // Current access period: newest grant first, stop at the last removal ("none"); earlier grants no longer count.
  const grants = [...input.grants].sort((a, b) => time(b.created_at) - time(a.created_at));
  const current: GrantEntry[] = [];
  for (const g of grants) { if (g.level === "none") break; current.push(g); }
  if (input.proposerId && current.some((g) => g.actor_id === input.proposerId))
    return { ok: false, reason: "granted_by_proposer", message: APPROVER_MESSAGES.granted_by_proposer };

  // When was access last granted? The newest admin/staff role row or level change, whichever is later.
  // A timestamp that cannot be read counts as "just now" (fail closed).
  const stamps = [
    ...input.roles.filter((r) => GRANTING_ROLES.has(String(r.role))).map((r) => time(r.created_at)),
    ...current.map((g) => time(g.created_at)),
  ].map((t) => (Number.isNaN(t) ? now : t));
  if (stamps.length) {
    const grantedAt = Math.max(...stamps);
    if (now - grantedAt < APPROVER_COOLING_OFF_MS)
      return { ok: false, reason: "granted_recently", message: APPROVER_MESSAGES.granted_recently, grantedAt: new Date(grantedAt).toISOString() };
  }
  return { ok: true };
}
