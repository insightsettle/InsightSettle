import { describe, expect, it } from "vitest";

import { authTimeFromClaims, decodeJwtPayload, idleTooLong, SESSION_LIMITS, sessionTooOld } from "./session-policy";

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
});
