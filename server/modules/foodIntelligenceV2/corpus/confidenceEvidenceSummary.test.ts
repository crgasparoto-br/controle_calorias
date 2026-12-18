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
  for (const bucket of [r.strata[0].pair,r.strata[0].review,r.strata[0].scoring]) {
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

test("reconciles partitions across strata with unequal eligibility and mixed observations", () => {
  const quantity = { ...A, field: "quantity.value" };
  const quantityNoScore = { ...B, field: "quantity.value" };
  const unobservedRevision = { ...A, sourceRevision: "r2" };
  const input = [A, B, C, quantity, quantityNoScore, unobservedRevision];
  const scored = [scores[0], scores[1], { ...quantity, score: 0.5 }];
  const reviewed = [correct, incorrect, { ...quantityNoScore, verdict: "incorrect" as const }];
  const result = summary(input, scored, reviewed);
  assert.equal(result.kind, "available");
  assert.deepEqual(result.strata.map(({ eligibleCount, pair, review }) =>
    [eligibleCount, pair, review]), [
    [3, { correct: 1, incorrect: 1, unadjudicated: 0, scoreUnavailable: 0, bothUnavailable: 1 },
      { absent: 1, unresolved: 0, adjudicated: 2, invalid: 0 }],
    [1, { correct: 0, incorrect: 0, unadjudicated: 0, scoreUnavailable: 0, bothUnavailable: 1 },
      { absent: 1, unresolved: 0, adjudicated: 0, invalid: 0 }],
    [2, { correct: 0, incorrect: 0, unadjudicated: 1, scoreUnavailable: 1, bothUnavailable: 0 },
      { absent: 1, unresolved: 0, adjudicated: 1, invalid: 0 }],
  ]);
  assert.equal(result.eligibleCount, input.length);
  assert.equal(result.strata.reduce((n, row) => n + row.eligibleCount, 0), input.length);
  for (const row of result.strata) {
    for (const counts of [row.pair, row.review, row.scoring]) {
      assert.equal(Object.values(counts).reduce((n, count) => n + count, 0), row.eligibleCount);
    }
  }
  assert.deepEqual(summary([...input].reverse(), [...scored].reverse(), [...reviewed].reverse()), result);
});

test("rejects both identical and conflicting duplicate adjudications independently of scores", () => {
  assert.throws(() => summary([A], [], [correct, { ...correct }]), /duplicate observation/);
  assert.throws(
    () => summary([A], [], [correct, { ...correct, verdict: "incorrect" }]),
    /duplicate observation/,
  );
});

test("rejects a review for an unadmitted source revision even without a score", () => {
  assert.throws(
    () => summary([A], [], [{ ...correct, sourceRevision: "r2" }]),
    /outside eligibility universe/,
  );
});

test("distinguishes scoring coverage even when pairing and review counts agree", () => {
  const labels = [A,B,C,D].map(scope => ({ ...scope, verdict: "unresolved" as const }));
  const observed = summary([A,B,C,D], [
    { ...A, score: 0 }, { ...B, score: 1 }, { ...C, score: null }, { ...D, score: Infinity },
  ], labels);
  const missing = summary([A,B,C,D], [], labels);
  assert.equal(observed.kind, "available");
  assert.equal(missing.kind, "available");
  assert.deepEqual(observed.strata[0].pair, missing.strata[0].pair);
  assert.deepEqual(observed.strata[0].review, missing.strata[0].review);
  assert.deepEqual(observed.strata[0].scoring, { absent:0, explicitNull:1, valid:2, invalid:1 });
  assert.deepEqual(missing.strata[0].scoring, { absent:4, explicitNull:0, valid:0, invalid:0 });
});

test("preserves per-revision score counts without publishing identities or values", () => {
  const r2 = { ...A, sourceRevision: "r2" };
  const eligible = [A,B,C,D,E,F,r2];
  const emitted = [
    { ...A, score: 0.92345678 }, { ...B, score: NaN }, { ...C, score: -0.01 },
    { ...D, score: 1.01 }, { ...E, score: null }, { ...r2, score: 0 },
  ];
  const result = summary(eligible, emitted, []);
  assert.equal(result.kind, "available");
  assert.deepEqual(result.strata.map(row => [row.sourceRevision, row.scoring]), [
    ["r1", { absent:1, explicitNull:1, valid:1, invalid:3 }],
    ["r2", { absent:0, explicitNull:0, valid:1, invalid:0 }],
  ]);
  assert.deepEqual(result, summary([...eligible].reverse(), [...emitted].reverse(), []));
  assert.doesNotMatch(JSON.stringify(result), /private-case|0\.92345678|threshold|accuracy/);
});
