import type { RecentFoodsPreviewState } from "./RecentFoodsPreview";

type Food = Extract<RecentFoodsPreviewState, { kind: "ready" }>["foods"][number];
type Token = Readonly<{ request: symbol }>;
type ScopeToken = Readonly<{ scope: symbol }>;
type Result = Readonly<{ kind: "success"; foods: readonly Food[] } | { kind: "error" }>;

/** Inactive preview only. scope is supplied by the caller, not authentication. */
export function createRecentFoodsPreviewRequests() {
  let scope: string | null = null;
  let scopeToken: ScopeToken | null = null;
  let pending: Token | null = null;
  let state: RecentFoodsPreviewState = { kind: "inactive" };

  function start(): Token | null {
    if (scope === null) return null;
    pending = Object.freeze({ request: Symbol() });
    state = state.kind === "ready"
      ? { ...state, refresh: "loading" }
      : { kind: "loading" };
    return pending;
  }

  return {
    setScope(next: string | null) {
      if (scope === next) return;
      scope = next;
      scopeToken = scope === null ? null : Object.freeze({ scope: Symbol() });
      pending = null;
      state = scope === null ? { kind: "inactive" } : { kind: "loading" };
    },
    start,
    captureScope(): ScopeToken | null {
      return scopeToken;
    },
    /** Only the caller may report a confirmed removal. Launch a fresh read with the returned token. */
    afterConfirmedRemoval(token: ScopeToken, foodId: string): Token | null {
      if (scopeToken === null || token !== scopeToken) return null;
      if (state.kind === "ready") {
        state = { ...state, foods: state.foods.filter(food => food.id !== foodId) };
      }
      return start();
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
