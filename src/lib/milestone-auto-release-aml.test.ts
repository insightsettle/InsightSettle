import { beforeEach, describe, expect, it, vi } from "vitest";

// QA round 3 (M1): milestone and retention auto-releases check aml_deal_auto_release_blocked before creating a release.
const confirmed: string[] = [];
vi.mock("@/lib/settlement.server", () => ({ simulateProviderConfirm: async (_a: unknown, _n: unknown, ids: string[]) => { confirmed.push(...ids); } }));

import { autoReleaseBlocked, runMilestoneJobs } from "./milestones.server";
import { fakeDataApi } from "./test-support/fake-data-api";

const past = new Date(Date.now() - 86_400_000).toISOString();
function setup(blocked: Record<string, boolean | Error | "missing">) {
  const calls: string[] = [];
  const tables = {
    deal_milestones: [
      { id: "m1", deal_id: "deal-ms", seq: 1, title: "Phase 1", status: "submitted", auto_release_at: past, amount: 500 },
      { id: "m2", deal_id: "deal-ret", seq: 1, title: "Phase 1", status: "released", retention_amount: 50, amount: 500 },
    ],
    deals: [
      { id: "deal-ms", ref: "DL-MS", currency: "SAR", status: "in_progress", frozen: false, auto_release_enabled: true, retention_released_at: null, retention_release_at: null },
      { id: "deal-ret", ref: "DL-RET", currency: "SAR", status: "in_progress", frozen: false, auto_release_enabled: true, retention_released_at: null, retention_release_at: past },
    ],
    deal_transactions: [] as Record<string, any>[], deal_events: [] as Record<string, any>[], disputes: [] as Record<string, any>[],
  };
  const rpc: Record<string, (a: any) => any> = {};
  const api = fakeDataApi(tables, rpc);
  const realRpc = api.rpc;
  api.rpc = async (name: string, args: any) => {
    if (name !== "aml_deal_auto_release_blocked") return realRpc(name, args);
    calls.push(args._deal);
    const b = blocked[args._deal];
    if (b === "missing") return { data: null, error: { code: "PGRST202", message: "Could not find the function public.aml_deal_auto_release_blocked(_deal)" } };
    if (b instanceof Error) return { data: null, error: { message: b.message } };
    return { data: b === true, error: null };
  };
  return { api, tables, calls };
}

describe("automatic milestone and retention releases respect AML holds and confirmed matches", () => {
  beforeEach(() => { confirmed.length = 0; vi.spyOn(console, "error").mockImplementation(() => {}); });

  it("blocked deals: no milestone release and no retention release is created", async () => {
    const { api, tables, calls } = setup({ "deal-ms": true, "deal-ret": true });
    expect(await runMilestoneJobs(api, {})).toBe(0);
    expect(calls.sort()).toEqual(["deal-ms", "deal-ret"]);
    expect(tables.deal_transactions).toEqual([]);
    expect(tables.deal_milestones.find((m) => m.id === "m1")!.status).toBe("submitted");
    expect(confirmed).toEqual([]);
  });

  it("not blocked: the retention release goes ahead (the check is per deal)", async () => {
    const { api, tables } = setup({ "deal-ms": true, "deal-ret": false });
    expect(await runMilestoneJobs(api, {})).toBe(1);
    expect(tables.deal_transactions.map((t) => [t.deal_id, t.release_part, t.amount])).toEqual([["deal-ret", "retention", 50]]);
    expect(confirmed).toHaveLength(1);
  });

  it("fails closed when the check errors; AML not installed means no hold", async () => {
    const { api } = setup({});
    api.rpc = async () => ({ data: null, error: { message: "connection reset" } });
    expect(await autoReleaseBlocked(api, "deal-ret")).toBe(true);
    const missing = setup({ "deal-ret": "missing", "deal-ms": true });
    expect(await autoReleaseBlocked(missing.api, "deal-ret")).toBe(false);
    expect(await runMilestoneJobs(missing.api, {})).toBe(1);
  });
});
