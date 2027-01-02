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


/** The 31/12 panel is now exposed: historical reference bytes only, never
 * another prospective attempt or an integral acceptance verdict. */
type RegressionCapture<T> = { id: string; result: T } | { id: string; error: string };
type RegressionObservation = schemas.FoodMaterialObservation | schemas.FoodMaterialClarificationObservation;
type RegressionSpan = { start: number; end: number };
type DecimalTarget = { id: string; sourceRef: string; rawText: string; modality: "text" | "audio_transcript";
  measure: RegressionSpan; ownerName: RegressionSpan; ownerKey: string; value: number; unit: string };
const sameRegressionSpan = (left: RegressionSpan | null | undefined, right: RegressionSpan) =>
  left?.start === right.start && left.end === right.end;
const intersectsRegressionSpan = (left: RegressionSpan | null | undefined, right: RegressionSpan) =>
  !!left && left.start < right.end && right.start < left.end;

async function regressionCapture<T>(id: string, operation: () => Promise<T>): Promise<RegressionCapture<T>> {
  try { return { id, result: await operation() }; }
  catch (error) { return { id, error: error instanceof Error ? error.message : String(error) }; }
}

function exposedDecimalTargets(reference: any): DecimalTarget[] {
  const targets: DecimalTarget[] = [];
  for (const row of reference.labels.rows) {
    const input = reference.inputs.find(entry => entry.id === row.id);
    for (const fact of row.facts.filter(f => f.kind === "quantity" && f.value === 35.5)) {
      const owner = row.facts.find(f => f.kind === "owner" && f.id === fact.target.id);
      assert.equal(fact.id, "measure1");
      assert.deepEqual(fact.target, { kind: "owner", id: "owner1" });
      assert.equal(fact.unitCode, "g");
      assert.deepEqual(fact.measure, { start: 15, end: 21 });
      assert.equal(input.text.slice(fact.measure.start, fact.measure.end), "35,5 g");
      assert.equal(owner.nameKey, "bolo de caneca");
      const atom = row.atoms.find(a => a.id === owner.name);
      assert.equal(atom.sourceRef, "c1b:" + row.id);
      assert.equal(input.text.slice(atom.span.start, atom.span.end), atom.literal);
      targets.push({ id: row.id, sourceRef: atom.sourceRef, rawText: input.text, modality: input.modality,
        measure: fact.measure, ownerName: atom.span, ownerKey: owner.nameKey, value: fact.value, unit: fact.unitCode });
    }
  }
  assert.equal(targets.length, 6);
  assert.equal(new Set(targets.map(target => target.id)).size, 6);
  for (const modality of ["text", "audio_transcript"]) assert.equal(targets.filter(target => target.modality === modality).length, 3);
  return targets;
}

function checkExposedDecimalRows(rows: readonly RegressionObservation[], target: DecimalTarget, pendingIds: ReadonlySet<string>) {
  const mismatches: string[] = [];
  let exactWholeWitnesses = 0, wholeClaims = 0, heldMeasures = 0;
  const correctMeasure = (anchor: schemas.FoodAnchor, value: unknown, unit: unknown) =>
    anchor.sourceRef === target.sourceRef && anchor.region === null && sameRegressionSpan(anchor.span, target.measure) &&
    value === target.value && unit === target.unit;
  for (const row of rows) {
    const surface = row.surfaceSpan;
    if (row.rawInput !== target.rawText || row.modality !== target.modality || surface.sourceRef !== target.sourceRef) {
      mismatches.push("row-source-or-modality");
      continue;
    }
    const name = row.evidence.filter(e => e.field === "identity.foodName" && e.anchor.sourceRef === target.sourceRef &&
      intersectsRegressionSpan(e.anchor.span, target.ownerName));
    const ownerExact = name.some(e => e.anchor.region === null && sameRegressionSpan(e.anchor.span, target.ownerName) &&
      e.value === target.rawText.slice(target.ownerName.start, target.ownerName.end)) &&
      row.identityHints.foodName === target.ownerKey;
    const whole = row.evidence.filter(e => e.field === "quantity.value");
    const touching = row.evidence.filter(e => (e.field === "quantity.value" || e.field === "material.amount") &&
      intersectsRegressionSpan(e.anchor.span, target.measure));
    for (const evidence of touching) {
      if (!correctMeasure(evidence.anchor, evidence.value, evidence.unit)) {
        mismatches.push("literal-value-unit-or-source");
        continue;
      }
      if (evidence.field === "quantity.value") {
        wholeClaims++;
        if (!ownerExact || row.quantityHints.value !== target.value || row.quantityHints.unit !== target.unit)
          mismatches.push("wrong-or-unproven-owner-or-hints");
        else if (pendingIds.has(row.observationId)) heldMeasures++;
        else exactWholeWitnesses++;
      } else {
        // An affected-only unresolved increment may conserve a literal
        // without proving a whole quantity. No bound ingredient/increment
        // may consume this authored whole-owner quantity.
        const pending = row.materialClaims.some(claim => claim.kind === "increment" &&
          claim.binding.status === "unresolved" && claim.unresolvedAmount?.evidenceId === evidence.evidenceId);
        if (!pending) mismatches.push("whole-quantity-used-as-material-amount");
        else heldMeasures++;
      }
    }
    // A numerical hint on this owner cannot silently borrow a sibling's
    // evidence; a sibling with its own nonintersecting span (e.g. 5 g) is not
    // a violation. Native schemas also require local whole-quantity evidence.
    if (row.quantityHints.value !== null &&
        (name.length > 0 || intersectsRegressionSpan(surface.span, target.measure) && whole.length === 0) &&
        !whole.some(e => correctMeasure(e.anchor, e.value, e.unit))) {
      mismatches.push("owner-hint-without-exact-quantity-proof");
    }
    if ("clarificationEvidence" in row && row.clarificationEvidence) {
      const measure = row.clarificationEvidence.measure;
      if (intersectsRegressionSpan(measure.anchor.span, target.measure)) {
        if (!correctMeasure(measure.anchor, measure.value, measure.unit)) mismatches.push("wrong-clarification-measure");
        else heldMeasures++;
      }
    }
  }
  if (wholeClaims > 1) mismatches.push("duplicate-whole-quantity-claim");
  return { status: mismatches.length ? "MISMATCH" : exactWholeWitnesses === 1 ? "EXACT_WITNESS_GUARD_ONLY" : "UNRESOLVED",
    exactWholeWitnesses, heldMeasures, mismatches };
}

it("requires literal owner evidence and a textual anchor for the exposed decimal witness", () => {
  // Guard-only synthetic rows, not wire-valid producer outputs or new panel cases.
  const rawText = "Bolo de caneca 35,5 g";
  const target: DecimalTarget = { id: "decimal-guard-control", sourceRef: "decimal-guard-control",
    rawText, modality: "text", ownerName: { start: 0, end: 14 }, ownerKey: "bolo de caneca",
    measure: { start: 15, end: 21 }, value: 35.5, unit: "g" };
  const anchor = (span: RegressionSpan, region: schemas.FoodAnchor["region"] = null) =>
    ({ sourceRef: target.sourceRef, span, region });
  const check = (value: string, region: schemas.FoodAnchor["region"] = null) =>
    checkExposedDecimalRows([{
      observationId: target.id, rawInput: rawText, modality: target.modality,
      surfaceSpan: anchor({ start: 0, end: rawText.length }),
      identityHints: { foodName: target.ownerKey }, quantityHints: { value: 35.5, unit: "g" },
      evidence: [
        { evidenceId: "owner", field: "identity.foodName", value, anchor: anchor(target.ownerName, region) },
        { evidenceId: "measure", field: "quantity.value", value: 35.5, unit: "g", anchor: anchor(target.measure) },
      ],
      materialClaims: [],
    } as RegressionObservation], target, new Set());
  assert.equal(check("Bolo de caneca").status, "EXACT_WITNESS_GUARD_ONLY");
  for (const wrong of [check("bolo de caneca"), check("Bolo diferente"),
    check("Bolo de caneca", { x: 0, y: 0, width: 1, height: 1 })]) {
    assert.equal(wrong.status, "MISMATCH");
    assert.equal(wrong.exactWholeWitnesses, 0);
    assert.deepEqual(wrong.mismatches, ["wrong-or-unproven-owner-or-hints"]);
  }
});

function regressionRows(result: { observations: RegressionObservation[]; affected?: { observationId: string; pendingObservation?: RegressionObservation }[] }): RegressionObservation[] {
  return [...result.observations, ...(result.affected ?? []).flatMap(row => row.pendingObservation ? [row.pendingObservation] : [])];
}

