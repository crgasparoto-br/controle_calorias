import { useId } from "react";

type RecentFood = Readonly<{ id: string; name: string }>;

export type RecentFoodsPreviewState =
  | Readonly<{ kind: "inactive" | "loading" | "error" }>
  | Readonly<{
      kind: "ready";
      foods: readonly RecentFood[];
      refresh: "idle" | "loading" | "error";
    }>;

type Props = Readonly<{
  state: RecentFoodsPreviewState;
  onRetry: () => void;
}>;

/**
 * Isolated V2 presentation slice. A future caller supplies only data for the
 * current scope and must discard it when the scope changes. This component
 * has no query, routing, persistence, or permission side effects.
 */
export function RecentFoodsPreview({ state, onRetry }: Props) {
  const titleId = useId();
  const staleId = `${titleId}-stale`;
  const ready = state.kind === "ready" ? state : null;
  const loading = state.kind === "loading";
  const refreshing = ready?.refresh === "loading";
  const failed = state.kind === "error" || ready?.refresh === "error";

  return (
    <section aria-labelledby={titleId}>
      <h2 id={titleId}>Recentes</h2>
      <p>
        Alimentos recentes:{" "}
        {ready ? (
          <>
            <output
              aria-label="Quantidade de alimentos recentes"
              aria-describedby={ready.refresh === "idle" ? undefined : staleId}
            >
              {ready.foods.length}
            </output>
            {ready.refresh !== "idle" && <span id={staleId}> (última consulta)</span>}
          </>
        ) : (
          "contagem indisponível"
        )}
      </p>

      {loading && <p role="status">Carregando alimentos recentes…</p>}
      {refreshing && <p role="status">Atualizando alimentos recentes…</p>}
      {state.kind === "inactive" && (
        <p>Alimentos recentes indisponíveis nesta visualização.</p>
      )}

      {failed && (
        <div>
          <p role="alert">
            {ready
              ? "Não foi possível atualizar os recentes. Os dados são da última consulta."
              : "Não foi possível carregar os alimentos recentes."}
          </p>
          <button type="button" onClick={onRetry}>
            Tentar novamente
          </button>
        </div>
      )}

      {ready && (ready.foods.length > 0 ? (
        <ul aria-label="Alimentos recentes">
          {ready.foods.map(food => <li key={food.id}>{food.name}</li>)}
        </ul>
      ) : ready.refresh === "idle" ? (
        <p>Nenhum alimento recente.</p>
      ) : null)}
    </section>
  );
}
