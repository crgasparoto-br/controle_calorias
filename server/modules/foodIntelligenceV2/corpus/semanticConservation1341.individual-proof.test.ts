import { createHash } from "node:crypto";
import { describe,expect,it,vi } from "vitest";
import { diagnoseFoodMaterialUnquantifiedIncrements, type GovernedLexiconEntry } from "../linguisticComprehension";
import { individualMaterialProfile as profile, prepareIndividualMaterialProofInputs, preflightIndividualMaterialProofReference,
  compareSealedIndividualMaterialProof, individualMaterialProfileV2, prepareIndividualMaterialProofInputsV2,
  preflightIndividualMaterialProofReferenceV2, compareSealedIndividualMaterialProofV2 } from "./semanticConservation1341.individual-proof.test.support";
const json=(x:unknown)=>Buffer.from(JSON.stringify(x)), hash=(b:Uint8Array)=>createHash("sha256").update(b).digest("hex");
const ref={studyId:"a".repeat(32),parserSha:"b".repeat(40),comparatorSha:"c".repeat(40),
  adrSha256:"d".repeat(64),lockfileSha256:"e".repeat(64),lexiconRevision:"individual-public"};
const clock="2026-11-25T00:00:00.000Z",runId="f".repeat(32);
const lex=(term:string,id:number):GovernedLexiconEntry=>({term,normalizedTerm:term,id,locale:"pt-BR",scope:"global",userId:null,source:null,status:"verified",current:true,validFrom:null,validTo:null,confidence:null,requiresClarification:false,kind:"alias_surface",targetType:"food_variant",targetRef:"public-"+id});
const snapshot=[lex("bolo",1),lex("anis",2)];
const text="2 fatias de pão com 3 g de canela; bolo sem anis; mais 4 fatias; mais um pouco; 3 damascos";
function a(lit:string,from=0){const start=text.indexOf(lit,from);if(start<0)throw Error("authored literal");return {start,end:start+lit.length};}
const facts=[
  {kind:"ingredient-measured",scope:a("2 fatias de pão com 3 g de canela"),
    owner:{name:a("pão"),nameHint:"pao",whole:{status:"exact",value:2,unit:"fatia",measure:a("2 fatias"),serving:a("2 fatias de")}},
    ingredient:a("canela"),amount:{value:3,unit:"g",measure:a("3 g")}},
  {kind:"negation-local",scope:a("bolo sem anis"),owner:{name:a("bolo"),nameHint:"bolo",lexical:{entryId:1,variant:"public-1"},whole:{status:"absent"}},operator:a("sem"),ingredient:a("anis")},
  {kind:"pending-increment",scope:a("mais 4 fatias"),operator:a("mais"),amount:{value:4,unit:"fatia",measure:a("4 fatias")}},
  {kind:"pending-increment",scope:a("mais um pouco"),operator:a("mais",a("mais 4 fatias").end),amount:null},
  {kind:"independent-sibling",scope:a("3 damascos"),owner:{name:a("damascos"),nameHint:"damascos",whole:{status:"exact",value:3,unit:"un",measure:a("3",a("mais um pouco").end),serving:a("3",a("mais um pouco").end)}}},
];
const entry={id:"1".repeat(32),text,modality:"text" as const,split:"holdout",semanticGroup:"2".repeat(32)};
function packet(result:unknown, gold:unknown=facts, manifestClock=clock) {
  const inputs=json([entry]),lexiconSnapshot=json(snapshot),labels=json({nonce:"3".repeat(64),rows:[{id:entry.id,facts:gold}]}),outputs=json([{id:entry.id,result}]);
  const manifest=json({...ref,profile,schemaVersion:1,caseCount:1,lexicalAtUtc:manifestClock,inputsSha256:hash(inputs),lexiconSha256:hash(lexiconSnapshot),labelsSha256:hash(labels)});
  const receipt=json({profile,schemaVersion:1,studyId:ref.studyId,runId,parserSha:ref.parserSha,lexicalAtUtc:manifestClock,manifestSha256:hash(manifest),outputsSha256:hash(outputs)});
  return {...ref,inputs,lexiconSnapshot,labels,outputs,manifest,receipt,expectedRunId:runId,expectedLexicalAtUtc:clock,
    pinnedManifestSha256:hash(manifest),pinnedReceiptSha256:hash(receipt),parserCheckoutSha:ref.parserSha,comparatorCheckoutSha:ref.comparatorSha,readLabels:vi.fn(()=>labels)};
}
async function capture() {
  const {inputs}=prepareIndividualMaterialProofInputs(packet(null));
  const [{id,...surface}]=inputs;
  const result=await diagnoseFoodMaterialUnquantifiedIncrements({...surface,lexiconRevision:ref.lexiconRevision,locale:"pt-BR",ownerUserId:null,now:new Date(clock)}, {load:async()=>snapshot});
  if (result.ok||result.reason!=="unproven-material") throw Error("synthetic mixed fixture not representable");
  return result;
}
describe("A3 independent individual profile, public fictional fixtures",()=>{
  it("checks expected written values, owners and typed abstention without exposing labels to projection",async()=>{
    const pre=packet(null);
    expect(preflightIndividualMaterialProofReference(pre).caseCount).toBe(1);
    expect(prepareIndividualMaterialProofInputs(pre).inputs[0]).toEqual({id:entry.id,rawText:text,modality:"text",sourceRef:"c1b:"+entry.id});
    expect(pre.readLabels).not.toHaveBeenCalled();
    const report=compareSealedIndividualMaterialProof(packet(await capture()));
    expect(report).toMatchObject({expected:5,cases:1,completeCases:1,totals:{verified:3,abstained:2,missing:0,mismatch:0,duplicate:0,extra:0}});
    expect(JSON.stringify(report)).not.toContain(text);
  });
  it("does not credit omitted typed pending evidence or omitted independent owner",async()=>{
    const r=await capture(); r.affected[0].pendingObservation=undefined;
    r.observations.pop();
    const report=compareSealedIndividualMaterialProof(packet(r));
    expect(report.completeCases).toBe(0);expect(report.totals.missing).toBeGreaterThanOrEqual(2);
  });
  it("rejects an omitted authored scope before capture and bad clock before labels",()=>{
    expect(()=>preflightIndividualMaterialProofReference(packet(null,facts.slice(1)))).toThrow("label-coverage");
    const p=packet(null,facts,"2026-11-26T00:00:00.000Z");
    expect(()=>compareSealedIndividualMaterialProof(p)).toThrow("clock-pin");
    expect(p.readLabels).not.toHaveBeenCalled();
  });
  it("rejects crossed pending parent and unsafe pending promotion before labels",async()=>{
    const r=await capture();
    [r.affected[0].pendingObservation,r.affected[1].pendingObservation]=[r.affected[1].pendingObservation,r.affected[0].pendingObservation];
    const p=packet(r);expect(()=>compareSealedIndividualMaterialProof(p)).toThrow("pending-parent");
    expect(p.readLabels).not.toHaveBeenCalled();
    const next=await capture();next.observations.push(next.affected.shift()!.pendingObservation!);
    const q=packet(next);expect(()=>compareSealedIndividualMaterialProof(q)).toThrow("ordinary-pending");
    expect(q.readLabels).not.toHaveBeenCalled();
  });
});

