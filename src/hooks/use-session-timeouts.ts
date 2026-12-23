import { useEffect } from "react";

import { supabase } from "@/integrations/supabase/client";
import { decodeJwtPayload, idleTooLong, sessionTooOld, type SessionKind } from "@/lib/session-policy";

const KEY = "insight.lastActivity";
const EVENTS = ["pointerdown", "keydown", "scroll", "touchstart", "mousemove"] as const;

/**
 * Signs the user out after inactivity or when the session is older than its absolute lifetime (security review F-07).
 * Activity is shared between tabs through localStorage, so an active tab keeps the others signed in.
 */
export function useSessionTimeouts(kind: SessionKind, onExpire: (reason: "idle" | "absolute") => void) {
  useEffect(() => {
    if (typeof window === "undefined") return;
    let last = 0;
    const mark = () => {
      const now = Date.now();
      if (now - last < 15_000) return; // throttle writes
      last = now;
      try { window.localStorage.setItem(KEY, String(now)); } catch { /* storage unavailable */ }
    };
    mark();
    EVENTS.forEach((e) => window.addEventListener(e, mark, { passive: true }));
    let stopped = false;
    const check = async () => {
      if (stopped) return;
      let lastActivity: number | null = null;
      try { lastActivity = Number(window.localStorage.getItem(KEY)) || null; } catch { lastActivity = null; }
      if (idleTooLong(lastActivity, kind)) { stopped = true; onExpire("idle"); return; }
      const { data } = await supabase.auth.getSession();
      if (data.session && sessionTooOld(decodeJwtPayload(data.session.access_token), kind)) { stopped = true; onExpire("absolute"); }
    };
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
