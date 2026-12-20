import React, { useEffect, useMemo, useSyncExternalStore } from "react";
import { RecentFoodsPreview } from "./RecentFoodsPreview";
import { createRecentFoodsPreviewController } from "./recentFoodsPreviewController";

type Activation = Parameters<ReturnType<typeof createRecentFoodsPreviewController>["activate"]>;
type Props = Readonly<{ scope: Activation[0]; reader: Activation[1] }>;

/** Unmounted in production. A reader and its cursor stay inside this preview host. */
export function RecentFoodsPagedPanelPreview({ scope, reader }: Props) {
  // Do not render even one snapshot from the former session or holder.
  const controller = useMemo(() => createRecentFoodsPreviewController(), [scope, reader]);
  const snapshot = useSyncExternalStore(controller.subscribe, controller.read, controller.read);
  useEffect(() => {
    void controller.activate(scope, reader);
    return () => { void controller.activate(null, null); };
  }, [controller, scope, reader]);

  const page = snapshot.state.kind === "ready" && snapshot.state.refresh !== "error" &&
    snapshot.hasMore ? { busy: snapshot.loading, load: () => { void controller.loadMore(); } } : null;

  return <RecentFoodsPreview
    state={snapshot.state}
    onRetry={() => { void controller.retry(); }}
    paging={page}
  />;
}
