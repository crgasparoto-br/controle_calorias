/** Test-only prospective reference. Authorial classifications are not parser decisions. */
import { z } from "zod";
import { FOOD_CONTRACT_LIMITS as limits } from "../contracts";
import { hasSourceUtf16Boundary } from "./sourceUtf16Boundary";
import { parseFoodMaterialObservationBatch, parseFoodMaterialClarificationObservationBatch,
  type FoodMaterialObservation, type FoodMaterialClarificationObservation } from "../schemas";
import { foodAnchorSchema } from "../schemaShared";
import { parseTerminalUnboundMeasure, parseWrittenAffectedMeasure, type TerminalUnboundMeasure } from "../materialObservationSchemas";
import { TERMINAL_CONSTITUENT_METRIC, isCompleteHardSemicolonPartition, splitFoodSurface, type MaterialSegmentSyntax } from "../linguisticSurface";
import {
  individualMaterialProofPrimitives as h, type IndividualMaterialInput as Input, type IndividualMaterialSpan as Span,
  type MaterialProofInputs, type MaterialProofReference, type SealedMaterialProof,
} from "./semanticConservation1341.material-proof.test.support";

export const genericReferenceProfile = "a3-generic-reference-v1";
export const genericReferenceProfileV2 = "a3-generic-reference-v2";
export const genericReferenceProfileV3 = "a3-generic-reference-v3";
// R4 is a distinct capture wire of the SAME authored reference/comparator.
export const genericReferenceProfileR4 = "a3-generic-reference-r4-v1";
type Profile=typeof genericReferenceProfile|typeof genericReferenceProfileV2|typeof genericReferenceProfileV3|typeof genericReferenceProfileR4;
const hasOwnerAlternatives=(profile:Profile)=>profile===genericReferenceProfileV3||profile===genericReferenceProfileR4;
const wire = "r3-pending-increment-v2";
const ownerWire = "r3-pending-owner-alternatives-v1";
const manifestSchema=h.manifestSchema.extend({profile:z.literal(genericReferenceProfile),lexicalAtUtc:h.lexicalUtc});
const receiptSchema=h.receiptSchema.extend({profile:z.literal(genericReferenceProfile),lexicalAtUtc:h.lexicalUtc});
const manifestSchemaV2=h.manifestSchema.extend({profile:z.literal(genericReferenceProfileV2),lexicalAtUtc:h.lexicalUtc});
const receiptSchemaV2=h.receiptSchema.extend({profile:z.literal(genericReferenceProfileV2),lexicalAtUtc:h.lexicalUtc});
const manifestSchemaV3=h.manifestSchema.extend({profile:z.literal(genericReferenceProfileV3),lexicalAtUtc:h.lexicalUtc});
const receiptSchemaV3=h.receiptSchema.extend({profile:z.literal(genericReferenceProfileV3),lexicalAtUtc:h.lexicalUtc});
const manifestSchemaR4=h.manifestSchema.extend({profile:z.literal(genericReferenceProfileR4),lexicalAtUtc:h.lexicalUtc,
  syntheticTranscriptIds:z.array(z.string().regex(/^[0-9a-f]{32}$/u)).min(1).max(200).optional(),
  naturalCompositionIds:z.array(z.string().regex(/^[0-9a-f]{32}$/u)).min(1).max(200).optional()});
const receiptSchemaR4=h.receiptSchema.extend({profile:z.literal(genericReferenceProfileR4),lexicalAtUtc:h.lexicalUtc});
type Manifest=z.infer<typeof manifestSchema>|z.infer<typeof manifestSchemaV2>|z.infer<typeof manifestSchemaV3>|z.infer<typeof manifestSchemaR4>;
const r4Affected=z.strictObject({observationId:z.string().min(1).max(200),surfaceSpan:foodAnchorSchema,
  pendingObservation:z.unknown().optional(),terminalUnboundMeasure:z.unknown().optional(),writtenMeasureForClarification:z.unknown().optional()});
const r4Observations=z.array(z.unknown()).max(limits.observations);
const r4ResultSchema=z.union([
  z.strictObject({ok:z.literal(true),observations:r4Observations}),
  z.strictObject({ok:z.literal(false),reason:z.literal("unproven-material"),observations:r4Observations,
    affected:z.array(r4Affected).min(1).max(limits.observations)}),
  z.strictObject({ok:z.literal(false),reason:z.enum(["unsupported-input","invalid-material-observations"])}),
]);
const r4OutputsSchema=z.array(z.strictObject({id:z.string().regex(/^[0-9a-f]{32}$/u),result:r4ResultSchema})).max(200);
type LexicalRoles=ReturnType<typeof h.lexicalRolesFor>;
type R4RoleProof=((literal:string)=>boolean)&{protectedTerms:string[];allTerms:Set<string>;naturalCompatible:boolean};
function r4RoleProof(snapshot:Uint8Array,roles:LexicalRoles):R4RoleProof{
  const rows=h.decode(snapshot,z.array(h.lexicalRow.extend({term:z.string()})).max(5000),"r4-lexicon");
  const proves=(literal:string)=>{
    const key=h.spelling(literal);
    const role=h.uniqueNominalRole(key,roles);
    const matches=rows.filter(row=>h.spelling(row.normalizedTerm)===key||h.spelling(row.term)===key);
    return !!role&&matches.length===1&&matches[0].id===role.id&&rows.filter(row=>row.id===role.id).length===1;
  };
  // Conservative authorial role proof: no weaker interpretation of unit or
  // protection rows while reconstructing the natural partition.
  return Object.assign(proves,{
    protectedTerms:rows.filter(row=>row.kind==="protected_token").map(row=>row.normalizedTerm),
    allTerms:new Set(rows.flatMap(row=>[h.spelling(row.normalizedTerm),h.spelling(row.term)])),
    naturalCompatible:!rows.some(row=>row.kind==="unit_term"||row.kind==="portion_term"),
  });
}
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
const materialRelationSchema=z.strictObject({slots:z.array(z.number().int().nonnegative()).min(1).max(limits.observations),
  relation:z.enum(["preserve","change"]),changed:z.array(z.number().int().nonnegative()).max(limits.observations)});
