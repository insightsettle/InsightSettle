import { describe, expect, it } from "vitest";

import { cancelUnfundedDeal, createBuyerRelease, postLedgerOnce } from "./money-guards.server";

/** Minimal PostgREST-like fake: one table of transactions, one of ledger rows, an optional RPC. */
function fakeAdmin(opts: { rpc?: (name: string, args: any) => { data?: any; error?: any }; txs?: any[]; ledger?: any[]; uniqueKeys?: boolean } = {}) {
  const txs = opts.txs ?? [];
  const ledger = opts.ledger ?? [];
  const calls: string[] = [];
  const query = (table: string) => {
    const filters: ((r: any) => boolean)[] = [];
    let rows = () => (table === "ledger_entries" ? ledger : txs).filter((r) => filters.every((f) => f(r)));
    const q: any = {
      select: (_c?: string, o?: any) => { q._count = o?.count; return q; },
      eq: (k: string, v: any) => { filters.push((r) => r[k] === v); return q; },
      is: (k: string, v: any) => { filters.push((r) => (r[k] ?? null) === v); return q; },
      in: (k: string, v: any[]) => { filters.push((r) => v.includes(r[k])); return q; },
      order: () => q, limit: () => q,
      maybeSingle: () => q,
      insert: (row: any) => {
        calls.push(`insert:${table}`);
        const list = Array.isArray(row) ? row : [row];
        if (table === "deal_transactions" && opts.uniqueKeys && list.some((r) => txs.some((t) => t.idempotency_key === r.idempotency_key))) {
          // A concurrent twin committed first.
          txs.push({ id: "winner", deal_id: list[0].deal_id, kind: "release", status: "processing", milestone_id: null });
          return { ...q, then: (res: any) => res({ data: null, error: { code: "23505", message: "duplicate key" } }), select: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: { code: "23505", message: "duplicate key" } }) }) };
        }
        const created = list.map((r, i) => ({ id: `${table}-${(table === "ledger_entries" ? ledger : txs).length + i}`, ...r }));
        (table === "ledger_entries" ? ledger : txs).push(...created);
        const result = { data: created[0], error: null };
        return { then: (res: any) => res(result), select: () => ({ maybeSingle: () => Promise.resolve(result) }) };
      },
      update: () => q,
      then: (res: any) => res({ data: rows(), error: null, count: rows().length }),
    };
    return q;
  };
  return {
    calls, txs, ledger,
    from: (t: string) => query(t),
    rpc: async (name: string, args: any) => opts.rpc ? opts.rpc(name, args) : { data: null, error: { code: "PGRST202", message: `Could not find the function public.${name} in the schema cache` } },
  };
}

const input = { dealId: "d1", ref: "DL-1", actorId: "buyer", amount: 940, fee: 30, currency: "SAR", provider: "manual", note: null };

describe("F-02 buyer release helper", () => {
  it("uses the locked RPC with a deterministic key and reports a replay", async () => {
    const seen: any[] = [];
    const admin = fakeAdmin({ rpc: (_n, args) => { seen.push(args); return { data: { id: "t1", status: "processing", replayed: seen.length > 1 }, error: null }; } });
    const a = await createBuyerRelease(admin, input);
    const b = await createBuyerRelease(admin, input);
    expect(a).toEqual({ id: "t1", status: "processing", replayed: false });
    expect(b.replayed).toBe(true);
    expect(seen[0]._key).toBe("DL-1-RELEASE-BUYER-1");
    expect(seen[1]._key).toBe(seen[0]._key);
  });

  it("before 0038: an existing release is replayed, never inserted twice", async () => {
    const admin = fakeAdmin({ txs: [{ id: "old", deal_id: "d1", kind: "release", status: "succeeded", milestone_id: null }] });
    expect(await createBuyerRelease(admin, input)).toEqual({ id: "old", status: "succeeded", replayed: true });
    expect(admin.calls).not.toContain("insert:deal_transactions");
  });

  it("before 0038: a concurrent twin that wins the idempotency key is replayed", async () => {
    const admin = fakeAdmin({ uniqueKeys: true, txs: [{ id: "x", deal_id: "other", kind: "release", status: "failed", idempotency_key: "DL-1-RELEASE-BUYER-1", milestone_id: null }] });
    const r = await createBuyerRelease(admin, input);
    expect(r).toEqual({ id: "winner", status: "processing", replayed: true });
  });

  it("other RPC errors (cancellation guard) are passed on", async () => {
    const admin = fakeAdmin({ rpc: () => ({ data: null, error: { code: "P0001", message: "Release is paused while Insight reviews a cancellation request on this deal" } }) });
    await expect(createBuyerRelease(admin, input)).rejects.toMatchObject({ message: expect.stringMatching(/cancellation request/) });
  });
});

