import { describe, expect, it } from "vitest";
import { createLeasedConfirmedDiaryRecentPreview } from "./confirmedDiaryRecentLeased.preview";
import { createConfirmedDiaryShortcutsPreview } from "./confirmedDiaryRecent.shortcuts.preview";
import { createConfirmedDiaryRecentPanelPreview } from "./confirmedDiaryRecent.panel.preview";

const fields = ["diaryItemId", "canonicalName", "foodName", "foodCatalogId", "occurredAt", "mealId"].map(name => ({ name }));
const row = (id: number, name: string) => ({
  diaryItemId: id, mealId: id, canonicalName: name, foodName: name,
  foodCatalogId: null, occurredAt: "2026-01-03 10:00:00",
});
const repeats = (count: number) => Array.from({ length: count }, (_, index) => row(400 - index, "Iogurte"));

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

function readerFixture(
  owner: number,
  rows: readonly ReturnType<typeof row>[],
  beforeRead?: (count: number) => void | Promise<void>,
) {
  const stats = { reads: 0, releases: 0, closes: 0 };
  const leased = createLeasedConfirmedDiaryRecentPreview({
    async getConnection() {
      return {
        async execute(sql, values) {
          if (sql.includes("@@session.time_zone")) return [[{ zone: "+00:00" }], [{ name: "zone", type: 253 }]];
          stats.reads++;
          expect(values[0]).toBe(owner);
          if (beforeRead) await beforeRead(stats.reads);
          return [rows.filter(item => values.length === 1 || item.diaryItemId < Number(values[3])).slice(0, 21), fields];
        },
        release() { stats.releases++; },
      };
    },
  }, owner);
  const source = createConfirmedDiaryShortcutsPreview(leased);
  const reader = {
    read: source.read,
    close() {
      stats.closes++;
      source.close();
    },
  };
  return { reader, stats };
}

