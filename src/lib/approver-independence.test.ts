import { describe, expect, it } from "vitest";
import { APPROVER_MESSAGES, MAX_CHAIN_DEPTH, PROPOSER_TOO_NEW, checkApproverIndependence, type LevelChange, type RoleGrant, type RoleRow, type UserHistory } from "./approver-independence";
import { HISTORY_ROW_CAP, assertEstablishedProposer, assertIndependentApprover } from "./approver-independence.server";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"; // proposer
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const F = "ffffffff-ffff-4fff-8fff-ffffffffffff"; // founder admin, granted outside the app
const H = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"; // an account the approver controls
const NOW = Date.parse("2026-12-06T12:00:00Z");
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

/**
 * A tiny audit model: each grant writes a user_roles row, its `audit_roles` trigger row (actor = auth.uid(): null when
 * the server's setStaffRole or SQL writes it, the admin when written from the browser), and, through setStaffRole,
 * a STAFF_LEVEL row by the acting admin a few milliseconds later.
 */
function world() {
  const roles = new Map<string, RoleRow[]>();
  const grants = new Map<string, RoleGrant[]>();
  const levels = new Map<string, LevelChange[]>();
  const incomplete = new Set<string>();
  let n = 0;
  const put = (user: string, role: string, at: string, triggerActor: string | null) => {
    const id = `row-${++n}`;
    roles.set(user, [...(roles.get(user) ?? []), { id, role, created_at: at }]);
    grants.set(user, [...(grants.get(user) ?? []), { role_row_id: id, role, actor_id: triggerActor, created_at: at }]);
  };
  const w = {
    /** Outside the app (seed / SQL): no actor anywhere. */
    platform(user: string, hours: number) { put(user, "admin", ago(hours), null); put(user, "staff", ago(hours), null); return w; },
    /** setStaffRole on the server: trigger rows without actor, then a STAFF_LEVEL row by the acting admin. */
    setLevel(actor: string, user: string, level: "admin" | "none", hours: number) {
      roles.set(user, []);
      if (level === "admin") { put(user, "admin", ago(hours), null); put(user, "staff", ago(hours), null); }
      levels.set(user, [...(levels.get(user) ?? []), { actor_id: actor, created_at: new Date(Date.parse(ago(hours)) + 40).toISOString(), level }]);
      return w;
    },
    /** A direct browser INSERT on user_roles (allowed by the old policy): trigger row with the actor, no STAFF_LEVEL row. */
    directInsert(actor: string, user: string, hours: number) { put(user, "admin", ago(hours), actor); return w; },
    truncate(user: string) { incomplete.add(user); return w; },
    async check(approver: string, proposalHoursAgo = 1) {
      return checkApproverIndependence({
        proposerId: A, approverId: approver, proposalCreatedAt: ago(proposalHoursAgo), currentRoles: roles.get(approver) ?? [],
        history: async (u): Promise<UserHistory> => ({ grants: grants.get(u) ?? [], levels: levels.get(u) ?? [], complete: !incomplete.has(u) }),
      });
    },
    roles, grants, levels,
  };
  return w;
}

