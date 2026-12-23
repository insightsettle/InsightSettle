/**
 * Audit attribution for server-side writes (security review F-08).
 * Server code writes with the service role, so auth.uid() is empty in the database and audit rows had no actor.
 * actorAdminClient(actorId) returns a service-role client whose requests carry the verified actor id and the end user's
 * IP address and user agent as headers. write_audit_log (migration 0056) reads them ONLY when the request is made with the
 * service role, so a browser cannot claim another actor by sending the header itself.
 * Only call it with an id the server has verified (context.userId after requireSupabaseAuth).
 */
import { createClient } from "@supabase/supabase-js";

import type { Database } from "@/integrations/supabase/types";

export const ACTOR_HEADER = "x-insight-actor";
export const IP_HEADER = "x-insight-ip";
export const UA_HEADER = "x-insight-ua";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** End-user IP (first X-Forwarded-For hop or the CDN header) and user agent of the current request, when known. */
export function requestMetaFrom(headers: Headers | null | undefined): { ip: string | null; ua: string | null } {
  if (!headers) return { ip: null, ua: null };
  const forwarded = headers.get("cf-connecting-ip") ?? headers.get("x-real-ip") ?? headers.get("x-forwarded-for")?.split(",")[0] ?? null;
  const ip = forwarded && /^[0-9a-fA-F:.]{3,45}$/.test(forwarded.trim()) ? forwarded.trim() : null;
  const ua = headers.get("user-agent");
  return { ip, ua: ua ? ua.replace(/[^\x20-\x7e]/g, "").slice(0, 300) : null };
}

async function currentRequestHeaders(): Promise<Headers | null> {
  try {
    const { getRequest } = await import("@tanstack/react-start/server");
    return getRequest()?.headers ?? null;
  } catch {
    return null;
  }
}

/** Headers that tag a service-role request with the actor. Pure, for tests. */
export function actorHeaders(actorId: string, meta: { ip: string | null; ua: string | null }): Record<string, string> {
  if (!UUID.test(actorId)) throw new Error("A verified actor id is required.");
  return {
    [ACTOR_HEADER]: actorId,
    ...(meta.ip ? { [IP_HEADER]: meta.ip } : {}),
    ...(meta.ua ? { [UA_HEADER]: meta.ua } : {}),
  };
}

function isNewSupabaseApiKey(value: string) {
  return value.startsWith("sb_publishable_") || value.startsWith("sb_secret_");
}

/** Service-role client whose writes are attributed to actorId in audit_logs. Falls back to the shared client without config. */
export async function actorAdminClient(actorId: string) {
  const url = process.env["SUPABASE_URL"];
  const key = process.env["SUPABASE_SERVICE_ROLE_KEY"];
  if (!url || !key || !UUID.test(actorId)) {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return supabaseAdmin;
  }
  const extra = actorHeaders(actorId, requestMetaFrom(await currentRequestHeaders()));
  return createClient<Database>(url, key, {
    global: {
      headers: extra,
      fetch: (input, init) => {
        const headers = new Headers(typeof Request !== "undefined" && input instanceof Request ? input.headers : undefined);
        if (init?.headers) new Headers(init.headers).forEach((v, k) => headers.set(k, v));
        // New Supabase API keys are opaque strings, not bearer JWTs (same rule as the generated server client).
        if (isNewSupabaseApiKey(key) && headers.get("Authorization") === `Bearer ${key}`) headers.delete("Authorization");
        headers.set("apikey", key);
        return fetch(input, { ...init, headers });
      },
    },
    auth: { storage: undefined, persistSession: false, autoRefreshToken: false },
  });
}