function publicReference(raw:string,labels:unknown[] ){
  const entries=json([{...entry,text:raw}]),lexiconSnapshot=json([]),bytes=json({nonce:"4".repeat(64),rows:[{id:entry.id,facts:labels}]});
  const manifest=json({...ref,profile,schemaVersion:1,caseCount:1,lexicalAtUtc:clock,inputsSha256:hash(entries),lexiconSha256:hash(lexiconSnapshot),labelsSha256:hash(bytes)});
  return {...ref,manifest,inputs:entries,lexiconSnapshot,labels:bytes,pinnedManifestSha256:hash(manifest),parserCheckoutSha:ref.parserSha,comparatorCheckoutSha:ref.comparatorSha,expectedLexicalAtUtc:clock};
}
const locate=(raw:string,token:string,from=0)=>{const start=raw.indexOf(token,from);if(start<0)throw Error("literal");return {start,end:start+token.length};};
describe("public independently authored generalized reference, not parser capability",()=>{
  it("accepts written-number and decimal-comma facts in comma-delimited distinct scopes",()=>{
    const raw="café com uma colher de chá de açúcar, pudim com 2,5 g de açúcar";
    const first="café com uma colher de chá de açúcar",second="pudim com 2,5 g de açúcar";
    const owner=(name:string)=>({name:locate(raw,name),nameHint:name.normalize("NFD").replace(/[\u0300-\u036f]/gu,""),whole:{status:"absent"}});
    const facts=[
      {kind:"ingredient-measured",scope:locate(raw,first),owner:owner("café"),ingredient:locate(raw,"açúcar"),amount:{value:1,unit:"colher de chá",measure:locate(raw,"uma colher de chá")}},
      {kind:"ingredient-measured",scope:locate(raw,second),owner:owner("pudim"),ingredient:locate(raw,"açúcar",first.length),amount:{value:2.5,unit:"g",measure:locate(raw,"2,5 g")}},
    ];
    expect(preflightIndividualMaterialProofReference(publicReference(raw,facts)).caseCount).toBe(1);
    expect(()=>preflightIndividualMaterialProofReference(publicReference(raw,[facts[0],{...facts[1],ingredient:locate(raw,"açúcar")}]))).toThrow("label-anchor");
  });
  it("accepts multiple separately anchored facts under the same owner with a written whole amount",()=>{
    const raw="duas fatias de pão com 2,5 g de manteiga e 3 g de canela, sem açúcar";
    const scope={start:0,end:raw.length};
    const owner={name:locate(raw,"pão"),nameHint:"pao",whole:{status:"exact",value:2,unit:"fatia",measure:locate(raw,"duas fatias"),serving:locate(raw,"duas fatias de")}};
    const facts=[
      {kind:"food-owner",scope,owner},
      {kind:"ingredient-measured",scope,owner,ingredient:locate(raw,"manteiga"),amount:{value:2.5,unit:"g",measure:locate(raw,"2,5 g")}},
      {kind:"ingredient-measured",scope,owner,ingredient:locate(raw,"canela"),amount:{value:3,unit:"g",measure:locate(raw,"3 g")}},
      {kind:"negation-local",scope,owner,operator:locate(raw,"sem"),ingredient:locate(raw,"açúcar")},
    ];
    const pre=preflightIndividualMaterialProofReference(publicReference(raw,facts));
    expect(Object.values(pre.counts).reduce((a,b)=>a+b,0)).toBe(4);
    expect(()=>preflightIndividualMaterialProofReference(publicReference(raw,[...facts,facts[1]]))).toThrow("label-duplicate-fact");
  });
  it("rejects an unrepresented named pending operand and retains only explicit indefinite continuation",()=>{
    const raw="mais açúcar",scope={start:0,end:raw.length};
    expect(()=>preflightIndividualMaterialProofReference(publicReference(raw,[{kind:"pending-increment",scope,operator:locate(raw,"mais"),amount:null}]))).toThrow("individual-reference-unsupported-pending-operand");
    const vague="mais um pouco";
    expect(preflightIndividualMaterialProofReference(publicReference(vague,[{kind:"pending-increment",scope:{start:0,end:vague.length},operator:locate(vague,"mais"),amount:null}])).caseCount).toBe(1);
  });
});