describe("F-02 ledger posting", () => {
  const rows = [
    { account: "escrow_held", debit: 1000, credit: 0, currency: "SAR", deal_id: "d1", transaction_id: "t1", reference: "r" },
    { account: "supplier_payable", debit: 0, credit: 1000, currency: "SAR", deal_id: "d1", transaction_id: "t1", reference: "r" },
    { account: "vat_payable", debit: 0, credit: 0, currency: "SAR", deal_id: "d1", transaction_id: "t1", reference: "r" },
  ];
  it("writes a transaction's rows once and skips a repeat", async () => {
    const admin = fakeAdmin();
    expect(await postLedgerOnce(admin, rows)).toBe(true);
    expect(await postLedgerOnce(admin, rows)).toBe(false);
    expect(admin.ledger).toHaveLength(2); // zero rows are dropped, the repeat wrote nothing
  });
  it("a unique-index conflict from a concurrent writer is treated as already posted", async () => {
    const admin: any = fakeAdmin();
    const base = admin.from;
    admin.from = (t: string) => t === "ledger_entries"
      ? { ...base(t), insert: () => Promise.resolve({ error: { code: "23505", message: "ledger_entries_one_posting" } }) }
      : base(t);
    expect(await postLedgerOnce(admin, rows)).toBe(false);
  });
  it("any other ledger error fails the settlement loudly", async () => {
    const admin: any = fakeAdmin();
    const base = admin.from;
    admin.from = (t: string) => t === "ledger_entries" ? { ...base(t), insert: () => Promise.resolve({ error: { code: "23514", message: "check" } }) } : base(t);
    await expect(postLedgerOnce(admin, rows)).rejects.toMatchObject({ code: "23514" });
  });
});

describe("F-11 cancel helper", () => {
  it("uses the locked RPC and returns the refund created for a confirmed payment", async () => {
    let args: any;
    let name = "";
    const admin = fakeAdmin({ rpc: (n, a) => { name = n; args = a; return { data: { status: "cancelled", refund_id: "r1", refund_ids: ["r1", "r2"] }, error: null }; } });
    expect(await cancelUnfundedDeal(admin, { dealId: "d1", ref: "DL-1", actorId: "u", staff: false, note: "n" })).toEqual({ status: "cancelled", refundIds: ["r1", "r2"] });
    expect(name).toBe("aml_cancel_pending_deal");
    expect(args).toMatchObject({ _deal: "d1", _staff: false, _refund_key: "DL-1-REFUND-CANCEL" });
    const frozen = fakeAdmin({ rpc: () => ({ data: { status: "refund_frozen" }, error: null }) });
    expect(await cancelUnfundedDeal(frozen, { dealId: "d1", ref: "DL-1", actorId: "u", staff: false, note: "n" })).toEqual({ status: "refund_frozen", refundIds: [] });
  });
  it("passes on the database refusal (payment being confirmed)", async () => {
    const admin = fakeAdmin({ rpc: () => ({ data: null, error: { code: "P0001", message: "Funding in progress, try again in a few minutes (a payment is being confirmed on this deal)." } }) });
    await expect(cancelUnfundedDeal(admin, { dealId: "d1", ref: "DL-1", actorId: "u", staff: false, note: "n" })).rejects.toThrow(/Funding in progress/);
  });
  it("before 0038: refuses while a funding is processing", async () => {
    const admin = fakeAdmin({ txs: [{ id: "f", deal_id: "d1", kind: "funding", status: "processing" }] });
    await expect(cancelUnfundedDeal(admin, { dealId: "d1", ref: "DL-1", actorId: "u", staff: false, note: "n" })).rejects.toThrow(/being confirmed/);
  });
});

describe("QA final L1: proposal refusals keep their database message", async () => {
  const { proposalErrorMessage, NEEDS_0057 } = await import("./four-eyes-money.server");
  it("only a genuinely missing migration becomes the migration notice", () => {
    expect(proposalErrorMessage({ code: "PGRST202", message: "Could not find the function public.finance_append_record" })).toBe(NEEDS_0057);
    expect(proposalErrorMessage({ code: "42883", message: "function finance_append_record does not exist" })).toBe(NEEDS_0057);
    expect(proposalErrorMessage({ code: "23514", message: 'new row violates check constraint "finance_records_kind_check"' })).toBe(NEEDS_0057);
  });
  it("database refusals are passed through unchanged", () => {
    for (const message of [
      "An open proposal already exists for this item; approve or reject it first",
      "Fee proposal must name its deal",
      "Money proposal must name its transaction",
      "Proposal missing",
      "Independent approver required",
    ]) expect(proposalErrorMessage({ code: "P0001", message })).toBe(message);
    expect(proposalErrorMessage({ code: "23514", message: 'violates check constraint "other_check"' })).toBe('violates check constraint "other_check"');
  });
});
