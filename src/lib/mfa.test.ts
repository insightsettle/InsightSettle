import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { privileged: true } }));

import {
  aalFromClaims, cleanTotpCode, customerMfaState, customerStepUpRequired, MFA_REQUIRED_MESSAGE, mfaResetStep, releaseNeedsMfa, staffMfaState,
} from "./mfa";
import { isStaffWithMfa, requireStaffAccess } from "./staff-auth.server";

/** A fake signed-in context: has_role answers from the given role list; claims carry the JWT aal. */
function ctx(roles: string[], aal?: string) {
  return {
    userId: "00000000-0000-4000-8000-0000000000aa",
    claims: aal === undefined ? { sub: "x" } : { sub: "x", aal },
    supabase: { rpc: async (_fn: string, args: { _role: string }) => ({ data: roles.includes(args._role), error: null }) },
  };
}

describe("staff guard requires two-step verification (aal2)", () => {
  it("no factor yet (session is aal1, no aal claim at all): refused on the server, console shows the enrolment screen", async () => {
    await expect(requireStaffAccess(ctx(["admin", "staff"]))).rejects.toThrow(MFA_REQUIRED_MESSAGE);
    expect(staffMfaState({ isStaff: true, aal: aalFromClaims({ sub: "x" }), hasVerifiedFactor: false })).toBe("enroll");
  });

  it("factor enrolled but signed in with password only (aal1): refused, console shows the code screen", async () => {
    await expect(requireStaffAccess(ctx(["admin", "staff"], "aal1"), "admin")).rejects.toThrow(/Two-step verification is required/);
    await expect(requireStaffAccess(ctx(["staff", "finance"], "aal1"), "finance")).rejects.toThrow(/Two-step/);
    expect(staffMfaState({ isStaff: true, aal: "aal1", hasVerifiedFactor: true })).toBe("verify");
    expect(await isStaffWithMfa(ctx(["staff"], "aal1"))).toBe(false);
  });

  it("aal2: passes and returns the privileged client; capability rules still apply", async () => {
    await expect(requireStaffAccess(ctx(["admin", "staff"], "aal2"), "admin")).resolves.toEqual({ privileged: true });
    await expect(requireStaffAccess(ctx(["staff", "support"], "aal2"), "finance")).rejects.toThrow(/cannot take money actions/);
    expect(staffMfaState({ isStaff: true, aal: "aal2", hasVerifiedFactor: true })).toBe("ok");
    expect(await isStaffWithMfa(ctx(["staff"], "aal2"))).toBe(true);
  });

  it("a customer with aal2 is still not staff", async () => {
    await expect(requireStaffAccess(ctx([], "aal2"))).rejects.toThrow("Forbidden");
    expect(await isStaffWithMfa(ctx([], "aal2"))).toBe(false);
  });

  it("forged or odd aal values count as aal1", () => {
    expect(aalFromClaims({ aal: "AAL2" })).toBe("aal1");
    expect(aalFromClaims({ aal: ["aal2"] })).toBe("aal1");
    expect(aalFromClaims(null)).toBe("aal1");
  });
});

describe("customer extra protection (optional)", () => {
  it("no factor: nothing asked; factor + aal1: code screen and money steps need the code", () => {
    expect(customerMfaState({ aal: "aal1", hasVerifiedFactor: false })).toBe("ok");
    expect(customerMfaState({ aal: "aal1", hasVerifiedFactor: true })).toBe("verify");
    expect(customerStepUpRequired("aal1", true)).toBe(true);
    expect(customerStepUpRequired("aal2", true)).toBe(false);
    expect(customerStepUpRequired("aal1", false)).toBe(false);
  });

  it("release step-up setting is off by default and applies only above the amount", () => {
    expect(releaseNeedsMfa(9_000_000, null, "aal1")).toBe(false);
    expect(releaseNeedsMfa(50_000, 100_000, "aal1")).toBe(false);
    expect(releaseNeedsMfa(150_000, 100_000, "aal1")).toBe(true);
    expect(releaseNeedsMfa(150_000, 100_000, "aal2")).toBe(false);
  });

  it("codes are 6 digits", () => {
    expect(cleanTotpCode("123 456")).toBe("123456");
    expect(cleanTotpCode("12345")).toBeNull();
    expect(cleanTotpCode("12345a")).toBeNull();
  });
});

describe("staff factor reset (lost phone) is four-eyes", () => {
  const A = "a", B = "b", T = "t";
  it("nobody resets their own; the proposer cannot approve; a second admin can", () => {
    expect(mfaResetStep({ actorId: T, targetId: T, request: null }).kind).toBe("refuse");
    expect(mfaResetStep({ actorId: A, targetId: T, request: null }).kind).toBe("propose");
    expect(mfaResetStep({ actorId: A, targetId: T, request: { status: "proposed", proposed_by: A } }).kind).toBe("refuse");
    expect(mfaResetStep({ actorId: B, targetId: T, request: { status: "proposed", proposed_by: A } }).kind).toBe("approve");
    expect(mfaResetStep({ actorId: B, targetId: T, request: { status: "approved", proposed_by: A } }).kind).toBe("refuse");
  });
});