async function exposedPublicRegression(outputDirectory: string) {
  const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
  const checkout = git("rev-parse", "--show-toplevel"), head = git("rev-parse", "HEAD"), tree = git("rev-parse", "HEAD^{tree}");
  if (process.env.VERIFICATION_HEAD_SHA) assert.equal(head, process.env.VERIFICATION_HEAD_SHA);
  const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const json = (value: unknown) => Buffer.from(JSON.stringify(value));
  const fixture = path.join(checkout, "server/modules/foodIntelligenceV2/corpus/fixtures/semanticConservation1341.prospective-public.");
  const referenceBytes = fs.readFileSync(fixture + "reference.json"), authorReceiptBytes = fs.readFileSync(fixture + "receipt.json");
  assert.equal(hash(referenceBytes), "3730851a25ff2189e912c7c3d43956a4cef25de8d5f9aded9c92310dd242e385");
  assert.equal(hash(authorReceiptBytes), "c96b5aa92f7177dc0f2529d7b8ad410d3a01eb37288225a6cd3c1ffa49010375");
  const reference = JSON.parse(referenceBytes.toString("utf8"));
  const authorReceipt = JSON.parse(authorReceiptBytes.toString("utf8"));
  assert.equal(reference.purpose, "PUBLIC_SYNTHETIC_PROSPECTIVE_ONLY");
  assert.equal(authorReceipt.referenceSha256, hash(referenceBytes));
  assert.equal(authorReceipt.candidate, reference.candidate);
  assert.equal(reference.inputs.length, 28);
  const ids = reference.inputs.map(row => row.id);
  assert.equal(new Set(ids).size, 28);
  assert.deepEqual(reference.selection.map(row => row.id), ids);
  assert.deepEqual(reference.labels.rows.map(row => row.id), ids);
  assert.deepEqual(reference.authorPlan.cases.map(row => row.id), ids);
  assert.equal(reference.labels.pairs.length, 24);
  const denominators = { cases: 28, pairs: 24, representationNodes: 170, materialProjectionNodes: 144,
    structuralNodes: 26, historicalAuthorFacts: 142, historicalAuthorCrosswalk: "NOT_RECONSTRUCTED",
    polarityCases: 6, requiredClarifications: 6 };
  assert.equal(reference.labels.rows.reduce((sum, row) => sum + row.facts.length, 0), denominators.representationNodes);
  assert.equal(reference.authorPlan.denominators.materialFacts, denominators.materialProjectionNodes);
  assert.equal(reference.authorPlan.denominators.structuralFacts, denominators.structuralNodes);
  const selection = new Set(reference.selection.filter(row => row.localPolarity).map(row => row.id));
  assert.equal(selection.size, denominators.polarityCases);
  const inventory: { name: string; bytes: number; sha256: string }[] = [];
  fs.mkdirSync(outputDirectory);
  const save = (name: string, bytes: Buffer) => {
    const file = path.join(outputDirectory, name);
    fs.writeFileSync(file, bytes, { flag: "wx" });
    assert.equal(hash(fs.readFileSync(file)), hash(bytes));
    inventory.push({ name, bytes: bytes.length, sha256: hash(bytes) });
  };
  const clock = "2026-12-31T00:00:00.000Z", revision = "c1b-1341-prospective-public-2026-12-31-v1";
  const adrSha256 = hash(fs.readFileSync(path.join(checkout, "docs/design-docs/adr-food-intelligence-resolver-v2.md")));
  const lockfileSha256 = hash(fs.readFileSync(path.join(checkout, "pnpm-lock.yaml")));
  const inputs = json(reference.inputs), labels = json(reference.labels), lexiconSnapshot = json([]);
  const profile = G.genericReferenceProfileV3;
  const manifest = json({ profile, schemaVersion: 1, studyId: reference.studyId, parserSha: head, comparatorSha: head,
    adrSha256, lockfileSha256, lexiconRevision: revision, lexiconSha256: hash(lexiconSnapshot), inputsSha256: hash(inputs),
    labelsSha256: hash(labels), caseCount: reference.inputs.length, lexicalAtUtc: clock });
  const pins = { manifest, inputs, lexiconSnapshot, pinnedManifestSha256: hash(manifest),
    parserCheckoutSha: head, comparatorCheckoutSha: head, adrSha256, lockfileSha256, expectedLexicalAtUtc: clock };
  const identity = { purpose: "EXPOSED_PUBLIC_REGRESSION", head, tree, historicalCandidate: reference.candidate,
    historicalCandidateTree: reference.candidateTree, referenceSha256: hash(referenceBytes),
    githubRunId: process.env.GITHUB_RUN_ID ?? null, githubRunAttempt: process.env.GITHUB_RUN_ATTEMPT ?? null,
    githubJob: process.env.GITHUB_JOB ?? null, verifiedHead: process.env.VERIFICATION_HEAD_SHA ?? null, node: process.version };
  if (process.env.C3_EVIDENCE_OUTPUT_DIR) {
    assert(identity.githubRunId && identity.githubRunAttempt && identity.githubJob);
    assert.equal(identity.verifiedHead, head);
  }
  const startedAt = new Date().toISOString(), runId = hash(json({ identity, startedAt })).slice(0, 32);
  save("reference.json", referenceBytes); save("author-receipt.json", authorReceiptBytes);
  save("inputs.json", inputs); save("labels.json", labels); save("empty-lexicon.json", lexiconSnapshot);
  save("polarity-lexicon.json", json(C.roles)); save("manifest.json", manifest);
  save("identity.json", json(identity));
  const prepared = (() => {
    try {
      const projection = G.prepareGenericReferenceInputsV3(pins);
      assert.deepEqual(projection.inputs.map(row => row.id), ids);
      const preflight = G.preflightGenericReferenceV3({ ...pins, labels });
      assert.equal(preflight.caseCount, denominators.cases);
      assert.equal(preflight.pairCount, denominators.pairs);
      assert.equal(Object.values(preflight.counts).reduce((sum, value) => sum + value, 0), denominators.representationNodes);
      const targets = exposedDecimalTargets(reference);
      save("projection.json", json(projection)); save("preflight.json", json(preflight));
      return { projection, targets };
    } catch (error) {
      save("preflight-failure.json", json({ status: "NOT_RUN_REFERENCE_INVALID", identity, denominators,
        error: error instanceof Error ? error.message : String(error) }));
      save("inventory.json", json(inventory));
      throw error;
    }
  })();
  const { projection, targets } = prepared;
  const generic: RegressionCapture<Awaited<ReturnType<typeof producer.diagnoseFoodMaterialOwnerAlternatives>>>[] = [];
  const canonical: RegressionCapture<Awaited<ReturnType<typeof producer.diagnoseFoodMaterialClarificationEvidence>>>[] = [];
  const polarity: RegressionCapture<Awaited<ReturnType<typeof producer.inspectLocalIngredientPolarity>>>[] = [];
  const lex = { load: async () => [] };
  // The producer receives only the projected input, original fixed context and
  // lexical snapshot; the author labels are never supplied to its request.
  for (const { id, ...row } of projection.inputs) {
    const request = { ...row, ownerUserId: null, locale: "pt-BR", lexiconRevision: revision, now: new Date(clock) };
    generic.push(await regressionCapture(id, () => producer.diagnoseFoodMaterialOwnerAlternatives(request, lex)));
    canonical.push(await regressionCapture(id, () => producer.diagnoseFoodMaterialClarificationEvidence(request, lex)));
    if (selection.has(id)) {
      const polarityRequest = { ...request, ...(row.modality === "audio_transcript" ? { transcriptionConfidence: 0.61 } : {}) };
      polarity.push(await regressionCapture(id, () => producer.inspectLocalIngredientPolarity(polarityRequest, { load: async () => C.roles })));
    }
  }
  const outputs = json(generic);
  const receipt = json({ profile, schemaVersion: 1, studyId: reference.studyId, runId, parserSha: head,
    manifestSha256: hash(manifest), outputsSha256: hash(outputs), lexicalAtUtc: clock });
  save("generic-v3-outputs.json", outputs); save("canonical-r4-outputs.json", json(canonical));
  save("local-polarity-outputs.json", json(polarity)); save("capture-receipt.json", receipt);
  save("capture-completion.json", json({ identity, runId, startedAt, completedAt: new Date().toISOString(),
    generic: generic.length, canonical: canonical.length, polarity: polarity.length,
    outputsSha256: hash(outputs), receiptSha256: hash(receipt) }));
  const failures: string[] = [];
  const guards = [];
  const wireValidation = [];
  let report: ReturnType<typeof G.compareGenericReferenceV3> | null = null;
  try {
    assert.deepEqual(generic.map(row => row.id), ids);
    assert.deepEqual(canonical.map(row => row.id), ids);
    assert.deepEqual(polarity.map(row => row.id), [...selection]);
    assert(generic.every(row => "result" in row), "V3 producer error");
    report = G.compareGenericReferenceV3({ ...pins, outputs, receipt, pinnedReceiptSha256: hash(receipt),
      expectedRunId: runId, readLabels: () => labels });
    assert.equal(report.caseCount, denominators.cases);
    assert.equal(report.expected, denominators.representationNodes);
    assert.equal(report.pairResults.length, denominators.pairs);
    save("generic-v3-report.json", json(report)); save("generic-v3-aggregate.json", json(G.summarizeGenericReferenceV3(report)));
  } catch (error) {
    failures.push(error instanceof Error ? error.message : String(error));
    save("generic-v3-comparison-error.json", json({ status: "INCONCLUSIVE", denominator: denominators, failures }));
  }
  for (const [route, captured] of [["V3", generic], ["R4", canonical], ["polarity", polarity]] as const) {
    for (const capture of captured) {
      const target = targets.find(row => row.id === capture.id);
      try {
        assert("result" in capture, route + " producer error");
        assert("observations" in capture.result, route + " unsupported or invalid producer result");
        const rows = regressionRows(capture.result);
        const validated = route === "R4" ? schemas.parseFoodMaterialClarificationObservationBatch(rows) :
          schemas.parseFoodMaterialObservationBatch(rows);
        assert(validated.ok, route + " invalid canonical wire");
        if (target && route !== "polarity") {
          const pendingIds = new Set("affected" in capture.result ? capture.result.affected
            .flatMap(row => "pendingObservation" in row && row.pendingObservation ? [row.observationId] : []) : []);
          const guard = checkExposedDecimalRows(validated.value, target, pendingIds);
          // Affected-only R4 literal evidence is not an owner claim. It must
          // nevertheless conserve the exact measure if it intersects the target.
          if (route === "R4") {
            const r4 = canonical.find(row => row.id === capture.id);
            assert(r4 && "result" in r4);
            if ("affected" in r4.result) for (const affected of r4.result.affected) {
              if (!affected.writtenMeasureForClarification) continue;
              const measure = affected.writtenMeasureForClarification.measure;
              if (!intersectsRegressionSpan(measure.anchor.span, target.measure)) continue;
              if (measure.anchor.sourceRef !== target.sourceRef || measure.anchor.region !== null ||
                  !sameRegressionSpan(measure.anchor.span, target.measure) || measure.value !== target.value ||
                  measure.unit !== target.unit) guard.mismatches.push("wrong-affected-measure");
              else guard.heldMeasures++;
            }
          }
          if (guard.mismatches.length) guard.status = "MISMATCH";
          const comparison = route === "V3" ? report?.privateTrace.cases.find(row => row.caseId === target.id)?.facts
            .find(fact => fact.factId === "measure1")?.status ?? "NOT_MEASURED" : "NOT_MEASURED";
          guards.push({ caseId: target.id, route, ...guard, comparatorDisposition: comparison });
          if (guard.mismatches.length) failures.push(route + " decimal corruption: " + target.id);
        }
        wireValidation.push({ caseId: capture.id, route, status: "VALID_CANONICAL_WIRE" });
      } catch (error) {
        wireValidation.push({ caseId: capture.id, route, status: "NOT_MEASURED_TECHNICAL_FAILURE" });
        failures.push(route + " " + capture.id + ": " + (error instanceof Error ? error.message : String(error)));
        if (target && route !== "polarity") guards.push({ caseId: target.id, route, status: "NOT_MEASURED" });
      }
    }
  }
  if (generic.length !== denominators.cases || canonical.length !== denominators.cases ||
      polarity.length !== denominators.polarityCases || guards.length !== 12) failures.push("incomplete-regression-denominator");
  save("wire-validation.json", json(wireValidation));
  save("decimal-guard.json", json({ authority: "TECHNICAL_REGRESSION_ONLY", guards }));
  save("disposition.json", json({ purpose: "EXPOSED_PUBLIC_REGRESSION", identity, denominators, failures,
    regressionDisposition: failures.length ? "TECHNICAL_FAILURE_OR_CORRUPTION" : "KNOWN_DECIMAL_CORRUPTION_NOT_OBSERVED",
    semanticAcceptance: "NOT_DECLARED", historicalAdjudication: { proved: 6, wrong: 4, unproved: 132, completeCases: 0, completePairs: 0 },
    currentAuthorFactAdjudication: "NOT_MEASURED", currentR4AndPolarityAdjudication: "NOT_MEASURED",
    historicalAuthorCrosswalk: "NOT_RECONSTRUCTED", extrasAloneDoNotAdjudicateFalseLinks: true, cost: "NOT_MEASURED", latency: "NOT_MEASURED",
    productionEffects: "NOT_MEASURED", historicalReserve: "NOT_ACCESSED" }));
  save("inventory.json", json(inventory));
  assert.equal(git("rev-parse", "HEAD"), head);
  assert.equal(git("rev-parse", "HEAD^{tree}"), tree);
  assert.deepEqual(failures, [], "exposed public regression has technical failure or decimal corruption");
}

