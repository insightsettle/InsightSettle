// QA round 4: joined al/el article (recall and false-hold probes), ASCII fast path, timing on 5k / 50k lists. Fictional names.
// Originally a QA probe; kept as a permanent regression test (the probes that only print are informational).
import { describe, expect, it } from "vitest";
import { localListProvider, type ListEntry } from "../aml/screening";
import { matchNames, nameTokens } from "../aml/normalize";

const entry = (id: string, name: string, over: Partial<ListEntry> = {}): ListEntry => ({ id, list_code: "qa", category: "sanctions", name, aliases: [], country: null, date_of_birth: null, reference: null, active: true, ...over });
async function strength(list: string, subject: string, over: Partial<ListEntry> = {}, subj: { dateOfBirth?: string; nationality?: string } = {}) {
  const o = await localListProvider([entry("e", list, over)]).screen([{ userId: "u", kind: "person", name: subject, country: null, ...subj }]);
  if (!o.connected) throw new Error("nc");
  return o.matches.find((m) => m.basis === "name")?.strength ?? null;
}

describe("QA4 joined article", () => {
  it("short al/el names are kept whole", () => {
    for (const n of ["Alan", "Elias", "Aldo", "Elham", "Alia", "Alaa", "Ali", "Elsa"]) expect(nameTokens(n)).toEqual([n.toLowerCase()]);
  });
  it("prints what 6+ letter Latin al/el names become", () => {
    const names = ["Alfonso", "Alvaro", "Alonso", "Alicia", "Aliyah", "Aliyev", "Alisher", "Almeida", "Alvarez", "Elijah", "Elvira", "Elmira", "Alastair",
      "Alexei", "Alexey", "Aleksei", "Aleksandr", "Alexandr", "Aleksander", "Alejandro", "Elisabeth", "Eleonora", "Alessio", "Alberta"];
    console.log("QA4 stripped:", names.map((n) => `${n}->${nameTokens(n).join(" ")}`).join(", "));
    for (const n of names) expect(nameTokens(n), n).toEqual([n.toLowerCase()]); // never mangled
  });
  it("a joined article still matches the separate one (Alotaibi = Al-Otaibi, Alrashid = Al-Rashid, Elsayed = El-Sayed)", async () => {
    for (const [l, s] of [["Saad Al-Otaibi", "Saad Alotaibi"], ["Saad Alotaibi", "Saad Al-Otaibi"], ["Ali Al-Rashid", "Ali Alrashid"], ["Ali Alrashid", "Ali Al Rashid"], ["Omar El-Sayed", "Omar Elsayed"]] as const) {
      expect(matchNames(s, l).score, `${l} vs ${s}`).toBe(1);
      expect(await strength(l, s, { date_of_birth: "1970-01-01" }, { dateOfBirth: "1970-01-01" }), `${l} vs ${s}`).toBe("strong");
    }
  });
  it("recall: the same person, one side in the AL_EL_NAMES set and the other not", async () => {
    const pairs: [string, string][] = [
      ["Alexander Lukashenko", "Aleksandr Lukashenko"], ["Alexander Lukashenko", "Alexandr Lukashenko"], ["Aleksandr Lukashenko", "Alexander Lukashenko"],
      ["Elizabeth Fictional Brown", "Elisabeth Fictional Brown"], ["Alexander Ivanovich Petrov", "Aleksander Ivanovich Petrov"], ["Ilham Aliyev", "Ilham Aliev"],
      ["Alexandre Fictif", "Aleksandre Fictif"], ["Alexis Fictional", "Aleksis Fictional"],
    ];
    const out: string[] = [];
    for (const [l, s] of pairs) {
      const m = matchNames(s, l);
      out.push(`${l} vs ${s}: score=${m.score} cov=${m.entryCoverage} plain=${await strength(l, s)} sameDOB=${await strength(l, s, { date_of_birth: "1954-08-30" }, { dateOfBirth: "1954-08-30" })}`);
    }
    console.log("QA4 recall:\n" + out.join("\n"));
    for (const [l, s] of pairs) {
      expect(await strength(l, s), `${l} vs ${s}`).not.toBeNull();
      expect(await strength(l, s, { date_of_birth: "1954-08-30" }, { dateOfBirth: "1954-08-30" }), `${l} vs ${s}`).toBe("strong");
      expect(matchNames(s, l).score, `${l} vs ${s}`).toBeGreaterThanOrEqual(0.94);
    }
    expect(matchNames("Alexander Lukashenko", "Aleksandr Lukashenko").score).toBe(0.973); // same as before the article change
    expect(matchNames("Ilham Aliyev", "Ilham Aliev").score).toBe(1);
  });
  it("false holds: Latin names whose remainder resembles a listed Arabic name", async () => {
    const list = ["Hamida Fictional", "Mira Hassan", "Sina Rahimi", "Faro Khalil", "Varez Saleh", "Ijah Omar", "Meida Nasser", "Onso Karim"];
    const subj = ["Almeida Fictional", "Elmira Hassan", "Alsina Rahimi", "Alfaro Khalil", "Alvarez Saleh", "Elijah Omar", "Almeida Nasser", "Alonso Karim"];
    const out: string[] = [];
    for (let i = 0; i < list.length; i++) out.push(`${list[i]} vs ${subj[i]}: ${JSON.stringify(matchNames(subj[i]!, list[i]!))} sameDOB=${await strength(list[i]!, subj[i]!, { date_of_birth: "1970-01-01" }, { dateOfBirth: "1970-01-01" })}`);
    console.log("QA4 false-hold probes:\n" + out.join("\n"));
  });
  it("ASCII fast path equals the full Unicode path (random ASCII strings)", () => {
    let s = 7; const r = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296);
    const full = (raw: string) => nameTokens(raw + "\u00a0").filter(Boolean); // forces the non-ASCII path (NBSP is whitespace)
    for (let k = 0; k < 20000; k++) {
      const n = 1 + Math.floor(r() * 25);
      let x = ""; for (let i = 0; i < n; i++) x += String.fromCharCode(Math.floor(r() * 128));
      expect(nameTokens(x)).toEqual(full(x));
    }
  });
});

