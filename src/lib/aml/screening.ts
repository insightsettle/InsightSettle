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
import { ARTICLE_STEM_EXACT, articleVariant, hasArabic, jaroWinkler, matchTokens, nameTokens, normalizeName, skeleton } from "./normalize";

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

/** A variant whose weakest listed token scores below this (before rounding to 0.800) can never give a match of any strength. */
const PREFILTER_TOKEN_MINIMUM = 0.799;

/** t: token; m/d: 32-bucket letter mask and buckets used (for the match bound); sk/sm/sd: the same for the consonant
 * skeleton, computed on first use (most listed tokens never need it). */
type IndexedToken = { t: string; ar: boolean; m: number; d: number; sk?: string; sm?: number; sd?: number; alt?: IndexedToken };
type Variant = { entry: ListEntry; name: string; tokens: string[]; tok: number[] };
type ListIndex = { countryEntries: ListEntry[]; variants: Variant[]; tokens: IndexedToken[] };

function letterMask(s: string): number {
  let m = 0;
  for (let i = 0; i < s.length; i++) m |= 1 << (s.charCodeAt(i) & 31);
  return m;
}
function bits(x: number): number {
  x -= (x >>> 1) & 0x55555555; x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24);
}
const indexForm = (t: string): IndexedToken => {
  const m = letterMask(t);
  return { t, ar: hasArabic(t), m, d: bits(m) };
};
/** A token and, for a possible joined article (articleVariant), its form without it. */
const toIndexed = (t: string): IndexedToken => {
  const x = indexForm(t), v = articleVariant(t);
  if (v !== null) x.alt = indexForm(v);
  return x;
};
function withSkeleton(x: IndexedToken): Required<IndexedToken> {
  if (x.sk === undefined) { x.sk = skeleton(x.t); x.sm = letterMask(x.sk); x.sd = bits(x.sm); }
  return x as Required<IndexedToken>;
}

/**
 * Upper bound of jaroWinkler(a, b) without running it: Jaro matches are at most the shared letters (counted per letter
 * bucket, plus repeats), and the Winkler bonus uses the actual common prefix (at most 4). Never below the real value.
 */
