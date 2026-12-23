/**
 * Name normalisation and fuzzy matching for screening (Arabic and Latin script).
 *
 * - Same script: diacritics removed, Arabic letter variants unified (أ إ آ ٱ → ا, ى → ي, ة → ه, ؤ → و, ئ → ي, tatweel and
 *   tashkeel removed), "al"/"el"/"ال" article dropped, punctuation removed; then Jaro-Winkler per token.
 * - Across scripts: both names are reduced to a consonant skeleton (Arabic letters mapped to Latin consonants; Latin vowels,
 *   w/y after the first letter and doubled letters removed), so "Zaid Qamar" and "زيد قمر" compare as "zd kmr".
 * Scores are 0..1. Cross-script token scores are capped by skeleton length (never 1.0). This is a screening aid that
 * produces potential matches for a person to review, never a decision.
 */

const ARABIC_RANGE = /[\u0600-\u06FF]/;
const TASHKEEL = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g;

export function hasArabic(s: string): boolean {
  return ARABIC_RANGE.test(s);
}

/** Normalised tokens in the name's own script. */
export function nameTokens(raw: string): string[] {
  let s = String(raw ?? "");
  if (/^[\x00-\x7f]*$/.test(s)) {
    // Plain ASCII (most list names): the same result as the full path below, without the Unicode normalisation passes.
    s = s.toLowerCase().replace(/[^a-z0-9\s]/g, " ");
  } else {
    s = s.normalize("NFKC");
    s = s.replace(TASHKEEL, "").replace(/\u0640/g, "");
    s = s.replace(/[أإآٱ]/g, "ا").replace(/[ىی]/g, "ي").replace(/ک/g, "ك").replace(/[ةۀە]/g, "ه").replace(/ؤ/g, "و").replace(/ئ/g, "ي").replace(/ء/g, "");
    s = s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    s = s.replace(/[^\p{L}\p{N}\s-]/gu, " ").replace(/-/g, " ");
  }
  const tokens = s.split(/\s+/).filter(Boolean);
  return tokens
    .map((t) => (t.startsWith("ال") && t.length > 3 ? t.slice(2) : t))
    .filter((t) => !["al", "el", "bin", "ibn", "bint", "abu", "bn", "بن", "ابن", "بنت", "ابو"].includes(t) || tokens.length <= 1);
}

/**
 * A Latin token that may carry a joined article ("Alotaibi", "Alrashid", "Elsayed"): its form without "al"/"el" when at
 * least 4 letters remain, else null. The token itself is never changed (Alexander, Aliyev and Elijah stay whole); the
 * similarity of two tokens also considers the stripped form against an article-less token, as an exact stem match only
 * (tokenSimilarity / strippedSimilarity), so "Alotaibi" = "Al-Otaibi" while "Alexander" ≈ "Aleksandr" matches directly.
 */
export function articleVariant(t: string): string | null {
  return t.length >= 6 && /^(al|el)[a-z]+$/.test(t) ? t.slice(2) : null;
}

export function normalizeName(raw: string): string {
  return nameTokens(raw).join(" ");
}

const AR_TO_LATIN: Record<string, string> = {
  "ا": "a", "ب": "b", "ت": "t", "ث": "t", "ج": "j", "ح": "h", "خ": "k", "د": "d", "ذ": "d", "ر": "r", "ز": "z", "س": "s", "ش": "s",
  "ص": "s", "ض": "d", "ط": "t", "ظ": "z", "ع": "a", "غ": "g", "ف": "f", "ق": "k", "ك": "k", "ل": "l", "م": "m", "ن": "n", "ه": "h",
  "و": "w", "ي": "y", "پ": "p", "چ": "j", "گ": "g", "ڤ": "v",
};

/** Consonant skeleton of one token, comparable across Arabic and Latin spellings. */
export function skeleton(token: string): string {
  let s = token;
  if (hasArabic(s)) s = [...s].map((c) => AR_TO_LATIN[c] ?? (/[a-z0-9]/.test(c) ? c : "")).join("");
  s = s.replace(/ph/g, "f").replace(/kh/g, "k").replace(/gh/g, "g").replace(/sh/g, "s").replace(/th/g, "t").replace(/dh/g, "d")
    .replace(/q/g, "k").replace(/c/g, "k").replace(/x/g, "ks").replace(/v/g, "f");
  const first = s.charAt(0);
  // Keep a leading consonant (including w and y); a leading vowel carries no information across scripts.
  const head = /[aeiou]/.test(first) ? "" : first;
  return (head + s.slice(1).replace(/[aeiouwy]/g, "")).replace(/(.)\1+/g, "$1");
}

