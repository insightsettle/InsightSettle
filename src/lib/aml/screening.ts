/**
 * Provider-agnostic screening (sanctions, PEP, internal watchlist, high-risk countries).
 *
 * Insight collects data, screens, flags and gives the licensed partner and staff the evidence and case tools. The partner
 * (bank or PSP) holds the funds and owns the AML/CFT programme. A screening produces "clear" or "potential_match"; only a
 * person (two staff members, four-eyes) can turn a potential match into "confirmed_match" or discount it.
 *
 * Providers:
 *  - localListProvider: lists stored in aml_list_entries, uploaded by staff as CSV (audited).
 *  - externalVendorStub: placeholder for a future commercial screening vendor adapter; NOT CONNECTED, never reports clear.
 */
import { matchTokens, nameTokens, normalizeName, skeleton } from "./normalize";

export const LIST_CATEGORIES = ["sanctions", "pep", "internal_watchlist", "high_risk_country"] as const;
export type ListCategory = (typeof LIST_CATEGORIES)[number];
export const NAME_CATEGORIES: readonly ListCategory[] = ["sanctions", "pep", "internal_watchlist"];

export type ListEntry = {
  id: string; list_code: string; category: ListCategory; name: string; aliases: string[];
  country: string | null; date_of_birth: string | null; reference: string | null; active: boolean;
};

export type SubjectKind = "person" | "business" | "authorised_person" | "payout_account";
/** country = residence (high-risk-country flag only); nationality = ISO 3166 alpha-2 code (compared with list entries). */
export type ScreeningSubject = { userId: string; kind: SubjectKind; name: string; country: string | null; nationality?: string | null; dateOfBirth?: string | null };

export type MatchStrength = "strong" | "review";
export type ScreeningMatch = {
  entryId: string; listCode: string; category: ListCategory; subjectKind: SubjectKind; subjectName: string;
  /** The entry's main name (suppression key), and the name or alias that matched. */
  entryName: string; matchedName: string; score: number; basis: "name" | "country"; reference: string | null;
  strength?: MatchStrength; dob?: "match" | "conflict" | "unknown"; nationality?: "match" | "conflict" | "unknown"; severity?: "high" | "medium" | "low";
};

export type ScreeningResult = "clear" | "potential_match" | "confirmed_match";
export type ScreeningOutcome =
  | { provider: string; connected: true; result: "clear" | "potential_match"; matches: ScreeningMatch[]; topScore: number; flags: { pep: boolean; highRiskCountry: boolean } }
  | { provider: string; connected: false; result: "not_connected"; message: string };

export interface ScreeningProvider {
  readonly id: string;
  readonly label: string;
  readonly connected: boolean;
  screen(subjects: ScreeningSubject[]): Promise<ScreeningOutcome>;
}

/** Review threshold: a weaker match creates an alert for staff review, without holding money. */
export const DEFAULT_MATCH_THRESHOLD = 0.88;
/** Across scripts (Arabic vs Latin) the skeleton scores are capped, so the review threshold is lower. */
export const DEFAULT_CROSS_SCRIPT_REVIEW_THRESHOLD = 0.8;
/** Hold threshold: a money hold needs at least this score AND every listed token present (see matchStrength). */
export const DEFAULT_HOLD_THRESHOLD = 0.95;
export const HOLD_TOKEN_MINIMUM = 0.9;

function country2(c: string | null | undefined): string | null {
  const v = String(c ?? "").trim().toUpperCase();
  return /^[A-Z]{2}$/.test(v) ? v : null;
}

type Evidence = "match" | "conflict" | "unknown";
/**
 * Strength of one name match.
 *  strong (opens a case with a money hold, high severity; sanctions and internal watchlists only):
 *    - the SAME date of birth with score ≥ 0.85 and every listed token ≥ 0.8. A date-of-birth match outweighs a missing,
 *      uncertain or different nationality (dual nationality, residence data) and the word order; or
 *    - no date of birth on one side: score ≥ holdThreshold, every listed token ≥ HOLD_TOKEN_MINIMUM, the same word order,
 *      no contradicting nationality, and the same nationality code or a full same-script name of at least three tokens.
 *  review (alert only, no hold): any other match ≥ the review threshold (lower across scripts) with every listed
 *    token ≥ 0.8. A different date of birth rules a match out. PEP matches are never "strong" (enhanced due diligence).
 * Residence is never used as nationality.
 */
