/**
 * Deal file upload rules (security review F-17, QA M2). Browser-safe. The storage bucket enforces the same type list and
 * a 100 MB ceiling on the server (migration 0039); a bucket has a single size limit, so the 10 MB limit for documents
 * and images is applied here.
 */
export const DEAL_FILE_VIDEO_TYPES = ["video/mp4", "video/quicktime", "video/webm"] as const;
export const DEAL_FILE_TYPES = [
  "application/pdf", "image/jpeg", "image/png", "image/webp", "image/heic", "image/gif",
  ...DEAL_FILE_VIDEO_TYPES,
  "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
] as const;
export const DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;
export const VIDEO_MAX_BYTES = 100 * 1024 * 1024;
/** For <input accept>. */
export const DEAL_FILE_ACCEPT = DEAL_FILE_TYPES.join(",");
export const EVIDENCE_ACCEPT = ["application/pdf", "image/jpeg", "image/png", "image/webp", "image/heic", "image/gif", ...DEAL_FILE_VIDEO_TYPES].join(",");

/** Null when the file may be uploaded, otherwise the reason. */
export function dealFileProblem(file: { type: string; size: number }): string | null {
  if (!(DEAL_FILE_TYPES as readonly string[]).includes(file.type))
    return "This file type is not accepted. Use PDF, Word, Excel, JPEG, PNG, WebP, HEIC, GIF, MP4, MOV or WebM.";
  const video = (DEAL_FILE_VIDEO_TYPES as readonly string[]).includes(file.type);
  if (file.size > (video ? VIDEO_MAX_BYTES : DOCUMENT_MAX_BYTES))
    return video ? "Each video must be 100 MB or smaller." : "Each file must be 10 MB or smaller.";
  return null;
}