describe("atomic reference coverage and controlled wire discrimination",()=>{
  it("does not let a broad scope conceal material or another owner",()=>{
    for(const raw of ["café com 3 g de açúcar","café, pudim"]){
      const owner={name:locate(raw,"café"),nameHint:"cafe",whole:{status:"absent"}};
      expect(()=>preflightIndividualMaterialProofReference(publicReference(raw,[{kind:"food-owner",scope:{start:0,end:raw.length},owner}]))).toThrow("label-uncovered-material");
    }
  });
  it("rejects a reused whole/ingredient numeric anchor and broad scopes crossing peer owners",()=>{
    const raw="café com 3 g de açúcar";
    const scope={start:0,end:raw.length};
    const amount={value:3,unit:"g",measure:locate(raw,"3 g")};
    const owner={name:locate(raw,"café"),nameHint:"cafe",whole:{status:"exact",...amount,serving:amount.measure}};
    expect(()=>preflightIndividualMaterialProofReference(publicReference(raw,[{kind:"ingredient-measured",scope,owner,ingredient:locate(raw,"açúcar"),amount}]))).toThrow("label-reused-atomic-anchor");
    const cross="café com 3 g de açúcar; pudim com 2 g de canela";
    const wide={start:0,end:cross.length};
    const cafe={name:locate(cross,"café"),nameHint:"cafe",whole:{status:"absent"}},pudim={name:locate(cross,"pudim"),nameHint:"pudim",whole:{status:"absent"}};
    expect(()=>preflightIndividualMaterialProofReference(publicReference(cross,[
      {kind:"ingredient-measured",scope:wide,owner:pudim,ingredient:locate(cross,"açúcar"),amount:{value:3,unit:"g",measure:locate(cross,"3 g")}},
      {kind:"ingredient-measured",scope:wide,owner:cafe,ingredient:locate(cross,"canela"),amount:{value:2,unit:"g",measure:locate(cross,"2 g")}},
    ]))).toThrow("label-cross-owner-association");
  });
  it("compares two independent material claims under one owner in a constructed synthetic wire (not parser equivalence)",async()=>{
    const captured=await capture();
    const row=structuredClone(captured.observations[0]);
    const [old]=row.materialClaims;
    if(old.kind!=="ingredient"||!old.amount)throw Error("public control not ingredient");
    const raw="2 fatias de pão com 3 g de canela e 3 g de canela";
    const first=locate(raw,"3 g de canela"),second=locate(raw,"3 g de canela",first.end);
    const scope={start:0,end:raw.length};
    const owner={name:locate(raw,"pão"),nameHint:"pao",whole:{status:"exact",value:2,unit:"fatia",measure:locate(raw,"2 fatias"),serving:locate(raw,"2 fatias de")}};
    const gold=[first,second].map(x=>({kind:"ingredient-measured",scope,owner,ingredient:locate(raw,"canela",x.start),amount:{value:3,unit:"g",measure:locate(raw,"3 g",x.start)}}));
    const copy=structuredClone(old);
    copy.claimId=old.claimId+"-two";
    const ingredient=row.evidence.find(e=>e.evidenceId===old.ingredient.evidenceId)!;
    const amount=row.evidence.find(e=>e.evidenceId===old.amount!.evidenceId)!;
    const move=(e:typeof ingredient,id:string)=>{
      const shifted=structuredClone(e);shifted.evidenceId=id;
      const original=shifted.anchor.span!;
      shifted.anchor.span={start:original.start+second.start-first.start,end:original.end+second.start-first.start};
      return shifted;
    };
    const i2=move(ingredient,ingredient.evidenceId+"-two"),a2=move(amount,amount.evidenceId+"-two");
    copy.ingredient.evidenceId=i2.evidenceId;
    copy.amount!.evidenceId=a2.evidenceId;
    a2.ingredientEvidenceId=i2.evidenceId;
    row.rawInput=raw;row.surfaceSpan.span=scope;
    row.materialClaims.push(copy);row.evidence.push(i2,a2);
    const ref=publicReference(raw,gold);
    const seal=(observation:typeof row)=>{
      const outputs=json([{id:entry.id,result:{diagnosticProfile:"r3-pending-increment-v2",ok:true,observations:[observation]}}]);
      const receipt=json({profile,schemaVersion:1,studyId:ref.studyId,runId,parserSha:ref.parserSha,lexicalAtUtc:clock,manifestSha256:ref.pinnedManifestSha256,outputsSha256:hash(outputs)});
      return {...ref,outputs,receipt,pinnedReceiptSha256:hash(receipt),expectedRunId:runId,readLabels:()=>ref.labels};
    };
    expect(compareSealedIndividualMaterialProof(seal(row))).toMatchObject({expected:2,completeCases:1,totals:{verified:2}});
    const omitted=structuredClone(row);omitted.materialClaims.pop();omitted.evidence=omitted.evidence.filter(e=>e.evidenceId!==i2.evidenceId&&e.evidenceId!==a2.evidenceId);
    expect(compareSealedIndividualMaterialProof(seal(omitted))).toMatchObject({expected:2,completeCases:0,totals:{verified:1,mismatch:1}});
  });
});

