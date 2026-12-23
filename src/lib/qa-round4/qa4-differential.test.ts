// QA round 4 (H1): randomized differential test, provider vs brute force over every name and alias. Fixed seeds.
// Fictional / illustrative names only. Originally a QA probe (round 4); kept as a permanent regression test.
import { describe, expect, it } from "vitest";
import { localListProvider, matchStrength, type ListEntry, type ScreeningMatch, type ScreeningSubject, type ListCategory } from "../aml/screening";
import { matchTokens, nameTokens, normalizeName } from "../aml/normalize";

function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
type R = () => number;
const pick = <T,>(r: R, a: readonly T[]): T => a[Math.floor(r() * a.length)]!;

// Transliteration groups: each inner array is the same name in different spellings (Latin and Arabic).
const GROUPS: string[][] = [
  ["Mohammed", "Muhammad", "Mohamed", "Mohamad", "Muhammed", "Mehmet", "محمد", "مُحَمَّد"],
  ["Abdulrahman", "Abd al-Rahman", "Abdel Rahman", "Abdurrahman", "Abdul Rahman", "عبد الرحمن", "عبدالرحمن"],
  ["Qaddafi", "Gaddafi", "Kadhafi", "Gadhafi", "Qadhafi", "القذافي"],
  ["Hussein", "Husain", "Hussain", "Husayn", "حسين"],
  ["Osama", "Usama", "Usamah", "أسامة", "اسامه"],
  ["Yousef", "Yusuf", "Youssef", "Yousif", "يوسف"],
  ["Jamal", "Gamal", "Jamaal", "جمال"],
  ["Khalid", "Khaled", "Halid", "خالد"],
  ["Saeed", "Said", "Sayed", "Sa'id", "سعيد"],
  ["Abu Bakr", "Abubakar", "Abou Bakr", "أبو بكر"],
  ["Ibrahim", "Ebrahim", "Ibraheem", "إبراهيم", "ابراهيم"],
  ["Al-Baghdadi", "Albaghdadi", "El Baghdadi", "al Baghdadi", "البغدادي"],
  ["Zawahiri", "Zawahri", "al-Zawahiri", "الظواهري"],
  ["Nasrallah", "Nasrullah", "Nasr Allah", "نصر الله"],
  ["Omar", "Umar", "Omer", "عمر"],
  ["Ali", "Aly", "Alee", "علي"],
  ["Hassan", "Hasan", "Hasen", "حسن"],
  ["Ahmad", "Ahmed", "Ahmet", "أحمد", "احمد"],
  ["Abdullah", "Abdallah", "Abdellah", "Abd Allah", "عبد الله", "عبدالله"],
  ["Fatima", "Fatma", "Fatimah", "فاطمة"],
  ["Aisha", "Aysha", "Ayesha", "عائشة"],
  ["Otaibi", "Alotaibi", "Al-Otaibi", "El Otaibi", "العتيبي"],
  ["Rashid", "Alrashid", "Al Rashid", "Rasheed", "الرشيد"],
  ["bin Laden", "Bin Ladin", "ibn Laden", "بن لادن"],
  ["Nasser", "Nasir", "Naser", "ناصر"],
  ["Saleh", "Salih", "Salah", "صالح"],
];
const LATIN = ["Alan", "Elias", "Aldo", "Elham", "Alia", "Alexander", "Alexandr", "Aleksandr", "Elizabeth", "Elisabeth", "John", "Smith", "Maria",
  "Garcia", "Wei", "Zhang", "Olga", "Petrova", "Jean", "Dupont", "José", "Müller", "Søren", "Łukasz", "Nguyen", "Kim", "Elvira", "Alfonso",
  "Aliyev", "Aliev", "Almeida", "Alvarez", "Eldar", "Elijah", "Alonso", "Smirnov", "Ivanov", "Kowalski", "O'Brien", "D'Souza", "Li", "Bo"];
const TASHKEEL = ["\u064E", "\u064F", "\u0650", "\u0651", "\u0652", "\u064B", "\u0640"];
const DIAC = ["\u0301", "\u0308", "\u0300", "\u0327"];

