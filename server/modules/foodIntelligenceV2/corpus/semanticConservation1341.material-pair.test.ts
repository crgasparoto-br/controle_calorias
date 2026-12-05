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

describe("test-only transfer of a measured ingredient", () => {
  const sibling = { occurrence: "bare", owner: "food-b", ingredient: null,
    value: null, unit: null, state: "verified" } as const;
  const transfer = { relation: "transfer-owner", measured: coffee.occurrence, sibling: sibling.occurrence } as const;
  const first = [coffee, sibling];
  const moved = [{ ...coffee, owner: sibling.owner }, { ...sibling, owner: coffee.owner }];
  const member = (reference: typeof first | typeof moved, observed = reference) =>
    ({ complete: true, expected: reference, observed });

  it("moves only the attachment while preserving both food identities", () => {
    expect(evaluateMaterialPair(member(first), member(moved), transfer)).toBe("pass");
    expect(evaluateMaterialPair(member(first), member(moved, first), transfer)).toBe("member-mismatch");
    expect(evaluateMaterialPair(member(first, moved), member(moved), transfer)).toBe("member-mismatch");
  });

  it("rejects unilateral, unrelated and quantity-changing references", () => {
    const left = member(first);
    for (const revised of [
      [moved[0], sibling],
      [{ ...moved[0], owner: "third-food" }, moved[1]],
      [{ ...moved[0], value: 3 }, moved[1]],
      [{ ...moved[0], unit: "ml" }, moved[1]],
      [{ ...moved[0], ingredient: "salt" }, moved[1]],
    ]) {
      expect(evaluateMaterialPair(left, { complete: true, expected: revised, observed: revised }, transfer))
        .toBe("reference-invalid");
    }
  });

  it.each([
    [false, "pass"], [true, "pass"], [false, "reference-invalid"], [true, "reference-invalid"],
    [false, "member-mismatch"], [true, "member-mismatch"],
  ] as const)("preserves whole-food measures by owner (reverse: %s, result: %s)", (reversed, outcome) => {
    const a = { ...coffee, whole: '["exact",1,"copo"]' };
    const b = { ...sibling, whole: '["exact",2,"fatia"]' };
    const original = [a, b];
    const correctlyMoved = [{ ...a, owner: b.owner, whole: b.whole }, { ...b, owner: a.owner, whole: a.whole }];
    const draggedWithRole = [{ ...a, owner: b.owner }, { ...b, owner: a.owner }];
    const before = { complete: true, expected: original, observed: original };
    const after = { complete: true, expected: correctlyMoved, observed: correctlyMoved };
    const wrong = { complete: true, expected: draggedWithRole, observed: draggedWithRole };
    const target = outcome === "pass" ? after : outcome === "reference-invalid" ? wrong
      : { ...after, observed: draggedWithRole };
    expect(evaluateMaterialPair(reversed ? target : before, reversed ? before : target, transfer)).toBe(outcome);
  });

  it("rejects reusing one role and losing a member's observation", () => {
    expect(evaluateMaterialPair(member(first), member(moved), { ...transfer, sibling: transfer.measured }))
      .toBe("reference-invalid");
    expect(evaluateMaterialPair(member(first), { ...member(moved), observed: moved.slice(0, 1) }, transfer))
      .toBe("member-unproved");
  });
});
