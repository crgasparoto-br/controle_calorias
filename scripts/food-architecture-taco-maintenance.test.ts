import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { assessFoodDebt, assessFoodDebtRenewal, type FoodDebt } from "./food-architecture-debt";
import { compareFoodArchitectureFindings } from "./food-architecture-baseline";
import { findFoodStaticCandidates } from "./food-intelligence-architecture";
import {
  isTacoMaintenanceRollback, TACO_MAINTENANCE_1502, tacoMaintenanceIdentity,
} from "./food-architecture-taco-maintenance";

const file = TACO_MAINTENANCE_1502.path;
const corrected = readFileSync(file, "utf8");
const anchor = '  {\n    "slug": "taco-queijo-ricota",';
const removed = `  {
    "slug": "taco-maria-mole",
    "name": "Maria mole",
    "aliases": [],
    "servingLabel": "100 g",
    "gramsPerServing": 100,
    "calories": 256.58,
    "protein": 9.63,
    "carbs": 2.43,
    "fat": 23.44,
    "fiber": 0.0,
    "source": "taco"
  },
`;
const original = corrected.replace(anchor, removed + anchor);
const findings = (content: string, path = String(file)) =>
  findFoodStaticCandidates([{ path, content }]).filter(row => row.file === path && row.symbol === "json-food-catalog");
const debts = (JSON.parse(readFileSync("architecture-debt.json", "utf8")) as { entries: FoodDebt[] })
  .entries.filter(entry => entry.file === file);
const approved = findings(corrected);
const prior = findings(original);

describe("maintenance decision #1502 for the frozen TACO catalog", () => {
  it("authenticates both pinned byte sequences and removes exactly one ordered record", () => {
    expect(tacoMaintenanceIdentity(original).disposition).toBe("original");
    expect(tacoMaintenanceIdentity(corrected).disposition).toBe("approved-removal");
    const oldRows = JSON.parse(original);
    const correctedRows = JSON.parse(corrected);
    expect(oldRows).toHaveLength(616);
    expect(correctedRows).toHaveLength(615);
    expect(oldRows[467]).toMatchObject({ slug: "taco-maria-mole", calories: 256.58 });
    expect([...oldRows.slice(0, 467), ...oldRows.slice(468)]).toEqual(correctedRows);
  });

  it("keeps both findings and timeboxed debt, including the existing expiry", () => {
    expect(approved.map(f => f.fingerprint).sort()).toEqual(debts.map(d => d.fingerprint).sort());
    expect(approved).toHaveLength(2);
    expect(compareFoodArchitectureFindings(approved, prior)).toEqual({
      added: [], retained: approved, removed: [],
    });
    expect(assessFoodDebt(approved, debts, new Date("2027-01-11")).errors).toEqual([]);
    expect(assessFoodDebt(approved, debts, new Date("2027-01-12")).errors
      .filter(error => error.startsWith("Expired"))).toHaveLength(2);
    const renewed = debts.map(debt => ({ ...debt, expiresAt: "2027-01-12" }));
    expect(assessFoodDebtRenewal(debts, renewed, approved)).toHaveLength(2);
    expect(assessFoodDebtRenewal(debts, [], approved)).toHaveLength(2);
  });

  it.each([
    ["numerical change", corrected.replace('"calories": 123.53', '"calories": 123.54')],
    ["additional row", corrected.replace(anchor, removed + removed + anchor)],
    ["reordering", JSON.stringify(JSON.parse(corrected).reverse())],
    ["same JSON with different bytes", corrected + "\n"],
  ])("rejects %s as a new finding under both original gates", (_, altered) => {
    expect(tacoMaintenanceIdentity(altered).disposition).toBe("unrecognized");
    const added = compareFoodArchitectureFindings(findings(altered), approved).added;
    expect(added.map(f => f.ruleId).sort()).toEqual(["17", "5"]);
  });

  it("does not recognize the approved bytes as legacy at a different path", () => {
    const other = findings(corrected, "server/otherFoodCatalog.json");
    expect(other).toHaveLength(2);
    expect(compareFoodArchitectureFindings(other, prior).added).toHaveLength(2);
  });

  it("does not allow the pre-correction object to return after integration", () => {
    expect(isTacoMaintenanceRollback(original, corrected)).toBe(true);
    expect(isTacoMaintenanceRollback(corrected, original)).toBe(false);
    expect(isTacoMaintenanceRollback(corrected, corrected)).toBe(false);
  });
});
