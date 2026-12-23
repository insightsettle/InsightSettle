/**
 * Party-triggered notices (security review F-14). A party can no longer write the title of a notification: the server
 * picks a fixed template for the event and shows the party's own words only as a clearly labelled, quoted excerpt.
 * Pure and browser-safe, for the server function and tests.
 */
export const PARTY_EVENTS = ["message", "evidence", "support"] as const;
export type PartyEvent = (typeof PARTY_EVENTS)[number];

/** Only these events may alert the Insight team. */
export const STAFF_ALERT_EVENTS: readonly PartyEvent[] = ["evidence", "support"];

/** Plain text only: no control characters or angle brackets, collapsed whitespace, bounded length. */
export function cleanExcerpt(text: string | null | undefined, max = 200): string | null {
  if (!text) return null;
  const clean = text.replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim();
  if (!clean) return null;
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

export function partyNotice(event: PartyEvent, side: "buyer" | "seller", ref: string, excerpt: string | null | undefined) {
  const who = `the ${side}`;
  const title =
    event === "message" ? `Message from ${who} on ${ref}`
      : event === "evidence" ? `Dispute evidence added by ${who} on ${ref}`
        : `Help requested by ${who} on ${ref}`;
  const quoted = cleanExcerpt(excerpt);
  const body = quoted ? `Written by ${who}, not by Insight: “${quoted}”` : null;
  return { title, body, kind: "party_message" as const };
}
