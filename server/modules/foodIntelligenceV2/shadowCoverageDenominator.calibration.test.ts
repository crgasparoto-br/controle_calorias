import { describe, expect, it } from "vitest";
import {
  buildFoodObservationFixture,
  buildFoodResolutionDecisionFixture,
  buildV1HistoricalSnapshotFixture,
} from "./fixtures";
import { buildFoodShadowEvent, type FoodShadowEvent } from "./shadowComparison";

import { diagnoseShadowCoverageAt, type EligibleShadowAttempt as EligibleAttempt } from "./shadowCoverageDiagnostic.preview";

function reconcileFixture(ledger: readonly EligibleAttempt[] | null, events: FoodShadowEvent[]) {
  return diagnoseShadowCoverageAt({
    eligible: ledger ?? [], arrivals: events.map(event => ({ observedAt: 0, event })),
    cutoff: 0, eligibleThrough: ledger === null ? null : 0, observedThrough: 0,
  });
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

  it.each([true, false])("rejects case aliases of a visible event with eligibility known=%s", known => {
    const row = attempt(1);
    const original = emit(row);
    const sameAttempt = { ...original, traceId: original.traceId.toUpperCase() };
    const input = {
      cutoff: 100, eligible: [row], eligibleThrough: known ? 100 : null, observedThrough: 100,
      arrivals: [{ observedAt: 100, event: original }, { observedAt: 101, event: sameAttempt }],
    };
    expect(diagnoseShadowCoverageAt(input).baseline?.totalRuns).toBe(1);
    expect(() => diagnoseShadowCoverageAt({ ...input, cutoff: 101 }))
      .toThrow(/duplicate-shadow-trace-id/);
  });

  it("rejects duplicate attempts, duplicate events and unknown or changed segment IDs", () => {
    const text = attempt(1);
    const delivered = emit(text);
    expect(() => reconcileFixture([text, { ...text, traceId: text.traceId.toUpperCase() }], [delivered]))
      .toThrow(/duplicate-eligible-attempt/);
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
    return diagnoseShadowCoverageAt({ eligible: ledger, arrivals, cutoff, eligibleThrough, observedThrough });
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

  it("mantém o subtotal de chamadas observadas separado do custo de tentativas sem evento (#1311)", () => {
    const ledger = [attempt(205), attempt(206)];
    const priced = (row: EligibleAttempt, usd: number): FoodShadowEvent => ({
      ...emit(row),
      capabilityUsage: [{
        capability: "MEAL_TEXT", calls: 1, retries: 0, totalLatencyMs: 1,
        costMeasuredCalls: 1, estimatedCostUsd: usd,
      }],
    });
    const early = { observedAt: 100, event: priced(ledger[0], 0.01) };
    const lateWithNoCalls = { observedAt: 101, event: { ...emit(ledger[1]), capabilityUsage: [] } };
    const lateWithCost = { observedAt: 101, event: priced(ledger[1], 0.03) };
    const frozen = viewAt(ledger, [early, lateWithNoCalls], 100, 100, 100);
    expect(viewAt(ledger, [early, lateWithCost], 100, 100, 100)).toEqual(frozen);
    expect(frozen.counts?.total).toEqual({ eligible: 2, observed: 1, compared: 1 });
    expect(frozen.unobservedAtCutoff).toBe(1);
    expect(frozen.baseline?.segments[0]).toMatchObject({
      runs: 1, capabilityUsageObservedRuns: 1, capabilityUsageUnavailableRuns: 0,
      external: [{ calls: 1, costMeasuredCalls: 1, estimatedCostUsd: 0.01 }],
    });
    const laterNoCalls = viewAt(ledger, [early, lateWithNoCalls], 101, 101, 101);
    const laterWithCost = viewAt(ledger, [early, lateWithCost], 101, 101, 101);
    expect(laterNoCalls.unobservedAtCutoff).toBe(0);
    expect(laterWithCost.unobservedAtCutoff).toBe(0);
    expect(laterNoCalls.baseline?.segments[0].external?.[0]).toMatchObject({
      calls: 1, costMeasuredCalls: 1, estimatedCostUsd: 0.01,
    });
    expect(laterWithCost.baseline?.segments[0].external?.[0]).toMatchObject({
      calls: 2, costMeasuredCalls: 2, estimatedCostUsd: 0.04,
    });
  });

  type RollbackDisposition = {
    observedAt: number;
    traceId: string;
    outcome: "stopped-before-comparison" | "completed-with-event";
  };

  type TaskIdentity = { traceId: string; taskId: string; generation: string };
  type ConfirmedDisposition = "drained-confirmed" | "cancelled-confirmed";
  type InFlightFixture = {
    stoppedAt: number;
    admission: TaskIdentity & { admittedAt: number };
    activeAtCut?: TaskIdentity & { observedAt: number };
    confirmationsThrough: number | null;
    confirmations: (TaskIdentity & { observedAt: number; terminalAt: number; outcome: ConfirmedDisposition })[];
    // Fixture provenance is attached to the exact arrival passed to replay.
    // The event's terminal time is not its replay arrival time.
    eventBindings: (TaskIdentity & { arrival: Arrival; terminalAt: number })[];
  };

  function explainRollbackAt(
    ledger: EligibleAttempt[],
    arrivals: Arrival[],
    dispositions: RollbackDisposition[],
    cutoff: number,
    eligibleThrough: number | null,
    observedThrough: number | null,
    dispositionsThrough: number | null,
    inFlight?: InFlightFixture,
  ) {
    const replay = viewAt(ledger, arrivals, cutoff, eligibleThrough, observedThrough);
    let inFlightDisposition: ConfirmedDisposition | "indeterminate" | null =
      inFlight ? "indeterminate" : null;
    const ids = new Set(ledger.map(row => row.traceId.toLowerCase()));
    const visible = new Set(arrivals.filter(row => row.observedAt <= cutoff).map(row => row.event.traceId.toLowerCase()));
    if (inFlight && replay.unobservedAtCutoff !== null) {
      // These are fixture inputs, not authenticated host or sink signals.
      // The receipt feed's watermark cannot be inferred from the older
      // stopped-before-comparison disposition feed.
      const { admission, stoppedAt, activeAtCut, confirmationsThrough, confirmations, eventBindings } = inFlight;
      const traceId = admission.traceId.toLowerCase();
      const sameTask = (row: TaskIdentity) => row.traceId.toLowerCase() === traceId &&
        row.taskId === admission.taskId && row.generation === admission.generation;
      if (ids.has(traceId) && admission.admittedAt < stoppedAt && stoppedAt <= cutoff &&
          activeAtCut?.observedAt === stoppedAt && sameTask(activeAtCut) &&
          confirmationsThrough !== null && confirmationsThrough >= cutoff) {
        // Determine uniqueness over all visible receipts for the task before
        // any terminal-time validation can hide a contradiction.
        const matched = confirmations.filter(row => row.observedAt <= cutoff && sameTask(row));
        const [receipt] = matched;
        if (matched.length === 1 && receipt.terminalAt > stoppedAt && receipt.terminalAt <= receipt.observedAt) {
          const linked = eventBindings.filter(row => arrivals.includes(row.arrival) &&
            row.arrival.event.traceId.toLowerCase() === traceId && row.arrival.observedAt <= cutoff);
          const [binding] = linked;
          const corroboratedDrain = linked.length === 1 && sameTask(binding) &&
            binding.terminalAt === receipt.terminalAt && binding.terminalAt <= binding.arrival.observedAt &&
            binding.arrival.observedAt <= receipt.observedAt;
          if (receipt.outcome === "drained-confirmed" ? corroboratedDrain : !visible.has(traceId)) {
            inFlightDisposition = receipt.outcome;
          }
        }
      }
    }

    if (replay.unobservedAtCutoff === null ||
        dispositionsThrough === null || dispositionsThrough < cutoff) {
      return { replay, stoppedBeforeComparison: null, unexplained: null, inFlightDisposition };
    }
    const seen = new Set<string>();
    let stoppedBeforeComparison = 0;
    for (const row of dispositions.filter(row => row.observedAt <= cutoff)) {
      const traceId = row.traceId.toLowerCase();
      if (!ids.has(traceId) || seen.has(traceId) ||
          (row.outcome === "completed-with-event") !== visible.has(traceId)) {
        throw new TypeError("inconsistent-synthetic-rollback-disposition");
      }
      seen.add(traceId);
      if (row.outcome === "stopped-before-comparison") stoppedBeforeComparison++;
    }
    return { replay, stoppedBeforeComparison, unexplained: replay.unobservedAtCutoff - stoppedBeforeComparison,
      inFlightDisposition };
  }

  it("explains a late rollback disposition without changing the coverage denominator", () => {
    const eligible = [attempt(301), attempt(302, "image")];
    const arrives = [{ observedAt: 99, event: emit(eligible[0]) }];
    const stops = [{ observedAt: 101, traceId: eligible[1].traceId, outcome: "stopped-before-comparison" as const }];
    const early = explainRollbackAt(eligible, arrives, [], 100, 100, 100, 99);
    expect(explainRollbackAt(eligible, arrives, stops, 100, 100, 100, 99)).toEqual(early);
    const later = explainRollbackAt(eligible, arrives, stops, 101, 101, 101, 101);
    expect(later.replay.counts?.total).toEqual({ eligible: 2, observed: 1, compared: 1 });
    expect(later.replay.baseline).toEqual(early.replay.baseline);
    expect(early.stoppedBeforeComparison).toBeNull();
    expect(later).toMatchObject({ stoppedBeforeComparison: 1, unexplained: 0 });
  });

  it("retains an existing event when a task completed in flight", () => {
    const row = attempt(303, "image");
    const original = emit(row);
    const arrivals = [{ observedAt: 100, event: original }];
    const disposition = [{ observedAt: 100, traceId: row.traceId, outcome: "completed-with-event" as const }];
    const result = explainRollbackAt([row], arrivals, disposition, 100, 100, 100, 100);
    expect(result.replay.counts?.total).toEqual({ eligible: 1, observed: 1, compared: 1 });
    expect(result.replay.baseline).toEqual(viewAt([row], arrivals, 100, 100, 100).baseline);
    expect(result).toMatchObject({ stoppedBeforeComparison: 0, unexplained: 0 });
  });

  it("separates confirmed drain, confirmed cancellation and missing in-flight disposition from the replay", () => {
    const row = attempt(307);
    const unaffected = attempt(308);
    const ledger = [row, unaffected];
    const existing = [{ observedAt: 97, event: emit(unaffected) }];
    const terminal = { observedAt: 101, event: emit(row) };
    const completed = [...existing, terminal];
    const admission = { traceId: row.traceId, taskId: "synthetic-task", generation: "before-cutover", admittedAt: 98 };
    const activeAtCut = { ...admission, observedAt: 100 };
    const eventBinding = { ...admission, arrival: terminal, terminalAt: 101 };
    const matching = {
      traceId: row.traceId.toUpperCase(), taskId: "synthetic-task", generation: "before-cutover",
      observedAt: 102, terminalAt: 101,
    };
    const drained = { ...matching, outcome: "drained-confirmed" as const };
    const cancelled = { ...matching, outcome: "cancelled-confirmed" as const };
    const run = (
      arrivals: Arrival[], confirmations: InFlightFixture["confirmations"],
      fixture: Partial<InFlightFixture> = {}, dispositionsThrough: number | null = 103,
    ) => explainRollbackAt(ledger, arrivals, [], 103, 103, 103, dispositionsThrough, {
      stoppedAt: 100, admission, activeAtCut, confirmations, confirmationsThrough: 103,
      eventBindings: [eventBinding], ...fixture,
    });

    const positiveCases: [Arrival[], InFlightFixture["confirmations"], ConfirmedDisposition][] = [
      [completed, [drained], "drained-confirmed"],
      [existing, [cancelled], "cancelled-confirmed"],
    ];
    for (const [arrivals, confirmations, expected] of positiveCases) {
      const report = run(arrivals, confirmations);
      expect(report.inFlightDisposition).toBe(expected);
      expect(report.replay).toEqual(viewAt(ledger, arrivals, 103, 103, 103));
      expect(report.stoppedBeforeComparison).toBe(0);
      expect(JSON.stringify(report)).not.toContain(admission.taskId);
      expect(JSON.stringify(report)).not.toContain(admission.generation);
    }

    for (const unproved of [
      [],
      [{ ...cancelled, taskId: "different-task" }],
      [{ ...cancelled, generation: "after-cutover" }],
      [{ ...cancelled, traceId: unaffected.traceId }],
      [{ ...cancelled, terminalAt: 99 }],
      [{ ...cancelled, observedAt: 99 }],
      [{ ...cancelled, observedAt: 104 }],
      [cancelled, cancelled],
      [cancelled, drained],
      [drained], // a drain receipt without the corresponding replay event
    ]) {
      const report = run(existing, unproved);
      expect(report.inFlightDisposition).toBe("indeterminate");
      expect(report.replay).toEqual(viewAt(ledger, existing, 103, 103, 103));
    }
    expect(run(completed, []).inFlightDisposition).toBe("indeterminate");
    expect(run(completed, [cancelled]).inFlightDisposition).toBe("indeterminate");
    for (const observedAt of [96, 99, 100, 103]) {
      const arrival = { observedAt, event: emit(row) };
      expect(run([...existing, arrival], [drained], { eventBindings: [{ ...eventBinding, arrival }] })
        .inFlightDisposition).toBe("indeterminate");
    }
    for (const eventBindings of [
      [],
      [{ ...eventBinding, generation: "after-cutover" }],
      [{ ...eventBinding, taskId: "different-task" }],
      [{ ...eventBinding, traceId: unaffected.traceId }],
      [{ ...eventBinding, terminalAt: 99 }], // late arrival does not move terminal time past the cut
      [{ ...eventBinding, terminalAt: 102 }], // arrived before the claimed terminal event
      [{ ...eventBinding, arrival: { ...terminal } }], // not a binding of this replay's arrival
      [eventBinding, { ...eventBinding, generation: "after-cutover" }],
    ]) {
      const report = run(completed, [drained], { eventBindings });
      expect(report.inFlightDisposition).toBe("indeterminate");
      expect(report.replay).toEqual(viewAt(ledger, completed, 103, 103, 103));
    }
    for (const fixture of [
      { activeAtCut: undefined },
      { activeAtCut: { ...activeAtCut, observedAt: 99 } },
      { activeAtCut: { ...activeAtCut, generation: "after-cutover" } },
      { activeAtCut: { ...activeAtCut, taskId: "different-task" } },
      { confirmationsThrough: 102 },
      { confirmationsThrough: null },
      { admission: { ...admission, admittedAt: 100 } },
    ]) {
      expect(run(completed, [drained], fixture).inFlightDisposition).toBe("indeterminate");
      expect(run(existing, [cancelled], fixture).inFlightDisposition).toBe("indeterminate");
    }
    // A visible contradictory receipt must not disappear because its terminal time is invalid.
    const contradictory = { ...drained, terminalAt: 99 };
    for (const confirmations of [
      [cancelled, contradictory],
      [contradictory, cancelled],
      [cancelled, { ...drained, terminalAt: 103 }], // terminal time after its observation
    ]) {
      const report = run(existing, confirmations);
      expect(report.inFlightDisposition).toBe("indeterminate");
      expect(report.replay).toEqual(viewAt(ledger, existing, 103, 103, 103));
    }
    expect(run(existing, [cancelled, { ...contradictory, observedAt: 104 }]).inFlightDisposition)
      .toBe("cancelled-confirmed");
    expect(run(existing, [cancelled, { ...contradictory, generation: "after-cutover" }]).inFlightDisposition)
      .toBe("cancelled-confirmed");

    // Incomplete legacy dispositions do not occlude an independently complete receipt feed.
    const independent = run(completed, [drained], {}, 102);
    expect(independent.inFlightDisposition).toBe("drained-confirmed");
    expect(independent.stoppedBeforeComparison).toBeNull();
  });

  it("reconciles mixed-case UUIDs and rejects inconsistent rollback dispositions", () => {
    const row = attempt(306);
    const event = emit(row);
    const arrivals = [{ observedAt: 100, event: { ...event, traceId: event.traceId.toUpperCase() } }];
    const completed = { observedAt: 100, traceId: row.traceId, outcome: "completed-with-event" as const };
    expect(explainRollbackAt([row], arrivals, [completed], 100, 100, 100, 100))
      .toMatchObject({ stoppedBeforeComparison: 0, unexplained: 0 });
    const stopped = { ...completed, outcome: "stopped-before-comparison" as const };
    expect(() => explainRollbackAt([row], arrivals, [stopped], 100, 100, 100, 100))
      .toThrow(/inconsistent-synthetic/);
    const duplicate = { ...completed, traceId: completed.traceId.toUpperCase() };
    expect(() => explainRollbackAt([row], arrivals, [completed, duplicate], 100, 100, 100, 100))
      .toThrow(/inconsistent-synthetic/);
  });

  it("keeps incomplete sources unknown and rejects a disposition outside the known cut", () => {
    const row = attempt(304);
    const outside = { observedAt: 100, traceId: attempt(305).traceId, outcome: "stopped-before-comparison" as const };
    for (const [a, b, c] of [[null, 100, 100], [100, null, 100], [100, 100, null]]) {
      expect(explainRollbackAt([row], [], [], 100, a, b, c))
        .toMatchObject({ stoppedBeforeComparison: null, unexplained: null });
    }
    expect(() => explainRollbackAt([row], [], [outside], 100, 100, 100, 100)).toThrow(/inconsistent-synthetic/);
    const valid = { ...outside, traceId: row.traceId };
    expect(() => explainRollbackAt([row], [], [valid, valid], 100, 100, 100, 100)).toThrow(/inconsistent-synthetic/);
    const event = [{ observedAt: 100, event: emit(row) }];
    expect(() => explainRollbackAt([row], event, [valid], 100, 100, 100, 100)).toThrow(/inconsistent-synthetic/);
  });
});
