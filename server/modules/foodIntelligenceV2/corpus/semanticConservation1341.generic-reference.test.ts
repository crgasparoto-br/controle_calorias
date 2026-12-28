import { createHash } from "node:crypto";
import { describe,expect,it,vi } from "vitest";
import { parseFoodMaterialObservationBatch, type FoodMaterialObservation } from "../schemas";
import { genericReferenceProfile as profile, prepareGenericReferenceInputs,preflightGenericReference,compareGenericReference } from "./semanticConservation1341.generic-reference.test.support";
const clock="2026-11-25T00:00:00.000Z",runId="f".repeat(32);
const ref={studyId:"a".repeat(32),parserSha:"b".repeat(40),comparatorSha:"c".repeat(40),adrSha256:"d".repeat(64),lockfileSha256:"e".repeat(64),lexiconRevision:"generic-public"};
const json=(v:unknown)=>Buffer.from(JSON.stringify(v)),sha=(v:Uint8Array)=>createHash("sha256").update(v).digest("hex");
type Span={start:number;end:number};
type Piece=readonly [string,string,string];
const loc=(text:string,literal:string,start=0)=>{const i=text.indexOf(literal,start);if(i<0)throw Error("public authored literal");return {start:i,end:i+literal.length};};
function authored(n:number,pieces:readonly Piece[],modality:"text"|"audio_transcript"="text",semanticGroup="9".repeat(32)){
  const id=n.toString(16).padStart(32,"0");let offset=0;
  const atoms=pieces.map(([atomId,role,literal])=>{const span={start:offset,end:offset+literal.length};offset=span.end;return {id:atomId,role,literal,span,sourceRef:"c1b:"+id};});
  const text=pieces.map(x=>x[2]).join("");
  const entry={id,text,modality,split:"holdout",semanticGroup};
  const span=(start:string,end=start)=>({start:atoms.find(a=>a.id===start)!.span.start,end:atoms.find(a=>a.id===end)!.span.end});
  return {entry,atoms,span,scope:{start:0,end:text.length}};
}
type Case=ReturnType<typeof authored>;
type Labeled={sample:Case;facts:unknown[]};
const label=(sample:Case,facts:unknown[]):Labeled=>({sample,facts});
const owner=(sample:Case,id:string,name:string,nameKey:string|null,scope=sample.scope)=>({id,kind:"owner",scope,name,nameKey});
const qty=(sample:Case,id:string,targetKind:string,targetId:string|null,numeral:string,unit:string,value:number,unitCode:string,scope=sample.scope,serving:Span|null=sample.span(numeral,unit))=>
 ({id,kind:"quantity",scope,target:{kind:targetKind,id:targetId},status:"exact",alternatives:[],numeral,unit,portion:null,
  measure:sample.span(numeral,unit),serving,value,unitCode,reason:null});
const pending=(sample:Case,id:string,operator:string,operand:string|null,binding:unknown,scope=sample.scope)=>({id,kind:"increment",scope,operator,operand,binding});
const unknown=(sample:Case,atom:string,reason="not-resolved")=>({id:"fact-"+atom,kind:"unknown",scope:sample.span(atom),atom,reason});
const connector=(sample:Case,atom:string,relation:string)=>({id:"fact-"+atom,kind:"connector",scope:sample.span(atom),atom,relation});
function seal(cases:Labeled[],rows:unknown[]=[],pairs:unknown[]=[],changes:Record<string,unknown>={}){
 const entries=cases.map(c=>c.sample.entry),inputs=json(entries),labels=json({nonce:"1".repeat(64),rows:cases.map(c=>({id:c.sample.entry.id,atoms:c.sample.atoms,facts:c.facts})),pairs});
 const lexiconSnapshot=json([]),outputs=json(rows);
 const manifest=json({...ref,profile,schemaVersion:1,lexicalAtUtc:clock,caseCount:entries.length,inputsSha256:sha(inputs),lexiconSha256:sha(lexiconSnapshot),labelsSha256:sha(labels),...changes});
 const receipt=json({profile,schemaVersion:1,studyId:ref.studyId,runId,parserSha:ref.parserSha,lexicalAtUtc:clock,manifestSha256:sha(manifest),outputsSha256:sha(outputs)});
 return {...ref,inputs,labels,manifest,receipt,lexiconSnapshot,outputs,expectedRunId:runId,expectedLexicalAtUtc:clock,
  pinnedManifestSha256:sha(manifest),pinnedReceiptSha256:sha(receipt),parserCheckoutSha:ref.parserSha,comparatorCheckoutSha:ref.comparatorSha,readLabels:vi.fn(()=>labels)};
}
const noQuantity={value:null,unit:null,servingText:null,visiblePackageUnit:null,visiblePackageQuantity:null};
const identity=(foodName:string|null)=>({foodName,brand:null,variant:null,preparation:[],qualifiers:[],barcode:null});
const anchor=(s:Case,span:Span)=>({sourceRef:"c1b:"+s.entry.id,span,region:null});
function evidence(s:Case,id:string,field:string,span:Span,value:string|number,unit:string|null=null){
 return {evidenceId:id,field,origin:s.entry.modality==="text"?"text" as const:"transcription" as const,value,unit,verified:false,sourceId:null,confidence:null,anchor:anchor(s,span)};
}
function nominal(s:Case,id:string,name:string,key:string,scope:Span,amount?:{span:Span;serving:Span;value:number;unit:string}):FoodMaterialObservation{
 const n=s.atoms.find(a=>a.id===name)!;
 return {schemaVersion:3,observationId:id,modality:s.entry.modality,rawInput:s.entry.text,normalizedInput:key,
  locale:{requested:"pt-BR",effective:"pt-BR",status:"explicit"},surfaceSpan:anchor(s,scope),identityHints:identity(key),
  quantityHints:amount?{...noQuantity,value:amount.value,unit:amount.unit,servingText:s.entry.text.slice(amount.serving.start,amount.serving.end)}:noQuantity,
  evidence:[evidence(s,id+"-name","identity.foodName",n.span,n.literal),...(amount?[evidence(s,id+"-whole","quantity.value",amount.span,amount.value,amount.unit)]:[])],
  alternatives:[],normalizationPath:[],unresolvedReason:null,lexiconRevision:ref.lexiconRevision,interpreterVersion:null,materialClaims:[]};
}
function wirePending(s:Case,id:string,operator:string,scope:Span,amount?:{span:Span;value:number;unit:string}):FoodMaterialObservation{
 const a=s.atoms.find(x=>x.id===operator)!;
 return {schemaVersion:3,observationId:id,modality:s.entry.modality,rawInput:s.entry.text,normalizedInput:null,
  locale:{requested:"pt-BR",effective:"pt-BR",status:"explicit"},surfaceSpan:anchor(s,scope),identityHints:identity(null),
  quantityHints:noQuantity,evidence:[evidence(s,id+"-op","material.increment",a.span,a.literal),
    ...(amount?[evidence(s,id+"-amount","material.amount",amount.span,amount.value,amount.unit)]:[])],
  alternatives:[],normalizationPath:[],unresolvedReason:"unknown_surface",lexiconRevision:ref.lexiconRevision,interpreterVersion:null,
  materialClaims:[{kind:"increment",claimId:id+"-claim",binding:{status:"unresolved",reason:"owner_unknown",candidateObservationIds:[]},
    ingredient:null,operatorEvidenceId:id+"-op",target:null,unresolvedAmount:amount?{value:amount.value,unit:amount.unit,evidenceId:id+"-amount"}:null}]};
}
const good=(s:Case,observations:FoodMaterialObservation[])=>({id:s.entry.id,result:{diagnosticProfile:"r3-pending-increment-v2",ok:true,observations}});
const mixed=(s:Case,observations:FoodMaterialObservation[],pendingRows:FoodMaterialObservation[])=>({id:s.entry.id,
 result:{diagnosticProfile:"r3-pending-increment-v2",ok:false,reason:"unproven-material",observations,
 affected:pendingRows.map(p=>({observationId:p.observationId,surfaceSpan:p.surfaceSpan,pendingObservation:p}))}});