describe("QA4 timing", () => {
  const syll = ["ab", "dul", "ra", "man", "kha", "lid", "mo", "ham", "med", "sa", "eed", "al", "el", "ya", "sir", "nas", "ser", "fa", "ti", "ma", "zo", "har", "qa", "dir"];
  function list(n: number, seed: number): ListEntry[] {
    let s = seed; const r = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296);
    const word = () => { let w = ""; const k = 2 + Math.floor(r() * 3); for (let i = 0; i < k; i++) w += syll[Math.floor(r() * syll.length)]; return w[0]!.toUpperCase() + w.slice(1); };
    const name = () => Array.from({ length: 2 + Math.floor(r() * 3) }, word).join(" ");
    return Array.from({ length: n }, (_, i) => entry(`t${i}`, name(), { aliases: Array.from({ length: Math.floor(r() * 3) }, name) }));
  }
  for (const n of [5000, 50000]) it(`per-party time, ${n} entries`, async () => {
    const entries = list(n, n);
    const t0 = performance.now();
    const p = localListProvider(entries, { cache: true });
    const build = performance.now() - t0;
    const subjects = ["Mohammed Abdulrahman Khalid", "Fictional Buyer", "Saeed Nasser", "Alrashid Mohamed Fatima", "Zoharqadir Elyasir", "Ab"];
    const times: number[] = [];
    for (let rep = 0; rep < 3; rep++) for (const name of subjects) {
      const t = performance.now();
      await p.screen([{ userId: "u", kind: "person", name, country: null }]);
      times.push(performance.now() - t);
    }
    times.sort((a, b) => a - b);
    const t1 = performance.now(); localListProvider(entries, { cache: true }); const cached = performance.now() - t1;
    console.log(`QA4 timing n=${n}: index build ${build.toFixed(0)} ms, cached provider ${cached.toFixed(1)} ms, per party median ${times[times.length >> 1]!.toFixed(1)} ms, max ${times[times.length - 1]!.toFixed(1)} ms`);
  }, 300_000);
});
