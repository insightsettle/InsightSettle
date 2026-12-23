/**
 * Guard for the AI endpoints (security review F-15): a signed-in user, bound to a deal they are a party to (or staff),
 * and a per-user hourly quota. Deal content and documents sent here go to the AI provider (see STATUS.md).
 */
import { allowRequest, LIMITS } from "@/lib/rate-limit.server";

export type AiGuardResult = { ok: true; userId: string; admin: any } | { ok: false; response: Response };

const deny = (status: number, error: string): AiGuardResult => ({ ok: false, response: Response.json({ error }, { status }) });

async function verifiedUserId(request: Request): Promise<string | null> {
  const h = request.headers.get("authorization") ?? "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : "";
  if (!token || token.split(".").length !== 3) return null;
  const { createClient } = await import("@supabase/supabase-js");
  const sb = createClient(process.env["SUPABASE_URL"]!, process.env["SUPABASE_PUBLISHABLE_KEY"]!, {
    auth: { storage: undefined, persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await sb.auth.getClaims(token);
  return error || !data?.claims?.sub ? null : String(data.claims.sub);
}

/** Party (buyer or seller) of the deal, or staff. Pure, for tests. */
export function mayUseDeal(deal: { buyer_id?: string | null; seller_id?: string | null } | null, userId: string, isStaff: boolean) {
  if (isStaff) return true;
  return !!deal && (deal.buyer_id === userId || deal.seller_id === userId);
}

export async function guardAiRequest(request: Request, opts: { dealId?: string | null; staffOnly?: boolean; bucket: string }): Promise<AiGuardResult> {
  const userId = await verifiedUserId(request);
  if (!userId) return deny(401, "Please sign in to continue.");
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const admin = supabaseAdmin as any;
  const { data: roles, error: roleError } = await admin.from("user_roles").select("role").eq("user_id", userId).in("role", ["admin", "staff"]);
  if (roleError) return deny(500, "The request could not be checked.");
  const isStaff = (roles ?? []).length > 0;
  if (opts.staffOnly && !isStaff) return deny(403, "Forbidden");
  if (!opts.staffOnly) {
    if (!opts.dealId || !/^[0-9a-f-]{36}$/i.test(opts.dealId)) return deny(400, "Choose one of your deals first.");
    const { data: deal, error } = await admin.from("deals").select("id, buyer_id, seller_id").eq("id", opts.dealId).maybeSingle();
    if (error) return deny(500, "The request could not be checked.");
    if (!mayUseDeal(deal, userId, isStaff)) return deny(403, "You can analyse only deals you are part of.");
  }
  const rule = opts.staffOnly ? LIMITS.aiStaff : LIMITS.ai;
  if (!(await allowRequest(admin, userId, `ai:${opts.bucket}`, rule)))
    return deny(429, `AI analysis is limited to ${rule.limit} requests per hour. Please try again later.`);
  return { ok: true, userId, admin };
}
