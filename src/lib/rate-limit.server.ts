/**
 * Per-user rate limit (security review F-14, F-15), backed by the service-only sec_rate_limit_hit function (migration
 * 0057) so it holds across server instances. Until 0057 is applied the limit is skipped with a warning (the endpoints
 * still require a signed-in user); any other database error refuses the request.
 */
export const LIMITS = {
  /** AI analysis endpoints: each call sends deal data to the AI provider and costs money. */
  ai: { limit: 10, windowSeconds: 3600 },
  /** Staff AI risk review of many deals at once. */
  aiStaff: { limit: 30, windowSeconds: 3600 },
  /** Party-triggered notifications to the counterparty (and staff), per deal. */
  partyNotify: { limit: 20, windowSeconds: 600 },
} as const;

export async function allowRequest(admin: any, userId: string, bucket: string, rule: { limit: number; windowSeconds: number }): Promise<boolean> {
  const { data, error } = await admin.rpc("sec_rate_limit_hit", { _user: userId, _bucket: bucket.slice(0, 120), _limit: rule.limit, _window_seconds: rule.windowSeconds });
  if (!error) return data === true;
  const code = String(error.code ?? "");
  if (code === "PGRST202" || code === "42883") {
    console.warn("[rate-limit] migration 0045_0057_sec_four_eyes_limits_cleanup is not applied; limit skipped");
    return true;
  }
  console.error(`[rate-limit] ${String(error.message ?? error)}`);
  return false;
}