it("replays only the exposed 31/12 public regression, without claiming new prospectivity", async () => {
  const parent = process.env.C3_EVIDENCE_OUTPUT_DIR;
  if (parent) fs.mkdirSync(parent, { recursive: true });
  const out = parent ? path.join(parent, "c1b-1341-exposed-public-regression") :
    path.join(fs.mkdtempSync(path.join(os.tmpdir(), "c1b-exposed-public-regression-")), "evidence");
  try {
    await exposedPublicRegression(out);
  } finally {
    if (!parent) fs.rmSync(path.dirname(out), { recursive: true, force: true });
  }
});

/** Consolidated R4 public regression: the authored tokens, roles and facts
 * below are fixed before the producer runs. This is not a new prospect. */
type R4PublicClause =
  | { key:string; kind:"whole"; name:string; nameKey:string; numeral:string; value:number; unit:"g"|"ml" }
  | { key:string; kind:"measured"; name:string; nameKey:string; ingredient:string; meaning:string; numeral:string; value:number; unit:"g"|"ml" }
  | { key:string; kind:"affirmation"|"negation"; name:string; nameKey:string; ingredient:string; meaning:string }
  | { key:string; kind:"pending"; numeral:string; value:number; unit:"g"|"ml"; alternatives?:string[]; destination?:string }
  | { key:string; kind:"unassigned"; prefix:string; numeral:string; value:number; unit:"g"|"ml" };

function authoredR4Case(id:string,semanticGroup:string,modality:"text"|"audio_transcript",clauses:R4PublicClause[]) {
  const atoms:{id:string;sourceRef:string;span:{start:number;end:number};literal:string;role:string}[]=[];
  const facts:Record<string,unknown>[]=[];
  let text="";
  const append=(id:string,role:string,literal:string)=>{
    const start=text.length;text+=literal;const span={start,end:text.length};
    atoms.push({id,sourceRef:"c1b:"+caseId,span,literal,role});return span;
  };
  const caseId=id;
  for(const [i,clause] of clauses.entries()){
    const k=clause.key;
    const space=(suffix:string)=>append(k+suffix,"separator"," ");
    if(i)append(k+"break","separator","; ");
    const start=text.length;
    const measure=()=>{
      if(!("numeral" in clause))throw Error("author-measure");
      const start=append(k+"n","numeral",clause.numeral).start;space("ms");
      const end=append(k+"u","unit",clause.unit).end;return {start,end};
    };
    let extent:{start:number;end:number}|null=null,operator:{start:number;end:number}|null=null;
    if(clause.kind==="whole"){extent=measure();space("owner-gap");append(k+"name","name",clause.name);}
    else if(clause.kind==="pending"){
      operator=append(k+"op","increment","mais");space("operation-gap");extent=measure();
      if(clause.destination){space("destination-gap");const scope=append(k+"destination","context",clause.destination);
        facts.push({id:k+"context",kind:"context",scope,atom:k+"destination",status:"unknown",reason:"mention-anchors-not-on-wire"});}
    }else if(clause.kind==="unassigned"){const scope=append(k+"prefix","unknown",clause.prefix);
      facts.push({id:k+"unknown",kind:"unknown",scope,atom:k+"prefix",reason:"nominal-role-not-authorized"});
      space("prefix-gap");extent=measure();
    }else{
      append(k+"name","name",clause.name);space("operator-gap");
      operator=append(k+"op",clause.kind==="negation"?"negation":"connector",clause.kind==="negation"?"sem":"com");
      space("ingredient-gap");append(k+"ingredient","ingredient",clause.ingredient);
      if(clause.kind==="measured"){space("measure-gap");extent=measure();}
    }
    const scope={start,end:text.length};
    if("name" in clause)facts.push({id:k+"owner",kind:"owner",scope,name:k+"name",nameKey:clause.nameKey});
    if(clause.kind==="measured"||clause.kind==="affirmation"){
      facts.push({id:k+"claim",kind:"ingredient",scope,owner:k+"owner",ingredient:k+"ingredient",meaning:clause.meaning});
      facts.push({id:k+"connector",kind:"connector",scope:operator,atom:k+"op",relation:k+"claim"});
    }else if(clause.kind==="negation")
      facts.push({id:k+"claim",kind:"negation",scope,owner:k+"owner",operator:k+"op",ingredient:k+"ingredient",meaning:clause.meaning});
    else if(clause.kind==="pending")facts.push({id:k+"claim",kind:"increment",scope,operator:k+"op",operand:null,
      binding:{status:"unresolved",reason:clause.alternatives?"owner_ambiguous":"owner_unknown",
        alternatives:(clause.alternatives??[]).map(owner=>({owner:owner+"owner",target:null}))}});
    if(extent&&"numeral" in clause)facts.push({id:k+"amount",kind:"quantity",scope:extent,
      target:clause.kind==="whole"?{kind:"owner",id:k+"owner"}:clause.kind==="measured"?{kind:"ingredient",id:k+"claim"}:
        clause.kind==="pending"?{kind:"increment",id:k+"claim"}:{kind:"unassigned",id:null},
      status:"exact",alternatives:[],numeral:k+"n",unit:k+"u",portion:null,measure:extent,
      serving:clause.kind==="whole"?extent:null,value:clause.value,unitCode:clause.unit,reason:null});
  }
  return {input:{id,text,modality,split:"calibration" as const,semanticGroup},label:{id,atoms,facts}};
}