function mutate(r: R, w: string): string {
  if (!w) return w;
  const op = r();
  const chars = [...w];
  const i = Math.floor(r() * chars.length);
  const arabic = /[\u0600-\u06FF]/.test(w);
  const alphabet = arabic ? "ابتثجحخدذرزسشصضطظعغفقكلمنهوي" : "abcdefghijklmnopqrstuvwxyz";
  if (op < 0.2) chars[i] = pick(r, [...alphabet]);
  else if (op < 0.35) chars.splice(i, 1);
  else if (op < 0.5) chars.splice(i, 0, pick(r, [...alphabet]));
  else if (op < 0.6 && i + 1 < chars.length) { const t = chars[i]!; chars[i] = chars[i + 1]!; chars[i + 1] = t; }
  else if (op < 0.7) chars.splice(i, 0, arabic ? pick(r, TASHKEEL) : pick(r, DIAC));
  else if (op < 0.8) chars.splice(i, 0, chars[i]!); // doubled letter
  else if (op < 0.9) return w.toUpperCase();
  return chars.join("");
}
function decorate(r: R, tokens: string[]): string {
  const out = tokens.map((t) => {
    const p = r();
    if (p < 0.06) return `al-${t}`;
    if (p < 0.1) return `El ${t}`;
    if (p < 0.13) return `Al${t.toLowerCase()}`;
    if (p < 0.15) return `Abu ${t}`;
    if (p < 0.17) return `bin ${t}`;
    if (p < 0.19) return `ibn ${t}`;
    if (p < 0.21) return `Abd ${t}`;
    if (p < 0.23) return `ال${t}`;
    return t;
  });
  const sep = () => pick(r, [" ", " ", " ", "  ", " - ", "-", "\t", " . ", ", "]);
  let s = out[0] ?? "";
  for (let k = 1; k < out.length; k++) s += sep() + out[k];
  if (r() < 0.1) s = `  ${s}  `;
  return s;
}
/** A random name: tokens drawn from groups (any spelling) and Latin names; mixed scripts allowed. */
function baseTokens(r: R): string[] {
  const n = 1 + Math.floor(r() * (r() < 0.15 ? 6 : 4));
  const ts: string[] = [];
  for (let k = 0; k < n; k++) ts.push(r() < 0.7 ? pick(r, pick(r, GROUPS)) : pick(r, LATIN));
  return ts;
}
/** A variant of a name: respell tokens within their group, mutate, swap, drop or add tokens. */
function variantOf(r: R, ts: string[]): string[] {
  let v = ts.map((t) => {
    const g = GROUPS.find((gr) => gr.includes(t));
    let x = g && r() < 0.5 ? pick(r, g) : t;
    if (r() < 0.25) x = mutate(r, x);
    if (r() < 0.08) x = mutate(r, x);
    return x;
  });
  if (v.length > 1 && r() < 0.15) v = [...v].reverse();
  if (v.length > 1 && r() < 0.1) { const a = Math.floor(r() * v.length), b = Math.floor(r() * v.length); const t = v[a]!; v[a] = v[b]!; v[b] = t; }
  if (v.length > 1 && r() < 0.1) v.splice(Math.floor(r() * v.length), 1);
  if (r() < 0.1) v.splice(Math.floor(r() * (v.length + 1)), 0, pick(r, LATIN));
  return v;
}
const CATS: ListCategory[] = ["sanctions", "sanctions", "pep", "internal_watchlist", "high_risk_country"];
const COUNTRIES = ["SA", "SY", "IR", "AE", "BH", "US", "RU", null, null];
const DOBS = ["1970-01-01", "1965-05-05", "1980-12-31", null, null, null];

function makeList(r: R, n: number, seedId: string): { entries: ListEntry[]; bases: string[][] } {
  const entries: ListEntry[] = [], bases: string[][] = [];
  for (let k = 0; k < n; k++) {
    const ts = baseTokens(r); bases.push(ts);
    const aliases: string[] = [];
    const na = r() < 0.5 ? 0 : Math.floor(r() * 4);
    for (let a = 0; a < na; a++) aliases.push(decorate(r, variantOf(r, ts)));
    if (r() < 0.03) aliases.push("");
    if (r() < 0.02) aliases.push("al"); // single article token
    entries.push({ id: `${seedId}-${k}`, list_code: pick(r, ["un", "ofac", "local"]), category: pick(r, CATS), name: decorate(r, ts), aliases,
      country: pick(r, COUNTRIES), date_of_birth: pick(r, DOBS), reference: null, active: r() > 0.05 });
  }
  return { entries, bases };
}
function makeSubject(r: R, bases: string[][], k: number): ScreeningSubject {
  const near = r() < 0.75 && bases.length;
  const ts = near ? variantOf(r, pick(r, bases)) : baseTokens(r);
  return { userId: `u${k}`, kind: pick(r, ["person", "business", "authorised_person", "payout_account"] as const), name: decorate(r, ts),
    country: pick(r, COUNTRIES), nationality: pick(r, COUNTRIES), dateOfBirth: pick(r, DOBS) };
}

