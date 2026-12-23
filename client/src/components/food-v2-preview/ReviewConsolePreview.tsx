import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";

type Filter = "active" | "history";

type CasePreview = Readonly<{
  id: string;
  filter: Filter;
  variant: string;
  evidence: string;
  current: string;
  proposal: string;
  conflict: boolean;
}>;

type ConsoleState =
  | Readonly<{ kind: "inactive" | "loading" | "forbidden" | "error" }>
  | Readonly<{
      kind: "ready";
      scope: string;
      revision: string;
      cases: readonly CasePreview[];
    }>;

type Props = Readonly<{ state: ConsoleState; onRetry: () => void }>;

/** Inert presentation only. The caller owns access and the scope of the snapshot.
 * A different response snapshot must carry a different revision.
 */
export function ReviewConsolePreview({ state, onRetry }: Props) {
  const titleId = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const returnToTitle = useCallback(() => title.current?.focus(), []);

  return (
    <section aria-labelledby={titleId}>
      <h2 id={titleId} ref={title} tabIndex={-1}>Fila de revisão alimentar</h2>
      {state.kind === "inactive" && <p>Prévia inativa.</p>}
      {state.kind === "forbidden" && <p role="status">Sem permissão para consultar os casos.</p>}
      {state.kind === "loading" && <p role="status">Carregando casos…</p>}
      {state.kind === "error" && (
        <div>
          <p role="alert">Não foi possível carregar os casos.</p>
          <button type="button" onClick={() => { title.current?.focus(); onRetry(); }}>
            Tentar novamente
          </button>
        </div>
      )}
      {state.kind === "ready" && (
        <ReviewSnapshot
          key={JSON.stringify([state.scope, state.revision])}
          cases={state.cases}
          returnToTitle={returnToTitle}
        />
      )}
    </section>
  );
}

function ReviewSnapshot({ cases, returnToTitle }: Readonly<{
  cases: readonly CasePreview[];
  returnToTitle: () => void;
}>) {
  const snapshot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const view = snapshot.current;
    return () => {
      // When access or snapshot identity changes, restore focus before removing
      // the old nodes, but only if this snapshot owned the current focus.
      if (view?.contains(view.ownerDocument.activeElement)) returnToTitle();
    };
  }, [returnToTitle]);
  const [filter, setFilter] = useState<Filter>("active");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const detailTitle = useRef<HTMLHeadingElement>(null);
  const listTitle = useRef<HTMLHeadingElement>(null);
  const launchers = useRef(new Map<string, HTMLButtonElement>());
  const focusTarget = useRef<"detail" | "list" | null>(null);
  const previousId = useRef<string | null>(null);
  const counts = new Map<string, number>();
  for (const entry of cases) counts.set(entry.id, (counts.get(entry.id) ?? 0) + 1);
  const ambiguous = cases.some((entry) => counts.get(entry.id) !== 1);
  const visible = ambiguous ? [] : cases.filter((entry) => entry.filter === filter);
  const matches = visible.filter((entry) => entry.id === selectedId);
  const selected = matches.length === 1 ? matches[0] : undefined;
  const detailId = useId();
  const listId = useId();

  useEffect(() => {
    if (focusTarget.current === "detail" && selected) detailTitle.current?.focus();
    if (focusTarget.current === "list") {
      const launcher = previousId.current ? launchers.current.get(previousId.current) : undefined;
      (launcher ?? listTitle.current)?.focus();
    }
    focusTarget.current = null;
  }, [selected]);

  function chooseFilter(next: Filter) {
    if (next === filter) return;
    setFilter(next);
    setSelectedId(null);
  }

  return (
    <div ref={snapshot} className="grid min-w-0 gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <section aria-labelledby={listId} className={selected ? "hidden min-w-0 md:block" : "min-w-0"}>
        <h3 id={listId} ref={listTitle} tabIndex={-1}>Casos</h3>
        <div role="group" aria-label="Filtrar casos">
          <button type="button" aria-pressed={filter === "active"} onClick={() => chooseFilter("active")}>
            Em revisão
          </button>
          <button type="button" aria-pressed={filter === "history"} onClick={() => chooseFilter("history")}>
            Histórico
          </button>
        </div>
        {ambiguous ? (
          <p role="alert">Não foi possível identificar os casos desta prévia.</p>
        ) : visible.length === 0 ? (
          <p role="status">{filter === "active" ? "Nenhum caso em revisão." : "Nenhum caso no histórico."}</p>
        ) : (
          <ul>
            {visible.map((entry) => (
              <li key={entry.id} className="break-words">
                <button type="button" aria-pressed={selected?.id === entry.id} ref={(button) => {
                  if (button) launchers.current.set(entry.id, button);
                  else launchers.current.delete(entry.id);
                }} onClick={() => {
                  if (selected?.id === entry.id) detailTitle.current?.focus();
                  else {
                    focusTarget.current = "detail";
                    setSelectedId(entry.id);
                  }
                }}>{entry.variant}</button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {selected && (
        <section aria-labelledby={detailId} className="min-w-0 break-words">
          <h3 id={detailId} ref={detailTitle} tabIndex={-1}>{selected.variant}</h3>
          <button type="button" onClick={() => {
            previousId.current = selected.id;
            focusTarget.current = "list";
            setSelectedId(null);
          }}>Voltar aos casos</button>
          {selected.conflict && <p role="status">As versões divergem. Revise a evidência antes de decidir.</p>}
          <p>Evidência: {selected.evidence}</p>
          <dl className="grid min-w-0 gap-3 lg:grid-cols-2">
            <div className="min-w-0"><dt>Versão vigente</dt><dd>{selected.current}</dd></div>
            <div className="min-w-0"><dt>Proposta</dt><dd>{selected.proposal}</dd></div>
          </dl>
        </section>
      )}
    </div>
  );
}
