import type { createLeasedConfirmedDiaryRecentPreview } from "./confirmedDiaryRecentLeased.preview";

type Source = ReturnType<typeof createLeasedConfirmedDiaryRecentPreview>;
type SourceCursor = NonNullable<Parameters<Source["read"]>[0]>;
type ScanCursor = Readonly<{ shortcutScan: symbol }>;
type Shortcut = Readonly<{ diaryItemId: number; query: string }>;
type CursorState = {
  next: SourceCursor;
  shortcuts: readonly Shortcut[];
  scanned: number;
};
type Result =
  | { kind: "unavailable" }
  | { kind: "partial"; shortcuts: readonly Shortcut[]; next: ScanCursor }
  | { kind: "filled" | "exhausted" | "scan-limit"; shortcuts: readonly Shortcut[] };

const maxShortcuts = 20;
const pagesPerCall = 2;
const maxSourcePages = 16;

/**
 * Inactive first-panel preview; one reader already bound to one account.
 * A shortcut is the literal string sent to Search, not a nutrition identity.
 * One scan per instance, including failed reads; create another reader for a new panel session.
 * Continuations are local, single-use and share this panel's cumulative budget.
 */
export function createConfirmedDiaryShortcutsPreview(source: Source) {
  let started = false;
  const cursorStates = new WeakMap<ScanCursor, CursorState>();
  return {
    async read(cursor: ScanCursor | null = null): Promise<Result> {
      const saved = cursor === null ? undefined : cursorStates.get(cursor);
      // Consume the start or continuation before source I/O can yield.
      if (cursor === null) {
        if (started) return { kind: "unavailable" };
        started = true;
      } else if (!saved || !cursorStates.delete(cursor)) {
        return { kind: "unavailable" };
      }
      const found = new Map(saved?.shortcuts.map(item => [item.query, item] as const));
      let next: SourceCursor | null = saved?.next ?? null;
      let scanned = saved?.scanned ?? 0;
      const resultShortcuts = () => Object.freeze([...found.values()]);
      try {
        for (let n = 0; n < pagesPerCall && scanned < maxSourcePages; n++, scanned++) {
          const page = await source.read(next);
          if (page.kind !== "complete") return { kind: "unavailable" };
          for (const item of page.diaryItems) {
            if (!found.has(item.name)) {
              found.set(item.name, Object.freeze({ diaryItemId: item.id, query: item.name }));
              if (found.size === maxShortcuts) return { kind: "filled", shortcuts: resultShortcuts() };
            }
          }
          next = page.next;
          if (next === null) return { kind: "exhausted", shortcuts: resultShortcuts() };
        }
        if (!next || scanned >= maxSourcePages) return { kind: "scan-limit", shortcuts: resultShortcuts() };
        const continuation: ScanCursor = Object.freeze({ shortcutScan: Symbol() });
        cursorStates.set(continuation, { next, shortcuts: resultShortcuts(), scanned });
        return { kind: "partial", shortcuts: resultShortcuts(), next: continuation };
      } catch {
        return { kind: "unavailable" };
      }
    },
  };
}
