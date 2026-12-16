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

describe("#1311: percentiles are conditional on captured stage samples", () => {
  it("retains eligible, emitted and measured counts even at identical p95", () => {
    const ledger = Array.from({ length: 20 }, (_, i) => attempt(i + 1, i < 10 ? "text" : "image"));
    const text = ledger.slice(0, 10).map(row => emit(row));
    const image = ledger.slice(10, 18).map((row, i) => emit(row, i !== 0));
    const report = reconcileFixture(ledger, [...text, ...image]);
    const textSegment = report.baseline?.segments.find(row => row.modality === "text");
    const imageSegment = report.baseline?.segments.find(row => row.modality === "image");
    expect(textSegment).toMatchObject({ languageLatencyP95Ms: 2, resolverLatencyP95Ms: 3,
      languageLatencySamples: 10, resolverLatencySamples: 10, runs: 10 });
    expect(imageSegment).toMatchObject({ languageLatencyP95Ms: 2, resolverLatencyP95Ms: 3,
      languageLatencySamples: 1, resolverLatencySamples: 1, runs: 8, failed: 7 });
    expect(report.counts?.bySegment).toEqual({
      "image:web:generic": { eligible: 10, observed: 8, compared: 1 },
      "text:web:generic": { eligible: 10, observed: 10, compared: 10 },
    });
    expect(report.baseline).toMatchObject({ rolloutEligible: false, verifiedAccuracy: null });
    for (const row of ledger) expect(JSON.stringify(report)).not.toContain(row.traceId);
  });

  it("does not convert an unmeasured stage into a zero percentile", () => {
    const ledger = Array.from({ length: 10 }, (_, i) => attempt(i + 1));
    const report = reconcileFixture(ledger, ledger.slice(0, 8).map(row => emit(row, true)));
    expect(report.counts?.total).toEqual({ eligible: 10, observed: 8, compared: 0 });
    expect(report.baseline?.segments[0]).toMatchObject({
      languageLatencySamples: 0, languageLatencyP95Ms: null,
      resolverLatencySamples: 0, resolverLatencyP95Ms: null,
    });
  });

  it("retains observed timing while leaving an unknown eligible denominator unknown", () => {
    const report = reconcileFixture(null, [emit(attempt(1))]);
    expect(report).toMatchObject({ status: "denominator-unknown", counts: null });
    expect(report.baseline?.segments[0]).toMatchObject({
      languageLatencySamples: 1, languageLatencyP95Ms: 2,
      resolverLatencySamples: 1, resolverLatencyP95Ms: 3,
    });
  });
});

describe("#1311: tempo de chegada no replay sintético", () => {
  type Arrival = { observedAt: number; event: FoodShadowEvent };

  function viewAt(
    ledger: EligibleAttempt[],
    arrivals: Arrival[],
    cutoff: number,
    eligibleThrough: number | null,
    observedThrough: number | null
  ) {
    // Two independent fixture attestations, not a wait window or a rule for
    // production. An event's timestamp is not proof of a complete source.
    const complete = (through: number | null) =>
      through !== null && through >= cutoff;
    const visible = arrivals
      .filter(row => row.observedAt <= cutoff)
      .map(row => row.event);
    const replay = reconcileFixture(complete(eligibleThrough) ? ledger : null, visible);
    return {
      ...replay,
      unobservedAtCutoff:
        complete(eligibleThrough) && complete(observedThrough) && replay.counts
          ? replay.counts.total.eligible - replay.counts.total.observed
          : null,
    };
  }

  it.each([
    [100, null],
    [100, 99],
    [null, 100],
    [99, 100],
  ])("não afirma ausência com fonte incompleta (%s, %s)", (eligible, observation) => {
    const ledger = [attempt(201), attempt(202, "image")];
    const report = viewAt(
      ledger, [{ observedAt: 99, event: emit(ledger[0]) }], 100, eligible, observation
    );
    expect(report.unobservedAtCutoff).toBeNull();
    expect(report.baseline).toMatchObject({ totalRuns: 1, rolloutEligible: false });
    if (eligible === null || eligible < 100) expect(report.counts).toBeNull();
  });

  it("distingue ausência até o corte e chegada tardia sem reescrever a leitura antiga", () => {
    const ledger = [attempt(203), attempt(204, "image")];
    const early = { observedAt: 100, event: emit(ledger[0]) };
    const late = { observedAt: 101, event: emit(ledger[1], true) };
    const frozen = viewAt(ledger, [early], 100, 100, 100);
    expect(frozen.unobservedAtCutoff).toBe(1);
    expect(frozen.counts?.total).toEqual({ eligible: 2, observed: 1, compared: 1 });
    expect(viewAt(ledger, [early, late], 100, 100, 100)).toEqual(frozen);
    const later = viewAt(ledger, [early, late], 101, 101, 101);
    expect(later.unobservedAtCutoff).toBe(0);
    expect(later.counts?.total).toEqual({ eligible: 2, observed: 2, compared: 1 });
    expect(later.baseline).toMatchObject({ totalRuns: 2, rolloutEligible: false });
  });
});
