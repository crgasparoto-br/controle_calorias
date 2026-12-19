import { describe, expect, it, vi } from "vitest";
import { confirmedDiaryMysqlReader, confirmedDiaryRecentSql, readConfirmedDiaryRecentPreview as read } from "./confirmedDiaryRecent.preview";

describe("Inactive confirmed diary read", () => {
  const fields = ["diaryItemId", "canonicalName", "foodName", "foodCatalogId", "occurredAt"].map(name => ({ name }));
  const occurredAt = new Date("2026-01-03T10:00:00Z");
  const row = { diaryItemId: 5, canonicalName: "Fixture", foodName: "Fixture", foodCatalogId: null, occurredAt };
  it("does not infer an empty diary from a missing connection or rejected query", async () => {
    expect(await read(7, null)).toEqual({ kind: "unavailable" });
    expect(await read(7, confirmedDiaryMysqlReader(async () => { throw new Error("fixture"); }))).toEqual({ kind: "unavailable" });
  });
  it("binds identity, accepts authenticated shape, and retains items without a catalog ID", async () => {
    const execute = vi.fn(async () => [[row], fields]);
    expect(await read(7, confirmedDiaryMysqlReader(execute))).toEqual({ kind: "complete", rows: [row] });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith(confirmedDiaryRecentSql, [7]);
  });
  it("only reports a confirmed empty list for an exact row-bearing envelope", async () => {
    expect(await read(7, confirmedDiaryMysqlReader(async () => [[], fields]))).toEqual({ kind: "complete", rows: [] });
    for (const envelope of [[], [[], []], [[], [...fields].reverse()], [[{ ...row, occurredAt: "2026-01-03" }], fields], [[row, row], fields]]) {
      expect(await read(7, confirmedDiaryMysqlReader(async () => envelope))).toEqual({ kind: "unavailable" });
    }
  });
  it("does not read for invalid identity", async () => {
    const execute = vi.fn(async () => [[], fields]);
    expect(await read(0, confirmedDiaryMysqlReader(execute))).toEqual({ kind: "unavailable" });
    expect(execute).not.toHaveBeenCalled();
  });
});
