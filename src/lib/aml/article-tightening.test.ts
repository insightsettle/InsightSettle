import { describe, expect, it } from "vitest";

import { matchNames, tokenSimilarity } from "./normalize";

describe("QA round 4 tightening: article-stripped comparisons need an exact stem", () => {
  it("keeps the real article and transliteration pairs", () => {
    expect(tokenSimilarity("alotaibi", "otaibi")).toBe(1);
    expect(matchNames("Mohammed Alotaibi", "Mohammed Al-Otaibi").score).toBeGreaterThanOrEqual(0.95);
    expect(tokenSimilarity("aleksandr", "alexander")).toBeGreaterThanOrEqual(0.9);
    expect(tokenSimilarity("aliyev", "aliev")).toBeGreaterThanOrEqual(0.9);
    expect(tokenSimilarity("elsayed", "sayed")).toBe(1);
  });
  it("no longer turns near-miss stems into strong matches", () => {
    expect(tokenSimilarity("almeida", "medina")).toBeLessThan(0.9);
    expect(tokenSimilarity("alfonso", "fonseca")).toBeLessThan(0.9);
  });
  it("an identical stem still matches (known trade-off, documented: Alford = Ford, Elmira = Mira)", () => {
    expect(tokenSimilarity("alford", "ford")).toBe(1);
  });
});
