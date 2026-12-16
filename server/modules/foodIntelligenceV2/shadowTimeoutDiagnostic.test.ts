import { expect, it, vi } from "vitest";
import type { AiProvider } from "../../_core/aiProvider";
import { AiOperationalError } from "../../_core/ai/policyExecutor";
import { createNormalizedProviderBoundary } from "../../_core/ai/providerBoundary";
import { buildFoodObservationFixture, buildFoodResolutionDecisionFixture, buildV1HistoricalSnapshotFixture } from "./fixtures";
import { buildFoodShadowEvent } from "./shadowComparison";
import { replaySanitizedFoodShadowEvents } from "./shadowBaselineReplay";

const traceId = "b4e590ab-35bd-44cd-932a-e895e51ec7a2";
const primary = { capability: "MEAL_TEXT", callRole: "primary", latencyMs: 100, estimatedCostUsd: null } as const;
const retry = { ...primary, callRole: "retry", latencyMs: 25, outcome: "success" } as const;
const mk = (outcome: "timeout" | "external_error") => [{ ...primary, outcome }, retry] as const;
const project = (events: ReturnType<typeof mk> | null) => buildFoodShadowEvent({
  traceId, modality: "text", entrypoint: "web", scenarioClass: "generic",
  v1: buildV1HistoricalSnapshotFixture(), v1Failure: null,
  v2: [buildFoodResolutionDecisionFixture()], observations: [buildFoodObservationFixture()], failure: "none",
  timings: { v1Ms: 15, languageMs: 125, resolverMs: 8, totalMs: 151 }, capabilityEvents: events,
});
const replay = (event: ReturnType<typeof project>) => replaySanitizedFoodShadowEvents({
  schemaVersion: 1, kind: "food-v2-sanitized-shadow-events", events: [event],
});
async function controlledAttempts(code: "timeout" | "network") {
  const request = {} as Parameters<AiProvider["createTextResponse"]>[0];
  const response = { outputText: "synthetic" } as Awaited<ReturnType<AiProvider["createTextResponse"]>>;
  const adapter = vi.fn<AiProvider["createTextResponse"]>()
    .mockRejectedValueOnce(new AiOperationalError("synthetic", undefined, code))
    .mockResolvedValueOnce(response);
  const makeBoundary = () => createNormalizedProviderBoundary(
    { createTextResponse: adapter } as unknown as AiProvider, { maxCalls: 1 },
  );
  const firstOutcome = await makeBoundary().createTextResponse(request).then(
    () => { throw new Error("expected a failed first attempt"); },
    (error: unknown) => {
      expect(error).toBeInstanceOf(AiOperationalError);
      return (error as AiOperationalError).code;
    },
  );
  await expect(makeBoundary().createTextResponse(request)).resolves.toMatchObject(response);
  expect(firstOutcome).toBe(code);
  expect(adapter).toHaveBeenCalledTimes(2);
  // Fixed diagnostic latencies isolate the discarded outcome, not wall time.
  return mk(firstOutcome === "timeout" ? "timeout" : "external_error");
}

it("timeout e falha de rede têm contagens distintas no adapter, mas o mesmo replay", async () => {
  const a = await controlledAttempts("timeout"), b = await controlledAttempts("network");
  expect(a.filter(row => row.outcome === "timeout")).toHaveLength(1);
  expect(b.filter(row => row.outcome === "timeout")).toHaveLength(0);
  expect(project(a)).toEqual(project(b));
  const report = replay(project(a));
  expect(report).toEqual(replay(project(b)));
  expect(report.baseline.segments[0].external).toEqual([{ capability:"MEAL_TEXT", calls:2, retries:1, totalLatencyMs:125, costMeasuredCalls:0, estimatedCostUsd:null }]);
  expect(JSON.stringify(report)).not.toContain(traceId);
});
it("captura indisponível não é zero tentativas nem zero timeouts", () => {
  const report = replay(project(null));
  expect(report.baseline.segments[0]).toMatchObject({
    capabilityUsageObservedRuns:0, capabilityUsageUnavailableRuns:1, external:null,
  });
});
