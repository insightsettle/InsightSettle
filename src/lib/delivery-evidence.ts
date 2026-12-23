/**
 * Delivery evidence for the automatic release (security review F-16). Mirrors sec_has_delivery_evidence (migration 0038):
 * either the shipment has a carrier tracking number recorded with it, or the seller (not the buyer) uploaded a
 * proof-of-delivery or shipping document. A delivery confirmed without evidence is shown as declared by the seller and
 * is released only when the buyer confirms.
 */
/** A tracking value needs at least this many letters or digits to count as evidence. */
export const MIN_TRACKING_CHARS = 6;

export const DELIVERY_EVIDENCE_CATEGORIES = ["delivery_proof", "shipping_document"] as const;

type DealLike = { buyer_id?: string | null; shipping_status?: string | null; shipped_at?: string | null; shipping_tracking?: string | null };
type FileLike = { category?: string | null; uploaded_by?: string | null };

export function hasDeliveryEvidence(deal: DealLike, files: FileLike[]): boolean {
  const tracked = deal.shipping_status !== "not_required" && !!deal.shipped_at && String(deal.shipping_tracking ?? "").replace(/[^A-Za-z0-9]/g, "").length >= MIN_TRACKING_CHARS;
  const proof = files.some((f) => (DELIVERY_EVIDENCE_CATEGORIES as readonly string[]).includes(String(f.category)) && !!f.uploaded_by && f.uploaded_by !== deal.buyer_id);
  return tracked || proof;
}
