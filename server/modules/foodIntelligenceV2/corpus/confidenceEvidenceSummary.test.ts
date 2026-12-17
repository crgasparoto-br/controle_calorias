import assert from "node:assert/strict";
import { it as test } from "vitest";
import { summarizeEligibleConfidenceEvidence as summary } from "./confidenceEvidence.test.support";

const A = { caseId: "private-case-a", field: "identity.brand", sourceId: "synthetic-review", sourceRevision: "r1" };
const B = { ...A, caseId: "private-case-b" };
const C = { ...A, caseId: "private-case-c" };
const D = { ...A, caseId: "private-case-d" };
const E = { ...A, caseId: "private-case-e" };
const F = { ...A, caseId: "private-case-f" };
const correct = { ...A, verdict: "correct" as const };
const incorrect = { ...B, verdict: "incorrect" as const };
const unresolved = { ...D, verdict: "unresolved" as const };
const correctWithoutScore = { ...E, verdict: "correct" as const };
const invalid = { ...F, verdict: "invalid" as unknown as "correct" };
const scores = [{ ...A, score: 0 }, { ...B, score: 0.9754321 }, { ...D, score: 0.4 }];

test("uses all eligible rows, not just resolved pairs; both projections reconcile", () => {
  const r = summary([A,B,C,D,E,F], scores, [correct,incorrect,unresolved,correctWithoutScore,invalid]);
  assert.equal(r.kind, "available");
  assert.equal(r.eligibleCount, 6);
  assert.deepEqual(r.strata[0].pair, {correct:1,incorrect:1,unadjudicated:2,scoreUnavailable:1,bothUnavailable:1});
  assert.deepEqual(r.strata[0].review,{absent:1,unresolved:1,adjudicated:3,invalid:1});
  for (const bucket of [r.strata[0].pair,r.strata[0].review]) {
    assert.equal(Object.values(bucket).reduce((a,b)=>a+b,0),r.strata[0].eligibleCount);
  }
  assert.doesNotMatch(JSON.stringify(r), /private-case|0\.9754321|verdict|threshold|accuracy/);
});

test("stratifies by field, source and revision independently and deterministically", () => {
  const rows=[A,{...A,field:"quantity.value"},{...A,sourceId:"other-source"},{...A,sourceRevision:"r2"}];
  const r=summary(rows,[scores[0]],[correct]);
  assert.deepEqual(r,summary([...rows].reverse(),[scores[0]],[correct]));
  assert.equal(r.kind,"available");
  assert.equal(r.strata.length,4);
  assert.deepEqual(r.strata.map(x=>[x.field,x.sourceId,x.sourceRevision,x.eligibleCount,x.pair.correct]),[
    ["identity.brand","other-source","r1",1,0],["identity.brand","synthetic-review","r1",1,1],
    ["identity.brand","synthetic-review","r2",1,0],["quantity.value","synthetic-review","r1",1,0],
  ]);
});

test("keeps unavailable distinct from a known empty cohort", () => {
  assert.deepEqual(summary(null,[],[]),{kind:"unavailable",eligibleCount:null,strata:null});
  assert.deepEqual(summary([],[],[]),{kind:"available",eligibleCount:0,strata:[]});
});

test("preserves a stratum with no observations", () => {
  const r=summary([A,B],[],[]);
  assert.equal(r.kind,"available");
  assert.equal(r.strata[0].pair.bothUnavailable,2);
  assert.equal(r.strata[0].review.absent,2);
});

test("does not silently count an extra or duplicate row", () => {
  assert.throws(()=>summary([A],[scores[1]],[]),/outside eligibility/);
  assert.throws(()=>summary([A],[scores[0],scores[0]],[]),/duplicate observation/);
  assert.throws(()=>summary([A,A],[],[]),/duplicate eligibility/);
});
