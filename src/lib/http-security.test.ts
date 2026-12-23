import { describe, expect, it } from "vitest";

import { createRateLimiter, securityHeaders, tooManyRequests, withSecurityHeaders } from "./http-security";

describe("security headers", () => {
  it("production: HSTS, no framing at all, nosniff, referrer policy, report-only CSP", () => {
    const h = securityHeaders(new URL("https://insightsettle.com/pricing"));
    expect(h["Strict-Transport-Security"]).toBe("max-age=31536000");
    expect(h["X-Frame-Options"]).toBe("DENY");
    expect(h["Content-Security-Policy"]).toContain("frame-ancestors 'none'");
    expect(h["Content-Security-Policy"]).toContain("object-src 'none'");
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(h["Content-Security-Policy-Report-Only"]).toContain("default-src 'self'");
  });
  it("previews may be framed by the Lovable editor only; no HSTS over http", () => {
    const h = securityHeaders(new URL("http://localhost:8080/"));
    expect(h["X-Frame-Options"]).toBeUndefined();
    expect(h["Content-Security-Policy"]).toContain("frame-ancestors 'self' https://lovable.dev");
    expect(h["Strict-Transport-Security"]).toBeUndefined();
  });
  it("keeps headers a route already set and the body/status", async () => {
    const r = withSecurityHeaders(new Response("ok", { status: 201, headers: { "Referrer-Policy": "no-referrer" } }), new URL("https://insightsettle.com/"));
    expect(r.status).toBe(201);
    expect(r.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(r.headers.get("X-Frame-Options")).toBe("DENY");
    expect(await r.text()).toBe("ok");
  });
});

describe("rate limiting (public and auth-adjacent endpoints)", () => {
  it("limits per IP and endpoint, then recovers after the window", () => {
    const check = createRateLimiter([{ prefix: "/api/public/payment-return", limit: 3, windowMs: 1000 }]);
    for (let i = 0; i < 3; i++) expect(check("/api/public/payment-return", "1.1.1.1", 0).limited).toBe(false);
    expect(check("/api/public/payment-return", "1.1.1.1", 10)).toEqual({ limited: true, retryAfterSeconds: 1 });
    expect(check("/api/public/payment-return", "2.2.2.2", 10).limited).toBe(false);
    expect(check("/pricing", "1.1.1.1", 10).limited).toBe(false);
    expect(check("/api/public/payment-return", "1.1.1.1", 1500).limited).toBe(false);
  });
  it("answers 429 with Retry-After", () => {
    const r = tooManyRequests(7);
    expect(r.status).toBe(429);
    expect(r.headers.get("Retry-After")).toBe("7");
  });
});