export function matchStrength(m: { score: number; entryCoverage: number; entryTokens: number; crossScript: boolean; ordered?: boolean }, ctx: {
  category: ListCategory; dob: Evidence; nationality: Evidence; holdThreshold: number; reviewThreshold: number; crossScriptReviewThreshold?: number;
}): MatchStrength | null {
  if (ctx.dob === "conflict") return null;
  const byDob = ctx.dob === "match" && m.score >= 0.85 && m.entryCoverage >= 0.8;
  const byName = ctx.nationality !== "conflict" && m.ordered !== false && m.score >= ctx.holdThreshold && m.entryCoverage >= HOLD_TOKEN_MINIMUM
    && (ctx.nationality === "match" || (m.entryTokens >= 3 && !m.crossScript));
  const strong = byDob || byName;
  if (strong && ctx.category !== "pep") return "strong";
  const review = m.crossScript ? (ctx.crossScriptReviewThreshold ?? DEFAULT_CROSS_SCRIPT_REVIEW_THRESHOLD) : ctx.reviewThreshold;
  if (strong || (m.score >= review && m.entryCoverage >= 0.8)) return "review";
  return null;
}

/** First consonant of each token's skeleton (the same across Arabic and Latin spellings), used to pre-filter entries. */
function tokenKeys(tokens: string[]): string[] {
  return tokens.map((t) => skeleton(t).charAt(0) || "*");
}

/**
 * Matches subjects against stored lists. Name categories need a fuzzy score; country entries flag only.
 * Performance: the list is indexed once by token keys; only entries whose every token (all but one for 3+ tokens) has a
 * key present in the screened name are scored (a token without a similar first consonant cannot reach the 0.8 minimum).
 */
