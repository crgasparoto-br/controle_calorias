// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReviewConsolePreview } from "./ReviewConsolePreview";

afterEach(cleanup);

const active = {
  id: "review-1", filter: "active", variant: "Iogurte fictício",
  evidence: "Rótulo de demonstração", current: "Versão A", proposal: "Versão B",
  conflict: true,
} as const;
const history = {
  id: "review-2", filter: "history", variant: "Pão fictício",
  evidence: "Fonte ilustrativa", current: "Versão C", proposal: "Versão D",
  conflict: false,
} as const;
const ready = { kind: "ready", scope: "fixture", revision: "fixture-1", cases: [active, history] } as const;

describe("prévia inativa da fila de revisão", () => {
  it("separa fila e histórico, abre o caso pelo teclado e devolve o foco sem escrita", async () => {
    const user = userEvent.setup();
    render(<ReviewConsolePreview state={ready} onRetry={vi.fn()} />);
    expect(screen.queryByText(history.variant)).toBeNull();
    const launcher = screen.getByRole("button", { name: active.variant });
    launcher.focus();
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: active.variant }));
    expect(screen.getByText(active.evidence, { exact: false })).toBeTruthy();
    expect(screen.getByText(active.current)).toBeTruthy();
    expect(screen.getByText(active.proposal)).toBeTruthy();
    expect(screen.getByText(/As versões divergem/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /publicar|revogar|mesclar/i })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Voltar aos casos" }));
    expect(document.activeElement).toBe(launcher);
    await user.click(screen.getByRole("button", { name: "Histórico" }));
    expect(screen.queryByText(active.variant)).toBeNull();
    expect(screen.getByRole("button", { name: history.variant })).toBeTruthy();
  });

  it.each(["forbidden", "inactive", "loading", "error"] as const)(
    "não mantém casos nem evidência em %s quando dados antigos continuam no objeto",
    async (kind) => {
      const user = userEvent.setup();
      const onRetry = vi.fn();
      const { rerender } = render(<ReviewConsolePreview state={ready} onRetry={onRetry} />);
      await user.click(screen.getByRole("button", { name: active.variant }));
      rerender(<ReviewConsolePreview state={{ ...ready, kind }} onRetry={onRetry} />);
      expect(screen.queryByText(active.variant)).toBeNull();
      expect(screen.queryByText(active.evidence, { exact: false })).toBeNull();
      expect(screen.queryByText(/Nenhum caso/)).toBeNull();
      if (kind === "error") {
        await user.click(screen.getByRole("button", { name: "Tentar novamente" }));
        expect(onRetry).toHaveBeenCalledTimes(1);
      } else {
        expect(screen.queryByRole("button", { name: "Tentar novamente" })).toBeNull();
      }
    },
  );

  it("não confunde IDs repetidos com lista vazia nem seleciona automaticamente uma nova revisão", async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    const { rerender } = render(<ReviewConsolePreview state={ready} onRetry={onRetry} />);
    await user.click(screen.getByRole("button", { name: active.variant }));
    rerender(<ReviewConsolePreview state={{ ...ready, revision: "fixture-2", cases: [active, active] }} onRetry={onRetry} />);
    expect(screen.getByRole("alert").textContent).toMatch(/identificar/);
    expect(screen.queryByText(active.variant)).toBeNull();
    rerender(<ReviewConsolePreview state={{ ...ready, revision: "fixture-3" }} onRetry={onRetry} />);
    expect(screen.queryByRole("heading", { name: active.variant })).toBeNull();
  });

  it("mostra vazio somente para o filtro de um snapshot pronto", async () => {
    const user = userEvent.setup();
    render(<ReviewConsolePreview state={{ ...ready, cases: [] }} onRetry={vi.fn()} />);
    expect(screen.getByRole("status").textContent).toBe("Nenhum caso em revisão.");
    await user.click(screen.getByRole("button", { name: "Histórico" }));
    expect(screen.getByRole("status").textContent).toBe("Nenhum caso no histórico.");
  });
});