type Opts = { threshold: number; holdThreshold: number; crossScriptReviewThreshold: number };
/** Brute force: every active name entry, every name and alias, scored in full; the provider's documented selection rule. */
function brute(entries: ListEntry[], subjects: ScreeningSubject[], o: Opts) {
  const c2 = (c: string | null | undefined) => { const v = String(c ?? "").trim().toUpperCase(); return /^[A-Z]{2}$/.test(v) ? v : null; };
  const matches: ScreeningMatch[] = [];
  let hrc = false;
  for (const s of subjects) {
    if (!normalizeName(s.name)) continue;
    const res = c2(s.country), nat = c2(s.nationality);
    const risk = new Set([res, nat].filter(Boolean));
    for (const e of entries) if (e.active && e.category === "high_risk_country") {
      const c = c2(e.country);
      if (c && risk.has(c)) { hrc = true; matches.push({ entryId: e.id, listCode: e.list_code, category: e.category, subjectKind: s.kind, subjectName: s.name, entryName: e.name, matchedName: e.name, score: 1, basis: "country", reference: e.reference }); }
    }
    const st = nameTokens(s.name);
    const person = s.kind !== "business";
    const best = new Map<string, ScreeningMatch>();
    for (const e of entries) {
      if (!e.active || e.category === "high_risk_country") continue;
      for (const name of [e.name, ...(e.aliases ?? [])]) {
        const te = nameTokens(name);
        if (!te.length) continue;
        const m = matchTokens(st, te);
        if (m.score < 0.7) continue;
        const dob = person && s.dateOfBirth && e.date_of_birth ? (s.dateOfBirth.slice(0, 10) === e.date_of_birth.slice(0, 10) ? "match" : "conflict") : "unknown";
        const ec = c2(e.country);
        const nationality = person && ec && nat ? (nat === ec ? "match" : "conflict") : "unknown";
        const strength = matchStrength(m, { category: e.category, dob, nationality, holdThreshold: o.holdThreshold, reviewThreshold: o.threshold, crossScriptReviewThreshold: o.crossScriptReviewThreshold });
        if (!strength) continue;
        const prev = best.get(e.id);
        if (prev && (prev.strength === "strong" && strength !== "strong" || (prev.strength === strength && prev.score >= m.score))) continue;
        best.set(e.id, { entryId: e.id, listCode: e.list_code, category: e.category, subjectKind: s.kind, subjectName: s.name, entryName: e.name, matchedName: name,
          score: m.score, basis: "name", reference: e.reference, strength, dob, nationality, severity: strength === "strong" ? "high" : e.category === "pep" ? "medium" : "low" });
      }
    }
    matches.push(...best.values());
  }
  const strong = matches.filter((m) => m.strength === "strong");
  return { provider: "local_list", connected: true, result: strong.length ? "potential_match" : "clear",
    matches: matches.sort((a, b) => b.score - a.score).slice(0, 50), topScore: strong.reduce((m, x) => Math.max(m, x.score), 0),
    flags: { pep: matches.some((m) => m.category === "pep"), highRiskCountry: hrc } };
}
/** Full (unsliced) per-subject comparison: entry -> strength/score/matchedName. */
function key(ms: ScreeningMatch[]) { return ms.map((m) => `${m.subjectName}|${m.entryId}|${m.basis}|${m.strength}|${m.score}|${m.matchedName}|${m.dob}|${m.nationality}`).sort(); }

