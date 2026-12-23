// QA round 3 (H1): the list pre-filter must find everything that brute force (scoring every name and alias) finds.
// Fictional / illustrative names only. Originally a QA probe; kept as a permanent regression test.
import { describe, expect, it } from "vitest";
import { localListProvider, matchStrength, type ListEntry, type MatchStrength } from "../aml/screening";
import { matchTokens, nameTokens } from "../aml/normalize";

const entry = (name: string, over: Partial<ListEntry> = {}): ListEntry => ({ id: name, list_code: "qa", category: "sanctions", name, aliases: [], country: null, date_of_birth: null, reference: null, active: true, ...over });
type Subject = { name: string; dateOfBirth?: string | null; nationality?: string | null };
const rank = (s: MatchStrength | null) => (s === "strong" ? 2 : s === "review" ? 1 : 0);

function evidence(e: ListEntry, s: Subject) {
  const dob = s.dateOfBirth && e.date_of_birth ? (s.dateOfBirth === e.date_of_birth ? "match" : "conflict") : "unknown";
  const nat = s.nationality && e.country ? (s.nationality === e.country ? "match" : "conflict") : "unknown";
  return { category: e.category, dob: dob as any, nationality: nat as any, holdThreshold: 0.95, reviewThreshold: 0.88, crossScriptReviewThreshold: 0.8 };
}
/** QA's brute force: the best-SCORING variant decides (no pre-filter). */
function brute(e: ListEntry, s: Subject) {
  let best: ReturnType<typeof matchTokens> | null = null;
  for (const n of [e.name, ...e.aliases]) { const m = matchTokens(nameTokens(s.name), nameTokens(n)); if (!best || m.score > best.score) best = m; }
  if (!best || best.score < 0.7) return null;
  return { strength: matchStrength(best, evidence(e, s)), score: best.score, cov: best.entryCoverage };
}
/** Brute force with the provider's selection rule: every variant is scored, the strongest result wins (then the score). */
function bruteStrongest(e: ListEntry, s: Subject): MatchStrength | null {
  let best: MatchStrength | null = null;
  for (const n of [e.name, ...e.aliases]) {
    const m = matchTokens(nameTokens(s.name), nameTokens(n));
    if (m.score < 0.7) continue;
    const st = matchStrength(m, evidence(e, s));
    if (rank(st) > rank(best)) best = st;
  }
  return best;
}
async function viaProvider(e: ListEntry, s: Subject) {
  const o = await localListProvider([e]).screen([{ userId: "u", kind: "person", country: null, ...s }]);
  if (!o.connected) throw new Error("nc");
  return o.matches.find((m) => m.basis === "name")?.strength ?? null;
}

const DOB = "1970-01-01";
const pairs: [string, string][] = [
  ["Muammar Gaddafi", "Muammar Qaddafi"], ["Muammar Gaddafi", "Moammar Kadhafi"], ["Gamal Nasser", "Jamal Nasser"],
  ["Yosef Hamdan", "Josef Hamdan"], ["Ahmed Rashid", "Achmed Rashid"], ["Ali Al-Rashid", "Ali Alrashid"], ["Ali El-Sayed", "Ali Elsayed"],
  ["Zaid Dhahabi", "Zaid Zahabi"], ["Khalid Saad Al-Harbi", "Halid Saad Harbi"], ["Omar Hussein", "Hussein Omar"],
  ["Usama Kamal", "Osama Kamal"], ["Abdulrahman Saleh", "Abdul Rahman Saleh"], ["Abd al-Rahman Hassan", "Abdulrahman Hassan"],
  ["Khalid Saad Al-Harbi", "خالد سعد الحربي"], ["زيد قمر", "Zaid Qamar"], ["Qasim Salem", "Gasim Salem"], ["Hamad Bin Jassim", "Hamad Bin Gassim"],
  ["Mohammed Ahmed Hassan", "Muhammad Ahmad Hasan"], ["Yusuf Ibrahim", "Youssef Ebrahim"], ["Ali Hassan Saleh", "Saleh Ali Hassan"],
  ["Saad Alotaibi", "Saad Al-Otaibi"], ["Fahad Al-Otaibi", "Fahad Alotaibi"],
];

