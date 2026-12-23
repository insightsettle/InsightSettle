/**
 * HTTP hardening applied to every server response in src/server.ts (safe, small changes):
 *  - security headers: HSTS (https only), nosniff, Referrer-Policy, Permissions-Policy, an ENFORCED minimal CSP
 *    (frame-ancestors, base-uri, object-src) and a REPORT-ONLY full CSP to tighten later without breaking the card form;
 *  - best-effort per-instance rate limits on public and auth-adjacent endpoints. A durable limit (edge rule or shared
 *    store) is still needed for production; this stops simple bursts on one instance.
 * Headers a route already set are never overwritten.
 */

export const PRODUCTION_HOSTS = new Set(["insightsettle.com", "www.insightsettle.com"]);
/** The Lovable editor shows previews in a frame; production pages are never framed. */
const PREVIEW_FRAME_ANCESTORS = "'self' https://lovable.dev https://*.lovable.dev https://*.lovable.app https://*.lovableproject.com";

const REPORT_ONLY_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://cdn.moyasar.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.moyasar.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://api.moyasar.com",
  "frame-src 'self' https:",
  "form-action 'self' https:",
  "object-src 'none'",
  "base-uri 'self'",
].join("; ");

export function securityHeaders(url: URL): Record<string, string> {
  const production = PRODUCTION_HOSTS.has(url.hostname);
  const h: Record<string, string> = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), interest-cohort=()",
    "Content-Security-Policy": `frame-ancestors ${production ? "'none'" : PREVIEW_FRAME_ANCESTORS}; base-uri 'self'; object-src 'none'`,
    "Content-Security-Policy-Report-Only": REPORT_ONLY_CSP,
  };
  if (production) h["X-Frame-Options"] = "DENY";
  // HSTS only over https; no includeSubDomains/preload until every subdomain is confirmed https-only.
  if (url.protocol === "https:") h["Strict-Transport-Security"] = "max-age=31536000";
  return h;
}

/** Returns a copy of the response with the security headers added (existing headers kept). */
export function withSecurityHeaders(response: Response, url: URL): Response {
  if (response.status === 101) return response;
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(securityHeaders(url))) if (!headers.has(k)) headers.set(k, v);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export type RateRule = { prefix: string; limit: number; windowMs: number };
/** Public and auth-adjacent endpoints. Cron-only and partner routes authenticate and limit themselves. */
export const RATE_RULES: readonly RateRule[] = [
  { prefix: "/api/public/payment-return", limit: 30, windowMs: 60_000 },
  { prefix: "/api/public/finance-webhook/", limit: 120, windowMs: 60_000 },
  { prefix: "/api/deal-risk", limit: 20, windowMs: 60_000 },
  { prefix: "/api/dispute-analysis", limit: 20, windowMs: 60_000 },
  { prefix: "/api/document-review", limit: 20, windowMs: 60_000 },
  { prefix: "/api/v1/", limit: 120, windowMs: 60_000 },
  { prefix: "/_serverFn", limit: 600, windowMs: 60_000 },
];

export function clientIp(request: Request): string {
  const h = request.headers;
  return (h.get("cf-connecting-ip") ?? h.get("x-real-ip") ?? h.get("x-forwarded-for")?.split(",")[0] ?? "unknown").trim().slice(0, 64);
}

export function createRateLimiter(rules: readonly RateRule[] = RATE_RULES, maxKeys = 10_000) {
  const hits = new Map<string, number[]>();
  return function check(path: string, ip: string, now = Date.now()): { limited: false } | { limited: true; retryAfterSeconds: number } {
    const rule = rules.find((r) => path.startsWith(r.prefix));
    if (!rule) return { limited: false };
    const key = `${rule.prefix}|${ip}`;
    const recent = (hits.get(key) ?? []).filter((t) => t > now - rule.windowMs);
    if (recent.length >= rule.limit) {
      hits.set(key, recent);
      return { limited: true, retryAfterSeconds: Math.max(1, Math.ceil((recent[0]! + rule.windowMs - now) / 1000)) };
    }
    recent.push(now);
    hits.set(key, recent);
    if (hits.size > maxKeys) for (const [k, v] of hits) { if (!v.some((t) => t > now - rule.windowMs)) hits.delete(k); if (hits.size <= maxKeys / 2) break; }
    return { limited: false };
  };
}

export function tooManyRequests(retryAfterSeconds: number): Response {
  return new Response(JSON.stringify({ error: { code: "rate_limited", message: "Too many requests. Wait a moment and try again." } }), {
    status: 429, headers: { "content-type": "application/json", "Retry-After": String(retryAfterSeconds) },
  });
}