const r4PairSchema=pairSchema.extend({materialRelation:materialRelationSchema.optional()});
const r4LabelsSchema=labelsSchema.extend({pairs:z.array(r4PairSchema).max(400)});
type Atom=z.infer<typeof atomSchema>;
type Fact=z.infer<typeof factSchema>;
type Row=z.infer<typeof rowSchema>;
type Pair=z.infer<typeof pairSchema>;
type R4Pair=z.infer<typeof r4PairSchema>;
type Qty=Extract<Fact,{kind:"quantity"}>;
type Owner=Extract<Fact,{kind:"owner"}>;
type Increment=Extract<Fact,{kind:"increment"}>;
type Kind=Fact["kind"];
type PreparedRow={input:Input;atoms:Map<string,Atom>;facts:Map<string,Fact>};
type ProofObservation=FoodMaterialObservation|FoodMaterialClarificationObservation;
type Actual={id:string;scope:Span;row?:ProofObservation;pending:boolean;terminal?:TerminalUnboundMeasure};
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
    profile===genericReferenceProfileV2?h.decode(config.manifest,manifestSchemaV2,"manifest"):
    profile===genericReferenceProfileV3?h.decode(config.manifest,manifestSchemaV3,"manifest"):
    h.decode(config.manifest,manifestSchemaR4,"manifest");
  if(manifest.lexicalAtUtc!==config.expectedLexicalAtUtc)fail("clock-pin");
  const inputs=h.verifyInputBytes(config,manifest);
  const syntheticTranscriptIds=manifest.profile===genericReferenceProfileR4?manifest.syntheticTranscriptIds:undefined;
  if(syntheticTranscriptIds&&(new Set(syntheticTranscriptIds).size!==syntheticTranscriptIds.length||
      syntheticTranscriptIds.some(id=>inputs.get(id)?.modality!=="audio_transcript")))fail("synthetic-transcript-selection");
  const naturalCompositionIds=manifest.profile===genericReferenceProfileR4?manifest.naturalCompositionIds:undefined;
  if(naturalCompositionIds&&(new Set(naturalCompositionIds).size!==naturalCompositionIds.length||
      naturalCompositionIds.some(id=>!inputs.has(id)||/[;\r\n]/u.test(inputs.get(id)!.text)||
        inputs.get(id)!.modality==="audio_transcript"&&!syntheticTranscriptIds?.includes(id))))fail("natural-composition-selection");
  return {manifest,inputs,syntheticTranscriptIds,naturalCompositionIds};
}
export function prepareGenericReferenceInputs(config:Pins){return prepareGenericReferenceInputsFor(config,genericReferenceProfile);}
export function prepareGenericReferenceInputsV2(config:Pins){return prepareGenericReferenceInputsFor(config,genericReferenceProfileV2);}
export function prepareGenericReferenceInputsV3(config:Pins){return prepareGenericReferenceInputsFor(config,genericReferenceProfileV3);}
export function prepareGenericReferenceInputsR4(config:Pins){return prepareGenericReferenceInputsFor(config,genericReferenceProfileR4);}
function prepareGenericReferenceInputsFor(config:Pins,profile:Profile){
  const {manifest,inputs,syntheticTranscriptIds,naturalCompositionIds}=prepared(config,profile);
  return {lexiconRevision:manifest.lexiconRevision,inputs:[...inputs.values()].map(x=>({id:x.id,rawText:x.text,modality:x.modality,sourceRef:h.sourceRef(x)})),
    ...(syntheticTranscriptIds?{syntheticTranscriptIds}:{}),...(naturalCompositionIds?{naturalCompositionIds}:{})};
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
/** The explicit material subprojection does not change the integral pair.
 * Unknown/qualifier/clarification facts stay material and unsupported unless
 * the existing wire actually proves them. Relevant connector slots stay
 * required, even though their standalone wire status remains UNSUPPORTED. */
const materialFact=(fact:Fact)=>!["operation","context","connector","discourse"].includes(fact.kind);
function materialSlot(row:PreparedRow,fact:Fact){
  if(materialFact(fact))return true;
  return fact.kind==="connector"&&materialFact(row.facts.get(fact.relation)!);
}
function materialProjectionCapable(row:PreparedRow,fact:Fact,natural=false){
  if(fact.kind==="connector"){
    const related=row.facts.get(fact.relation);
    return related?.kind==="ingredient"&&["com",...(natural?["e"]:[])]
      .includes(atomFor(row,fact.atom,"connector").literal.toLowerCase());
  }
  if(fact.kind==="increment")return incrementCapable(row,fact,genericReferenceProfileR4,natural);
  return projectionCapable(fact);
}
function materialSemantic(row:PreparedRow,fact:Fact,aligned:Map<string,number>,projection:"author"|"wire"){
  return fact.kind==="connector"?[fact.kind,aligned.get(fact.relation),
    atomFor(row,fact.atom,"connector").literal.toLowerCase()]:semantic(row,fact,aligned,projection);
}
type MaterialPairPlan={pair:R4Pair;comparable:boolean};
function checkedMaterialPairs(pairs:R4Pair[],rows:Map<string,PreparedRow>,naturalIds:readonly string[]=[]):MaterialPairPlan[]{
  return pairs.flatMap(pair=>{
    const plan=pair.materialRelation;if(!plan)return [];
    const left=rows.get(pair.left)!,right=rows.get(pair.right)!;
    const slots=pair.aligned.flatMap(([l,r],i)=>(l!==null&&materialSlot(left,left.facts.get(l)!))||
      (r!==null&&materialSlot(right,right.facts.get(r)!))?[i]:[]);
    const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
    if(!same(plan.slots,slots))fail("material-pair-incomplete-slots");
    const declared=pair.changed.filter(i=>slots.includes(i)).sort((a,b)=>a-b);
    if(!same(plan.changed,declared)||plan.relation!==(declared.length?"change":"preserve"))fail("material-pair-declared-change");
    const a=new Map<string,number>(),b=new Map<string,number>();
    for(const [i,[l,r]] of pair.aligned.entries()){if(l!==null)a.set(l,i);if(r!==null)b.set(r,i);}
    const applicable=slots.every(i=>{
      const [l,r]=pair.aligned[i];
      return (l===null||materialProjectionCapable(left,left.facts.get(l)!,naturalIds.includes(pair.left)))&&
        (r===null||materialProjectionCapable(right,right.facts.get(r)!,naturalIds.includes(pair.right)));
    });
    if(!applicable)return [{pair,comparable:false}];
    const changed=(projection:"author"|"wire")=>slots.filter(i=>{
      const [l,r]=pair.aligned[i];
      return !same(l===null?null:materialSemantic(left,left.facts.get(l)!,a,projection),
        r===null?null:materialSemantic(right,right.facts.get(r)!,b,projection));
    });
    if(!same(changed("author"),declared))fail("material-pair-reference-change");
    return [{pair,comparable:same(changed("wire"),declared)}];
  });
}

function references(manifest:Manifest,inputs:Map<string,Input>,bytes:Uint8Array){
  h.pin(bytes,manifest.labelsSha256,"labels");
  const data=manifest.profile===genericReferenceProfileR4?h.decode(bytes,r4LabelsSchema,"labels"):h.decode(bytes,labelsSchema,"labels");
  const labels=h.index(data.rows,"labels",inputs);
  const rows=new Map([...inputs].map(([id,input])=>[id,checkReference(input,labels.get(id)!)]));
  const comparable=checkedPairs(data.pairs,rows);
  const materialPairs=manifest.profile===genericReferenceProfileR4?checkedMaterialPairs(data.pairs,rows,manifest.naturalCompositionIds):[];
  return {rows,pairs:data.pairs,comparable,materialPairs};
}
export function preflightGenericReference(config:Reference){return preflightGenericReferenceFor(config,genericReferenceProfile);}
export function preflightGenericReferenceV2(config:Reference){return preflightGenericReferenceFor(config,genericReferenceProfileV2);}
export function preflightGenericReferenceV3(config:Reference){return preflightGenericReferenceFor(config,genericReferenceProfileV3);}
export function preflightGenericReferenceR4(config:Reference){return preflightGenericReferenceFor(config,genericReferenceProfileR4);}
function preflightGenericReferenceFor<P extends Profile>(config:Reference,profile:P){
  const {manifest,inputs}=prepared(config,profile);
  if(manifest.comparatorSha!==config.comparatorCheckoutSha)fail("comparator-checkout");
  const {rows,pairs,materialPairs}=references(manifest,inputs,config.labels);
  const counts:Record<string,number>={};
  for(const row of rows.values())for(const f of row.facts.values())counts[f.kind]=(counts[f.kind]??0)+1;
  return {profile,caseCount:rows.size,counts,pairCount:pairs.length,
    ...(materialPairs.length?{materialPairCount:materialPairs.length}:{}),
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
  "r3-pending-owner-alternatives-v1":{
    owner:"STRICT_NOMINAL",quantity:"EXACT_BOUND_OR_PENDING",ingredient:"MEASURED_BOUND",negation:"LOCAL_BOUND",
    increment:"OWNER_UNKNOWN_OR_EXACT_OWNER_ALTERNATIVES",qualifier:"UNSUPPORTED",clarification:"UNSUPPORTED",operation:"UNSUPPORTED",
    context:"UNSUPPORTED",unknown:"UNSUPPORTED",discourse:"UNSUPPORTED",connector:"UNSUPPORTED",
  },
  "r4-canonical-material":{
    owner:"STRICT_NOMINAL",quantity:"EXACT_BOUND_OR_PENDING_OR_UNASSIGNED_LITERAL",ingredient:"MEASURED_OR_GOVERNED_AFFIRMATION",negation:"LOCAL_BOUND",
    increment:"OWNER_UNKNOWN_OR_EXACT_OWNER_ALTERNATIVES",qualifier:"UNSUPPORTED",clarification:"UNSUPPORTED",operation:"UNSUPPORTED",
    context:"UNSUPPORTED",unknown:"UNSUPPORTED",discourse:"UNSUPPORTED",connector:"UNSUPPORTED",
  },
} as const;
type CapturedResult=z.infer<typeof h.outputsSchema>[number]["result"]|z.infer<typeof h.ownerAlternativeOutputsSchema>[number]["result"];
function capturedR4(input:Input,revision:string,result:z.infer<typeof r4ResultSchema>,naturalSelected=false,roleProof?:R4RoleProof):Actual[]{
  if(!("observations" in result))return fail("r4-producer-technical-"+result.reason);
  const affected="affected" in result?result.affected:[];
  if(result.observations.length+affected.length>limits.observations)fail("occurrence-budget");
  const children=affected.flatMap(row=>row.pendingObservation===undefined?[]:[row.pendingObservation]);
  const parsed=parseFoodMaterialClarificationObservationBatch([...result.observations,...children]);
  if(!parsed.ok)return fail("invalid-r4-wire");
  const ordinary=parsed.value.slice(0,result.observations.length),pending=parsed.value.slice(ordinary.length);
  h.verifyCaptureProvenance(input,revision,parsed.value);
  const ids=new Set(ordinary.map(row=>row.observationId));
  if(ids.size!==ordinary.length||ordinary.some(row=>row.materialClaims.some(claim=>claim.binding.status!=="bound")))
    fail("ordinary-pending");
  let childIndex=0;
  const actual:Actual[]=ordinary.map(row=>({id:row.observationId,scope:h.scopeOf(input,row.surfaceSpan),row,pending:false}));
  for(const a of affected){
    const scope=h.scopeOf(input,a.surfaceSpan);
    if(ids.has(a.observationId))fail("affected-duplicate");ids.add(a.observationId);
    const child=a.pendingObservation===undefined?undefined:pending[childIndex++];
    if(a.pendingObservation!==undefined&&(!child||child.observationId!==a.observationId||!h.same(child.surfaceSpan.span,scope)||
      child.materialClaims.some(claim=>claim.binding.status!=="unresolved")))fail("pending-parent");
    if(naturalSelected&&(a.terminalUnboundMeasure!==undefined||a.writtenMeasureForClarification!==undefined))
      fail("r4-natural-affected-profile");
    const descriptors=[a.pendingObservation,a.terminalUnboundMeasure,a.writtenMeasureForClarification].filter(value=>value!==undefined);
    if(descriptors.length>1)fail("affected-evidence-conflict");
    let terminal:TerminalUnboundMeasure|undefined;
    if(a.terminalUnboundMeasure!==undefined){
      const plain=parseTerminalUnboundMeasure(a.terminalUnboundMeasure,input.text,a.surfaceSpan);
      const constituent=parseTerminalUnboundMeasure(a.terminalUnboundMeasure,input.text,a.surfaceSpan,TERMINAL_CONSTITUENT_METRIC);
      if(Boolean(plain)===Boolean(constituent))return fail("terminal-literal-proof");
      terminal=plain??constituent??undefined;
    }
    if(a.writtenMeasureForClarification!==undefined&&
      !parseWrittenAffectedMeasure(a.writtenMeasureForClarification,input.text,a.surfaceSpan))fail("written-affected-proof");
    actual.push({id:a.observationId,scope,row:child,pending:true,...(terminal?{terminal}:{})});
  }
  if(pending.length!==childIndex)fail("pending-parent");
  const ordered=[...actual].sort((a,b)=>a.scope.start-b.scope.start);
  const idsMatch=ordered.every((a,i)=>a.id===h.sourceRef(input).slice(0,145)+":obs:"+i);
  if(naturalSelected){
    const proof=naturalReference(input,roleProof);
    if(proof){
      if(!idsMatch||ordered.length!==proof.length||ordered.some((a,i)=>!h.same(a.scope,proof[i].part)))
        fail("r4-natural-source-partition");
      // Natural composition accepts no old affected descriptor (checked above).
    }else{
      const only=ordered[0];
      if(!idsMatch||result.ok||ordinary.length||ordered.length!==1||affected.length!==1||
        !only?.pending||only.row||only.terminal||affected[0].writtenMeasureForClarification!==undefined||
        only.scope.start!==input.text.length-input.text.trimStart().length||
        only.scope.end!==input.text.trimEnd().length)fail("r4-natural-source-partition");
    }
  }else if(!isCompleteHardSemicolonPartition(input.text,ordered.map(a=>({...a.scope,text:h.literal(input,a.scope)})))||
    !idsMatch)fail("r4-source-partition");
  return actual;
}
function captured(input:Input,revision:string,result:CapturedResult,profile:Profile):Actual[]{
  if(result.diagnosticProfile!==(profile===genericReferenceProfileV3?ownerWire:wire)||!("observations" in result))fail("unsupported-wire-or-technical");
  const affected="affected" in result?result.affected:[];
  if(result.observations.length+affected.length>limits.observations)fail("occurrence-budget");
  const parsed=parseFoodMaterialObservationBatch([...result.observations,...affected.flatMap(a=>a.pendingObservation===undefined?[]:[a.pendingObservation])]);
  if(!parsed.ok)return fail("invalid-wire");
  const all=parsed.value,ordinary=all.slice(0,result.observations.length),pending=all.slice(ordinary.length);
  h.verifyCaptureProvenance(input,revision,all);
  const ids=new Set(ordinary.map(r=>r.observationId));
  if(ids.size!==ordinary.length||ordinary.some(r=>r.materialClaims.some(c=>c.binding.status!=="bound")))fail("ordinary-pending");
  let childIndex=0;
  const actual:Actual[]=ordinary.map(row=>({id:row.observationId,scope:h.scopeOf(input,row.surfaceSpan),row,pending:false}));
  for(const a of affected){
    const scope=h.scopeOf(input,a.surfaceSpan);
    if(ids.has(a.observationId))fail("affected-duplicate");ids.add(a.observationId);
    const child=a.pendingObservation===undefined?undefined:pending[childIndex++];
    if(a.pendingObservation!==undefined&&(!child||child.observationId!==a.observationId||!h.same(child.surfaceSpan.span,scope)))fail("pending-parent");
    actual.push({id:a.observationId,scope,row:child,pending:true});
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
function explicitOwnerCapability(ref:PreparedRow,f:Increment,profile:Profile){
  const b=f.binding;
  return hasOwnerAlternatives(profile)&&b.status==="unresolved"&&b.reason==="owner_ambiguous"&&
    f.operand===null&&b.alternatives.length>=2&&b.alternatives.every(a=>{
      const owner=factFor(ref,a.owner,"owner");
      return a.target===null&&ownerCapable(ref,owner)&&owner.scope.end<=f.scope.start&&
        sameRole(ref,owner.name).end<=f.scope.start;
    })&&exact(quantityFor(ref,f.id));
}
function incrementCapable(ref:PreparedRow,f:Increment,profile:Profile,natural=false){
  const q=quantityFor(ref,f.id),b=f.binding;
  return explicitOwnerCapability(ref,f,profile)||
    b.status==="unresolved"&&b.reason==="owner_unknown"&&!b.alternatives.length&&
    (f.operand===null||profile===genericReferenceProfileR4&&natural&&!q)&&(!q||exact(q));
}
function proofCapable(ref:PreparedRow,f:Fact,profile:Profile,natural=false):boolean{
  switch(f.kind){
    case "owner":return ownerCapable(ref,f);
    case "ingredient":return ownerCapable(ref,factFor(ref,f.owner,"owner"))&&(exact(quantityFor(ref,f.id))||
      profile===genericReferenceProfileR4&&!quantityFor(ref,f.id));
    case "negation":return ownerCapable(ref,factFor(ref,f.owner,"owner"));
    case "increment":return incrementCapable(ref,f,profile,natural);
    case "quantity":
      if(!exact(f))return false;
      if(f.target.id===null)return profile===genericReferenceProfileR4&&f.target.kind==="unassigned";
      if(f.target.kind==="owner")return ownerCapable(ref,factFor(ref,f.target.id,"owner"));
      if(f.target.kind==="ingredient")return proofCapable(ref,factFor(ref,f.target.id,"ingredient"),profile,natural);
      if(f.target.kind==="increment")return incrementCapable(ref,factFor(ref,f.target.id,"increment"),profile,natural);
      return false;
    default:return false;
  }
}
type RecordFinding=(id:string,status:Status,reason:string)=>void;
function sameRole(row:PreparedRow,id:string){return row.atoms.get(id)!.span;}
function scopeContains(scope:Span,row:ProofObservation){return row.surfaceSpan.span!==null&&h.inside(scope,row.surfaceSpan.span);}
// A same-name S2 variant is a hypothesis/transport decoration, not a
// nutritional or canonical-identity expectation of this generic reference.
// Derive the only permissible witness from the pinned snapshot and authored
// literal. Never take the expected entry ID or variant from the output.
function pinnedNominalDecoration(ref:PreparedRow,owner:Owner&{nameKey:string},actual:ProofObservation,roles:LexicalRoles|undefined){
  if(!roles||!actual.normalizationPath.some(step=>step.stage==="S2"))return undefined;
  if(h.spelling(ref.atoms.get(owner.name)!.literal)!==owner.nameKey)return undefined;
  const row=h.uniqueNominalRole(owner.nameKey,roles);
  if(!row||row.targetRef===null||actual.normalizationPath.some(step=>step.stage==="S2"&&step.confidence!==row.confidence))return undefined;
  return {entryId:row.id,variant:row.targetRef};
}
function naturalReference(input:Input,roleProof:R4RoleProof|undefined){
  if(!roleProof?.naturalCompatible)return undefined;
  const syntax:MaterialSegmentSyntax[]=[];
  const parts=splitFoodSurface(input.text,[],roleProof.protectedTerms,syntax,{
    allowUnquantified:true,retainWrittenMeasure:true,allowExplicitOwnerAlternatives:true,
    terminalConstituentMetric:TERMINAL_CONSTITUENT_METRIC,proveNaturalNominal:roleProof,
    hasNaturalLexicalEntry:literal=>roleProof.allTerms.has(h.spelling(literal)),
  },true,{hasExactWholeRole:roleProof});
  if(parts.length<2||syntax.length!==parts.length||syntax.some(part=>!part.natural))return undefined;
  for(let i=0;i<parts.length-1;i++)for(let j=i+1;j<parts.length;j++)
    if(roleProof.allTerms.has(h.spelling(input.text.slice(parts[i].start,parts[j].end))))return undefined;
  return parts.map((part,i)=>({part,slots:syntax[i].natural!}));
}
type NaturalReference=ReturnType<typeof naturalReference>;
function naturalAt(proof:NaturalReference,actual:ProofObservation){
  return proof?.find(row=>h.same(row.part,actual.surfaceSpan.span!))?.slots;
}
function exactR4ConstituentReference(ref:PreparedRow,owner:Owner,f:Extract<Fact,{kind:"ingredient"}>,
  amount:Qty|undefined,actual:ProofObservation,natural?:NaturalReference){
  const connectors=[...ref.facts.values()].filter((fact):fact is Extract<Fact,{kind:"connector"}>=>
    fact.kind==="connector"&&fact.relation===f.id);
  if(connectors.length!==1)return false;
  const name=sameRole(ref,owner.name),ingredient=sameRole(ref,f.ingredient);
  const operator=atomFor(ref,connectors[0].atom,"connector").span;
  if(natural){
    const slots=naturalAt(natural,actual);
    if(!slots||!("owner" in slots)||!h.same(slots.owner.name,name))return false;
    const claims=slots.constituents.filter(claim=>!claim.negated&&h.same(claim.ingredient,ingredient)&&h.same(claim.operator,operator));
    return claims.length===1&&(amount===undefined?claims[0].measure===undefined:
      exact(amount)&&!!claims[0].measure&&h.same(claims[0].measure,amount.measure)&&
      claims[0].measure.value===amount.value&&claims[0].measure.unit===amount.unitCode);
  }
  const gap=(left:Span,right:Span)=>left.end<right.start&&/^[ \t]+$/u.test(ref.input.text.slice(left.end,right.start));
  if(h.literal(ref.input,operator).toLowerCase()!=="com"||!gap(name,operator)||!gap(operator,ingredient))return false;
  if(!amount)return true;
  if(!exact(amount)||!gap(ingredient,amount.measure))return false;
  // Reference atoms supply the relation; the native R4 source validator
  // independently checks that its expected occurrence is a legal witness.
  return !!parseTerminalUnboundMeasure({profile:"terminal_unbound_metric_v1",writtenNominal:null,
    binding:{status:"unresolved",reason:"owner_unknown"},
    measure:{literal:h.literal(ref.input,amount.measure),value:amount.value,unit:amount.unitCode,
      anchor:{sourceRef:h.sourceRef(ref.input),region:null,span:amount.measure}}},
    ref.input.text,actual.surfaceSpan,TERMINAL_CONSTITUENT_METRIC);
}
function proveOwnerGroup(ref:PreparedRow,owner:Owner,actual:ProofObservation,put:RecordFinding,roles:LexicalRoles|undefined,profile:Profile,roleProof:R4RoleProof|undefined,syntheticTranscript:boolean,natural?:NaturalReference){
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
  if(natural){
    const slots=naturalAt(natural,actual);
    if(!slots||!("owner" in slots)||!h.same(slots.owner.name,sameRole(ref,owner.name))||
      slots.constituents.length!==local.length||
      (q?(!exact(q)||!slots.owner.amount||!h.same(slots.owner.amount,q.measure)||
        slots.owner.amount.value!==q.value||slots.owner.amount.unit!==q.unitCode):!!slots.owner.amount)){
      mark("MISMATCH","natural-owner-or-partition-proof");return;
    }
    if(local.filter(f=>f.kind==="negation").some(f=>!slots.constituents.some(claim=>claim.negated&&
      h.same(claim.ingredient,sameRole(ref,f.ingredient))&&h.same(claim.operator,sameRole(ref,f.operator))))){
      mark("MISMATCH","natural-negation-proof");return;
    }
  }
  const used=new Set<number>(),usedEvidence=new Set<string>();
  put(owner.id,"PROVED","anchored-owner");
  if(q)put(q.id,"PROVED","anchored-whole");
  for(const f of local){
    const amount=quantityFor(ref,f.id);
    const unmeasured=profile===genericReferenceProfileR4&&f.kind==="ingredient"&&!amount;
    if(f.kind==="ingredient"&&!exact(amount)&&!unmeasured){
      put(f.id,"UNSUPPORTED","unmeasured-ingredient");
      if(amount)put(amount.id,"UNSUPPORTED","unmeasured-ingredient-quantity");
      continue;
    }
    // The measured postfix and unmeasured affirmation require the two
    // authored nominal spans to have distinct, admissible lexical witnesses.
    if(profile===genericReferenceProfileR4&&f.kind==="ingredient"&&(unmeasured||
      exact(amount)&&sameRole(ref,f.ingredient).end<=amount.measure.start)){
      const ownerRole=roleProof?.(ref.atoms.get(owner.name)!.literal);
      const ingredientRole=roleProof?.(ref.atoms.get(f.ingredient)!.literal);
      if(!ownerRole||!ingredientRole||(!unmeasured&&input.modality!=="text"&&!syntheticTranscript)||
        !exactR4ConstituentReference(ref,owner,f,amount,actual,natural)){
        put(f.id,"MISMATCH","constituent-role-or-modality");
        if(amount)put(amount.id,"MISMATCH","constituent-role-or-modality");
        continue;
      }
    }
    const goldFact=f.kind==="ingredient"&&exact(amount)?{kind:"ingredient-measured" as const,scope:f.scope,owner:gold,
      ingredient:sameRole(ref,f.ingredient),amount:{value:amount.value,unit:amount.unitCode,measure:amount.measure}}:
      f.kind==="negation"?{kind:"negation-local" as const,scope:f.scope,owner:gold,ingredient:sameRole(ref,f.ingredient),operator:sameRole(ref,f.operator)}:null;
    if(!goldFact&&!unmeasured)continue;
    const matches=actual.materialClaims.flatMap((claim,i)=>{
      if(!scopeContains(f.scope,actual))return [];
      const proved=goldFact?h.provesFact(input,{...actual,materialClaims:[claim]},goldFact):
        claim.kind==="ingredient"&&claim.amount===null&&claim.binding.status==="bound"&&
        claim.binding.ownerObservationId===actual.observationId&&claim.ingredient.name===ref.atoms.get(f.ingredient)!.literal&&
        h.proof(input,actual.evidence.find(e=>e.evidenceId===claim.ingredient.evidenceId),
          "material.ingredient",sameRole(ref,f.ingredient),claim.ingredient.name);
      return proved?[{claim,i}]:[];
    });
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
function proveIncrement(ref:PreparedRow,f:Increment,row:ProofObservation,put:RecordFinding,profile:Profile,
  ownerIds:ReadonlyMap<string,Actual>,natural?:NaturalReference){
  const q=quantityFor(ref,f.id);
  const mark=(status:Status,reason:string)=>{put(f.id,status,reason);if(q)put(q.id,status,reason);};
  if(!incrementCapable(ref,f,profile,natural!==undefined)){
    mark("UNSUPPORTED","increment-binding-or-amount");return;
  }
  const [claim]=row.materialClaims,identity=row.identityHints;
  const literal=f.operand===null?null:ref.atoms.get(f.operand)!;
  const slots=naturalAt(natural,row);
  const named=literal!==null&&!!slots&&"increment" in slots&&!!slots.increment.ingredient&&
    h.same(slots.increment.ingredient,literal.span)&&h.same(slots.increment.operator,sameRole(ref,f.operator));
  if(row.materialClaims.length!==1||claim.kind!=="increment"||claim.binding.status!=="unresolved"||
    (literal===null?claim.ingredient!==null:!named||claim.ingredient?.name!==literal.literal||
      !h.proof(ref.input,row.evidence.find(e=>e.evidenceId===claim.ingredient?.evidenceId),
        "material.ingredient",literal.span,literal.literal))||claim.target!==null||
    row.normalizedInput!==null||identity.foodName!==null||identity.brand!==null||identity.variant!==null||identity.barcode!==null||
    identity.preparation.length||identity.qualifiers.length||!h.absentQuantity(row.quantityHints)||row.quantityHints.servingText!==null||
    row.alternatives.length||row.normalizationPath.length||row.interpreterVersion!==null||row.unresolvedReason!=="unknown_surface"||
    row.evidence.length!==(literal?2:q?2:1)||(literal
      ? claim.unresolvedAmount!==null||!h.proof(ref.input,row.evidence.find(e=>e.evidenceId===claim.operatorEvidenceId),
          "material.increment",sameRole(ref,f.operator),ref.atoms.get(f.operator)!.literal)
      : !h.provesFact(ref.input,row,{kind:"pending-increment",scope:f.scope,operator:sameRole(ref,f.operator),
          amount:exact(q)?{value:q.value,unit:q.unitCode,measure:q.measure}:null}))){
    mark("MISMATCH","pending-authority");return;
  }
  if(explicitOwnerCapability(ref,f,profile)&&f.binding.status==="unresolved"){
    const owners=f.binding.alternatives.map(a=>ownerIds.get(a.owner));
    const ids=owners.map(owner=>owner?.id);
    if(owners.some(owner=>!owner||owner.scope.end>f.scope.start)||new Set(ids).size!==ids.length||
      claim.binding.reason!=="owner_ambiguous"||
      JSON.stringify([...claim.binding.candidateObservationIds].sort())!==JSON.stringify([...ids].sort())){
      mark("MISMATCH","explicit-owner-set-or-unproved-member");return;
    }
    mark("PROVED_PENDING","exact-owner-alternatives");return;
  }
  if(claim.binding.reason!=="owner_unknown"||claim.binding.candidateObservationIds.length){
    mark("MISMATCH","pending-authority");return;
  }
  mark("PROVED_PENDING","exact-owner-unknown"); 
}
function compareCase(ref:PreparedRow,actual:Actual[],roles:LexicalRoles|undefined,profile:Profile,roleProof?:R4RoleProof,
  syntheticTranscript=false,naturalSelected=false){
  const natural=naturalSelected?naturalReference(ref.input,roleProof):undefined;
  const findings=new Map<string,Finding>([...ref.facts.values()].map(f=>[f.id,finding("UNSUPPORTED","not-proven-by-wire-class")]));
  const capable=new Set([...ref.facts.values()].filter(f=>proofCapable(ref,f,profile,naturalSelected)).map(f=>f.id));
  const put:RecordFinding=(id,status,reason)=>{findings.set(id,finding(capable.has(id)?status:"UNSUPPORTED",reason));};
  const used=new Set<number>(),ambiguous=new Set<number>();
  const considered=new Map<string,number[]>();
  const ownerIds=new Map<string,Actual>();
  function linkedFacts(f:Owner|Increment){
    const q=quantityFor(ref,f.id);
    const linked:Fact[]=[f,...(q?[q]:[])];
    if(f.kind==="owner")for(const child of ref.facts.values()){
      if((child.kind==="ingredient"||child.kind==="negation")&&child.owner===f.id){
        linked.push(child);const amount=quantityFor(ref,child.id);if(amount)linked.push(amount);
      }
    }
    return linked;
  }
  function process(f:Owner|Increment){
    const candidates=actual.flatMap((a,i)=>{
      if(f.kind==="increment")return a.pending&&h.same(a.scope,f.scope)?[i]:[];
      return !a.pending&&a.row&&a.row.evidence.some(e=>h.proof(ref.input,e,"identity.foodName",sameRole(ref,f.name),ref.atoms.get(f.name)!.literal))?[i]:[];
    });
    const linked=linkedFacts(f);
    linked.forEach(f=>considered.set(f.id,candidates));
    const mark=(status:Status,reason:string)=>linked.forEach(f=>put(f.id,status,reason));
    if(!candidates.length){mark("MISSING","occurrence-absent");return;}
    if(candidates.length!==1||used.has(candidates[0])){
      candidates.forEach(i=>{used.add(i);ambiguous.add(i);});mark("MISMATCH","duplicate-or-reused-occurrence");return;
    }
    const i=candidates[0],a=actual[i];used.add(i);
    if(!a.row){mark("MISSING","typed-evidence-absent");return;}
    if(naturalSelected&&!natural){mark("MISMATCH","natural-partition-not-proved");return;}
    if(f.kind==="owner")proveOwnerGroup(ref,f,a.row,put,roles,profile,roleProof,syntheticTranscript,natural);
    else proveIncrement(ref,f,a.row,put,profile,ownerIds,natural);
  }
  const facts=[...ref.facts.values()];
  if(hasOwnerAlternatives(profile)){
    const owners=facts.filter((f):f is Owner=>f.kind==="owner");
    owners.forEach(process);
    // An earlier marked owner cannot remain proved if its occurrence was
    // reused by another reference, or its group failed inverse reconciliation.
    for(const owner of owners){
      const matches=considered.get(owner.id)??[],q=quantityFor(ref,owner.id);
      if(matches.some(i=>ambiguous.has(i))){
        linkedFacts(owner).forEach(f=>put(f.id,"MISMATCH","duplicate-or-reused-occurrence"));continue;
      }
      if(matches.length===1&&findings.get(owner.id)?.status==="PROVED"&&(!q||findings.get(q.id)?.status==="PROVED"))
        ownerIds.set(owner.id,actual[matches[0]]);
    }
    const increments=facts.filter((f):f is Increment=>f.kind==="increment");
    increments.forEach(process);
    // An occurrence can be reused by a later increment reference. Reconcile
    // all linked facts only after the last increment, as with the owners.
    for(const increment of increments){
      if((considered.get(increment.id)??[]).some(i=>ambiguous.has(i)))
        linkedFacts(increment).forEach(f=>put(f.id,"MISMATCH","duplicate-or-reused-occurrence"));
    }
  }else{
    for(const f of facts)if(f.kind==="owner"||f.kind==="increment")process(f);
  }
  if(profile===genericReferenceProfileR4)for(const fact of facts){
    if(fact.kind!=="quantity"||fact.target.kind!=="unassigned"||!exact(fact))continue;
    const candidates=actual.flatMap((a,i)=>a.terminal&&h.inside(a.scope,fact.scope)&&
      h.inside(a.scope,fact.measure)?[i]:[]);
    considered.set(fact.id,candidates);
    if(!candidates.length){put(fact.id,"MISSING","unassigned-literal-absent");continue;}
    if(candidates.length!==1||used.has(candidates[0])){
      candidates.forEach(i=>{used.add(i);ambiguous.add(i);});
      put(fact.id,"MISMATCH","duplicate-or-reused-occurrence");continue;
    }
    const i=candidates[0],descriptor=actual[i].terminal!;used.add(i);
    const exactMeasure=h.same(descriptor.measure.anchor.span,fact.measure)&&
      descriptor.measure.literal===h.literal(ref.input,fact.measure)&&descriptor.measure.value===fact.value&&
      descriptor.measure.unit===fact.unitCode;
    put(fact.id,exactMeasure?"PROVED_PENDING":"MISMATCH","unassigned-literal-quantity");
  }
  if(profile===genericReferenceProfileR4)for(const fact of facts){
    if((considered.get(fact.id)??[]).some(i=>ambiguous.has(i)))
      put(fact.id,"MISMATCH","duplicate-or-reused-occurrence");
  }
  const extra=actual.length-used.size;
  const proved=(x:Finding)=>x.status==="PROVED"||x.status==="PROVED_PENDING";
  const material=facts.filter(f=>!["operation","context","connector","discourse"].includes(f.kind));
  const foodComplete=extra===0&&material.length>0&&material.every(f=>proved(findings.get(f.id)!));
  const integralEvidenceComplete=foodComplete&&facts.every(f=>proved(findings.get(f.id)!));
  return {findings,extra,foodComplete,integralEvidenceComplete,considered,used,ambiguous};
}
function materialMemberProved(ref:PreparedRow,result:ReturnType<typeof compareCase>,actual:Actual[],ids:string[],roleProof?:R4RoleProof,naturalSelected=false){
  const natural=naturalSelected?naturalReference(ref.input,roleProof):undefined;
  if(naturalSelected&&!natural)return false;
  if(result.extra!==0||result.ambiguous.size||[...result.findings.values()].some(f=>f.status==="MISSING"||f.status==="MISMATCH"))return false;
  return ids.every(id=>{
    const fact=ref.facts.get(id)!;
    if(fact.kind==="connector"){
      const related=ref.facts.get(fact.relation),occurrences=result.considered.get(fact.relation)??[];
      if(related?.kind!=="ingredient"||result.findings.get(related.id)?.status!=="PROVED"||occurrences.length!==1)return false;
      const captured=actual[occurrences[0]],owner=factFor(ref,related.owner,"owner");
      // This proves the declared local relation from the bound claim and
      // original source; not a separate connector evidence field on the wire.
      return !!captured.row&&!captured.pending&&exactR4ConstituentReference(ref,owner,related,
        quantityFor(ref,related.id),captured.row,natural);
    }
    const pending=fact.kind==="increment"||fact.kind==="quantity"&&
      (fact.target.kind==="increment"||fact.target.kind==="unassigned");
    return result.findings.get(id)?.status===(pending?"PROVED_PENDING":"PROVED");
  });
}
// This is a private reporting projection of the same result, not an
// evaluator or source of proof. The considered row may be invalid; only
// final PROVED/PROVED_PENDING results link an occurrence as proved.
function privateCaseTrace(ref:PreparedRow,actual:Actual[],result:ReturnType<typeof compareCase>){
  const evidenceAt=(row:ProofObservation,field:FoodMaterialObservation["evidence"][number]["field"],
    span:Span,value:string|number,unit:string|null=null)=>
    row.evidence.filter(e=>h.proof(ref.input,e,field,span,value,unit)).map(e=>e.evidenceId);
  const literalEvidence=(row:ProofObservation,field:FoodMaterialObservation["evidence"][number]["field"],atomId:string)=>
    evidenceAt(row,field,sameRole(ref,atomId),ref.atoms.get(atomId)!.literal);
  function provedEvidence(f:Fact,row:ProofObservation){
    switch(f.kind){
      case "owner":return literalEvidence(row,"identity.foodName",f.name);
      case "quantity":return exact(f)?evidenceAt(row,f.target.kind==="owner"?"quantity.value":"material.amount",f.measure,f.value,f.unitCode):[];
      case "ingredient":return literalEvidence(row,"material.ingredient",f.ingredient);
      case "negation":return [...literalEvidence(row,"material.negation",f.operator),
        ...literalEvidence(row,"material.ingredient",f.ingredient)];
      case "increment":return [...literalEvidence(row,"material.increment",f.operator),
        ...(f.operand===null?[]:literalEvidence(row,"material.ingredient",f.operand))];
      default:return [];
    }
  }
  const facts=[...ref.facts.values()].map(f=>{
    const disposition=result.findings.get(f.id)!;
    const consideredOrdinals=result.considered.get(f.id)??[];
    const ordinal=consideredOrdinals.length===1&&(disposition.status==="PROVED"||disposition.status==="PROVED_PENDING")?
      consideredOrdinals[0]:null;
    const row=ordinal===null?undefined:actual[ordinal].row;
    const referencedOwners=f.kind==="increment"&&f.binding.status==="unresolved"?f.binding.alternatives.map(a=>{
      const owner=factFor(ref,a.owner,"owner");
      return {factId:a.owner,anchor:{sourceRef:h.sourceRef(ref.input),span:sameRole(ref,owner.name)}};
    }):[];
    return {factId:f.id,kind:f.kind,scope:f.scope,...disposition,consideredOrdinals,
      provedOccurrenceOrdinal:ordinal,provedEvidenceIds:row?provedEvidence(f,row):[],referencedOwners};
  });
  const occurrences=actual.map((a,ordinal)=>{
    const claim=a.row?.materialClaims[0];
    return {ordinal,observationId:a.id,anchor:{sourceRef:h.sourceRef(ref.input),span:a.scope},
      pending:a.pending,typed:a.row!==undefined,
      ...(a.terminal?{terminalUnboundMeasure:a.terminal}:{}),disposition:result.ambiguous.has(ordinal)?"duplicate-or-reused":
        result.used.has(ordinal)?"matched":"extra",
      candidateObservationIds:claim?.kind==="increment"&&claim.binding.status==="unresolved"?claim.binding.candidateObservationIds:[],
      evidence:a.row?.evidence.map(e=>({evidenceId:e.evidenceId,field:e.field,origin:e.origin,anchor:e.anchor}))??[]};
  });
  return {caseId:ref.input.id,split:ref.input.split,modality:ref.input.modality,facts,occurrences,extra:result.extra};
}
export function compareGenericReference(config:Sealed){
  const {privateTrace:_private,...report}=compareGenericReferenceFor(config,genericReferenceProfile);
  return {...report,wire};
}
export function compareGenericReferenceV2(config:Sealed){
  const {privateTrace:_private,...report}=compareGenericReferenceFor(config,genericReferenceProfileV2);
  return {...report,wire};
}
export function compareGenericReferenceR4(config:Sealed){
  return compareGenericReferenceFor(config,genericReferenceProfileR4);
}
export function compareGenericReferenceV3(config:Sealed){
  const report=compareGenericReferenceFor(config,genericReferenceProfileV3);
  if(!report.privateTrace)return fail("private-trace-absent");
  return {...report,wire:ownerWire,privateTrace:report.privateTrace};
}
/** Public aggregate projection: no case/fact/pair/observation/evidence IDs,
 * anchors or raw reference/output data. Individual trace stays under custody. */
export function summarizeGenericReferenceV3(report:ReturnType<typeof compareGenericReferenceV3>){
  const pairStatuses:Record<string,number>={};
  for(const p of report.pairResults)pairStatuses[p.status]=(pairStatuses[p.status]??0)+1;
  const {profile,wire,authority,semanticClassification,conditionalCompletenessBasis,caseCount,expected,foodExpected,
    totals,strata,reasons,extra,foodCompleteConditional,integralEvidenceCompleteConditional,completeCases,operationalEffects}=report;
  return {profile,wire,authority,semanticClassification,conditionalCompletenessBasis,caseCount,expected,foodExpected,
    totals,strata,reasons,extra,foodCompleteConditional,integralEvidenceCompleteConditional,completeCases,operationalEffects,pairStatuses};
}
function compareGenericReferenceFor<P extends Profile>(config:Sealed,profile:P){
  const {manifest,inputs,syntheticTranscriptIds,naturalCompositionIds}=prepared(config,profile);
  if(manifest.comparatorSha!==config.comparatorCheckoutSha)fail("comparator-checkout");
  const receipt=profile===genericReferenceProfile?h.verifyReceiptBytes(config,manifest,receiptSchema):
    profile===genericReferenceProfileV2?h.verifyReceiptBytes(config,manifest,receiptSchemaV2):
    profile===genericReferenceProfileV3?h.verifyReceiptBytes(config,manifest,receiptSchemaV3):
    h.verifyReceiptBytes(config,manifest,receiptSchemaR4);
  if(receipt.lexicalAtUtc!==manifest.lexicalAtUtc)fail("receipt-clock");
  const selectedNaturalRoles=profile===genericReferenceProfileR4&&naturalCompositionIds
    ? h.lexicalRolesFor(config.lexiconSnapshot):undefined;
  const selectedNaturalProof=selectedNaturalRoles?r4RoleProof(config.lexiconSnapshot,selectedNaturalRoles):undefined;
  const captures=profile===genericReferenceProfileR4?(()=>{
    const outputs=h.index(h.decode(config.outputs,r4OutputsSchema,"outputs"),"outputs",inputs);
    return new Map([...inputs].map(([id,input])=>[id,capturedR4(input,manifest.lexiconRevision,outputs.get(id)!.result,naturalCompositionIds?.includes(id)===true,selectedNaturalProof)]));
  })():(()=>{
    const outputRows:{id:string;result:CapturedResult}[]=profile===genericReferenceProfileV3?
      h.decode(config.outputs,h.ownerAlternativeOutputsSchema,"outputs"):h.decode(config.outputs,h.outputsSchema,"outputs");
    const outputs=h.index(outputRows,"outputs",inputs);
    return new Map([...inputs].map(([id,input])=>[id,captured(input,manifest.lexiconRevision,outputs.get(id)!.result,profile)]));
  })();
  const roles=selectedNaturalRoles??(profile!==genericReferenceProfile?h.lexicalRolesFor(config.lexiconSnapshot):undefined);
  const {rows,pairs,comparable,materialPairs}=references(manifest,inputs,config.readLabels());
  const roleProof=selectedNaturalProof??(profile===genericReferenceProfileR4&&roles?r4RoleProof(config.lexiconSnapshot,roles):undefined);
  const results=new Map([...rows].map(([id,row])=>[id,compareCase(row,captures.get(id)!,roles,profile,roleProof,
    syntheticTranscriptIds?.includes(id)===true,naturalCompositionIds?.includes(id)===true)]));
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
  const materialPairResults=materialPairs.map(({pair,comparable})=>{
    const slots=pair.materialRelation!.slots;
    const leftIds=slots.flatMap(i=>pair.aligned[i][0]===null?[]:[pair.aligned[i][0]!]);
    const rightIds=slots.flatMap(i=>pair.aligned[i][1]===null?[]:[pair.aligned[i][1]!]);
    const proved=comparable&&materialMemberProved(rows.get(pair.left)!,results.get(pair.left)!,captures.get(pair.left)!,leftIds,roleProof,naturalCompositionIds?.includes(pair.left)===true)&&
      materialMemberProved(rows.get(pair.right)!,results.get(pair.right)!,captures.get(pair.right)!,rightIds,roleProof,naturalCompositionIds?.includes(pair.right)===true);
    return {id:pair.id,relation:pair.materialRelation!.relation,slots:slots.length,
      status:proved?"PROVED_MATERIAL_RELATION_CONDITIONAL":"NOT_MEASURED",
      scope:"material-relation-subprojection-only"} as const;
  });
  const privateTrace=hasOwnerAlternatives(profile)?{
    scope:"custody-only" as const,
    cases:[...rows].map(([id,row])=>privateCaseTrace(row,captures.get(id)!,results.get(id)!)),
    pairs:pairResults.map((p,i)=>({...p,left:pairs[i].left,right:pairs[i].right})),
  }:undefined;
  return {profile,wire:profile===genericReferenceProfileR4?"r4-canonical-material":profile===genericReferenceProfileV3?ownerWire:wire,authority:"diagnostic-only",semanticClassification:"INDEPENDENT_REVIEW_REQUIRED",conditionalCompletenessBasis:"AUTHORIAL_CLASSIFICATION_NOT_INDEPENDENTLY_VERIFIED",
    studyId:manifest.studyId,runId:receipt.runId,manifestSha256:config.pinnedManifestSha256,receiptSha256:config.pinnedReceiptSha256,
    inputsSha256:manifest.inputsSha256,labelsSha256:manifest.labelsSha256,outputsSha256:receipt.outputsSha256,
    caseCount:rows.size,expected,foodExpected,totals,strata,reasons,extra,foodCompleteConditional,integralEvidenceCompleteConditional,pairResults,
    ...(materialPairResults.length?{materialPairCount:materialPairs.length,materialPairResults}:{}),
    // No claim of integral semantic clearance, operation/persistence or reviewer
    // independence from caller-supplied bytes. No self-attested bypass.
    completeCases:0,operationalEffects:"NOT_MEASURED",...(privateTrace?{privateTrace}:{})} as const;
}