describe("independent approver (four-eyes)", () => {
  it("allows an established admin granted outside the app, or by someone outside the proposer's chain", async () => {
    expect(await world().platform(F, 24 * 60).platform(A, 24 * 60).check(F)).toEqual({ ok: true });
    expect(await world().platform(F, 24 * 60).platform(A, 24 * 60).setLevel(F, B, "admin", 72).check(B)).toEqual({ ok: true });
  });
  it("refuses the proposer approving their own proposal", async () => {
    expect(await world().platform(A, 1000).check(A)).toMatchObject({ ok: false, reason: "same_person" });
  });
  it("refuses the reported case: proposer promotes a demo account and approves with it", async () => {
    expect(await world().platform(A, 1000).setLevel(A, B, "admin", 0.2).check(B, 0.1)).toMatchObject({ ok: false, reason: "granted_recently" });
    // Even with the 24 hours passed, the grant came from the proposer.
    expect(await world().platform(A, 1000).setLevel(A, B, "admin", 72).check(B)).toMatchObject({ ok: false, reason: "granted_by_proposer", message: APPROVER_MESSAGES.granted_by_proposer });
  });
  it("QA repro: direct browser insert on user_roles with no STAFF_LEVEL row is still a grant by its actor", async () => {
    expect(await world().platform(A, 1000).directInsert(A, B, 72).check(B)).toMatchObject({ ok: false, reason: "granted_by_proposer" });
  });
  it("QA repro: chain A → B → C; C approves A's proposal after 24 hours", async () => {
    const w = world().platform(A, 1000).setLevel(A, B, "admin", 200).setLevel(B, C, "admin", 100);
    expect(await w.check(C)).toMatchObject({ ok: false, reason: "granted_by_proposer" });
    // Same through direct inserts (no STAFF_LEVEL rows at all).
    expect(await world().platform(A, 1000).directInsert(A, B, 200).directInsert(B, C, 100).check(C)).toMatchObject({ ok: false, reason: "granted_by_proposer" });
  });
  it("QA repro: A grants B and C; C sets B to none, then re-grants B admin; B approves A's proposal later", async () => {
    const w = world().platform(A, 1000).setLevel(A, B, "admin", 300).setLevel(A, C, "admin", 300).setLevel(C, B, "none", 200).setLevel(C, B, "admin", 199);
    expect(await w.check(B)).toMatchObject({ ok: false, reason: "granted_by_proposer" });
  });
  it("access must predate the proposal by at least 24 hours (not just be 24 hours old now)", async () => {
    // Granted 30 hours ago by the founder; the proposal was made 10 hours ago: only 20 hours apart.
    expect(await world().platform(A, 1000).setLevel(F, B, "admin", 30).platform(F, 1000).check(B, 10)).toMatchObject({ ok: false, reason: "granted_recently", message: APPROVER_MESSAGES.granted_recently });
    expect(await world().platform(A, 1000).setLevel(F, B, "admin", 35).platform(F, 1000).check(B, 10)).toEqual({ ok: true });
  });
  it("QA repro: a truncated history fails closed (approver or anyone in the chain)", async () => {
    expect(await world().platform(A, 1000).setLevel(F, B, "admin", 72).platform(F, 1000).truncate(B).check(B)).toMatchObject({ ok: false, reason: "history_incomplete", message: APPROVER_MESSAGES.history_incomplete });
    expect(await world().platform(A, 1000).setLevel(F, B, "admin", 72).platform(F, 1000).truncate(F).check(B)).toMatchObject({ ok: false, reason: "history_incomplete" });
  });
  it("a current role without any audit row, or a granter with no recorded access, fails closed", async () => {
    const w = world().platform(A, 1000).platform(B, 1000);
    w.grants.set(B, []);
    expect(await w.check(B)).toMatchObject({ ok: false, reason: "history_incomplete" });
    // B granted by F, but F has no recorded role grant at all.
    expect(await world().platform(A, 1000).setLevel(F, B, "admin", 72).check(B)).toMatchObject({ ok: false, reason: "history_incomplete" });
  });
  it(`a chain deeper than ${MAX_CHAIN_DEPTH} fails closed`, async () => {
    const users = Array.from({ length: MAX_CHAIN_DEPTH + 2 }, (_, i) => `user-${i}`);
    const w = world().platform(A, 5000).platform(users[0]!, 5000);
    for (let i = 1; i < users.length; i++) w.setLevel(users[i - 1]!, users[i]!, "admin", 4000 - i * 10);
    expect(await w.check(users[users.length - 1]!)).toMatchObject({ ok: false, reason: "history_incomplete" });
    const short = world().platform(A, 5000).platform(users[0]!, 5000);
    for (let i = 1; i <= 3; i++) short.setLevel(users[i - 1]!, users[i]!, "admin", 4000 - i * 10);
    expect(await short.check(users[3]!)).toEqual({ ok: true });
  });
  it("a grant the proposer made before the granter's own grant time does not count against a later, independent chain", async () => {
    // F grants C long ago; much later A (re)sets C to admin. C granted B before A ever touched C.
    const w = world().platform(A, 5000).platform(F, 5000).setLevel(F, C, "admin", 4000).setLevel(C, B, "admin", 3000);
    w.grants.set(C, [...(w.grants.get(C) ?? []), { role_row_id: "later", role: "admin", actor_id: A, created_at: ago(100) }]);
    expect(await w.check(B)).toEqual({ ok: true });
  });
});

