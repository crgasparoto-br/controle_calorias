import React, { useId, useLayoutEffect, useRef, useState } from "react";

type Shortcut = Readonly<{ query: string }>;
type Panel = "recent" | "search";

/** In-memory preview port. A trusted caller supplies the bound snapshot and
 * a distinct opaque scope for each session, not an account ID or a credential. */
type AvailableShortcuts = Readonly<{
  kind: "filled" | "exhausted" | "partial" | "scan-limit";
  shortcuts: readonly Shortcut[];
  select(entry: Shortcut): string | null;
}>;
type Port = Readonly<{ scope: object }> & (
  | Readonly<{ kind: "inactive" | "loading" | "unavailable" }>
  | AvailableShortcuts
);
function hasAvailableShortcuts(port: Port): port is Port & AvailableShortcuts {
  return port.kind === "filled" || port.kind === "exhausted" ||
    port.kind === "partial" || port.kind === "scan-limit";
}
type View = Readonly<{ scope: object; panel: Panel; query: string; focusSearch: boolean }>;

/** Isolated preview, not mounted by FoodsPage. No transport, selection of a
 * food entity, or write effect: this only moves the literal into Search. */
export function RecentDiarySearchHandoffPreview({ port }: Readonly<{ port: Port }>) {
  const [view, setView] = useState<View>({ scope: port.scope, panel: "recent", query: "", focusSearch: false });
  // Reset before committing, so an old literal never appears in a new scope.
  const current: View = view.scope === port.scope
    ? view
    : { scope: port.scope, panel: "recent", query: "", focusSearch: false };
  if (current !== view) setView(current);

  const id = useId();
  const recentId = `${id}-recent`;
  const searchId = `${id}-search`;
  const inputId = `${id}-input`;
  const input = useRef<HTMLInputElement>(null);
  const committed = useRef<Port | null>(null);
  useLayoutEffect(() => {
    committed.current = port;
    return () => { committed.current = null; };
  }, [port]);
  useLayoutEffect(() => {
    if (current.panel === "search" && current.focusSearch) input.current?.focus();
  }, [current]);

  function navigate(panel: Panel) {
    setView({ ...current, panel, focusSearch: false });
  }

  function handoff(entry: Shortcut) {
    if (current.panel !== "recent" || committed.current !== port ||
        !hasAvailableShortcuts(port) || !port.shortcuts.includes(entry)) return;
    const literal = port.select(entry);
    if (literal === null || literal !== entry.query || committed.current !== port) return;
    setView({ scope: port.scope, panel: "search", query: literal, focusSearch: true });
  }

  return (
    <>
      <div role="group" aria-label="Painéis da prévia de alimentos">
        <button type="button" aria-controls={recentId} aria-pressed={current.panel === "recent"}
          onClick={() => navigate("recent")}>Recentes</button>
        <button type="button" aria-controls={searchId} aria-pressed={current.panel === "search"}
          onClick={() => navigate("search")}>Busca</button>
      </div>
      <section id={recentId} aria-labelledby={`${recentId}-title`} hidden={current.panel !== "recent"}>
        <h2 id={`${recentId}-title`}>Recentes</h2>
        {port.kind === "inactive" && <p>Prévia de atalhos inativa.</p>}
        {port.kind === "loading" && <p role="status">Buscando atalhos do diário…</p>}
        {port.kind === "unavailable" && <p role="alert">Não foi possível consultar os atalhos do diário.</p>}
        {port.kind === "partial" && <p role="status">Consulta ao diário ainda incompleta.</p>}
        {port.kind === "scan-limit" && <p role="status">A consulta atingiu o limite de busca no diário.</p>}
        {hasAvailableShortcuts(port) && (
          port.shortcuts.length > 0 ? (
            <ul aria-label="Atalhos do diário">
              {port.shortcuts.map(entry => (
                <li key={entry.query}>
                  <button type="button" onClick={() => handoff(entry)}
                    style={{ maxWidth: "100%", overflowWrap: "anywhere" }}>{entry.query}</button>
                </li>
              ))}
            </ul>
          ) : port.kind === "exhausted" ? <p role="status">Nenhum atalho encontrado no diário.</p> : null
        )}
      </section>
      <section id={searchId} aria-labelledby={`${searchId}-title`} hidden={current.panel !== "search"}>
        <h2 id={`${searchId}-title`}>Busca</h2>
        <label htmlFor={inputId}>Buscar alimento</label>
        <input id={inputId} ref={input} type="text" value={current.query}
          onChange={event => setView({ ...current, query: event.currentTarget.value, focusSearch: false })} />
      </section>
    </>
  );
}
