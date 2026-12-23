import { describe, expect, it } from "vitest";

import { localListProvider, type ListEntry } from "./screening";

/**
 * H3 calibration (from the independent QA): 40 fictional sanctions-style entries built from very common Gulf names, and
 * 1,400 fictional customers from common first and family names (Latin and Arabic, two and three tokens). A money hold
 * must stay below 2%; true matches (same full name AND same date of birth) must still hold.
 */
const firstLatin = ["Mohammed", "Ahmed", "Abdullah", "Ali", "Omar", "Khalid", "Hassan", "Hussein", "Saad", "Faisal", "Fahad", "Sultan", "Nasser", "Yousef", "Ibrahim", "Salem", "Majed", "Turki", "Abdulaziz", "Abdulrahman"];
const familyLatin = ["Al-Ghamdi", "Al-Otaibi", "Al-Qahtani", "Al-Harbi", "Al-Shehri", "Al-Zahrani", "Al-Dosari", "Al-Mutairi", "Al-Anazi", "Al-Shammari", "Al-Khalifa", "Al-Mansoori", "Hassan", "Saleh", "Ahmed"];
const firstAr = ["محمد", "أحمد", "عبدالله", "علي", "عمر", "خالد", "حسن", "حسين", "سعد", "فيصل", "فهد", "سلطان", "ناصر", "يوسف", "إبراهيم", "سالم", "ماجد", "تركي", "عبدالعزيز", "عبدالرحمن"];
const familyAr = ["الغامدي", "العتيبي", "القحطاني", "الحربي", "الشهري", "الزهراني", "الدوسري", "المطيري", "العنزي", "الشمري", "الخليفة", "المنصوري", "حسن", "صالح", "أحمد"];
const listNames = ["Ali Hassan Saleh", "Mohammed Ahmed Hassan", "Omar Hussein", "Khalid Saad Al-Harbi", "Abdullah Ali Ahmed", "Hassan Ali", "Ahmad Hasan", "Ibrahim Saleh", "Yusuf Ibrahim", "Faisal Nasser",
  "Saad Ali", "Majid Salem", "Turki Fahd", "Sultan Mohammed", "Nasir Ahmad", "Umar Ali", "Amir Ali", "Abdel Aziz Saleh", "Abd al-Rahman Hassan", "Muhammad Abdallah",
  "Husayn Ali", "Hasan Husayn", "Ahmed Mohamed", "Salim Ahmad", "Fahad Sultan", "Khalid Hussein", "Yousef Hassan", "Ali Ahmad", "Ibrahim Ali", "Nasser Saleh",
  "Saleh Mohammed", "Omar Ahmed", "Hussein Saleh", "Abdullah Hassan", "Mohammed Ali", "Ahmed Ali", "Ali Mohammed", "Hassan Ahmed", "Faisal Ali", "Saad Hassan"];
const DOB = (i: number) => `19${60 + (i % 30)}-0${1 + (i % 9)}-1${i % 9}`;
const entries: ListEntry[] = listNames.map((n, i) => ({ id: `e${i}`, list_code: "qa", category: "sanctions", name: n, aliases: [], country: null, date_of_birth: DOB(i), reference: null, active: true }));
const cross = (a: string[], b: string[]) => a.flatMap((x) => b.map((y) => `${x} ${y}`));
const customers = [
  ...cross(firstLatin, familyLatin),
  ...cross(firstAr, familyAr),
  ...cross(firstLatin, firstLatin).map((n, i) => `${n} ${familyLatin[i % familyLatin.length]}`),
  ...cross(firstAr, firstAr).map((n, i) => `${n} ${familyAr[i % familyAr.length]}`),
];

