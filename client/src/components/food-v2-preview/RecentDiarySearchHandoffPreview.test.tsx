// @vitest-environment jsdom
import React, { StrictMode, useState } from "react";
import { flushSync } from "react-dom";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RecentDiarySearchHandoffPreview } from "./RecentDiarySearchHandoffPreview";

afterEach(cleanup);
const exact = { query: "Iogurte natural zero  açúcares" };
const old = { query: "Iogurte da sessão anterior" };
const next = { query: "Maçã da sessão atual" };
const recentSection = () => screen.queryByRole("region", { name: "Recentes" });
const searchSection = () => screen.queryByRole("region", { name: "Busca" });
const searchInput = () => screen.getByRole("textbox", { name: "Buscar alimento" }) as HTMLInputElement;

describe("Inactive diary shortcut interaction", () => {
  it("shows a true empty result only after exhausting the source", () => {
    const scope = {};
    const select = vi.fn(() => null);
    const { rerender } = render(
      <RecentDiarySearchHandoffPreview port={{ scope, kind: "exhausted", shortcuts: [], select }} />,
    );
    expect(screen.getByRole("status").textContent).toContain("Nenhum atalho encontrado");
    rerender(<RecentDiarySearchHandoffPreview port={{ scope, kind: "partial", shortcuts: [], select, loadingMore: false, loadMore: async () => false }} />);
    expect(screen.getByRole("status").textContent).toContain("ainda incompleta");
    rerender(<RecentDiarySearchHandoffPreview port={{ scope, kind: "scan-limit", shortcuts: [], select }} />);
    expect(screen.getByRole("status").textContent).toContain("limite de busca");
    expect(screen.queryByText(/Nenhum atalho encontrado/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Carregar mais" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
    expect(select).not.toHaveBeenCalled();
  });

  it.each(["unavailable", "loading", "inactive"] as const)(
    "ignores retained shortcut fields when a snapshot becomes %s", kind => {
      const select = vi.fn(() => old.query);
      const previous = { scope: {}, kind: "filled" as const, shortcuts: [old], select };
      const { rerender } = render(<RecentDiarySearchHandoffPreview port={previous} />);
      expect(screen.getByRole("button", { name: old.query })).toBeDefined();
      // A snapshot update can retain structurally valid extra fields.
      const updated = { ...previous, kind, retry: async () => false };
      rerender(<RecentDiarySearchHandoffPreview port={updated} />);
      expect(screen.queryByRole("button", { name: old.query })).toBeNull();
      expect(searchSection()).toBeNull();
      expect(select).not.toHaveBeenCalled();
    },
  );

  it("hides stale shortcuts when unavailable or loading without reporting an empty diary", () => {
    const scope = {};
    const select = vi.fn(() => old.query);
    const { rerender } = render(
      <RecentDiarySearchHandoffPreview port={{ scope, kind: "partial", shortcuts: [old], select, loadingMore: false, loadMore: async () => false }} />,
    );
    expect(screen.getByRole("button", { name: old.query })).toBeDefined();
    expect(screen.getByRole("status").textContent).toContain("ainda incompleta");
    rerender(<RecentDiarySearchHandoffPreview port={{ scope, kind: "unavailable", retry: async () => false }} />);
    expect(screen.getByRole("alert").textContent).toContain("Não foi possível consultar");
    expect(screen.queryByRole("button", { name: old.query })).toBeNull();
    rerender(<RecentDiarySearchHandoffPreview port={{ scope, kind: "loading" }} />);
    expect(screen.getByRole("status").textContent).toContain("Buscando atalhos");
    rerender(<RecentDiarySearchHandoffPreview port={{ scope, kind: "inactive" }} />);
    expect(screen.getByText("Prévia de atalhos inativa.")).toBeDefined();
    expect(screen.queryByText(/Nenhum atalho encontrado/)).toBeNull();
    expect(select).not.toHaveBeenCalled();
  });

  it.each(["pointer", "{Enter}", " "] as const)("reveals Search, prefills the literal and focuses by %j", async activation => {
    const user = userEvent.setup();
    const select = vi.fn((entry: typeof exact) => entry === exact ? entry.query : null);
    render(<StrictMode><RecentDiarySearchHandoffPreview port={{ scope: {}, kind: "filled" as const, shortcuts: [exact], select }} /></StrictMode>);
    expect(recentSection()).not.toBeNull();
    expect(searchSection()).toBeNull();
    const shortcut = screen.getByRole("button", { name: /Iogurte natural zero açúcares/ });
    expect(shortcut.tagName).toBe("BUTTON");
    if (activation === "pointer") {
      await user.click(shortcut);
    } else {
      shortcut.focus();
      expect(document.activeElement).toBe(shortcut);
      // user-event models native activation in jsdom; this is not a Chrome run.
      await user.keyboard(activation);
    }
    expect(select).toHaveBeenCalledTimes(1);
    expect(select).toHaveBeenCalledWith(exact);
    expect(recentSection()).toBeNull();
    expect(searchSection()).not.toBeNull();
    expect(searchInput().value).toBe(exact.query);
    expect(document.activeElement).toBe(searchInput());
    expect(screen.queryByRole("button", { name: /salvar|confirmar|selecionar alimento/i })).toBeNull();
  });

  it("leaves Search and focus unchanged when the underlying session rejects the displayed item", async () => {
    const user = userEvent.setup();
    let isCurrent = true;
    const select = vi.fn(() => isCurrent ? exact.query : null);
    render(<RecentDiarySearchHandoffPreview port={{ scope: {}, kind: "filled" as const, shortcuts: [exact, old], select }} />);
    await user.click(screen.getByRole("button", { name: /Iogurte natural zero açúcares/ }));
    expect(searchInput().value).toBe(exact.query);
    await user.click(screen.getByRole("button", { name: "Recentes" }));
    isCurrent = false;
    const former = screen.getByRole("button", { name: old.query });
    await user.click(former);
    expect(select).toHaveBeenCalledTimes(2);
    expect(searchSection()).toBeNull();
    expect(document.activeElement).toBe(former);
    await user.click(screen.getByRole("button", { name: "Busca" }));
    expect(searchInput().value).toBe(exact.query);
  });

  it.each(["replacement", "new-scope", "unavailable", "loading", "exhausted", "inactive"] as const)(
    "returns focus to visible Recentes when publication removes the focused shortcut (%s)", kind => {
      const scope = {};
      const select = vi.fn(() => old.query);
      const port = { scope, kind: "filled" as const, shortcuts: [old], select };
      const { rerender } = render(<StrictMode><RecentDiarySearchHandoffPreview port={port} /></StrictMode>);
      const focused = screen.getByRole("button", { name: old.query });
      focused.focus();
      expect(document.activeElement).toBe(focused);
      const retry = vi.fn(async () => false);
      const updated: React.ComponentProps<typeof RecentDiarySearchHandoffPreview>["port"] =
        kind === "replacement" || kind === "new-scope"
          ? { ...port, scope: kind === "new-scope" ? {} : scope, shortcuts: [next] }
          : kind === "unavailable" ? { scope, kind, retry }
          : kind === "exhausted" ? { ...port, kind, shortcuts: [] }
          : { scope, kind };
      rerender(<StrictMode><RecentDiarySearchHandoffPreview port={updated} /></StrictMode>);
      expect(focused.isConnected).toBe(false);
      expect(screen.queryByRole("button", { name: old.query })).toBeNull();
      expect(recentSection()).not.toBeNull();
      expect(searchSection()).toBeNull();
      const title = screen.getByRole("heading", { name: "Recentes" });
      expect(title.tabIndex).toBe(-1);
      expect(document.activeElement).toBe(title);
      expect(select).not.toHaveBeenCalled();
      expect(retry).not.toHaveBeenCalled();
    },
  );

  it("preserves the actual surviving keyed shortcut's focus across publication", () => {
    const select = vi.fn(() => null);
    const port = { scope: {}, kind: "partial" as const, shortcuts: [old], select, loadingMore: false, loadMore: async () => false };
    const { rerender } = render(<StrictMode><RecentDiarySearchHandoffPreview port={port} /></StrictMode>);
    const focused = screen.getByRole("button", { name: old.query });
    focused.focus();
    rerender(<StrictMode><RecentDiarySearchHandoffPreview port={{ ...port, shortcuts: [next, { ...old }] }} /></StrictMode>);
    expect(screen.getByRole("button", { name: old.query })).toBe(focused);
    expect(document.activeElement).toBe(focused);
    expect(select).not.toHaveBeenCalled();
  });

  it("does not steal external focus when Recentes loses a shortcut", () => {
    const select = vi.fn(() => null);
    const port = { scope: {}, kind: "filled" as const, shortcuts: [old], select };
    const fixture = (value: React.ComponentProps<typeof RecentDiarySearchHandoffPreview>["port"]) => (
      <StrictMode>
        <button type="button">Fora da prévia</button>
        <RecentDiarySearchHandoffPreview port={value} />
      </StrictMode>
    );
    const { rerender } = render(fixture(port));
    const external = screen.getByRole("button", { name: "Fora da prévia" });
    external.focus();
    rerender(fixture({ ...port, scope: {}, shortcuts: [next] }));
    expect(screen.queryByRole("button", { name: old.query })).toBeNull();
    expect(document.activeElement).toBe(external);
    expect(select).not.toHaveBeenCalled();
  });

  it.each(["retry", "more"] as const)(
    "restores focus after background publication removes %s without invoking the operation", action => {
      const scope = {};
      const invoke = vi.fn(async () => false);
      const select = vi.fn(() => null);
      const port: React.ComponentProps<typeof RecentDiarySearchHandoffPreview>["port"] = action === "retry"
        ? { scope, kind: "unavailable", retry: invoke }
        : { scope, kind: "partial", shortcuts: [old], select, loadingMore: false, loadMore: invoke };
      const { rerender } = render(<StrictMode><RecentDiarySearchHandoffPreview port={port} /></StrictMode>);
      const focused = screen.getByRole("button", { name: action === "retry" ? "Tentar novamente" : "Carregar mais" });
      focused.focus();
      expect(document.activeElement).toBe(focused);
      rerender(<StrictMode><RecentDiarySearchHandoffPreview port={{ scope, kind: "exhausted", shortcuts: [next], select }} /></StrictMode>);
      expect(focused.isConnected).toBe(false);
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Recentes" }));
      expect(invoke).not.toHaveBeenCalled();
      expect(select).not.toHaveBeenCalled();
    },
  );

  it("resets the old literal and restores visible focus when a new session hides the focused Search", async () => {
    const user = userEvent.setup();
    const a = { scope: {}, kind: "filled" as const, shortcuts: [old], select: vi.fn(() => old.query) };
    const b = { scope: {}, kind: "filled" as const, shortcuts: [next], select: vi.fn(() => next.query) };
    const { rerender } = render(<StrictMode><RecentDiarySearchHandoffPreview port={a} /></StrictMode>);
    screen.getByRole("button", { name: old.query }).focus();
    await user.keyboard("{Enter}");
    expect(searchInput().value).toBe(old.query);
    expect(document.activeElement).toBe(searchInput());
    rerender(<StrictMode><RecentDiarySearchHandoffPreview port={b} /></StrictMode>);
    expect(searchSection()).toBeNull();
    expect(recentSection()).not.toBeNull();
    const title = screen.getByRole("heading", { name: "Recentes" });
    expect(title.tabIndex).toBe(-1);
    expect(document.activeElement).toBe(title);
    expect(screen.queryByRole("button", { name: old.query })).toBeNull();
    expect(screen.getByRole("button", { name: next.query })).toBeDefined();
    await user.click(screen.getByRole("button", { name: "Busca" }));
    expect(searchInput().value).toBe("");
    expect(b.select).not.toHaveBeenCalled();
  });

  it("does not move focus or clear the literal on a same-scope snapshot update", async () => {
    const user = userEvent.setup();
    const port = { scope: {}, kind: "filled" as const, shortcuts: [old], select: vi.fn(() => old.query) };
    const { rerender } = render(<StrictMode><RecentDiarySearchHandoffPreview port={port} /></StrictMode>);
    await user.click(screen.getByRole("button", { name: old.query }));
    expect(document.activeElement).toBe(searchInput());
    rerender(<StrictMode><RecentDiarySearchHandoffPreview port={{ ...port, shortcuts: [next] }} /></StrictMode>);
    expect(searchInput().value).toBe(old.query);
    expect(document.activeElement).toBe(searchInput());
  });

  it("does not steal external focus when a new session hides Search", async () => {
    const user = userEvent.setup();
    const a = { scope: {}, kind: "filled" as const, shortcuts: [old], select: vi.fn(() => old.query) };
    const b = { scope: {}, kind: "filled" as const, shortcuts: [next], select: vi.fn(() => next.query) };
    const fixture = (port: typeof a) => (
      <StrictMode>
        <button type="button">Fora da prévia</button>
        <RecentDiarySearchHandoffPreview port={port} />
      </StrictMode>
    );
    const { rerender } = render(fixture(a));
    await user.click(screen.getByRole("button", { name: old.query }));
    expect(document.activeElement).toBe(searchInput());
    const external = screen.getByRole("button", { name: "Fora da prévia" });
    await user.click(external);
    expect(document.activeElement).toBe(external);
    rerender(fixture(b));
    expect(searchSection()).toBeNull();
    expect(recentSection()).not.toBeNull();
    expect(document.activeElement).toBe(external);
    expect(b.select).not.toHaveBeenCalled();
  });

  it("discards a selection when the port changes before the result commits", async () => {
    const user = userEvent.setup();
    const b = { scope: {}, kind: "filled" as const, shortcuts: [next], select: vi.fn(() => next.query) };
    const aScope = {};
    function Fixture() {
      const [changed, setChanged] = useState(false);
      const a = {
        scope: aScope,
        kind: "filled" as const,
        shortcuts: [old],
        select: () => {
          flushSync(() => setChanged(true));
          return old.query;
        },
      };
      return <RecentDiarySearchHandoffPreview port={changed ? b : a} />;
    }
    render(<Fixture />);
    await user.click(screen.getByRole("button", { name: old.query }));
    expect(searchSection()).toBeNull();
    expect(screen.getByRole("button", { name: next.query })).toBeDefined();
    expect(b.select).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Busca" }));
    expect(searchInput().value).toBe("");
  });
});

function pause() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}
const moreButton = () => screen.getByRole("button", { name: "Carregar mais" });

it("a prior scope's completion cannot release or dispatch the current scope's operation", async () => {
  const former = pause();
  const current = pause();
  const previousMore = vi.fn(async () => { await former.promise; return true; });
  const currentMore = vi.fn(async () => { await current.promise; return true; });
  const select = vi.fn(() => null);
  const a = { scope: {}, kind: "partial" as const, shortcuts: [old], select, loadingMore: false, loadMore: previousMore };
  const b = { scope: {}, kind: "partial" as const, shortcuts: [next], select, loadingMore: false, loadMore: currentMore };
  const { rerender } = render(<RecentDiarySearchHandoffPreview port={a} />);
  act(() => { moreButton().click(); });
  try {
    expect(previousMore).toHaveBeenCalledTimes(1);
    rerender(<RecentDiarySearchHandoffPreview port={b} />);
    expect(screen.queryByRole("button", { name: old.query })).toBeNull();
    expect(moreButton().getAttribute("aria-disabled")).toBe("false");
    act(() => { moreButton().click(); });
    expect(currentMore).toHaveBeenCalledTimes(1);
    await act(async () => { former.release(); await former.promise; });
    expect(moreButton().getAttribute("aria-disabled")).toBe("true");
    act(() => { moreButton().click(); screen.getByRole("button", { name: next.query }).click(); });
    expect(currentMore).toHaveBeenCalledTimes(1);
    expect(select).not.toHaveBeenCalled();
  } finally {
    await act(async () => { former.release(); current.release(); await current.promise; });
  }
});
