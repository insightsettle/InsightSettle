import { describe, expect, it } from "vitest";

import { settleTransactionCore } from "./settlement.server";

/**
 * QA R4-Lb2 at the code level: settleTransactionCore marks the funding row succeeded, then moves the deal to held only
 * from pending_funding. If a cancel landed in between, the deal stays cancelled and staff get a refund review.
 */
function database(tables: Record<string, any[]>, between?: () => void) {
  return { from(table: string) {
    const filters: ((r: any) => boolean)[] = [];
    let patch: any; let inserted: any;
    const q: any = {
      select() { return q; }, order() { return q; }, limit() { return q; }, lt() { return q; },
      eq(k: string, v: any) { filters.push((r) => r[k] === v); return q; },
      is(k: string, v: any) { filters.push((r) => (r[k] ?? null) === v); return q; },
      in(k: string, v: any[]) { filters.push((r) => v.includes(r[k])); return q; },
      update(v: any) { patch = v; return q; },
      insert(v: any) { inserted = Array.isArray(v) ? v : [v]; return q; },
      async maybeSingle() { const r = await q; return { data: r.data[0] ?? null, error: null }; },
      async single() { return q.maybeSingle(); },
      then(resolve: any) {
        const rows = (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
        if (patch) {
          rows.forEach((r) => Object.assign(r, patch));
          if (table === "deal_transactions" && patch.status === "succeeded") between?.(); // a cancel lands right after statement 1
        }
        if (inserted) (tables[table] ??= []).push(...inserted);
        return Promise.resolve({ data: rows, error: null }).then(resolve);
      },
    };
    return q;
  } };
}

describe("R4-Lb2: settle never revives a deal cancelled between its two statements", () => {
  it("the deal stays cancelled, the payment is recorded, staff are alerted", async () => {
    const tables: Record<string, any[]> = {
      deals: [{ id: "deal", ref: "DL-R4", status: "pending_funding", deal_type: "goods" }],
      deal_transactions: [{ id: "fund-1", deal_id: "deal", kind: "funding", status: "processing", amount: 103, fee: 3, currency: "SAR", provider: "manual" }],
      deal_milestones: [], ledger_entries: [], deal_events: [], notifications: [],
    };
    const alerts: string[] = [];
    const notify = {
      notifyDealParties: async () => {}, staffUserIds: async () => ["staff-1"],
      notifyUsers: async (_db: unknown, n: { title: string }) => { alerts.push(n.title); },
    };
    const db = database(tables, () => { tables["deals"]![0].status = "cancelled"; });
    const r = await settleTransactionCore(db, notify, { transactionId: "fund-1", outcome: "succeeded", providerRef: "SIM-1", reason: "ok", actorId: null });
    expect(tables["deals"]![0].status).toBe("cancelled");
    expect(r.dealStatus).toBe("cancelled");
    expect(alerts.some((t) => /Refund review needed/.test(t))).toBe(true);
    expect(tables["deal_events"]!.some((e) => /after the deal was closed/.test(e.title))).toBe(true);
  });

  it("without a cancel the deal moves from pending_funding to held as before", async () => {
    const tables: Record<string, any[]> = {
      deals: [{ id: "deal", ref: "DL-R5", status: "pending_funding", deal_type: "goods" }],
      deal_transactions: [{ id: "fund-2", deal_id: "deal", kind: "funding", status: "processing", amount: 103, fee: 3, currency: "SAR", provider: "manual" }],
      deal_milestones: [], ledger_entries: [], deal_events: [], notifications: [],
    };
    const notify = { notifyDealParties: async () => {}, staffUserIds: async () => [], notifyUsers: async () => {} };
    await settleTransactionCore(database(tables), notify, { transactionId: "fund-2", outcome: "succeeded", providerRef: "SIM-2", reason: "ok", actorId: null });
    expect(tables["deals"]![0].status).toBe("held");
  });
});