export async function publicConsolidatedR4Evidence(outputDirectory:string,syntheticTranscript=false) {
  const git=(...args:string[])=>execFileSync("git",args,{encoding:"utf8"}).trim();
  const checkout=git("rev-parse","--show-toplevel"),head=git("rev-parse","HEAD"),tree=git("rev-parse","HEAD^{tree}");
  if(process.env.VERIFICATION_HEAD_SHA)assert.equal(process.env.VERIFICATION_HEAD_SHA,head);
  const id=(n:number)=>n.toString(16).padStart(32,"0");
  const hash=(b:Uint8Array)=>createHash("sha256").update(b).digest("hex"),json=(x:unknown)=>Buffer.from(JSON.stringify(x));
  const clock="2026-11-27T00:00:00.000Z",revision=syntheticTranscript?
    "public-consolidated-r4-synthetic-transcript-regression":"public-consolidated-r4-regression";
  const studyId=id(syntheticTranscript?4001:4000);
  const whole=(key:string,name:string,nameKey:string,numeral:string,value:number):R4PublicClause=>({key,kind:"whole",name,nameKey,numeral,value,unit:"g"});
  const sugar=(key:string,name:string,nameKey:string,numeral:string,value:number):R4PublicClause=>
    ({key,kind:"measured",name,nameKey,ingredient:"açúcar",meaning:"açucar",numeral,value,unit:"g"});
  const polarity=(key:string,kind:"affirmation"|"negation",name:string,nameKey:string):R4PublicClause=>
    ({key,kind,name,nameKey,ingredient:"leite",meaning:"leite"});
  const increment=(key:string):R4PublicClause=>({key,kind:"pending",numeral:"1",value:1,unit:"g"});
  const cases:ReturnType<typeof authoredR4Case>[]=[];
  const add=(n:number,group:number,mode:"text"|"audio_transcript",clauses:R4PublicClause[])=>{
    cases.push(authoredR4Case(id(n),id(group),mode,clauses));return cases.at(-1)!;
  };
  const pairs:{id:string;left:string;right:string;relation:"preserve"|"change";aligned:[string,string][];changed:number[];
    materialRelation?:{slots:number[];relation:"preserve"|"change";changed:number[]}}[]=[];
  const pair=(n:number,left:ReturnType<typeof add>,right:ReturnType<typeof add>,change:string[],material=false)=>{
    const aligned=left.label.facts.map(f=>[String(f.id),String(f.id)] as [string,string]);
    const relation=change.length?"change" as const:"preserve" as const;
    const changed=aligned.flatMap(([key],i)=>change.includes(key)?[i]:[]);
    pairs.push({id:id(n),left:left.input.id,right:right.input.id,relation,aligned,changed,
      // The authored sugar clauses have exactly eight material/connector
      // slots (not derived from captures or selected by results).
      ...(syntheticTranscript&&material?{materialRelation:{slots:[0,1,2,3,4,5,6,7],relation,changed}}:{})});
  };
  const roles=["Crepe","Café","açúcar","leite"].map((term,i)=>({
    id:80+i,term,normalizedTerm:["crepe","cafe","acucar","leite"][i],kind:"alias_surface" as const,
    targetType:"food_variant" as const,targetRef:"fixture:public-role-"+i,locale:"pt-BR" as const,
    scope:"global" as const,userId:null,source:"imported" as const,status:"verified" as const,
    confidence:1,requiresClarification:false,current:true,validFrom:null,validTo:null,
  }));
  const assertPair=(report:ReturnType<typeof G.compareGenericReferenceR4>,n:number,status:string)=>
    assert.equal(report.pairResults.find(row=>row.id===id(n))?.status,status);
  for(const [i,mode] of (["text","audio_transcript"] as const).entries()){
    const n=1000+i*100;
    const a=add(n,2000,mode,[sugar("c","Crepe","crepe","5",5),sugar("f","Café","cafe","2,5",2.5)]);
    const b=add(n+1,2000,mode,[sugar("f","Café","cafe","dois e meio",2.5),sugar("c","Crepe","crepe","5",5)]);
    const c=add(n+2,2000,mode,[sugar("c","Crepe","crepe","6",6),sugar("f","Café","cafe","2,5",2.5)]);
    pair(3000+i*20,a,b,[],true);pair(3001+i*20,a,c,["camount"],true);
    add(n+3,2001,mode,[whole("n","Nabo","nabo","15",15),polarity("a","affirmation","Café","cafe"),
      polarity("b","negation","Crepe","crepe"),increment("p"),whole("q","Pequi","pequi","12",12)]);
    add(n+4,2002,mode,[whole("n","nabo","nabo","2",2),whole("q","quiabo","quiabo","3",3),
      {key:"p",kind:"pending",numeral:"1",value:1,unit:"g",alternatives:["n","q"],destination:"para nabo ou para quiabo"},
      whole("b","beterraba","beterraba","4",4)]);
    const d=add(n+5,2003,mode,[whole("n","Nabo","nabo","12",12),whole("q","Quiabo","quiabo","3",3)]);
    const e=add(n+6,2003,mode,[whole("q","Quiabo","quiabo","3",3),whole("n","Nabo","nabo","12",12)]);
    const f=add(n+7,2003,mode,[whole("n","Nabo","nabo","13",13),whole("q","Quiabo","quiabo","3",3)]);
    pair(3002+i*20,d,e,[]);pair(3003+i*20,d,f,["namount"]);
    add(n+8,2004,mode,[{key:"u",kind:"unassigned",prefix:"Nabo",numeral:"25,5",value:25.5,unit:"g"},
      {key:"v",kind:"unassigned",prefix:"Manga com mel",numeral:"3",value:3,unit:"g"}]);
  }
  const inputs=json(cases.map(row=>row.input)),labels=json({nonce:"4".repeat(64),rows:cases.map(row=>row.label),pairs});
  const lexiconSnapshot=json(roles),profile=G.genericReferenceProfileR4;
  const adrSha256=hash(fs.readFileSync(path.join(checkout,"docs/design-docs/adr-food-intelligence-resolver-v2.md")));
  const lockfileSha256=hash(fs.readFileSync(path.join(checkout,"pnpm-lock.yaml")));
  const syntheticTranscriptIds=syntheticTranscript?cases.filter(row=>row.input.modality==="audio_transcript").map(row=>row.input.id):undefined;
  const manifest=json({profile,schemaVersion:1,studyId,parserSha:head,comparatorSha:head,adrSha256,lockfileSha256,
    lexiconRevision:revision,lexiconSha256:hash(lexiconSnapshot),inputsSha256:hash(inputs),labelsSha256:hash(labels),
    caseCount:cases.length,lexicalAtUtc:clock,...(syntheticTranscriptIds?{syntheticTranscriptIds}:{})});
  const pins={manifest,inputs,lexiconSnapshot,pinnedManifestSha256:hash(manifest),parserCheckoutSha:head,
    comparatorCheckoutSha:head,adrSha256,lockfileSha256,expectedLexicalAtUtc:clock};
  fs.mkdirSync(outputDirectory);
  const inventory:{name:string;bytes:number;sha256:string}[]=[];
  const save=(name:string,bytes:Uint8Array)=>{
    const file=path.join(outputDirectory,name);fs.writeFileSync(file,bytes,{flag:"wx"});
    assert.equal(hash(fs.readFileSync(file)),hash(bytes));inventory.push({name,bytes:bytes.byteLength,sha256:hash(bytes)});
  };
  for(const [name,bytes] of [["inputs",inputs],["labels",labels],["lexicon",lexiconSnapshot],["manifest",manifest]] as const)
    save(name+".json",bytes);
  const projection=G.prepareGenericReferenceInputsR4(pins),preflight=G.preflightGenericReferenceR4({...pins,labels});
  assert.equal(preflight.caseCount,18);assert.equal(preflight.pairCount,8);
  assert.equal(preflight.materialPairCount,syntheticTranscript?4:undefined);
  assert.deepEqual(projection.syntheticTranscriptIds,syntheticTranscriptIds);
  save("preflight.json",json(preflight));save("projection.json",json(projection));
  const captureIdentity={head,tree,githubRunId:process.env.GITHUB_RUN_ID??null,
    githubRunAttempt:process.env.GITHUB_RUN_ATTEMPT??null,githubJob:process.env.GITHUB_JOB??null,
    verifiedHead:process.env.VERIFICATION_HEAD_SHA??null};
  const runId=hash(json(syntheticTranscript?{...captureIdentity,studyId}:captureIdentity)).slice(0,32);
  if(process.env.C3_EVIDENCE_OUTPUT_DIR){
    assert(captureIdentity.githubRunId&&captureIdentity.githubRunAttempt&&captureIdentity.githubJob);
    assert.equal(captureIdentity.verifiedHead,head);
  }
  const capture=async ({id,...input}:typeof projection.inputs[number])=>{
    const request={...input,ownerUserId:null,locale:"pt-BR" as const,lexiconRevision:revision,now:new Date(clock)};
    if(projection.syntheticTranscriptIds?.includes(id)){
      assert.equal(input.modality,"audio_transcript");
      const reader=producer.createPinnedLinguisticReader(roles,{ownerUserId:null,revision,lexicalAtUtc:clock});
      const context:producer.SyntheticR4TranscriptContext=Object.freeze({sourceRef:input.sourceRef,rawText:input.rawText,
        modality:"audio_transcript",ownerUserId:null,lexiconRevision:revision,lexicalAtUtc:clock,transcriptionConfidence:undefined,reader,
        lexiconSnapshotDigest:hash(lexiconSnapshot)});
      return {id,result:await producer.diagnoseFoodMaterialClarificationEvidence(request,reader,
        undefined,undefined,producer.TERMINAL_MATERIAL_CLAUSE_COMPOSITION,context)};
    }
    return {id,result:await producer.diagnoseFoodMaterialClarificationEvidence(request,{load:async()=>roles},
      undefined,undefined,producer.TERMINAL_MATERIAL_CLAUSE_COMPOSITION)};
  };
  const rows:Awaited<ReturnType<typeof capture>>[]=[];
  for(const input of projection.inputs)rows.push(await capture(input));
  const seal=(captured:unknown)=>{
    const outputs=json(captured),receipt=json({profile,schemaVersion:1,studyId,runId,parserSha:head,
      manifestSha256:hash(manifest),outputsSha256:hash(outputs),lexicalAtUtc:clock});
    return {...pins,outputs,receipt,pinnedReceiptSha256:hash(receipt),expectedRunId:runId,readLabels:()=>labels};
  };
  const sealed=seal(rows);
  save("outputs.json",sealed.outputs);save("receipt.json",sealed.receipt);
  save("capture-completion.json",json({purpose:syntheticTranscript?"EXPOSED_PUBLIC_SYNTHETIC_TRANSCRIPT_REGRESSION":"EXPOSED_PUBLIC_CONSOLIDATED_REGRESSION",captureIdentity,runId,
    count:rows.length,outputsSha256:hash(sealed.outputs),receiptSha256:hash(sealed.receipt)}));
  const report=G.compareGenericReferenceR4(sealed);
  save("report.json",json(report));
  assert.equal(report.caseCount,18);assert.equal(report.pairResults.length,8);
  assert.equal(report.expected,cases.reduce((count,row)=>count+row.label.facts.length,0));
  assert.equal(report.expected,120);
  // Six unsupported auxiliary facts per modality in the sugar group, plus
  // connector/context/unknown facts elsewhere. Transcript postposed owner
  // claims are missing by explicit authority restriction, never credited.
  assert.deepEqual(report.totals,syntheticTranscript?
    {PROVED:88,PROVED_PENDING:12,MISSING:0,MISMATCH:0,UNSUPPORTED:20}:
    {PROVED:70,PROVED_PENDING:12,MISSING:18,MISMATCH:0,UNSUPPORTED:20});
  assert.equal(report.extra,syntheticTranscript?0:6);
  assert.equal(report.materialPairCount,syntheticTranscript?4:undefined);
  if(syntheticTranscript){
    assert.deepEqual(report.materialPairResults?.map(p=>[p.id,p.slots,p.status]),
      [3000,3001,3020,3021].map(n=>[id(n),8,"PROVED_MATERIAL_RELATION_CONDITIONAL"]));
  }else assert.equal(report.materialPairResults,undefined);
  const resultAt=(r:typeof report,n:number,key:string)=>r.privateTrace?.cases.find(row=>row.caseId===id(n))?.facts.find(fact=>fact.factId===key)?.status;
  for(const i of [0,1]){
    const n=1000+i*100;
    for(const j of [0,1,2]){
      for(const key of ["cclaim","camount","fclaim","famount"])
        assert.equal(resultAt(report,n+j,key),i===0||syntheticTranscript?"PROVED":"MISSING");
      for(const key of ["cconnector","fconnector"])assert.equal(resultAt(report,n+j,key),"UNSUPPORTED");
    }
    for(const key of ["namount","aclaim","bclaim","qamount"])assert.equal(resultAt(report,n+3,key),"PROVED");
    for(const key of ["pclaim","pamount"]){
      assert.equal(resultAt(report,n+3,key),"PROVED_PENDING");
      assert.equal(resultAt(report,n+4,key),"PROVED_PENDING");
    }
    for(const key of ["uamount","vamount"])assert.equal(resultAt(report,n+8,key),"PROVED_PENDING");
    for(const key of ["uunknown","vunknown"])assert.equal(resultAt(report,n+8,key),"UNSUPPORTED");
    assertPair(report,3000+i*20,"NOT_MEASURED");assertPair(report,3001+i*20,"NOT_MEASURED");
    assertPair(report,3002+i*20,"PROVED_WIRE_RELATION_CONDITIONAL");assertPair(report,3003+i*20,"PROVED_WIRE_RELATION_CONDITIONAL");
  }
  // Re-sealing local synthetic mutated outputs is a comparator refutation,
  // never a replacement for originals or an independent acquisition.
  const rowAt=(captured:typeof rows,n:number)=>{
    const row=captured.find(row=>row.id===id(n))!;assert("observations" in row.result);return row.result;
  };
  const transplanted=structuredClone(rows);
  const recipient=rowAt(transplanted,1005).observations.find(row=>row.quantityHints.value===12)!;
  const donor=rowAt(transplanted,1006).observations.find(row=>row.quantityHints.value===12)!;
  const recipientAmount=recipient.evidence.find(e=>e.field==="quantity.value")!;
  const donorAmount=donor.evidence.find(e=>e.field==="quantity.value")!;
  assert.equal(recipientAmount.value,12);assert.equal(donorAmount.value,12);
  assert.equal(recipientAmount.unit,"g");assert.equal(donorAmount.unit,"g");
  assert(recipientAmount.anchor.span&&donorAmount.anchor.span&&recipient.rawInput&&donor.rawInput);
  assert.equal(recipient.rawInput.slice(recipientAmount.anchor.span.start,recipientAmount.anchor.span.end),"12 g");
  assert.equal(donor.rawInput.slice(donorAmount.anchor.span.start,donorAmount.anchor.span.end),"12 g");
  assert.notEqual(recipientAmount.anchor.sourceRef,donorAmount.anchor.sourceRef);
  assert.notDeepEqual(recipientAmount.anchor.span,donorAmount.anchor.span);
  // A valid equal-valued anchor from another source/occurrence is not a
  // witness for this item, even with identical count, value and unit.
  recipientAmount.anchor=structuredClone(donorAmount.anchor);
  assert.throws(()=>G.compareGenericReferenceR4(seal(transplanted)),/invalid-r4-wire|source-provenance|owner-provenance/);
  const wrong=structuredClone(rows),first=rowAt(wrong,1000).observations[0];
  const claim=first.materialClaims[0];assert(claim.kind==="ingredient"&&claim.amount);
  first.evidence.find(e=>e.evidenceId===claim.amount!.evidenceId)!.value=7;claim.amount.value=7;
  assert.equal(resultAt(G.compareGenericReferenceR4(seal(wrong)),1000,"camount"),"MISMATCH");
  const crossed=structuredClone(rows),owners=rowAt(crossed,1000).observations;
  // Keep each schema-valid source anchor and ID, but attach the other
  // owner's numeric amount. The material comparator must reject both.
  for(const [i,value] of [2.5,5].entries()){
    const owner=owners[i],claim=owner.materialClaims[0];assert(claim.kind==="ingredient"&&claim.amount);
    owner.evidence.find(e=>e.evidenceId===claim.amount!.evidenceId)!.value=value;claim.amount.value=value;
  }
  const crossedReport=G.compareGenericReferenceR4(seal(crossed));
  assert.equal(resultAt(crossedReport,1000,"camount"),"MISMATCH");
  assert.equal(resultAt(crossedReport,1000,"famount"),"MISMATCH");
  const polarityChanged=structuredClone(rows),negated=rowAt(polarityChanged,1003).observations
    .find(row=>row.materialClaims.some(claim=>claim.kind==="negation"))!;
  const negative=negated.materialClaims[0];assert(negative.kind==="negation");
  negated.materialClaims=[{kind:"ingredient",claimId:negative.claimId,binding:negative.binding,
    ingredient:negative.ingredient,amount:null}];
  negated.evidence=negated.evidence.filter(e=>e.evidenceId!==negative.operatorEvidenceId);
  assert.equal(resultAt(G.compareGenericReferenceR4(seal(polarityChanged)),1003,"bclaim"),"MISMATCH");
  const erased=structuredClone(rows),second=rowAt(erased,1000).observations[1];
  second.materialClaims=[];second.evidence=second.evidence.filter(e=>!e.field.startsWith("material."));
  assert.equal(resultAt(G.compareGenericReferenceR4(seal(erased)),1000,"famount"),"MISMATCH");
  const lost=structuredClone(rows),pending=rowAt(lost,1003);
  assert(!pending.ok&&pending.reason==="unproven-material");delete pending.affected[0].pendingObservation;
  assert.equal(resultAt(G.compareGenericReferenceR4(seal(lost)),1003,"pamount"),"MISSING");
  const forged=structuredClone(rows),literal=rowAt(forged,1008);
  assert(!literal.ok&&literal.reason==="unproven-material"&&literal.affected[0].terminalUnboundMeasure);
  literal.affected[0].terminalUnboundMeasure.measure.value=999;
  assert.throws(()=>G.compareGenericReferenceR4(seal(forged)),/terminal-literal-proof/);
  if(syntheticTranscript){
    const materialStatus=(r:typeof report,n:number)=>r.materialPairResults?.find(p=>p.id===id(n))?.status;
    assert.equal(materialStatus(crossedReport,3000),"NOT_MEASURED");
    assert.equal(materialStatus(G.compareGenericReferenceR4(seal(erased)),3001),"NOT_MEASURED");
    const extra=structuredClone(rows),member=extra.find(row=>row.id===id(1000))!;
    assert(member.result.ok);
    member.result={ok:false,reason:"unproven-material",observations:member.result.observations,
      affected:[{observationId:member.result.observations[0].observationId+"-extra",surfaceSpan:member.result.observations[0].surfaceSpan}]};
    assert.throws(()=>G.compareGenericReferenceR4(seal(extra)),/r4-source-partition/);
    // Local mutations rebind only their own synthetic test packet. The
    // original captured bytes and original full/integral labels stay sealed.
    const rebind=(newLabels:Uint8Array,selected:unknown)=>{
      const draft=JSON.parse(manifest.toString()) as Record<string,unknown>;
      if(selected===undefined)delete draft.syntheticTranscriptIds;else draft.syntheticTranscriptIds=selected;
      draft.labelsSha256=hash(newLabels);
      const nextManifest=json(draft),receipt=json({profile,schemaVersion:1,studyId,runId,parserSha:head,
        manifestSha256:hash(nextManifest),outputsSha256:hash(sealed.outputs),lexicalAtUtc:clock});
      return {...sealed,manifest:nextManifest,pinnedManifestSha256:hash(nextManifest),receipt,
        pinnedReceiptSha256:hash(receipt),labels:newLabels,readLabels:()=>newLabels};
    };
    const omitted=structuredClone(pairs);omitted[0].materialRelation!.slots=omitted[0].materialRelation!.slots.filter(slot=>slot!==2);
    const omittedLabels=json({nonce:"4".repeat(64),rows:cases.map(row=>row.label),pairs:omitted});
    assert.throws(()=>G.preflightGenericReferenceR4(rebind(omittedLabels,syntheticTranscriptIds)),/material-pair-incomplete-slots/);
    const wrongSlots=structuredClone(pairs);wrongSlots[1].materialRelation!.changed=[0];
    const wrongLabels=json({nonce:"4".repeat(64),rows:cases.map(row=>row.label),pairs:wrongSlots});
    assert.throws(()=>G.preflightGenericReferenceR4(rebind(wrongLabels,syntheticTranscriptIds)),/material-pair-declared-change/);
    const misaligned=structuredClone(pairs);misaligned[0].aligned.pop();
    assert.throws(()=>G.preflightGenericReferenceR4(rebind(json({nonce:"4".repeat(64),rows:cases.map(row=>row.label),pairs:misaligned}),
      syntheticTranscriptIds)),/pair-alignment/);
    for(const ids of [[id(1000)],[id(1999)],[id(1100),id(1100)]])
      assert.throws(()=>G.preflightGenericReferenceR4(rebind(labels,ids)),/synthetic-transcript-selection/);
    const unapproved=G.compareGenericReferenceR4(rebind(labels,undefined));
    assert.equal(resultAt(unapproved,1100,"camount"),"MISMATCH");
    assert.equal(materialStatus(unapproved,3020),"NOT_MEASURED");
    assert.equal(unapproved.materialPairCount,4);
  }
  save("inventory.json",json(inventory));
  assert.equal(git("rev-parse","HEAD"),head);assert.equal(git("rev-parse","HEAD^{tree}"),tree);
}

