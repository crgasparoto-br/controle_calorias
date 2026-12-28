/** Test-only prospective reference. Authorial classifications are not parser decisions. */
import { z } from "zod";
import { FOOD_CONTRACT_LIMITS as limits } from "../contracts";
import { hasSourceUtf16Boundary } from "./sourceUtf16Boundary";
import { parseFoodMaterialObservationBatch, type FoodMaterialObservation } from "../schemas";
import {
  individualMaterialProofPrimitives as h, type IndividualMaterialInput as Input, type IndividualMaterialSpan as Span,
  type MaterialProofInputs, type MaterialProofReference, type SealedMaterialProof,
} from "./semanticConservation1341.material-proof.test.support";

export const genericReferenceProfile = "a3-generic-reference-v1";
export const genericReferenceProfileV2 = "a3-generic-reference-v2";
type Profile=typeof genericReferenceProfile|typeof genericReferenceProfileV2;
const wire = "r3-pending-increment-v2";
const manifestSchema=h.manifestSchema.extend({profile:z.literal(genericReferenceProfile),lexicalAtUtc:h.lexicalUtc});
const receiptSchema=h.receiptSchema.extend({profile:z.literal(genericReferenceProfile),lexicalAtUtc:h.lexicalUtc});
const manifestSchemaV2=h.manifestSchema.extend({profile:z.literal(genericReferenceProfileV2),lexicalAtUtc:h.lexicalUtc});
const receiptSchemaV2=h.receiptSchema.extend({profile:z.literal(genericReferenceProfileV2),lexicalAtUtc:h.lexicalUtc});
type Manifest=z.infer<typeof manifestSchema>|z.infer<typeof manifestSchemaV2>;
type LexicalRoles=ReturnType<typeof h.lexicalRolesFor>;
const localId=z.string().min(1).max(100);
const bounded=z.string().min(1).max(limits.rawText);
const roles=z.enum(["separator","connector","discourse","unknown","name","ingredient","numeral","unit","portion","qualifier","negation","increment","operation","context","clarification"]);
const atomSchema=z.strictObject({id:localId,sourceRef:bounded,span:h.span,literal:bounded,role:roles});
const base={id:localId,scope:h.span};
const binding=z.discriminatedUnion("status",[
  z.strictObject({status:z.literal("unresolved"),reason:localId,alternatives:z.array(z.strictObject({owner:localId,target:localId.nullable()})).max(limits.alternatives)}),
  z.strictObject({status:z.literal("bound"),owner:localId,target:localId}),
]);
const quantityTarget=z.strictObject({kind:z.enum(["owner","ingredient","increment","clarification","unassigned"]),id:localId.nullable()});
const factSchema=z.discriminatedUnion("kind",[
  z.strictObject({...base,kind:z.literal("owner"),name:localId,nameKey:bounded.nullable()}),
  z.strictObject({...base,kind:z.literal("ingredient"),owner:localId,ingredient:localId,meaning:bounded.nullable()}),
  z.strictObject({...base,kind:z.literal("negation"),owner:localId,operator:localId,ingredient:localId,meaning:bounded.nullable()}),
  z.strictObject({...base,kind:z.literal("increment"),operator:localId,operand:localId.nullable(),binding}),
  z.strictObject({...base,kind:z.literal("quantity"),target:quantityTarget,status:z.enum(["exact","unresolved"]),
    alternatives:z.array(z.strictObject({value:z.number().finite().positive().nullable(),unitCode:bounded.nullable(),reason:localId})).max(limits.alternatives),
    numeral:localId.nullable(),unit:localId.nullable(),portion:localId.nullable(),measure:h.span,serving:h.span.nullable(),
    value:z.number().finite().positive().nullable(),unitCode:bounded.nullable(),reason:localId.nullable()}),
  z.strictObject({...base,kind:z.literal("qualifier"),owner:localId,atom:localId,role:localId.nullable()}),
  z.strictObject({...base,kind:z.literal("clarification"),atom:localId,increment:localId}),
  z.strictObject({...base,kind:z.literal("operation"),atom:localId,field:z.enum(["action","date","destination","unknown"]),reason:localId}),
  z.strictObject({...base,kind:z.literal("context"),atom:localId,status:z.enum(["available","absent","expired","unavailable","not_applicable","unknown"]),reason:localId}),
  z.strictObject({...base,kind:z.literal("unknown"),atom:localId,reason:localId}),
  z.strictObject({...base,kind:z.literal("discourse"),atom:localId,reason:localId}),
  z.strictObject({...base,kind:z.literal("connector"),atom:localId,relation:localId}),
]);
const pid=z.string().regex(/^[0-9a-f]{32}$/u);
const rowSchema=z.strictObject({id:pid,atoms:z.array(atomSchema).min(1).max(limits.rawText),facts:z.array(factSchema).min(1).max(limits.observations)});
const pairSchema=z.strictObject({id:pid,left:pid,right:pid,relation:z.enum(["preserve","change"]),
  aligned:z.array(z.tuple([localId.nullable(),localId.nullable()])).min(1).max(limits.observations),changed:z.array(z.number().int().nonnegative()).max(limits.observations)});
