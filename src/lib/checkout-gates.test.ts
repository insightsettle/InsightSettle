import { beforeEach, describe, expect, it } from "vitest";

import { readFileSync } from "node:fs";
import { transpileModule, ModuleKind } from "typescript";
import { z } from "zod";

// M3/M4: the card checkout checks two-step (extra protection) and the AML money hold BEFORE a payment is created.
// Loaded like payment-suspension.test.ts: the real checkout.functions.ts with its server imports replaced by fakes.
const state = { stepUp: null as string | null, gate: { ok: true } as { ok: boolean; message?: string }, externalCalls: 0 };
const db = {
  from: (table: string) => {
    const q: any = { select: () => q, eq: () => q,
      maybeSingle: async () => ({ data: table === "deals" ? { id: "d1", ref: "DL-1", buyer_id: "buyer", seller_id: "seller" } : { id: "q1", total: 100, target_currency: "SAR", expires_at: new Date(Date.now() + 60_000).toISOString(), used_at: null, breakdown: {} }, error: null }) };
    return q;
  },
};
const importDependency = async (name: string) =>
  name.endsWith("client.server") ? { supabaseAdmin: db }
  : name.endsWith("mfa.server") ? { customerMoneyStepUp: async () => state.stepUp }
  : name.endsWith("aml.server") ? { amlMoneyGate: async () => state.gate }
  : name.endsWith("moyasar.server") ? { externalCheckoutFor: async () => { state.externalCalls++; return { required: false, blocked: false }; }, readMoyasarKeys: () => ({}) }
  : {};
const createServerFn = () => { const chain: any = { middleware: () => chain, inputValidator: () => chain, handler: (fn: unknown) => fn }; return chain; };
const src = transpileModule(readFileSync(new URL("./checkout.functions.ts", import.meta.url), "utf8").replace(/^import .*;\r?\n/gm, "").replace(/\bimport\(/g, "importDependency("), { compilerOptions: { module: ModuleKind.CommonJS } }).outputText;
const mod: any = {};
new Function("exports", "createServerFn", "z", "requireSupabaseAuth", "importDependency", src)(mod, createServerFn, z, {}, importDependency);
const call = () => mod.getCheckoutSession({ data: { dealId: "d1", quoteId: "q1" }, context: { userId: "buyer", claims: { aal: "aal1" } } });

describe("getCheckoutSession gates", () => {
  beforeEach(() => { state.stepUp = null; state.gate = { ok: true }; state.externalCalls = 0; });
  it("extra protection on and no code: paused, no payment set up", async () => {
    state.stepUp = "Your account has extra protection on.";
    expect(await call()).toEqual({ mode: "paused", message: "Your account has extra protection on." });
    expect(state.externalCalls).toBe(0);
  });
  it("a party on AML hold: paused with the neutral message, no payment set up", async () => {
    state.gate = { ok: false, message: "This step is paused while Insight completes a routine compliance review." };
    expect((await call()).mode).toBe("paused");
    expect(state.externalCalls).toBe(0);
  });
  it("clear: continues to the normal checkout decision", async () => {
    expect(await call()).toEqual({ mode: "simulated" });
    expect(state.externalCalls).toBe(1);
  });
});

describe("approveMilestone step-up (source check)", () => {
  it("checks customerMoneyStepUp before claiming the milestone", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("./deal-milestones.functions.ts", import.meta.url), "utf8");
    const fn = src.slice(src.indexOf("export const approveMilestone"), src.indexOf("export const requestMilestoneRevision"));
    expect(fn.indexOf("customerMoneyStepUp")).toBeGreaterThan(0);
    expect(fn.indexOf("customerMoneyStepUp")).toBeLessThan(fn.indexOf("approved_at"));
  });
});
