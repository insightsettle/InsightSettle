import { expect, it } from "vitest";

import { localListProvider, type ListEntry } from "./screening";

/** N6 (QA round 2): CPU cost against 5,000 fictional entries with 3 aliases each, one party with 4 subjects. */
const syll = ["al", "ra", "mi", "sa", "ha", "ka", "di", "fa", "na", "zu", "qa", "bi", "lo", "te", "ya", "mu"];
const word = (i: number, k: number) => Array.from({ length: 2 + ((i >> k) % 2) }, (_, j) => syll[(i * 7 + j * 13 + k) % syll.length]).join("");
const entries: ListEntry[] = Array.from({ length: 5000 }, (_, i) => ({ id: `e${i}`, list_code: "big", category: "sanctions", name: `${word(i, 0)} ${word(i, 1)} ${word(i, 2)}`,
  aliases: [`${word(i, 3)} ${word(i, 1)}`, `${word(i, 4)} ${word(i, 2)}`, `${word(i, 5)} ${word(i, 0)}`], country: null, date_of_birth: null, reference: null, active: true }));
const subjects = [{ userId: "u", kind: "person" as const, name: "Fictional Buyer Person", country: "SA" }, { userId: "u", kind: "business" as const, name: "Fictional Trading Company", country: "SA" },
  { userId: "u", kind: "authorised_person" as const, name: "Fictional Manager", country: "SA" }, { userId: "u", kind: "payout_account" as const, name: "Fictional Trading Co", country: "SA" }];

it("screens one party (4 subjects) in under 200 ms against 5,000 entries x 3 aliases (index built once)", async () => {
  const provider = localListProvider(entries); // built once per job run / money step
  await provider.screen(subjects); // warm-up
  const runs: number[] = [];
  for (let i = 0; i < 5; i++) { const t0 = performance.now(); await provider.screen(subjects); runs.push(performance.now() - t0); }
  const median = runs.sort((a, b) => a - b)[2]!;
  console.info(`screening perf: median ${median.toFixed(1)} ms per party (runs ${runs.map((r) => r.toFixed(0)).join(", ")})`);
  expect(median).toBeLessThan(200);
}, 120_000);

it("a party whose names share keys with many entries still stays within budget", async () => {
  const provider = localListProvider(entries);
  const busy = [{ userId: "u", kind: "person" as const, name: "Ra Mi Sa Ha", country: null }];
  const t0 = performance.now(); await provider.screen(busy); const ms = performance.now() - t0;
  console.info(`screening perf (key-heavy name): ${ms.toFixed(1)} ms`);
  expect(ms).toBeLessThan(400);
}, 120_000);
