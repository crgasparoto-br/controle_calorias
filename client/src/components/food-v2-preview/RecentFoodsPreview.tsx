import React, { useId, useRef } from "react";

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
  paging?: Readonly<{ busy: boolean; load: () => void }> | null;
}>;

const panelPhase = {
  inactive: { unavailable: true },
  loading: { loading: true },
  initialError: { failed: true },
  current: {},
  refreshing: { refreshing: true, stale: true },
  refreshError: { failed: true, stale: true },
} satisfies Record<string, PreviewIndicators>;

type PreviewIndicators = Readonly<{
  unavailable?: true;
  loading?: true;
  refreshing?: true;
  stale?: true;
  failed?: true;
}>;

// Only the request lifecycle determines the indicators. Keep the food
// snapshot unchanged so the same result drives both the list and its count.
function describePreview(state: RecentFoodsPreviewState): {
  indicators: PreviewIndicators;
  snapshot: readonly RecentFood[] | null;
} {
  switch (state.kind) {
    case "inactive": return { indicators: panelPhase.inactive, snapshot: null };
    case "loading": return { indicators: panelPhase.loading, snapshot: null };
    case "error": return { indicators: panelPhase.initialError, snapshot: null };
    case "ready": {
      const refreshPhase = {
        idle: panelPhase.current,
        loading: panelPhase.refreshing,
        error: panelPhase.refreshError,
      };
      return { indicators: refreshPhase[state.refresh], snapshot: state.foods };
    }
  }
}

/**
 * Isolated V2 presentation slice. A future caller supplies only data for the
 * current scope and must discard it when the scope changes. This component
 * has no query, routing, persistence, or permission side effects.
 */
export function RecentFoodsPreview({ state, onRetry, paging }: Props) {
  const titleId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const staleId = `${titleId}-stale`;
  const { indicators, snapshot } = describePreview(state);

  return (
    <section aria-labelledby={titleId}>
      <h2 id={titleId} ref={titleRef} tabIndex={-1}>Recentes</h2>
      <p>
        Alimentos recentes:{" "}
        {snapshot ? (
          <>
            <output
              aria-label="Quantidade de alimentos recentes"
              aria-describedby={indicators.stale ? staleId : undefined}
            >
              {snapshot.length}
            </output>
            {indicators.stale && <span id={staleId}> (última consulta)</span>}
          </>
        ) : (
          "contagem indisponível"
        )}
      </p>

      {indicators.loading && <p role="status">Carregando alimentos recentes…</p>}
      {indicators.refreshing && <p role="status">Atualizando alimentos recentes…</p>}
      {indicators.unavailable && (
        <p>Alimentos recentes indisponíveis nesta visualização.</p>
      )}

      {indicators.failed && (
        <div>
          <p role="alert">
            {snapshot
              ? "Não foi possível atualizar os recentes. Os dados são da última consulta."
              : "Não foi possível carregar os alimentos recentes."}
          </p>
          <button type="button" onClick={(event) => {
            // The retry control can unmount as loading begins. Move focus
            // only if it was on that control, not during background updates.
            if (event.currentTarget.ownerDocument.activeElement === event.currentTarget) {
              titleRef.current?.focus();
            }
            onRetry();
          }}>
            Tentar novamente
          </button>
        </div>
      )}

      {snapshot && (snapshot.length > 0 ? (
        <ul aria-label="Alimentos recentes">
          {snapshot.map(food => <li key={food.id}>{food.name}</li>)}
        </ul>
      ) : !indicators.stale ? (
        <p>Nenhum alimento recente.</p>
      ) : null)}
      {paging && (
        <button type="button" aria-disabled={paging.busy} onClick={(event) => {
          if (paging.busy) return;
          // The control can disappear when the last page resolves or read fails.
          if (event.currentTarget.ownerDocument.activeElement === event.currentTarget) {
            titleRef.current?.focus();
          }
          paging.load();
        }}>
          Carregar mais
        </button>
      )}
    </section>
  );
}
