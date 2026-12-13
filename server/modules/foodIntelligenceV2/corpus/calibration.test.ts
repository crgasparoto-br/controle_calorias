import { describe, expect, it } from "vitest";
import { goldenFoodCorpus } from "./data";
import { segmentKeysOf, type CorpusReport } from "./harness";
import {
  calibrationPartitionMember, createCalibrationPartitionManifest, GOLDEN_CALIBRATION_PARTITIONS,
  verifyCalibrationPartitions,
} from "./calibrationPartition.test.support";
import {
  CALIBRATION_PARAMETERS, C3_PRE_REGISTERED_PARAMETER_DEFINITIONS, evaluateLockedHoldout, projectSplitEvidence,
  selectCalibrationCandidate, verifyCalibrationPlan,
  type CalibrationPlan, type CalibrationSegment, type CalibrationCaseFact, type SplitEvidence,
} from "./calibration.test.support";

const registeredAt = "2026-10-26T10:00:00.000Z";
const lockedAt = "2026-10-26T10:04:00.000Z";
const revisions = {
  code: "f2ce431146614751c7b6e850e66ff5556e350e89",
  knowledge: "knowledge-v1",
  lexicon: "lexicon-v1",
  model: "offline-model-v1",
  policy: "test-policy-baseline",
  resolver: "resolver-v2",
};
const parameterPlan = (): CalibrationPlan => ({
  id: "pre-registered-c3-1",
  parameter: "rounding:macros",
  scope: "macro=protein;unit=g",
  owner: "test-only-owner",
  reference: "test:independent-fixture-no-human-approval",
  corpusVersion: goldenFoodCorpus.corpusVersion,
  partitionManifest: GOLDEN_CALIBRATION_PARTITIONS,
  resolverId: "food-intelligence-v2-domain-resolver",
  preRegisteredAt: registeredAt,
  revisions,
  baseline: { id: "baseline", value: 0, policyRevision: "test-policy-baseline" },
  candidates: [
    { id: "candidate-a", value: 0.01, policyRevision: "test-policy-a" },
    { id: "candidate-b", value: 0.02, policyRevision: "test-policy-b" },
  ],
  selectionRule: "no_regression_then_max_correct_then_cost",
  maxExternalCalls: 0,
});

function fixtureSegments(facts: readonly CalibrationCaseFact[]): CalibrationSegment[] {
  const keys: Record<CalibrationSegment["dimension"], (fact: CalibrationCaseFact) => string[]> = {
    modality: fact => [fact.modality], brand: fact => [fact.brand], measure: fact => [fact.measure],
    decisionClass: fact => [fact.decisionClass], nonRecurrenceClass: fact => fact.nonRecurrenceClasses,
  };
  return (Object.keys(keys) as CalibrationSegment["dimension"][]).flatMap(dimension => {
    const labelsOf = keys[dimension];
    return [...new Set(facts.flatMap(labelsOf))].map(label => {
      const rows = facts.filter(fact => labelsOf(fact).includes(label));
      return {
        dimension, label, cases: rows.length,
        resolvableLabeled: rows.filter(fact => fact.decisionClass === "resolvable").length,
        matchedResolvable: rows.filter(fact => fact.decisionClass === "resolvable" && !fact.failed).length,
        failedCases: rows.filter(fact => fact.failed).length,
      };
    });
  }).sort((a, b) => a.dimension.localeCompare(b.dimension) || a.label.localeCompare(b.label));
}

const partitionDigest = verifyCalibrationPartitions(
  GOLDEN_CALIBRATION_PARTITIONS, goldenFoodCorpus.corpusVersion,
);

/** Simulated outcomes over authentic split membership; never calibration evidence.
 * `score=15` means zero synthetic failures; each step below it adds one. */
