import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";

/** Runs the real migrations 0041 (tables) and 0043 (cleanup) on an isolated PostgreSQL-compatible database. */
let db: PGlite;
const sql = (f: string) => readFileSync(new URL(`../../drizzle/migrations/${f}`, import.meta.url), "utf8");
const source = { type: "creditcard", company: "visa", name: "Test Buyer", number: "4111-11XX-XXXX-1111", token: "token_fictional_123", transaction_url: "https://example.test/3ds", gateway_id: "gw_1", reference_number: "ref_1", authorization_code: "auth_1", response_code: "00", message: "APPROVED", issuer_name: "Fictional Bank", issuer_country: "SA", issuer_card_type: "credit", issuer_card_category: "classic" };
const removedTop = { ip: "203.0.113.7", callback_url: "https://example.test/cb" };
const payment = { id: "pay-1", status: "paid", amount: 206000, currency: "SAR", created_at: "2026-12-05T23:30:00Z", description: "INSIGHT deal DL-1", metadata: { deal_id: "d", quote_id: "q" }, source };
const stored = { ...payment, ...removedTop };
const kept = { type: "creditcard", company: "visa", number: "4111-11XX-XXXX-1111", gateway_id: "gw_1", message: "APPROVED" };

beforeAll(async () => {
  db = new PGlite();
  await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;");
  await db.exec(sql("0041_moyasar_sandbox.sql"));
  await db.query("INSERT INTO provider_payments(provider, provider_payment_id, status, response, updated_at) VALUES ('moyasar','pay-1','applied',$1::jsonb,'2026-12-05T23:31:00Z'), ('moyasar','pay-2','failed',$2::jsonb,'2026-12-05T23:32:00Z'), ('moyasar','pay-3','applied',$3::jsonb,'2026-12-05T23:33:00Z')",
    [JSON.stringify(stored), JSON.stringify({ ...stored, id: "pay-2", transaction_url: "https://example.test/top", source: "not-an-object" }), JSON.stringify({ id: "pay-3", status: "paid", name: "kept-top-level", metadata: {}, card_last4: "•••• 1111" })]);
  await db.query("INSERT INTO provider_webhook_events(provider, event_id, event_type, payload) VALUES ('moyasar','evt-1','payment_paid',$1::jsonb), ('moyasar','evt-2','webhook_verification',$2::jsonb)",
    [JSON.stringify({ id: "evt-1", type: "payment_paid", live: false, data: stored }), JSON.stringify({ id: "evt-2", type: "webhook_verification", data: { webhook_id: "w1", verification_code: "482913" } })]);
  await db.exec(sql("0043_strip_card_details_from_provider_payloads.sql"));
});
afterAll(async () => { await db.close(); });

it("strips token, transaction_url, issuer fields, cardholder name, ip, authorization/reference/response codes and callback_url; keeps everything else", async () => {
  const rows = (await db.query<{ provider_payment_id: string; status: string; response: any; updated_at: Date }>("SELECT provider_payment_id, status, response, updated_at FROM provider_payments ORDER BY 1")).rows;
  expect(rows[0]!.response).toEqual({ ...payment, source: kept });
  expect(rows[0]!.status).toBe("applied");
  expect(rows[0]!.updated_at.toISOString()).toBe("2026-12-05T23:31:00.000Z");
  expect(rows[1]!.response).toEqual({ ...payment, id: "pay-2", source: "not-an-object" });
  expect(rows[2]!.response).toEqual({ id: "pay-3", status: "paid", name: "kept-top-level", metadata: {}, card_last4: "•••• 1111" });
});

it("strips the same fields from stored webhook events and leaves other events unchanged", async () => {
  const rows = (await db.query<{ event_id: string; payload: any }>("SELECT event_id, payload FROM provider_webhook_events ORDER BY 1")).rows;
  expect(rows[0]!.payload).toEqual({ id: "evt-1", type: "payment_paid", live: false, data: { ...payment, source: kept } });
  expect(rows[1]!.payload).toEqual({ id: "evt-2", type: "webhook_verification", data: { webhook_id: "w1", verification_code: "482913" } });
  expect(JSON.stringify(rows)).not.toMatch(/token_fictional|example\.test|Fictional Bank|issuer|Test Buyer|203\.0\.113\.7|auth_1|ref_1|response_code|callback_url/);
});

it("is safe to run twice", async () => {
  const read = async () => JSON.stringify([(await db.query("SELECT response, status, updated_at FROM provider_payments ORDER BY provider_payment_id")).rows, (await db.query("SELECT payload FROM provider_webhook_events ORDER BY event_id")).rows]);
  const before = await read();
  await db.exec(sql("0043_strip_card_details_from_provider_payloads.sql"));
  expect(await read()).toBe(before);
});