describe("Inactive confirmed diary shortcut panel", () => {
  it("replaces a cumulative scan, guards the continuation, and selects only the current literal", async () => {
    const panel = createConfirmedDiaryRecentPanelPreview();
    const paused = deferred();
    const enter = deferred();
    const stack = readerFixture(73, [...repeats(40), row(360, "Café tradicional")], count => {
      if (count !== 3) return;
      enter.release();
      return paused.promise;
    });
    expect(await panel.activate(() => stack.reader)).toBe(true);
    const first = panel.snapshot();
    if (first.kind !== "partial") throw new Error("expected continuation");
    expect(first.shortcuts).toEqual([{ query: "Iogurte" }]);
    expect(panel.select(first.shortcuts[0])).toBe("Iogurte");
    expect(panel.select({ query: "Iogurte" })).toBe(null);

    const pending = panel.loadMore();
    await enter.promise;
    try {
      expect(panel.snapshot()).toEqual({ ...first, loadingMore: true });
      expect(await panel.loadMore()).toBe(false);
      expect(panel.select(first.shortcuts[0])).toBe(null);
    } finally {
      paused.release();
    }
    expect(await pending).toBe(true);
    const last = panel.snapshot();
    if (last.kind !== "exhausted") throw new Error("expected exhausted diary");
    expect(last.shortcuts).toEqual([{ query: "Iogurte" }, { query: "Café tradicional" }]);
    expect(panel.select(last.shortcuts[1])).toBe("Café tradicional");
    expect(panel.select(first.shortcuts[0])).toBe(null);
    expect(await panel.loadMore()).toBe(false);
    expect(stack.stats).toEqual({ reads: 3, releases: 3, closes: 1 });
  });

  it("starts a fresh scan after consumed-cursor failure and failed refresh; empty is not unavailable", async () => {
    const panel = createConfirmedDiaryRecentPanelPreview();
    const broken = readerFixture(73, repeats(61), count => {
      if (count === 3) throw new Error("fixture continuation failed");
    });
    const empty = readerFixture(73, []);
    const refreshFailure = readerFixture(73, [], () => { throw new Error("fixture refresh failed"); });
    const recovered = readerFixture(73, [row(400, "Maçã")]);
    const readers = [broken.reader, empty.reader, refreshFailure.reader, recovered.reader];
    let opens = 0;
    expect(await panel.activate(() => readers[opens++])).toBe(true);
    const previous = panel.snapshot();
    if (previous.kind !== "partial") throw new Error("expected continuation");
    expect(await panel.loadMore()).toBe(false);
    expect(panel.snapshot()).toEqual({ kind: "unavailable" });
    expect(panel.select(previous.shortcuts[0])).toBe(null);
    expect(await panel.retry()).toBe(true);
    expect(panel.snapshot()).toEqual({ kind: "exhausted", shortcuts: [] });
    expect(await panel.refresh()).toBe(false);
    expect(panel.snapshot()).toEqual({ kind: "unavailable" });
    expect(await panel.retry()).toBe(true);
    expect(panel.snapshot()).toEqual({ kind: "exhausted", shortcuts: [{ query: "Maçã" }] });
    expect(opens).toBe(4);
    expect(broken.stats).toEqual({ reads: 3, releases: 3, closes: 1 });
    expect([empty, refreshFailure, recovered].map(fixture => fixture.stats)).toEqual(
      Array.from({ length: 3 }, () => ({ reads: 1, releases: 1, closes: 1 })),
    );
  });

  it("clears the previous scope immediately and rejects a leased read that settles late", async () => {
    const panel = createConfirmedDiaryRecentPanelPreview();
    const paused = deferred();
    const enter = deferred();
    const old = readerFixture(73, repeats(81), count => {
      if (count !== 3) return;
      enter.release();
      return paused.promise;
    });
    const next = readerFixture(87, [row(301, "Iogurte")]);
    expect(await panel.activate(() => old.reader)).toBe(true);
    const shown = panel.snapshot();
    if (shown.kind !== "partial") throw new Error("expected continuation");
    const pending = panel.loadMore();
    await enter.promise;
    try {
      const activating = panel.activate(() => next.reader);
      expect(panel.snapshot()).toEqual({ kind: "loading" });
      expect(panel.select(shown.shortcuts[0])).toBe(null);
      expect(old.stats).toEqual({ reads: 3, releases: 2, closes: 1 });
      expect(await activating).toBe(true);
      expect(panel.select(shown.shortcuts[0])).toBe(null);
    } finally {
      paused.release();
    }
    expect(await pending).toBe(false);
    expect(panel.snapshot()).toEqual({ kind: "exhausted", shortcuts: [{ query: "Iogurte" }] });
    expect(old.stats).toEqual({ reads: 3, releases: 3, closes: 1 });
    expect(next.stats).toEqual({ reads: 1, releases: 1, closes: 1 });
  });

  it("closes a factory result that arrives after deactivation without reading it", async () => {
    const panel = createConfirmedDiaryRecentPanelPreview();
    const wait = deferred();
    const late = readerFixture(73, [row(400, "Maçã")]);
    const opening = panel.activate(async () => { await wait.promise; return late.reader; });
    expect(panel.snapshot()).toEqual({ kind: "loading" });
    try {
      expect(await panel.activate(null)).toBe(false);
      expect(panel.snapshot()).toEqual({ kind: "inactive" });
    } finally {
      wait.release();
    }
    expect(await opening).toBe(false);
    expect(panel.snapshot()).toEqual({ kind: "inactive" });
    expect(late.stats).toEqual({ reads: 0, releases: 0, closes: 1 });
  });

  it("keeps a bounded partial result distinguishable and fails closed on a reused reader", async () => {
    const panel = createConfirmedDiaryRecentPanelPreview();
    const stack = readerFixture(73, repeats(321));
    expect(await panel.activate(() => stack.reader)).toBe(true);
    for (let i = 0; i < 7; i++) expect(await panel.loadMore()).toBe(true);
    expect(panel.snapshot()).toEqual({ kind: "scan-limit", shortcuts: [{ query: "Iogurte" }] });
    expect(await panel.loadMore()).toBe(false);
    expect(await panel.refresh()).toBe(false);
    expect(panel.snapshot()).toEqual({ kind: "unavailable" });
    expect(stack.stats).toEqual({ reads: 16, releases: 16, closes: 1 });
  });
});
