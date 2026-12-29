/**
 * Public A3 method evidence; no reserved corpus, no provider and no production.
 * Reuses official R3/V3 proof functions and existing independent polarity
 * assertions. CI publishes raw public evidence via its existing C3 artifact.
 * A successful Vitest assertion is not a semantic clearance or official A3.
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { it } from "vitest";
import * as R3 from "./semanticConservation1341.material-proof.test.support";
import * as G from "./semanticConservation1341.generic-reference.test.support";
import * as producer from "../linguisticComprehension";
import * as schemas from "../schemas";
import * as C from "../linguisticLocalIngredientPolarity.preview.fixture";

export async function publicProtocolEvidence(outputDirectory: string) {
  const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
  const checkout = git("rev-parse", "--show-toplevel");
  const sha = git("rev-parse", "HEAD"), tree = git("rev-parse", "HEAD^{tree}");
  if (process.env.VERIFICATION_HEAD_SHA) assert.equal(sha, process.env.VERIFICATION_HEAD_SHA);
  const base = path.join(checkout, "server/modules/foodIntelligenceV2");
  const out = outputDirectory;
  const hash=b=>createHash("sha256").update(b).digest("hex"),json=x=>Buffer.from(JSON.stringify(x));
  const id=n=>n.toString(16).padStart(32,"0"),at=(t,s,from=0)=>{const start=t.indexOf(s,from);assert(start>=0,s);return {start,end:start+s.length}};
  const clock="2026-11-25T00:00:00.000Z",lexiconRevision="c1b-public-integral-proof";
  const adrSha256=hash(fs.readFileSync(path.join(checkout,"docs/design-docs/adr-food-intelligence-resolver-v2.md")));
  const lockfileSha256=hash(fs.readFileSync(path.join(checkout,"pnpm-lock.yaml")));
  const modes=["text","audio_transcript"],row=(n,text,modality,family)=>({id:id(n),text,modality,split:"holdout",semanticGroup:id(family)});
  const A=[],AL=[],AP=[],AA=[],minima=[];
  for(const [i,modality] of modes.entries()){
   const texts=["1 copo de café com 2 g de açúcar; 2 fatias de pudim","2 fatias de pudim; 1 copo de café com 2 g de açúcar","1 copo de café; 2 fatias de pudim com 2 g de açúcar","1 copo de café com 3 g de açúcar; 2 fatias de pudim"];
   const entries=texts.map((t,j)=>row(100+10*i+j,t,modality,900));A.push(...entries);
   for(const [j,e] of entries.entries()){
    const measured=j===2?"pudim":"café", sibling=j===2?"café":"pudim",value=j===3?3:2,t=e.text;
    const scoped=n=>{const coffee=n==="café",m=coffee?"1 copo":"2 fatias";return {surface:m+" de "+n,owner:{name:at(t,n),nameHint:coffee?"cafe":n,whole:{status:"exact",value:coffee?1:2,unit:coffee?"copo":"fatia",measure:at(t,m),serving:at(t,m+" de")}}}};
    const raw=scoped(measured),other=scoped(sibling),measure=value+" g";
    AL.push({id:e.id,facts:[{kind:"ingredient-measured",scope:at(t,raw.surface+" com "+measure+" de açúcar"),owner:raw.owner,ingredient:at(t,"açúcar"),amount:{value,unit:"g",measure:at(t,measure)}},{kind:"independent-sibling",scope:at(t,other.surface),owner:other.owner}]});
   }
   minima.push({split:"holdout",modality,kind:"ingredient-measured",families:1,preserve:1,change:1,transferOwner:1});
   for(const [j,expectation,align] of [[1,"preserve",{changeValueAt:null,transferOwnerAt:null}],[3,"change",{changeValueAt:0,transferOwnerAt:null}],[2,"transfer-owner",{changeValueAt:null,transferOwnerAt:[0,1]}]]){
    AP.push({members:[entries[0].id,entries[j].id],kind:"ingredient-measured",expectation});AA.push({aligned:[[0,0],[1,1]],...align});
   }
  }
  const B=[],BL=[],BP=[];
  function atomic(entry){let p=0;const atoms=[],facts=[];const add=(id,role,literal)=>{assert.equal(entry.text.slice(p,p+literal.length),literal);const span={start:p,end:p+literal.length};p=span.end;atoms.push({id,role,literal,span,sourceRef:"c1b:"+entry.id});return span};
   const sep=(id,s=" ")=>add(id,"separator",s);return {atoms,facts,add,sep,get at(){return p},done(){assert.equal(p,entry.text.length);return {id:entry.id,atoms,facts}}}};
  function qty(id,targetKind,target,value,measure,scope,serving,operatorPrefix=id){return {id,kind:"quantity",scope,target:{kind:targetKind,id:target},status:"exact",alternatives:[],numeral:operatorPrefix+"n",unit:operatorPrefix+"u",portion:null,measure,serving,value,unitCode:"g",reason:null}}
  for(const [i,modality] of modes.entries()){
   const specs=[["2,5",2.5,"cacau"],["2.5",2.5,"cacau"],["dois e meio",2.5,"cacau"],["3,5",3.5,"cacau"],["2,5",2.5,"aveia"]];
   const es=specs.map(([s,v,n],j)=>row(200+i*20+j,s+" g "+n,modality,901));B.push(...es);
   for(const [j,e] of es.entries()){
     const [literal,value,name]=specs[j],b=atomic(e);b.add("qn","numeral",literal);b.sep("s1");b.add("qu","unit","g");const measure={start:0,end:b.at};b.sep("s2");b.add("n","name",name);const scope={start:0,end:b.at};
     b.facts.push({id:"o",kind:"owner",scope,name:"n",nameKey:name},qty("q","owner","o",value,measure,scope,measure));BL.push(b.done());
   }
   for(const [j,changed] of [[1,[]],[2,[]],[3,[1]],[4,[0]]])BP.push({id:id(500+i*20+j),left:es[0].id,right:es[j].id,relation:changed.length?"change":"preserve",aligned:[["o","o"],["q","q"]],changed});
   for(const [j,explicit] of [false,true].entries()){
     const clause=explicit?"mais 1 g para milho ou para abóbora":"mais 1 g";
     const e=row(210+i*20+j,"2 g de milho; 3 g de abóbora; "+clause+"; 4 g de aveia",modality,902);B.push(e);
     const b=atomic(e);
     function own(n,value,raw,key){const start=b.at;b.add(n+"qn","numeral",String(value));b.sep(n+"s1");b.add(n+"qu","unit","g");const measure={start,end:b.at};b.sep(n+"s2");b.add(n+"de","connector","de");const serving={start,end:b.at};b.sep(n+"s3");b.add(n+"name","name",raw);const scope={start,end:b.at};b.facts.push({id:n,kind:"owner",scope,name:n+"name",nameKey:key},qty(n+"q","owner",n,value,measure,scope,serving),{id:n+"connector",kind:"connector",scope,atom:n+"de",relation:n+"q"})}
     own("corn",2,"milho","milho");b.sep("break1","; ");own("pumpkin",3,"abóbora","abobora");b.sep("break2","; ");
     const start=b.at;b.add("op","increment","mais");b.sep("is1");const measureStart=b.at;b.add("incqn","numeral","1");b.sep("is2");b.add("incqu","unit","g");const measure={start:measureStart,end:b.at};
     if(explicit){b.sep("is3");const scope=b.add("dest","context","para milho ou para abóbora");b.facts.push({id:"destination",kind:"context",scope,atom:"dest",status:"unknown",reason:"mention-anchors-not-on-wire"})}
     const scope={start,end:b.at};b.facts.push({id:"inc",kind:"increment",scope,operator:"op",operand:null,binding:explicit?{status:"unresolved",reason:"owner_ambiguous",alternatives:[{owner:"corn",target:null},{owner:"pumpkin",target:null}]}:{status:"unresolved",reason:"owner_unknown",alternatives:[]}},qty("incq","increment","inc",1,measure,scope,null));b.sep("break3","; ");own("oat",4,"aveia","aveia");BL.push(b.done());
   }
   const left=BL.at(-1),right=BL.at(-2);BP.push({id:id(600+i),left:left.id,right:right.id,relation:"change",aligned:left.facts.map(f=>[f.id,right.facts.some(g=>g.id===f.id)?f.id:null]),changed:left.facts.flatMap((f,i)=>f.id==="inc"||f.id==="destination"?[i]:[])});
  }
  const Csrc=path.join(base,"linguisticLocalIngredientPolarity.preview.fixture.ts");
  const Cbytes=fs.readFileSync(Csrc);
  function packet(profile,entries,labels,name,extra={}){
   const inputs=json(entries),labelBytes=json(labels),lexiconSnapshot=json([]);
   const manifest=json({profile,schemaVersion:1,studyId:id(name==="A"?10001:10002),parserSha:sha,comparatorSha:sha,adrSha256,lockfileSha256,lexiconRevision,lexiconSha256:hash(lexiconSnapshot),inputsSha256:hash(inputs),labelsSha256:hash(labelBytes),caseCount:entries.length,...extra});
   return {name,profile,inputs,labels:labelBytes,lexiconSnapshot,manifest,pinnedManifestSha256:hash(manifest),parserCheckoutSha:sha,comparatorCheckoutSha:sha,adrSha256,lockfileSha256,expectedLexicalAtUtc:clock,readLabels:()=>labelBytes};
  }
  const a=packet("r3-material-proof-v2",A,{nonce:"1".repeat(64),rows:AL},"A");
  const b=packet("a3-generic-reference-v3",B,{nonce:"2".repeat(64),rows:BL,pairs:BP},"B",{lexicalAtUtc:clock});
  const cInputs=C.pairs.flatMap((x,i)=>[["com",x.positive],["sem",x.negative]].map(([operator,t],j)=>({id:id(300+i*10+j),rawText:t,modality:x.modality,operator})));
  const cReference=json({pairs:C.pairs,sourceFileSha256:hash(Cbytes),assertion:"assertScopedPolarity"});
  const cLex=json(C.roles),cProjection=json(cInputs.map(({operator,...x})=>({...x,sourceRef:"c1b:"+x.id})));
  const cManifest=json({protocol:"public-polarity-canonical-v1",checkout:sha,tree,adrSha256,lockfileSha256,referenceSha256:hash(cReference),lexiconSha256:hash(cLex),projectionSha256:hash(cProjection),count:cInputs.length,clock:"2026-12-22T00:00:00.000Z"});
  // All reference bytes and manifests are immutable before the first producer call.
  fs.mkdirSync(out);
  const save=(name,bytes)=>{fs.writeFileSync(path.join(out,name),bytes,{flag:"wx"});return {name,bytes:bytes.length,sha256:hash(bytes)}};
  const inventory=[];
  for(const p of [a,b])for(const n of ["inputs","labels","lexiconSnapshot","manifest"])inventory.push(save(p.name+"-"+n+".json",p[n]));
  inventory.push(save("C-reference.json",cReference),save("C-lexicon.json",cLex),save("C-inputs.json",cProjection),save("C-manifest.json",cManifest));
  const projectA=R3.prepareUnquantifiedMaterialProofInputs(a),projectB=G.prepareGenericReferenceInputsV3(b);
  const plan=json({version:2,manifestSha256:a.pinnedManifestSha256,projectionSha256:hash(json(projectA)),excludedFamilies:[],minima,pairs:AP});
  const alignment=json({version:2,planSha256:hash(plan),pairs:AA});
  const alignBinding={plan,pinnedPlanSha256:hash(plan),alignment,pinnedAlignmentSha256:hash(alignment),requiredCells:minima,protocolExcludedFamilies:[]};
  inventory.push(save("A-plan.json",plan),save("A-alignment.json",alignment),save("A-projection.json",json(projectA)),save("B-projection.json",json(projectB)));
  // Classification is defined from authored intent before capture, not wire output.
  const classMatrix = {
    A: A.map(e=>({id:e.id,modality:e.modality,classes:["separation","unequivocal-measure"]})),
    B: B.map(e=>({id:e.id,modality:e.modality,classes:e.semanticGroup===id(902)?
      ["unassigned-increment","unequivocal-measure"]:["unequivocal-measure","identity/quantity/preservation-contrast"]})),
    C: cInputs.map(e=>({id:e.id,modality:e.modality,classes:["local-polarity","independent-sibling"]})),
    existingSeparateWitness: {
      class:"same-ingredient-distinct-owners",modalities:["text","audio_transcript"],
      source:"semanticConservation1341.material-proof.test.ts: two locally measured occurrences of the same ingredient",
      scope:"existing-public-test-not-added-to-this-packet-denominator"
    },
  };
  inventory.push(save("public-class-matrix.json",json(classMatrix)));
  const frozen=json({authority:"PUBLIC_PRECAPTURE_PROTOCOL_ONLY",checkout:sha,tree,files:inventory,referenceAuthority:"PREEXISTING_PUBLIC_FIXTURES_AND_EX_ANTE_SINGLE_FACTOR_PUBLIC_IDENTITY_CONTROL",captureOrder:"A B C; no label passed to producer",cases:{A:A.length,B:B.length,C:cInputs.length},pairCounts:{A:AP.length,B:BP.length,C:C.pairs.length}});
  const frozenPin=save("frozen-protocol.json",frozen);
  for (const f of inventory) {
    const readback=fs.readFileSync(path.join(out,f.name));
    assert.equal(readback.length,f.bytes);assert.equal(hash(readback),f.sha256);
  }
  const pA=R3.preflightUnquantifiedMaterialProofReference(a),pPlan=R3.preflightProspectiveMaterialProof({...a,...alignBinding},"r3-material-proof-v2"),pB=G.preflightGenericReferenceV3(b);
  assert.equal(pA.caseCount,A.length);assert.equal(pB.caseCount,B.length);
  assert.equal(pB.pairCount,BP.length);assert.equal(cInputs.length,4);
  save("preflight.json",json({A:pA,APlan:pPlan,B:pB,C:{status:"PUBLIC_CANONICAL_ASSERTION_REFERENCE_FROZEN",pairCount:C.pairs.length,sourceSha256:hash(Cbytes)}}));
  const lex={load:async()=>[]};
  async function capture(p,projection,fn,runId){
   const rows=[];for(const {id,...req} of projection.inputs){const result=await fn({...req,lexiconRevision:projection.lexiconRevision,ownerUserId:null,locale:"pt-BR",now:new Date(clock)},lex);rows.push({id,result})}
   const outputs=json(rows),m=JSON.parse(p.manifest),receipt=json({profile:p.profile,schemaVersion:1,studyId:m.studyId,runId,parserSha:sha,manifestSha256:p.pinnedManifestSha256,outputsSha256:hash(outputs),...(p.name==="B"?{lexicalAtUtc:clock}:{})});
   save(p.name+"-outputs.json",outputs);save(p.name+"-receipt.json",receipt);assert.equal(hash(fs.readFileSync(path.join(out,p.name+"-outputs.json"))),hash(outputs));
   return {...p,outputs,receipt,pinnedReceiptSha256:hash(receipt),expectedRunId:runId};
  }
  const captureIdentity = { githubRunId: process.env.GITHUB_RUN_ID ?? null,
    githubRunAttempt: process.env.GITHUB_RUN_ATTEMPT ?? null,
    githubJob: process.env.GITHUB_JOB ?? null, verifiedHead: process.env.VERIFICATION_HEAD_SHA ?? null };
  const run = (route: string) => hash(json({sha,route,...captureIdentity})).slice(0,32);
  const labelBlindPins = p => ({name:p.name, profile:p.profile, manifest:p.manifest, pinnedManifestSha256:p.pinnedManifestSha256});
  const startedAt = new Date().toISOString();
  const sa={...a,...await capture(labelBlindPins(a),projectA,producer.diagnoseFoodMaterialUnquantifiedIncrements,run("A"))};
  const sb={...b,...await capture(labelBlindPins(b),projectB,producer.diagnoseFoodMaterialOwnerAlternatives,run("B"))};
  const cRows=[];
  for(const e of JSON.parse(cProjection.toString())){
   const result=await producer.inspectLocalIngredientPolarity({...C.source(e.rawText,e.modality),sourceRef:e.sourceRef},{load:async()=>C.roles});cRows.push({id:e.id,result});
  }
  const cOutput=json(cRows),cReceipt=json({protocol:"public-polarity-canonical-v1",checkout:sha,tree,manifestSha256:hash(cManifest),outputsSha256:hash(cOutput),runId:run("C")});
  save("C-outputs.json",cOutput);save("C-receipt.json",cReceipt);
  save("capture-completion.json",json({purpose:"PUBLIC_LOCAL_CAPTURE_RECEIPT",protocolSha256:frozenPin.sha256,checkout:sha,tree,receipts:{A:hash(sa.receipt),B:hash(sb.receipt),C:hash(cReceipt)},startedAt,completedAt:new Date().toISOString(),captureIdentity,authority:"PUBLIC_EXECUTION_RECEIPT_REQUIRES_GITHUB_ARTIFACT_AUTHENTICATION"}));
  // Compare only after all raw outputs and receipts are sealed.
  const reportA=R3.compareSealedUnquantifiedMaterialPairs(sa,alignBinding);
  const reportB=G.compareGenericReferenceV3(sb);
  const reportC=[];
  for(const [i,p] of C.pairs.entries()){
   let result="pass",error=null;
   try{for(const [j,op] of ["com","sem"].entries()){const entry=cInputs[i*2+j],actual=cRows[i*2+j].result;assert(actual.ok);assert(schemas.parseFoodMaterialObservationBatch(actual.observations).ok);C.assertScopedPolarity(actual,{...C.source(entry.rawText,entry.modality),sourceRef:"c1b:"+entry.id},p,op)}}
   catch(e){result="failed";error=String(e.message??e)}
   reportC.push({modality:p.modality,pair:i+1,result,error,authority:"existing-public-source-authored-assertScopedPolarity"});
  }
  save("A-report.json",json(reportA));save("B-report-private-trace-public-fixtures.json",json(reportB));save("C-report.json",json(reportC));save("B-aggregate.json",json(G.summarizeGenericReferenceV3(reportB)));
  const bc=G.summarizeGenericReferenceV3(reportB);
  const summary={status:"PUBLIC_PROTOCOL_PROOF_OBSERVED",notOfficialA3:true,checkout:sha,tree,protocolSha256:frozenPin.sha256,classMatrixSha256:hash(json(classMatrix)),A:{cases:A.length,totals:reportA.totals,pairs:reportA.pairResults},B:{cases:B.length,totals:bc.totals,foodComplete:bc.foodCompleteConditional,integralComplete:bc.integralEvidenceCompleteConditional,pairStatuses:bc.pairStatuses},C:reportC,limitations:["A report aggregate; independent fact-level audit needs sealed reference/raw bytes","B unsupported context/connectors remain in denominator","receipt requires external GitHub Actions authentication; local run is not attestation","public diagnostic only, no reserve"],reservedAccess:"NONE",productionEffects:"NOT_MEASURED"};
  save("summary.json",json(summary));
  // These assertions describe the public diagnostic result, not a semantic
  // release gate or an assertion that every relation is measurable.
  assert.deepEqual(reportA.totals,{verified:16,abstained:0,missing:0,mismatch:0,duplicate:0,extra:0});
  assert.equal(reportA.pairResults?.length,6);
  assert(reportA.pairResults?.every(p=>p.result==="pass"));
  assert.deepEqual(bc.totals,{PROVED:44,PROVED_PENDING:8,MISSING:0,MISMATCH:0,UNSUPPORTED:14});
  assert.equal(bc.foodCompleteConditional,14);
  assert.equal(bc.integralEvidenceCompleteConditional,10);
  assert.deepEqual(bc.pairStatuses,{PROVED_WIRE_RELATION_CONDITIONAL:8,NOT_MEASURED:2});
  assert(reportC.every(x=>x.result==="pass"));
  assert.equal(git("rev-parse","HEAD"),sha);
  return summary;
}

it("consolidates public A3 method proof, retaining all unsupported facts and unmeasured relationships", async () => {
  const parent = process.env.C3_EVIDENCE_OUTPUT_DIR;
  if (parent) fs.mkdirSync(parent, { recursive: true });
  const out = parent ? path.join(parent, "c1b-1341-public-viability") : path.join(fs.mkdtempSync(path.join(os.tmpdir(), "c1b-public-viability-")), "evidence");
  try {
    await publicProtocolEvidence(out);
  } finally {
    if (!parent) fs.rmSync(path.dirname(out), { recursive: true, force: true });
  }
});
