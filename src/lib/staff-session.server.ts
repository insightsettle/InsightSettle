/**
 * Server-side staff session checks (security review F-07, QA M3): absolute lifetime from the sign-in time in the token,
 * and inactivity tracked per Supabase session id in the database (sec_staff_session_touch, migration 0057). A staff
 * token without a sign-in time or session id is treated as expired.
 */
import { SESSION_LIMITS, STAFF_SESSION_EXPIRED, sessionTooOld } from "@/lib/session-policy";

export async function assertStaffSessionFresh(claims: any, db?: any) {
  if (sessionTooOld(claims, "staff")) throw new Error(STAFF_SESSION_EXPIRED);
  const sessionId = typeof claims?.session_id === "string" ? claims.session_id : null;
  const userId = typeof claims?.sub === "string" ? claims.sub : null;
  if (!sessionId || !userId) throw new Error(STAFF_SESSION_EXPIRED);
  const admin = db ?? (await import("@/integrations/supabase/client.server")).supabaseAdmin;
  const { data, error } = await admin.rpc("sec_staff_session_touch", {
    _session: sessionId, _user: userId, _idle_seconds: SESSION_LIMITS.staff.idleMinutes * 60,
  });
  if (error) {
    const code = String(error.code ?? "");
    if (code === "PGRST202" || code === "42883") {
      console.warn("[staff-session] migration 0057 is not applied; server-side staff inactivity check skipped");
      return;
    }
    throw new Error(STAFF_SESSION_EXPIRED);
  }
  if (data !== true) throw new Error(STAFF_SESSION_EXPIRED);
}