describe("QA3 H1 pre-filter vs brute force (same DOB, so a hold is expected when the name is close)", () => {
  it("drops nothing: the provider returns exactly what brute force returns for every pair", async () => {
    const drops: string[] = [];
    for (const [listed, screened] of pairs) {
      const e = entry(listed, { date_of_birth: DOB });
      const b = brute(e, { name: screened, dateOfBirth: DOB })?.strength ?? null;
      const p = await viaProvider(e, { name: screened, dateOfBirth: DOB });
      if (b !== p) drops.push(`${listed} ~ ${screened}: brute=${b} provider=${p}`);
    }
    expect(drops).toEqual([]);
  });
  it("the nine spelling pairs from QA round 3 hold (strong) with the same date of birth", async () => {
    const nine: [string, string][] = [["Muammar Gaddafi", "Muammar Qaddafi"], ["Muammar Gaddafi", "Moammar Kadhafi"], ["Gamal Nasser", "Jamal Nasser"],
      ["Qasim Salem", "Gasim Salem"], ["Hamad Bin Jassim", "Hamad Bin Gassim"], ["Yosef Hamdan", "Josef Hamdan"], ["Ahmed Rashid", "Achmed Rashid"],
      ["Ali Al-Rashid", "Ali Alrashid"], ["Ali El-Sayed", "Ali Elsayed"], ["Saad Alotaibi", "Saad Al-Otaibi"]];
    for (const [listed, screened] of nine) expect(await viaProvider(entry(listed, { date_of_birth: DOB }), { name: screened, dateOfBirth: DOB }), `${listed} ~ ${screened}`).toBe("strong");
  });
  it("a joined article matches the separate one; tokens are never changed (QA round 4)", () => {
    expect(matchTokens(nameTokens("Alotaibi"), nameTokens("Al-Otaibi")).score).toBe(1);
    expect(matchTokens(nameTokens("Ali Alrashid"), nameTokens("Ali Al-Rashid")).score).toBe(1);
    expect(matchTokens(nameTokens("Ali Elsayed"), nameTokens("Ali El-Sayed")).score).toBe(1);
    expect(nameTokens("Ali Alrashid")).toEqual(["ali", "alrashid"]);
    expect(nameTokens("Alexander Albert")).toEqual(["alexander", "albert"]);
    expect(nameTokens("Elham Alia Ali")).toEqual(["elham", "alia", "ali"]);
  });
  it("alias that would otherwise be missed is found through the alias variant", async () => {
    const e = entry("Muammar Gaddafi", { aliases: ["Muammar Qaddafi"], date_of_birth: DOB });
    expect(await viaProvider(e, { name: "Muammar Qaddafi", dateOfBirth: DOB })).toBe("strong");
  });
});

const firstLatin = ["Mohammed", "Ahmed", "Abdullah", "Ali", "Omar", "Khalid", "Hassan", "Hussein", "Saad", "Faisal", "Fahad", "Sultan", "Nasser", "Yousef", "Ibrahim", "Salem", "Majed", "Turki", "Abdulaziz", "Abdulrahman", "Gamal", "Qasim", "Jassim", "Achmed"];
const familyLatin = ["Al-Ghamdi", "Alghamdi", "Al-Otaibi", "Alotaibi", "Al-Qahtani", "Algahtani", "Al-Harbi", "El-Sayed", "Elsayed", "Al-Zahrani", "Gaddafi", "Qaddafi", "Hassan", "Saleh", "Ahmed"];
const listNames = ["Ali Al-Ghamdi", "Mohammed Al-Otaibi", "Saad Al-Qahtani", "Khalid Al-Harbi", "Omar El-Sayed", "Hassan Al-Zahrani", "Muammar Gaddafi", "Jamal Hassan", "Gasim Saleh", "Yusuf Ahmed", "Ahmad Rashid", "Faisal Alghamdi"];

async function compareCorpus(entries: ListEntry[], names: string[], subjectExtra: (i: number) => Partial<Subject> = () => ({})) {
  const provider = localListProvider(entries);
  const counts = { subjects: names.length, bruteStrong: 0, provStrong: 0, bruteReview: 0, provReview: 0, missedHolds: 0, missedAlerts: 0, differentFromStrongestBrute: 0 };
  const missed: string[] = [];
  for (const [i, name] of names.entries()) {
    const s: Subject = { name, ...subjectExtra(i) };
    const o = await provider.screen([{ userId: "u", kind: "person", country: null, ...s }]);
    if (!o.connected) throw new Error("nc");
    for (const e of entries) {
      const b = brute(e, s)?.strength ?? null;
      const p = o.matches.find((m) => m.entryId === e.id)?.strength ?? null;
      if (b === "strong") counts.bruteStrong++; if (b === "review") counts.bruteReview++;
      if (p === "strong") counts.provStrong++; if (p === "review") counts.provReview++;
      if (b === "strong" && p !== "strong") { counts.missedHolds++; missed.push(`${name} ~ ${e.name} (hold)`); }
      if (b === "review" && !p) { counts.missedAlerts++; missed.push(`${name} ~ ${e.name} (alert)`); }
      if (bruteStrongest(e, s) !== p) counts.differentFromStrongestBrute++;
    }
  }
  return { counts, missed };
}

