import { describe, expect, it } from "vitest";
import { evaluateMaterialPair } from "./semanticConservation1341.material-pair.test.support";

const coffee = { occurrence: "material-a", owner: "food-a", ingredient: "sugar", value: 2, unit: "g", state: "verified" } as const;
const pudding = { ...coffee, occurrence: "material-b", owner: "food-b", value: 5 } as const;
const expected = [coffee, pudding];
const complete = { complete: true, expected, observed: expected };
const swapped = [{ ...coffee, value: 5 }, { ...pudding, value: 2 }];
const change = { relation: "change", occurrence: coffee.occurrence, field: "value" } as const;

describe("test-only A3 material pair outcomes", () => {
  it("preserves the same independently aligned claims across order", () => {
    const reversed = [...expected].reverse();
    expect(evaluateMaterialPair(complete, { ...complete, expected: reversed, observed: reversed },
      { relation: "preserve" })).toBe("pass");
  });

  it("rejects exchanging ingredient amounts without changing food owners", () => {
    expect(evaluateMaterialPair(complete, { ...complete, observed: swapped },
      { relation: "preserve" })).toBe("member-mismatch");
    const equallyWrong = { ...complete, observed: swapped };
    expect(evaluateMaterialPair(equallyWrong, equallyWrong, { relation: "preserve" })).toBe("member-mismatch");
  });

  it("accepts the intended change on only the declared occurrence", () => {
    const revised = [{ ...coffee, value: 3 }, pudding];
    expect(evaluateMaterialPair(complete, { ...complete, expected: revised, observed: revised }, change)).toBe("pass");
    expect(evaluateMaterialPair(complete, { ...complete, expected: revised,
      observed: [{ ...coffee, value: 3 }, { ...pudding, value: 7 }] }, change)).toBe("member-mismatch");
    expect(evaluateMaterialPair(complete, { ...complete, expected: revised, observed: expected }, change)).toBe("member-mismatch");
  });

  it("rejects a change in the reference for an undeclared occurrence", () => {
    const revised = [coffee, { ...pudding, value: 3 }];
    expect(evaluateMaterialPair(complete, { ...complete, expected: revised, observed: revised }, change)).toBe("reference-invalid");
  });

  it("does not count absent, ambiguous, or incomplete member evidence", () => {
    expect(evaluateMaterialPair(complete, undefined, { relation: "preserve" })).toBe("member-unproved");
    expect(evaluateMaterialPair(complete, { ...complete, complete: false }, { relation: "preserve" })).toBe("member-unproved");
    expect(evaluateMaterialPair(complete, { ...complete, observed: [coffee, coffee] },
      { relation: "preserve" })).toBe("member-unproved");
  });
});
