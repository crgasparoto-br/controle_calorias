import { AI_CAPABILITIES, type AiCapabilityId } from "../../_core/ai/capabilities";
import type { AiCapabilityAttemptMetric } from "../../_core/ai/observability";

type Classification = "timeout" | "external_error" | "other";
type Stratum = {
  capability: AiCapabilityId;
  attempts: number;
  classifiedAttempts: number;
  counts: Record<Classification, number> | null;
};

/** Test-only diagnostic over one optional request capture; not a v1 replay input. */
export function summarizeShadowAttemptOutcomes(capture: readonly AiCapabilityAttemptMetric[] | null) {
  const unavailable = { schemaVersion: 1 as const, kind: "unavailable" as const, strata: null };
  if (capture === null || capture.length === 0) return unavailable;
  const byCapability = new Map<AiCapabilityId, {
    attempts: number; classifiedAttempts: number; counts: Record<Classification, number>;
  }>();
  for (const row of capture) {
    if (!AI_CAPABILITIES.includes(row.capability)) return unavailable;
    const counts = byCapability.get(row.capability) ?? {
      attempts: 0, classifiedAttempts: 0, counts: { timeout: 0, external_error: 0, other: 0 },
    };
    counts.attempts++;
    const kind = row.outcomeClass;
    if (kind === "timeout" || kind === "external_error" || kind === "other") {
      counts.classifiedAttempts++;
      counts.counts[kind]++;
    }
    byCapability.set(row.capability, counts);
  }
  const strata: Stratum[] = AI_CAPABILITIES.flatMap(capability => {
    const value = byCapability.get(capability);
    return value ? [{
      capability,
      attempts: value.attempts,
      classifiedAttempts: value.classifiedAttempts,
      counts: value.classifiedAttempts === value.attempts ? value.counts : null,
    }] : [];
  });
  return { schemaVersion: 1 as const, kind: "available" as const, strata };
}

/** Offline oracle: attempt, whole-request and final-result populations are distinct. */
export function summarizeMixedShadowOutcomeFixture(requests: readonly {
  capture: readonly AiCapabilityAttemptMetric[] | null;
  finalV1: "success" | "failed" | null;
}[]) {
  let capturedAttempts = 0, classifiedAttempts = 0, timeouts = 0;
  let completeRequests = 0, timeoutAffectedCompleteRequests = 0, captureUnavailableRequests = 0;
  let observedFinals = 0, failedFinals = 0;
  for (const request of requests) {
    if (request.finalV1 === "success" || request.finalV1 === "failed") {
      observedFinals++;
      if (request.finalV1 === "failed") failedFinals++;
    }
    if (!request.capture?.length || request.capture.some(row => !AI_CAPABILITIES.includes(row.capability))) {
      captureUnavailableRequests++;
      continue;
    }
    capturedAttempts += request.capture.length;
    let complete = true, hasTimeout = false;
    for (const row of request.capture) {
      const kind = row.outcomeClass;
      if (kind !== "timeout" && kind !== "external_error" && kind !== "other") {
        complete = false;
      } else {
        classifiedAttempts++;
        if (kind === "timeout") { timeouts++; hasTimeout = true; }
      }
    }
    if (complete) {
      completeRequests++;
      if (hasTimeout) timeoutAffectedCompleteRequests++;
    }
  }
  return {
    schemaVersion: 1 as const, kind: "synthetic-outcome-coverage" as const,
    captureUnavailableRequests, capturedAttempts, classifiedAttempts,
    observedTimeouts: classifiedAttempts === 0 ? null : timeouts,
    completeRequests, timeoutAffectedCompleteRequests: completeRequests === 0 ? null : timeoutAffectedCompleteRequests,
    observedFinals, failedFinals: observedFinals === 0 ? null : failedFinals,
  };
}