describe("nominal and revision boundaries",()=>{
  it("rejects source material concealed as a nominal owner or ingredient",()=>{
    const raw="café com açúcar";
    const scope={start:0,end:raw.length};
    const owner={name:scope,nameHint:"cafe com acucar",whole:{status:"absent"}};
    expect(()=>preflightIndividualMaterialProofReference(publicReference(raw,[{kind:"food-owner",scope,owner}]))).toThrow();
    const second="pão com 3 g de manteiga e 2 g de açúcar";
    const whole={start:0,end:second.length};
    const secondOwner={name:locate(second,"pão"),nameHint:"pao",whole:{status:"absent"}};
    expect(()=>preflightIndividualMaterialProofReference(publicReference(second,[{
      kind:"ingredient-measured",scope:whole,owner:secondOwner,
      ingredient:locate(second,"manteiga e 2 g de açúcar"),
      amount:{value:3,unit:"g",measure:locate(second,"3 g")},
    }]))).toThrow();
  });
  it("rejects a lexicon revision incompatible with the frozen transport grammar",()=>{
    const p=packet(null);
    const manifest=json({...JSON.parse(p.manifest.toString()),lexiconRevision:"revision with space"});
    expect(()=>prepareIndividualMaterialProofInputs({...p,manifest,pinnedManifestSha256:hash(manifest)})).toThrow();
  });
});

it("accepts a compound nominal only with an exact governed lexical witness",()=>{
  const raw="suco de uva", scope={start:0,end:raw.length};
  const owner={name:scope,nameHint:raw,whole:{status:"absent"},
    lexical:{entryId:9,variant:"public-9"}};
  const plain=publicReference(raw,[{kind:"food-owner",scope,owner}]);
  expect(()=>preflightIndividualMaterialProofReference(plain)).toThrow();
  const lexiconSnapshot=json([lex(raw,9)]);
  const manifest=json({...JSON.parse(plain.manifest.toString()),lexiconSha256:hash(lexiconSnapshot)});
  const candidate={...plain,lexiconSnapshot,manifest,pinnedManifestSha256:hash(manifest)};
  expect(preflightIndividualMaterialProofReference(candidate).caseCount).toBe(1);
});

