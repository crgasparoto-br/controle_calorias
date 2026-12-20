import { z } from "zod";
import type { FoodShadowEvent } from "./shadowComparison";
import { replaySanitizedFoodShadowEvents } from "./shadowBaselineReplay";
import { sanitizedFoodShadowEventSchema } from "./shadowEventValidation";
import { MAX_SHADOW_REPLAY_EVENTS } from "./shadowPairing";

const eligibleSchema = sanitizedFoodShadowEventSchema.pick({
  traceId: true, modality: true, entrypoint: true, scenarioClass: true,
}).strict();
const eventIdentity = sanitizedFoodShadowEventSchema.pick({ traceId: true }).passthrough();
const clock = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const inputSchema = z.object({
  eligible: z.array(eligibleSchema).max(MAX_SHADOW_REPLAY_EVENTS),
  arrivals: z.array(z.object({ observedAt: clock, event: z.unknown() }).strict()).max(MAX_SHADOW_REPLAY_EVENTS),
  cutoff: clock,
  eligibleThrough: clock.nullable(),
  observedThrough: clock.nullable(),
}).strict();

export type EligibleShadowAttempt = z.infer<typeof eligibleSchema>;
type Counts = { eligible: number; observed: number; compared: number };
const counts = (): Counts => ({ eligible: 0, observed: 0, compared: 0 });
const segment = (x: EligibleShadowAttempt) => [x.modality, x.entrypoint, x.scenarioClass].join(":");

/**
 * Inactive diagnostic. The caller supplies the eligible roster as of the
 * cutoff and the two independent source watermarks; these are not verified
 * attestations. Never use this as Gate A, an SLO or rollout authorization.
 */
export function diagnoseShadowCoverageAt(raw: unknown) {
  const parsed = inputSchema.safeParse(raw);
  if (!parsed.success) throw new TypeError("invalid-shadow-coverage-input");
  const { eligible, arrivals, cutoff, eligibleThrough, observedThrough } = parsed.data;
  const eligibilityComplete = eligibleThrough !== null && eligibleThrough >= cutoff;
  const observationsComplete = observedThrough !== null && observedThrough >= cutoff;
  const events = arrivals.filter(row => row.observedAt <= cutoff).map(row => row.event);
  const seen = new Set<string>();
  for (const event of events) {
    const identity = eventIdentity.safeParse(event);
    if (!identity.success) throw new TypeError("invalid-sanitized-shadow-events");
    const id = identity.data.traceId.toLowerCase();
    if (seen.has(id)) throw new TypeError("duplicate-shadow-trace-id");
    seen.add(id);
  }
  const baseline = events.length
    ? replaySanitizedFoodShadowEvents({
        schemaVersion: 1, kind: "food-v2-sanitized-shadow-events", events,
      }).baseline
    : null;
  const context = { baseline, eligibilityComplete, observationsComplete,
    sampleProvenanceVerified: false as const, gateAApproved: false as const };
  if (!eligibilityComplete) {
    return { ...context, status: "denominator-unknown" as const, counts: null, unobservedAtCutoff: null };
  }
  const byId = new Map<string, string>();
  const bySegment = new Map<string, Counts>();
  for (const row of eligible) {
    const id = row.traceId.toLowerCase();
    if (byId.has(id)) throw new TypeError("duplicate-eligible-attempt");
    const key = segment(row);
    byId.set(id, key);
    const group = bySegment.get(key) ?? counts();
    group.eligible++;
    bySegment.set(key, group);
  }
  // Every visible event has already passed the replay's strict event schema.
  for (const event of events as FoodShadowEvent[]) {
    const id = event.traceId.toLowerCase();
    const key = segment(event);
    const group = bySegment.get(key);
    if (!group || byId.get(id) !== key) throw new TypeError("shadow-event-outside-ledger");
    group.observed++;
    if (event.run === "compared") group.compared++;
  }
  const joined = Object.fromEntries([...bySegment].sort(([a], [b]) => a.localeCompare(b)));
  const total = Object.values(joined).reduce((sum, row) => ({
    eligible: sum.eligible + row.eligible,
    observed: sum.observed + row.observed,
    compared: sum.compared + row.compared,
  }), counts());
  return { ...context, status: "diagnostic-only" as const,
    counts: { total, bySegment: joined },
    unobservedAtCutoff: observationsComplete ? total.eligible - total.observed : null };
}