const labelsSchema=z.strictObject({nonce:z.string().regex(/^[0-9a-f]{64}$/u),rows:z.array(rowSchema).max(200),pairs:z.array(pairSchema).max(400)});
type Atom=z.infer<typeof atomSchema>;
type Fact=z.infer<typeof factSchema>;
type Row=z.infer<typeof rowSchema>;
type Pair=z.infer<typeof pairSchema>;
type Qty=Extract<Fact,{kind:"quantity"}>;
type Owner=Extract<Fact,{kind:"owner"}>;
type Increment=Extract<Fact,{kind:"increment"}>;
type Kind=Fact["kind"];
type PreparedRow={input:Input;atoms:Map<string,Atom>;facts:Map<string,Fact>};
type Actual={scope:Span;row?:FoodMaterialObservation;pending:boolean};
type Status="PROVED"|"PROVED_PENDING"|"MISSING"|"MISMATCH"|"UNSUPPORTED";
type Finding={status:Status;reason:string};
type Clock={expectedLexicalAtUtc:string};
type Pins=MaterialProofInputs&Clock;
type Reference=MaterialProofReference&Clock;
type Sealed=SealedMaterialProof&Clock;
function fail(reason:string):never{throw Error("generic-reference:"+reason);}
function unique<T extends {id:string}>(items:T[],name:string){
  const out=new Map(items.map(x=>[x.id,x]));if(out.size!==items.length)fail(name+"-duplicate");return out;
}
function atomFor(row:PreparedRow,id:string,role:Atom["role"],scope?:Span){
  const a=row.atoms.get(id);if(!a||a.role!==role||scope&&!h.inside(scope,a.span))return fail("atom-role-or-scope");return a;
}
function factFor<K extends Kind>(row:PreparedRow,id:string,kind:K):Extract<Fact,{kind:K}>{
  const f=row.facts.get(id);if(!f||f.kind!==kind)return fail("relation-target");return f as Extract<Fact,{kind:K}>;
}
function anchored(row:PreparedRow,f:Fact){
  if(!h.realSpan(row.input,f.scope))fail("fact-scope");
}
function proofAtoms(row:PreparedRow,f:Fact):string[]{
  const a=(id:string,role:Atom["role"])=>atomFor(row,id,role,f.scope).id;
  const owner=(id:string)=>{const o=factFor(row,id,"owner");if(!h.inside(f.scope,atomFor(row,o.name,"name").span))fail("relation-owner-scope");};
  switch(f.kind){
    case "owner": return [a(f.name,"name")];
    case "ingredient": owner(f.owner);return [a(f.ingredient,"ingredient")];
    case "negation": owner(f.owner);return [a(f.operator,"negation"),a(f.ingredient,"ingredient")];
    case "increment": {
      const {binding:b}=f;
      const candidate=(ownerId:string,target:string|null)=>{
        factFor(row,ownerId,"owner");
        if(target!==null){
          const q=factFor(row,target,"quantity");
          if(q.target.kind==="owner"&&q.target.id===ownerId)return;
          if(q.target.kind==="ingredient"&&q.target.id&&factFor(row,q.target.id,"ingredient").owner===ownerId)return;
          fail("increment-target-owner");
        }
      };
      if(b.status==="bound"){
        candidate(b.owner,b.target);
        const q=factFor(row,b.target,"quantity"),op=atomFor(row,f.operator,"increment",f.scope),o=factFor(row,b.owner,"owner");
        if(q.status!=="exact"||op.span.end>q.measure.start||!h.inside(f.scope,q.measure)||!h.inside(o.scope,op.span))fail("increment-bound-target");
      }
      else {
        const keys=b.alternatives.map(x=>JSON.stringify([x.owner,x.target]));
        const ownerIds=new Set(b.alternatives.map(x=>x.owner));
        if(new Set(keys).size!==keys.length||b.reason==="owner_unknown"&&keys.length||
          b.reason==="owner_ambiguous"&&ownerIds.size<2||
          b.reason==="increment_target_unresolved"&&(ownerIds.size>1||b.alternatives.some(x=>x.target===null)))fail("increment-alternatives");
        for(const c of b.alternatives)candidate(c.owner,c.target);
      }
      return [a(f.operator,"increment"),...(f.operand?[a(f.operand,"ingredient")]:[])];
    }
    case "quantity": return quantityAtoms(row,f);
    case "qualifier":owner(f.owner);return [a(f.atom,"qualifier")];
    case "clarification": {
      clarificationExtent(row,f.increment,atomFor(row,f.atom,"clarification",f.scope).span);
      return [a(f.atom,"clarification")];
    }
    case "operation":return [a(f.atom,"operation")];
    case "context":return [a(f.atom,"context")];
    case "unknown":return [a(f.atom,"unknown")];
    case "discourse":return [a(f.atom,"discourse")];
    case "connector":{
      const relation=row.facts.get(f.relation);
      if(!relation||!["ingredient","negation","increment","quantity","owner","operation","context","clarification","qualifier"].includes(relation.kind)||
        !h.inside(relation.scope,atomFor(row,f.atom,"connector").span))fail("connector-relation");
      return [a(f.atom,"connector")];
    }
  }
}
function clarificationExtent(row:PreparedRow,increment:string,span:Span){
  const p=factFor(row,increment,"increment"),op=atomFor(row,p.operator,"increment",p.scope).span;
  if(p.binding.status!=="unresolved")fail("clarification-bound-increment");
  if(!h.inside(p.scope,span)||span.end>op.start||/[;\r\n]/u.test(row.input.text.slice(span.start,op.start)))fail("clarification-pending-extent");
  // Another independent owner occurrence between antecedent and operator
  // is not established as a part of this pending observation by an ID alone.
  if([...row.facts.values()].some(f=>f.kind==="owner"&&
    atomFor(row,f.name,"name").span.start>=span.end&&atomFor(row,f.name,"name").span.start<op.start))fail("clarification-pending-extent");
}
function quantityAtoms(row:PreparedRow,f:Qty){
  const {input}=row;
  if(!h.realSpan(input,f.measure)||!h.inside(f.scope,f.measure)||
    f.serving&&(!h.realSpan(input,f.serving)||!h.inside(f.scope,f.serving)||!h.inside(f.serving,f.measure)))fail("quantity-anchor");
  if(f.target.kind==="unassigned"){if(f.target.id!==null)fail("quantity-target");}
  else {
    if(f.target.id===null)return fail("quantity-target");
    const target=factFor(row,f.target.id,f.target.kind);
    if(!h.inside(target.scope,f.measure)||f.serving&&!h.inside(target.scope,f.serving))fail("quantity-target-scope");
    if(target.kind==="clarification"){
      clarificationExtent(row,target.increment,f.measure);
      if(f.serving)clarificationExtent(row,target.increment,f.serving);
    }
    if(target.kind==="increment"){
      if(target.binding.status!=="unresolved")fail("quantity-bound-increment");
      const op=atomFor(row,target.operator,"increment",target.scope).span;
      if(op.end>f.measure.start||f.serving&&op.end>f.serving.start||
        /[;\r\n]/u.test(input.text.slice(op.end,f.measure.end)))fail("pending-measure-order");
    }
  }
  const parts=[...(f.numeral?[atomFor(row,f.numeral,"numeral",f.measure)]:[]),
    ...(f.unit?[atomFor(row,f.unit,"unit",f.measure)]:[]),...(f.portion?[atomFor(row,f.portion,"portion",f.measure)]:[])];
  if(!parts.length||new Set(parts.map(x=>x.id)).size!==parts.length||
    f.status==="exact"&&(!f.numeral||f.value===null||f.unitCode===null||f.reason!==null||f.portion!==null||f.alternatives.length>0||f.unit===null&&f.unitCode!=="un")||
    f.status==="unresolved"&&(f.reason===null||new Set(f.alternatives.map(a=>JSON.stringify([a.value,a.unitCode]))).size!==f.alternatives.length)||f.value!==null&&f.numeral===null||f.portion!==null&&f.value!==null)fail("quantity-state");
  // A broad measure cannot hide an unrelated role. The independent author,
  // not this structural check, determines the semantic value of each token.
  if(Math.min(...parts.map(x=>x.span.start))!==f.measure.start||Math.max(...parts.map(x=>x.span.end))!==f.measure.end)fail("quantity-measure-boundaries");
  const allowed=new Set(parts.map(x=>x.id));
  for(const a of row.atoms.values()){
    for(const extent of [f.measure,...(f.serving?[f.serving]:[])]){
      if(a.span.start<extent.end&&extent.start<a.span.end&&
        (!h.inside(extent,a.span)||!allowed.has(a.id)&&a.role!=="separator"&&a.role!=="connector"))fail("quantity-crossed-atoms");
    }
  }
  return parts.map(x=>x.id);
}
function checkReference(input:Input,label:Row):PreparedRow {
  const row={input,atoms:unique(label.atoms,"atom"),facts:unique(label.facts,"fact")};
  let end=0;
  for(const a of row.atoms.values()){
    if(a.sourceRef!==h.sourceRef(input)||a.span.end>input.text.length||!hasSourceUtf16Boundary(input.text,a.span.start)||!hasSourceUtf16Boundary(input.text,a.span.end)||a.role!=="separator"&&!h.realSpan(input,a.span)||a.span.start!==end||a.literal!==h.literal(input,a.span))fail("atom-coverage-or-source");
    if(a.role==="separator"&&!/^[\s,;:.!?]+$/u.test(a.literal))fail("separator-not-structural");
    // Decimal punctuation between numerals is part of the numeral. No
    // automatic dismissal of punctuation in names: authorial review remains.
    if(a.role==="separator"&&/[.,]/u.test(a.literal)&&/\d$/u.test(input.text.slice(0,a.span.start))&&/^\d/u.test(input.text.slice(a.span.end)))fail("separator-between-numerals");
    end=a.span.end;
  }
  if(end!==input.text.length)fail("atom-coverage-or-source");
  const assigned=new Set<string>(),quantities=new Set<string>(),incrementTargets=new Set<string>();
  for(const f of row.facts.values()){
    anchored(row,f);
    if(f.kind==="increment"&&f.binding.status==="bound"){
      if(incrementTargets.has(f.binding.target))fail("increment-target-reused");incrementTargets.add(f.binding.target);
    }
    if(f.kind==="quantity"&&f.target.id!==null){
      const key=f.target.kind+":"+f.target.id;
      if(quantities.has(key))fail("quantity-duplicate-target");quantities.add(key);
    }
    for(const id of proofAtoms(row,f)){
      if(assigned.has(id))fail("atom-reused");assigned.add(id);
    }
  }
  if([...row.atoms.values()].some(a=>a.role!=="separator"&&!assigned.has(a.id)))fail("atom-unassigned");
  return row;
}
function prepared(config:Pins,profile:Profile){
  h.pin(config.manifest,config.pinnedManifestSha256,"manifest");
  const manifest=profile===genericReferenceProfile?h.decode(config.manifest,manifestSchema,"manifest"):
    h.decode(config.manifest,manifestSchemaV2,"manifest");
  if(manifest.lexicalAtUtc!==config.expectedLexicalAtUtc)fail("clock-pin");
  return {manifest,inputs:h.verifyInputBytes(config,manifest)};
}
export function prepareGenericReferenceInputs(config:Pins){return prepareGenericReferenceInputsFor(config,genericReferenceProfile);}
export function prepareGenericReferenceInputsV2(config:Pins){return prepareGenericReferenceInputsFor(config,genericReferenceProfileV2);}
function prepareGenericReferenceInputsFor(config:Pins,profile:Profile){
  const {manifest,inputs}=prepared(config,profile);
  return {lexiconRevision:manifest.lexiconRevision,inputs:[...inputs.values()].map(x=>({id:x.id,rawText:x.text,modality:x.modality,sourceRef:h.sourceRef(x)}))};
}
function semantic(row:PreparedRow,f:Fact,aligned:Map<string,number>,projection:"author"|"wire"){
  const ix=(id:string|null)=>id===null?null:aligned.get(id);
  const literal=(id:string|null)=>id===null?null:row.atoms.get(id)!.literal;
  // Projection is the independent reference, used downstream only for members
  // proved by the exact comparator. Not a guess from output or normalizedText.
  switch(f.kind){
    case "owner":return [f.kind,f.nameKey??literal(f.name)];
    case "quantity":return [f.kind,f.target.kind,ix(f.target.id),f.status,f.value,f.unitCode??literal(f.unit),f.reason,literal(f.portion),f.alternatives];
    case "ingredient":return [f.kind,ix(f.owner),projection==="author"?f.meaning:literal(f.ingredient)];
    case "negation":return [f.kind,ix(f.owner),projection==="author"?f.meaning:literal(f.ingredient)];
    case "increment":return [f.kind,f.binding.status,f.binding.status==="bound"?[ix(f.binding.owner),ix(f.binding.target)]:[f.binding.reason,f.binding.alternatives.map(a=>JSON.stringify([ix(a.owner),ix(a.target)])).sort()],literal(f.operand)];
    default:return [f.kind,null]; // unsupported class; cannot prove a pair involving it
  }
}
function projectionCapable(f:Fact){
  if(f.kind==="owner")return f.nameKey!==null;
  if(f.kind==="quantity")return f.status==="exact"&&f.unitCode!==null&&f.value!==null;
  if(f.kind==="ingredient"||f.kind==="negation")return f.meaning!==null;
  if(f.kind==="increment")return f.binding.status==="unresolved"&&f.binding.reason==="owner_unknown"&&f.operand===null;
  return false;
}
function checkedPairs(pairs:Pair[],rows:Map<string,PreparedRow>){
  unique(pairs,"pair");
  const seen=new Set<string>(),comparable=new Set<string>();
  for(const p of pairs){
    const left=rows.get(p.left),right=rows.get(p.right);
    const k=[p.left,p.right].sort().join(":");
    if(!left||!right||p.left===p.right||seen.has(k)||left.input.split!==right.input.split||left.input.semanticGroup!==right.input.semanticGroup)return fail("pair-partition");
    seen.add(k);
    const a=new Map<string,number>(),b=new Map<string,number>();
    for(const [i,[l,r]] of p.aligned.entries()){
      if(l===null&&r===null||l!==null&&(a.has(l)||!left.facts.has(l))||r!==null&&(b.has(r)||!right.facts.has(r)))fail("pair-alignment");
      if(l!==null)a.set(l,i);if(r!==null)b.set(r,i);
    }
    if(a.size!==left.facts.size||b.size!==right.facts.size)fail("pair-alignment");
    const declared=[...p.changed].sort((x,y)=>x-y);
    if(new Set(declared).size!==declared.length||declared.some(i=>i>=p.aligned.length)||
      p.relation==="preserve"&&declared.length||p.relation==="change"&&!declared.length)fail("pair-relation");
    // For unsupported classes, preserve the authored declaration and alignment
    // but do not infer a projection/credit. A non-measured pair can be authored.
    if(![...left.facts.values(),...right.facts.values()].every(projectionCapable))continue;
    const changed=(projection:"author"|"wire")=>p.aligned.flatMap(([l,r],i)=>JSON.stringify(l===null?null:semantic(left,left.facts.get(l)!,a,projection))!==
      JSON.stringify(r===null?null:semantic(right,right.facts.get(r)!,b,projection))?[i]:[]);
    if(JSON.stringify(changed("author"))!==JSON.stringify(declared))fail("pair-relation");
    // The exact wire proves the anchored ingredient literal, NOT the
    // independently authored meaning. Preserve the latter as a declaration,
    // but do not award a pair whose declared relation is not corroborated by
    // the conservative projection of actually provable fields.
    if(JSON.stringify(changed("wire"))===JSON.stringify(declared))comparable.add(p.id);
  }
  return comparable;
}
function references(manifest:Manifest,inputs:Map<string,Input>,bytes:Uint8Array){
  h.pin(bytes,manifest.labelsSha256,"labels");
  const data=h.decode(bytes,labelsSchema,"labels"),labels=h.index(data.rows,"labels",inputs);
  const rows=new Map([...inputs].map(([id,input])=>[id,checkReference(input,labels.get(id)!)]));
  const comparable=checkedPairs(data.pairs,rows);
  return {rows,pairs:data.pairs,comparable};
}
export function preflightGenericReference(config:Reference){return preflightGenericReferenceFor(config,genericReferenceProfile);}
export function preflightGenericReferenceV2(config:Reference){return preflightGenericReferenceFor(config,genericReferenceProfileV2);}
function preflightGenericReferenceFor<P extends Profile>(config:Reference,profile:P){
  const {manifest,inputs}=prepared(config,profile);
  if(manifest.comparatorSha!==config.comparatorCheckoutSha)fail("comparator-checkout");
  const {rows,pairs}=references(manifest,inputs,config.labels);
  const counts:Record<string,number>={};
  for(const row of rows.values())for(const f of row.facts.values())counts[f.kind]=(counts[f.kind]??0)+1;
  return {profile,caseCount:rows.size,counts,pairCount:pairs.length,
    semanticClassification:"INDEPENDENT_REVIEW_REQUIRED",authority:"reference-structure-only"};
}

