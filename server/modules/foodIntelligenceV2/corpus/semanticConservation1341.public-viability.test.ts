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
