import React, { useId, useLayoutEffect, useRef, useState } from "react";

type Shortcut = Readonly<{ query: string }>;
type Panel = "recent" | "search";

/** In-memory preview port. A trusted caller supplies the bound snapshot and
 * a distinct opaque scope for each session, not an account ID or a credential.
 * Operations must be bound to the current snapshot. The caller publishes the
 * cumulative result (or failure), not a page to append or a cursor to expose. */
type ShortcutSnapshot = Readonly<{
  shortcuts: readonly Shortcut[];
  select(entry: Shortcut): string | null;
}>;
type AvailableShortcuts = ShortcutSnapshot & (
  | Readonly<{ kind: "filled" | "exhausted" | "scan-limit" }>
  | Readonly<{ kind: "partial"; loadingMore: boolean; loadMore(): Promise<boolean> }>
);
type Port = Readonly<{ scope: object }> & (
  | Readonly<{ kind: "inactive" | "loading" }>
  | Readonly<{ kind: "unavailable"; retry(): Promise<boolean> }>
  | AvailableShortcuts
);
function hasAvailableShortcuts(port: Port): port is Port & AvailableShortcuts {
  return port.kind === "filled" || port.kind === "exhausted" ||
    port.kind === "partial" || port.kind === "scan-limit";
}
type Request = Readonly<{ scope: object; kind: "more" | "retry" }>;
type View = Readonly<{ scope: object; panel: Panel; query: string; focusSearch: boolean }>;

type SearchRegionProps = Readonly<{
  id: string;
  scope: object;
  hidden: boolean;
  restoreFocus(): void;
  children: React.ReactNode;
}>;

// A layout effect runs after DOM mutation, when hiding Search can already
// have removed focus. Capture actual focus before the scope reset commits.
class SearchRegion extends React.Component<SearchRegionProps, Record<string, never>, boolean> {
  private readonly section = React.createRef<HTMLElement>();

  getSnapshotBeforeUpdate(previous: SearchRegionProps): boolean {
    if (previous.scope === this.props.scope || previous.hidden || !this.props.hidden) return false;
    const section = this.section.current;
    return section !== null && section.contains(section.ownerDocument.activeElement);
  }

  componentDidUpdate(_previous: SearchRegionProps, _state: Record<string, never>, restoreFocus: boolean) {
    if (restoreFocus) this.props.restoreFocus();
  }

  render() {
    const { id, hidden, children } = this.props;
    return <section ref={this.section} id={id} aria-labelledby={`${id}-title`} hidden={hidden}>{children}</section>;
  }
}

type RecentRegionProps = Readonly<{
  id: string;
  hidden: boolean;
  restoreFocus(): void;
  children: React.ReactNode;
}>;

// Background publication can remove the focused control before a layout
// effect sees it. Capture only a descendant of the still-visible region.
class RecentRegion extends React.Component<RecentRegionProps, Record<string, never>, Element | null> {
  private readonly section = React.createRef<HTMLElement>();

  getSnapshotBeforeUpdate(previous: RecentRegionProps): Element | null {
    if (previous.hidden || this.props.hidden) return null;
    const section = this.section.current;
    const active = section?.ownerDocument.activeElement;
    return section && active && active !== section && section.contains(active) ? active : null;
  }

  componentDidUpdate(_previous: RecentRegionProps, _state: Record<string, never>, former: Element | null) {
    const section = this.section.current;
    if (!former || !section || !section.isConnected || this.props.hidden || section.contains(former)) return;
    const document = section.ownerDocument;
    const active = document.activeElement;
    if (active === document.body || active === document.documentElement) this.props.restoreFocus();
  }

  render() {
    const { id, hidden, children } = this.props;
    return <section ref={this.section} id={id} aria-labelledby={`${id}-title`} hidden={hidden}>{children}</section>;
  }
}

/** Isolated preview, not mounted by FoodsPage. No transport, selection of a
 * food entity, or write effect: navigation moves only the literal into Search. */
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
  const recentTitle = useRef<HTMLHeadingElement>(null);
  const request = useRef<Request | null>(null);
  const [pending, setPending] = useState<Request | null>(null);
  const busy = pending?.scope === port.scope ||
    (port.kind === "partial" && port.loadingMore);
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

  async function runOperation(kind: Request["kind"], button: HTMLButtonElement) {
    if (current.panel !== "recent" || committed.current !== port ||
        busy || request.current?.scope === port.scope) return;
    const execute = kind === "more" && port.kind === "partial"
      ? () => port.loadMore()
      : kind === "retry" && port.kind === "unavailable" ? () => port.retry() : null;
    if (!execute) return;

    // A second activation can arrive before either caller or React publishes
    // the busy snapshot. Claim this scope synchronously, before invoking it.
    const operation: Request = { scope: port.scope, kind };
    request.current = operation;
    setPending(operation);
    if (button.ownerDocument.activeElement === button) recentTitle.current?.focus();
    try {
      if (committed.current !== port) return;
      await execute();
    } catch {
      // Failure publication belongs to the bound reader. Do not invent a
      // successful snapshot, reuse a consumed cursor or initiate a retry here.
    } finally {
      if (request.current === operation) {
        request.current = null;
        if (committed.current) setPending(null);
      }
    }
  }

  function handoff(entry: Shortcut) {
    if (current.panel !== "recent" || committed.current !== port ||
        busy || request.current?.scope === port.scope ||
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
      <RecentRegion id={recentId} hidden={current.panel !== "recent"}
        restoreFocus={() => recentTitle.current?.focus()}>
        <h2 id={`${recentId}-title`} ref={recentTitle} tabIndex={-1}>Recentes</h2>
        {port.kind === "inactive" && <p>Prévia de atalhos inativa.</p>}
        {port.kind === "loading" && <p role="status">Buscando atalhos do diário…</p>}
        {port.kind === "unavailable" && (
          <div>
            <p role="alert">Não foi possível consultar os atalhos do diário.</p>
            <button type="button" aria-disabled={busy}
              onClick={event => { void runOperation("retry", event.currentTarget); }}>
              Tentar novamente
            </button>
          </div>
        )}
        {port.kind === "partial" && <p role="status">
          {busy ? "Buscando mais atalhos do diário…" : "Consulta ao diário ainda incompleta."}
        </p>}
        {port.kind === "scan-limit" && <p role="status">A consulta atingiu o limite de busca no diário.</p>}
        {hasAvailableShortcuts(port) && (
          port.shortcuts.length > 0 ? (
            <ul aria-label="Atalhos do diário">
              {port.shortcuts.map(entry => (
                <li key={entry.query}>
                  <button type="button" aria-disabled={busy} onClick={() => handoff(entry)}
                    style={{ maxWidth: "100%", overflowWrap: "anywhere" }}>{entry.query}</button>
                </li>
              ))}
            </ul>
          ) : port.kind === "exhausted" ? <p role="status">Nenhum atalho encontrado no diário.</p> : null
        )}
        {port.kind === "partial" && (
          <button type="button" aria-disabled={busy}
            onClick={event => { void runOperation("more", event.currentTarget); }}>
            Carregar mais
          </button>
        )}
      </RecentRegion>
      <SearchRegion id={searchId} scope={port.scope} hidden={current.panel !== "search"}
        restoreFocus={() => recentTitle.current?.focus()}>
        <h2 id={`${searchId}-title`}>Busca</h2>
        <label htmlFor={inputId}>Buscar alimento</label>
        <input id={inputId} ref={input} type="text" value={current.query}
          onChange={event => setView({ ...current, query: event.currentTarget.value, focusSearch: false })} />
      </SearchRegion>
    </>
  );
}
