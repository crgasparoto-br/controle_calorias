import { describe, expect, it } from "vitest";
import { createLeasedConfirmedDiaryRecentPreview } from "./confirmedDiaryRecentLeased.preview";
import { createConfirmedDiaryShortcutsPreview } from "./confirmedDiaryRecent.shortcuts.preview";

const fields = ["diaryItemId", "canonicalName", "foodName", "foodCatalogId", "occurredAt", "mealId"].map(name => ({ name }));
const row = (id: number, name: string) => ({
  diaryItemId: id, mealId: id, canonicalName: name, foodName: name,
  foodCatalogId: null, occurredAt: "2026-01-03 10:00:00",
});
const repeats = (n: number) => Array.from({ length: n }, (_, i) => row(400 - i, "Iogurte"));

function preview(rows: ReturnType<typeof row>[], options: {
  zone?: string;
  errorOn?: number;
  releaseFails?: boolean;
  onSelect?: (read: number) => Promise<void>;
} = {}) {
  let reads = 0;
  let releases = 0;
  const source = createLeasedConfirmedDiaryRecentPreview({
    async getConnection() {
      return {
        async execute(sql: string, values: (string | number)[]) {
          if (sql.includes("@@session.time_zone")) return [[{ zone: options.zone ?? "+00:00" }], [{ name: "zone", type: 253 }]];
          expect(values[0]).toBe(73);
          reads++;
          if (reads === options.errorOn) throw new Error("fixture failed read");
          if (options.onSelect) await options.onSelect(reads);
          return [rows.filter(item => values.length === 1 || item.diaryItemId < Number(values[3])).slice(0, 21), fields];
        },
        release() {
          releases++;
          if (options.releaseFails) throw new Error("fixture failed release");
        },
      };
    },
  }, 73);
  return { reader: createConfirmedDiaryShortcutsPreview(source), counts: () => [reads, releases] };
}

describe("Inactive confirmed diary search shortcuts", () => {
  it("retains distinct literal queries and continues only within the open panel", async () => {
    const stack = preview([...repeats(40), row(360, "Maçã"), row(359, "Refrigerante zero"), row(358, "Refrigerante tradicional")]);
    const initial = stack.reader.read();
    expect(await stack.reader.read()).toEqual({ kind: "unavailable" });
    const first = await initial;
    if (first.kind !== "partial") throw new Error("expected bounded continuation");
    expect(first.shortcuts).toEqual([{ diaryItemId: 400, query: "Iogurte" }]);
    const foreign = preview([]);
    expect(await foreign.reader.read(first.next)).toEqual({ kind: "unavailable" });
    expect(foreign.counts()).toEqual([0, 0]);
    const continued = stack.reader.read(first.next);
    expect(await stack.reader.read(first.next)).toEqual({ kind: "unavailable" });
    expect(await continued).toEqual({
      kind: "exhausted",
      shortcuts: [
        { diaryItemId: 400, query: "Iogurte" }, { diaryItemId: 360, query: "Maçã" },
        { diaryItemId: 359, query: "Refrigerante zero" }, { diaryItemId: 358, query: "Refrigerante tradicional" },
      ],
    });
    expect(await stack.reader.read(first.next)).toEqual({ kind: "unavailable" });
    expect(stack.counts()).toEqual([3, 3]);

    const fresh = preview([]);
    fresh.reader.close();
    expect(await fresh.reader.read()).toEqual({ kind: "unavailable" });
    expect(fresh.counts()).toEqual([0, 0]);

    const cancelled = preview(repeats(61));
    const unfinished = await cancelled.reader.read();
    if (unfinished.kind !== "partial") throw new Error("expected bounded continuation");
    cancelled.reader.close();
    cancelled.reader.close();
    expect(await cancelled.reader.read(unfinished.next)).toEqual({ kind: "unavailable" });
    expect(await cancelled.reader.read()).toEqual({ kind: "unavailable" });
    expect(cancelled.counts()).toEqual([2, 2]);
  });

  it("fails closed for a non-UTC checkout without issuing a diary read", async () => {
    const stack = preview([], { zone: "SYSTEM" });
    expect(await stack.reader.read()).toEqual({ kind: "unavailable" });
    expect(stack.counts()).toEqual([0, 1]);
  });

  it("discards results on query failure or close and releases dispatched leases", async () => {
    const stack = preview(repeats(61), { errorOn: 4 });
    const first = await stack.reader.read();
    if (first.kind !== "partial") throw new Error("expected bounded continuation");
    expect(await stack.reader.read(first.next)).toEqual({ kind: "unavailable" });
    expect(await stack.reader.read(first.next)).toEqual({ kind: "unavailable" });
    expect(await stack.reader.read()).toEqual({ kind: "unavailable" });
    expect(stack.counts()).toEqual([4, 4]);

    for (const pausedRead of [1, 3]) {
      let enter!: () => void;
      const entered = new Promise<void>(resolve => { enter = resolve; });
      let finish!: () => void;
      const inFlight = new Promise<void>(resolve => { finish = resolve; });
      const cancelled = preview(repeats(81), {
        async onSelect(read) {
          if (read !== pausedRead) return;
          enter();
          await inFlight;
        },
      });
      const run = async () => {
        if (pausedRead === 1) return cancelled.reader.read();
        const first = await cancelled.reader.read();
        if (first.kind !== "partial") throw new Error("expected bounded continuation");
        return cancelled.reader.read(first.next);
      };
      const pending = run();
      await entered;
      try {
        expect(cancelled.counts()).toEqual([pausedRead, pausedRead - 1]);
        cancelled.reader.close();
        expect(await cancelled.reader.read()).toEqual({ kind: "unavailable" });
        expect(cancelled.counts()).toEqual([pausedRead, pausedRead - 1]);
      } finally {
        finish();
      }
      expect(await pending).toEqual({ kind: "unavailable" });
      expect(cancelled.counts()).toEqual([pausedRead, pausedRead]);
    }
  });

  it("does not publish even a readable result if the lease failed to release", async () => {
    const stack = preview([row(1, "Maçã")], { releaseFails: true });
    expect(await stack.reader.read()).toEqual({ kind: "unavailable" });
    expect(stack.counts()).toEqual([1, 1]);
  });

  it("distinguishes a filled panel, an exhausted diary, and the scan limit", async () => {
    const many = preview(Array.from({ length: 23 }, (_, i) => row(400 - i, `Destino ${i}`)));
    const full = await many.reader.read();
    if (full.kind !== "filled") throw new Error("expected filled panel");
    expect(full.shortcuts).toHaveLength(20);
    expect(many.counts()).toEqual([1, 1]);
    expect(await preview([]).reader.read()).toEqual({ kind: "exhausted", shortcuts: [] });
    const stack = preview(repeats(321));
    let result = await stack.reader.read();
    for (let i = 0; i < 7; i++) {
      if (result.kind !== "partial") throw new Error("expected partial scan");
      result = await stack.reader.read(result.next);
    }
    expect(result).toEqual({ kind: "scan-limit", shortcuts: [{ diaryItemId: 400, query: "Iogurte" }] });
    expect(await stack.reader.read()).toEqual({ kind: "unavailable" });
    expect(stack.counts()).toEqual([16, 16]);
  });
});
