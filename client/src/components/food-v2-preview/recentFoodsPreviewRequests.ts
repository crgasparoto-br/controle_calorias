import type { RecentFoodsPreviewState } from "./RecentFoodsPreview";

type Food = Extract<RecentFoodsPreviewState, { kind: "ready" }>["foods"][number];
type Token = Readonly<{ request: symbol }>;
type Result = Readonly<{ kind: "success"; foods: readonly Food[] } | { kind: "error" }>;

/** Inactive preview only. scope is supplied by the caller, not authentication. */
export function createRecentFoodsPreviewRequests() {
  let scope: string | null = null;
  let pending: Token | null = null;
  let state: RecentFoodsPreviewState = { kind: "inactive" };

  return {
    setScope(next: string | null) {
      if (scope === next) return;
      scope = next;
      pending = null;
      state = scope === null ? { kind: "inactive" } : { kind: "loading" };
    },
    start(): Token | null {
      if (scope === null) return null;
      pending = Object.freeze({ request: Symbol() });
      state = state.kind === "ready"
        ? { ...state, refresh: "loading" }
        : { kind: "loading" };
      return pending;
    },
    settle(token: Token, result: Result): boolean {
      if (pending !== token || pending === null) return false;
      pending = null;
      if (result.kind === "success") {
        state = { kind: "ready", foods: result.foods.map(({ id, name }) => ({ id, name })), refresh: "idle" };
      } else {
        state = state.kind === "ready" ? { ...state, refresh: "error" } : { kind: "error" };
      }
      return true;
    },
    read(): RecentFoodsPreviewState {
      return state;
    },
  };
}