function evidence(
  candidateId: string, score = 12,
  split: SplitEvidence["split"] = "calibration", failureOffset = 0,
): SplitEvidence {
  const policies: Record<string, string> = {
    baseline: "test-policy-baseline", "candidate-a": "test-policy-a",
    "candidate-b": "test-policy-b",
  };
  const entries = goldenFoodCorpus.cases.filter(entry => entry.split === split)
    .sort((a, b) => a.caseId.localeCompare(b.caseId));
  const resolvable = entries.filter(entry => entry.decisionClass === "resolvable");
  const failures = new Set(resolvable.slice(failureOffset, failureOffset + 15 - score).map(entry => entry.caseId));
  const caseFacts: CalibrationCaseFact[] = entries.map(entry => {
    const { modality, brand, measure } = segmentKeysOf(entry);
    return {
      ...calibrationPartitionMember(entry),
      decisionClass: entry.decisionClass, nonRecurrenceClasses: [...entry.nonRecurrenceClasses],
      modality, brand, measure, failed: failures.has(entry.caseId),
    };
  });
  const failuresByClass: Record<string, number> = {};
  for (const fact of caseFacts.filter(row => row.failed)) {
    for (const label of ["decision:" + fact.decisionClass, ...fact.nonRecurrenceClasses.map(n => "nonrecurrence:" + n)]) {
      failuresByClass[label] = (failuresByClass[label] ?? 0) + 1;
    }
  }
  return {
    planId: "pre-registered-c3-1", candidateId,
    runId: split + ":" + candidateId,
    recordedAt: split === "holdout" ? "2026-10-26T10:05:00.000Z" : "2026-10-26T10:02:00.000Z",
    split, corpusVersion: goldenFoodCorpus.corpusVersion, partitionDigest,
    resolverId: "food-intelligence-v2-domain-resolver",
    revisions: { ...revisions, policy: policies[candidateId] },
    cases: entries.length, resolvableLabeled: resolvable.length,
    matchedResolvable: resolvable.length - failures.size,
    matchedCases: entries.length - failures.size, failedCases: failures.size,
    nonResolvableFailures: 0, abstentions: 0,
    totalCostUsd: 0.05, costSamples: entries.length,
    totalLatencyMs: 300, latencySamples: entries.length,
    failuresByClass, failedCaseIds: [...failures].sort(), caseFacts,
    segments: fixtureSegments(caseFacts), corpusGate: { status: "passed", blockReasons: [] },
    structuralViolations: [],
  };
}

