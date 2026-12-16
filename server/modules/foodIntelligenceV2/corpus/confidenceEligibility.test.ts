import { it as test } from "vitest";
import assert from "node:assert/strict";
import { diagnoseConfidenceEvidence as baseline, diagnoseEligibleConfidenceEvidence as diagnostic } from "./confidenceEvidence.test.support";
const A={caseId:"A",field:"energy",sourceId:"S",sourceRevision:"v1"};
const B={...A,caseId:"B"};
const C={...A,caseId:"C"};
const score={...A,score:0};
const label={...A,verdict:"correct"};
test("retains a scope missed by both evidence inputs",()=>assert.deepEqual(diagnostic([A,B],[score],[label]).rows.map(x=>x.status),["paired_correct","both_unavailable"]));
test("retains an entirely unobserved nonempty universe",()=>assert.equal(diagnostic([A],[],[]).rows[0].status,"both_unavailable"));
test("absent universe is distinct from an explicitly empty universe",()=> {
 assert.deepEqual(diagnostic(null,[score],[label]),{kind:"unavailable",rows:null});
 assert.deepEqual(diagnostic([],[],[]),{kind:"available",rows:[]});
});
test("one-sided missing outcomes keep existing meanings",()=>assert.deepEqual(diagnostic([A,B,C],[score],[{...B,verdict:"incorrect"}]).rows.map(x=>x.status),["unadjudicated","score_unavailable","both_unavailable"]));
test("refuses an observation outside the frozen universe",()=>assert.throws(()=>diagnostic([B],[score],[]),/outside eligibility/));
test("label from another revision cannot fill a void",()=>assert.throws(()=>diagnostic([A],[score],[{...label,sourceRevision:"v2"}]),/outside eligibility/));
test("refuses duplicate eligibility",()=>assert.throws(()=>diagnostic([A,A],[],[]),/duplicate eligibility/));
test("refuses duplicate observations",()=>assert.throws(()=>diagnostic([A],[score,score],[]),/duplicate observation/));
test("report order does not depend on input order",()=>assert.deepEqual(diagnostic([A,B],[score],[label]),diagnostic([B,A],[score],[label])));
test("existing diagnostic still uses only observed scopes",()=>assert.equal(baseline([score],[label]).length,1));

test("#1306 separates absent and inconclusive reviews without changing pairing", () => {
  const D = { ...A, caseId: "D" };
  const E = { ...A, caseId: "E" };
  const F = { ...A, caseId: "F" };
  const result = diagnostic(
    [F, C, B, A, E, D],
    [score, { ...B, score: 0 }, { ...E, score: 0.95 }],
    [
      { ...B, verdict: "unresolved" },
      { ...C, verdict: "unresolved" },
      { ...D, verdict: "incorrect" },
      { ...E, verdict: "correct" },
    ],
  );
  assert.deepEqual(result.rows, [
    { scope: '["A","energy","S","v1"]', status: "unadjudicated", labelState: "absent" },
    { scope: '["B","energy","S","v1"]', status: "unadjudicated", labelState: "unresolved" },
    { scope: '["C","energy","S","v1"]', status: "unadjudicated", labelState: "unresolved" },
    { scope: '["D","energy","S","v1"]', status: "score_unavailable", labelState: "adjudicated" },
    { scope: '["E","energy","S","v1"]', status: "paired_correct", labelState: "adjudicated" },
    { scope: '["F","energy","S","v1"]', status: "both_unavailable", labelState: "absent" },
  ]);
});

test("#1306 does not treat an invalid review as absent, inconclusive or adjudicated", () => {
  const invalid = { ...A, verdict: "approved" as unknown as "correct" };
  assert.deepEqual(diagnostic([A], [score], [invalid]).rows, [
    { scope: '["A","energy","S","v1"]', status: "unadjudicated", labelState: "invalid" },
  ]);
});
