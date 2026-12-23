/**
 * Staff identity-document review on the server (behind requireStaffAccess, so two-step is required). The console no
 * longer reads or writes kyc_documents or the identity files from the browser.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

async function staff(context: any, capability: "read" | "support") {
  const { requireStaffAccess } = await import("./staff-auth.server");
  return (await requireStaffAccess(context, capability)) as any;
}

export const staffListKycDocuments = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const db = await staff(context, "read");
    const { data, error } = await db.from("kyc_documents").select("id, user_id, doc_type, file_path, file_name, status, review_note, created_at").order("created_at", { ascending: false }).limit(1000);
    if (error) throw new Error(error.message);
    return (data ?? []) as { id: string; user_id: string; doc_type: string; file_path: string; file_name: string; status: string; review_note: string | null; created_at: string }[];
  });

export const staffReviewKycDocument = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ id: z.string().uuid(), status: z.enum(["approved", "rejected"]), note: z.string().trim().max(1000) }).parse(i))
  .handler(async ({ context, data }) => {
    const db = await staff(context, "support");
    const { data: doc, error: readError } = await db.from("kyc_documents").select("id, status").eq("id", data.id).maybeSingle();
    if (readError) throw new Error(readError.message);
    if (!doc) throw new Error("Document not found.");
    const { error } = await db.from("kyc_documents").update({ status: data.status, review_note: data.note || null, reviewed_by: context.userId, reviewed_at: new Date().toISOString() }).eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

/** Short-lived signed link to a document file (10 minutes). */
export const staffKycDocumentUrl = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ id: z.string().uuid() }).parse(i))
  .handler(async ({ context, data }) => {
    const db = await staff(context, "read");
    const { data: doc, error } = await db.from("kyc_documents").select("file_path").eq("id", data.id).maybeSingle();
    if (error) throw new Error(error.message);
    if (!doc) throw new Error("Document not found.");
    const signed = await db.storage.from("kyc-documents").createSignedUrl(doc.file_path, 600);
    if (signed.error) throw new Error(signed.error.message);
    return { url: signed.data.signedUrl as string };
  });
