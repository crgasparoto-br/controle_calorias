import { afterEach, describe, expect, it, vi } from "vitest";
import { getCatalogCache } from "./catalogRuntime";
import { findCatalogFood } from "./catalogMatching";
import type { CatalogFoodReference } from "./foodCatalogReference";

vi.mock("./catalogRuntime", () => ({ getCatalogCache: vi.fn() }));

const cache = vi.mocked(getCatalogCache);

afterEach(() => cache.mockReset());

function food(slug: string, name: string, aliases: string[] = []): CatalogFoodReference {
  return {
    slug, name, aliases, servingLabel: "1 porção", gramsPerServing: 100,
    calories: 100, protein: 1, carbs: 1, fat: 1,
  };
}

// Diagnostic only: a singleton exposes whether the actual lexical scorer
// admits this candidate in isolation. No duplicated scores or new threshold.
function choose(query: string, catalog: CatalogFoodReference[]) {
  cache.mockReturnValueOnce(catalog);
  return findCatalogFood(query)?.slug ?? null;
}

function inspect(query: string, catalog: CatalogFoodReference[]) {
  if (new Set(catalog.map(row => row.slug)).size !== catalog.length) {
    throw new Error("duplicate synthetic catalog slug");
  }
  const eligible = catalog.filter(row => choose(query, [row]) === row.slug);
  const topOne = choose(query, catalog);
  const possibleWinners = eligible.filter(row =>
    choose(query, [row, ...eligible.filter(other => other !== row)]) === row.slug
  );
  return { eligible: eligible.map(row => row.slug), topOne,
    possibleWinners: possibleWinners.map(row => row.slug) };
}

describe("#1306 item 8: fixed synthetic lexical candidate inventory", () => {
  const query = "café sem açúcar";
  const first = food("unsweetened-a", "Café sem açúcar");
  const second = food("unsweetened-b", "Café sem açúcar");
  const excluded = food("sweetened", "Café com açúcar");
  const outside = food("other", "Arroz integral");

  it("preserves the lexical winner and exposes an eligible alternative", () => {
    const catalog = [excluded, first, second, outside];
    expect(inspect(query, catalog)).toEqual({
      eligible: ["unsweetened-a", "unsweetened-b"],
      topOne: "unsweetened-a",
      possibleWinners: ["unsweetened-a", "unsweetened-b"],
    });
    expect(choose(query, catalog)).toBe("unsweetened-a");
    expect(choose(query, [excluded, second, outside])).toBe("unsweetened-b");
  });

  it("does not turn baseline tie-break by input order into unique eligibility", () => {
    const forward = inspect(query, [first, second]);
    const reverse = inspect(query, [second, first]);
    expect(forward.topOne).toBe("unsweetened-a");
    expect(reverse.topOne).toBe("unsweetened-b");
    expect([...forward.possibleWinners].sort()).toEqual([...reverse.possibleWinners].sort());
  });

  it("does not report an eligible lower-ranked alternative as a winning tie", () => {
    const lower = food("lower-ranked", "Café sem açúcar premium");
    expect(inspect(query, [lower, first])).toEqual({
      eligible: ["lower-ranked", "unsweetened-a"],
      topOne: "unsweetened-a",
      possibleWinners: ["unsweetened-a"],
    });
  });

  it("distinguishes a protocol label from a missing label without treating either as score", () => {
    const labels = new Map([
      ["unsweetened-a", "compatible"],
      ["sweetened", "incompatible"],
    ]);
    const result = inspect(query, [first, second, excluded, outside]);
    expect(result.eligible.map(id => [id, labels.get(id) ?? "unjudged"])).toEqual([
      ["unsweetened-a", "compatible"],
      ["unsweetened-b", "unjudged"],
    ]);
    expect(labels.get("sweetened")).toBe("incompatible");
    expect(labels.get("other")).toBeUndefined();
  });

  it("reports no lexical candidate and rejects an ambiguous inventory key", () => {
    expect(inspect(query, [excluded, outside])).toEqual({
      eligible: [], topOne: null, possibleWinners: [],
    });
    expect(() => inspect(query, [first, { ...second, slug: first.slug }]))
      .toThrow("duplicate synthetic catalog slug");
  });
});