describe("QA3 H1 corpus: provider vs brute force", () => {
  it("QA corpus (360 names x 12 entries, no DOB, no nationality): 0 missed holds, 0 missed alerts", async () => {
    const names = firstLatin.flatMap((f) => familyLatin.map((l) => `${f} ${l}`));
    const { counts, missed } = await compareCorpus(listNames.map((n) => entry(n)), names);
    console.info("QA3-CORPUS", JSON.stringify(counts));
    expect(missed).toEqual([]);
    expect(counts.differentFromStrongestBrute).toBe(0);
    expect(counts.provReview).toBe(counts.bruteReview);
    expect(counts.provStrong).toBe(counts.bruteStrong);
  });
  it("same corpus with the same DOB on every entry (holds expected): 0 missed holds, 0 missed alerts", async () => {
    const names = firstLatin.flatMap((f) => familyLatin.map((l) => `${f} ${l}`));
    const { counts, missed } = await compareCorpus(listNames.map((n) => entry(n, { date_of_birth: DOB })), names, () => ({ dateOfBirth: DOB }));
    console.info("QA3-CORPUS-DOB", JSON.stringify(counts));
    expect(counts.bruteStrong).toBeGreaterThan(0);
    expect(missed).toEqual([]);
    expect(counts.differentFromStrongestBrute).toBe(0);
  });
  it("mixed Arabic/Latin entries with aliases and spelling variants: identical to brute force", async () => {
    const entries = [
      entry("Muammar Gaddafi", { aliases: ["معمر القذافي", "Moammar Kadhafi"], date_of_birth: DOB }),
      entry("خالد سعد الحربي", { aliases: ["Khalid Saad Al-Harbi"], country: "YE" }),
      entry("Jamal Abdulnasser", { aliases: ["جمال عبدالناصر"] }),
      entry("Yusuf Al-Otaibi", { category: "pep", aliases: ["Yousef Alotaibi"] }),
      entry("Zaid Qamar", { category: "internal_watchlist" }),
    ];
    const names = ["Muammar Qaddafi", "معمر القذافي", "Moamar Gadafi", "Khalid Saad Alharbi", "خالد الحربي", "Gamal Abdel Nasser", "Gamal Abdulnasser",
      "Yosef Alotaibi", "يوسف العتيبي", "زيد قمر", "Zayd Qamar", "Saad Alghamdi", "Omar Hussein", "Achmed Rashid", "Josef Al-Otaibi"];
    const { counts, missed } = await compareCorpus(entries, names, (i) => (i % 2 ? { dateOfBirth: DOB, nationality: "YE" } : {}));
    console.info("QA3-CORPUS-MIXED", JSON.stringify(counts));
    expect(missed).toEqual([]);
    expect(counts.differentFromStrongestBrute).toBe(0);
  });
});

describe("QA3 L5/N1/N2 spot checks", () => {
  it("swapped order", async () => {
    expect(await viaProvider(entry("Khalid Saad Al-Harbi", { country: "YE" }), { name: "Al-Harbi Khalid Saad", nationality: "YE" })).toBe("review");
    expect(await viaProvider(entry("Khalid Saad Al-Harbi", { country: "YE" }), { name: "Khalid Saad Al-Harbi", nationality: "YE" })).toBe("strong");
    expect(await viaProvider(entry("Omar Hussein", { date_of_birth: DOB }), { name: "Hussein Omar", dateOfBirth: DOB })).toBe("strong");
  });
  it("N1: nationality conflict + same DOB still holds; residence ignored", async () => {
    expect(await viaProvider(entry("Omar Hussein", { country: "SY", date_of_birth: DOB }), { name: "Omar Hussein", dateOfBirth: DOB, nationality: "SA" })).toBe("strong");
  });
  it("N2: cross-script 2-token review at 0.80", async () => {
    expect(await viaProvider(entry("Zaid Qamar"), { name: "زيد قمر" })).toBe("review");
  });
});
