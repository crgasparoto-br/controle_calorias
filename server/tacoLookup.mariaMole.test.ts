import { describe, expect, it } from "vitest";
import { findTacoFood, getTacoCatalog } from "./tacoLookup";

describe("identidade nutricional do fallback TACO para Maria mole", () => {
  it("mantém uma única linha canônica e resolve o doce, não o requeijão", () => {
    // NEPA/UNICAMP TACO, 4ª ed., Tabela 1, p. 61 do PDF: energia e macros por 100 g.
    const food = findTacoFood("maria mole");
    expect(food?.slug).toBe("taco-maria-mole");
    expect(food?.gramsPerServing).toBe(100);
    expect([
      Math.round(food!.calories),
      Math.round(food!.protein * 10) / 10,
      Math.round(food!.carbs * 10) / 10,
      Math.round(food!.fat * 10) / 10,
    ]).toEqual([301, 3.8, 73.6, 0.2]);
    expect(getTacoCatalog().filter(({ slug }) => slug === "taco-maria-mole")).toHaveLength(1);
  });

  it.each([
    ["requeijão", "taco-queijo-requeijao-cremoso"],
    ["maria mole coco queimado", "taco-maria-mole-coco-queimado"],
    ["agrião cru", "taco-agriao-cru"],
  ])("preserva a identidade de %s", (query, slug) => {
    expect(findTacoFood(query)?.slug).toBe(slug);
  });
});
