import { expect, it, vi } from "vitest";
import { findCatalogFood } from "./catalogMatching";
import { getCatalogCache } from "./catalogRuntime";
import { findTacoFood, getTacoCatalog } from "./tacoLookup";

vi.mock("./catalogRuntime", () => ({ getCatalogCache: vi.fn() }));

// #1306 item 8: previously inspected public calibration cases, never holdout.
// Labels come from the corpus variants and canonical TACO slugs, not scorer output.
const pair = [
  ["c-iogurte-natural", "iogurte natural", "taco-iogurte-natural"],
  ["c-iogurte-morango", "iogurte de morango", "taco-iogurte-sabor-morango"],
] as const;
const slugSet = new Set<string>(pair.map(row => row[2]));
type Outcome = "exact" | "missedPresent" | "incompatible" | "correctNoMatch";
function classify(expected: string | null, observed: string | null): Outcome {
  if (observed !== null) return observed === expected ? "exact" : "incompatible";
  return expected === null ? "correctNoMatch" : "missedPresent";
}

it("counts misses separately from rejection of incompatible variants", () => {
  expect(classify("a", "a")).toBe("exact");
  expect(classify("a", null)).toBe("missedPresent");
  expect(classify("a", "b")).toBe("incompatible");
  expect(classify(null, "b")).toBe("incompatible");
  expect(classify(null, null)).toBe("correctNoMatch");
});

it("measures lexical coverage independently of TACO fallback", () => {
  const catalog = getTacoCatalog().filter(row => slugSet.has(row.slug));
  expect(catalog.map(row => row.slug).sort()).toEqual([...slugSet].sort());
  const outcomes: Array<{ caseId: string; layout: string; primary: Outcome; reachedTaco: boolean; final: Outcome }> = [];
  for (const [caseId, query, expected] of pair) {
    const layouts = [
      ["pair", catalog],
      ["reverse", [...catalog].reverse()],
      ["expectedOnly", catalog.filter(row => row.slug === expected)],
      ["incompatibleOnly", catalog.filter(row => row.slug !== expected)],
    ] as const;
    for (const [layout, entries] of layouts) {
      vi.mocked(getCatalogCache).mockReturnValue(entries);
      const lexical = findCatalogFood(query)?.slug ?? null;
      const hasExpected = entries.some(row => row.slug === expected);
      const primary = classify(hasExpected ? expected : null, lexical);
      // Model only the lexical-to-TACO fallback expression, not the full router.
      const final = classify(expected, lexical ?? findTacoFood(query)?.slug ?? null);
      outcomes.push({ caseId, layout, primary, reachedTaco: lexical === null, final });
    }
  }
  const count = (stage: "primary" | "final") => Object.fromEntries(
    (["exact", "missedPresent", "incompatible", "correctNoMatch"] as const)
      .map(outcome => [outcome, outcomes.filter(row => row[stage] === outcome).length]),
  );
  console.info("C3_LEXICAL_STAGE_COVERAGE " + JSON.stringify({
    scope: "synthetic-calibration-only",
    measurements: outcomes.length, primary: count("primary"), final: count("final"),
    reachedTaco: outcomes.filter(row => row.reachedTaco).length, outcomes,
  }));
  expect(outcomes).toHaveLength(pair.length * 4);
  expect(outcomes.every(row => row.primary !== "incompatible")).toBe(true);
  expect(outcomes.every(row => row.final === "exact")).toBe(true);
  vi.mocked(getCatalogCache).mockReset();
});
