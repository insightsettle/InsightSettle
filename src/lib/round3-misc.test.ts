import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { template as securityNotice } from "./email-templates/security-notice";
import { mfaOwnerNotice } from "./mfa";

/** QA round 3 regressions that need no database. Fictional data only. */
describe("L-d: the owner's completion notice says 'sessions ended' only when revoking them worked", () => {
  it("in-app text", () => {
    expect(mfaOwnerNotice("completed", true).body).toMatch(/sessions were ended/);
    const failed = mfaOwnerNotice("completed", false).body;
    expect(failed).not.toMatch(/sessions were ended/);
    expect(failed).toMatch(/within an hour/);
    expect(mfaOwnerNotice("requested").body).toMatch(/Nothing changes/);
  });
  it("email text (Arabic and English) follows the same rule", () => {
    const render = (sessionsEnded: boolean) => (securityNotice.component({ event: "completed", sessionsEnded }) as any).props as { ar: { paragraphs: string[] }; en: { paragraphs: string[] } };
    expect(render(true).en.paragraphs[0]).toMatch(/sessions were ended/);
    expect(render(false).en.paragraphs[0]).toMatch(/within an hour/);
    expect(render(false).en.paragraphs[0]).not.toMatch(/sessions were ended/);
    expect(render(true).ar.paragraphs[0]).toMatch(/أُنهيت جلساتك/);
    expect(render(false).ar.paragraphs[0]).toMatch(/خلال ساعة/);
  });
  it("completeReset passes the revoke result to the notice and the email", () => {
    const src = readFileSync(new URL("./security.functions.ts", import.meta.url), "utf8");
    expect(src).toMatch(/notifyOwner\(db, request\.target_user_id, "completed", sessions\.revoked\)/);
    expect(src).toMatch(/templateData: \{ event, sessionsEnded \}/);
    expect(src.indexOf("const sessions = await revokeSessions")).toBeLessThan(src.indexOf('"completed", sessions.revoked'));
  });
});

describe("L-b: cancelDeal confirms every refund the locked step recorded", () => {
  it("uses refund_ids (one refund per confirmed funding)", () => {
    const src = readFileSync(new URL("./operations.functions.ts", import.meta.url), "utf8");
    const fn = src.slice(src.indexOf("export const cancelDeal"));
    const guards = readFileSync(new URL("./money-guards.server.ts", import.meta.url), "utf8");
    expect(guards).toMatch(/row\?\.refund_ids\?\.length \? row\.refund_ids/);
    expect(fn).toMatch(/simConfirm\(db, notify, refundIds\)/);
  });
});

describe("M1: milestone and retention auto-release check the AML block", () => {
  it("both loops call autoReleaseBlocked before creating a release", () => {
    const src = readFileSync(new URL("./milestones.server.ts", import.meta.url), "utf8");
    const jobs = src.slice(src.indexOf("export async function runMilestoneJobs"));
    expect(jobs.indexOf("autoReleaseBlocked(admin, deal.id)")).toBeLessThan(jobs.indexOf("createMilestoneRelease("));
    expect(jobs.lastIndexOf("autoReleaseBlocked(admin, deal.id)")).toBeLessThan(jobs.indexOf("RETENTION-RELEASE"));
    expect(jobs.match(/autoReleaseBlocked\(admin, deal\.id\)/g)).toHaveLength(2);
  });
});
