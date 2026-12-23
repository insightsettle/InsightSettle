// QA round 3 (M3): building the list index is linear and cached per list version. Fictional entries only.
import { expect, it } from "vitest";
import { listFingerprint, localListProvider, type ListEntry } from "../aml/screening";

const syll = ["al", "ra", "mi", "sa", "ha", "ka", "di", "fa", "na", "zu", "qa", "bi", "lo", "te", "ya", "mu"];
const word = (i: number, k: number) => Array.from({ length: 2 + ((i >> k) % 2) }, (_, j) => syll[(i * 7 + j * 13 + k) % syll.length]).join("");
const makeEntries = (n: number): ListEntry[] => Array.from({ length: n }, (_, i) => ({ id: `e${i}`, list_code: "big", category: "sanctions", name: `${word(i, 0)} ${word(i, 1)} ${word(i, 2)}`,
  aliases: [`${word(i, 3)} ${word(i, 1)}`, `${word(i, 4)} ${word(i, 2)}`, `${word(i, 5)} ${word(i, 0)}`], country: null, date_of_birth: null, reference: null, active: true }));

/** Pseudo-random Latin names: many distinct tokens (closer to a real list than the 16-syllable corpus). */
function diverseEntries(n: number): ListEntry[] {
  let seed = 12345;
  const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32);
  const letters = "abdefghijklmnoqrstuwyz", vowels = "aeiou";
  const tok = () => Array.from({ length: 2 + Math.floor(rnd() * 3) }, () => letters[Math.floor(rnd() * letters.length)]! + vowels[Math.floor(rnd() * 5)]!).join("");
  const name = () => Array.from({ length: 2 + Math.floor(rnd() * 2) }, tok).join(" ");
  return Array.from({ length: n }, (_, i) => ({ id: `d${i}`, list_code: "div", category: "sanctions", name: name(), aliases: [name(), name(), name()], country: null, date_of_birth: null, reference: null, active: true }));
}

for (const n of [5000, 20000]) it(`index build for ${n} entries x 4 variants`, () => {
  const entries = makeEntries(n);
  const t0 = performance.now(); localListProvider(entries); console.info(`QA3-INDEX n=${n}: ${(performance.now() - t0).toFixed(0)} ms`);
}, 300_000);

it("builds the index for 50,000 entries x 4 variants in under 1 s (linear build)", () => {
  const entries = makeEntries(50_000);
  localListProvider(makeEntries(500)); // warm-up (JIT)
  const t0 = performance.now(); localListProvider(entries); const ms = performance.now() - t0;
  console.info(`QA3-INDEX n=50000: ${ms.toFixed(0)} ms`);
  expect(ms).toBeLessThan(1000);
}, 300_000);

const party = [{ userId: "u", kind: "person" as const, name: "Fictional Buyer Person", country: "SA" }, { userId: "u", kind: "business" as const, name: "Fictional Trading Company", country: "SA" },
  { userId: "u", kind: "authorised_person" as const, name: "خالد سعد الحربي", country: "SA" }, { userId: "u", kind: "payout_account" as const, name: "Fictional Trading Co", country: "SA" }];
async function medianScreen(provider: ReturnType<typeof localListProvider>) {
  await provider.screen(party); // warm-up (also fills the lazily computed skeletons for the Arabic name)
  const runs: number[] = [];
  for (let i = 0; i < 5; i++) { const t = performance.now(); await provider.screen(party); runs.push(performance.now() - t); }
  return runs.sort((a, b) => a - b)[2]!;
}

it("diverse list of 5,000 entries x 4 variants: a party (incl. an Arabic name) screens in under 200 ms", async () => {
  const median = await medianScreen(localListProvider(diverseEntries(5000)));
  console.info(`QA3-INDEX diverse n=5000: screen median ${median.toFixed(1)} ms`);
  expect(median).toBeLessThan(200);
}, 300_000);

it("diverse list of 50,000 entries x 4 variants stays usable (logged; loose bound for slow CI machines)", async () => {
  const entries = diverseEntries(50_000);
  const t0 = performance.now(); const provider = localListProvider(entries); const build = performance.now() - t0;
  const median = await medianScreen(provider);
  console.info(`QA3-INDEX diverse n=50000: build ${build.toFixed(0)} ms, screen median ${median.toFixed(1)} ms`);
  expect(build).toBeLessThan(3000);
  expect(median).toBeLessThan(1000);
}, 300_000);

it("caches one index per list version and rebuilds when any screened field changes", async () => {
  const entries = makeEntries(20_000);
  localListProvider(entries, { cache: true });
  const t0 = performance.now(); localListProvider(entries.map((e) => ({ ...e })), { cache: true }); const cached = performance.now() - t0;
  console.info(`QA3-INDEX cached lookup n=20000: ${cached.toFixed(1)} ms`);
  expect(cached).toBeLessThan(100);
  const changed = entries.map((e, i) => (i === 7 ? { ...e, aliases: [...e.aliases, "Fictional Listed Person"] } : e));
  expect(listFingerprint(changed)).not.toBe(listFingerprint(entries));
  expect(listFingerprint(entries.map((e, i) => (i === 3 ? { ...e, date_of_birth: "1970-01-01" } : e)))).not.toBe(listFingerprint(entries));
  const o = await localListProvider(changed, { cache: true }).screen([{ userId: "u", kind: "person", name: "Fictional Listed Person", country: null }]);
  expect(o.connected && o.matches.some((m) => m.entryId === "e7")).toBe(true);
}, 300_000);
