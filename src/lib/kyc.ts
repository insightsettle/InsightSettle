import { supabase } from "@/integrations/supabase/client";
import { recordKycDocument } from "@/lib/kyc.functions";

export type KycDocument = {
  id: string;
  user_id: string;
  doc_type: string;
  file_path: string;
  file_name: string;
  status: string;
  review_note: string | null;
  created_at: string;
};

export const kycDocTypes = [
  { value: "national_id", label: "National ID / Iqama" },
  { value: "passport", label: "Passport" },
  { value: "commercial_register", label: "Commercial register" },
  { value: "bank_statement", label: "Bank statement" },
  { value: "other", label: "Other document" },
] as const;

export async function listMyKycDocuments() {
  const { data, error } = await supabase
    .from("kyc_documents")
    .select("*")
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data ?? []) as KycDocument[];
}

export async function uploadKycDocument(file: File, docType: string) {
  const { data: auth } = await supabase.auth.getUser();
  const uid = auth.user?.id;
  if (!uid) throw new Error("You need to sign in first.");
  if (file.size > 10 * 1024 * 1024) throw new Error("Each file must be 10 MB or smaller.");

  const safeName = file.name.replace(/[^\w.\-]+/g, "_").slice(0, 80);
  const path = `${uid}/${Date.now()}-${safeName}`;
  const upload = await supabase.storage.from("kyc-documents").upload(path, file, { upsert: false });
  if (upload.error) throw upload.error;

  // F-05: the document row is written by the server (always pending), never directly from the browser.
  await recordKycDocument({ data: { docType, filePath: path, fileName: safeName } });
}

/**
 * Withdraws an unreviewed upload. The record row goes first: if the database refuses (reviewed documents are retained,
 * migration 0052), the file is kept, so retained evidence is never removed by a failed withdrawal.
 */
export async function deleteKycDocument(doc: KycDocument) {
  const { error } = await supabase.from("kyc_documents").delete().eq("id", doc.id);
  if (error) throw error;
  await supabase.storage.from("kyc-documents").remove([doc.file_path]);
}

export async function kycDocumentUrl(path: string) {
  const { data, error } = await supabase.storage
    .from("kyc-documents")
    .createSignedUrl(path, 60 * 10);
  if (error) throw error;
  return data.signedUrl;
}

// Staff review moved to src/lib/kyc-review.functions.ts (server functions behind the staff guard).