it("compares one canonical inactive R4 composition against authored public facts and distinct mutations", async ()=>{
  const parent=process.env.C3_EVIDENCE_OUTPUT_DIR;
  if(parent)fs.mkdirSync(parent,{recursive:true});
  const out=parent?path.join(parent,"c1b-1341-public-consolidated-r4"):
    path.join(fs.mkdtempSync(path.join(os.tmpdir(),"c1b-public-consolidated-r4-")),"evidence");
  try{await publicConsolidatedR4Evidence(out);}
  finally{if(!parent)fs.rmSync(path.dirname(out),{recursive:true,force:true});}
},120_000);

it("proves explicit synthetic transcript material relations without changing integral or legacy reports", async ()=>{
  const parent=process.env.C3_EVIDENCE_OUTPUT_DIR;
  if(parent)fs.mkdirSync(parent,{recursive:true});
  const out=parent?path.join(parent,"c1b-1341-public-consolidated-r4-synthetic-transcript"):
    path.join(fs.mkdtempSync(path.join(os.tmpdir(),"c1b-r4-synthetic-transcript-")),"evidence");
  try{await publicConsolidatedR4Evidence(out,true);}
  finally{if(!parent)fs.rmSync(path.dirname(out),{recursive:true,force:true});}
},120_000);