/** Jaro-Winkler similarity 0..1. */
export function jaroWinkler(a: string, b: string): number {
  if (a === b) return a.length ? 1 : 0;
  if (!a.length || !b.length) return 0;
  const range = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const am = new Array<boolean>(a.length).fill(false), bm = new Array<boolean>(b.length).fill(false);
  let matches = 0;
  for (let i = 0; i < a.length; i++) {
    for (let j = Math.max(0, i - range); j < Math.min(b.length, i + range + 1); j++) {
      if (bm[j] || a[i] !== b[j]) continue;
      am[i] = bm[j] = true; matches++; break;
    }
  }
  if (!matches) return 0;
  let t = 0, k = 0;
  for (let i = 0; i < a.length; i++) {
    if (!am[i]) continue;
    while (!bm[k]) k++;
    if (a[i] !== b[k]) t++;
    k++;
  }
  const jaro = (matches / a.length + matches / b.length + (matches - t / 2) / matches) / 3;
  let prefix = 0;
  while (prefix < 4 && a[prefix] === b[prefix]) prefix++;
  return jaro + prefix * 0.1 * (1 - jaro);
}

/** Similarity of two single tokens: the best over each token's forms (see articleVariant). Across scripts the consonant skeleton is compared and CAPPED by its length, so a
 * short skeleton ("عمر" and "Amir" are both "mr") never counts as a certain match. */
export function tokenSimilarity(a: string, b: string): number {
  const va = articleVariant(a), vb = articleVariant(b);
  let best = baseTokenSimilarity(a, b);
  // The article-stripped form counts only against an article-less token (QA round 4 tightening), see strippedSimilarity.
  if (va !== null && vb === null) best = Math.max(best, strippedSimilarity(va, b));
  if (vb !== null && va === null) best = Math.max(best, strippedSimilarity(vb, a));
  return best;
}

/** An article-stripped comparison counts only as an exact stem match (same script) or an identical consonant skeleton. */
export const ARTICLE_STEM_EXACT = 0.97;

/**
 * Similarity of an article-stripped stem ("Alotaibi" -> "otaibi") with an article-less token. Both must have at least 4
 * letters, and the stem must match exactly: within one script a similarity of at least ARTICLE_STEM_EXACT, across scripts
 * the same consonant skeleton (the value then stays capped by its length). Otherwise 0, so near-misses such as
 * Almeida ~ Medina or Alfonso ~ Fonseca no longer become strong matches through the article.
 */
export function strippedSimilarity(stem: string, other: string): number {
  if (stem.length < 4 || other.length < 4) return 0;
  const s = baseTokenSimilarity(stem, other);
  if (hasArabic(stem) === hasArabic(other)) return s >= ARTICLE_STEM_EXACT ? s : 0;
  const ks = skeleton(stem);
  return ks !== "" && ks === skeleton(other) ? s : 0;
}

/** tokenSimilarity of two single forms (no article variants). */
export function baseTokenSimilarity(a: string, b: string): number {
  const sameScript = hasArabic(a) === hasArabic(b);
  const sa = skeleton(a), sb = skeleton(b);
  const skel = sa && sb ? jaroWinkler(sa, sb) : 0;
  if (sameScript) {
    const direct = jaroWinkler(a, b);
    // Skeletons lose information; within one script they only support a direct comparison, never beat it by much.
    return Math.max(direct, Math.min(skel, direct + 0.05));
  }
  const len = Math.min(sa.length, sb.length);
  const cap = len <= 2 ? 0.8 : len === 3 ? 0.9 : 0.95;
  return Math.min(skel, cap);
}

export type NameMatch = { score: number; entryCoverage: number; entryTokens: number; crossScript: boolean; ordered: boolean };

/**
 * Compares a screened name with a list entry name. score: average of both token directions (an extra middle name lowers
 * it a little but never hides a match). entryCoverage: the weakest entry token's best match in the screened name (every
 * token of the listed name must be present for a strong match).
 */
export function matchNames(subject: string, entry: string): NameMatch {
  return matchTokens(nameTokens(subject), nameTokens(entry));
}

/** matchNames on already normalised tokens (the list provider tokenises each listed name once). */
export function matchTokens(ts: string[], te: string[]): NameMatch {
  if (!ts.length || !te.length) return { score: 0, entryCoverage: 0, entryTokens: te.length, crossScript: false, ordered: false };
  const sim = te.map((t) => ts.map((u) => tokenSimilarity(t, u))); // sim[entry][subject], computed once
  const es = sim.map((row) => Math.max(...row));
  const se = ts.map((_, i) => Math.max(...sim.map((row) => row[i]!)));
  // Same order: the screened tokens that best match the listed tokens appear in the same sequence ("Saad Ali" vs "Ali Saad" is not).
  const positions = sim.map((row) => row.indexOf(Math.max(...row)));
  const ordered = positions.every((p, i) => i === 0 || p > positions[i - 1]!);
  const avg = (x: number[]) => x.reduce((a, b) => a + b, 0) / x.length;
  const round = (n: number) => Math.round(Math.min(1, n) * 1000) / 1000;
  return {
    score: round((avg(se) + avg(es)) / 2),
    entryCoverage: round(Math.min(...es)),
    entryTokens: te.length,
    crossScript: hasArabic(ts.join("")) !== hasArabic(te.join("")),
    ordered,
  };
}

/** Similarity of two names 0..1 (see matchNames). */
export function nameSimilarity(a: string, b: string): number {
  return matchNames(a, b).score;
}
