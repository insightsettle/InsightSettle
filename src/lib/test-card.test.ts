import { describe, expect, it } from "vitest";
import { confirmVerifiedTestPayment, simulateProviderConfirm, SIMULATED_CONFIRMATION, sweepSimulatedTransactions } from "./settlement.server";
import { isTestCardRef, neutralOperationalStatus, TEST_CARD_REF_PREFIX } from "./test-card";

// Minimal in-memory Data API substitute (same shape as settlement.test.ts).
function database(tables: Record<string, any[]>) {
  return { from(table: string) {
    const filters: ((r: any) => boolean)[] = [];
    let patch: any; let inserted: any;
    const q: any = {
      select() { return q; }, order() { return q; }, limit() { return q; }, lt() { return q; },
      eq(k: string, v: any) { filters.push(r => r[k] === v); return q; },
      is(k: string, v: any) { filters.push(r => (r[k] ?? null) === v); return q; },
      in(k: string, v: any[]) { filters.push(r => v.includes(r[k])); return q; },
      update(v: any) { patch = v; return q; },
      insert(v: any) { inserted = Array.isArray(v) ? v : [v]; return q; },
      upsert(v: any) { inserted = [v]; return q; },
      async maybeSingle() { const r = await q; return { data: r.data[0] ?? null, error: null }; },
      async single() { return q.maybeSingle(); },
      then(resolve: any) {
        const rows = (tables[table] ?? []).filter(r => filters.every(f => f(r)));
        if (patch) rows.forEach(r => Object.assign(r, patch));
        if (inserted) (tables[table] ??= []).push(...inserted);
        return Promise.resolve({ data: rows, error: null }).then(resolve);
      },
    };
    return q;
  } };
}
const fixture = () => {
  const tables: Record<string, any[]> = {
    deals: [{ id: "deal", ref: "DL-1", status: "pending_funding", deal_type: "goods" }],
    deal_transactions: [{ id: "abcdef12-3456-4789-8abc-def012345678", deal_id: "deal", kind: "funding", status: "processing", amount: 100, fee: 0, currency: "SAR", provider: "manual" }],
  };
  const sent: { title: string; body: string | null }[] = [];
  const notify = { notifyDealParties: async (_a: unknown, _d: unknown, n: { title: string; body: string | null }) => { sent.push(n); } };
  return { tables, db: database(tables), notify, sent };
};

describe("verified sandbox card payment labels (D-68, not simulated)", () => {
  it("confirms the funding with a neutral CARD-TEST reference and a test-mode label", async () => {
    const { tables, db, notify, sent } = fixture();
    expect(await confirmVerifiedTestPayment(db, notify, ["abcdef12-3456-4789-8abc-def012345678"])).toBe(1);
    const tx = tables["deal_transactions"]![0];
    expect(tx).toMatchObject({ status: "succeeded", provider: "manual", provider_ref: `${TEST_CARD_REF_PREFIX}ABCDEF12` });
    expect(tables["deals"]![0].status).toBe("held");
    const event = tables["deal_events"]![0];
    expect(event.title).toBe("Funding confirmed by the payment provider (test mode)");
    expect(event.note).toBe("Funding · CARD-TEST-ABCDEF12");
    const shown = JSON.stringify([tx.note, tx.provider_ref, event, sent]);
    expect(shown).not.toMatch(/simulated|SIM-|moyasar/i);
  });
  it("the simulated provider keeps its SIM- reference and simulated label", async () => {
    const { tables, db, notify } = fixture();
    await simulateProviderConfirm(db, notify, ["abcdef12-3456-4789-8abc-def012345678"], 0);
    expect(tables["deal_transactions"]![0].provider_ref).toBe("SIM-ABCDEF12");
    expect(tables["deal_events"]![0].title).toBe(SIMULATED_CONFIRMATION);
  });
  it("the staff finance view says captured_test_mode only for verified test card captures", () => {
    const row = (provider_ref: string | null, operational_status = "captured_simulated") => ({ id: "t", operational_status, provider_ref });
    expect(neutralOperationalStatus(row("CARD-TEST-ABCDEF12")).operational_status).toBe("captured_test_mode");
    expect(neutralOperationalStatus(row("SIM-ABCDEF12")).operational_status).toBe("captured_simulated");
    expect(neutralOperationalStatus(row(null)).operational_status).toBe("captured_simulated");
    expect(neutralOperationalStatus(row("CARD-TEST-ABCDEF12", "processing")).operational_status).toBe("processing");
    expect(isTestCardRef("CARD-TEST-1")).toBe(true); expect(isTestCardRef(undefined)).toBe(false);
  });
});

describe("simulation sweep never labels a card payment as simulated (QA bug 6)", () => {
  it("skips funding rows whose quote or id belongs to a provider card payment, and still confirms simulated ones", async () => {
    const card = "11111111-0000-4000-8000-000000000001", sim = "22222222-0000-4000-8000-000000000002", applied = "33333333-0000-4000-8000-000000000003";
    const tables: Record<string, any[]> = {
      deals: [{ id: "d1", ref: "DL-1", status: "pending_funding" }, { id: "d2", ref: "DL-2", status: "pending_funding" }, { id: "d3", ref: "DL-3", status: "pending_funding" }],
      deal_transactions: [
        { id: card, deal_id: "d1", kind: "funding", status: "processing", amount: 100, currency: "SAR", provider: "manual", fx_quote_id: "q-card" },
        { id: sim, deal_id: "d2", kind: "funding", status: "processing", amount: 100, currency: "SAR", provider: "manual", fx_quote_id: "q-sim" },
        { id: applied, deal_id: "d3", kind: "funding", status: "processing", amount: 100, currency: "SAR", provider: "manual", fx_quote_id: null },
      ],
      provider_payments: [{ fx_quote_id: "q-card", status: "applying", transaction_id: null }, { fx_quote_id: "q-other", status: "applied", transaction_id: applied }],
    };
    const notify = { notifyDealParties: async () => {} };
    expect(await sweepSimulatedTransactions(database(tables), notify)).toBe(1);
    const byId = Object.fromEntries(tables["deal_transactions"]!.map((t) => [t.id, t]));
    expect(byId[sim]).toMatchObject({ status: "succeeded", provider_ref: "SIM-22222222" });
    expect(byId[card]).toMatchObject({ status: "processing" }); expect(byId[card].provider_ref).toBeUndefined();
    expect(byId[applied]).toMatchObject({ status: "processing" });
  });
});
