/** Constant-time comparison of a bearer token with a secret (security review F-23). Both sides are hashed first so their
 *  lengths never leak through timing. */
import { createHash, timingSafeEqual } from "node:crypto";

export function bearerMatches(authorization: string | null | undefined, secret: string | null | undefined): boolean {
  if (!secret) return false;
  const token = /^Bearer\s+(\S+)$/i.exec(authorization ?? "")?.[1];
  if (!token) return false;
  const digest = (v: string) => createHash("sha256").update(v, "utf8").digest();
  return timingSafeEqual(digest(token), digest(secret));
}
