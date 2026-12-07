import { describe, expect, it } from "vitest";
import {
  buildFoodObservationFixture,
  buildFoodResolutionDecisionFixture,
  buildV1HistoricalSnapshotFixture,
} from "./fixtures";
import { replaySanitizedFoodShadowEvents } from "./shadowBaselineReplay";
import { buildFoodShadowEvent, type FoodShadowEvent } from "./shadowComparison";

type EligibleAttempt = Pick<FoodShadowEvent, "traceId" | "modality" | "entrypoint" | "scenarioClass">;
type Counts = { eligible: number; observed: number; compared: number };
const segment = (x: EligibleAttempt) => [x.modality, x.entrypoint, x.scenarioClass].join(":");
const counts = (): Counts => ({ eligible: 0, observed: 0, compared: 0 });

// #1311: test-only, synthetic transport coverage. This is not the Gate A
// measure of real consumption mapped to canonical foods (§8.12/§25 item 23).
// The externally prepared fixture declares attempts BEFORE observing delivery.
function reconcileFixture(ledger: readonly EligibleAttempt[] | null, events: FoodShadowEvent[]) {
  const baseline = events.length
    ? replaySanitizedFoodShadowEvents({
        schemaVersion: 1, kind: "food-v2-sanitized-shadow-events", events,
      }).baseline
    : null;
  if (ledger === null) {
    return { status: "denominator-unknown", counts: null, baseline };
  }
  const byId = new Map(ledger.map(row => [row.traceId, segment(row)]));
  if (byId.size !== ledger.length) throw new TypeError("duplicate-synthetic-attempt");
  const segments = new Map<string, Counts>();
  for (const row of ledger) {
    const key = segment(row);
    const group = segments.get(key) ?? counts();
    group.eligible++;
    segments.set(key, group);
  }
  for (const event of events) {
    const group = segments.get(segment(event));
    if (!group || byId.get(event.traceId) !== segment(event)) {
      throw new TypeError("synthetic-event-outside-ledger");
    }
    group.observed++;
    if (event.run === "compared") group.compared++;
  }
  const joined = Object.fromEntries([...segments].sort(([a], [b]) => a.localeCompare(b)));
  const total = Object.values(joined).reduce((sum, row) => ({
    eligible: sum.eligible + row.eligible,
    observed: sum.observed + row.observed,
    compared: sum.compared + row.compared,
  }), counts());
  return { status: "fixture-only", counts: { total, bySegment: joined }, baseline };
}

function attempt(index: number, modality: EligibleAttempt["modality"] = "text"): EligibleAttempt {
  return {
    traceId: `b4e590ab-35bd-44cd-932a-${String(index).padStart(12, "0")}`,
    modality, entrypoint: "web", scenarioClass: "generic",
  };
}

function emit(row: EligibleAttempt, failed = false): FoodShadowEvent {
  return buildFoodShadowEvent({
    ...row,
    v1: buildV1HistoricalSnapshotFixture(),
    v1Failure: null,
    v2: failed ? null : [buildFoodResolutionDecisionFixture()],
    observations: failed ? [] : [buildFoodObservationFixture()],
    failure: failed ? "evidence_unavailable" : "none",
    timings: { v1Ms: 10, languageMs: failed ? 0 : 2, resolverMs: failed ? 0 : 3, totalMs: 20 },
  });
}

describe("#1311: synthetic eligible attempts are not the events received", () => {
  it("exposes a poorly covered stratum despite a high aggregate in replay", () => {
    const ledger = Array.from({ length: 100 }, (_, i) => attempt(i + 1, i >= 94 ? "image" : "text"));
    const delivered = ledger.slice(0, 95).map(row => emit(row));
    const report = reconcileFixture(ledger, delivered);
    expect(report.counts).toEqual({
      total: { eligible: 100, observed: 95, compared: 95 },
      bySegment: {
        "image:web:generic": { eligible: 6, observed: 1, compared: 1 },
        "text:web:generic": { eligible: 94, observed: 94, compared: 94 },
      },
    });
    expect(report.baseline).toMatchObject({ totalRuns: 95, rolloutEligible: false, verifiedAccuracy: null });
    expect(JSON.stringify(report)).not.toContain(ledger[0].traceId);
  });

  it("distinguishes an absent denominator from a known missing emission", () => {
    const text = attempt(1);
    const image = attempt(2, "image");
    expect(reconcileFixture(null, [emit(text)])).toMatchObject({
      status: "denominator-unknown", counts: null, baseline: { totalRuns: 1 },
    });
    expect(reconcileFixture([text, image], [emit(text)]).counts?.bySegment["image:web:generic"])
      .toEqual({ eligible: 1, observed: 0, compared: 0 });
  });

  it("counts a failed emission as observed, not a completed comparison", () => {
    const image = attempt(1, "image");
    expect(reconcileFixture([image], [emit(image, true)]).counts?.total)
      .toEqual({ eligible: 1, observed: 1, compared: 0 });
  });

  it("rejects duplicate attempts, duplicate events and unknown or changed segment IDs", () => {
    const text = attempt(1);
    const delivered = emit(text);
    expect(() => reconcileFixture([text, text], [delivered])).toThrow(/duplicate-synthetic-attempt/);
    expect(() => reconcileFixture([text], [delivered, delivered])).toThrow(/duplicate-shadow-trace-id/);
    expect(() => reconcileFixture([text], [emit(attempt(2))])).toThrow(/outside-ledger/);
    expect(() => reconcileFixture([text], [emit({ ...text, modality: "image" })])).toThrow(/outside-ledger/);
  });
});
