import { expect, it } from "vitest";
import { splitFoodSurface, type MaterialSegmentSyntax } from "../linguisticSurface";

function inspect(ingredient: string, mode: "r3" | "r4", amount = "3", protectedTerms: string[] = []) {
  const source = "mingau com " + amount + " g de " + ingredient;
  const syntax: MaterialSegmentSyntax[] = [];
  const parts = splitFoodSurface(source, [], protectedTerms, syntax, mode === "r4"
    ? { allowUnquantified: true, retainWrittenMeasure: true } : { allowUnquantified: true });
  expect(parts.map(p => p.text)).toEqual([source]);
  return { source, measure: syntax[0]?.measure };
}
it("restores only the exact R4 ingredient and measure anchor with a terminal period", () => {
  const {source, measure} = inspect("cacau.", "r4");
  expect(measure?.ingredient.text).toBe("cacau");
  expect(source.slice(measure?.ingredient.start, measure?.ingredient.end)).toBe("cacau");
  expect(measure).toMatchObject({ value:3, unit:"g" });
});
it("does not enable this correction in R3", () => {
  expect(inspect("cacau.","r3").measure).toBeNull();
});
it("does not change an internal decimal or cut it when trimming a terminal mark", () => {
  const {source, measure} = inspect("cacau.","r4","2.5");
  expect(measure).toMatchObject({ value:2.5, unit:"g" });
  expect(source.slice(measure?.measureSpan.start, measure?.measureSpan.end)).toBe("2.5 g");
});
it("keeps an ellipsis unresolved", () => {
  expect(inspect("cacau...","r4").measure).toBeNull();
});
it("does not turn a terminal approximation abbreviation into an ingredient", () => {
  expect(inspect("aprox.","r4").measure).toBeNull();
});
it("does not make a governed protected dotted term into an undotted ingredient", () => {
  expect(inspect("sálv.","r4","3",["sálv."]).measure).toBeNull();
});
it("lets exact protected punctuation veto even a supported R4 nominal", () => {
  expect(inspect("cacau.","r4","3",["cácau."]).measure).toBeNull();
});
it("lets a longer protected terminal expression veto removing the period", () => {
  expect(inspect("cacau.","r4","3",["g de cacau."]).measure).toBeNull();
});
it("does not expand the existing clarification nominal-role inventory", () => {
  expect(inspect("arroz.","r4").measure).toBeNull();
});