export function localListProvider(entries: readonly ListEntry[], opts: { threshold?: number; holdThreshold?: number; crossScriptReviewThreshold?: number } = {}): ScreeningProvider {
  const reviewThreshold = opts.threshold ?? DEFAULT_MATCH_THRESHOLD;
  const holdThreshold = opts.holdThreshold ?? DEFAULT_HOLD_THRESHOLD;
  const crossScriptReviewThreshold = opts.crossScriptReviewThreshold ?? DEFAULT_CROSS_SCRIPT_REVIEW_THRESHOLD;
  const active = entries.filter((e) => e.active);
  const countryEntries = active.filter((e) => e.category === "high_risk_country");
  type Variant = { entry: ListEntry; name: string; tokens: string[]; keys: string[] };
  const variants: Variant[] = [];
  const byKey = new Map<string, number[]>();
  for (const e of active) {
    if (e.category === "high_risk_country") continue;
    for (const name of [e.name, ...(e.aliases ?? [])]) {
      const tokens = nameTokens(name);
      const keys = tokenKeys(tokens);
      if (!keys.length) continue;
      const i = variants.push({ entry: e, name, tokens, keys }) - 1;
      for (const k of new Set(keys)) byKey.set(k, [...(byKey.get(k) ?? []), i]);
    }
  }
  return {
    id: "local_list",
    label: "Insight local lists",
    connected: true,
    async screen(subjects) {
      const matches: ScreeningMatch[] = [];
      let highRiskCountry = false;
      for (const s of subjects) {
        if (!normalizeName(s.name)) continue;
        const residence = country2(s.country), nationalityCode = country2(s.nationality);
        // High-risk country flag: residence or nationality.
        const riskCountries = new Set([residence, nationalityCode].filter((c): c is string => !!c));
        for (const e of countryEntries) {
          const c = country2(e.country);
          if (c && riskCountries.has(c)) {
            highRiskCountry = true;
            matches.push({ entryId: e.id, listCode: e.list_code, category: e.category, subjectKind: s.kind, subjectName: s.name, entryName: e.name, matchedName: e.name, score: 1, basis: "country", reference: e.reference });
          }
        }
        const subjectTokens = nameTokens(s.name);
        const subjectKeys = new Set(tokenKeys(subjectTokens));
        const candidates = new Set<number>();
        for (const k of subjectKeys) for (const i of byKey.get(k) ?? []) candidates.add(i);
        for (const i of byKey.get("*") ?? []) candidates.add(i);
        const bestByEntry = new Map<string, { m: ReturnType<typeof matchTokens>; name: string; entry: ListEntry }>();
        for (const i of candidates) {
          const v = variants[i]!;
          const misses = v.keys.filter((k) => k !== "*" && !subjectKeys.has(k)).length;
          if (misses > (v.keys.length >= 3 ? 1 : 0)) continue;
          const m = matchTokens(subjectTokens, v.tokens);
          const prev = bestByEntry.get(v.entry.id);
          if (!prev || m.score > prev.m.score) bestByEntry.set(v.entry.id, { m, name: v.name, entry: v.entry });
        }
        for (const { m, name, entry: e } of bestByEntry.values()) {
          if (m.score < 0.7) continue;
          const person = s.kind !== "business";
          const dob: Evidence = person && s.dateOfBirth && e.date_of_birth ? (s.dateOfBirth.slice(0, 10) === e.date_of_birth.slice(0, 10) ? "match" : "conflict") : "unknown";
          // The list entry's country is the listed person's nationality; only the customer's NATIONALITY CODE is compared.
          const ec = country2(e.country);
          const nationality: Evidence = person && ec && nationalityCode ? (nationalityCode === ec ? "match" : "conflict") : "unknown";
          const strength = matchStrength(m, { category: e.category, dob, nationality, holdThreshold, reviewThreshold, crossScriptReviewThreshold });
          if (!strength) continue;
          matches.push({ entryId: e.id, listCode: e.list_code, category: e.category, subjectKind: s.kind, subjectName: s.name, entryName: e.name, matchedName: name,
            score: m.score, basis: "name", reference: e.reference, strength, dob, nationality,
            severity: strength === "strong" ? "high" : e.category === "pep" ? "medium" : "low" });
        }
      }
      const strong = matches.filter((m) => m.strength === "strong");
      return {
        provider: "local_list", connected: true,
        // Only strong matches need a review case with a money hold; review matches become alerts; countries are flags.
        result: strong.length ? "potential_match" : "clear",
        matches: matches.sort((a, b) => b.score - a.score).slice(0, 50),
        topScore: strong.reduce((m, x) => Math.max(m, x.score), 0),
        flags: { pep: matches.some((m) => m.category === "pep"), highRiskCountry },
      };
    },
  };
}

/** Suppression key: the same listed person (list + normalised entry name) for the same screened name. Survives a list replace. */
export function matchKey(m: Pick<ScreeningMatch, "listCode" | "entryName" | "matchedName" | "subjectKind" | "subjectName">): string {
  return `${m.listCode}|${normalizeName(m.entryName ?? m.matchedName)}|${m.subjectKind}|${normalizeName(m.subjectName)}`;
}

/**
 * A future commercial screening vendor (for example a World-Check or ComplyAdvantage adapter). NOT CONNECTED: there is no
 * subscription, no key and no API specification in this project. It never reports "clear"; the orchestrator skips it.
 */
export const externalVendorStub: ScreeningProvider = {
  id: "external_vendor",
  label: "External screening vendor (not connected)",
  connected: false,
  async screen() {
    return { provider: "external_vendor", connected: false, result: "not_connected", message: "Adapter not built yet: waiting for a screening-vendor subscription and its official API documentation." };
  },
};

