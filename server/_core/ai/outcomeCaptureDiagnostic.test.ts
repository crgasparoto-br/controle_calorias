import { expect, it } from "vitest";
import { emitAiInferenceEvents, withAiInferenceAttemptCapture, type AiInferenceEvent, type AiCapabilityAttemptMetric } from "./observability";

import { summarizeMixedShadowOutcomeFixture, summarizeShadowAttemptOutcomes as summarize } from "../../modules/foodIntelligenceV2/shadowAttemptOutcome.test.support";

const primary = {
  capability: "MEAL_TEXT", attemptIndex: 1, callRole: "primary", latencyMs: 100,
  estimatedCostUsd: null, correlation: { request: "DO_NOT_PUBLISH" },
} as unknown as AiInferenceEvent;
const retry = { ...primary, attemptIndex: 2, callRole: "retry", latencyMs: 25, outcome: "success" } as const;

async function capture(events: readonly AiInferenceEvent[], includeOutcomeClass?: boolean) {
  const record: (readonly AiCapabilityAttemptMetric[] | null)[] = [];
  const result = await withAiInferenceAttemptCapture(async () => {
    await Promise.resolve();
    await emitAiInferenceEvents(events, null);
    return "v1-unchanged";
  }, attempts => record.push(attempts), includeOutcomeClass === undefined ? undefined : { includeOutcomeClass });
  return { result, record };
}

it("preserves the legacy projection and isolates opt-in to this request", async () => {
  const events = [{ ...primary, outcome: "timeout" as const }, retry];
  const [legacy, enabled, disabled] = await Promise.all([capture(events), capture(events, true), capture(events, false)]);
  expect(legacy).toEqual(disabled);
  expect(legacy.result).toBe("v1-unchanged");
  expect(enabled.result).toBe(legacy.result);
  expect(legacy.record[0]).toEqual([
    { capability: "MEAL_TEXT", callRole: "primary", latencyMs: 100, estimatedCostUsd: null },
    { capability: "MEAL_TEXT", callRole: "retry", latencyMs: 25, estimatedCostUsd: null },
  ]);
  expect(enabled.record[0]?.map(({ outcomeClass }) => outcomeClass)).toEqual(["timeout", "other"]);
});

it("distinguishes timeout, external error, and unknown without raw fields", async () => {
  const captureResult = await capture([
    { ...primary, outcome: "timeout" },
    { ...primary, outcome: "external_error" },
    { ...primary, outcome: "DO_NOT_PUBLISH" as AiInferenceEvent["outcome"] },
    { ...primary, outcome: "rate_limit" },
    retry,
  ], true);
  expect(captureResult.record[0]?.map(x => x.outcomeClass)).toEqual(["timeout", "external_error", null, "other", "other"]);
  expect(JSON.stringify(captureResult)).not.toMatch(/DO_NOT_PUBLISH|correlation/);
});

it("keeps empty, pre-provider rejection and overflowing capture unavailable", async () => {
  const rejected = { ...primary, attemptIndex: 0, outcome: "invalid_configuration" as const };
  const attempts = [
    await capture([], true), await capture([rejected], true),
    await capture(Array.from({ length: 257 }, () => ({ ...primary, outcome: "timeout" as const })), true),
  ];
  for (const attempt of attempts) expect(attempt.record).toEqual([null]);
});

it("keeps identical latency/retry totals but reports different observed outcomes", async () => {
  const [timed, failed, legacy] = await Promise.all([
    capture([{ ...primary, outcome: "timeout" }, retry], true),
    capture([{ ...primary, outcome: "external_error" }, retry], true),
    capture([{ ...primary, outcome: "timeout" }, retry]),
  ]);
  expect(summarize(timed.record[0])).toEqual({
    schemaVersion: 1, kind: "available", strata: [
      { capability: "MEAL_TEXT", attempts: 2, classifiedAttempts: 2, counts: { timeout: 1, external_error: 0, other: 1 } },
    ],
  });
  expect(summarize(failed.record[0]).strata?.[0].counts).toEqual({ timeout: 0, external_error: 1, other: 1 });
  expect(summarize(legacy.record[0]).strata?.[0]).toMatchObject({ attempts: 2, classifiedAttempts: 0, counts: null });
});

it("does not convert an unknown outcome to zero even alongside a known attempt", async () => {
  const x = await capture([{ ...primary, outcome: "DO_NOT_PUBLISH" as AiInferenceEvent["outcome"] }, retry], true);
  expect(summarize(x.record[0]).strata?.[0]).toMatchObject({ attempts: 2, classifiedAttempts: 1, counts: null });
  expect(summarize(null)).toEqual({ schemaVersion: 1, kind: "unavailable", strata: null });
});

it("stratifies by allowlisted capability only and never emits payload details", async () => {
  const x = await capture([{ ...primary, capability: "NUTRITION_SEARCH", outcome: "timeout" }, retry], true);
  const result = summarize(x.record[0]);
  expect(result.strata?.find(r => r.capability === "NUTRITION_SEARCH")?.counts?.timeout).toBe(1);
  expect(result.strata?.find(r => r.capability === "MEAL_TEXT")?.counts?.timeout).toBe(0);
  expect(JSON.stringify(result)).not.toMatch(/DO_NOT_PUBLISH|latencyMs|estimatedCost|correlation/);
  const invalid = { ...x.record[0]![0], capability: "DO_NOT_PUBLISH" as AiCapabilityAttemptMetric["capability"] };
  expect(summarize([invalid])).toEqual({ schemaVersion: 1, kind: "unavailable", strata: null });
});

it("keeps historical attempts, unavailable capture and final V1 on separate denominators", async () => {
  const raw = await Promise.all([
    capture([{ ...primary, outcome: "timeout" }, retry], true),
    capture([{ ...primary, outcome: "external_error" }], true),
    capture([{ ...primary, outcome: "timeout" }]),
    capture([], true),
  ]);
  const frames = raw.map(({ result, record }) => ({
    capture: record[0], finalV1: result === "v1-unchanged" ? "success" as const : null,
  }));
  const mixed = summarizeMixedShadowOutcomeFixture(frames);
  expect(mixed).toEqual({
    schemaVersion: 1, kind: "synthetic-outcome-coverage",
    captureUnavailableRequests: 1, capturedAttempts: 4, classifiedAttempts: 3, observedTimeouts: 1,
    completeRequests: 2, timeoutAffectedCompleteRequests: 1,
    observedFinals: 4, failedFinals: 0,
  });
  expect(summarizeMixedShadowOutcomeFixture([...frames].reverse())).toEqual(mixed);
  expect(summarizeMixedShadowOutcomeFixture([frames[2], frames[3]])).toMatchObject({
    captureUnavailableRequests: 1, capturedAttempts: 1, classifiedAttempts: 0, observedTimeouts: null,
    completeRequests: 0, timeoutAffectedCompleteRequests: null, observedFinals: 2, failedFinals: 0,
  });
});
