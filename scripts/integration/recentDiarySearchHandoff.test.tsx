// @vitest-environment jsdom
import React, { useEffect, useRef, useState } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RecentDiarySearchHandoffPreview } from "../../client/src/components/food-v2-preview/RecentDiarySearchHandoffPreview";
import { createConfirmedDiaryRecentPanelPreview } from "../../server/modules/foodIntelligenceV2/confirmedDiaryRecent.panel.preview";
import { createConfirmedDiaryShortcutsPreview } from "../../server/modules/foodIntelligenceV2/confirmedDiaryRecent.shortcuts.preview";
import { createLeasedConfirmedDiaryRecentPreview } from "../../server/modules/foodIntelligenceV2/confirmedDiaryRecentLeased.preview";

afterEach(cleanup);
const searchSection = () => screen.queryByRole("region", { name: "Busca" });
const searchInput = () => screen.getByRole("textbox", { name: "Buscar alimento" }) as HTMLInputElement;

type DiaryPanel = ReturnType<typeof createConfirmedDiaryRecentPanelPreview>;
type DiaryFactory = NonNullable<Parameters<DiaryPanel["activate"]>[0]>;
type DiaryRow = ReturnType<typeof diaryRow>;
type DiaryShortcut = Parameters<DiaryPanel["select"]>[0];

function diaryRow(id: number, name: string) {
  return {
    diaryItemId: id, mealId: id, canonicalName: name, foodName: name,
    foodCatalogId: null, occurredAt: "2026-01-03 10:00:00",
  };
}
const repeated = (count: number) => Array.from({ length: count }, (_, index) => diaryRow(400 - index, "Iogurte"));
const fields = ["diaryItemId", "canonicalName", "foodName", "foodCatalogId", "occurredAt", "mealId"].map(name => ({ name }));

function knownReader(owner: number, rows: readonly DiaryRow[], beforeRead?: (count: number) => void | Promise<void>) {
  const stats = { reads: 0, releases: 0, closes: 0 };
  // Only the SQL transport is synthetic. The lease, paged reader, shortcut
  // reader and panel execute the existing application implementation.
  const leased = createLeasedConfirmedDiaryRecentPreview({
    async getConnection() {
      return {
        async execute(sql, values) {
          if (sql.includes("@@session.time_zone")) return [[{ zone: "+00:00" }], [{ name: "zone", type: 253 }]];
          stats.reads++;
          expect(values[0]).toBe(owner);
          await beforeRead?.(stats.reads);
          return [rows.filter(item => values.length === 1 || item.diaryItemId < Number(values[3])).slice(0, 21), fields];
        },
        release() { stats.releases++; },
      };
    },
  }, owner);
  const source = createConfirmedDiaryShortcutsPreview(leased);
  return {
    stats,
    reader: { read: source.read, close() { stats.closes++; source.close(); } },
  };
}
function pause() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

// Test-only in-process host: no client runtime server import, real route,
// serialized cursor or identity supplied by the browser. One host per scope.
function BoundDiaryFixture({ scope, factory, onOperation }: {
  scope: object;
  factory: DiaryFactory;
  onOperation: (kind: "more" | "retry") => void;
}) {
  const [panel] = useState(createConfirmedDiaryRecentPanelPreview);
  const [snapshot, setSnapshot] = useState(panel.snapshot);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    const opening = panel.activate(factory);
    setSnapshot(panel.snapshot());
    void opening.then(() => { if (active.current) setSnapshot(panel.snapshot()); });
    return () => { active.current = false; void panel.activate(null); };
  }, [panel, factory]);

  async function invoke(kind: "more" | "retry") {
    onOperation(kind);
    // Operations belong to the snapshot rendered by this host, not a stale
    // DOM node or whichever scan happens to be current at dispatch time.
    if (!active.current || panel.snapshot() !== snapshot) return false;
    const pending = kind === "more" ? panel.loadMore() : panel.retry();
    setSnapshot(panel.snapshot());
    try { return await pending; }
    finally { if (active.current) setSnapshot(panel.snapshot()); }
  }

  if (!("shortcuts" in snapshot)) {
    return snapshot.kind === "unavailable"
      ? <RecentDiarySearchHandoffPreview port={{ scope, kind: snapshot.kind, retry: () => invoke("retry") }} />
      : <RecentDiarySearchHandoffPreview port={{ scope, kind: snapshot.kind }} />;
  }
  const select = (entry: DiaryShortcut) => active.current && panel.snapshot() === snapshot ? panel.select(entry) : null;
  if (snapshot.kind === "partial") {
    return <RecentDiarySearchHandoffPreview port={{ scope, ...snapshot, select, loadMore: () => invoke("more") }} />;
  }
  return <RecentDiarySearchHandoffPreview port={{ scope, ...snapshot, select }} />;
}

const moreButton = () => screen.getByRole("button", { name: "Carregar mais" });
const retryButton = () => screen.getByRole("button", { name: "Tentar novamente" });

