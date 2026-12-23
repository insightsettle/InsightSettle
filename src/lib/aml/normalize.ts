/**
 * Name normalisation and fuzzy matching for screening (Arabic and Latin script).
 *
 * - Same script: diacritics removed, Arabic letter variants unified (أ إ آ ٱ → ا, ى → ي, ة → ه, ؤ → و, ئ → ي, tatweel and
 *   tashkeel removed), "al"/"el"/"ال" article dropped, punctuation removed; then Jaro-Winkler per token.
 * - Across scripts: both names are reduced to a consonant skeleton (Arabic letters mapped to Latin consonants; Latin vowels,
 *   w/y after the first letter and doubled letters removed), so "Zaid Qamar" and "زيد قمر" compare as "zd kmr".
 * Scores are 0..1. This is a screening aid that produces POTENTIAL matches for a person to review, never a decision.
 */

const ARABIC_RANGE = /[\u0600-\u06FF]/;
const TASHKEEL = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g;

export function hasArabic(s: string): boolean {
  return ARABIC_RANGE.test(s);
}

/** Normalised tokens in the name's own script. */
export function nameTokens(raw: string): string[] {
  let s = String(raw ?? "").normalize("NFKC");
  s = s.replace(TASHKEEL, "").replace(/\u0640/g, "");
  s = s.replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/ؤ/g, "و").replace(/ئ/g, "ي").replace(/ء/g, "");
  s = s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  s = s.replace(/[^\p{L}\p{N}\s-]/gu, " ").replace(/-/g, " ");
  const tokens = s.split(/\s+/).filter(Boolean);
  return tokens
    .map((t) => (t.startsWith("ال") && t.length > 3 ? t.slice(2) : t))
    .filter((t) => !["al", "el", "bin", "ibn", "bint", "abu", "bn", "بن", "ابن", "بنت", "ابو"].includes(t) || tokens.length <= 1);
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

function directional(from: string[], to: string[]): number {
  if (!from.length || !to.length) return 0;
  let total = 0;
  for (const t of from) total += Math.max(...to.map((u) => jaroWinkler(t, u)));
  return total / from.length;
}

/**
 * Similarity of two names 0..1: the average of both token directions (so an extra middle name lowers the score a little
 * but never hides a match), computed on same-script tokens and on consonant skeletons; the higher one counts.
 */
export function nameSimilarity(a: string, b: string): number {
  const ta = nameTokens(a), tb = nameTokens(b);
  if (!ta.length || !tb.length) return 0;
  const sameScript = hasArabic(ta.join("")) === hasArabic(tb.join(""));
  const direct = sameScript ? (directional(ta, tb) + directional(tb, ta)) / 2 : 0;
  const sa = ta.map(skeleton).filter(Boolean), sb = tb.map(skeleton).filter(Boolean);
  const skel = sa.length && sb.length ? (directional(sa, sb) + directional(sb, sa)) / 2 : 0;
  // Skeletons lose information; within one script they only support, never beat, a direct comparison by much.
  const score = sameScript ? Math.max(direct, Math.min(skel, direct + 0.05)) : skel;
  return Math.round(Math.min(1, score) * 1000) / 1000;
}