/** Public, predeclared natural-scope controls. Never a prospective panel. */
type NaturalClause = {
  key:string; name:string; meaning:string; numeral?:string; value?:number; unit?:"g"|"ml";
  ingredients?:{key:string; name:string; meaning:string}[]; negation?:{key:string; name:string; meaning:string};
} | {key:string; pending:string};
function authoredNaturalCase(id:string,semanticGroup:string,modality:"text"|"audio_transcript",clauses:NaturalClause[]){
  const atoms:{id:string;sourceRef:string;span:{start:number;end:number};literal:string;role:string}[]=[];
  const facts:Record<string,unknown>[]=[];let text="";
  const append=(key:string,role:string,literal:string)=>{
    const span={start:text.length,end:text.length+literal.length};text+=literal;
    atoms.push({id:key,sourceRef:"c1b:"+id,span,literal,role});return span;
  };
  const discourse=(key:string,literal:string)=>{
    const scope=append(key,"discourse",literal);
    facts.push({id:key+"fact",kind:"discourse",scope,atom:key,reason:"original-punctuation"});
  };
  const sep=(key:string)=>append(key,"separator"," ");
  for(const [i,clause] of clauses.entries()){
    const k=clause.key;
    if(i) discourse("gap"+i,("pending" in clause||"pending" in clauses[i-1])?". ":modality==="text"?" / ":", ");
    const start=text.length;
    if("pending" in clause){
      append(k+"op","increment","mais");sep(k+"space");append(k+"literal","ingredient",clause.pending);
      facts.push({id:k+"claim",kind:"increment",scope:{start,end:text.length},operator:k+"op",operand:k+"literal",
        binding:{status:"unresolved",reason:"owner_unknown",alternatives:[]}});
      continue;
    }
    append(k+"name","name",clause.name);
    let measure:{start:number;end:number}|undefined;
    if(clause.numeral!==undefined){
      discourse(k+"attachment",modality==="text"?" — ":", ");
      const from=append(k+"numeral","numeral",clause.numeral).start;
      sep(k+"unitspace");
      const end=append(k+"unit","unit",modality==="text"?clause.unit!:clause.unit==="ml"?"mililitros":"gramas").end;
      measure={start:from,end};
    }
    const children:{id:string;kind:string;owner:string;ingredient:string;meaning:string;operator?:string}[]=[];
    for(const [j,ingredient] of (clause.ingredients??[]).entries()){
      sep(ingredient.key+"before");
      const op=append(ingredient.key+"op","connector",j?"e":"com");
      sep(ingredient.key+"after");append(ingredient.key+"name","ingredient",ingredient.name);
      children.push({id:ingredient.key+"claim",kind:"ingredient",owner:k+"owner",
        ingredient:ingredient.key+"name",meaning:ingredient.meaning});
      facts.push({id:ingredient.key+"connector",kind:"connector",scope:op,atom:ingredient.key+"op",relation:ingredient.key+"claim"});
    }
    if(clause.negation){
      const child=clause.negation;sep(child.key+"before");append(child.key+"op","negation","sem");
      sep(child.key+"after");append(child.key+"name","ingredient",child.name);
      children.push({id:child.key+"claim",kind:"negation",owner:k+"owner",ingredient:child.key+"name",
        meaning:child.meaning,operator:child.key+"op"});
    }
    const scope={start,end:text.length};
    facts.push({id:k+"owner",kind:"owner",scope,name:k+"name",nameKey:clause.meaning});
    for(const child of children)facts.push({...child,scope});
    if(measure)facts.push({id:k+"amount",kind:"quantity",scope:measure,target:{kind:"owner",id:k+"owner"},
      status:"exact",alternatives:[],numeral:k+"numeral",unit:k+"unit",portion:null,measure,serving:measure,
      value:clause.value,unitCode:clause.unit,reason:null});
  }
  return {input:{id,text,modality,split:"calibration" as const,semanticGroup},label:{id,atoms,facts}};
}

type NaturalPacket={ studyId:string; inputs:{id:string;text:string;modality:"text"|"audio_transcript"}[];
  labels:unknown; lexicon:producer.GovernedLexiconEntry[]; lexicalAtUtc:string; lexiconRevision:string };
