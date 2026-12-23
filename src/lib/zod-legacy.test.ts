import { describe, expect, it } from "vitest";
import { z } from "zod";

import { legacyIssues } from "./zod-legacy";

describe("L9: API validation errors keep the zod 3 shape and wording", () => {
  it("maps zod 4 default messages back", () => {
    const schema = z.object({
      title: z.string().min(3), amount: z.number().max(5), currency: z.enum(["SAR", "BHD"]), url: z.string().url(),
      id: z.string().uuid(), name: z.string(), qty: z.number().int(), tags: z.array(z.string()).max(1),
      custom: z.string().min(2, "Give at least two letters"), items: z.array(z.object({ sku: z.string() })),
    }).strict();
    const r = schema.safeParse({ title: "x", amount: 9, currency: "USD", url: "nope", id: "1", qty: 1.5, tags: ["a", "b"], custom: "a", items: [{}], extra: 1 });
    expect(r.success).toBe(false);
    expect(legacyIssues(r.success ? [] : r.error.issues as any)).toEqual([
      { path: "title", message: "String must contain at least 3 character(s)" },
      { path: "amount", message: "Number must be less than or equal to 5" },
      { path: "currency", message: "Invalid enum value. Expected 'SAR' | 'BHD'" },
      { path: "url", message: "Invalid url" },
      { path: "id", message: "Invalid uuid" },
      { path: "name", message: "Required" },
      { path: "qty", message: "Expected integer, received float" },
      { path: "tags", message: "Array must contain at most 1 element(s)" },
      { path: "custom", message: "Give at least two letters" },
      { path: "items.0.sku", message: "Required" },
      { path: "", message: "Unrecognized key(s) in object: 'extra'" },
    ]);
  });
  it("parses the JSON message a server function throws (mobile API path)", () => {
    const e = z.object({ dealId: z.string().uuid() }).safeParse({ dealId: 5 });
    const parsed = JSON.parse((e as any).error.message);
    expect(legacyIssues(parsed)).toEqual([{ path: "dealId", message: "Expected string, received number" }]);
  });
});