function jwUpperBound(a: string, ma: number, da: number, b: string, mb: number, db: number): number {
  const la = a.length, lb = b.length;
  if (!la || !lb) return 0;
  const common = bits(ma & mb);
  const m = Math.min(la, lb, common + la - da, common + lb - db);
  if (m <= 0) return 0;
  const jaro = (m / la + m / lb + 1) / 3;
  let p = 0;
  while (p < 4 && p < la && p < lb && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  return jaro + p * 0.1 * (1 - jaro) + 1e-9;
}

/**
 * True when tokenSimilarity(a, b) >= min (same formula, evaluated lazily). Used only to skip variants that cannot reach the
 * coverage every strength needs; a variant that passes is scored in full by matchTokens.
 */
function similarAtLeast(a: IndexedToken, b: IndexedToken, min: number): boolean {
  // Mirrors tokenSimilarity: the direct forms, plus a stripped form only against an article-less token (strippedSimilarity).
  if (formAtLeast(a, b, min)) return true;
  if (a.alt && !b.alt && strippedAtLeast(a.alt, b, min)) return true;
  return !!(b.alt && !a.alt && strippedAtLeast(b.alt, a, min));
}

/** strippedSimilarity(stem, other) >= min, evaluated lazily (same rules: 4+ letters, exact stem or identical skeleton). */
function strippedAtLeast(stem: IndexedToken, other: IndexedToken, min: number): boolean {
  if (stem.t.length < 4 || other.t.length < 4) return false;
  if (stem.ar === other.ar) return formAtLeast(stem, other, Math.max(min, ARTICLE_STEM_EXACT));
  const sa = withSkeleton(stem).sk, sb = withSkeleton(other).sk;
  if (!sa || sa !== sb) return false;
  const cap = sa.length <= 2 ? 0.8 : sa.length === 3 ? 0.9 : 0.95;
  return cap >= min;
}

/** baseTokenSimilarity(a, b) >= min, evaluated lazily. */
function formAtLeast(a: IndexedToken, b: IndexedToken, min: number): boolean {
  if (a.ar === b.ar) {
    // max(direct, min(skeleton, direct + 0.05)) >= min needs direct >= min - 0.05.
    if (jwUpperBound(a.t, a.m, a.d, b.t, b.m, b.d) < min - 0.05) return false;
    const direct = jaroWinkler(a.t, b.t);
    if (direct >= min) return true;
    if (direct + 0.05 < min) return false;
    const sa = withSkeleton(a).sk, sb = withSkeleton(b).sk;
    return !!sa && !!sb && jaroWinkler(sa, sb) >= min;
  }
  withSkeleton(a); withSkeleton(b);
  if (!a.sk || !b.sk) return false;
  const len = Math.min(a.sk.length, b.sk.length);
  const cap = len <= 2 ? 0.8 : len === 3 ? 0.9 : 0.95;
  if (cap < min || jwUpperBound(a.sk, a.sm!, a.sd!, b.sk, b.sm!, b.sd!) < min) return false;
  return jaroWinkler(a.sk, b.sk) >= min;
}

/** Linear build: each name and alias is tokenised once; distinct tokens are stored once with their skeleton. */
function buildListIndex(entries: readonly ListEntry[]): ListIndex {
  const countryEntries: ListEntry[] = [];
  const variants: Variant[] = [];
  const tokens: IndexedToken[] = [];
  const tokenId = new Map<string, number>();
  for (const e of entries) {
    if (!e.active) continue;
    if (e.category === "high_risk_country") { countryEntries.push(e); continue; }
    for (const name of [e.name, ...(e.aliases ?? [])]) {
      const ts = nameTokens(name);
      if (!ts.length) continue;
      const tok: number[] = [];
      for (const t of ts) {
        let id = tokenId.get(t);
        if (id === undefined) { id = tokens.push(toIndexed(t)) - 1; tokenId.set(t, id); }
        tok.push(id);
      }
      variants.push({ entry: e, name, tokens: ts, tok });
    }
  }
  return { countryEntries, variants, tokens };
}

/** Fingerprint of the list content that screening uses (FNV-1a over every field), so a cached index follows every list change. */
export function listFingerprint(entries: readonly ListEntry[]): string {
  let h = 0x811c9dc5;
  const add = (v: string) => { for (let i = 0; i < v.length; i++) { h ^= v.charCodeAt(i); h = Math.imul(h, 0x01000193); } h ^= 0x1f; h = Math.imul(h, 0x01000193); };
  for (const e of entries) {
    add(e.id); add(e.list_code); add(e.category); add(e.name); add((e.aliases ?? []).join("\u0001"));
    add(e.country ?? ""); add(e.date_of_birth ?? ""); add(e.reference ?? ""); add(e.active ? "1" : "0");
  }
  return `${entries.length}:${(h >>> 0).toString(16)}`;
}

/** One cached index per list version (a job run, a money step and the next request reuse it until the list changes). */
let cachedIndex: { key: string; index: ListIndex } | null = null;
function listIndexFor(entries: readonly ListEntry[], cache: boolean): ListIndex {
  if (!cache) return buildListIndex(entries);
  const key = listFingerprint(entries);
  if (cachedIndex?.key !== key) cachedIndex = { key, index: buildListIndex(entries) };
  return cachedIndex.index;
}

/**
 * Matches subjects against stored lists. Name categories need a fuzzy score; country entries flag only.
 *
 * Pre-filter (exact, QA round 3): every strength needs entryCoverage >= 0.8, i.e. EVERY listed token must have a screened
 * token with tokenSimilarity >= 0.8. For each screened token the provider checks the distinct listed tokens lazily (with a
 * length bound before Jaro-Winkler) and scores in full only the variants whose every token passes. The result is the same
 * as scoring every variant (brute force); there are no first-letter keys that could miss Gaddafi/Qaddafi or Jamal/Gamal.
 * For each entry the variant with the strongest result is kept (strong over review, then the higher score).
 */
export function localListProvider(entries: readonly ListEntry[], opts: { threshold?: number; holdThreshold?: number; crossScriptReviewThreshold?: number; cache?: boolean } = {}): ScreeningProvider {
  const reviewThreshold = opts.threshold ?? DEFAULT_MATCH_THRESHOLD;
  const holdThreshold = opts.holdThreshold ?? DEFAULT_HOLD_THRESHOLD;
  const crossScriptReviewThreshold = opts.crossScriptReviewThreshold ?? DEFAULT_CROSS_SCRIPT_REVIEW_THRESHOLD;
  const { countryEntries, variants, tokens } = listIndexFor(entries, opts.cache ?? false);
  return {
    id: "local_list",
    label: "Insight local lists",
    connected: true,
    async screen(subjects) {
      const matches: ScreeningMatch[] = [];
      let highRiskCountry = false;
      // Per screened token: 1 = some listed token reaches the minimum, 0 = not, -1 = not computed yet.
      const passCache = new Map<string, Int8Array>();
      const passesFor = (t: string) => {
        let a = passCache.get(t);
        if (!a) { a = new Int8Array(tokens.length).fill(-1); passCache.set(t, a); }
        return a;
      };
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
        const screened = [...new Set(subjectTokens)].map((t) => ({ it: toIndexed(t), pass: passesFor(t) }));
        const covered = (k: number) => {
          for (const u of screened) {
            let v = u.pass[k]!;
            if (v === -1) { v = similarAtLeast(tokens[k]!, u.it, PREFILTER_TOKEN_MINIMUM) ? 1 : 0; u.pass[k] = v; }
            if (v === 1) return true;
          }
          return false;
        };
        const person = s.kind !== "business";
        const bestByEntry = new Map<string, ScreeningMatch>();
        for (const v of variants) {
          if (!v.tok.every(covered)) continue;
          const m = matchTokens(subjectTokens, v.tokens);
          if (m.score < 0.7) continue;
          const e = v.entry;
          const dob: Evidence = person && s.dateOfBirth && e.date_of_birth ? (s.dateOfBirth.slice(0, 10) === e.date_of_birth.slice(0, 10) ? "match" : "conflict") : "unknown";
          // The list entry's country is the listed person's nationality; only the customer's NATIONALITY CODE is compared.
          const ec = country2(e.country);
          const nationality: Evidence = person && ec && nationalityCode ? (nationalityCode === ec ? "match" : "conflict") : "unknown";
          const strength = matchStrength(m, { category: e.category, dob, nationality, holdThreshold, reviewThreshold, crossScriptReviewThreshold });
          if (!strength) continue;
          const prev = bestByEntry.get(e.id);
          if (prev && (prev.strength === "strong" && strength !== "strong" || (prev.strength === strength && prev.score >= m.score))) continue;
          bestByEntry.set(e.id, { entryId: e.id, listCode: e.list_code, category: e.category, subjectKind: s.kind, subjectName: s.name, entryName: e.name, matchedName: v.name,
            score: m.score, basis: "name", reference: e.reference, strength, dob, nationality,
            severity: strength === "strong" ? "high" : e.category === "pep" ? "medium" : "low" });
        }
        matches.push(...bestByEntry.values());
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
