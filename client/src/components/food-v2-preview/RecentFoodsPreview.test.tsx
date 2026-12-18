// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RecentFoodsPreview } from "./RecentFoodsPreview";
import { createRecentFoodsPreviewRequests } from "./recentFoodsPreviewRequests";

const foods = [
  { id: "example-1", name: "Aveia" },
  { id: "example-2", name: "Maçã" },
];
const count = () => screen.queryByLabelText("Quantidade de alimentos recentes");
const empty = () => screen.queryByText("Nenhum alimento recente.");

afterEach(cleanup);

describe("V2 Recentes preview (not wired to /foods)", () => {
  it("shows no number or empty result on the first load", () => {
    render(<RecentFoodsPreview state={{ kind: "loading" }} onRetry={vi.fn()} />);
    expect(screen.getByRole("status").textContent).toContain("Carregando");
    expect(count()).toBeNull();
    expect(empty()).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("keeps inactive distinct from loading and empty", () => {
    render(<RecentFoodsPreview state={{ kind: "inactive" }} onRetry={vi.fn()} />);
    expect(screen.queryByRole("status")).toBeNull();
    expect(count()).toBeNull();
    expect(empty()).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers retry on the first failure without displaying a false zero", () => {
    const retry = vi.fn();
    render(<RecentFoodsPreview state={{ kind: "error" }} onRetry={retry} />);
    expect(screen.getByRole("alert").textContent).toContain("Não foi possível carregar");
    expect(count()).toBeNull();
    expect(empty()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it.each(["initial", "refresh"] as const)("keeps keyboard focus in Recentes on %s retry", (phase) => {
    const retry = vi.fn();
    const before = phase === "initial"
      ? { kind: "error" } as const
      : { kind: "ready", foods, refresh: "error" } as const;
    const next = phase === "initial"
      ? { kind: "loading" } as const
      : { kind: "ready", foods, refresh: "loading" } as const;
    const { rerender } = render(<RecentFoodsPreview state={before} onRetry={retry} />);
    const button = screen.getByRole("button", { name: "Tentar novamente" });
    const heading = screen.getByRole("heading", { name: "Recentes" });
    button.focus();
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    rerender(<RecentFoodsPreview state={next} onRetry={retry} />);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
    expect(document.activeElement).toBe(heading);
  });

  it.each([
    ["initial", "{Enter}"],
    ["initial", " "],
    ["refresh", "{Enter}"],
    ["refresh", " "],
  ] as const)("moves focus before retry callback for %s with key %j", async (phase, key) => {
    const user = userEvent.setup();
    const focusDuringRetry: (Element | null)[] = [];
    const retry = vi.fn(() => { focusDuringRetry.push(document.activeElement); });
    const before = phase === "initial"
      ? { kind: "error" } as const
      : { kind: "ready", foods, refresh: "error" } as const;
    const next = phase === "initial"
      ? { kind: "loading" } as const
      : { kind: "ready", foods, refresh: "loading" } as const;
    const { rerender } = render(<RecentFoodsPreview state={before} onRetry={retry} />);
    const button = screen.getByRole("button", { name: "Tentar novamente" });
    const heading = screen.getByRole("heading", { name: "Recentes" });
    await user.tab();
    expect(document.activeElement).toBe(button);
    await user.keyboard(key);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(focusDuringRetry[0]).toBe(heading);
    rerender(<RecentFoodsPreview state={next} onRetry={retry} />);
    expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
    expect(document.activeElement).toBe(heading);
  });

  it("does not move external focus for activation without focusing retry", () => {
    const focusDuringRetry: (Element | null)[] = [];
    const retry = vi.fn(() => { focusDuringRetry.push(document.activeElement); });
    render(<>
      <button type="button">Outra ação</button>
      <RecentFoodsPreview state={{ kind: "error" }} onRetry={retry} />
    </>);
    const outside = screen.getByRole("button", { name: "Outra ação" });
    outside.focus();
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(focusDuringRetry[0]).toBe(outside);
    expect(document.activeElement).toBe(outside);
  });

  it("does not take keyboard focus from outside the preview during updates", () => {
    const retry = vi.fn();
    const { rerender } = render(
      <><button type="button">Outra ação</button><RecentFoodsPreview state={{ kind: "ready", foods, refresh: "loading" }} onRetry={retry} /></>
    );
    const outside = screen.getByRole("button", { name: "Outra ação" });
    outside.focus();
    rerender(
      <><button type="button">Outra ação</button><RecentFoodsPreview state={{ kind: "ready", foods, refresh: "error" }} onRetry={retry} /></>
    );
    expect(document.activeElement).toBe(outside);
    expect(screen.getByRole("alert")).not.toBeNull();
    expect(retry).not.toHaveBeenCalled();
  });

  it("displays zero only after a completed empty response", () => {
    render(<RecentFoodsPreview state={{ kind: "ready", foods: [], refresh: "idle" }} onRetry={vi.fn()} />);
    expect(count()?.textContent).toBe("0");
    expect(empty()).not.toBeNull();
  });

  it("uses the same snapshot for both the count and the rendered items", () => {
    render(<RecentFoodsPreview state={{ kind: "ready", foods, refresh: "idle" }} onRetry={vi.fn()} />);
    expect(count()?.textContent).toBe("2");
    expect(screen.getAllByRole("listitem").map(row => row.textContent)).toEqual(["Aveia", "Maçã"]);
  });

  it("keeps the last two results visible after a background refresh fails", () => {
    const retry = vi.fn();
    const { rerender } = render(<RecentFoodsPreview state={{ kind: "ready", foods, refresh: "error" }} onRetry={retry} />);
    expect(count()?.textContent).toBe("2");
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByRole("alert").textContent).toContain("última consulta");
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    expect(retry).toHaveBeenCalledTimes(1);

    rerender(<RecentFoodsPreview state={{ kind: "ready", foods, refresh: "loading" }} onRetry={retry} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText("Atualizando alimentos recentes…")).not.toBeNull();
    expect(screen.queryByRole("button")).toBeNull();

    rerender(<RecentFoodsPreview state={{ kind: "ready", foods: foods.slice(0, 1), refresh: "idle" }} onRetry={retry} />);
    expect(count()?.textContent).toBe("1");
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("labels a previously empty result as stale when refresh fails", () => {
    render(<RecentFoodsPreview state={{ kind: "ready", foods: [], refresh: "error" }} onRetry={vi.fn()} />);
    expect(count()?.textContent).toBe("0");
    expect(count()?.getAttribute("aria-describedby")).toBe(screen.getByText("(última consulta)").id);
    expect(empty()).toBeNull();
    expect(screen.getByRole("alert")).not.toBeNull();
  });

  it("clears the error when retry succeeds with an empty response", () => {
    const retry = vi.fn();
    const { rerender } = render(<RecentFoodsPreview state={{ kind: "error" }} onRetry={retry} />);
    fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
    rerender(<RecentFoodsPreview state={{ kind: "ready", foods: [], refresh: "idle" }} onRetry={retry} />);
    expect(count()?.textContent).toBe("0");
    expect(empty()).not.toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("does not carry a prior result into an inactive preview", () => {
    const retry = vi.fn();
    const { rerender } = render(
      <RecentFoodsPreview state={{ kind: "ready", foods, refresh: "idle" }} onRetry={retry} />
    );
    rerender(<RecentFoodsPreview state={{ kind: "inactive" }} onRetry={retry} />);
    expect(count()).toBeNull();
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByText("Aveia")).toBeNull();
  });

});

describe("V2 Recentes preview with scoped requests", () => {
  it("clears A when switching to B, ignores A's late response, and shows zero only after B succeeds", () => {
    const requests = createRecentFoodsPreviewRequests();
    const view = () => <RecentFoodsPreview state={requests.read()} onRetry={vi.fn()} />;
    requests.setScope("A");
    requests.settle(requests.start()!, { kind: "success", foods });
    const initial = render(view());
    expect(count()?.textContent).toBe("2");
    expect(screen.getByText("Aveia")).not.toBeNull();

    const delayedA = requests.start()!;
    requests.setScope("B");
    const firstB = requests.start()!;
    initial.rerender(view());
    expect(count()).toBeNull();
    expect(screen.queryByText("Aveia")).toBeNull();

    requests.settle(firstB, { kind: "error" });
    expect(requests.settle(delayedA, { kind: "success", foods })).toBe(false);
    initial.rerender(view());
    expect(screen.getByRole("alert").textContent).toContain("Não foi possível carregar");
    expect(count()).toBeNull();
    expect(empty()).toBeNull();
    expect(screen.queryByText("Aveia")).toBeNull();

    requests.settle(requests.start()!, { kind: "success", foods: [] });
    initial.rerender(view());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(count()?.textContent).toBe("0");
    expect(empty()).not.toBeNull();

    requests.setScope("A");
    expect(requests.settle(delayedA, { kind: "success", foods })).toBe(false);
    initial.rerender(view());
    expect(screen.queryByText("Aveia")).toBeNull();
    expect(count()).toBeNull();
  });

  it("does not restore a confirmed removal from a response that started before it", () => {
    const requests = createRecentFoodsPreviewRequests();
    requests.setScope("A");
    requests.settle(requests.start()!, { kind: "success", foods });
    const scope = requests.captureScope()!;
    const previous = requests.start()!;
    const view = () => <RecentFoodsPreview state={requests.read()} onRetry={vi.fn()} />;
    const page = render(view());

    const refreshed = requests.afterConfirmedRemoval(scope, "example-1")!;
    expect(requests.settle(previous, { kind: "success", foods })).toBe(false);
    expect(requests.settle(refreshed, { kind: "error" })).toBe(true);
    page.rerender(view());

    expect(count()?.textContent).toBe("1");
    expect(screen.queryByText("Aveia")).toBeNull();
    expect(screen.getByText("Maçã")).not.toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("última consulta");
    expect(empty()).toBeNull();
  });

  it("ignores an old removal confirmation after switching back to the same scope", () => {
    const requests = createRecentFoodsPreviewRequests();
    requests.setScope("A");
    const oldScope = requests.captureScope()!;
    requests.setScope("B");
    requests.setScope("A");
    const current = requests.start()!;
    expect(requests.afterConfirmedRemoval(oldScope, "example-1")).toBeNull();
    expect(requests.settle(current, { kind: "success", foods })).toBe(true);
    expect(requests.read()).toEqual({ kind: "ready", foods, refresh: "idle" });
  });

  it("retains only the same scope's last result on refresh failure and discards superseded replies", () => {
    const requests = createRecentFoodsPreviewRequests();
    const view = () => <RecentFoodsPreview state={requests.read()} onRetry={vi.fn()} />;
    requests.setScope("A");
    requests.settle(requests.start()!, { kind: "success", foods });
    const initial = render(view());

    const old = requests.start()!;
    requests.settle(requests.start()!, { kind: "error" });
    expect(requests.settle(old, { kind: "success", foods: [] })).toBe(false);
    initial.rerender(view());
    expect(screen.getByRole("alert").textContent).toContain("última consulta");
    expect(count()?.textContent).toBe("2");
    expect(screen.getByText("Aveia")).not.toBeNull();

    const delayed = requests.start()!;
    requests.setScope(null);
    expect(requests.start()).toBeNull();
    expect(requests.settle(delayed, { kind: "success", foods })).toBe(false);
    initial.rerender(view());
    expect(count()).toBeNull();
    expect(screen.queryByText("Aveia")).toBeNull();
  });
});