describe("QA round 2: laundering a grant by re-saving or through a cycle", () => {
  it("N1: A sets B to admin; B re-saves their own level; 24h later B approves A's proposal: refused", async () => {
    const w = world().platform(A, 1000).setLevel(A, B, "admin", 300).setLevel(B, B, "admin", 200);
    expect(w.roles.get(B)!.every((r) => Date.parse(r.created_at) === Date.parse(ago(200)))).toBe(true); // current rows come from B's own re-save
    expect(await w.check(B)).toMatchObject({ ok: false, reason: "granted_by_proposer" });
  });
  it("N1 via a direct insert by the approver themselves: still refused", async () => {
    expect(await world().platform(A, 1000).setLevel(A, B, "admin", 300).directInsert(B, B, 200).check(B)).toMatchObject({ ok: false, reason: "granted_by_proposer" });
  });
  it("N2: A→B, B→C, C re-grants B, then B approves: refused", async () => {
    const w = world().platform(A, 1000).setLevel(A, B, "admin", 400).setLevel(B, C, "admin", 300).setLevel(C, B, "none", 250).setLevel(C, B, "admin", 249);
    expect(await w.check(B)).toMatchObject({ ok: false, reason: "granted_by_proposer" });
  });
  it("N2b: A→B, B→C, C re-grants B, B re-grants C, then C approves: refused (and the cycle ends)", async () => {
    const w = world().platform(A, 1000).setLevel(A, B, "admin", 400).setLevel(B, C, "admin", 300).setLevel(C, B, "admin", 250).setLevel(B, C, "admin", 200);
    expect(await w.check(C)).toMatchObject({ ok: false, reason: "granted_by_proposer" });
    // A pure cycle with no proposer in it terminates and passes when it is rooted in a platform grant.
    const ok = world().platform(A, 1000).platform(B, 1000).setLevel(B, C, "admin", 300).setLevel(C, B, "admin", 250).setLevel(B, C, "admin", 200);
    expect(await ok.check(C)).toEqual({ ok: true });
  });
  it("access explained only by self-grants fails closed", async () => {
    expect(await world().platform(A, 1000).setLevel(B, B, "admin", 200).check(B)).toMatchObject({ ok: false, reason: "history_incomplete" });
  });
  it("a legitimate approval between two platform-seeded admins still passes", async () => {
    expect(await world().platform(A, 24 * 60).platform(F, 24 * 60).check(F, 2)).toEqual({ ok: true });
  });
});