describe("#1306 C3: pre-registration and offline calibration", () => {
  it("declares separate purpose and unit for each unresolved ADR parameter, no approved values", () => {
    const items = new Set(Object.values(CALIBRATION_PARAMETERS).map(item => item.item));
    expect([...items].sort((a, b) => a - b)).toEqual([2, 7, 8, 17, 19, 22, 30]);
    expect(CALIBRATION_PARAMETERS["materiality:profile-macros"].unit).toBe("g_per_100g");
    expect(CALIBRATION_PARAMETERS["rounding:macros"].unit).toBe("g");
    expect(CALIBRATION_PARAMETERS["search:semantic-similarity"].unit).toBe("similarity");
    expect(CALIBRATION_PARAMETERS["confidence:source-field"].unit).toBe("probability");
    verifyCalibrationPlan(parameterPlan());
    expect(Object.values(CALIBRATION_PARAMETERS).every(item => !("approved" in item))).toBe(true);
  });

  it("pre-registers concrete candidates and a selection criterion for every C3 parameter", () => {
    const parameters = Object.keys(CALIBRATION_PARAMETERS).sort() as Array<keyof typeof CALIBRATION_PARAMETERS>;
    expect(Object.keys(C3_PRE_REGISTERED_PARAMETER_DEFINITIONS).sort()).toEqual(parameters);
    for (const parameter of parameters) {
      const definition = C3_PRE_REGISTERED_PARAMETER_DEFINITIONS[parameter];
      expect(definition.candidates.length).toBeGreaterThan(0);
      expect(definition.selectionCriterion.trim().length).toBeGreaterThan(40);
      expect(definition.baseline.reference.trim()).not.toBe("");
      expect(new Set(definition.candidates.map(value => JSON.stringify(value))).size)
        .toBe(definition.candidates.length);
      for (const value of definition.candidates) {
        if (typeof value === "number") expect(Number.isFinite(value)).toBe(true);
        else expect(value.trim()).not.toBe("");
      }
    }
    expect(C3_PRE_REGISTERED_PARAMETER_DEFINITIONS["search:semantic-similarity"].baseline)
      .toMatchObject({ value: 0.82 });
    expect(C3_PRE_REGISTERED_PARAMETER_DEFINITIONS["rounding:energy"].candidates)
      .toEqual([0, 1e-12, 1e-9, 1e-6, 0.001, 0.01, 0.1]);
    expect(C3_PRE_REGISTERED_PARAMETER_DEFINITIONS["rounding:macros"].candidates)
      .toEqual([0, 1e-12, 1e-9, 1e-6, 0.0001, 0.001, 0.01, 0.1]);
    expect(C3_PRE_REGISTERED_PARAMETER_DEFINITIONS["materiality:profile-macros"].candidates)
      .not.toEqual(C3_PRE_REGISTERED_PARAMETER_DEFINITIONS["rounding:macros"].candidates);
  });

  it("rejects missing owner, generic scope, unpinned source and candidate duplicates", () => {
    const plan = parameterPlan();
    expect(() => verifyCalibrationPlan({ ...plan, owner: "" })).toThrow();
    expect(() => verifyCalibrationPlan({ ...plan, scope: "global" })).toThrow();
    expect(() => verifyCalibrationPlan({ ...plan, parameter: "confidence:source-field",
      scope: "source=verified-only" })).toThrow();
    expect(() => verifyCalibrationPlan({ ...plan, parameter: "materiality:profile-kcal",
      scope: "attribute=fat" })).toThrow();
    expect(() => verifyCalibrationPlan({ ...plan, revisions: { ...revisions, knowledge: "unset" } })).toThrow();
    expect(() => verifyCalibrationPlan({ ...plan, candidates: [plan.baseline] })).toThrow();
    expect(() => verifyCalibrationPlan({ ...plan, candidates: [] })).toThrow();
    expect(() => verifyCalibrationPlan({ ...plan, maxExternalCalls: 1 as 0 })).toThrow();
    expect(() => verifyCalibrationPlan({ ...plan, parameter: "not-existent" as CalibrationPlan["parameter"] })).toThrow();
  });

  it.each([
    "source=label;field=protein",
    "source=official database;field=calories",
    "source=label v2/2026;field=total_sugars",
  ])("accepts one explicit confidence source and one field: %j", scope => {
    expect(() => verifyCalibrationPlan({
      ...parameterPlan(), parameter: "confidence:source-field", scope,
    })).not.toThrow();
  });

  it.each([
    "subsource=label;field=protein",
    "source=label;field=protein;field=fat",
    "source=label;field=protein;source=database",
    "source=label;field= ",
    "source= ;field=protein",
    "source=label;field=protein\nfat",
    "source=label;field=protein=calories",
    "source=label;",
    "source=*;field=protein",
    "source=label;field=*",
    "source=label-*;field=protein",
    "source=ALL;field=calories",
    "source=label;field=global",
    "source=label/database;field=protein|fat",
    "source=label,database;field=protein",
    "source=label;field=protein,fat",
  ])("rejects confidence scope without exactly one explicit source and field: %j", scope => {
    expect(() => verifyCalibrationPlan({
      ...parameterPlan(), parameter: "confidence:source-field", scope,
    })).toThrow("calibration: confidence requires explicit source and field");
  });

  it("validates units independently, not with one generic numeric threshold", () => {
    const plan = parameterPlan();
    const change = (parameter: CalibrationPlan["parameter"], value: string | number) => ({
      ...plan, parameter, candidates: [{ id: "candidate-a", value, policyRevision: "test-policy-a" }],
    });
    expect(() => verifyCalibrationPlan(change("search:candidate-limit", 1.5))).toThrow();
    expect(() => verifyCalibrationPlan(change("search:semantic-similarity", 1.5))).toThrow();
    expect(() => verifyCalibrationPlan(change("search:top-margin", -1))).toThrow();
    expect(() => verifyCalibrationPlan({
      ...change("confidence:source-field", 1.01), scope: "source=label;field=protein",
    })).toThrow("calibration: probability outside [0,1]");
    expect(() => verifyCalibrationPlan(change("materiality:profile-macros", -0.01))).toThrow();
    expect(() => verifyCalibrationPlan(change("search:text-algorithm", 0.5))).toThrow();
    expect(() => verifyCalibrationPlan({
      ...change("materiality:sparse-family", 2),
      scope: "family=test-family", baseline: { id: "baseline", value: 1, policyRevision: "test-policy-baseline" },
    })).not.toThrow();
  });

  it("locks the best non-regressing calibration candidate before opening the holdout", () => {
    const plan = parameterPlan();
    const result = selectCalibrationCandidate(plan, evidence("baseline", 12),
      [evidence("candidate-a", 14), evidence("candidate-b", 15)], lockedAt);
    expect(result.status).toBe("locked_for_holdout");
    if (result.status !== "locked_for_holdout") return;
    expect(result.selectedCandidateId).toBe("candidate-b");
    expect(result.calibrationDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(selectCalibrationCandidate(plan, evidence("baseline", 12),
      [evidence("candidate-a", 14), evidence("candidate-b", 15)], lockedAt)).toEqual(result);
  });

  it("uses pre-registered order consistently for ties when one viable candidate only has partial cost", () => {
    const original = parameterPlan();
    const plan = {
      ...original,
      candidates: [...original.candidates,
        { id: "candidate-c", value: 0.03, policyRevision: "test-policy-c" }],
    };
    const baseline = evidence("baseline");
    const first = { ...evidence("candidate-a", 13), totalCostUsd: 0.09 };
    const second = evidence("candidate-b", 13);
    const partial = { ...second, costSamples: second.cases - 1, totalCostUsd: 0.03 };
    const thirdWithBase = evidence("candidate-b", 13);
    const third = {
      ...thirdWithBase, candidateId: "candidate-c", runId: "calibration:candidate-c",
      revisions: { ...thirdWithBase.revisions, policy: "test-policy-c" }, totalCostUsd: 0.01,
    };
    for (const trials of [[first, partial, third], [third, first, partial], [partial, third, first]]) {
      expect(selectCalibrationCandidate(plan, baseline, trials, lockedAt)).toMatchObject({
        status: "locked_for_holdout", selectedCandidateId: "candidate-a",
      });
    }
    expect(selectCalibrationCandidate(plan, baseline, [first, second, third], lockedAt)).toMatchObject({
      status: "locked_for_holdout", selectedCandidateId: "candidate-c",
    });
  });

  it("does not rank by candidate cost against a baseline without complete cost measurements", () => {
    const first = { ...evidence("candidate-a", 13), totalCostUsd: 0.09 };
    const second = { ...evidence("candidate-b", 13), totalCostUsd: 0.01 };
    const baseline = { ...evidence("baseline"), totalCostUsd: null, costSamples: 0 };
    expect(selectCalibrationCandidate(parameterPlan(), baseline, [first, second], lockedAt)).toMatchObject({
      status: "locked_for_holdout", selectedCandidateId: "candidate-a",
    });
  });

  it("blocks a genuine brand regression even when aggregate rate improves", () => {
    const brandBuckets = (item: SplitEvidence): SplitEvidence => {
      const caseFacts = item.caseFacts.map((fact, i) => ({
        ...fact, brand: i < 10 ? "none" : "other",
      }));
      const brandRows: CalibrationSegment[] = ["none", "other"].map(label => {
        const cases = caseFacts.filter(fact => fact.brand === label);
        return {
          dimension: "brand", label, cases: cases.length,
          resolvableLabeled: cases.filter(fact => fact.decisionClass === "resolvable").length,
          matchedResolvable: cases.filter(fact => fact.decisionClass === "resolvable" && !fact.failed).length,
          failedCases: cases.filter(fact => fact.failed).length,
        };
      });
      return { ...item, caseFacts, segments: [
        ...item.segments.filter(row => row.dimension !== "brand"), ...brandRows,
      ].sort((a, b) => a.dimension.localeCompare(b.dimension) || a.label.localeCompare(b.label)) };
    };
    const baseline = brandBuckets(evidence("baseline", 12));
    // The candidate fixes one net case, but starts failing in a previously
    // perfect brand segment; averages cannot erase that regression.
    const candidate = brandBuckets(evidence("candidate-a", 13, "calibration", 10));
    const worse = brandBuckets(evidence("candidate-b", 11));
    const result = selectCalibrationCandidate(parameterPlan(), baseline,
      [candidate, worse], lockedAt);
    expect(result.status).toBe("blocked");
    if (result.status === "blocked") {
      expect(result.comparisons[0].reasons).toContain("segment_regression:brand:other");
      expect(result.comparisons[1].reasons).toContain("match_regression");
    }
  });

  it("never selects from holdout and rejects timestamps after the locked selection", () => {
    const plan = parameterPlan();
    const baseline = evidence("baseline", 12);
    const candidates = [evidence("candidate-a", 15), evidence("candidate-b", 15)];
    expect(() => selectCalibrationCandidate(plan, baseline,
      [evidence("candidate-a", 15, "holdout"), candidates[1]], lockedAt)).toThrow();
    expect(() => selectCalibrationCandidate(plan, baseline, candidates,
      "2026-10-26T10:01:00.000Z")).toThrow();
    expect(() => selectCalibrationCandidate(plan, baseline, [candidates[0]], lockedAt)).toThrow();
    expect(() => selectCalibrationCandidate(plan, { ...baseline, resolvableLabeled: 0 },
      candidates, lockedAt)).toThrow();
  });

  it("holdout needs 95%, zero expected failures and separate approval even with full success", () => {
    const plan = parameterPlan();
    const proof = {
      baseline: evidence("baseline", 12),
      candidates: [evidence("candidate-a", 15), evidence("candidate-b", 14)],
    };
    const selection = selectCalibrationCandidate(plan, proof.baseline, proof.candidates, lockedAt);
    expect(selection.status).toBe("locked_for_holdout");
    if (selection.status !== "locked_for_holdout") return;
    const baseline = evidence("baseline", 12, "holdout");
    const successful = evidence("candidate-a", 15, "holdout");
    const approved = evaluateLockedHoldout(plan, selection, baseline, successful, proof);
    expect(approved).toMatchObject({ status: "awaiting_independent_approval", approved: false, item: 30 });
    expect(approved.evidenceDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(evaluateLockedHoldout(plan, selection, baseline,
      evidence("candidate-a", 14, "holdout"), proof)).toMatchObject({
        status: "rejected", approved: false, reasons: expect.arrayContaining(["minimum_95_percent_not_met"]),
      });
    expect(() => evaluateLockedHoldout(plan, selection, baseline,
      evidence("candidate-b", 15, "holdout"), proof)).toThrow();
    expect(() => evaluateLockedHoldout(plan, selection, baseline,
      { ...successful, recordedAt: registeredAt }, proof)).toThrow();
    expect(() => evaluateLockedHoldout(plan,
      { ...selection, calibrationDigest: "0".repeat(64) },
      baseline, successful, proof)).toThrow();
    expect(() => evaluateLockedHoldout(plan, selection, baseline, successful,
      { ...proof, candidates: [evidence("candidate-a", 14), proof.candidates[1]] })).toThrow();
  });


  it("prevents new per-case regressions hidden by improved aggregates", () => {
    const candidate = evidence("candidate-a", 15);
    const compensation = evidence("candidate-b", 14, "calibration", 6);
    const selected = selectCalibrationCandidate(parameterPlan(), evidence("baseline", 12),
      [candidate, compensation], lockedAt);
    expect(selected.status).toBe("locked_for_holdout");
    if (selected.status === "locked_for_holdout") {
      expect(selected.selectedCandidateId).toBe("candidate-a");
      expect(selected.calibrationComparison.find(c => c.candidateId === "candidate-b")?.reasons)
        .toContain("case_regression");
    }
  });

  it("requires observed reduction in S3 cost, not just accuracy", () => {
    const p: CalibrationPlan = {
      ...parameterPlan(), parameter: "linguistic:s3-escalation", scope: "modality=audio",
      baseline: { id: "baseline", value: 0, policyRevision: "test-policy-baseline" },
      candidates: [{ id: "candidate-a", value: 0.4, policyRevision: "test-policy-a" }],
    };
    const result = selectCalibrationCandidate(p, evidence("baseline"),
      [evidence("candidate-a", 15)], lockedAt);
    expect(result.status).toBe("blocked");
    if (result.status === "blocked") {
      expect(result.comparisons[0].reasons).toContain("s3_cost_reduction_not_demonstrated");
    }
  });
  it("does not accept a new policy revision, unknown source or fabricated zero-denominator sample", () => {
    const base = evidence("baseline");
    expect(() => selectCalibrationCandidate(parameterPlan(), base,
      [evidence("candidate-a"), { ...evidence("candidate-b"), revisions: { ...revisions, policy: "wrong" } }],
      lockedAt)).toThrow();
    expect(() => selectCalibrationCandidate(parameterPlan(),
      { ...base, structuralViolations: ["synthetic_resolver"] },
      [evidence("candidate-a"), evidence("candidate-b")], lockedAt)).toThrow();
    expect(() => selectCalibrationCandidate(parameterPlan(),
      { ...base, matchedCases: 100 },
      [evidence("candidate-a"), evidence("candidate-b")], lockedAt)).toThrow();
    expect(() => selectCalibrationCandidate(parameterPlan(),
      { ...base, failedCaseIds: [] },
      [evidence("candidate-a"), evidence("candidate-b")], lockedAt)).toThrow();
  });
  it("A-002: a blocked gate forbids any holdout acceptance, preserving all blockers", () => {
    const plan = parameterPlan();
    const proof = { baseline: evidence("baseline", 12),
      candidates: [evidence("candidate-a", 15), evidence("candidate-b", 14)] };
    const lock = selectCalibrationCandidate(plan, proof.baseline, proof.candidates, lockedAt);
    expect(lock.status).toBe("locked_for_holdout");
    if (lock.status !== "locked_for_holdout") return;
    const malicious = {
      ...evidence("candidate-a", 15, "holdout"),
      corpusGate: { status: "blocked" as const, blockReasons: ["rounding_tolerance_not_calibrated"] },
    };
    const result = evaluateLockedHoldout(plan, lock,
      evidence("baseline", 12, "holdout"), malicious, proof);
    expect(result).toMatchObject({ status: "rejected", approved: false });
    expect(result.reasons).toEqual(expect.arrayContaining([
      "holdout_candidate:corpus_gate_blocked",
      "holdout_candidate:rounding_tolerance_not_calibrated",
    ]));
    const blockedCalibration = { ...proof.candidates[0], corpusGate: malicious.corpusGate };
    const changedProof = { ...proof, candidates: [blockedCalibration, proof.candidates[1]] };
    // The reserved gate does not change which candidate was selected.
    expect(selectCalibrationCandidate(plan, proof.baseline, changedProof.candidates, lockedAt)).toEqual(lock);
    const result2 = evaluateLockedHoldout(plan, lock,
      evidence("baseline", 12, "holdout"), evidence("candidate-a", 15, "holdout"), changedProof);
    expect(result2.reasons).toContain("calibration_candidate:candidate-a:corpus_gate_blocked");
  });

  it("A-003: contradicting class, segment, per-case and source universes fail closed", () => {
    const p = parameterPlan();
    const base = evidence("baseline", 12);
    const good = evidence("candidate-a", 15);
    const other = evidence("candidate-b", 14);
    const accept = (candidate: SplitEvidence) => selectCalibrationCandidate(p, base, [candidate, other], lockedAt);
    expect(() => accept({ ...good, segments: good.segments.map((row, i) =>
      i === 0 ? { ...row, failedCases: 17 } : row) })).toThrow(/metrics inconsistent/);
    expect(() => accept({ ...good, failuresByClass: { "decision:clarification": 17 } })).toThrow(/metrics inconsistent/);
    expect(() => accept({ ...good, failedCaseIds: ["unknown-case"] })).toThrow();
    const badFacts = good.caseFacts.map((fact, i) => i === 0
      ? { ...fact, caseId: "invented-case" } : fact);
    expect(() => accept({ ...good, caseFacts: badFacts })).toThrow(/split membership mismatch/);
    expect(() => accept({ ...good, caseFacts: [...good.caseFacts, good.caseFacts[0]] })).toThrow();
  });

});

describe("#1306: identidade canônica de calibração e holdout", () => {
  function lockFixture() {
    const plan = parameterPlan();
    const proof = { baseline: evidence("baseline", 15),
      candidates: [evidence("candidate-a", 15), evidence("candidate-b", 14)] };
    const lock = selectCalibrationCandidate(plan, proof.baseline, proof.candidates, lockedAt);
    if (lock.status !== "locked_for_holdout") throw new Error("fixture did not lock");
    return { plan, proof, lock, baseline: evidence("baseline", 15, "holdout"),
      trial: evidence("candidate-a", 15, "holdout") };
  }

  it("freezes canonical IDs and groups, rejects a different valid-looking manifest", () => {
    const plan = parameterPlan();
    const manifest = plan.partitionManifest;
    expect(Object.isFrozen(manifest)).toBe(true);
    expect(Object.isFrozen(manifest.holdout)).toBe(true);
    expect(Object.isFrozen(manifest.holdout[0].semanticGroups)).toBe(true);
    expect(manifest.calibration.every(row => !manifest.holdout.some(other =>
      row.caseId === other.caseId || row.semanticGroups.some(group => other.semanticGroups.includes(group))))).toBe(true);
    const alternative = { ...manifest, holdout: manifest.holdout.map((row, i) =>
      i ? row : { ...row, caseId: "new-reserved-id" }) };
    expect(() => verifyCalibrationPlan({ ...plan, partitionManifest: alternative })).toThrow(/canonical Golden/);
    expect(() => verifyCalibrationPlan({ ...plan, corpusVersion: "another-corpus",
      partitionManifest: { ...alternative, corpusVersion: "another-corpus" } })).toThrow(/canonical Golden/);
  });

  it.each(["metamorphicGroup", "learningScenarioId"] as const)(
    "rejects overlap by %s even with different case IDs",
    field => {
      const first = { caseId: "first", split: "calibration" as const, metamorphicGroup: null, learningScenarioId: null };
      const second = { caseId: "second", split: "holdout" as const, metamorphicGroup: null, learningScenarioId: null };
      expect(() => createCalibrationPartitionManifest("synthetic-controls", [
        { ...first, [field]: "shared-family" }, { ...second, [field]: "shared-family" },
      ])).toThrow(/semantic group crosses/);
      expect(() => createCalibrationPartitionManifest("synthetic-controls", [
        first, { ...second, caseId: first.caseId },
      ])).toThrow(/case reused/);
    },
  );

  it("rejects relabelled calibration runs after lock despite fresh holdout timestamps", () => {
    const { plan, proof, lock, baseline, trial } = lockFixture();
    expect(evaluateLockedHoldout(plan, lock, baseline, trial, proof))
      .toMatchObject({ status: "awaiting_independent_approval", approved: false });
    const relabel = (from: SplitEvidence): SplitEvidence => ({
      ...from, split: "holdout", runId: "fresh-" + from.runId, recordedAt: trial.recordedAt,
    });
    expect(() => evaluateLockedHoldout(plan, lock, relabel(proof.baseline),
      relabel(proof.candidates[0]), proof)).toThrow(/split membership mismatch/);
    expect(() => evaluateLockedHoldout(plan, lock, baseline, relabel(proof.candidates[0]), proof))
      .toThrow(/split membership mismatch/);
    expect(() => evaluateLockedHoldout(plan, lock, baseline,
      { ...trial, runId: proof.candidates[0].runId }, proof)).toThrow(/holdout exposed/);
  });

  it("reports baseline and selected holdout counts by fixed decision class, even on rejection", () => {
    const { plan, proof, lock } = lockFixture();
    const baseline = evidence("baseline", 12, "holdout");
    const trial = evidence("candidate-a", 14, "holdout");
    const outcome = evaluateLockedHoldout(plan, lock, baseline, trial, proof);
    expect(outcome).toMatchObject({ status: "rejected", approved: false });
    expect(outcome.comparison?.baseline).toMatchObject({
      cases: baseline.cases, resolvableLabeled: baseline.resolvableLabeled,
      matchedResolvable: baseline.resolvableLabeled - 3, failedCases: 3,
    });
    expect(outcome.comparison?.selected).toMatchObject({
      cases: baseline.cases, resolvableLabeled: baseline.resolvableLabeled,
      matchedResolvable: baseline.resolvableLabeled - 1, failedCases: 1,
    });
    for (const [summary, failureCount] of [[outcome.comparison?.baseline, 3], [outcome.comparison?.selected, 1]] as const) {
      expect(summary?.byDecisionClass.find(row => row.decisionClass === "resolvable"))
        .toEqual({ decisionClass: "resolvable", cases: baseline.resolvableLabeled, failedCases: failureCount });
      expect(summary?.byDecisionClass.reduce((sum, row) => sum + row.cases, 0)).toBe(baseline.cases);
      expect(JSON.stringify(summary)).not.toContain(trial.caseFacts[0].caseId);
    }
  });

  it("does not report a comparison when observed trials label the same member differently", () => {
    const { plan, proof, lock, baseline, trial } = lockFixture();
    const caseFacts = trial.caseFacts.map((fact, index) => index ? fact : { ...fact, brand: "distinct-synthetic-brand" });
    const outcome = evaluateLockedHoldout(plan, lock, baseline,
      { ...trial, caseFacts, segments: fixtureSegments(caseFacts) }, proof);
    expect(outcome).toMatchObject({ status: "rejected", approved: false, comparison: null,
      reasons: expect.arrayContaining(["case_universe_mismatch"]) });
  });

  it("rejects comparison metadata changed under an otherwise valid calibration digest", () => {
    const { plan, proof, lock, baseline, trial } = lockFixture();
    const comparison = lock.calibrationComparison;
    const variants = [
      comparison.map((row, index) => index === 0 ? { ...row, matchedResolvable: row.matchedResolvable + 1 } : row),
      comparison.map((row, index) => index === 1 ? { ...row, reasons: [...row.reasons, "invented_reason"] } : row),
      [...comparison].reverse(),
      [...comparison, comparison[0]],
    ];
    for (const calibrationComparison of variants) {
      expect(() => evaluateLockedHoldout(plan, { ...lock, calibrationComparison }, baseline, trial, proof))
        .toThrow(/matching calibration proof/);
    }
    const faithfullyCopied = comparison.map(({ candidateId, matchedResolvable, reasons }) => ({
      matchedResolvable, reasons: [...reasons], candidateId,
    }));
    expect(evaluateLockedHoldout(plan, { ...lock, calibrationComparison: faithfullyCopied }, baseline, trial, proof))
      .toEqual(evaluateLockedHoldout(plan, lock, baseline, trial, proof));
  });

  it("fails closed on changed group, manifest digest or exact code revision", () => {
    const { plan, proof, lock, baseline, trial } = lockFixture();
    const wrongGroup = { ...trial, caseFacts: trial.caseFacts.map((row, i) => i ? row
      : { ...row, semanticGroups: [...row.semanticGroups, "learning:foreign"] }) };
    expect(() => evaluateLockedHoldout(plan, lock, baseline, wrongGroup, proof)).toThrow(/split membership mismatch/);
    expect(() => evaluateLockedHoldout(plan, { ...lock, partitionDigest: "0".repeat(64) }, baseline, trial, proof))
      .toThrow(/matching calibration proof/);
    expect(() => evaluateLockedHoldout(plan, lock, baseline, { ...trial, partitionDigest: "0".repeat(64) }, proof))
      .toThrow(/provenance/);
    expect(() => evaluateLockedHoldout(plan, lock, baseline,
      { ...trial, revisions: { ...trial.revisions, code: "a".repeat(40) } }, proof)).toThrow(/provenance/);
  });

  it("keeps incomplete or failed calibration non-promotable on valid membership", () => {
    const { plan, proof, lock, baseline, trial } = lockFixture();
    expect(() => selectCalibrationCandidate(plan, proof.baseline, [proof.candidates[0]], lockedAt)).toThrow(/trial missing/);
    expect(selectCalibrationCandidate(plan, proof.baseline,
      [evidence("candidate-a", 13), evidence("candidate-b", 14)], lockedAt)).toMatchObject({ status: "blocked" });
    const incomplete = { ...trial, corpusGate: { status: "sample_missing" as const, blockReasons: ["not_measured"] } };
    expect(evaluateLockedHoldout(plan, lock, baseline, incomplete, proof)).toMatchObject({
      status: "rejected", approved: false, reasons: expect.arrayContaining(["holdout_candidate:corpus_gate_sample_missing"]),
    });
  });
});

describe("#1306: only split-scoped independent Golden labels reach tuning", () => {
  /** Synthetic report projection checks, never claimed as resolver accuracy. */
  function reportWithHoldoutFailure(holdoutCaseId: string | null): CorpusReport {
    const failures = holdoutCaseId ? [{
      caseId: holdoutCaseId, label: null, codes: ["identity_mismatch"], detail: "synthetic-test",
    }] : [];
    const bySplit = (["acquisition", "calibration", "holdout"] as const).map(split => {
      const cases = goldenFoodCorpus.cases.filter(c => c.split === split);
      const resolvable = cases.filter(c => c.decisionClass === "resolvable");
      const failed = cases.filter(c => failures.some(f => f.caseId === c.caseId));
      return {
        dimension: "split", segment: split, cases: cases.length,
        resolvableLabeled: resolvable.length,
        matchedCases: cases.length - failed.length, failedCases: failed.length,
        abstentions: 0, matchRate: resolvable.length
          ? (resolvable.length - failed.filter(c => c.decisionClass === "resolvable").length) / resolvable.length : null,
        totalCostUsd: null, costSamples: 0, totalLatencyMs: null, latencySamples: 0,
      };
    });
    return {
      corpusVersion: goldenFoodCorpus.corpusVersion, caseCount: goldenFoodCorpus.cases.length,
      resolveCalls: goldenFoodCorpus.cases.length, bySplit, failures,
      resolver: { id: "food-intelligence-v2-domain-resolver", revision: revisions.resolver },
      revisions,
      integrity: {
        status: "valid", reference: { verified: true }, splitLeakage: [],
        holdoutKnowledgeWrites: [], knowledgeWritesOutside: [], knowledgeWritesAfterStep: [],
      },
      gate: { status: holdoutCaseId ? "failed" : "passed", blockReasons: [] },
    } as unknown as CorpusReport;
  }

  it("cannot project a differently partitioned corpus under canonical version and counters", () => {
    const altered = { ...goldenFoodCorpus, cases: goldenFoodCorpus.cases.map(entry => ({
      ...entry,
      caseId: entry.split === "holdout" ? "substituted-" + entry.caseId : entry.caseId,
    })) };
    expect(() => projectSplitEvidence(altered, reportWithHoldoutFailure(null),
      "plan", "candidate", "run", registeredAt, "calibration")).toThrow(/canonical Golden/);
  });

  it("holds calibration metrics and brand/measure segments constant when holdout answers change", () => {
    const caseId = goldenFoodCorpus.cases.find(c =>
      c.split === "holdout" && c.decisionClass === "resolvable")?.caseId;
    expect(caseId).toBeDefined();
    const first = projectSplitEvidence(goldenFoodCorpus, reportWithHoldoutFailure(null),
      "p", "baseline", "a", "2026-10-26T10:02:00.000Z", "calibration");
    const changed = projectSplitEvidence(goldenFoodCorpus, reportWithHoldoutFailure(caseId!),
      "p", "baseline", "a", "2026-10-26T10:02:00.000Z", "calibration");
    // The global gate may reflect reserved answers, but must never affect
    // calibration's local metrics, ranking or lock digest.
    expect({ ...changed, corpusGate: null }).toEqual({ ...first, corpusGate: null });
    expect(first.segments.some(item => item.dimension === "modality")).toBe(true);
    expect(first.segments.some(item => item.dimension === "brand")).toBe(true);
    expect(first.segments.some(item => item.dimension === "measure")).toBe(true);
    const holdout = projectSplitEvidence(goldenFoodCorpus, reportWithHoldoutFailure(caseId!),
      "p", "baseline", "a", "2026-10-26T10:02:00.000Z", "holdout");
    expect(holdout.failedCases).toBe(1);
  });

  it("blocks a spoofed synthetic resolver, corpus mismatch and false report counters", () => {
    const fake = reportWithHoldoutFailure(null);
    const selfTest = { ...fake, resolver: { id: "self-test:reference-oracle", revision: revisions.resolver } };
    expect(projectSplitEvidence(goldenFoodCorpus, selfTest,
      "p", "baseline", "a", registeredAt, "calibration").structuralViolations)
      .toContain("synthetic_resolver");
    expect(() => projectSplitEvidence(goldenFoodCorpus, { ...fake, caseCount: 1 },
      "p", "baseline", "a", registeredAt, "calibration")).toThrow();
    expect(() => projectSplitEvidence(goldenFoodCorpus,
      { ...fake, bySplit: fake.bySplit.map(row => row.segment === "calibration" ?
        { ...row, matchedCases: 999 } : row) },
      "p", "baseline", "a", registeredAt, "calibration")).toThrow();
  });
});
