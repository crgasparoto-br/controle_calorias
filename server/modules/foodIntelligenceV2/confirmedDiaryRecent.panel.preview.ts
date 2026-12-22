import type { createConfirmedDiaryShortcutsPreview } from "./confirmedDiaryRecent.shortcuts.preview";

type Reader = ReturnType<typeof createConfirmedDiaryShortcutsPreview>;
type Cursor = NonNullable<Parameters<Reader["read"]>[0]>;
type SessionFactory = () => Reader | Promise<Reader>;
type SearchShortcut = Readonly<{ query: string }>;
type State =
  | Readonly<{ kind: "inactive" | "loading" | "unavailable" }>
  | Readonly<{ kind: "partial"; shortcuts: readonly SearchShortcut[]; loadingMore: boolean }>
  | Readonly<{ kind: "filled" | "exhausted" | "scan-limit"; shortcuts: readonly SearchShortcut[] }>;
type Scan = { reader: Reader | null; next: Cursor | null };

const inactive = Object.freeze({ kind: "inactive" } as const);
const loading = Object.freeze({ kind: "loading" } as const);
const unavailable = Object.freeze({ kind: "unavailable" } as const);

/**
 * Inactive, in-process panel. Its trusted caller must bind the factory to the
 * authenticated scope, provide a fresh reader each time and deactivate it on
 * scope change/unmount. Neither a factory nor an entry is an auth credential.
 */
export function createConfirmedDiaryRecentPanelPreview() {
  let factory: SessionFactory | null = null;
  let active: Scan | null = null;
  let state: State = inactive;
  const seenReaders = new WeakSet<Reader>();

  function detach(nextState: State) {
    const previous = active;
    active = null;
    state = nextState;
    previous?.reader?.close();
  }

  async function collect(scan: Scan, reader: Reader, cursor: Cursor | null): Promise<boolean> {
    try {
      const batch = await reader.read(cursor);
      if (active !== scan) return false;
      if (batch.kind === "unavailable") {
        detach(unavailable);
        return false;
      }
      // The diary reader reports the entire prefix, not a page to append.
      // Project only the literal; a diary item ID is never a search selection.
      const shortcuts = Object.freeze(batch.shortcuts.map(({ query }) => Object.freeze({ query })));
      if (batch.kind === "partial") {
        scan.next = batch.next;
        state = Object.freeze({ kind: "partial", shortcuts, loadingMore: false });
      } else {
        detach(Object.freeze({ kind: batch.kind, shortcuts }));
      }
      return true;
    } catch {
      if (active === scan) detach(unavailable);
      return false;
    }
  }

  async function reopen(): Promise<boolean> {
    const create = factory;
    if (!create) return false;
    detach(loading);
    const scan: Scan = { reader: null, next: null };
    active = scan;
    try {
      const reader = await create();
      if (seenReaders.has(reader)) {
        // A stale factory must not close a reader owned by another scan.
        if (active === scan) detach(unavailable);
        return false;
      }
      seenReaders.add(reader);
      if (active !== scan) {
        reader.close();
        return false;
      }
      scan.reader = reader;
      return collect(scan, reader, null);
    } catch {
      if (active === scan) detach(unavailable);
      return false;
    }
  }

  return {
    activate(nextFactory: SessionFactory | null): Promise<boolean> {
      factory = nextFactory;
      if (!factory) {
        detach(inactive);
        return Promise.resolve(false);
      }
      return reopen();
    },
    refresh: reopen,
    retry(): Promise<boolean> {
      return state.kind === "unavailable" ? reopen() : Promise.resolve(false);
    },
    loadMore(): Promise<boolean> {
      const scan = active;
      if (!scan?.reader || !scan.next || state.kind !== "partial" || state.loadingMore) {
        return Promise.resolve(false);
      }
      const cursor = scan.next;
      scan.next = null;
      state = Object.freeze({ ...state, loadingMore: true });
      return collect(scan, scan.reader, cursor);
    },
    snapshot: () => state,
    select(entry: SearchShortcut): string | null {
      // Reject choices from stale renders/scopes even if the literal matches.
      if (!("shortcuts" in state) || (state.kind === "partial" && state.loadingMore)) return null;
      return state.shortcuts.includes(entry) ? entry.query : null;
    },
  };
}
