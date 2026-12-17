// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RecentFoodsPreview } from "./RecentFoodsPreview";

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