describe("QA round 3 (X4): the approver granted the proposer's access", () => {
  /** Here the approver is A (long-standing) and the proposer is H or B; `check` in world() always uses A as proposer, so build directly. */
  async function approve(w: ReturnType<typeof world>, proposer: string, approver: string, proposalHoursAgo = 1) {
    const grants = w.grants, roles = w.roles;
    return checkApproverIndependence({
      proposerId: proposer, approverId: approver, proposalCreatedAt: ago(proposalHoursAgo), currentRoles: roles.get(approver) ?? [],
      history: async (u) => ({ grants: grants.get(u) ?? [], levels: w.levels.get(u) ?? [], complete: true }),
    });
  }
  it("E2E-X4: A sets H to admin, H proposes at once, A approves: refused (H's access is too new)", async () => {
    const w = world().platform(A, 2000).setLevel(A, H, "admin", 0.5);
    expect(await approve(w, H, A, 0.4)).toMatchObject({ ok: false, reason: "proposer_recent", message: APPROVER_MESSAGES.proposer_recent });
  });
  it("E2E-X4 after waiting 24 hours: still refused, because A granted H's access", async () => {
    const w = world().platform(A, 2000).setLevel(A, H, "admin", 100);
    expect(await approve(w, H, A, 1)).toMatchObject({ ok: false, reason: "approver_granted_proposer", message: APPROVER_MESSAGES.approver_granted_proposer });
  });
  it("chain variant: A grants B, B grants H, H proposes, A approves: refused", async () => {
    const w = world().platform(A, 2000).setLevel(A, B, "admin", 300).setLevel(B, H, "admin", 200);
    expect(await approve(w, H, A, 1)).toMatchObject({ ok: false, reason: "approver_granted_proposer" });
    // Through direct inserts and a re-save by H, too.
    const w2 = world().platform(A, 2000).directInsert(A, B, 300).directInsert(B, H, 200).setLevel(B, H, "admin", 150);
    expect(await approve(w2, H, A, 1)).toMatchObject({ ok: false, reason: "approver_granted_proposer" });
  });
  it("the proposer's access must be 24 hours old at proposal time, even when granted by someone independent", async () => {
    const w = world().platform(A, 2000).platform(F, 2000).setLevel(F, H, "admin", 20);
    expect(await approve(w, H, A, 1)).toMatchObject({ ok: false, reason: "proposer_recent" });
    const old = world().platform(A, 2000).platform(F, 2000).setLevel(F, H, "admin", 30);
    expect(await approve(old, H, A, 1)).toEqual({ ok: true });
  });
  it("an incomplete proposer history fails closed", async () => {
    const w = world().platform(A, 2000).platform(F, 2000).setLevel(F, H, "admin", 100);
    const r = await checkApproverIndependence({ proposerId: H, approverId: A, proposalCreatedAt: ago(1), currentRoles: w.roles.get(A)!,
      history: async (u) => ({ grants: w.grants.get(u) ?? [], levels: w.levels.get(u) ?? [], complete: u !== F }) });
    expect(r).toMatchObject({ ok: false, reason: "history_incomplete" });
    expect(await approve(world().platform(A, 2000), H, A, 1)).toMatchObject({ ok: false, reason: "history_incomplete" }); // H has no recorded access
  });
  it("legitimate approvals between the two platform-seeded admins pass, in both directions", async () => {
    const w = world().platform(A, 24 * 60).platform(F, 24 * 60);
    expect(await approve(w, A, F, 2)).toEqual({ ok: true });
    expect(await approve(w, F, A, 2)).toEqual({ ok: true });
  });
});

