import {test,vi} from "vitest";
import assert from "node:assert/strict";
import {replayPinnedCalibration as run,digestReplayBridge} from "./pinnedTextualCalibrationReplay.test.support";
import {textualCalibrationPacketSha256} from "./textualCalibrationPinnedInput.test.support";
import {v2OfflineObservation} from "./textualGovernedObservation.test.support";
import {findCatalogFood} from "../../../catalogMatching";
import type {GovernedFoodMatch} from "../knowledgeRead";
import type {CatalogFood} from "../../../nutritionEngineTypes";
const cache=vi.hoisted(()=>({foods:[] as CatalogFood[]}));
vi.mock("../../../catalogRuntime",()=>({getCatalogCache:()=>cache.foods}));
vi.mock("../../../tacoLookup",()=>({
  findTacoFood:()=>{throw new Error("unexpected TACO fallback in textual replay");},
}));
const rev='5b5826dbe3eed944b0e4dc86c18d2d363e0d718a';
const rows=[
 {canonicalId:'fiction-variant-zero',legacySlug:'legacy-zero',foodId:501,variantId:601},
 {canonicalId:'fiction-variant-trad',legacySlug:'legacy-trad',foodId:501,variantId:602},
];
let resolverCalls=0;
const v1Foods=rows.map((r,i)=>({slug:r.legacySlug,name:`Refrigerante cola ${['zero','tradicional'][i]}`,aliases:[],servingLabel:'100 ml',gramsPerServing:100,calories:0,protein:0,carbs:0,fat:0}));
cache.foods = v1Foods;
const v1: Parameters<typeof run>[3]={id:'v1-catalog-score',measure:async({text})=>{
 resolverCalls++;
 const x=findCatalogFood(text);
 return x?{kind:'resolved',identity:x.slug,returnedCandidates:[x.slug]}:{kind:'abstain',returnedCandidates:[]};
}};
const fixtureMatch = (variantId: number, variantName: string): GovernedFoodMatch => ({
 kind:"match", governanceStatus:"verified", matchingEvidence:"exact_variant",
 foodId:501,variantId,profileId:701,variantName,
 sourceId:1,sourceVersion:"synthetic-v1",sourceReference:"synthetic:fixture",
 nutrition:{caloriesKcal:0,proteinG:0,carbG:0,fatG:0,basisQuantity:100,basisUnit:"ml"},
 portions:[],
});
const v2=(zero=601)=>v2OfflineObservation({readLocal:async q=>{
 resolverCalls++;
 if(q.normalizedName==='refrigerante cola zero')return fixtureMatch(zero, 'refrigerante cola zero');
 if(q.normalizedName==='refrigerante cola tradicional')return fixtureMatch(602, 'refrigerante cola tradicional');
 return {kind:'miss',reason:'not_found'};
}},{resolverVersion:'synthetic-pinned-test',policyVersion:'synthetic-read-v1'});
const packet: Parameters<typeof run>[0]={corpusVersion:'joint-fiction-v1',sourceRevision:rev,reviewReceiptId:'synthetic-not-a-human-review',split:'calibration',cases:[
 {caseId:'zero',semanticGroups:['cola'],text:'refrigerante cola zero',regressionClass:'variant',expected:{kind:'resolved',identity:rows[0].canonicalId}},
 {caseId:'trad',semanticGroups:['cola'],text:'refrigerante cola tradicional',regressionClass:'variant',expected:{kind:'resolved',identity:rows[1].canonicalId}},
 {caseId:'unknown',semanticGroups:['unmapped'],text:'bebida ficcional sem cadastro',regressionClass:'other',expected:{kind:'abstain'}},
]};

const packetSha256=textualCalibrationPacketSha256(packet);
const pins={corpusVersion:packet.corpusVersion,sourceRevision:rev,reviewReceiptId:packet.reviewReceiptId,
 packetSha256,calibrationMembers:packet.cases.map(({caseId,semanticGroups})=>({caseId,semanticGroups})),
 identityBridgeSha256:digestReplayBridge(rows,packetSha256,rev)};
test('pinned calibration enters both real code boundaries against one denominator',async()=>{
 const r=await run(packet,pins,rows,v1,v2());
 assert.equal(r.cases,3);
 assert.equal(r.comparison.unchangedPass,3);
 assert.equal(r.comparison.costDeltaUsd,null);
 assert.equal(r.cohortRevision,pins.packetSha256);
 assert.equal(r.identityBridgeSha256,pins.identityBridgeSha256);
 assert.equal(r.sourceRevision,rev);
 assert.ok(r.baseline.outcomes.every(o=>o.correct));
 assert.ok(r.candidates[0].outcomes.every(o=>o.correct));
});
test('modified labels and swapped valid pairs fail before either resolver is called',async()=>{
 const start=resolverCalls;
 const modified: Parameters<typeof run>[0]={...packet,cases:packet.cases.map((row,i)=>i?row:{...row,expected:{kind:'abstain'}})};
 await assert.rejects(run(modified,pins,rows,v1,v2()),/digest mismatch/);
 const swapped=rows.map((row,i)=>({...row,variantId:rows[1-i].variantId}));
 await assert.rejects(run(packet,pins,swapped,v1,v2()),/bridge mismatch/);
 await assert.rejects(run({...packet,split:'holdout' as 'calibration'},pins,rows,v1,v2()),/provenance mismatch/);
 assert.equal(resolverCalls,start);
});
test('a real observed mismatch preserves the row-level variant regression',async()=>{
 const r=await run(packet,pins,rows,v1,v2(602));
 assert.equal(r.comparison.regressed,1);
 assert.deepEqual(r.candidates[0].regressions,[{caseId:'zero',regressionClass:'variant'}]);
 assert.equal(r.candidates[0].outcomes[0].falseAcceptance,true);
});

test("pins do not make malformed memberships or unresolved label references valid", async () => {
 const rowsWithDuplicateGroup = packet.cases.map((row,i) =>
    i ? row : {...row,semanticGroups:["cola","cola"]});
 const damaged = {...packet,cases:rowsWithDuplicateGroup};
 assert.throws(()=>textualCalibrationPacketSha256(damaged),/invalid case structure/);
 const missing: Parameters<typeof run>[0] = {...packet,cases:packet.cases.map((row,i) =>
    i ? row : {...row,expected:{kind:"resolved",identity:"fixture-id-not-in-bridge"}})};
 const digest=textualCalibrationPacketSha256(missing);
 const expected={...pins,packetSha256:digest,identityBridgeSha256:digestReplayBridge(rows,digest,rev)};
 const start=resolverCalls;
 await assert.rejects(run(missing,expected,rows,v1,v2()),/absent from the pinned bridge/);
 assert.equal(resolverCalls,start);
});
test("a governed storage error aborts instead of producing a correct abstention",async()=>{
 const broken=v2OfflineObservation({readLocal:async()=>{throw new Error("fixture offline");}},
   {resolverVersion:"synthetic-pinned-test",policyVersion:"synthetic-read-v1"});
 await assert.rejects(run(packet,pins,rows,v1,broken),/unavailable or nonlocal/);
});