/** Runs every connected provider; the strictest result wins. Not-connected providers are reported, never trusted. */
export async function runScreening(providers: readonly ScreeningProvider[], subjects: ScreeningSubject[]) {
  const outcomes = await Promise.all(providers.map((p) => p.screen(subjects)));
  const connected = outcomes.filter((o): o is Extract<ScreeningOutcome, { connected: true }> => o.connected);
  if (!connected.length) throw new Error("No connected screening provider.");
  const matches = connected.flatMap((o) => o.matches);
  return {
    result: connected.some((o) => o.result === "potential_match") ? ("potential_match" as const) : ("clear" as const),
    matches,
    topScore: connected.reduce((m, o) => Math.max(m, o.topScore), 0),
    flags: { pep: connected.some((o) => o.flags.pep), highRiskCountry: connected.some((o) => o.flags.highRiskCountry) },
    providers: outcomes.map((o) => ({ id: o.provider, connected: o.connected, result: o.result })),
  };
}

// ── CSV upload of list entries ──────────────────────────────────────────────────────────────────────────────────────
export const LIST_CSV_HEADER = ["name", "category", "country", "aliases", "date_of_birth", "reference"] as const;
export const LIST_CSV_MAX_ROWS = 5000;
export const LIST_CSV_MAX_BYTES = 2_000_000;
export type ParsedListRow = { name: string; category: ListCategory; country: string | null; aliases: string[]; date_of_birth: string | null; reference: string | null };

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell.replace(/\r$/, "")); rows.push(row); row = []; cell = ""; }
    else cell += ch;
  }
  if (quoted) throw new Error("Unclosed quote in the CSV file.");
  if (cell || row.length) { row.push(cell.replace(/\r$/, "")); rows.push(row); }
  return rows;
}

/** Validates an uploaded list. Header must be exactly LIST_CSV_HEADER. Country codes are ISO 3166 alpha-2. */
export function parseListCsv(text: string): ParsedListRow[] {
  if (new TextEncoder().encode(text).length > LIST_CSV_MAX_BYTES) throw new Error("The file is larger than 2 MB.");
  const records = parseCsv(text.replace(/^\uFEFF/, ""));
  const header = records.shift()?.map((h) => h.trim().toLowerCase());
  if (!header || header.join(",") !== LIST_CSV_HEADER.join(",")) throw new Error(`Use the template header: ${LIST_CSV_HEADER.join(",")}`);
  const rows = records.filter((r) => r.some((c) => c.trim()));
  if (!rows.length) throw new Error("The file has no rows.");
  if (rows.length > LIST_CSV_MAX_ROWS) throw new Error(`At most ${LIST_CSV_MAX_ROWS} rows per upload.`);
  return rows.map((r, i) => {
    const line = i + 2;
    if (r.length !== LIST_CSV_HEADER.length) throw new Error(`Line ${line}: expected ${LIST_CSV_HEADER.length} columns.`);
    const [name = "", category = "", country = "", aliases = "", dob = "", reference = ""] = r.map((c) => c.trim());
    if (r.some((c) => c.length > 300)) throw new Error(`Line ${line}: a value is longer than 300 characters.`);
    if (!(LIST_CATEGORIES as readonly string[]).includes(category)) throw new Error(`Line ${line}: category must be one of ${LIST_CATEGORIES.join(", ")}.`);
    const cc = country ? country.toUpperCase() : "";
    if (cc && !/^[A-Z]{2}$/.test(cc)) throw new Error(`Line ${line}: country must be a two-letter code.`);
    if (category === "high_risk_country" && !cc) throw new Error(`Line ${line}: a high-risk country row needs a country code.`);
    if (category !== "high_risk_country" && !normalizeName(name)) throw new Error(`Line ${line}: name is required.`);
    if (dob && !/^\d{4}-\d{2}-\d{2}$/.test(dob)) throw new Error(`Line ${line}: date_of_birth must be YYYY-MM-DD.`);
    return {
      name: name || cc, category: category as ListCategory, country: cc || null,
      aliases: aliases ? aliases.split("|").map((a) => a.trim()).filter(Boolean).slice(0, 20) : [],
      date_of_birth: dob || null, reference: reference || null,
    };
  });
}
