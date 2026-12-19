import { describe, expect, it } from "vitest";
import { decodeRecentCatalogRows } from "./recentCatalogRows.preview";

const fields = [{ name: "id" }, { name: "name" }, { name: "lastUsedAt" }];

describe("inactive Recentes catalog SELECT contract", () => {
  it("accepts zero only with a successful row-bearing SELECT envelope", () => {
    expect(decodeRecentCatalogRows([[], fields])).toEqual({ kind: "complete", foods: [] });
  });

  it("preserves order and projects only id and display name", () => {
    const rows = [
      { id: 37, name: "Banana", lastUsedAt: 8 },
      { id: 32, name: "Banana", lastUsedAt: 2 },
    ];
    expect(decodeRecentCatalogRows([rows, fields])).toEqual({
      kind: "complete", foods: [{ id: 37, name: "Banana" }, { id: 32, name: "Banana" }],
    });
  });

  it("does not treat absent or unrecognized envelopes as empty", () => {
    for (const value of [undefined, null, [], { rows: [] }, [[]], [[], []],
      [[], [{ name: "id" }]], [[], [...fields, { name: "id" }]], [{ affectedRows: 0 }, fields],
      [[], [...fields, null]], [[], fields, []]]) {
      expect(decodeRecentCatalogRows(value)).toEqual({ kind: "unavailable" });
    }
  });

  it("does not project a partial list when a row is invalid", () => {
    const valid = { id: 1, name: "Rice" };
    for (const invalid of [{ id: 2, name: " " }, { id: 0, name: "Rice" },
      { id: "2", name: "Rice" }, { id: 1, name: "Duplicate" }, null, [2, "Rice"]]) {
      expect(decodeRecentCatalogRows([[valid, invalid], fields])).toEqual({ kind: "unavailable" });
    }
  });
});
