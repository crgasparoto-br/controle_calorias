import { describe, expect, it } from "vitest";
import { diagnoseConfidenceEvidence } from "./confidenceEvidence.test.support";

const scope = { caseId: "case-a", sourceId: "source-a", sourceRevision: "edition-a", field: "identity.code" };
const score = { ...scope, score: 0.9 };
const label = { ...scope, verdict: "incorrect" as const };

describe("confidence evidence diagnostic", () => {
  it("keeps a highly scored incorrect identity in the paired set", () => {
    expect(diagnoseConfidenceEvidence([score], [label]).map(row => row.status)).toEqual(["paired_incorrect"]);
  });

  it.each([
    { field: "nutrition.energy" },
    { sourceId: "source-b" },
    { sourceRevision: "edition-b" },
    { caseId: "case-b" },
  ])("does not transfer a label across scope %j", mismatch => {
    expect(diagnoseConfidenceEvidence([score], [{ ...label, ...mismatch }]).map(row => row.status).sort())
      .toEqual(["score_unavailable", "unadjudicated"]);
  });

  it.each([null, NaN, Infinity, -0.2, 1.2])("does not convert missing or invalid score %s into zero", value => {
    expect(diagnoseConfidenceEvidence([{ ...score, score: value }], [label])[0].status).toBe("score_unavailable");
  });

  it("counts an explicit zero as a score and keeps unresolved labels separate", () => {
    expect(diagnoseConfidenceEvidence([{ ...score, score: 0 }], [{ ...label, verdict: "correct" }])[0].status)
      .toBe("paired_correct");
    expect(diagnoseConfidenceEvidence([score], [{ ...label, verdict: "unresolved" }])[0].status)
      .toBe("unadjudicated");
  });

  it("reports a duplicate scope once, with no selection or silent deduplication", () => {
    expect(diagnoseConfidenceEvidence([score, score], [label]).map(row => row.status)).toEqual(["duplicate"]);
    expect(diagnoseConfidenceEvidence([score], [label, { ...label, verdict: "correct" }]).map(row => row.status))
      .toEqual(["duplicate"]);
  });

  it("keeps an adjudicated label when the scorer emitted no row", () => {
    expect(diagnoseConfidenceEvidence([], [label]).map(row => row.status)).toEqual(["score_unavailable"]);
  });

  it("rejects an incomplete scope", () => {
    expect(() => diagnoseConfidenceEvidence([{ ...score, sourceRevision: "" }], [label]))
      .toThrow("incomplete or noncanonical identity");
  });
});

it("preserves the full output identity and binds each status to its own scope", () => {
  const otherCase = { ...score, caseId: "case-b" };
  const otherField = { ...score, field: "nutrition.energy" };
  const otherSource = { ...label, sourceId: "source-b", verdict: "correct" as const };
  const otherRevision = { ...label, sourceRevision: "edition-b" };

  // Literal output keys are independent of the diagnostic's key construction.
  const expected = [
    { scope: '["case-a","identity.code","source-a","edition-a"]', status: "paired_incorrect" },
    { scope: '["case-a","identity.code","source-a","edition-b"]', status: "score_unavailable" },
    { scope: '["case-a","identity.code","source-b","edition-a"]', status: "score_unavailable" },
    { scope: '["case-a","nutrition.energy","source-a","edition-a"]', status: "unadjudicated" },
    { scope: '["case-b","identity.code","source-a","edition-a"]', status: "unadjudicated" },
  ];

  expect(diagnoseConfidenceEvidence([otherCase, score, otherField], [otherSource, otherRevision, label]))
    .toEqual(expected);
  expect(diagnoseConfidenceEvidence([otherField, score, otherCase], [label, otherRevision, otherSource]))
    .toEqual(expected);
});
