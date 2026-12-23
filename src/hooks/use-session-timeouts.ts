import { useEffect } from "react";

import { supabase } from "@/integrations/supabase/client";
import { authTimeFromClaims, decodeJwtPayload, effectiveLastActivity, idleTooLong, sessionTooOld, type SessionKind } from "@/lib/session-policy";

const KEY = "insight.lastActivity";
const EVENTS = ["pointerdown", "keydown", "scroll", "touchstart", "mousemove"] as const;

/**
 * Signs the user out after inactivity or when the session is older than its absolute lifetime (security review F-07).
 * Activity is shared between tabs through localStorage, so an active tab keeps the others signed in. The stored time is
 * checked BEFORE this tab records new activity, so reopening an idle tab cannot revive the session (QA M3).
 */
export function useSessionTimeouts(kind: SessionKind, onExpire: (reason: "idle" | "absolute") => void) {
  useEffect(() => {
    if (typeof window === "undefined") return;
    let stopped = false;
    let last = 0;
    const stored = () => { try { return Number(window.localStorage.getItem(KEY)) || null; } catch { return null; } };
    const mark = () => {
      if (stopped) return;
      const now = Date.now();
      if (now - last < 15_000) return; // throttle writes
      last = now;
      try { window.localStorage.setItem(KEY, String(now)); } catch { /* storage unavailable */ }
    };
    const check = async () => {
      if (stopped) return true;
      const { data } = await supabase.auth.getSession();
      if (!data.session) return false;
      const claims = decodeJwtPayload(data.session.access_token);
      if (sessionTooOld(claims, kind)) { stopped = true; onExpire("absolute"); return true; }
      if (idleTooLong(effectiveLastActivity(stored(), authTimeFromClaims(claims)), kind)) { stopped = true; onExpire("idle"); return true; }
      return false;
    };
    // Check first; only an unexpired session starts recording activity.
    void check().then((expired) => {
      if (expired || stopped) return;
      mark();
      EVENTS.forEach((e) => window.addEventListener(e, mark, { passive: true }));
    });
    const timer = window.setInterval(() => void check(), 30_000);
    const onVisible = () => { if (document.visibilityState === "visible") void check(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      EVENTS.forEach((e) => window.removeEventListener(e, mark));
    };
  }, [kind, onExpire]);
}
