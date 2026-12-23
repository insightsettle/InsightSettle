/**
 * KYC writes that used to go straight from the browser to the database (security review F-04, F-05, F-08).
 * - Members record an uploaded identity document (always pending; the file must be in their own folder).
 * - Members whose identity is verified ask for re-verification before changing identity details.
 * Staff review lives in kyc-review.functions.ts (staff guard with two-step verification, attributed writes).
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export const KYC_DOC_TYPES = ["national_id", "passport", "commercial_register", "bank_statement", "other"] as const;

/** A storage path inside the member's own KYC folder: "<uid>/<name>", no traversal. Pure, for tests. */
export function ownKycPath(userId: string, path: string) {
  return path.startsWith(`${userId}/`) && !path.includes("..") && !path.includes("//") && path.length <= 300 && /^[\w.\-/]+$/.test(path);
}

export const recordKycDocument = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: { docType: string; filePath: string; fileName: string }) =>
    z.object({ docType: z.enum(KYC_DOC_TYPES), filePath: z.string().min(3).max(300), fileName: z.string().min(1).max(120) }).parse(i))
  .handler(async ({ data, context }) => {
    if (!ownKycPath(context.userId, data.filePath)) throw new Error("The document must be uploaded to your own folder.");
    const { actorAdminClient } = await import("@/lib/audit-actor.server");
    const db = (await actorAdminClient(context.userId)) as any;
    const folder = data.filePath.slice(0, data.filePath.lastIndexOf("/"));
    const name = data.filePath.slice(data.filePath.lastIndexOf("/") + 1);
    const { data: listed, error: listError } = await db.storage.from("kyc-documents").list(folder, { search: name, limit: 5 });
    if (listError || !(listed ?? []).some((o: any) => o.name === name)) throw new Error("The uploaded file was not found. Upload it again.");
    const { error } = await db.from("kyc_documents").insert({
      user_id: context.userId, doc_type: data.docType, file_path: data.filePath, file_name: data.fileName.replace(/[^\w.\-]+/g, "_").slice(0, 80),
      status: "pending",
    });
    if (error) throw new Error("The document could not be recorded. Please try again.");
    return { ok: true };
  });

export const requestReverification = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: { reason: string }) => z.object({ reason: z.string().trim().min(5).max(500) }).parse(i))
  .handler(async ({ data, context }) => {
    const { actorAdminClient } = await import("@/lib/audit-actor.server");
    const db = (await actorAdminClient(context.userId)) as any;
    const { data: profile, error } = await db.from("profiles").select("id, verification_status").eq("id", context.userId).maybeSingle();
    if (error) throw error;
    if (!profile) throw new Error("Profile not found.");
    if (profile.verification_status !== "verified") return { ok: true, status: profile.verification_status as string };
    const { error: updateError } = await db.from("profiles").update({ verification_status: "pending" }).eq("id", context.userId).eq("verification_status", "verified");
    if (updateError) throw updateError;
    const { error: auditError } = await db.from("audit_logs").insert({
      user_id: context.userId, action: "KYC_REVERIFICATION_REQUESTED", entity: "profiles", entity_id: context.userId,
      old_value: { verification_status: "verified" }, new_value: { verification_status: "pending", reason: data.reason },
    });
    if (auditError) throw auditError;
    const notify = await import("@/lib/notify.server");
    await notify.notifyUsers(db, {
      title: "Identity re-verification requested", body: `A member asked to change verified identity details: ${data.reason}`.slice(0, 600),
      kind: "staff", recipients: await notify.staffUserIds(db),
    });
    return { ok: true, status: "pending" };
  });