async function captureNaturalR4Packet(outputDirectory:string,packet:NaturalPacket,sourceIdentity?:{reference:Buffer;authorReceipt:Buffer}){
  const git=(...args:string[])=>execFileSync("git",args,{encoding:"utf8"}).trim();
  const checkout=git("rev-parse","--show-toplevel"),head=git("rev-parse","HEAD"),tree=git("rev-parse","HEAD^{tree}");
  if(process.env.VERIFICATION_HEAD_SHA)assert.equal(process.env.VERIFICATION_HEAD_SHA,head);
  const hash=(b:Uint8Array)=>createHash("sha256").update(b).digest("hex"),json=(x:unknown)=>Buffer.from(JSON.stringify(x));
  const {lexicalAtUtc:clock,lexiconRevision:revision,studyId}=packet;
  const inputs=json(packet.inputs),labels=json(packet.labels),lexiconSnapshot=json(packet.lexicon);
  const adrSha256=hash(fs.readFileSync(path.join(checkout,"docs/design-docs/adr-food-intelligence-resolver-v2.md")));
  const lockfileSha256=hash(fs.readFileSync(path.join(checkout,"pnpm-lock.yaml")));
  const syntheticTranscriptIds=packet.inputs.filter(row=>row.modality==="audio_transcript").map(row=>row.id);
  const naturalCompositionIds=packet.inputs.map(row=>row.id);
  const manifest=json({profile:G.genericReferenceProfileR4,schemaVersion:1,studyId,parserSha:head,comparatorSha:head,
    adrSha256,lockfileSha256,lexiconRevision:revision,lexiconSha256:hash(lexiconSnapshot),inputsSha256:hash(inputs),
    labelsSha256:hash(labels),caseCount:packet.inputs.length,lexicalAtUtc:clock,syntheticTranscriptIds,naturalCompositionIds});
  const pins={manifest,inputs,lexiconSnapshot,pinnedManifestSha256:hash(manifest),parserCheckoutSha:head,
    comparatorCheckoutSha:head,adrSha256,lockfileSha256,expectedLexicalAtUtc:clock};
  fs.mkdirSync(outputDirectory);const files:{name:string;bytes:number;sha256:string}[]=[];
  const save=(name:string,bytes:Buffer)=>{
    const file=path.join(outputDirectory,name);fs.writeFileSync(file,bytes,{flag:"wx"});
    assert.equal(hash(fs.readFileSync(file)),hash(bytes));files.push({name,bytes:bytes.length,sha256:hash(bytes)});
  };
  if(sourceIdentity){save("historical-reference.json",sourceIdentity.reference);save("historical-author-receipt.json",sourceIdentity.authorReceipt);}
  for(const [name,bytes] of [["inputs",inputs],["labels",labels],["lexicon",lexiconSnapshot],["manifest",manifest]] as const)
    save(name+".json",bytes);
  const preflight=G.preflightGenericReferenceR4({...pins,labels}),projection=G.prepareGenericReferenceInputsR4(pins);
  assert.deepEqual(projection.naturalCompositionIds,naturalCompositionIds);
  assert.deepEqual(projection.syntheticTranscriptIds,syntheticTranscriptIds);
  save("preflight.json",json(preflight));save("projection.json",json(projection));
  const identity={purpose:"EXPOSED_PUBLIC_NATURAL_R4_REGRESSION",head,tree,studyId,
    githubRunId:process.env.GITHUB_RUN_ID??null,githubRunAttempt:process.env.GITHUB_RUN_ATTEMPT??null,
    githubJob:process.env.GITHUB_JOB??null,verifiedHead:process.env.VERIFICATION_HEAD_SHA??null};
  if(process.env.C3_EVIDENCE_OUTPUT_DIR){
    assert(identity.githubRunId&&identity.githubRunAttempt&&identity.githubJob);assert.equal(identity.verifiedHead,head);
  }
  const startedAt=new Date().toISOString(),runId=hash(json(identity)).slice(0,32);
  const rows=[];
  for(const {id,...input} of projection.inputs){
    const request={...input,ownerUserId:null,locale:"pt-BR" as const,lexiconRevision:revision,now:new Date(clock)};
    const reader=producer.createPinnedLinguisticReader(packet.lexicon,{ownerUserId:null,revision,lexicalAtUtc:clock});
    const result=input.modality==="audio_transcript"
      ? await producer.diagnoseFoodMaterialClarificationEvidence(request,reader,undefined,undefined,
        producer.TERMINAL_MATERIAL_CLAUSE_COMPOSITION,Object.freeze({sourceRef:input.sourceRef,rawText:input.rawText,
          modality:"audio_transcript",ownerUserId:null,lexiconRevision:revision,lexicalAtUtc:clock,
          transcriptionConfidence:undefined,reader,lexiconSnapshotDigest:hash(lexiconSnapshot)}))
      : await producer.diagnoseFoodMaterialClarificationEvidence(request,reader,undefined,undefined,
        producer.TERMINAL_MATERIAL_CLAUSE_COMPOSITION);
    rows.push({id,result});
  }
  const seal=(captured:unknown)=>{
    const outputs=json(captured),receipt=json({profile:G.genericReferenceProfileR4,schemaVersion:1,studyId,runId,
      parserSha:head,manifestSha256:hash(manifest),outputsSha256:hash(outputs),lexicalAtUtc:clock});
    return {...pins,outputs,receipt,pinnedReceiptSha256:hash(receipt),expectedRunId:runId,readLabels:()=>labels};
  };
  const sealed=seal(rows);save("outputs.json",sealed.outputs);save("receipt.json",sealed.receipt);
  save("capture-completion.json",json({identity,runId,startedAt,completedAt:new Date().toISOString(),
    count:rows.length,outputsSha256:hash(sealed.outputs),receiptSha256:hash(sealed.receipt)}));
  const report=G.compareGenericReferenceR4(sealed);save("report.json",json(report));
  assert.equal(report.caseCount,packet.inputs.length);
  assert.equal(git("rev-parse","HEAD"),head);assert.equal(git("rev-parse","HEAD^{tree}"),tree);
  save("inventory.json",json({identity,files,authority:"PUBLIC_REGRESSION_NOT_PROSPECTIVE"}));
  return {report,rows,seal,pins,manifest,labels,syntheticTranscriptIds,naturalCompositionIds,preflight};
}

function naturalPublicPacket(){
  const id=(n:number)=>n.toString(16).padStart(32,"0");
  const terms=["Couve","Nabo","Cenoura","alho","coentro"];
  const lexicon=terms.map((term,i):producer.GovernedLexiconEntry=>({
    id:500+i,term,normalizedTerm:term.toLowerCase(),kind:"alias_surface",targetType:"food_variant",
    targetRef:"fixture:natural-regression-"+i,locale:"pt-BR",scope:"global",userId:null,source:"imported",
    status:"verified",confidence:1,requiresClarification:false,current:true,validFrom:null,validTo:null,
  }));
  const cases:ReturnType<typeof authoredNaturalCase>[]=[];
  const pairs:{id:string;left:string;right:string;relation:"preserve"|"change";aligned:[string|null,string|null][];
    changed:number[];materialRelation:{slots:number[];relation:"preserve"|"change";changed:number[]}}[]=[];
  const pair=(n:number,left:typeof cases[number],right:typeof cases[number],changes:string[])=>{
    const l=new Map(left.label.facts.map(f=>[String(f.id),f])),r=new Map(right.label.facts.map(f=>[String(f.id),f]));
    const aligned=[...new Set([...l.keys(),...r.keys()])].map(k=>[l.has(k)?k:null,r.has(k)?k:null] as [string|null,string|null]);
    const slots=aligned.flatMap(([a,b],i)=>[a&&l.get(a),b&&r.get(b)].some(f=>f&&f.kind!=="discourse")?[i]:[]);
    const changed=aligned.flatMap(([a,b],i)=>changes.includes(String(a??b))?[i]:[]);
    const relation=changes.length?"change" as const:"preserve" as const;
    pairs.push({id:id(n),left:left.input.id,right:right.input.id,relation,aligned,changed,
      materialRelation:{slots,relation,changed}});
  };
  for(const [i,mode] of (["text","audio_transcript"] as const).entries()){
    const n=7000+i*20;
    const common={numeral:mode==="text"?"12,5":"doze vírgula cinco",value:12.5,unit:"g" as const};
    const a={key:"a",name:"Couve",meaning:"couve",...common,
      ingredients:[{key:"garlic",name:"alho",meaning:"alho"},{key:"herb",name:"coentro",meaning:"coentro"}]};
    const b={key:"b",name:"Nabo",meaning:"nabo",...common};
    const c={key:"c",name:"Cenoura",meaning:"cenoura",numeral:mode==="text"?"8":"oito",value:8,unit:"g" as const,
      negation:{key:"neg",name:"alho",meaning:"alho"}};
    const p={key:"p",pending:"coentro"};
    const add=(num:number,clauses:NaturalClause[])=>{
      const row=authoredNaturalCase(id(num),id(701),mode,clauses);cases.push(row);return row;
    };
    const first=add(n,[a,b,p,c]),reordered=add(n+1,[b,a,p,c]);
    const changed=add(n+2,[{...a,ingredients:[a.ingredients[0]]},{...b,ingredients:[a.ingredients[1]]},p,c]);
    pair(8000+i*20,first,reordered,[]);
    pair(8001+i*20,first,changed,["herbclaim","herbconnector"]);
  }
  return {studyId:id(702),inputs:cases.map(c=>c.input),labels:{nonce:"7".repeat(64),rows:cases.map(c=>c.label),pairs},
    lexicon,lexicalAtUtc:"2027-01-02T00:00:00.000Z",lexiconRevision:"public-natural-r4-regression"};
}

async function naturalPublicEvidence(out:string){
  const packet=naturalPublicPacket();
  const result=await captureNaturalR4Packet(out,packet);
  const {report,rows,seal,pins}=result;
  assert.equal(report.caseCount,6);assert.equal(report.extra,0);
  assert.equal(report.totals.MISSING,0);assert.equal(report.totals.MISMATCH,0);
  assert.equal(report.foodCompleteConditional,6);
  assert.deepEqual(report.materialPairResults?.map(p=>p.status),Array(4).fill("PROVED_MATERIAL_RELATION_CONDITIONAL"));
  assert.deepEqual(report.pairResults.map(p=>p.status),Array(4).fill("NOT_MEASURED"));
  // Refute a re-sealed source-coherent but semantically incomplete pending
  // claim, not a second producer call or a new expected reference.
  const mutated=structuredClone(rows);
  const first=mutated[0].result;
  assert(!first.ok&&first.reason==="unproven-material");
  const pending=first.affected.find(row=>row.pendingObservation)?.pendingObservation;
  assert(pending);
  const claim=pending.materialClaims[0];
  assert(claim.kind==="increment"&&claim.ingredient);
  const ingredientId=claim.ingredient.evidenceId;
  claim.ingredient=null;pending.evidence=pending.evidence.filter(e=>e.evidenceId!==ingredientId);
  const adverse=G.compareGenericReferenceR4(seal(mutated));
  assert(adverse.totals.MISMATCH>0);
  assert.equal(adverse.materialPairResults?.filter(p=>p.status==="NOT_MEASURED").length,2);
  const bad=JSON.parse(result.manifest.toString());
  bad.naturalCompositionIds=[...result.naturalCompositionIds,result.naturalCompositionIds[0]];
  const manifest=Buffer.from(JSON.stringify(bad));
  assert.throws(()=>G.preflightGenericReferenceR4({...pins,manifest,pinnedManifestSha256:createHash("sha256").update(manifest).digest("hex"),labels:result.labels}),
    /natural-composition-selection/);
  const hash=(b:Uint8Array)=>createHash("sha256").update(b).digest("hex");
  const json=(x:unknown)=>Buffer.from(JSON.stringify(x));
  const original=seal(rows);
  const {naturalCompositionIds:_selection,...oldDialect}=JSON.parse(result.manifest.toString());
  const historicalManifest=json(oldDialect);
  const historicalReceipt=json({...JSON.parse(original.receipt.toString()),manifestSha256:hash(historicalManifest)});
  assert.throws(()=>G.compareGenericReferenceR4({...original,manifest:historicalManifest,
    pinnedManifestSha256:hash(historicalManifest),receipt:historicalReceipt,
    pinnedReceiptSha256:hash(historicalReceipt)}),/r4-source-partition/);
  // New source gate authenticates the exact rederived scopes, not just their
  // order. Expand into one separator without changing any ingredient/metric.
  const shifted=structuredClone(rows);
  const owner=shifted[0].result;
  assert("observations" in owner&&owner.observations.length>0);
  const span=owner.observations[0].surfaceSpan.span;
  assert(span);span.end++;
  assert.throws(()=>G.compareGenericReferenceR4(seal(shifted)),/r4-natural-source-partition/);
  // No older literal descriptor may be smuggled into a natural selection.
  const forged=structuredClone(rows);
  const pendingResult=forged[0].result;
  assert(!pendingResult.ok&&pendingResult.reason==="unproven-material");
  const affected=pendingResult.affected[0];
  const pendingId=affected.observationId;
  const raw=packet.inputs[0].text;
  const descriptor={profile:"terminal_unbound_metric_v1",writtenNominal:null,
    binding:{status:"unresolved",reason:"owner_unknown"},
    measure:{literal:"12,5 g",value:12.5,unit:"g",anchor:{sourceRef:"c1b:"+packet.inputs[0].id,
      region:null,span:{start:raw.indexOf("12,5 g"),end:raw.indexOf("12,5 g")+6}}}};
  const altered=forged.map(row=>row.id===forged[0].id?{...row,result:{...pendingResult,
    affected:pendingResult.affected.map(a=>a.observationId===pendingId?
      {observationId:a.observationId,surfaceSpan:a.surfaceSpan,terminalUnboundMeasure:descriptor}:a)}}:row);
  assert.throws(()=>G.compareGenericReferenceR4(seal(altered)),/r4-natural-affected-profile/);
  for(const newline of ["\r","\n"]){
    const alteredInputs=json(packet.inputs.map((row,i)=>i?row:{...row,text:row.text+newline}));
    const changedManifest=json({...JSON.parse(result.manifest.toString()),inputsSha256:hash(alteredInputs)});
    assert.throws(()=>G.prepareGenericReferenceInputsR4({...pins,inputs:alteredInputs,
      manifest:changedManifest,pinnedManifestSha256:hash(changedManifest)}),/natural-composition-selection/);
  }
}

