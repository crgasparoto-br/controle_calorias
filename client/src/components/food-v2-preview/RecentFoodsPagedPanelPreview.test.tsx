// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RecentFoodsPagedPanelPreview } from "./RecentFoodsPagedPanelPreview";

afterEach(cleanup);
const key = { recentPage: Symbol() };
const complete = (id: number, name: string, next: typeof key | null = null) =>
  ({ kind: "complete" as const, foods: [{ id, name }], next });

it("keeps the visible list after a page failure and retries that page", async () => {
  const read = vi.fn()
    .mockResolvedValueOnce(complete(1, "Aveia", key))
    .mockResolvedValueOnce({ kind: "unavailable" })
    .mockResolvedValueOnce(complete(2, "Maçã"));
  render(<RecentFoodsPagedPanelPreview scope="holder-a" reader={{ read }} />);
  expect(await screen.findByText("Aveia")).toBeDefined();
  const more = screen.getByRole("button", { name: "Carregar mais" });
  more.focus();
  fireEvent.click(more);
  expect(await screen.findByRole("alert")).toBeDefined();
  expect(screen.getByText("Aveia")).toBeDefined();
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Recentes" }));
  fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
  expect(await screen.findByText("Maçã")).toBeDefined();
  expect(read.mock.calls).toEqual([[null], [key], [key]]);
  expect(screen.queryByRole("button", { name: "Carregar mais" })).toBeNull();
});

it("does not show former rows under a new reader with the same holder label", async () => {
  let release!: (page: ReturnType<typeof complete>) => void;
  const oldPage = new Promise<ReturnType<typeof complete>>(resolve => { release = resolve; });
  const old = { read: vi.fn().mockResolvedValueOnce(complete(1,"Antigo",key)).mockReturnValueOnce(oldPage) };
  const fresh = { read: vi.fn().mockResolvedValue(complete(2, "Novo")) };
  const { rerender } = render(<RecentFoodsPagedPanelPreview scope="same" reader={old} />);
  expect(await screen.findByText("Antigo")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name:"Carregar mais" }));
  rerender(<RecentFoodsPagedPanelPreview scope="same" reader={fresh} />);
  expect(screen.queryByText("Antigo")).toBeNull();
  expect(await screen.findByText("Novo")).toBeDefined();
  await act(async () => { release(complete(3, "Atrasado")); await oldPage; });
  expect(screen.queryByText("Atrasado")).toBeNull();
  expect(screen.getByText("Novo")).toBeDefined();
});