describe("QA4 H1 differential: provider == brute force", () => {
  it("random lists and subjects (fixed seeds), one subject per screen call: full match sets equal", async () => {
    let pairs = 0, screened = 0, matched = 0, strong = 0, diffs: string[] = [];
    for (let round = 0; round < 120; round++) {
      const r = rng(1000 + round);
      const { entries, bases } = makeList(r, 60 + Math.floor(r() * 120), `L${round}`);
      const loose = round % 3 === 0;
      const o: Opts = loose ? { threshold: 0.5 + r() * 0.3, holdThreshold: 0.85 + r() * 0.1, crossScriptReviewThreshold: 0.5 + r() * 0.3 }
        : { threshold: 0.88, holdThreshold: 0.95, crossScriptReviewThreshold: 0.8 };
      const p = localListProvider(entries, { ...o, cache: round % 2 === 0 });
      for (let k = 0; k < 60; k++) {
        const s = makeSubject(r, bases, k);
        const got = await p.screen([s]);
        if (!got.connected) throw new Error("nc");
        const want = brute(entries, [s], o);
        pairs += entries.length; screened++;
        matched += want.matches.filter((m) => m.basis === "name").length; strong += want.matches.filter((m) => m.strength === "strong").length;
        const a = key(got.matches), b = key(want.matches as ScreeningMatch[]);
        if (JSON.stringify(a) !== JSON.stringify(b) || got.result !== want.result || got.topScore !== want.topScore || JSON.stringify(got.flags) !== JSON.stringify(want.flags))
          diffs.push(JSON.stringify({ round, subject: s, got: a.filter((x) => !b.includes(x)), want: b.filter((x) => !a.includes(x)) }));
      }
    }
    console.log(`QA4 differential: ${screened} subjects, ${pairs} subject-entry pairs, ${matched} name matches (${strong} strong), ${diffs.length} differences`);
    expect(diffs.slice(0, 5)).toEqual([]);
    expect(pairs).toBeGreaterThan(20000);
  }, 600_000);

  it("multi-subject screen calls (shared pass cache across subjects): identical to brute force, including order and the 50 cap", async () => {
    let diffs = 0, calls = 0;
    for (let round = 0; round < 40; round++) {
      const r = rng(5000 + round);
      const { entries, bases } = makeList(r, 150, `M${round}`);
      const o: Opts = { threshold: 0.6, holdThreshold: 0.9, crossScriptReviewThreshold: 0.6 };
      const p = localListProvider(entries, { ...o, cache: true });
      const subjects = Array.from({ length: 25 }, (_, k) => makeSubject(r, bases, k));
      const got = await p.screen(subjects);
      const want = brute(entries, subjects, o);
      calls++;
      if (JSON.stringify(got) !== JSON.stringify(want)) { diffs++; if (diffs < 3) console.log("DIFF", round, JSON.stringify(got).slice(0, 400), JSON.stringify(want).slice(0, 400)); }
    }
    console.log(`QA4 multi-subject: ${calls} calls, ${diffs} differences`);
    expect(diffs).toBe(0);
  }, 600_000);

  it("near-threshold pairs: single entry vs a mutated copy of itself (>= 30k pairs), all thresholds near the bounds", async () => {
    let diffs: string[] = [], n = 0, hits = 0;
    const r = rng(777);
    for (let k = 0; k < 30000; k++) {
      const ts = baseTokens(r);
      const e: ListEntry = { id: "e", list_code: "qa", category: pick(r, ["sanctions", "pep", "internal_watchlist"] as const), name: decorate(r, ts),
        aliases: r() < 0.3 ? [decorate(r, variantOf(r, ts))] : [], country: pick(r, COUNTRIES), date_of_birth: pick(r, DOBS), reference: null, active: true };
      let v = variantOf(r, ts); if (r() < 0.5) v = v.map((t) => mutate(r, t));
      const s: ScreeningSubject = { userId: "u", kind: "person", name: decorate(r, v), country: null, nationality: pick(r, COUNTRIES), dateOfBirth: pick(r, DOBS) };
      const o: Opts = { threshold: 0, holdThreshold: 0.85, crossScriptReviewThreshold: 0 }; // coverage alone decides "review"
      const got = await localListProvider([e], o).screen([s]);
      if (!got.connected) throw new Error("nc");
      const want = brute([e], [s], o);
      n++; if (want.matches.length) hits++;
      if (JSON.stringify(key(got.matches)) !== JSON.stringify(key(want.matches as ScreeningMatch[]))) diffs.push(JSON.stringify({ e: e.name, aliases: e.aliases, s: s.name, got: key(got.matches), want: key(want.matches as ScreeningMatch[]) }));
    }
    console.log(`QA4 near-threshold: ${n} pairs, ${hits} matched by brute force, ${diffs.length} differences`);
    expect(diffs.slice(0, 5)).toEqual([]);
  }, 600_000);

  it("cache follows list edits (same array object mutated, entries reordered, alias added)", async () => {
    const r = rng(42);
    const { entries, bases } = makeList(r, 100, "C");
    const o: Opts = { threshold: 0.6, holdThreshold: 0.9, crossScriptReviewThreshold: 0.6 };
    const subjects = Array.from({ length: 30 }, (_, k) => makeSubject(r, bases, k));
    const check = async () => expect(JSON.stringify(await localListProvider(entries, { ...o, cache: true }).screen(subjects))).toBe(JSON.stringify(brute(entries, subjects, o)));
    await check();
    entries[3]!.aliases.push(subjects[0]!.name); await check();
    entries[5]!.active = !entries[5]!.active; await check();
    entries.reverse(); await check();
    entries[7]!.name = subjects[1]!.name; await check();
  });
});