/** Default unsupported: this first transport accepts only validated R3-v2.
 * No R2/R4 adaptation. Conditional proof does not imply producer coverage. */
export const genericWireCapabilities={
  "r3-pending-increment-v2":{
    owner:"STRICT_NOMINAL",quantity:"EXACT_BOUND_OR_PENDING",ingredient:"MEASURED_BOUND",negation:"LOCAL_BOUND",
    increment:"OWNER_UNKNOWN_ONLY",qualifier:"UNSUPPORTED",clarification:"UNSUPPORTED",operation:"UNSUPPORTED",
    context:"UNSUPPORTED",unknown:"UNSUPPORTED",discourse:"UNSUPPORTED",connector:"UNSUPPORTED",
  },
} as const;
function captured(input:Input,revision:string,result:z.infer<typeof h.outputsSchema>[number]["result"]):Actual[]{
  if(result.diagnosticProfile!==wire||!("observations" in result))fail("unsupported-wire-or-technical");
  const affected="affected" in result?result.affected:[];
  if(result.observations.length+affected.length>limits.observations)fail("occurrence-budget");
  const parsed=parseFoodMaterialObservationBatch([...result.observations,...affected.flatMap(a=>a.pendingObservation===undefined?[]:[a.pendingObservation])]);
  if(!parsed.ok)return fail("invalid-wire");
  const all=parsed.value,ordinary=all.slice(0,result.observations.length),pending=all.slice(ordinary.length);
  h.verifyCaptureProvenance(input,revision,all);
  const ids=new Set(ordinary.map(r=>r.observationId));
  if(ids.size!==ordinary.length||ordinary.some(r=>r.materialClaims.some(c=>c.binding.status!=="bound")))fail("ordinary-pending");
  let childIndex=0;
  const actual:Actual[]=ordinary.map(row=>({scope:h.scopeOf(input,row.surfaceSpan),row,pending:false}));
  for(const a of affected){
    const scope=h.scopeOf(input,a.surfaceSpan);
    if(ids.has(a.observationId))fail("affected-duplicate");ids.add(a.observationId);
    const child=a.pendingObservation===undefined?undefined:pending[childIndex++];
    if(a.pendingObservation!==undefined&&(!child||child.observationId!==a.observationId||!h.same(child.surfaceSpan.span,scope)))fail("pending-parent");
    actual.push({scope,row:child,pending:true});
  }
  if(pending.length!==childIndex)fail("pending-parent");
  return actual;
}
const finding=(status:Status,reason:string):Finding=>({status,reason});
function quantityFor(row:PreparedRow,id:string){
  return [...row.facts.values()].find((f):f is Qty=>f.kind==="quantity"&&f.target.id===id);
}
function exact(q:Qty|undefined):q is Qty&{value:number;unitCode:string}{
  return !!q&&q.status==="exact"&&q.value!==null&&q.unitCode!==null;
}
// Capability belongs to the authored reference and fixed wire profile, not
// to the presence, absence or correctness of a captured occurrence.
function ownerCapable(ref:PreparedRow,owner:Owner):owner is Owner&{nameKey:string}{
  const q=quantityFor(ref,owner.id);
  return owner.nameKey!==null&&(!q||exact(q)&&q.serving!==null);
}
function incrementCapable(ref:PreparedRow,f:Increment){
  const q=quantityFor(ref,f.id),b=f.binding;
  return b.status==="unresolved"&&b.reason==="owner_unknown"&&!b.alternatives.length&&f.operand===null&&(!q||exact(q));
}
function proofCapable(ref:PreparedRow,f:Fact):boolean{
  switch(f.kind){
    case "owner":return ownerCapable(ref,f);
    case "ingredient":return ownerCapable(ref,factFor(ref,f.owner,"owner"))&&exact(quantityFor(ref,f.id));
    case "negation":return ownerCapable(ref,factFor(ref,f.owner,"owner"));
    case "increment":return incrementCapable(ref,f);
    case "quantity":
      if(f.target.id===null||!exact(f))return false;
      if(f.target.kind==="owner")return ownerCapable(ref,factFor(ref,f.target.id,"owner"));
      if(f.target.kind==="ingredient")return proofCapable(ref,factFor(ref,f.target.id,"ingredient"));
      if(f.target.kind==="increment")return incrementCapable(ref,factFor(ref,f.target.id,"increment"));
      return false;
    default:return false;
  }
}
type RecordFinding=(id:string,status:Status,reason:string)=>void;
function sameRole(row:PreparedRow,id:string){return row.atoms.get(id)!.span;}
function scopeContains(scope:Span,row:FoodMaterialObservation){return row.surfaceSpan.span!==null&&h.inside(scope,row.surfaceSpan.span);}
// A same-name S2 variant is a hypothesis/transport decoration, not a
// nutritional or canonical-identity expectation of this generic reference.
// Derive the only permissible witness from the pinned snapshot and authored
// literal. Never take the expected entry ID or variant from the output.
function pinnedNominalDecoration(ref:PreparedRow,owner:Owner&{nameKey:string},actual:FoodMaterialObservation,roles:LexicalRoles|undefined){
  if(!roles||!actual.normalizationPath.some(step=>step.stage==="S2"))return undefined;
  if(h.spelling(ref.atoms.get(owner.name)!.literal)!==owner.nameKey)return undefined;
  const row=h.uniqueNominalRole(owner.nameKey,roles);
  if(!row||row.targetRef===null||actual.normalizationPath.some(step=>step.stage==="S2"&&step.confidence!==row.confidence))return undefined;
  return {entryId:row.id,variant:row.targetRef};
}
function proveOwnerGroup(ref:PreparedRow,owner:Owner,actual:FoodMaterialObservation,put:RecordFinding,roles:LexicalRoles|undefined){
  const {input}=ref,q=quantityFor(ref,owner.id);
  const local=[...ref.facts.values()].filter((f):f is Extract<Fact,{kind:"ingredient"|"negation"}>=>(f.kind==="ingredient"||f.kind==="negation")&&f.owner===owner.id);
  const linked=[owner,...(q?[q]:[]),...local,...local.flatMap(f=>{const amount=quantityFor(ref,f.id);return amount?[amount]:[];})];
  const mark=(status:Status,reason:string)=>linked.forEach(f=>put(f.id,status,reason));
  if(!ownerCapable(ref,owner)){
    mark("UNSUPPORTED","owner-hint-or-whole-quantity");return;
  }
  const lexical=pinnedNominalDecoration(ref,owner,actual,roles);
  const gold={name:sameRole(ref,owner.name),nameHint:owner.nameKey,...(lexical?{lexical}:{}),
    whole:q&&exact(q)&&q.serving?{status:"exact" as const,value:q.value,unit:q.unitCode,measure:q.measure,serving:q.serving}:{status:"absent" as const}};
  const observedNominal=actual.unresolvedReason===null||roles!==undefined&&actual.unresolvedReason==="unknown_surface";
  if(!observedNominal||!h.ownerProof(input,actual,gold)){mark("MISMATCH","owner-or-quantity-proof");return;}
  if(!scopeContains(owner.scope,actual)){mark("MISMATCH","owner-scope");return;}
  const used=new Set<number>(),usedEvidence=new Set<string>();
  put(owner.id,"PROVED","anchored-owner");
  if(q)put(q.id,"PROVED","anchored-whole");
  for(const f of local){
    const amount=quantityFor(ref,f.id);
    if(f.kind==="ingredient"&&!exact(amount)){
      put(f.id,"UNSUPPORTED","unmeasured-ingredient");
      if(amount)put(amount.id,"UNSUPPORTED","unmeasured-ingredient-quantity");
      continue;
    }
    const goldFact=f.kind==="ingredient"&&exact(amount)?{kind:"ingredient-measured" as const,scope:f.scope,owner:gold,
      ingredient:sameRole(ref,f.ingredient),amount:{value:amount.value,unit:amount.unitCode,measure:amount.measure}}:
      f.kind==="negation"?{kind:"negation-local" as const,scope:f.scope,owner:gold,ingredient:sameRole(ref,f.ingredient),operator:sameRole(ref,f.operator)}:null;
    if(!goldFact)continue;
    const matches=actual.materialClaims.flatMap((claim,i)=>scopeContains(f.scope,actual)&&h.provesFact(input,{...actual,materialClaims:[claim]},goldFact)?[{claim,i}]:[]);
    if(matches.length!==1||used.has(matches[0].i)){
      put(f.id,"MISMATCH","claim-occurrence");
      if(amount)put(amount.id,"MISMATCH","claim-quantity");continue;
    }
    const {claim,i}=matches[0];used.add(i);
    if(claim.kind==="increment")return fail("unexpected-increment");
    usedEvidence.add(claim.ingredient.evidenceId);
    if(claim.kind==="ingredient"&&claim.amount)usedEvidence.add(claim.amount.evidenceId);
    if(claim.kind==="negation")usedEvidence.add(claim.operatorEvidenceId);
    put(f.id,"PROVED","anchored-material");
    if(amount)put(amount.id,"PROVED","anchored-material-amount");
  }
  if(used.size!==actual.materialClaims.length||actual.evidence.some(e=>e.field.startsWith("material.")?!usedEvidence.has(e.evidenceId):e.field!=="identity.foodName"&&e.field!=="quantity.value"))
    mark("MISMATCH","unreconciled-claim-or-evidence");
}
function proveIncrement(ref:PreparedRow,f:Increment,row:FoodMaterialObservation,put:RecordFinding){
  const q=quantityFor(ref,f.id);
  const mark=(status:Status,reason:string)=>{put(f.id,status,reason);if(q)put(q.id,status,reason);};
  if(!incrementCapable(ref,f)){
    mark("UNSUPPORTED","increment-binding-or-amount");return;
  }
  const [claim]=row.materialClaims,identity=row.identityHints;
  if(row.materialClaims.length!==1||claim.kind!=="increment"||claim.binding.status!=="unresolved"||
    claim.binding.reason!=="owner_unknown"||claim.binding.candidateObservationIds.length||claim.ingredient!==null||claim.target!==null||
    row.normalizedInput!==null||identity.foodName!==null||identity.brand!==null||identity.variant!==null||identity.barcode!==null||
    identity.preparation.length||identity.qualifiers.length||!h.absentQuantity(row.quantityHints)||row.quantityHints.servingText!==null||
    row.alternatives.length||row.normalizationPath.length||row.interpreterVersion!==null||row.unresolvedReason!=="unknown_surface"||
    row.evidence.length!==(q?2:1)||!h.provesFact(ref.input,row,{kind:"pending-increment",scope:f.scope,operator:sameRole(ref,f.operator),
      amount:exact(q)?{value:q.value,unit:q.unitCode,measure:q.measure}:null})){
    mark("MISMATCH","pending-authority");return;
  }
  mark("PROVED_PENDING","exact-owner-unknown"); 
}
function compareCase(ref:PreparedRow,actual:Actual[],roles:LexicalRoles|undefined){
  const findings=new Map<string,Finding>([...ref.facts.values()].map(f=>[f.id,finding("UNSUPPORTED","not-proven-by-wire-class")]));
  const capable=new Set([...ref.facts.values()].filter(f=>proofCapable(ref,f)).map(f=>f.id));
  const put:RecordFinding=(id,status,reason)=>{findings.set(id,finding(capable.has(id)?status:"UNSUPPORTED",reason));};
  const used=new Set<number>();
  for(const f of ref.facts.values()){
    if(f.kind!=="owner"&&f.kind!=="increment")continue;
    const candidates=actual.flatMap((a,i)=>{
      if(f.kind==="increment")return a.pending&&h.same(a.scope,f.scope)?[i]:[];
      return !a.pending&&a.row&&a.row.evidence.some(e=>h.proof(ref.input,e,"identity.foodName",sameRole(ref,f.name),ref.atoms.get(f.name)!.literal))?[i]:[];
    });
    const q=quantityFor(ref,f.id);
    const mark=(status:Status,reason:string)=>{
      put(f.id,status,reason);if(q)put(q.id,status,reason);
      if(f.kind==="owner")for(const child of ref.facts.values()){
        if((child.kind==="ingredient"||child.kind==="negation")&&child.owner===f.id){
          put(child.id,status,reason);const amount=quantityFor(ref,child.id);if(amount)put(amount.id,status,reason);
        }
      }
    };
    if(!candidates.length){mark("MISSING","occurrence-absent");continue;}
    if(candidates.length!==1||used.has(candidates[0])){candidates.forEach(i=>used.add(i));mark("MISMATCH","duplicate-or-reused-occurrence");continue;}
    const i=candidates[0],a=actual[i];used.add(i);
    if(!a.row){mark("MISSING","typed-evidence-absent");continue;}
    if(f.kind==="owner")proveOwnerGroup(ref,f,a.row,put,roles);
    else proveIncrement(ref,f,a.row,put);
  }
  const extra=actual.length-used.size;
  const proved=(x:Finding)=>x.status==="PROVED"||x.status==="PROVED_PENDING";
  const material=[...ref.facts.values()].filter(f=>!["operation","context","connector","discourse"].includes(f.kind));
  const foodComplete=extra===0&&material.length>0&&material.every(f=>proved(findings.get(f.id)!));
  const integralEvidenceComplete=foodComplete&&[...findings.values()].every(proved);
  return {findings,extra,foodComplete,integralEvidenceComplete};
}
export function compareGenericReference(config:Sealed){return compareGenericReferenceFor(config,genericReferenceProfile);}
export function compareGenericReferenceV2(config:Sealed){return compareGenericReferenceFor(config,genericReferenceProfileV2);}
function compareGenericReferenceFor<P extends Profile>(config:Sealed,profile:P){
  const {manifest,inputs}=prepared(config,profile);
  if(manifest.comparatorSha!==config.comparatorCheckoutSha)fail("comparator-checkout");
  const receipt=profile===genericReferenceProfile?h.verifyReceiptBytes(config,manifest,receiptSchema):
    h.verifyReceiptBytes(config,manifest,receiptSchemaV2);
  if(receipt.lexicalAtUtc!==manifest.lexicalAtUtc)fail("receipt-clock");
  const outputs=h.index(h.decode(config.outputs,h.outputsSchema,"outputs"),"outputs",inputs);
  const captures=new Map([...inputs].map(([id,input])=>[id,captured(input,manifest.lexiconRevision,outputs.get(id)!.result)]));
  const roles=profile===genericReferenceProfileV2?h.lexicalRolesFor(config.lexiconSnapshot):undefined;
  const {rows,pairs,comparable}=references(manifest,inputs,config.readLabels());
  const results=new Map([...rows].map(([id,row])=>[id,compareCase(row,captures.get(id)!,roles)]));
  const totals:Record<Status,number>={PROVED:0,PROVED_PENDING:0,MISSING:0,MISMATCH:0,UNSUPPORTED:0};
  const strata:Record<string,Record<Status,number>>={},reasons:Record<string,number>={};
  let expected=0,foodExpected=0,foodCompleteConditional=0,integralEvidenceCompleteConditional=0,extra=0;
  for(const [id,row] of rows){
    const result=results.get(id)!;extra+=result.extra;
    expected+=row.facts.size;foodExpected+=[...row.facts.values()].filter(f=>!["operation","context","connector","discourse"].includes(f.kind)).length;
    if(result.foodComplete)foodCompleteConditional++;
    if(result.integralEvidenceComplete)integralEvidenceCompleteConditional++;
    for(const f of row.facts.values()){
      const found=result.findings.get(f.id)!;const status=found.status;totals[status]++;
      const reason=f.kind+"/"+status+"/"+found.reason;reasons[reason]=(reasons[reason]??0)+1;
      const cell=row.input.split+"/"+row.input.modality+"/"+f.kind;
      (strata[cell]??={PROVED:0,PROVED_PENDING:0,MISSING:0,MISMATCH:0,UNSUPPORTED:0})[status]++;
    }
  }
  const pairResults=pairs.map(p=>({id:p.id,relation:p.relation,status:
    comparable.has(p.id)&&results.get(p.left)!.integralEvidenceComplete&&results.get(p.right)!.integralEvidenceComplete?"PROVED_WIRE_RELATION_CONDITIONAL":"NOT_MEASURED",scope:"wire-projection-only"}));
  return {profile,wire,authority:"diagnostic-only",semanticClassification:"INDEPENDENT_REVIEW_REQUIRED",conditionalCompletenessBasis:"AUTHORIAL_CLASSIFICATION_NOT_INDEPENDENTLY_VERIFIED",
    studyId:manifest.studyId,runId:receipt.runId,manifestSha256:config.pinnedManifestSha256,receiptSha256:config.pinnedReceiptSha256,
    inputsSha256:manifest.inputsSha256,labelsSha256:manifest.labelsSha256,outputsSha256:receipt.outputsSha256,
    caseCount:rows.size,expected,foodExpected,totals,strata,reasons,extra,foodCompleteConditional,integralEvidenceCompleteConditional,pairResults,
    // No claim of integral semantic clearance, operation/persistence or reviewer
    // independence from caller-supplied bytes. No self-attested bypass.
    completeCases:0,operationalEffects:"NOT_MEASURED"} as const;
}
