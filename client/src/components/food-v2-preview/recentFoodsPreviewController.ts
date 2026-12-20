import { createRecentCatalogConsumer } from "./recentFoodsPagedPreview";

type Consumer = ReturnType<typeof createRecentCatalogConsumer>;
type Mount = Parameters<Consumer["mount"]>;
type ReadState = ReturnType<Consumer["read"]>;
type Snapshot = ReadState & { canLoadMore: boolean };

function present(current: ReadState): Snapshot {
  const state = current.state;
  return { ...current, canLoadMore: current.hasMore &&
    state.kind === "ready" && state.refresh !== "error" };
}

// In-process preview composition. The caller owns the authenticated reader;
// this controller neither derives identity from the browser nor transports cursors.
export function createRecentFoodsPreviewController() {
  const consumer = createRecentCatalogConsumer();
  const listeners = new Set<() => void>();
  let snapshot: Snapshot = present(consumer.read());
  let action: "refresh" | "more" = "refresh";
  let invocation = 0;

  function publish() {
    const current = consumer.read();
    if (snapshot.state === current.state && snapshot.hasMore === current.hasMore &&
        snapshot.loading === current.loading) return;
    snapshot = present(current);
    for (const listener of [...listeners]) {
      if (!listeners.has(listener)) continue;
      try { listener(); } catch { /* Rendering must not change the read result. */ }
    }
  }

  async function perform(kind: "refresh" | "more", execute: () => Promise<boolean>) {
    const id = ++invocation;
    action = kind;
    const pending = execute();
    publish();
    try {
      const accepted = await pending;
      return id === invocation && accepted;
    } finally {
      if (id === invocation) publish();
    }
  }

  return {
    activate(scope: Mount[0], reader: Mount[1]) {
      consumer.mount(scope, reader);
      if (scope === null || reader === null) {
        ++invocation;
        action = "refresh";
        publish();
        return Promise.resolve(false);
      }
      return perform("refresh", () => consumer.refresh());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    read: () => snapshot,
    loadMore() {
      if (!snapshot.canLoadMore || snapshot.loading) return Promise.resolve(false);
      return perform("more", () => consumer.more());
    },
    retry() {
      const state = snapshot.state;
      if (snapshot.loading ||
          !(state.kind === "error" || (state.kind === "ready" && state.refresh === "error"))) {
        return Promise.resolve(false);
      }
      return action === "more" && snapshot.hasMore
        ? perform("more", () => consumer.more())
        : perform("refresh", () => consumer.refresh());
    },
    captureScope: consumer.captureScope,
    afterConfirmedSave(scope: NonNullable<ReturnType<Consumer["captureScope"]>>) {
      if (scope !== consumer.captureScope()) return Promise.resolve(false);
      return perform("refresh", () => consumer.afterConfirmedSave(scope));
    },
    afterConfirmedRemoval(scope: NonNullable<ReturnType<Consumer["captureScope"]>>, id: number) {
      if (scope !== consumer.captureScope()) return Promise.resolve(false);
      return perform("refresh", () => consumer.afterConfirmedRemoval(scope, id));
    },
  };
}
