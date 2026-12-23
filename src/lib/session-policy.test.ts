import { describe, expect, it } from "vitest";

import { authTimeFromClaims, decodeJwtPayload, effectiveLastActivity, idleTooLong, SESSION_LIMITS, sessionTooOld } from "./session-policy";
import { assertStaffSessionFresh } from "./staff-session.server";

describe("F-07 session policy", () => {
  const now = Date.parse("2026-12-23T12:00:00Z");
  const at = (hoursAgo: number) => Math.floor((now - hoursAgo * 3_600_000) / 1000);
  it("uses the newest authentication time (MFA step after password counts)", () => {
    expect(authTimeFromClaims({ amr: [{ method: "totp", timestamp: 200 }, { method: "password", timestamp: 100 }] })).toBe(200);
    expect(authTimeFromClaims({})).toBeNull();
  });
  it("staff sessions end after 12 hours, member sessions after 7 days", () => {
    expect(SESSION_LIMITS.staff).toEqual({ idleMinutes: 15, absoluteHours: 12 });
    expect(sessionTooOld({ amr: [{ timestamp: at(11) }] }, "staff", now)).toBe(false);
    expect(sessionTooOld({ amr: [{ timestamp: at(13) }] }, "staff", now)).toBe(true);
    expect(sessionTooOld({ amr: [{ timestamp: at(13) }] }, "member", now)).toBe(false);
    expect(sessionTooOld({ amr: [{ timestamp: at(24 * 8) }] }, "member", now)).toBe(true);
  });
  it("inactivity: 15 minutes for staff, 30 for members", () => {
    expect(idleTooLong(now - 16 * 60_000, "staff", now)).toBe(true);
    expect(idleTooLong(now - 16 * 60_000, "member", now)).toBe(false);
    expect(idleTooLong(now - 31 * 60_000, "member", now)).toBe(true);
    expect(idleTooLong(null, "staff", now)).toBe(false);
  });
  it("reads the amr claim from an access token", () => {
    const payload = btoa(JSON.stringify({ sub: "u", amr: [{ method: "password", timestamp: 5 }] })).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
    expect(authTimeFromClaims(decodeJwtPayload(`x.${payload}.y`))).toBe(5);
    expect(decodeJwtPayload("garbage")).toBeNull();
  });
  it("M3: a staff token without a sign-in time counts as expired; a member token does not", () => {
    expect(sessionTooOld({}, "staff", now)).toBe(true);
    expect(sessionTooOld({}, "member", now)).toBe(false);
  });
  it("M3: stored activity is judged before new activity, but a fresh sign-in is never idle", () => {
    const signIn = Math.floor(now / 1000) - 60;
    expect(idleTooLong(effectiveLastActivity(now - 2 * 3_600_000, signIn), "staff", now)).toBe(false); // signed in a minute ago
    expect(idleTooLong(effectiveLastActivity(now - 2 * 3_600_000, signIn - 7200), "staff", now)).toBe(true); // reopened idle tab
    expect(effectiveLastActivity(null, null)).toBeNull();
  });
});

describe("M3 server-side staff session check", () => {
  const nowS = Math.floor(Date.now() / 1000);
  const claims = { sub: "00000000-0000-4000-8000-0000000000a1", session_id: "s-1", amr: [{ method: "password", timestamp: nowS - 60 }] };
  const db = (result: { data?: unknown; error?: unknown }, seen: any[] = []) => ({ rpc: async (name: string, args: unknown) => { seen.push([name, args]); return result; } });
  it("touches the session with the 15-minute limit and accepts a live session", async () => {
    const seen: any[] = [];
    await expect(assertStaffSessionFresh(claims, db({ data: true, error: null }, seen))).resolves.toBeUndefined();
    expect(seen[0]).toEqual(["sec_staff_session_touch", { _session: "s-1", _user: claims.sub, _idle_seconds: 900 }]);
  });
  it("refuses an idle session, a missing session id, a missing sign-in time, a too-old session and database errors", async () => {
    await expect(assertStaffSessionFresh(claims, db({ data: false, error: null }))).rejects.toThrow(/expired/);
    await expect(assertStaffSessionFresh({ ...claims, session_id: undefined }, db({ data: true }))).rejects.toThrow(/expired/);
    await expect(assertStaffSessionFresh({ ...claims, amr: undefined }, db({ data: true }))).rejects.toThrow(/expired/);
    await expect(assertStaffSessionFresh({ ...claims, amr: [{ timestamp: nowS - 13 * 3600 }] }, db({ data: true }))).rejects.toThrow(/expired/);
    await expect(assertStaffSessionFresh(claims, db({ data: null, error: { code: "57014", message: "timeout" } }))).rejects.toThrow(/expired/);
  });
  it("before migration 0041 the inactivity check is skipped (absolute limit still applies)", async () => {
    await expect(assertStaffSessionFresh(claims, db({ data: null, error: { code: "PGRST202", message: "not found" } }))).resolves.toBeUndefined();
  });
});