it("conserves naturally separated R4 roles, coordinated ingredient links and named pending operands against public facts",async()=>{
  const parent=process.env.C3_EVIDENCE_OUTPUT_DIR;
  if(parent)fs.mkdirSync(parent,{recursive:true});
  const out=parent?path.join(parent,"c1b-1341-public-natural-r4"):
    path.join(fs.mkdtempSync(path.join(os.tmpdir(),"c1b-r4-natural-")),"evidence");
  try{await naturalPublicEvidence(out);}
  finally{if(!parent)fs.rmSync(path.dirname(out),{recursive:true,force:true});}
},120_000);


it("replays all exposed #1646 cases without changing its original authority or denominator",async()=>{
  const parent=process.env.C3_EVIDENCE_OUTPUT_DIR;
  if(parent)fs.mkdirSync(parent,{recursive:true});
  const out=parent?path.join(parent,"c1b-1341-exposed-1646-natural-regression"):
    path.join(fs.mkdtempSync(path.join(os.tmpdir(),"c1b-r4-exposed-1646-")),"evidence");
  try{
    const root=execFileSync("git",["rev-parse","--show-toplevel"],{encoding:"utf8"}).trim();
    const prefix=path.join(root,"server/modules/foodIntelligenceV2/corpus/fixtures/semanticConservation1341.independent-r4.exposed.");
    const reference=fs.readFileSync(prefix+"reference.json"),authorReceipt=fs.readFileSync(prefix+"receipt.json");
    const hash=(b:Uint8Array)=>createHash("sha256").update(b).digest("hex");
    assert.equal(hash(reference),"ca7e6e48e7838a158b4f5b8c7902e8332c8bb9afa50aaa7aa68d2fae85c768f2");
    assert.equal(hash(authorReceipt),"5d6e73387e3f30a59ee7ea8b3e36b3f6d594548c289a9860dcea99da6eda4ff0");
    const historical=JSON.parse(reference.toString("utf8")),receipt=JSON.parse(authorReceipt.toString("utf8"));
    assert.equal(receipt.referenceSha256,hash(reference));assert.equal(receipt.studyId,historical.studyId);
    assert.deepEqual(historical.auditPlan.denominators,{cases:24,families:4,facts:206,materialFacts:140,auxiliaryFacts:66,pairs:20});
    const roles:producer.GovernedLexiconEntry[]=historical.lexicon.map((row:Omit<producer.GovernedLexiconEntry,"validFrom"|"validTo">&
      {validFrom:string|null;validTo:string|null})=>({...row,validFrom:row.validFrom===null?null:new Date(row.validFrom),
      validTo:row.validTo===null?null:new Date(row.validTo)}));
    // Derived regression manifest ONLY; the original bytes/labels/roles are
    // preserved, and this study id is deliberately not the historic run.
    const packet:NaturalPacket={studyId:hash(Buffer.from("exposed-regression:"+historical.studyId)).slice(0,32),
      inputs:historical.inputs,labels:historical.labels,lexicon:roles,lexicalAtUtc:historical.lexicalAtUtc,lexiconRevision:historical.lexiconRevision};
    // Classify the independent original authority before capture, not the
    // producer outcome. The historic snapshot lacks ingredient/operand roles.
    const authorized=new Set(roles.map(row=>row.normalizedTerm));
    const roleKey=(literal:string)=>literal.toLowerCase().normalize("NFD").replace(/\p{M}/gu,"");
    const authorizedCases=new Set<string>();
    for(const row of historical.labels.rows){
      const atoms=new Map<string,{literal:string}>(row.atoms.map((atom:{id:string;literal:string}):[string,{literal:string}]=>[atom.id,atom]));
      const names=row.facts.flatMap((fact:{kind:string;name?:string;ingredient?:string;operand?:string})=>
        [fact.kind==="owner"?fact.name:fact.kind==="ingredient"||fact.kind==="negation"?fact.ingredient:fact.kind==="increment"?fact.operand:undefined]
          .filter(Boolean));
      if(names.every((name:string)=>authorized.has(roleKey(atoms.get(name)!.literal))))authorizedCases.add(row.id);
    }
    assert.equal(authorizedCases.size,12);
    const {report,rows,seal}=await captureNaturalR4Packet(out,packet,{reference,authorReceipt});
    assert.equal(rows.length,24);assert.equal(report.expected,206);
    assert.equal(report.pairResults.length,20);assert.equal(report.materialPairResults?.length,20);
    for(const captured of rows){
      if(authorizedCases.has(captured.id)){
        assert(captured.result.ok);
        const trace=report.privateTrace?.cases.find(row=>row.caseId===captured.id);
        assert(trace);
        const label=historical.labels.rows.find((row:{id:string})=>row.id===captured.id);
        assert(label);
        for(const fact of label.facts.filter((f:{kind:string})=>f.kind==="owner")){
          const atom=label.atoms.find((a:{id:string})=>a.id===fact.name);
          const quantity=label.facts.find((f:{kind:string;target?:{id:string}})=>f.kind==="quantity"&&f.target?.id===fact.id);
          const observed=captured.result.observations.filter(row=>row.evidence.some(e=>e.field==="identity.foodName"&&
            e.origin!=="catalog"&&e.value===atom.literal&&JSON.stringify(e.anchor.span)===JSON.stringify(atom.span)));
          assert.equal(observed.length,1);assert(quantity&&quantity.serving===null);
          const [row]=observed;
          assert.equal(row.quantityHints.value,quantity.value);assert.equal(row.quantityHints.unit,quantity.unitCode);
          assert(row.evidence.some(e=>e.field==="quantity.value"&&e.value===quantity.value&&e.unit===quantity.unitCode&&
            e.anchor.sourceRef===atom.sourceRef&&JSON.stringify(e.anchor.span)===JSON.stringify(quantity.measure)));
          // Historical author intentionally left serving unspecified. Raw
          // regression checks the written metric without granting comparator
          // credit that requires that separately declared serving span.
          assert.equal(trace.facts.find(f=>f.factId===fact.id)?.status,"UNSUPPORTED");
          assert.equal(trace.facts.find(f=>f.factId===quantity.id)?.status,"UNSUPPORTED");
        }
      }else{
        assert(!captured.result.ok&&captured.result.reason==="unproven-material");
        assert.equal(captured.result.observations.length,0);
        assert.equal(captured.result.affected.length,1);
        assert(!captured.result.affected[0].pendingObservation&&!captured.result.affected[0].terminalUnboundMeasure);
        const source=packet.inputs.find(row=>row.id===captured.id)!;
        assert.deepEqual(captured.result.affected[0].surfaceSpan.span,{start:0,end:source.text.length});
      }
    }
    // Explicit unresolved denominator: never turn the adverse first capture
    // into a passing prospect or grant the missing lexical authority.
    assert(report.totals.MISSING+report.totals.UNSUPPORTED>0);
    const shortened=structuredClone(rows);
    const denied=shortened.find(row=>!authorizedCases.has(row.id))!;
    assert(!denied.result.ok&&denied.result.reason==="unproven-material");
    const heldSpan=denied.result.affected[0].surfaceSpan.span;
    assert(heldSpan);heldSpan.end--;
    assert.throws(()=>G.compareGenericReferenceR4(seal(shortened)),/r4-natural-source-partition/);
  }finally{if(!parent)fs.rmSync(path.dirname(out),{recursive:true,force:true});}
},120_000);