describe("H3 calibration: holds on common Gulf names", () => {
  it("1,400 fictional customers (no date of birth match): fewer than 2% are put on a money hold", async () => {
    expect(customers).toHaveLength(1400);
    const provider = localListProvider(entries);
    let holds = 0, reviews = 0;
    for (const [i, name] of customers.entries()) {
      // Customers have their own (different) dates of birth, as real profiles do.
      const out = await provider.screen([{ userId: `u${i}`, kind: "person", name, country: "SA", dateOfBirth: "2001-05-05" }]);
      if (!out.connected) throw new Error("not connected");
      if (out.result === "potential_match") holds++;
      else if (out.matches.some((m) => m.strength === "review")) reviews++;
    }
    expect(holds / customers.length).toBeLessThan(0.02);
    // Review alerts are cheap (no hold); report them so the threshold can be calibrated.
    console.info(`calibration: holds ${holds}/1400 (${((100 * holds) / 1400).toFixed(2)}%), review-only ${reviews}/1400`);
  });

  it("QA's original setting (no date of birth on the list entries or the customers): still fewer than 2% holds", async () => {
    const provider = localListProvider(entries.map((e) => ({ ...e, date_of_birth: null })));
    let holds = 0, reviews = 0;
    for (const [i, name] of customers.entries()) {
      const out = await provider.screen([{ userId: `u${i}`, kind: "person", name, country: "SA" }]);
      if (out.connected && out.result === "potential_match") holds++;
      else if (out.connected && out.matches.some((m) => m.strength === "review")) reviews++;
    }
    expect(holds / customers.length).toBeLessThan(0.02);
    expect(reviews / customers.length).toBeLessThan(0.3);
    console.info(`calibration (no DOB anywhere): holds ${holds}/1400 (${((100 * holds) / 1400).toFixed(2)}%), review-only ${reviews}/1400`);
  });

  it("true matches still hold: the same full name and the same date of birth (every list entry)", async () => {
    const provider = localListProvider(entries);
    for (const [i, name] of listNames.entries()) {
      const out = await provider.screen([{ userId: "u", kind: "person", name, country: "SA", dateOfBirth: DOB(i) }]);
      expect(out.connected && out.result, name).toBe("potential_match");
    }
  });

  it("a true match in Arabic script with the same date of birth holds", async () => {
    const out = await localListProvider(entries).screen([{ userId: "u", kind: "person", name: "علي حسن صالح", country: "SA", dateOfBirth: DOB(0) }]);
    expect(out.connected && out.result).toBe("potential_match");
  });
});

describe("QA round 2 calibration matrix", () => {
  const run = async (list: ListEntry[], subject: (i: number) => { country: string | null; nationality?: string | null; dateOfBirth?: string }) => {
    const p = localListProvider(list); let holds = 0, reviews = 0;
    for (const [i, name] of customers.entries()) {
      const o = await p.screen([{ userId: `u${i}`, kind: "person", name, ...subject(i) }]);
      if (o.connected && o.result === "potential_match") holds++;
      else if (o.connected && o.matches.some((m) => m.strength === "review")) reviews++;
    }
    return { holds, reviews };
  };
  it("entries with nationality codes, customers resident in SA with a nationality code: holds stay below 2%", async () => {
    const noDob = entries.map((x) => ({ ...x, date_of_birth: null, country: "SA" }));
    const sameNat = await run(noDob, () => ({ country: "SA", nationality: "SA" }));
    const residenceOnly = await run(noDob, () => ({ country: "SA" }));
    expect(sameNat.holds / 1400).toBeLessThan(0.02);
    // Residence never corroborates: only the one exact 3-token same-script name holds (as without any country).
    expect(residenceOnly.holds).toBeLessThanOrEqual(1);
    console.info(`calibration (entries SA, customers nationality SA, no DOB): holds ${sameNat.holds}/1400 (${((100 * sameNat.holds) / 1400).toFixed(2)}%), review ${sameNat.reviews}/1400 (${((100 * sameNat.reviews) / 1400).toFixed(1)}%)`);
    console.info(`calibration (entries SA, customers resident SA only): holds ${residenceOnly.holds}/1400, review ${residenceOnly.reviews}/1400 (${((100 * residenceOnly.reviews) / 1400).toFixed(1)}%)`);
  }, 60_000);
});