describe("Diary shortcut continuation through the actual inactive panel", () => {
  it("continues a cumulative partial prefix once, blocks selection while pending, and hands off the new literal", async () => {
    const user = userEvent.setup();
    const waiting = pause();
    const entered = pause();
    const stack = knownReader(73, [...repeated(40), diaryRow(360, "Café tradicional")], count => {
      if (count === 3) { entered.release(); return waiting.promise; }
    });
    const onOperation = vi.fn();
    render(<BoundDiaryFixture scope={{}} factory={() => stack.reader} onOperation={onOperation} />);
    await screen.findByText("Consulta ao diário ainda incompleta.");
    expect(stack.stats.reads).toBe(2);
    const load = moreButton();
    const old = screen.getByRole("button", { name: "Iogurte" });
    load.focus();
    // Two activations in the same React batch, plus an attempted selection.
    act(() => { load.click(); load.click(); old.click(); });
    await entered.promise;
    try {
      expect(onOperation.mock.calls).toEqual([["more"]]);
      expect(stack.stats.reads).toBe(3);
      expect(screen.getByText("Buscando mais atalhos do diário…")).toBeDefined();
      expect(moreButton().getAttribute("aria-disabled")).toBe("true");
      expect(old.getAttribute("aria-disabled")).toBe("true");
      expect(screen.getAllByRole("button", { name: "Iogurte" })).toHaveLength(1);
      expect(searchSection()).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Recentes" }));
    } finally { waiting.release(); }
    const added = await screen.findByRole("button", { name: "Café tradicional" });
    await waitFor(() => expect(added.getAttribute("aria-disabled")).toBe("false"));
    expect(screen.queryByRole("button", { name: "Carregar mais" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Iogurte" })).toHaveLength(1);
    expect(stack.stats).toEqual({ reads: 3, releases: 3, closes: 1 });
    await user.click(added);
    expect(searchInput().value).toBe("Café tradicional");
    expect(document.activeElement).toBe(searchInput());
    expect(screen.queryByRole("button", { name: /salvar|confirmar|selecionar alimento/i })).toBeNull();
  });

  it("clears failed continuation data, then opens exactly one fresh reader through retry", async () => {
    const user = userEvent.setup();
    const failed = knownReader(73, repeated(61), count => { if (count === 3) throw new Error("synthetic read failure"); });
    const waiting = pause();
    const entered = pause();
    const recovered = knownReader(73, [diaryRow(400, "Maçã")], () => { entered.release(); return waiting.promise; });
    const factory = vi.fn().mockReturnValueOnce(failed.reader).mockReturnValueOnce(recovered.reader);
    const onOperation = vi.fn();
    render(<BoundDiaryFixture scope={{}} factory={factory} onOperation={onOperation} />);
    await screen.findByText("Consulta ao diário ainda incompleta.");
    await user.click(moreButton());
    await screen.findByRole("alert");
    expect(screen.queryByRole("button", { name: "Iogurte" })).toBeNull();
    expect(screen.queryByText(/Nenhum atalho encontrado/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Carregar mais" })).toBeNull();
    const retry = retryButton();
    retry.focus();
    act(() => { retry.click(); retry.click(); });
    await entered.promise;
    try {
      expect(onOperation.mock.calls).toEqual([["more"], ["retry"]]);
      expect(factory).toHaveBeenCalledTimes(2);
      expect(screen.getByText("Buscando atalhos do diário…")).toBeDefined();
      expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Recentes" }));
    } finally { waiting.release(); }
    const apple = await screen.findByRole("button", { name: "Maçã" });
    await waitFor(() => expect(apple.getAttribute("aria-disabled")).toBe("false"));
    expect(failed.stats).toEqual({ reads: 3, releases: 3, closes: 1 });
    expect(recovered.stats).toEqual({ reads: 1, releases: 1, closes: 1 });
  });

  it("preserves a terminal bounded scan without another continuation or retry", async () => {
    const user = userEvent.setup();
    const stack = knownReader(73, repeated(321));
    const onOperation = vi.fn();
    render(<BoundDiaryFixture scope={{}} factory={() => stack.reader} onOperation={onOperation} />);
    await screen.findByText("Consulta ao diário ainda incompleta.");
    for (let i = 0; i < 7; i++) {
      await waitFor(() => expect(moreButton().getAttribute("aria-disabled")).toBe("false"));
      await user.click(moreButton());
    }
    await screen.findByText("A consulta atingiu o limite de busca no diário.");
    expect(screen.queryByRole("button", { name: "Carregar mais" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
    expect(screen.queryByText(/Nenhum atalho encontrado/)).toBeNull();
    expect(onOperation).toHaveBeenCalledTimes(7);
    expect(stack.stats).toEqual({ reads: 16, releases: 16, closes: 1 });
  });

  it("discards an old scope's pending read after unmount and never reopens its literal", async () => {
    const waiting = pause();
    const entered = pause();
    const previous = knownReader(73, [...repeated(40), diaryRow(360, "Antigo")], count => {
      if (count === 3) { entered.release(); return waiting.promise; }
    });
    const next = knownReader(87, [diaryRow(400, "Novo")]);
    const onOperation = vi.fn();
    const { rerender } = render(<BoundDiaryFixture key="old" scope={{}} factory={() => previous.reader} onOperation={onOperation} />);
    await screen.findByText("Consulta ao diário ainda incompleta.");
    act(() => { moreButton().click(); });
    await entered.promise;
    try {
      rerender(<BoundDiaryFixture key="new" scope={{}} factory={() => next.reader} onOperation={onOperation} />);
      await screen.findByRole("button", { name: "Novo" });
      expect(screen.queryByRole("button", { name: "Iogurte" })).toBeNull();
    } finally { waiting.release(); }
    await waitFor(() => expect(previous.stats.releases).toBe(3));
    expect(previous.stats.closes).toBe(1);
    expect(screen.queryByRole("button", { name: "Antigo" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Iogurte" })).toBeNull();
    expect(searchSection()).toBeNull();
    expect(onOperation).toHaveBeenCalledTimes(1);
  });
});
