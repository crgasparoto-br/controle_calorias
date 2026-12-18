import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { RecentFoodsPreview, type RecentFoodsPreviewState } from "../../client/src/components/food-v2-preview/RecentFoodsPreview";

const query = new URLSearchParams(location.search);
// Exercise a deliberately wrong fixture mapping, never a product code path.
const refresh = query.get("case") === "refresh" && query.get("fault") !== "collapse-to-initial";
const foods = [{ id: "synthetic", name: "Alimento sintético" }] as const;
let retries = 0;
function Fixture() {
  const [state, set] = useState<RecentFoodsPreviewState>(refresh ? { kind: "ready", foods, refresh: "error" } : { kind: "error" });
  return <main><button id="before">Controle anterior</button><RecentFoodsPreview state={state} onRetry={() => {
    const active = document.activeElement;
    document.body.dataset.focusAtRetry = active?.tagName;
    document.body.dataset.visibleAtRetry = String(active?.matches(":focus-visible"));
    document.body.dataset.retries = String(++retries);
    set(refresh ? { kind: "ready", foods, refresh: "loading" } : { kind: "loading" });
  }} /><button id="after">Controle posterior</button></main>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
