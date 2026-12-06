import { beforeEach, describe, expect, it, vi } from "vitest";

/** The real webhook route handler with the database and the payment handler replaced by fakes. */
const stored: any[] = [];
const updates: any[] = [];
let outcome = "applied";
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => ({
      insert: async (row: any) => { stored.push(row); return { error: null }; },
      update: (patch: any) => { const q: any = { eq: () => q, then: (r: any) => { updates.push(patch); return Promise.resolve({ error: null }).then(r); } }; return q; },
    }),
  },
}));
vi.mock("@/lib/finance/moyasar.server", () => ({
  readMoyasarKeys: () => ({ webhookSecret: "a-long-random-webhook-secret" }),
  handleMoyasarPayment: async () => ({ outcome, dealId: null }),
}));
const { Route } = await import("../routes/api/public/finance-webhook.$provider.$environment");
const post = (Route as any).options.server.handlers.POST as (a: { params: any; request: Request }) => Promise<Response>;
const PAY = "33333333-3333-4333-8333-333333333333";
const card = { id: PAY, status: "paid", amount: 206000, currency: "SAR", created_at: "2026-12-05T23:30:00.000Z", metadata: { deal_id: "d", quote_id: "q" },
  source: { type: "creditcard", number: "4111-11XX-XXXX-1111", token: "token_fictional_123", transaction_url: "https://example.test/3ds", issuer_name: "Fictional Bank", issuer_country: "SA" } };
const send = (body: unknown) => post({ params: { provider: "moyasar", environment: "sandbox" }, request: new Request("https://x.test/api", { method: "POST", body: JSON.stringify(body) }) });

describe("webhook route", () => {
  beforeEach(() => { stored.length = 0; updates.length = 0; outcome = "applied"; });
  it("stores a minimised payload for an event type we do not process (no token, URL or issuer)", async () => {
    const r = await send({ id: "evt-9", type: "payment_authorized", secret_token: "a-long-random-webhook-secret", live: false, data: card });
    expect(r.status).toBe(200);
    const text = JSON.stringify(stored);
    for (const s of ["token_fictional_123", "example.test", "Fictional Bank", "issuer", "a-long-random-webhook-secret"]) expect(text).not.toContain(s);
    expect(stored[0]).toMatchObject({ event_type: "payment_authorized", outcome: "ignored", payload: { id: "evt-9", type: "payment_authorized", live: false, data: { id: PAY, card_last4: "•••• 1111" } } });
  });
  it("stores a minimised payload for processed payment events too", async () => {
    await send({ id: "evt-1", type: "payment_paid", secret_token: "a-long-random-webhook-secret", live: false, data: card });
    expect(JSON.stringify(stored)).not.toContain("token_fictional_123");
  });
  it("keeps the one-time verification code (shown to staff for 30 minutes)", async () => {
    await send({ id: "evt-2", type: "webhook_verification", secret_token: "a-long-random-webhook-secret", data: { webhook_id: "w1", verification_code: "482913" } });
    expect(stored[0].payload).toEqual({ id: "evt-2", type: "webhook_verification", data: { webhook_id: "w1", verification_code: "482913" } });
  });
  it("answers 503 processing_retry while another request applies the payment, 200 otherwise", async () => {
    outcome = "processing";
    const r = await send({ id: "evt-3", type: "payment_paid", secret_token: "a-long-random-webhook-secret", live: false, data: card });
    expect(r.status).toBe(503); expect(await r.json()).toEqual({ accepted: false, reason: "processing_retry" });
    outcome = "applied";
    expect((await send({ id: "evt-3", type: "payment_paid", secret_token: "a-long-random-webhook-secret", live: false, data: card })).status).toBe(200);
  });
});
