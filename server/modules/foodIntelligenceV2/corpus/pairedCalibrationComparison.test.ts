import { expect, it, vi } from "vitest";
vi.mock("./data", () => ({
  goldenFoodCorpus: { corpusVersion: "synthetic-paired-v1", cases: [
    { caseId: "synthetic-a", split: "calibration" },
    { caseId: "synthetic-b", split: "calibration" },
    { caseId: "synthetic-unused", split: "holdout" },
  ] },
}));
vi.mock("./harness", () => ({ segmentKeysOf: () => { throw new Error("no resolver in this test"); } }));
vi.mock("./internalCaseBinding.test.support", () => ({
  bindCorpusCaseInput: () => { throw new Error("no corpus loading in this test"); },
}));
import { describePairedCalibration, selectCalibrationCandidate, type CalibrationPlan,
  type SplitEvidence } from "./calibration.test.support";
import { GOLDEN_CALIBRATION_PARTITIONS as partitionManifest, verifyCalibrationPartitions } from "./calibrationPartition.test.support";

const corpusVersion = "synthetic-paired-v1";
const revisions = { code: "f2ce431146614751c7b6e850e66ff5556e350e89", knowledge: "knowledge-v1",
  lexicon: "lexicon-v1", model: "offline-model-v1", policy: "test-policy-baseline", resolver: "resolver-v2" };
const plan: CalibrationPlan = {
  id: "synthetic-replay", parameter: "rounding:macros", scope: "macro=protein;unit=g",
  owner: "fixture-only", reference: "fixture:no-human-approval", corpusVersion, partitionManifest,
  resolverId: "fixture-offline-comparison", preRegisteredAt: "2026-10-26T10:00:00.000Z", revisions,
  baseline: { id: "baseline", value: 0, policyRevision: revisions.policy },
  candidates: [{ id: "candidate", value: 0.01, policyRevision: "test-policy-candidate" }],
  selectionRule: "no_regression_then_max_correct_then_cost", maxExternalCalls: 0,
};
function measurement(id: string, failed: string, fullTelemetry = true): SplitEvidence {
  return {
    planId: plan.id, runId: "fixture:"+id, candidateId: id, recordedAt: "2026-10-26T10:02:00.000Z",
    split: "calibration", corpusVersion, partitionDigest: verifyCalibrationPartitions(partitionManifest, corpusVersion),
    resolverId: plan.resolverId, revisions: {...revisions, policy: id==="baseline"?revisions.policy:plan.candidates[0].policyRevision},
    cases: 2, matchedResolvable: 1, resolvableLabeled: 2, matchedCases: 1,
    failedCases: 1, nonResolvableFailures: 0, abstentions: 0,
    totalCostUsd: fullTelemetry ? 0 : null, costSamples: fullTelemetry ? 2 : 0,
    totalLatencyMs: fullTelemetry ? 10 : null, latencySamples: fullTelemetry ? 2 : 0,
    failuresByClass: {"decision:resolvable":1}, failedCaseIds: [failed],
    caseFacts: ["synthetic-a","synthetic-b"].map(caseId => ({
      caseId, semanticGroups: [], decisionClass: "resolvable", nonRecurrenceClasses: [],
      modality: "text", brand: "generic", measure: "gram", failed: caseId===failed,
    })),
    segments: ([["brand","generic"],["decisionClass","resolvable"],["measure","gram"],["modality","text"]] as const)
      .map(([dimension,label])=>({dimension,label,cases:2,resolvableLabeled:2,matchedResolvable:1,failedCases:1})),
    corpusGate: {status:"blocked",blockReasons:["fixture-only"]}, structuralViolations: [],
  };
}
it("reports the exchanged regression without changing the existing no-regression selection",()=>{
  const b=measurement("baseline","synthetic-a"), c=measurement("candidate","synthetic-b",false);
  expect(describePairedCalibration(plan,b,[c])).toEqual([{candidateId:"candidate",reasons:["case_regression"],
    paired:{pairedCases:2,improved:1,regressed:1,unchangedPass:0,unchangedFail:0,costDeltaUsd:null,latencyDeltaMs:null}}]);
  expect(selectCalibrationCandidate(plan,b,[c],"2026-10-26T10:04:00.000Z").status).toBe("blocked");
});
it("rejects holdout-labelled results, repeated run IDs and incomplete trials before reporting",()=>{
  const b=measurement("baseline","synthetic-a"), c=measurement("candidate","synthetic-a");
  for(const trial of [{...c,split:"holdout"} as const,{...c,runId:b.runId}]) {
    expect(()=>describePairedCalibration(plan,b,[trial])).toThrow();
  }
  expect(()=>describePairedCalibration(plan,b,[])).toThrow();
});