function addIngredient(s:Case,row:FoodMaterialObservation,ingredient:string,amount:Span,value:number,unit:string){
 const a=s.atoms.find(x=>x.id===ingredient)!,e=row.observationId+"-ingredient",m=row.observationId+"-amount";
 row.evidence.push(evidence(s,e,"material.ingredient",a.span,a.literal),{...evidence(s,m,"material.amount",amount,value,unit),ingredientEvidenceId:e});
 row.materialClaims.push({kind:"ingredient",claimId:row.observationId+"-claim",binding:{status:"bound",ownerObservationId:row.observationId},
  ingredient:{name:a.literal,evidenceId:e},amount:{value,unit,evidenceId:m}});
}
function addNegation(s:Case,row:FoodMaterialObservation,operator:string,ingredient:string){
 const op=s.atoms.find(x=>x.id===operator)!,a=s.atoms.find(x=>x.id===ingredient)!,e=row.observationId+"-ingredient",o=row.observationId+"-neg";
 row.evidence.push(evidence(s,e,"material.ingredient",a.span,a.literal),evidence(s,o,"material.negation",op.span,op.literal));
 row.materialClaims.push({kind:"negation",claimId:row.observationId+"-claim",binding:{status:"bound",ownerObservationId:row.observationId},
  ingredient:{name:a.literal,evidenceId:e},operatorEvidenceId:o});
}
const simple=(n:number,valueText:string,value:number,nameText:string,key:string,mode:"text"|"audio_transcript"="text")=>{
 const s=authored(n,[["num","numeral",valueText],["ws","separator"," "],["unit","unit","g"],["ws2","separator"," "],["name","name",nameText]],mode);
 const facts=[owner(s,"o","name",key),qty(s,"q","owner","o","num","unit",value,"g")];
 return {sample:s,facts,actual:nominal(s,"obs", "name",key,s.scope,{span:s.span("num","unit"),serving:s.span("num","unit"),value,unit:"g"})};
};
describe("public prospective independent-reference structure C01–C13, C16, C18",()=>{
 it("C01 exact UTF-16 partition; drops, overlap, duplicate, fake source, split surrogate rejected",()=>{
  const s=authored(1,[["emoji","unknown","🍽️"],["sp","separator"," "],["n","name","noz"]]);
  const facts=[unknown(s,"emoji"),owner(s,"o","n","noz")];
  expect(preflightGenericReference(seal([label(s,facts)]))).toMatchObject({caseCount:1,counts:{unknown:1,owner:1},semanticClassification:"INDEPENDENT_REVIEW_REQUIRED"});
  const cases=[{...s,atoms:s.atoms.slice(1)},{...s,atoms:[...s.atoms,{...s.atoms[1]}]},
   {...s,atoms:s.atoms.map((a,i)=>i===0?{...a,sourceRef:"wrong"}:a)},
   {...s,atoms:s.atoms.map((a,i)=>i===0?{...a,span:{start:0,end:1},literal:a.literal.slice(0,1)}:a)},
   {...s,atoms:s.atoms.map((a,i)=>i===1?{...a,span:{start:1,end:a.span.end}}:a)}];
  for(const bad of cases)expect(()=>preflightGenericReference(seal([label(bad,facts)]))).toThrow();
  expect(()=>preflightGenericReference(seal([label(s,facts.slice(1))]))).toThrow("atom-unassigned");
 });
 it("C02/C04 unknown composite/name including measure word does not require lexicon or claim canonical identity",()=>{
  for(const raw of ["fruto-da-palmeira X","Colher de Mel"]){
   const s=authored(2,[["n","name",raw]]);
   const p=seal([label(s,[owner(s,"o","n",null)])],[good(s,[])]);
   expect(preflightGenericReference(p).counts).toEqual({owner:1});
   expect(compareGenericReference(p)).toMatchObject({expected:1,completeCases:0,totals:{UNSUPPORTED:1}});
  }
 });
 it("C03/C06 same ingredient different owners, roles, measures and exact source; wrong association not accepted",()=>{
  const s=authored(3,[["a","name","creme"],["sp1","separator"," "],["x","ingredient","linhaça"],["sp2","separator"," "],["n1","numeral","6"],["sp3","separator"," "],["u1","unit","g"],["sep","separator","; "],["b","name","sopa"],["sp4","separator"," "],["y","ingredient","linhaça"],["sp5","separator"," "],["n2","numeral","6"],["sp6","separator"," "],["u2","unit","g"]]);
  const a=s.span("a","u1"),b=s.span("b","u2");
  const facts=[owner(s,"oa","a","creme",a),owner(s,"ob","b","sopa",b),
   {id:"ia",kind:"ingredient",scope:a,owner:"oa",ingredient:"x",meaning:"linhaca"},{id:"ib",kind:"ingredient",scope:b,owner:"ob",ingredient:"y",meaning:"linhaca"},
   qty(s,"qa","ingredient","ia","n1","u1",6,"g",a,null),qty(s,"qb","ingredient","ib","n2","u2",6,"g",b,null)];
  expect(preflightGenericReference(seal([label(s,facts)])).counts).toEqual({owner:2,ingredient:2,quantity:2});
  const bad=facts.map(f=>f.id==="ib"?{...f,owner:"oa"}:f);
  expect(()=>preflightGenericReference(seal([label(s,bad)]))).toThrow("relation-owner-scope");
  const ra=nominal(s,"a","a","creme",a),rb=nominal(s,"b","b","sopa",b);
  addIngredient(s,ra,"x",s.span("n1","u1"),6,"g");addIngredient(s,rb,"y",s.span("n2","u2"),6,"g");
  const p=seal([label(s,facts)],[good(s,[ra,rb])]);expect(compareGenericReference(p)).toMatchObject({totals:{PROVED:6},foodCompleteConditional:1,completeCases:0});
  const wrong=structuredClone(rb);wrong.materialClaims=[];wrong.evidence=wrong.evidence.filter(e=>e.field==="identity.foodName");
  expect(compareGenericReference(seal([label(s,facts)],[good(s,[ra,wrong])]))).toMatchObject({totals:{PROVED:4,MISMATCH:2,UNSUPPORTED:0},foodCompleteConditional:0});
  expect(compareGenericReference(seal([label(s,facts)],[good(s,[])])).totals).toMatchObject({MISSING:6,UNSUPPORTED:0});
  const forged=structuredClone(rb);forged.materialClaims[0].binding={status:"bound",ownerObservationId:"a"};
  expect(()=>compareGenericReference(seal([label(s,facts)],[good(s,[ra,forged])]))).toThrow("invalid-wire");
 });
 it("C05/C09/C11 unresolved candidates anchored to real owners, not materialization or generic pending credit",()=>{
  const s=authored(4,[["a","name","chá"],["sep","separator","; "],["b","name","mousse"],["sep2","separator","; "],["op","increment","mais"],["sp","separator"," "],["num","numeral","2"],["sp2","separator"," "],["unit","unit","g"]]);
  const scope=s.span("op","unit"),a=owner(s,"a","a","cha",s.span("a")),b=owner(s,"b","b","mousse",s.span("b"));
  const inc=pending(s,"inc","op",null,{status:"unresolved",reason:"owner_ambiguous",alternatives:[{owner:"a",target:null},{owner:"b",target:null}]},scope);
  const q=qty(s,"q","increment","inc","num","unit",2,"g",scope,null),facts=[a,b,inc,q];
  expect(preflightGenericReference(seal([label(s,facts)])).counts).toEqual({owner:2,increment:1,quantity:1});
  for(const alternatives of [[{owner:"a",target:null}],[{owner:"a",target:null},{owner:"fake",target:null}],[{owner:"a",target:null},{owner:"a",target:null}]]){
   expect(()=>preflightGenericReference(seal([label(s,[a,b,{...inc,binding:{status:"unresolved",reason:"owner_ambiguous",alternatives}},q])]))).toThrow();
  }
  const ra=nominal(s,"a","a","cha",s.span("a")),rb=nominal(s,"b","b","mousse",s.span("b")),w=wirePending(s,"pending","op",scope,{span:s.span("num","unit"),value:2,unit:"g"});
  expect(compareGenericReference(seal([label(s,facts)],[mixed(s,[ra,rb],[w])]))).toMatchObject({expected:4,totals:{PROVED:2,PROVED_PENDING:0,UNSUPPORTED:2},foodCompleteConditional:0,completeCases:0});
  // Unbound, owner unknown is a distinct positive for the exact same wire.
  const unbound={...inc,binding:{status:"unresolved",reason:"owner_unknown",alternatives:[]}};
  expect(compareGenericReference(seal([label(s,[a,b,unbound,q])],[mixed(s,[ra,rb],[w])]))).toMatchObject({totals:{PROVED:2,PROVED_PENDING:2},foodCompleteConditional:1});
 });
 it("C07 unknown literal unit/porção and alternatives remain representable and nonmeasured",()=>{
  const s=authored(5,[["n","numeral","1"],["sp","separator"," "],["u","unit","copinho caseiro"],["sp2","separator"," "],["name","name","creme"]]);
  const q={...qty(s,"q","owner","o","n","u",1,"copinho"),status:"unresolved",unitCode:null,reason:"unit-unproved",
   alternatives:[{value:1,unitCode:"copo",reason:"plausible-a"},{value:1,unitCode:"un",reason:"plausible-b"}]};
  const p=seal([label(s,[owner(s,"o","name","creme"),q])],[good(s,[])]);
  expect(preflightGenericReference(p).counts).toEqual({owner:1,quantity:1});expect(compareGenericReference(p).totals.UNSUPPORTED).toBe(2);
  const p2=authored(6,[["q","portion","pratão"],["sp","separator"," "],["n","name","feijão"]]);
  const f={id:"q",kind:"quantity",scope:p2.scope,target:{kind:"owner",id:"o"},status:"unresolved",alternatives:[],numeral:null,unit:null,portion:"q",measure:p2.span("q"),serving:null,value:null,unitCode:null,reason:"uncertain-portion"};
  expect(preflightGenericReference(seal([label(p2,[owner(p2,"o","n","feijao"),f])])).counts.quantity).toBe(1);
  expect(()=>preflightGenericReference(seal([label(p2,[owner(p2,"o","n","feijao"),{...f,value:100}])]))).toThrow("quantity-state");
 });
 it("C08 local negation proof, qualifier independently retained and not substituted by owner proof",()=>{
  const s=authored(7,[["n","name","bebida de soja"],["sp","separator"," "],["op","negation","sem"],["sp2","separator"," "],["i","ingredient","açúcar"]]);
  const facts=[owner(s,"o","n","bebida de soja"),{id:"neg",kind:"negation",scope:s.scope,owner:"o",operator:"op",ingredient:"i",meaning:"acucar"}];
  const row=nominal(s,"o","n","bebida de soja",s.scope);addNegation(s,row,"op","i");
  expect(compareGenericReference(seal([label(s,facts)],[good(s,[row])]))).toMatchObject({totals:{PROVED:2},foodCompleteConditional:1});
  expect(compareGenericReference(seal([label(s,facts)],[good(s,[])])).totals).toMatchObject({MISSING:2,UNSUPPORTED:0});
  const wrongOwner=structuredClone(row);wrongOwner.normalizedInput="outro";wrongOwner.identityHints.foodName="outro";
  expect(parseFoodMaterialObservationBatch([wrongOwner]).ok).toBe(true);
  expect(compareGenericReference(seal([label(s,facts)],[good(s,[wrongOwner])])).totals).toMatchObject({MISMATCH:2,UNSUPPORTED:0});
  const q=authored(8,[["n","name","creme"],["sp","separator"," "],["q","qualifier","light"]]);
  const qp=seal([label(q,[owner(q,"o","n","creme"),{id:"f",kind:"qualifier",scope:q.scope,owner:"o",atom:"q",role:null}])],[good(q,[nominal(q,"o","n","creme",q.scope)])]);
  expect(compareGenericReference(qp)).toMatchObject({expected:2,totals:{PROVED:1,UNSUPPORTED:1},foodCompleteConditional:0});
 });

 it("C09 declared bound increment points to the exact later quantity of the same owner; earlier or foreign target refused",()=>{
  const s=authored(19,[["n","name","mingau"],["sp","separator"," "],["op","increment","mais"],["sp2","separator"," "],["num","numeral","5"],["sp3","separator"," "],["u","unit","g"]]);
  const o=owner(s,"o","n","mingau"),q=qty(s,"q","owner","o","num","u",5,"g");
  const p=pending(s,"p","op",null,{status:"bound",owner:"o",target:"q"});
  expect(preflightGenericReference(seal([label(s,[o,q,p])])).counts).toEqual({owner:1,quantity:1,increment:1});
  expect(()=>preflightGenericReference(seal([label(s,[o,q,{...p,binding:{status:"bound",owner:"o",target:"fake"}}])]))).toThrow("relation-target");
  const earlier=authored(20,[["num","numeral","5"],["sp","separator"," "],["u","unit","g"],["sp2","separator"," "],["n","name","mingau"],["sp3","separator"," "],["op","increment","mais"]]);
  expect(()=>preflightGenericReference(seal([label(earlier,[owner(earlier,"o","n","mingau"),qty(earlier,"q","owner","o","num","u",5,"g"),pending(earlier,"p","op",null,{status:"bound",owner:"o",target:"q"})])]))).toThrow("increment-bound-target");
  // Both controls retain the same valid later bound target. The added
  // clarification/second amount has disjoint anchors: atom reuse or scope
  // mismatch cannot stand in for the specific bound-state rejection.
  const clar=authored(36,[["n","name","mingau"],["sp","separator"," "],["cl","clarification","alecrim"],["sp2","separator"," "],["op","increment","mais"],["sp3","separator"," "],["num","numeral","5"],["sp4","separator"," "],["u","unit","g"]]);
  const cf=[owner(clar,"o","n","mingau"),qty(clar,"q","owner","o","num","u",5,"g"),pending(clar,"p","op",null,{status:"bound",owner:"o",target:"q"}),
    {id:"cl",kind:"clarification",scope:clar.scope,atom:"cl",increment:"p"}];
  expect(()=>preflightGenericReference(seal([label(clar,cf)]))).toThrow("clarification-bound-increment");
  const twice=authored(37,[["n","name","mingau"],["sp","separator"," "],["op","increment","mais"],["sp2","separator"," "],["num","numeral","5"],["sp3","separator"," "],["u","unit","g"],["sp4","separator"," "],["num2","numeral","2"],["sp5","separator"," "],["u2","unit","g"]]);
  const tf=[owner(twice,"o","n","mingau"),qty(twice,"q","owner","o","num","u",5,"g"),pending(twice,"p","op",null,{status:"bound",owner:"o",target:"q"}),
    qty(twice,"q2","increment","p","num2","u2",2,"g",twice.scope,null)];
  expect(()=>preflightGenericReference(seal([label(twice,tf)]))).toThrow("quantity-bound-increment");
 });
 it("C10 antecedent measure and repeated operators remain independent facts, not increment amount",()=>{
  const s=authored(9,[["num","numeral","5"],["sp","separator"," "],["u","unit","g"],["sp2","separator"," "],["name","clarification","alecrim"],["sp3","separator"," "],["op1","increment","mais"],["sp4","separator"," "],["op2","increment","mais"]]);
  const b={status:"unresolved",reason:"owner_unknown",alternatives:[]};
  const facts=[pending(s,"p1","op1",null,b),pending(s,"p2","op2",null,b),{id:"clar",kind:"clarification",scope:s.scope,atom:"name",increment:"p1"},qty(s,"q","clarification","clar","num","u",5,"g",s.scope,null)];
  expect(preflightGenericReference(seal([label(s,facts)])).counts).toEqual({increment:2,clarification:1,quantity:1});
  expect(compareGenericReference(seal([label(s,facts)],[good(s,[])])).totals.UNSUPPORTED).toBe(2);
 });

 it("A-002 two target quantities of the SAME real owner do not constitute owner ambiguity",()=>{
  const s=authored(25,[["n","name","creme"],["sp","separator"," "],["op","increment","mais"],["sp2","separator"," "],["n1","numeral","2"],["sp3","separator"," "],["u1","unit","g"],["sp4","separator"," "],["i","ingredient","anis"],["sp5","separator"," "],["n2","numeral","3"],["sp6","separator"," "],["u2","unit","g"]]);
  const o=owner(s,"o","n","creme"),i={id:"i",kind:"ingredient",scope:s.scope,owner:"o",ingredient:"i",meaning:"anis"};
  const q1=qty(s,"q1","owner","o","n1","u1",2,"g"),q2=qty(s,"q2","ingredient","i","n2","u2",3,"g",s.scope,null);
  const alternatives=[{owner:"o",target:"q1"},{owner:"o",target:"q2"}];
  const facts=(reason:string)=>[o,i,q1,q2,pending(s,"p","op",null,{status:"unresolved",reason,alternatives})];
  expect(()=>preflightGenericReference(seal([label(s,facts("owner_ambiguous"))]))).toThrow("increment-alternatives");
  expect(preflightGenericReference(seal([label(s,facts("increment_target_unresolved"))])).counts.increment).toBe(1);
  expect(compareGenericReference(seal([label(s,facts("increment_target_unresolved"))],[good(s,[])])).totals.UNSUPPORTED).toBeGreaterThan(0);
 });
 it("A-003 antecedent clarification and measurement cannot be linked by ID from another segment or after the marker",()=>{
  const late=authored(26,[["op","increment","mais"],["sp","separator"," "],["n","clarification","alecrim"]]);
  const prior=authored(27,[["n","clarification","alecrim"],["sep","separator","; "],["op","increment","mais"]]);
  const b={status:"unresolved",reason:"owner_unknown",alternatives:[]};
  for(const s of [late,prior]){
   const f=[pending(s,"p","op",null,b),{id:"c",kind:"clarification",scope:s.scope,atom:"n",increment:"p"}];
   expect(()=>preflightGenericReference(seal([label(s,f)]))).toThrow("clarification-pending-extent");
  }
  const s=authored(28,[["num","numeral","5"],["sp","separator"," "],["u","unit","g"],["sep","separator","; "],["n","clarification","alecrim"],["sp2","separator"," "],["op","increment","mais"]]);
  const f=[pending(s,"p","op",null,b),{id:"c",kind:"clarification",scope:s.scope,atom:"n",increment:"p"},qty(s,"q","clarification","c","num","u",5,"g",s.scope,null)];
  expect(()=>preflightGenericReference(seal([label(s,f)]))).toThrow("clarification-pending-extent");
  const goodS=authored(29,[["num","numeral","5"],["sp","separator"," "],["u","unit","g"],["sp2","separator"," "],["n","clarification","alecrim"],["sp3","separator"," "],["op","increment","mais"]]);
  const goodF=[pending(goodS,"p","op",null,b),{id:"c",kind:"clarification",scope:goodS.scope,atom:"n",increment:"p"},qty(goodS,"q","clarification","c","num","u",5,"g",goodS.scope,null)];
  expect(preflightGenericReference(seal([label(goodS,goodF)])).counts).toEqual({increment:1,clarification:1,quantity:1});
 });
 it("A-004 unresolved increment measurement must FOLLOW its own operator",()=>{
  const before=authored(30,[["num","numeral","5"],["sp","separator"," "],["u","unit","g"],["sp2","separator"," "],["op","increment","mais"]]);
  const after=authored(31,[["op","increment","mais"],["sp","separator"," "],["num","numeral","5"],["sp2","separator"," "],["u","unit","g"]]);
  const facts=(s:Case)=>[pending(s,"p","op",null,{status:"unresolved",reason:"owner_unknown",alternatives:[]}),qty(s,"q","increment","p","num","u",5,"g",s.scope,null)];
  expect(()=>preflightGenericReference(seal([label(before,facts(before))]))).toThrow("pending-measure-order");
  expect(preflightGenericReference(seal([label(after,facts(after))])).counts).toEqual({increment:1,quantity:1});
  const row=wirePending(after,"p","op",after.scope,{span:after.span("num","u"),value:5,unit:"g"});
  expect(compareGenericReference(seal([label(after,facts(after))],[mixed(after,[],[row])]))).toMatchObject({totals:{PROVED_PENDING:2},completeCases:0});
 });
 it("C12/C13 operation, context, unknown and discourse cannot be self-attested as semantically complete",()=>{
  const s=authored(10,[["date","operation","Amanhã"],["sep","separator",", "],["act","operation","adicionar"],["sp","separator"," "],["dst","operation","ao lanche"],["sp2","separator"," "],["name","name","caju"]]);
  const facts=[owner(s,"o","name","caju"),...(["date","act","dst"] as const).map((a,i)=>({id:"p"+i,kind:"operation",scope:s.span(a),atom:a,field:["date","action","destination"][i],reason:"explicit-clue"}))];
  const p=seal([label(s,facts)],[good(s,[nominal(s,"o","name","caju",s.span("name"))])]);
  expect(compareGenericReference(p)).toMatchObject({expected:4,foodExpected:1,foodCompleteConditional:1,integralEvidenceCompleteConditional:0,completeCases:0,totals:{PROVED:1,UNSUPPORTED:3}});
  const d=authored(11,[["d","discourse","por gentileza"],["sep","separator",", "],["n","name","amora"]]);
  const df=[owner(d,"o","n","amora"),{id:"d",kind:"discourse",scope:d.span("d"),atom:"d",reason:"author-classification"}];
  const dp=seal([label(d,df)],[good(d,[nominal(d,"o","n","amora",d.span("n"))])]);
  expect(compareGenericReference(dp)).toMatchObject({foodCompleteConditional:1,integralEvidenceCompleteConditional:0,completeCases:0,semanticClassification:"INDEPENDENT_REVIEW_REQUIRED"});
  const mis=authored(12,[["d","discourse","sem mel"],["sep","separator"," "],["n","name","amora"]]);
  const m=[owner(mis,"o","n","amora"),{id:"d",kind:"discourse",scope:mis.span("d"),atom:"d",reason:"false-classification-control"}];
  expect(compareGenericReference(seal([label(mis,m)],[good(mis,[nominal(mis,"o","n","amora",mis.span("n"))])]))).toMatchObject({completeCases:0,integralEvidenceCompleteConditional:0,totals:{UNSUPPORTED:1}});
  // A false authorial label is not automatically understood by the validator;
  // it cannot obtain integral evidence credit, and the independent review
  // must reject the literal classification. No trust flag in the schema.
  expect(()=>preflightGenericReference(seal([label(mis,m.map(f=>f.id==="d"?{...f,reviewed:true}:f))]))).toThrow("labels-shape");
 });
 it("C16 preflight and projection never need produced output or label capability; tampered pins refused before readLabels",()=>{
  const x=simple(13,"2,75",2.75,"cacau","cacau"),p=seal([x],[good(x.sample,[x.actual])]);
  expect(preflightGenericReference(p).caseCount).toBe(1);
  expect(prepareGenericReferenceInputs(p).inputs).toEqual([{id:x.sample.entry.id,rawText:x.sample.entry.text,modality:"text",sourceRef:"c1b:"+x.sample.entry.id}]);expect(p.readLabels).not.toHaveBeenCalled();
  const changed=json([{...x.sample.entry,text:"different"}]);
  expect(()=>compareGenericReference({...p,inputs:changed})).toThrow("inputs-digest");
  expect(()=>compareGenericReference({...p,expectedRunId:"0".repeat(32)})).toThrow("receipt-identity");
  expect(()=>compareGenericReference({...p,outputs:json([])})).toThrow("outputs-digest");
  expect(p.readLabels).not.toHaveBeenCalled();
  const malformed=structuredClone(x.actual);malformed.rawInput="different";
  expect(parseFoodMaterialObservationBatch([malformed]).ok).toBe(false);
  const malformedPacket=seal([x],[good(x.sample,[malformed])]);
  expect(()=>compareGenericReference(malformedPacket)).toThrow("invalid-wire");
  expect(malformedPacket.readLabels).not.toHaveBeenCalled();
  // Preserve every canonical anchor and evidence literal; change only the
  // captured original bytes outside those anchors. The canonical schema must
  // accept the row, and the comparator must still reject entry provenance.
  const crossed=structuredClone(x.actual);crossed.rawInput=x.sample.entry.text+" ";
  expect(parseFoodMaterialObservationBatch([crossed]).ok).toBe(true);
  const crossedPacket=seal([x],[good(x.sample,[crossed])]);
  expect(()=>compareGenericReference(crossedPacket)).toThrow("entry-provenance");
  expect(crossedPacket.readLabels).not.toHaveBeenCalled();
 });
});
describe("C14/C15/C17/C18 same independent oracles, conditional public wire fixtures only",()=>{
 it("requires each member, preserves equivalent independently authored decimal/written/transcript surfaces, and contrasts quantity",()=>{
  const a=simple(14,"2,5",2.5,"cacau","cacau"),b=simple(15,"2.5",2.5,"cacau","cacau","audio_transcript"),
    c=simple(16,"dois e meio",2.5,"cacau","cacau"),d=simple(17,"3,5",3.5,"cacau","cacau");
  const pair=(id:string,x:typeof a,y:typeof a,relation:string,changed:number[])=>({id:sha(json(id)).slice(0,32),left:x.sample.entry.id,right:y.sample.entry.id,relation,changed,aligned:[["o","o"],["q","q"]]});
  const cases=[a,b,c,d],pairs=[pair("p1",a,b,"preserve",[]),pair("p2",a,c,"preserve",[]),pair("p3",a,d,"change",[1])];
  const rows=cases.map(x=>good(x.sample,[x.actual]));
  const p=seal(cases,rows,pairs);
  expect(preflightGenericReference(p).pairCount).toBe(3);
  const report=compareGenericReference(p);
  expect(report).toMatchObject({expected:8,totals:{PROVED:8},integralEvidenceCompleteConditional:4,completeCases:0,
    pairResults:[{status:"PROVED_WIRE_RELATION_CONDITIONAL"},{status:"PROVED_WIRE_RELATION_CONDITIONAL"},{status:"PROVED_WIRE_RELATION_CONDITIONAL"}]});
  expect(()=>preflightGenericReference(seal(cases,[],[pair("bad",a,d,"preserve",[])]))).toThrow("pair-relation");
  const wrong=cases.map(x=>{const row=structuredClone(x.actual);row.quantityHints.value=1;row.evidence.find(e=>e.field==="quantity.value")!.value=1;return good(x.sample,[row]);});
  expect(compareGenericReference(seal(cases,wrong,pairs)).pairResults.every(p=>p.status==="NOT_MEASURED")).toBe(true);
  const missing=[...rows];missing[1]=good(b.sample,[]);
  expect(compareGenericReference(seal(cases,missing,pairs)).pairResults[0].status).toBe("NOT_MEASURED");
  // No parser produced these test wires. The test discriminates the comparator
  // only; it does not imply any producer recognizes a written numeral.
 });

 it("C15 occurrence-aligned binding and negation contrasts; order alone is preservation",()=>{
  function variant(n:number,which:"left"|"reorder"|"other"|"negation"){
   const first:Piece[]=[["a","name","papa"]],second:Piece[]=[["b","name","creme"]];
   const body:Piece[]=which==="negation"?[["sp","separator"," "],["op","negation","sem"],["sp2","separator"," "],["i","ingredient","cacau"]]:
    [["sp","separator"," "],["i","ingredient","cacau"],["sp2","separator"," "],["num","numeral","4"],["sp3","separator"," "],["u","unit","g"]];
   const right=which==="other";(right?second:first).push(...body);
   const pieces:Piece[]=which==="reorder"?[...second,["sep","separator","; "],...first]:[...first,["sep","separator","; "],...second];
   const s=authored(n,pieces),end=which==="negation"?"i":"u";
   const sa=s.span("a",right?"a":end),sb=s.span("b",right?end:"b"),scope=right?sb:sa;
   const facts:unknown[]=[owner(s,"a","a","papa",sa),owner(s,"b","b","creme",sb)];
   const a=nominal(s,"a","a","papa",sa),b=nominal(s,"b","b","creme",sb),r=right?b:a;
   if(which==="negation"){facts.push({id:"claim",kind:"negation",scope,owner:"a",ingredient:"i",operator:"op",meaning:"cacau"});addNegation(s,r,"op","i");}
   else {facts.push({id:"claim",kind:"ingredient",scope,owner:right?"b":"a",ingredient:"i",meaning:"cacau"},qty(s,"q","ingredient","claim","num","u",4,"g",scope,null));addIngredient(s,r,"i",s.span("num","u"),4,"g");}
   return {sample:s,facts,wire:good(s,[a,b])};
  }
  const a=variant(21,"left"),b=variant(22,"reorder"),c=variant(23,"other"),d=variant(24,"negation");
  const pair=(name:string,x:typeof a,y:typeof a,relation:string,changed:number[],neg=false)=>({id:sha(json(name)).slice(0,32),
   left:x.sample.entry.id,right:y.sample.entry.id,relation,changed,aligned:[["a","a"],["b","b"],["claim","claim"],["q",neg?null:"q"]]});
  const cases=[a,b,c,d],rows=cases.map(x=>x.wire),pairs=[pair("order",a,b,"preserve",[]),pair("owner",a,c,"change",[2]),pair("negative",a,d,"change",[2,3],true)];
  const p=seal(cases,rows,pairs);
  expect(preflightGenericReference(p).pairCount).toBe(3);
  expect(compareGenericReference(p).pairResults.map(x=>x.status)).toEqual(["PROVED_WIRE_RELATION_CONDITIONAL","PROVED_WIRE_RELATION_CONDITIONAL","PROVED_WIRE_RELATION_CONDITIONAL"]);
  expect(()=>preflightGenericReference(seal(cases,[],[pair("wrong",a,c,"preserve",[])]))).toThrow("pair-relation");
 });

 it.each(["ingredient","negation"] as const)("A-001 %s: authored meaning alone cannot prove preservation or contrast",kind=>{
  function example(n:number,word:string,meaning:string){
   const pieces:Piece[]=kind==="ingredient"?[["n","name","creme"],["sp","separator"," "],["i","ingredient",word],["sp2","separator"," "],["num","numeral","3"],["sp3","separator"," "],["u","unit","g"]]:
     [["n","name","creme"],["sp","separator"," "],["op","negation","sem"],["sp2","separator"," "],["i","ingredient",word]];
   const s=authored(n,pieces),r=nominal(s,"o","n","creme",s.scope);
   const facts:unknown[]=[owner(s,"o","n","creme")];
   if(kind==="ingredient"){
    facts.push({id:"claim",kind,scope:s.scope,owner:"o",ingredient:"i",meaning},qty(s,"q","ingredient","claim","num","u",3,"g",s.scope,null));
    addIngredient(s,r,"i",s.span("num","u"),3,"g");
   }else{
    facts.push({id:"claim",kind,scope:s.scope,owner:"o",operator:"op",ingredient:"i",meaning});addNegation(s,r,"op","i");
   }
   return {sample:s,facts,wire:good(s,[r])};
  }
  const a=example(32,"mel","doce"),b=example(33,"sal","doce"),c=example(34,"mel","salgado"),d=example(35,"sal","salgado");
  // Same surface in distinct modality to preserve existing duplicate-input
  // protections without changing literal/meaning comparison.
  c.sample.entry.modality="audio_transcript";c.wire.result.observations[0].modality="audio_transcript";
  c.wire.result.observations[0].evidence.forEach(e=>{e.origin="transcription";});
  d.sample.entry.modality="audio_transcript";d.wire.result.observations[0].modality="audio_transcript";
  d.wire.result.observations[0].evidence.forEach(e=>{e.origin="transcription";});
  const pair=(name:string,x:typeof a,y:typeof a,relation:string,changed:number[])=>({id:sha(json(name)).slice(0,32),left:x.sample.entry.id,right:y.sample.entry.id,relation,changed,
    aligned:[["o","o"],["claim","claim"],...(kind==="ingredient"?[["q","q"]]:[])]});
  const cases=[a,b,c,d],rows=cases.map(x=>x.wire),pairs=[pair("misleading-preserve",a,b,"preserve",[]),pair("artificial-change",a,c,"change",[1]),pair("genuine-change",a,d,"change",[1])];
  const p=seal(cases,rows,pairs);
  expect(preflightGenericReference(p).pairCount).toBe(3);
  const report=compareGenericReference(p);
  // All actor-independent anchored facts match the explicit wire fixtures.
  // The declared pair relation still needs corroboration by fields actually
  // proved; matching arbitrary semantic labels cannot supply it.
  expect(report.integralEvidenceCompleteConditional).toBe(4);
  expect(report.pairResults.map(x=>x.status)).toEqual(["NOT_MEASURED","NOT_MEASURED","PROVED_WIRE_RELATION_CONDITIONAL"]);
 });

 it.each([false,true])("fixed capability: unmeasured ingredient (unresolved amount=%s) is UNSUPPORTED for the same reference in every wire branch",hasAmount=>{
  const pieces:Piece[]=[["n","name","creme"],["sp","separator"," "],["i","ingredient","anis"]];
  if(hasAmount)pieces.push(["sp2","separator"," "],["a","portion","punhado"]);
  const s=authored(38,pieces);
  const facts:unknown[]=[owner(s,"o","n","creme"),{id:"i",kind:"ingredient",scope:s.scope,owner:"o",ingredient:"i",meaning:"anis"}];
  if(hasAmount)facts.push({id:"q",kind:"quantity",scope:s.scope,target:{kind:"ingredient",id:"i"},status:"unresolved",alternatives:[],numeral:null,unit:null,portion:"a",measure:s.span("a"),serving:null,value:null,unitCode:null,reason:"uncertain-portion"});
  const reference=label(s,facts),unsupported=hasAmount?2:1,expected=1+unsupported;
  const correct=nominal(s,"o","n","creme",s.scope);
  const wrong=structuredClone(correct);wrong.identityHints.foodName="outro";wrong.normalizedInput="outro";
  const extra=structuredClone(correct),e="o-ingredient";
  extra.evidence.push(evidence(s,e,"material.ingredient",s.span("i"),"anis"));
  extra.materialClaims.push({kind:"ingredient",claimId:"o-claim",binding:{status:"bound",ownerObservationId:"o"},
    ingredient:{name:"anis",evidenceId:e},amount:null});
  const duplicate=nominal(s,"other","n","creme",s.scope);
  const controls=[
    {observations:[correct],status:"PROVED","reason":"unmeasured-ingredient"},
    {observations:[],status:"MISSING","reason":"occurrence-absent"},
    {observations:[wrong],status:"MISMATCH","reason":"owner-or-quantity-proof"},
    {observations:[extra],status:"MISMATCH","reason":"unreconciled-claim-or-evidence"},
    {observations:[correct,duplicate],status:"MISMATCH","reason":"duplicate-or-reused-occurrence"},
  ] as const;
  for(const c of controls){
    expect(parseFoodMaterialObservationBatch([...c.observations]).ok).toBe(true);
    const report=compareGenericReference(seal([reference],[good(s,[...c.observations])]));
    expect(report).toMatchObject({expected,foodExpected:expected,foodCompleteConditional:0,completeCases:0,
      totals:{PROVED:c.status==="PROVED"?1:0,PROVED_PENDING:0,MISSING:c.status==="MISSING"?1:0,MISMATCH:c.status==="MISMATCH"?1:0,UNSUPPORTED:unsupported}});
    expect(report.reasons["ingredient/UNSUPPORTED/"+c.reason]).toBe(1);
    if(hasAmount)expect(report.reasons["quantity/UNSUPPORTED/"+(c.reason==="unmeasured-ingredient"?"unmeasured-ingredient-quantity":c.reason)]).toBe(1);
  }
 });
 it("reports facts proved independently from authored connector/unknown and refuses extra wire occurrence",()=>{
  const s=authored(18,[["name","name","noz"],["sp","separator"," "],["c","connector","com"],["sp2","separator"," "],["q","unknown","algo"]]);
  const facts=[owner(s,"o","name","noz"),connector(s,"c","o"),unknown(s,"q")];
  const actual=nominal(s,"o","name","noz",s.span("name"));
  expect(compareGenericReference(seal([label(s,facts)],[good(s,[actual])]))).toMatchObject({expected:3,foodExpected:2,totals:{PROVED:1,UNSUPPORTED:2},foodCompleteConditional:0});
  const ghost=nominal(s,"ghost","q","algo",s.span("q"));
  expect(compareGenericReference(seal([label(s,facts)],[good(s,[actual,ghost])]))).toMatchObject({extra:1,completeCases:0});
 });
});
