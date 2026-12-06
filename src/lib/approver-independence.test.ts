import { describe, expect, it } from "vitest";
import { APPROVER_MESSAGES, checkApproverIndependence } from "./approver-independence";
import { assertIndependentApprover } from "./approver-independence.server";

const PROPOSER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", APPROVER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", OTHER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const NOW = Date.parse("2026-12-06T12:00:00Z");
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
const adminRows = (hours: number) => [{ role: "admin", created_at: ago(hours) }, { role: "staff", created_at: ago(hours) }];

describe("independent approver (four-eyes)", () => {
  it("allows a long-standing admin whose access was granted by someone else (or outside the app)", () => {
    expect(checkApproverIndependence({ proposerId: PROPOSER, approverId: APPROVER, roles: adminRows(24 * 30), grants: [], now: NOW })).toEqual({ ok: true });
    expect(checkApproverIndependence({ proposerId: PROPOSER, approverId: APPROVER, roles: adminRows(48), grants: [{ actor_id: OTHER, created_at: ago(48), level: "admin" }], now: NOW })).toEqual({ ok: true });
  });
  it("refuses the proposer approving their own proposal", () => {
    expect(checkApproverIndependence({ proposerId: PROPOSER, approverId: PROPOSER, roles: adminRows(1000), grants: [], now: NOW })).toMatchObject({ ok: false, reason: "same_person" });
  });
  it("refuses the reported case: proposer promotes a demo account to admin and approves with it", () => {
    const r = checkApproverIndependence({ proposerId: PROPOSER, approverId: APPROVER, roles: adminRows(0.2), grants: [{ actor_id: PROPOSER, created_at: ago(0.2), level: "admin" }], now: NOW });
    expect(r).toMatchObject({ ok: false, reason: "granted_by_proposer", message: APPROVER_MESSAGES.granted_by_proposer });
  });
  it("refuses an approver whose access was granted by the proposer, however long ago", () => {
    expect(checkApproverIndependence({ proposerId: PROPOSER, approverId: APPROVER, roles: adminRows(24 * 90), grants: [{ actor_id: PROPOSER, created_at: ago(24 * 90), level: "admin" }], now: NOW }))
      .toMatchObject({ ok: false, reason: "granted_by_proposer" });
    // Proposer granted staff access; another admin later raised it to admin: still granted (in part) by the proposer.
    expect(checkApproverIndependence({ proposerId: PROPOSER, approverId: APPROVER, roles: adminRows(72), grants: [{ actor_id: OTHER, created_at: ago(72), level: "admin" }, { actor_id: PROPOSER, created_at: ago(200), level: "operations" }], now: NOW }))
      .toMatchObject({ ok: false, reason: "granted_by_proposer" });
  });
  it("ignores a proposer grant that was removed before the current access was granted by someone else", () => {
    const grants = [{ actor_id: OTHER, created_at: ago(72), level: "admin" }, { actor_id: PROPOSER, created_at: ago(100), level: "none" }, { actor_id: PROPOSER, created_at: ago(110), level: "admin" }];
    expect(checkApproverIndependence({ proposerId: PROPOSER, approverId: APPROVER, roles: adminRows(72), grants, now: NOW })).toEqual({ ok: true });
  });
  it("refuses access granted less than 24 hours ago, by anyone, and allows it after 24 hours", () => {
    expect(checkApproverIndependence({ proposerId: PROPOSER, approverId: APPROVER, roles: adminRows(23.9), grants: [{ actor_id: OTHER, created_at: ago(23.9), level: "admin" }], now: NOW }))
      .toMatchObject({ ok: false, reason: "granted_recently", message: APPROVER_MESSAGES.granted_recently });
    // Role row granted outside the app (no audit entry): the row's own creation time counts.
    expect(checkApproverIndependence({ proposerId: PROPOSER, approverId: APPROVER, roles: adminRows(2), grants: [], now: NOW })).toMatchObject({ ok: false, reason: "granted_recently" });
    // An old admin row but a level change in the last 24 hours (rows are re-created on every change) still waits.
    expect(checkApproverIndependence({ proposerId: PROPOSER, approverId: APPROVER, roles: [{ role: "admin", created_at: ago(500) }], grants: [{ actor_id: OTHER, created_at: ago(3), level: "admin" }], now: NOW }))
      .toMatchObject({ ok: false, reason: "granted_recently" });
    expect(checkApproverIndependence({ proposerId: PROPOSER, approverId: APPROVER, roles: adminRows(24.1), grants: [{ actor_id: OTHER, created_at: ago(24.1), level: "admin" }], now: NOW })).toEqual({ ok: true });
  });
  it("an unreadable grant time fails closed", () => {
    expect(checkApproverIndependence({ proposerId: PROPOSER, approverId: APPROVER, roles: [{ role: "admin", created_at: "not a date" }], grants: [], now: NOW })).toMatchObject({ ok: false, reason: "granted_recently" });
  });
});

describe("independent approver: server loader", () => {
  function fakeDb(roles: any[], audit: any[]) {
    const calls: Record<string, any[]> = {};
    const builder = (table: string) => {
      const filters: [string, unknown][] = [];
      const q: any = {
        select() { return q; }, eq(col: string, v: unknown) { filters.push([col, v]); return q; }, order() { return q; }, limit() { return q; },
        then(res: any, rej: any) {
          calls[table] = filters;
          const data = table === "user_roles" ? roles : audit;
          return Promise.resolve({ data, error: null }).then(res, rej);
        },
      };
      return q;
    };
    return { db: { from: builder }, calls };
  }
  it("reads the approver's roles and STAFF_LEVEL history and throws the clear message", async () => {
    const { db, calls } = fakeDb([{ role: "admin", created_at: new Date(Date.now() - 600_000).toISOString() }], [{ user_id: PROPOSER, created_at: new Date(Date.now() - 600_000).toISOString(), new_value: { level: "admin", reason: "demo" } }]);
    await expect(assertIndependentApprover(db, PROPOSER, APPROVER)).rejects.toThrow(APPROVER_MESSAGES.granted_by_proposer);
    expect(calls["user_roles"]).toEqual([["user_id", APPROVER]]);
    expect(calls["audit_logs"]).toEqual([["action", "STAFF_LEVEL"], ["entity", "user_roles"], ["entity_id", APPROVER]]);
  });
  it("passes for an established, independently granted admin", async () => {
    const { db } = fakeDb([{ role: "admin", created_at: "2026-10-13T08:46:18Z" }], []);
    await expect(assertIndependentApprover(db, PROPOSER, APPROVER)).resolves.toBeUndefined();
  });
});