describe("independent approver: server loader", () => {
  function fakeDb(tables: { roles: any[]; trigger: any[]; level: any[] }) {
    const calls: { table: string; filters: [string, unknown][]; ranges: [number, number][] }[] = [];
    return { calls, db: { from(table: string) {
      const rec = { table, filters: [] as [string, unknown][], ranges: [] as [number, number][] };
      calls.push(rec);
      let range: [number, number] | null = null;
      const q: any = {
        select() { return q; }, order() { return q; },
        eq(c: string, v: unknown) { rec.filters.push([c, v]); return q; }, in(c: string, v: unknown) { rec.filters.push([c, v]); return q; },
        range(a: number, b: number) { range = [a, b]; rec.ranges.push(range); return q; },
        then(res: any, rej: any) {
          const action = rec.filters.find(([c]) => c === "action")?.[1];
          const rows = table === "user_roles" ? tables.roles : action === "STAFF_LEVEL" ? tables.level : tables.trigger;
          const data = range ? rows.slice(range[0], range[1] + 1) : rows;
          return Promise.resolve({ data, error: null }).then(res, rej);
        },
      };
      return q;
    } } };
  }
  const oldRow = { id: "r1", role: "admin", created_at: "2026-10-13T08:46:18Z" };
  const triggerRow = (actor: string | null, id = "r1", at = "2026-10-13T08:46:18Z") => ({ id: `a-${id}`, user_id: actor, created_at: at, new_value: { id, user_id: B, role: "admin", created_at: at } });

  it("reads trigger rows by new_value->>user_id and STAFF_LEVEL rows by entity_id, page by page", async () => {
    const { db, calls } = fakeDb({ roles: [oldRow], trigger: [triggerRow(null)], level: [] });
    await expect(assertIndependentApprover(db, A, B, "2026-12-06T10:00:00Z")).resolves.toBeUndefined();
    const trig = calls.find((c) => c.filters.some(([k, v]) => k === "new_value->>user_id" && v === B))!;
    expect(trig.filters).toEqual([["entity", "user_roles"], ["action", ["INSERT", "UPDATE"]], ["new_value->>user_id", B]]);
    expect(trig.ranges).toEqual([[0, 999]]);
    const lvl = calls.find((c) => c.filters.some(([, v]) => v === "STAFF_LEVEL") && c.filters.some(([, v]) => v === B))!;
    // The proposer's history is read too (reverse direction).
    expect(calls.some((c) => c.filters.some(([k, v]) => k === "new_value->>user_id" && v === A))).toBe(true);
    expect(lvl.filters).toEqual([["action", "STAFF_LEVEL"], ["entity", "user_roles"], ["entity_id", B]]);
  });
  it("counts a direct insert's trigger actor and throws the clear message", async () => {
    const { db } = fakeDb({ roles: [oldRow], trigger: [triggerRow(A)], level: [] });
    await expect(assertIndependentApprover(db, A, B, "2026-12-06T10:00:00Z")).rejects.toThrow(APPROVER_MESSAGES.granted_by_proposer);
  });
  it("no 200-row window: a grant beyond the first page is read; past the cap the history counts as incomplete", async () => {
    const noise = Array.from({ length: 1500 }, (_, i) => triggerRow(null, `old-${i}`, "2026-10-01T00:00:00Z"));
    const { db } = fakeDb({ roles: [oldRow], trigger: [...noise, triggerRow(A)], level: [] });
    await expect(assertIndependentApprover(db, A, B, "2026-12-06T10:00:00Z")).rejects.toThrow(APPROVER_MESSAGES.granted_by_proposer);
    const huge = Array.from({ length: HISTORY_ROW_CAP + 10 }, (_, i) => triggerRow(null, `old-${i}`, "2026-10-01T00:00:00Z"));
    const big = fakeDb({ roles: [oldRow], trigger: [triggerRow(null), ...huge], level: [] });
    await expect(assertIndependentApprover(big.db, A, B, "2026-12-06T10:00:00Z")).rejects.toThrow(APPROVER_MESSAGES.history_incomplete);
  });
});

describe("propose-time refusal for staff access under 24 hours", () => {
  const db = (rows: { role: string; created_at: string }[]) => ({ from: () => { const q: any = { select: () => q, eq: async () => ({ data: rows, error: null }) }; return q; } });
  it("refuses a proposer whose newest staff role is less than 24 hours old, with a clear message", async () => {
    await expect(assertEstablishedProposer(db([{ role: "admin", created_at: ago(500) }, { role: "staff", created_at: ago(2) }]), H, NOW)).rejects.toThrow(PROPOSER_TOO_NEW);
    await expect(assertEstablishedProposer(db([]), H, NOW)).rejects.toThrow(PROPOSER_TOO_NEW);
  });
  it("allows an established proposer", async () => {
    await expect(assertEstablishedProposer(db([{ role: "admin", created_at: ago(25) }, { role: "staff", created_at: ago(25) }, { role: "x", created_at: ago(1) }]), H, NOW)).resolves.toBeUndefined();
  });
});