function packetV2(raw:string,facts:unknown[],outsideFood:unknown[]=[],nominalAuthorities:unknown[]=[],lexical:GovernedLexiconEntry[]=[],result:unknown=null){
  const inputs=json([{...entry,text:raw}]),lexiconSnapshot=json(lexical);
  const labels=json({nonce:"6".repeat(64),rows:[{id:entry.id,facts,outsideFood,nominalAuthorities}]});
  const outputs=json([{id:entry.id,result}]);
  const manifest=json({...ref,profile:individualMaterialProfileV2,schemaVersion:1,caseCount:1,lexicalAtUtc:clock,
    inputsSha256:hash(inputs),lexiconSha256:hash(lexiconSnapshot),labelsSha256:hash(labels)});
  const receipt=json({profile:individualMaterialProfileV2,schemaVersion:1,studyId:ref.studyId,runId,parserSha:ref.parserSha,
    lexicalAtUtc:clock,manifestSha256:hash(manifest),outputsSha256:hash(outputs)});
  return {...ref,inputs,lexiconSnapshot,labels,outputs,manifest,receipt,expectedRunId:runId,expectedLexicalAtUtc:clock,
    pinnedManifestSha256:hash(manifest),pinnedReceiptSha256:hash(receipt),parserCheckoutSha:ref.parserSha,
    comparatorCheckoutSha:ref.comparatorSha,readLabels:vi.fn(()=>labels)};
}
const plainOwner=(raw:string,name:string)=>({name:locate(raw,name),nameHint:name,whole:{status:"absent"}});
const own=(raw:string,name:string)=>({kind:"food-owner",scope:locate(raw,name),owner:plainOwner(raw,name)});
describe("versioned individual reference v2, public authored examples only",()=>{
  it("requires explicit bounded nonfood discourse and preserves original input and v1 rejection",()=>{
    const raw="Por favor, goiaba";
    const gold=[own(raw,"goiaba")];
    const discourse={span:locate(raw,"Por favor"),literal:"Por favor",kind:"politeness"};
    expect(()=>preflightIndividualMaterialProofReference(publicReference(raw,gold))).toThrow("label-coverage");
    const p=packetV2(raw,gold,[discourse]);
    expect(preflightIndividualMaterialProofReferenceV2(p)).toMatchObject({profile:individualMaterialProfileV2,caseCount:1,
      counts:{"holdout/text/food-owner":1},operationUnmeasured:0,extendedPending:0});
    expect(prepareIndividualMaterialProofInputsV2(p).inputs[0].rawText).toBe(raw);
    expect(p.readLabels).not.toHaveBeenCalled();
    expect(()=>prepareIndividualMaterialProofInputs(p)).toThrow("manifest-shape");
    expect(()=>prepareIndividualMaterialProofInputsV2(packet(null))).toThrow("manifest-shape");
    expect(()=>preflightIndividualMaterialProofReferenceV2(packetV2(raw,gold))).toThrow("label-coverage");
    expect(()=>preflightIndividualMaterialProofReferenceV2(packetV2(raw,gold,[{...discourse,literal:"favor"}]))).toThrow("label-outside-food-anchor");
  });

  it("rejects a split UTF-16 boundary and overlapping nonfood/material scopes",()=>{
    const raw="Por favor😀, goiaba",span={start:0,end:"Por favor".length+1};
    expect(()=>preflightIndividualMaterialProofReferenceV2(packetV2(raw,[own(raw,"goiaba")],
      [{span,literal:raw.slice(span.start,span.end),kind:"politeness"}]))).toThrow("label-outside-food-anchor");
    const plain="Por favor, goiaba";
    expect(()=>preflightIndividualMaterialProofReferenceV2(packetV2(plain,[{...own(plain,"goiaba"),scope:{start:0,end:plain.length}}],
      [{span:locate(plain,"Por favor"),literal:"Por favor",kind:"politeness"}]))).toThrow("label-outside-food-anchor");
  });
  it.each(["3 g de","sem açúcar","integral","adicionar ao jantar","ontem","incerto","manga"] )(
    "cannot label omitted material, operational or ambiguous text as politeness: %s", clause=>{
    const raw=clause+", goiaba";
    expect(()=>preflightIndividualMaterialProofReferenceV2(packetV2(raw,[own(raw,"goiaba")],
      [{span:locate(raw,clause),literal:clause,kind:"politeness"}]))).toThrow("label-outside-food-unproven");
  });
  it("does not conceal a material atom in a wide fact scope beside admitted discourse",()=>{
    const raw="Por favor, goiaba com 3 g de anis";
    const fact={...own(raw,"goiaba"),scope:locate(raw,"goiaba com 3 g de anis")};
    expect(()=>preflightIndividualMaterialProofReferenceV2(packetV2(raw,[fact],
      [{span:locate(raw,"Por favor"),literal:"Por favor",kind:"politeness"}]))).toThrow("label-uncovered-material");
  });
  it("does not label a consumption clue as harmless discourse; explicitly reports it unmeasured",()=>{
    const raw="Eu comi goiaba", clue={span:locate(raw,"Eu comi"),literal:"Eu comi"};
    expect(()=>preflightIndividualMaterialProofReferenceV2(packetV2(raw,[own(raw,"goiaba")],[{...clue,kind:"politeness"}]))).toThrow("label-outside-food-unproven");
    const p=packetV2(raw,[own(raw,"goiaba")],[{...clue,kind:"operation-clue-unmeasured"}]);
    expect(preflightIndividualMaterialProofReferenceV2(p)).toMatchObject({operationUnmeasured:1});
  });

  it.each([["Por favor, ","Por favor","politeness",1,0],["Eu comi ","Eu comi","operation-clue-unmeasured",0,1]] as const)(
    "reports separate discourse/operation status even when all material facts are proved: %s",async(prefix,literal,kind,complete,operation)=>{
    // Construct a public test wire by shifting the existing public fixture's
    // coordinates. This is not evidence that a producer emits this wire.
    const result=await capture();
    const raw=prefix+text;
    const shift=(value:unknown)=>JSON.parse(JSON.stringify(value,(key,v)=>{
      if(key==="rawInput")return raw;
      if(v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).length===2&&
        Number.isInteger(v.start)&&Number.isInteger(v.end))return {start:v.start+prefix.length,end:v.end+prefix.length};
      return v;
    }));
    const p=packetV2(raw,shift(facts),[{span:{start:0,end:literal.length},literal,kind}],[],snapshot,shift(result));
    expect(compareSealedIndividualMaterialProofV2(p)).toMatchObject({expected:5,completeCases:complete,operationUnmeasured:operation,
      totals:{verified:3,abstained:2,missing:0,mismatch:0,duplicate:0,extra:0}});
  });
  it("requires an independently pinned exact governed compound/hyphen witness, not a plausible spelling",()=>{
    const raw="erva-doce",span=locate(raw,raw),authority={span,literal:raw,entryId:99,variant:"public-99"};
    const fact={...own(raw,raw),owner:{...plainOwner(raw,raw),lexical:{entryId:99,variant:"public-99"}}};
    expect(()=>preflightIndividualMaterialProofReferenceV2(packetV2(raw,[fact],[],[authority]))).toThrow("label-nominal-exact-authority");
    const governed=[lex(raw,99)];
    expect(preflightIndividualMaterialProofReferenceV2(packetV2(raw,[fact],[],[authority],governed)).caseCount).toBe(1);
    expect(()=>preflightIndividualMaterialProofReferenceV2(packetV2(raw,[fact],[],[],governed))).toThrow("label-nominal-compound-without-authority");
    expect(()=>preflightIndividualMaterialProofReferenceV2(packetV2(raw,[fact],[],[{...authority,entryId:98}],governed))).toThrow("label-nominal-exact-authority");
    expect(()=>preflightIndividualMaterialProofReferenceV2(packetV2(raw,[fact],[],[authority],[lex(raw,99),lex(raw,100)]))).toThrow("label-lexical-role");
    const qualifier="bolo-integral";
    const q={...own(qualifier,qualifier),owner:{...plainOwner(qualifier,qualifier),lexical:{entryId:101,variant:"public-101"}}};
    expect(()=>preflightIndividualMaterialProofReferenceV2(packetV2(qualifier,[q],[],[
      {span:locate(qualifier,qualifier),literal:qualifier,entryId:101,variant:"public-101"}],[lex(qualifier,101)]))).toThrow("label-nominal-material-qualifier");
  });
  it("preserves pending measure, operand and alternative owner occurrences in reference; rejects invented/spurious alternatives",()=>{
    const raw="goiaba; manga; mais 2 g de anis";
    const owners=[own(raw,"goiaba"),own(raw,"manga")];
    const pending={kind:"pending-increment-extended",scope:locate(raw,"mais 2 g de anis"),operator:locate(raw,"mais"),operatorLiteral:"mais",operatorKind:"additive",
      amount:{value:2,unit:"g",measure:locate(raw,"2 g")},operand:locate(raw,"anis"),
      binding:{reason:"owner_ambiguous",alternatives:owners.map(o=>o.owner.name)}};
    expect(preflightIndividualMaterialProofReferenceV2(packetV2(raw,[...owners,pending])).counts)
      .toMatchObject({"holdout/text/food-owner":2,"holdout/text/pending-increment-extended":1});
    const bad={...pending,binding:{...pending.binding,alternatives:[owners[0].owner.name,pending.operand]}};
    expect(()=>preflightIndividualMaterialProofReferenceV2(packetV2(raw,[...owners,bad]))).toThrow("label-pending-owner-alternatives");
    const omitted={...pending,operand:undefined};
    expect(()=>preflightIndividualMaterialProofReferenceV2(packetV2(raw,[...owners,omitted]))).toThrow("label-pending-local-coverage");
    const broad={...pending,scope:{start:0,end:raw.length}};
    expect(()=>preflightIndividualMaterialProofReferenceV2(packetV2(raw,[...owners,broad]))).toThrow("label-pending-local-coverage");
    const wrong={...pending,amount:{...pending.amount,value:3}};
    expect(()=>preflightIndividualMaterialProofReferenceV2(packetV2(raw,[...owners,wrong]))).toThrow("label-measure");
  });
  it("does not credit an ordinary R3 typed abstention for an authored alternative owner set, or remove its denominator",async()=>{
    const extended={...facts[2],kind:"pending-increment-extended",operatorLiteral:"mais",operatorKind:"additive",
      binding:{reason:"owner_ambiguous",alternatives:[a("pão"),a("bolo")]}};
    const gold=[facts[0],facts[1],extended,...facts.slice(3)];
    const result=await capture(); // existing public producer fixture, not reserve
    const p=packetV2(text,gold,[],[],snapshot,result);
    const report=compareSealedIndividualMaterialProofV2(p);
    expect(report).toMatchObject({expected:5,cases:1,completeCases:0,unsupportedReferenceFacts:1,
      totals:{verified:3,abstained:1,mismatch:1,missing:0,extra:0}});
    const missing=structuredClone(result);
    missing.affected[0].pendingObservation=undefined;
    const absent=compareSealedIndividualMaterialProofV2(packetV2(text,gold,[],[],snapshot,missing));
    expect(absent).toMatchObject({expected:5,completeCases:0,unsupportedReferenceFacts:1,totals:{missing:1,abstained:1}});
    const falseWire=structuredClone(result);
    const claim=falseWire.affected[0].pendingObservation!.materialClaims[0];
    if(claim.kind!=="increment"||claim.binding.status!=="unresolved")throw Error("public fixture not pending");
    claim.binding.candidateObservationIds=[falseWire.observations[0].observationId];
    expect(()=>compareSealedIndividualMaterialProofV2(packetV2(text,gold,[],[],snapshot,falseWire))).toThrow(/invalid-wire|pending-authority/u);
    const v1Receipt=packet(result).receipt;
    const crossed={...p,receipt:v1Receipt,pinnedReceiptSha256:hash(v1Receipt)};
    expect(()=>compareSealedIndividualMaterialProofV2(crossed)).toThrow("receipt-shape");
    expect(crossed.readLabels).toHaveBeenCalledTimes(1); // prior valid comparison only, no new reference read
  });

  it.each([["Por favor, arroz","Por favor","politeness"],["arroz, por favor","por favor","politeness"],
    ["Eu comi, arroz","Eu comi","operation-clue-unmeasured"]] as const)(
    "rejects a governed literal crossing a declared outside-food boundary: %s",(raw,literal,kind)=>{
    const outside={span:locate(raw,literal),literal,kind};
    expect(preflightIndividualMaterialProofReferenceV2(packetV2(raw,[own(raw,"arroz")],[outside])).caseCount).toBe(1);
    expect(()=>preflightIndividualMaterialProofReferenceV2(packetV2(raw,[own(raw,"arroz")],[outside],[],[lex(raw.toLowerCase(),71)])))
      .toThrow("label-outside-food-unproven");
  });
  it("can retain an explicit past consumption clue as unmeasured, distinct from literal food measure",()=>{
    const raw="Almocei 10 g de kiwi.",literal="Almocei";
    const fact={...own(raw,"kiwi"),scope:locate(raw,"10 g de kiwi"),
      owner:{...plainOwner(raw,"kiwi"),whole:{status:"exact",value:10,unit:"g",measure:locate(raw,"10 g"),serving:locate(raw,"10 g de")}}};
    expect(()=>preflightIndividualMaterialProofReference(publicReference(raw,[fact]))).toThrow("label-coverage");
    expect(preflightIndividualMaterialProofReferenceV2(packetV2(raw,[fact],[{span:locate(raw,literal),literal,kind:"operation-clue-unmeasured"}])))
      .toMatchObject({caseCount:1,operationUnmeasured:1});
  });
  it.each(["Adicionar","ontem","no jantar","sem açúcar"])("does not treat nonconsumption or material clues as the bounded past operation: %s",literal=>{
    const raw=literal+" goiaba";
    expect(()=>preflightIndividualMaterialProofReferenceV2(packetV2(raw,[own(raw,"goiaba")],
      [{span:locate(raw,literal),literal,kind:"operation-clue-unmeasured"}]))).toThrow("label-outside-food-unproven");
  });
  it("preserves alternative additive marker and uncertain portion without converting them into a measured amount",()=>{
    const raw="a mais um punhado de anis";
    const pending={kind:"pending-increment-extended",scope:locate(raw,raw),operator:locate(raw,"a mais"),
      operatorLiteral:"a mais",operatorKind:"additive",amount:null,operand:locate(raw,"anis"),
      indefinite:{span:locate(raw,"um punhado"),literal:"um punhado",kind:"uncertain-portion"},binding:{reason:"owner_unknown"}};
    expect(preflightIndividualMaterialProofReferenceV2(packetV2(raw,[pending]))).toMatchObject({caseCount:1,extendedPending:1});
    expect(()=>preflightIndividualMaterialProofReferenceV2(packetV2(raw,[{...pending,operatorLiteral:"mais"}]))).toThrow("label-increment-anchor");
    for(const falseMarker of ["sem","adicionar"]){
      const badRaw=falseMarker+" um punhado de anis";
      const fact={...pending,scope:locate(badRaw,badRaw),operator:locate(badRaw,falseMarker),operatorLiteral:falseMarker,
        operand:locate(badRaw,"anis"),indefinite:{...pending.indefinite,span:locate(badRaw,"um punhado")}};
      expect(()=>preflightIndividualMaterialProofReferenceV2(packetV2(badRaw,[fact]))).toThrow("label-increment-anchor");
    }
    const badRaw="a mais integral de anis";
    const bad={...pending,scope:locate(badRaw,badRaw),operand:locate(badRaw,"anis"),
      indefinite:{...pending.indefinite,span:locate(badRaw,"integral"),literal:"integral"}};
    expect(()=>preflightIndividualMaterialProofReferenceV2(packetV2(badRaw,[bad]))).toThrow("label-increment-anchor");
  });
  it("requires exact independent governed unit witness to retain an unresolved numeric measure",()=>{
    const raw="mais 2 conchas de anis";
    const measure={measure:locate(raw,"2 conchas"),literal:"2 conchas",numeral:locate(raw,"2"),unit:locate(raw,"conchas"),
      value:2,entryId:101,targetRef:"public-101",reason:"governed-unit-without-canonical-proof"};
    const pending={kind:"pending-increment-extended",scope:locate(raw,raw),operator:locate(raw,"mais"),
      operatorLiteral:"mais",operatorKind:"additive",amount:null,operand:locate(raw,"anis"),
      unresolvedUnitMeasure:measure,binding:{reason:"owner_unknown"}};
    const row:GovernedLexiconEntry={...lex("conchas",101),kind:"unit_term",targetType:"canonical_term"};
    expect(preflightIndividualMaterialProofReferenceV2(packetV2(raw,[pending],[],[],[row])))
      .toMatchObject({caseCount:1,extendedPending:1});
    for(const wrong of [{value:3},{entryId:102},{literal:"2"},{targetRef:"wrong"}]){
      expect(()=>preflightIndividualMaterialProofReferenceV2(packetV2(raw,[{...pending,unresolvedUnitMeasure:{...measure,...wrong}}],[],[],[row])))
        .toThrow("label-pending-unresolved-unit");
    }
    expect(()=>preflightIndividualMaterialProofReferenceV2(packetV2(raw,[pending]))).toThrow("label-pending-unresolved-unit");
    expect(()=>preflightIndividualMaterialProofReferenceV2(packetV2(raw,[pending],[],[],[lex("conchas",101)])))
      .toThrow("label-pending-unresolved-unit");
    expect(()=>preflightIndividualMaterialProofReferenceV2(packetV2(raw,[{...pending,unresolvedUnitMeasure:undefined}],[],[],[row])))
      .toThrow("label-pending-local-coverage");
  });
});
