/** Individually authored, test-only extension. Separate protocol, no production calls,
 * no case rewriting, no claim that an accepted reference certifies human authorship.
 * Shared owner occurrences may have independent claims. Unsupported identity,
 * serving, quantity and pending-operand forms receive no credit. */
import { z } from "zod";
import { FOOD_CONTRACT_LIMITS as limits } from "../contracts";
import { parseFoodMaterialObservationBatch, type FoodMaterialObservation } from "../schemas";
import {
  individualMaterialProofPrimitives as h, type IndividualMaterialInput as Input,
  type IndividualMaterialFact as MaterialFact, type IndividualMaterialSpan as Span,
  type MaterialProofInputs, type MaterialProofReference, type SealedMaterialProof,
} from "./semanticConservation1341.material-proof.test.support";

export const individualMaterialProfile = "a3-individual-material-proof-v1";
export const individualMaterialProfileV2 = "a3-individual-material-proof-v2";
type IndividualProfile = typeof individualMaterialProfile | typeof individualMaterialProfileV2;
const manifestSchema = h.manifestSchema.extend({
  profile: z.literal(individualMaterialProfile),
  lexicalAtUtc: h.lexicalUtc,
  lexiconRevision: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/u),
});
const receiptSchema = h.receiptSchema.extend({ profile: z.literal(individualMaterialProfile), lexicalAtUtc: h.lexicalUtc });
type Manifest = Omit<z.infer<typeof manifestSchema>, "profile"> & {profile: IndividualProfile};
type Roles = ReturnType<typeof h.lexicalRolesFor>;
import { validateC1bReference } from "./semanticConservation1341.test.support.fixture";
import type { C1bFact } from "./semanticConservation1341.test.fixture";
const fail = h.fail;
const ownFact = z.strictObject({kind:z.literal("food-owner"),scope:h.span,owner:h.owner});
const individualFact = z.union([h.fact,ownFact]);
const individualLabels = h.labelsSchema.extend({rows:z.array(z.strictObject({
  id:z.string().regex(/^[0-9a-f]{32}$/u),facts:z.array(individualFact).min(1).max(limits.observations)
})).max(200)});
type Fact = MaterialFact | z.infer<typeof ownFact>;
// A reference-only extension: pending operands/alternatives may be authored
// even where current R3 cannot prove them. It is not a production observation.
const extendedPending = z.strictObject({
  kind:z.literal("pending-increment-extended"),scope:h.span,operator:h.span,
  operatorLiteral:z.string().min(1).max(40),operatorKind:z.literal("additive"),
  amount:z.strictObject({value:z.number().finite().positive(),unit:z.string().trim().min(1).max(40),measure:h.span}).nullable(),
  operand:h.span.optional(),
  indefinite:z.strictObject({span:h.span,literal:z.string().min(1).max(40),kind:z.literal("uncertain-portion")}).optional(),
  unresolvedUnitMeasure:z.strictObject({
    measure:h.span,literal:z.string().min(1).max(limits.rawText),numeral:h.span,unit:h.span,
    value:z.number().finite().positive(),entryId:z.number().int().positive(),targetRef:z.string().nullable(),
    reason:z.literal("governed-unit-without-canonical-proof"),
  }).optional(),
  binding:z.discriminatedUnion("reason",[
    z.strictObject({reason:z.literal("owner_unknown")}),
    z.strictObject({reason:z.literal("owner_ambiguous"),alternatives:z.array(h.span).min(2).max(limits.alternatives)}),
  ]),
});
const outsideFood = z.strictObject({
  span:h.span,literal:z.string().min(1).max(limits.rawText),
  kind:z.enum(["politeness","operation-clue-unmeasured"]),
});
const nominalWitness = z.strictObject({
  span:h.span,literal:z.string().min(1).max(limits.nameText),
  entryId:z.number().int().positive(),variant:z.string().min(1).max(limits.nameText),
});
const individualLabelsV2 = h.labelsSchema.extend({rows:z.array(z.strictObject({
  id:z.string().regex(/^[0-9a-f]{32}$/u),
  facts:z.array(z.union([individualFact,extendedPending])).min(1).max(limits.observations),
  outsideFood:z.array(outsideFood).max(limits.observations),
  nominalAuthorities:z.array(nominalWitness).max(limits.observations),
})).max(200)});
type ExtendedFact = Fact | z.infer<typeof extendedPending>;
type Extras = {outsideFood:z.infer<typeof outsideFood>[];nominalAuthorities:z.infer<typeof nominalWitness>[]};
type LabelRow = {id:string;facts:ExtendedFact[];outsideFood?:Extras["outsideFood"];nominalAuthorities?:Extras["nominalAuthorities"]};

type Clock = { expectedLexicalAtUtc: string };
type Inputs = MaterialProofInputs & Clock;
type Reference = MaterialProofReference & Clock;
type Sealed = SealedMaterialProof & Clock;

function prepared(config: Inputs, profile:IndividualProfile=individualMaterialProfile) {
  h.pin(config.manifest, config.pinnedManifestSha256, "manifest");
  const manifest = h.decode(config.manifest, manifestSchema.extend({profile:z.literal(profile)}), "manifest");
  if (manifest.lexicalAtUtc !== config.expectedLexicalAtUtc) fail("clock-pin");
  const inputs = h.verifyInputBytes(config, manifest);
  // Preserve runtime/custodian agreement: no time-dependent role transformation.
  const rows = h.decode(config.lexiconSnapshot, z.array(h.lexicalRow.extend({term:z.string().min(1),kind:z.enum(["slang","abbreviation","regionalism","typo","alias_surface","portion_term","unit_term","protected_token"]),targetType:z.enum(["canonical_term","food_variant","none"]),source:z.enum(["imported","system_suggested"]).nullable()}).strict()).max(5000), "lexicon");
  if (rows.some(r => r.scope !== "global" || r.locale !== "pt-BR" || r.userId !== null ||
      r.status !== "verified" || !r.current || r.validFrom !== null || r.validTo !== null ||
      !Number.isSafeInteger(r.id) || r.confidence!==null&&(!Number.isFinite(r.confidence)||r.confidence<0||r.confidence>1)) || new Set(rows.map(x => x.id)).size !== rows.length) fail("lexicon-scope");
  return { manifest, inputs, roles: h.lexicalRolesFor(config.lexiconSnapshot), lexicalRows:rows };
}
export function prepareIndividualMaterialProofInputs(config: Inputs) {
  const {manifest, inputs} = prepared(config);
  return { lexiconRevision: manifest.lexiconRevision,
    inputs: [...inputs.values()].map(row=>({id:row.id, rawText:row.text, modality:row.modality, sourceRef:h.sourceRef(row)})) };
}

export function prepareIndividualMaterialProofInputsV2(config: Inputs) {
  const {manifest, inputs} = prepared(config,individualMaterialProfileV2);
  return { lexiconRevision:manifest.lexiconRevision,
    inputs:[...inputs.values()].map(row=>({id:row.id,rawText:row.text,modality:row.modality,sourceRef:h.sourceRef(row)})) };
}

// Only approved non-material connectors and separators may be outside the
// ATOMIC anchored inventory. Never credit a broad scope as lexical coverage.
const gaps = /^(?:[\s,;:.!?]+|(?:de|com|e)(?=[\s,;:.!?]|$))*$/iu;
function enclosing(a:Span,b:Span):Span {return {start:Math.min(a.start,b.start),end:Math.max(a.end,b.end)};}
// Mechanical forms with canonical literal units must agree numerically.
// Written numerals are independently labelled: validate the token boundary
// and known unit only, NOT their numeric semantics by calling a parser.
const numeralWord=/^(?:um|uma|dois|duas|tr[êe]s|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|treze|quatorze|catorze|quinze|dezesseis|dezessete|dezoito|dezenove|vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa|cem|cento|duzentos|duzentas|trezentos|trezentas|quatrocentos|quatrocentas|quinhentos|quinhentas|seiscentos|seiscentas|setecentos|setecentas|oitocentos|oitocentas|novecentos|novecentas|mil|meio|meia)$/iu;
function literalMeasure(input:Input,w:{measure:Span;value:number;unit:string},implicitUn=false){
  if(h.exactWrittenAmount(input,w,implicitUn)||h.exactQualifiedSpoon(input,w)) return true;
  const tokens=h.literal(input,w.measure).split(/[ \t]+/u);
  let cut=0,needsNumber=false;
  while(cut<tokens.length){
    if(numeralWord.test(tokens[cut])){needsNumber=false;cut++;continue;}
    if(tokens[cut].toLowerCase()==="e"&&cut>0&&!needsNumber){needsNumber=true;cut++;continue;}
    break;
  }
  if(cut===0||needsNumber)return false;
  const unit=tokens.slice(cut).join(" ");
  if(!unit)return implicitUn&&w.unit==="un";
  if(h.recognizedUnit(unit)===w.unit)return true;
  const spoon=/^colher(?:es)? de (chá|cha|café|cafe|sopa|sobremesa)$/iu.exec(unit);
  return !!spoon&&w.unit==="colher de "+(spoon[1].toLowerCase()==="cha"?"chá":spoon[1].toLowerCase()==="cafe"?"café":spoon[1].toLowerCase());
}
// A declared name is not proof that every material word inside it belongs
// to a nominal slot. A compound requires an exact governed lexical witness.
function checkNominal(raw: string, roles: Roles) {
  const atoms = h.nominalAtoms(raw, true);
  if (!atoms) return fail("label-nominal-boundary");
  h.nominalAuthority(raw, atoms, roles);
  if (atoms.length > 1 && !h.uniqueNominalRole(h.spelling(raw), roles)) fail("label-nominal-compound-without-authority");
}
const ownerGroup=(f:ExtendedFact)=>"owner" in f?"owner:"+h.key(f.owner.name):"pending:"+h.key(f.scope);
type LexicalRows=ReturnType<typeof prepared>["lexicalRows"];
function overlappingGovernedLiteral(input:Input, span:Span, rows:LexicalRows) {
  // Exact literal overlap on the original UTF-16 coordinates, including
  // punctuation and case. No lexicon-derived segmentation or interpretation.
  return rows.some(row=>{
    const escaped=row.term.replace(/[.*+?^${}()|[\]\\]/gu,"\\$&");
    const matches=input.text.matchAll(new RegExp("(?=("+escaped+"))","giu"));
    return [...matches].some(m=>m.index!==undefined&&m.index<span.end&&span.start<m.index+m[1].length);
  });
}
function checkedOutsideFood(input:Input, extras:Extras, roles:Roles, scopes:Span[],rows:LexicalRows) {
  const spans:Span[]=[];
  for(const item of extras.outsideFood){
    const s=item.span, raw=h.literal(input,s);
    if(!h.realSpan(input,s)||raw!==item.literal||scopes.some(a=>a.start<s.end&&s.start<a.end)||
       spans.some(a=>a.start<s.end&&s.start<a.end))fail("label-outside-food-anchor");
    const wording=raw.toLocaleLowerCase("pt-BR");
    // Only a narrow, independently authored discourse witness at an utterance
    // boundary. Operation clues remain separately unmeasured, never silence.
    const before=input.text.slice(0,s.start),after=input.text.slice(s.end);
    const prefix=!before.trim()&&/^[ \t]*,[ \t]*/u.test(after);
    const suffix=!after.trim()&&/,[ \t]*$/u.test(before);
    const polite=item.kind==="politeness"&&["por favor","obrigado","obrigada"].includes(wording)&&(prefix||suffix);
    // Closed grammatical category: explicit first-person past consumption cues.
    // Do not infer meal, date, action or identity from any of these verbs.
    const operation=item.kind==="operation-clue-unmeasured"&&/^(?:eu )?(?:comi|almocei|jantei|lanchei|tomei|bebi|consumi)$/u.test(wording)&&
      !before.trim()&&/^[ \t,]+/u.test(after);
    const collision=[...roles.keys()].some(k=>k===h.spelling(raw)||h.spelling(raw).split(" ").includes(k)||
      operation&&k.startsWith(wording+" ")&&(h.spelling(input.text)===k||h.spelling(input.text).startsWith(k+" ")));
    if(!(polite||operation)||collision||overlappingGovernedLiteral(input,s,rows))fail("label-outside-food-unproven");
    spans.push(s);
  }
  return spans;
}
function checkNominalV2(input:Input,name:Span,roles:Roles,extras:Extras,rows:LexicalRows,used:Set<string>) {
  const raw=h.literal(input,name);
  const lexicalEnd=/[\p{L}\p{M}\p{N}\p{Pc}\p{Pd}\u2019\x27]$/u,lexicalStart=/^[\p{L}\p{M}\p{N}\p{Pc}\p{Pd}\u2019\x27]/u;
  if(lexicalEnd.test(input.text.slice(0,name.start))||lexicalStart.test(input.text.slice(name.end)))fail("label-nominal-boundary");
  const ordinary=h.nominalAtoms(raw,true);
  const pieces=raw.split(/[- \t]+/u);
  // A governed nominal witness alone does not express a separate nutritional
  // qualifier; the current reference cannot subsume these material atoms.
  if(pieces.some(part=>/^(?:zero|light|diet|integral|desnatado|frito|cozido|uht)$/u.test(h.spelling(part))))fail("label-nominal-material-qualifier");
  if(ordinary?.length===1){checkNominal(raw,roles);return;}
  // Hyphen components must themselves be valid nominal atoms. This does not
  // infer lexical identity; the exact full surface requires a pinned row.
  const atoms=ordinary??(/^\p{L}[\p{L}\p{M}]*(?:(?:-|[ \t]+)\p{L}[\p{L}\p{M}]*)+$/u.test(raw)&&pieces.length>1&&pieces.every(part=>h.nominalAtoms(part,false)?.length===1)
    ?pieces.map(h.spelling):null);
  if(!atoms)return fail("label-nominal-boundary");
  h.nominalAuthority(raw,atoms,roles);
  const candidates=extras.nominalAuthorities.filter(w=>h.same(w.span,name));
  if(candidates.length!==1)fail("label-nominal-compound-without-authority");
  const witness=candidates[0],selected=h.uniqueNominalRole(h.spelling(raw),roles);
  if(witness.literal!==raw||!selected||selected.id!==witness.entryId||selected.targetRef!==witness.variant||
    !rows.some(row=>row.id===witness.entryId&&row.term===raw))fail("label-nominal-exact-authority");
  used.add(h.key(name));
}
function reference(input:Input, facts:ExtendedFact[],roles:Roles,extras?:Extras,lexicalRows:LexicalRows=[]) {
  const materialScopes=facts.map(f=>f.scope);
  const outside=extras?checkedOutsideFood(input,extras,roles,materialScopes,lexicalRows):[];
  const scopes=[...materialScopes,...outside].sort((a,b)=>a.start-b.start);
  const allowedGap=(raw:string)=>gaps.test(raw)&&(!extras||![...raw.matchAll(/[\p{L}\p{M}]+/gu)].some(m=>roles.has(h.spelling(m[0]))));
  let end=0;
  for(const s of scopes){
    if(!h.realSpan(input,s) || s.start>end&&!allowedGap(input.text.slice(end,s.start))) fail("label-coverage");
    end=Math.max(end,s.end);
  }
  if(!allowedGap(input.text.slice(end))) fail("label-coverage");
  const authoredC1b:C1bFact[]=[];
  const seen=new Set<string>(), owners=new Map<string,string>(), ownerLabels=new Set<string>();
  const claimAnchors:Span[]=[];
  const atomicOwners:Span[]=[];
  const associations:{owner:Span;atom:Span}[]=[];
  const inventory:Span[]=[...outside];
  const usedNominals=new Set<string>();
  const checkName=(name:Span)=>extras?checkNominalV2(input,name,roles,extras,lexicalRows,usedNominals):checkNominal(h.literal(input,name),roles);
  const recordOwner=(name:Span,atom:Span)=>{inventory.push(atom);associations.push({owner:name,atom});};
  const recordClaim=(f:ExtendedFact,atom:Span)=>{
    inventory.push(atom);claimAnchors.push(atom);
    if("owner" in f)associations.push({owner:f.owner.name,atom});
  };
  for(const f of facts){
    const check=(a:Span)=>{if(!h.realSpan(input,a)||!h.inside(f.scope,a)) fail("label-anchor");};
    const ownerRef="owner" in f?f.owner:null;
    if(ownerRef){
      check(ownerRef.name);
      const raw=h.literal(input,ownerRef.name);
      if(h.spelling(raw)!==ownerRef.nameHint) fail("label-name");
      checkName(ownerRef.name);
      if(extras&&usedNominals.has(h.key(ownerRef.name))&&!ownerRef.lexical)fail("label-nominal-owner-authority");
      if(ownerRef.lexical){
        const selected=h.uniqueNominalRole(ownerRef.nameHint,roles);
        if(!selected||selected.id!==ownerRef.lexical.entryId||selected.targetRef!==ownerRef.lexical.variant) fail("label-lexical-role");
      }
      const sig=JSON.stringify(ownerRef),group=ownerGroup(f),prior=owners.get(group);
      if(prior!==undefined&&prior!==sig) fail("label-conflicting-owner");
      owners.set(group,sig);
      const w=ownerRef.whole;
      if(w.status==="unit-conflict") fail("individual-reference-unsupported-unit-conflict");
      if(w.serving){check(w.serving);}
      if(w.status==="absent"&&w.serving&&!h.inside(ownerRef.name,w.serving)) fail("label-unanchored-serving");
      if(w.status==="exact"){
        check(w.measure);
        if(!literalMeasure(input,w,true)||!h.inside(w.serving,w.measure)||
          (w.measure.start<ownerRef.name.end&&ownerRef.name.start<w.measure.end)||
          (w.serving.start<ownerRef.name.end&&ownerRef.name.start<w.serving.end)||
          !gaps.test(input.text.slice(w.serving.start,w.measure.start))||
          !gaps.test(input.text.slice(w.measure.end,w.serving.end))) fail("label-whole-anchor");
      }
      // R2's independent authored reference validates occurrence, provenance,
      // ownership and quantity metadata, not the producer's ability to parse
      // number words / decimal comma / portions. No numeric parser runs here.
      if(!ownerLabels.has(group)){
        ownerLabels.add(group);
        atomicOwners.push(ownerRef.name);inventory.push(ownerRef.name);
        if(w.status==="exact")recordOwner(ownerRef.name,w.measure);
        const span=w.status==="exact"?enclosing(ownerRef.name,w.measure):ownerRef.name;
        authoredC1b.push({kind:w.status==="exact"?"food-quantity":"food-mention",owner:raw,
          surface:h.literal(input,span),surfaceStart:span.start,scope:h.literal(input,f.scope),scopeStart:f.scope.start,
          ingredient:null,quantity:w.status==="exact"?w.value:null,unit:w.status==="exact"?w.unit:null});
      }
    }
    let claim:Span;
    if(f.kind==="ingredient-measured"){
      check(f.ingredient);checkName(f.ingredient);check(f.amount.measure);if(!literalMeasure(input,f.amount))fail("label-measure");claim=enclosing(f.ingredient,f.amount.measure);
      if(f.ingredient.start<f.amount.measure.end&&f.amount.measure.start<f.ingredient.end) fail("label-overlapping-fact-anchors");
      if(claim.start<f.owner.name.end&&f.owner.name.start<claim.end) fail("label-overlapping-owner");
      authoredC1b.push({kind:"ingredient-quantity",owner:h.literal(input,f.owner.name),
        scope:h.literal(input,f.scope),scopeStart:f.scope.start,surface:h.literal(input,claim),surfaceStart:claim.start,
        ingredient:h.literal(input,f.ingredient),quantity:f.amount.value,unit:f.amount.unit});
      recordClaim(f,f.ingredient);recordClaim(f,f.amount.measure);
    } else if(f.kind==="negation-local"){
      check(f.operator);check(f.ingredient);checkName(f.ingredient);claim=enclosing(f.operator,f.ingredient);
      if(h.literal(input,f.operator).toLocaleLowerCase("pt-BR")!=="sem"||
         f.operator.end>f.ingredient.start||
         (claim.start<f.owner.name.end&&f.owner.name.start<claim.end)) fail("label-negation-anchor");
      authoredC1b.push({kind:"negation",owner:h.literal(input,f.owner.name),
        scope:h.literal(input,f.scope),scopeStart:f.scope.start,surface:h.literal(input,claim),surfaceStart:claim.start,
        ingredient:h.literal(input,f.ingredient),quantity:null,unit:null});
      recordClaim(f,f.operator);recordClaim(f,f.ingredient);
    } else if(f.kind==="pending-increment-extended"){
      if(!extras)fail("labels-shape");
      check(f.operator);claim=f.operator;
      const operatorText=h.literal(input,f.operator);
      // Narrow additive markers only: operational commands (e.g. adicionar)
      // and generic conjunctions are not reclassified as food increments.
      if(f.operatorLiteral!==operatorText||!/^(?:mais|a mais|acréscimo de|acrescimo de)$/iu.test(operatorText)||
         overlappingGovernedLiteral(input,f.operator,lexicalRows))fail("label-increment-anchor");
      recordClaim(f,f.operator);
      if(f.amount){check(f.amount.measure);if(!h.exactWrittenAmount(input,f.amount)){
        if(!h.exactQualifiedSpoon(input,f.amount))fail("label-measure");
      }recordClaim(f,f.amount.measure);}
      if(f.operand){check(f.operand);checkName(f.operand);recordClaim(f,f.operand);}
      if([f.amount,f.indefinite,f.unresolvedUnitMeasure].filter(Boolean).length>1)fail("label-increment-anchor");
      if(f.indefinite){
        const w=f.indefinite;check(w.span);
        if(h.literal(input,w.span)!==w.literal||!/^(?:um pouco|um punhado|uma pitada|um tiquinho|bastante|tiquinho|punhado)$/iu.test(w.literal)||
           overlappingGovernedLiteral(input,w.span,lexicalRows))fail("label-increment-anchor");
        recordClaim(f,w.span);
      }
      if(f.unresolvedUnitMeasure){
        const w=f.unresolvedUnitMeasure;check(w.measure);check(w.numeral);check(w.unit);
        const unitText=h.literal(input,w.unit),byUnit=roles.get(h.spelling(unitText))??[];
        // Preserve only an exact literal numeric witness and separately pinned
        // governed unit/portion. Do not map to a canonical unit or grams.
        if(h.literal(input,w.measure)!==w.literal||w.measure.start!==w.numeral.start||w.measure.end!==w.unit.end||
           w.numeral.end>=w.unit.start||!/^[ \t]+$/u.test(input.text.slice(w.numeral.end,w.unit.start))||
           !h.exactWrittenAmount(input,{measure:w.numeral,value:w.value,unit:"un"},true)||
           h.recognizedUnit(unitText)!==null||byUnit.length!==1||byUnit[0].id!==w.entryId||
           !["unit_term","portion_term"].includes(byUnit[0].kind)||byUnit[0].targetRef!==w.targetRef||
           !lexicalRows.some(row=>row.id===w.entryId&&row.term===unitText))fail("label-pending-unresolved-unit");
        recordClaim(f,w.numeral);recordClaim(f,w.unit);
      }
      if(!f.amount&&!f.operand&&!f.indefinite&&!f.unresolvedUnitMeasure)fail("label-increment-anchor");
      // The extension cannot borrow another fact's anchored material to fill
      // a pending scope: require its own atoms and a single hard segment.
      const atoms=[f.operator,...(f.amount?[f.amount.measure]:[]),...(f.operand?[f.operand]:[]),...(f.indefinite?[f.indefinite.span]:[]),...(f.unresolvedUnitMeasure?[f.unresolvedUnitMeasure.numeral,f.unresolvedUnitMeasure.unit]:[])].sort((a,b)=>a.start-b.start);
      let cursor=f.scope.start;
      for(const atom of atoms){if(atom.start<cursor||!allowedGap(input.text.slice(cursor,atom.start)))fail("label-pending-local-coverage");cursor=atom.end;}
      if(!allowedGap(input.text.slice(cursor,f.scope.end))||/[;\r\n]/u.test(h.literal(input,f.scope))||facts.some(peer=>peer!==f&&peer.scope.start<f.scope.end&&f.scope.start<peer.scope.end))fail("label-pending-local-coverage");
      if(!f.operand&&!f.indefinite&&!f.unresolvedUnitMeasure&&h.spelling(operatorText)==="mais"&&f.binding.reason==="owner_unknown"&&(!f.amount||f.amount.measure.start>=f.operator.end))fail("label-extended-pending-unnecessary");
    } else if(f.kind==="pending-increment"){
      check(f.operator);claim=f.operator;
      if(h.literal(input,f.operator).toLocaleLowerCase("pt-BR")!=="mais") fail("label-increment-anchor");
      recordClaim(f,f.operator);
      // A typed pending-increment conveys no ingredient identity. An
      // independently named operand such as 'mais açúcar' is NOT representable
      // by this profile and must not pass merely because its scope is retained.
      if(f.amount){
        check(f.amount.measure);
        if(f.operator.end>f.amount.measure.start||!literalMeasure(input,f.amount)) fail("label-increment-anchor");
        recordClaim(f,f.amount.measure);
      }else{
        const tail=input.text.slice(f.operator.end,f.scope.end);
        if(!/^\s+um\s+pouco\s*$/iu.test(tail)) fail("individual-reference-unsupported-pending-operand");
        const match=/um\s+pouco/iu.exec(tail)!;
        const filler={start:f.operator.end+match.index,end:f.operator.end+match.index+match[0].length};
        check(filler);inventory.push(filler);
      }
      // C1b's 'unbound' reference requires a separate list of candidate owner
      // names. A typed pending owner_unknown has NONE; do not invent candidates
      // merely to enter that legacy branch.
    } else claim=f.owner.name;
    const sig=f.kind+":"+h.key(claim);
    if(seen.has(sig)) fail("label-duplicate-fact");
    seen.add(sig);
  }
  // Distinct material facts may share their owner but never their actual
  // ingredient/operator/amount occurrence.
  claimAnchors.sort((a,b)=>a.start-b.start);
  if(claimAnchors.some((a,i)=>i>0&&a.start<claimAnchors[i-1].end)) fail("label-crossed-fact-anchors");
  if(extras){
    if(extras.nominalAuthorities.length!==usedNominals.size)fail("label-nominal-unused-authority");
    for(const f of facts){
      if(f.kind!=="pending-increment-extended"||f.binding.reason!=="owner_ambiguous")continue;
      const candidates=f.binding.alternatives;
      if(new Set(candidates.map(h.key)).size!==candidates.length||candidates.some(a=>!h.realSpan(input,a)||a.end>f.operator.start||!atomicOwners.some(o=>h.same(o,a))))fail("label-pending-owner-alternatives");
    }
  }
  inventory.sort((a,b)=>a.start-b.start);
  let covered=0;
  for(const atom of inventory){
    if(atom.start<covered)fail("label-reused-atomic-anchor");
    if(!allowedGap(input.text.slice(covered,atom.start)))fail("label-uncovered-material");
    covered=atom.end;
  }
  if(!allowedGap(input.text.slice(covered)))fail("label-uncovered-material");
  for(const {owner,atom} of associations){
    const extent=enclosing(owner,atom);
    if(/[;\r\n]/u.test(input.text.slice(extent.start,extent.end))||
      atomicOwners.some(peer=>!h.same(peer,owner)&&peer.start<extent.end&&extent.start<peer.end))fail("label-cross-owner-association");
  }
  if(authoredC1b.length) validateC1bReference({...input,facts:authoredC1b});
  for(const group of new Set(facts.map(ownerGroup))){
    const local=facts.filter(f=>ownerGroup(f)===group);
    if(local.some(f=>f.kind==="independent-sibling")&&local.length!==1) fail("label-sibling-with-local-claims");
    if(local.filter(f=>f.kind==="food-owner").length>1) fail("label-duplicate-owner");
    if(local.some(f=>f.kind==="pending-increment"||f.kind==="pending-increment-extended")&&local.length!==1) fail("label-duplicate-pending-scope");
  }
}

function labelsFor(manifest: Manifest, inputs: Map<string,Input>, roles: Roles, bytes: Uint8Array,lexicalRows:LexicalRows):Map<string,LabelRow> {
  h.pin(bytes,manifest.labelsSha256,"labels");
  const v2=manifest.profile===individualMaterialProfileV2;
  const rows:Map<string,LabelRow> = v2?h.index(h.decode(bytes,individualLabelsV2,"labels").rows,"labels",inputs):h.index(h.decode(bytes,individualLabels,"labels").rows,"labels",inputs);
  for (const [id,input] of inputs){const row=rows.get(id)!;reference(input,row.facts,roles,v2?{outsideFood:row.outsideFood!,nominalAuthorities:row.nominalAuthorities!}:undefined,lexicalRows);}
  return rows;
}
export function preflightIndividualMaterialProofReference(config: Reference) {return preflightIndividualFor(config,individualMaterialProfile);}
export function preflightIndividualMaterialProofReferenceV2(config: Reference) {return preflightIndividualFor(config,individualMaterialProfileV2);}
function preflightIndividualFor<P extends IndividualProfile>(config:Reference,profile:P) {
  const {manifest, inputs, roles,lexicalRows}=prepared(config,profile);
  if (manifest.comparatorSha!==config.comparatorCheckoutSha) fail("comparator-checkout");
  const rows=labelsFor(manifest,inputs,roles,config.labels,lexicalRows);
  const counts:Record<string,number>={};
  for (const [id,input] of inputs) for (const f of rows.get(id)!.facts) {
    const cell=input.split+"/"+input.modality+"/"+f.kind;
    counts[cell]=(counts[cell]??0)+1;
  }
  return {profile, caseCount:inputs.size, counts,...(profile===individualMaterialProfileV2?{operationUnmeasured:[...rows.values()].reduce((n,r)=>n+(r.outsideFood??[]).filter(x=>x.kind==="operation-clue-unmeasured").length,0),extendedPending:[...rows.values()].reduce((n,r)=>n+r.facts.filter(x=>x.kind==="pending-increment-extended").length,0)}:{})};
}

function validated(input: Input, revision: string, result: z.infer<typeof h.outputsSchema>[number]["result"]) {
  if (result.diagnosticProfile!=="r3-pending-increment-v2") fail("outputs-profile");
  if (!("observations" in result)) return fail("producer-technical");
  const affected="affected" in result ? result.affected : [];
  if (result.observations.length+affected.length>limits.observations) fail("occurrence-budget");
  const children=affected.flatMap(x=>x.pendingObservation===undefined?[]:[x.pendingObservation]);
  const parsed=parseFoodMaterialObservationBatch([...result.observations,...children]);
  if (!parsed.ok) return fail("invalid-wire");
  const rows=parsed.value.slice(0,result.observations.length), pending=parsed.value.slice(rows.length);
  h.verifyCaptureProvenance(input,revision,parsed.value);
  const used=new Set(rows.map(r=>r.observationId));
  if (used.size!==rows.length || rows.some(r=>r.materialClaims.some(c=>c.kind==="increment"||c.binding.status!=="bound"))) fail("ordinary-pending");
  let childIndex=0;
  const actual:{scope:Span;row?:FoodMaterialObservation;pending:boolean}[]=rows.map(row=>({scope:h.scopeOf(input,row.surfaceSpan),row,pending:false}));
  for (const a of affected) {
    const scope=h.scopeOf(input,a.surfaceSpan);
    if (used.has(a.observationId)) fail("affected-duplicate");
    used.add(a.observationId);
    const child=a.pendingObservation===undefined?undefined:pending[childIndex++];
    if (a.pendingObservation!==undefined&&(!child||child.observationId!==a.observationId||!h.same(child.surfaceSpan.span,scope))) fail("pending-parent");
    if (child) {
      const [claim]=child.materialClaims, q=child.quantityHints, identity=child.identityHints;
      if (child.materialClaims.length!==1||claim.kind!=="increment"||claim.binding.status!=="unresolved"||
          claim.binding.reason!=="owner_unknown"||claim.binding.candidateObservationIds.length||claim.ingredient!==null||claim.target!==null||
          child.normalizedInput!==null||identity.foodName!==null||identity.brand!==null||identity.variant!==null||identity.barcode!==null||
          identity.preparation.length||identity.qualifiers.length||!h.absentQuantity(q)||q.servingText!==null||
          child.alternatives.length||child.normalizationPath.length||child.interpreterVersion!==null||
          child.unresolvedReason!=="unknown_surface"||child.evidence.length!==(claim.unresolvedAmount?2:1)) fail("pending-authority");
    }
    actual.push({scope,row:child,pending:true});
  }
  if (pending.length!==childIndex) fail("pending-parent");
  return actual;
}
export function compareSealedIndividualMaterialProof(config: Sealed) {return compareIndividualFor(config,individualMaterialProfile);}
export function compareSealedIndividualMaterialProofV2(config: Sealed) {return compareIndividualFor(config,individualMaterialProfileV2);}
function compareIndividualFor<P extends IndividualProfile>(config:Sealed,profile:P) {
  const {manifest,inputs,roles,lexicalRows}=prepared(config,profile);
  if (manifest.comparatorSha!==config.comparatorCheckoutSha) fail("comparator-checkout");
  const receipt=h.verifyReceiptBytes(config,manifest,receiptSchema.extend({profile:z.literal(profile)}));
  if (receipt.lexicalAtUtc!==manifest.lexicalAtUtc) fail("receipt-clock");
  const outputs=h.index(h.decode(config.outputs,h.outputsSchema,"outputs"),"outputs",inputs);
  const captured=new Map([...inputs].map(([id,input])=>[id,validated(input,manifest.lexiconRevision,outputs.get(id)!.result)]));
  const labels=labelsFor(manifest,inputs,roles,config.readLabels(),lexicalRows);
  const totals=h.counts(), strata:Record<string,ReturnType<typeof h.counts>>={};
  let expected=0, completeCases=0, cases=0, operationUnmeasured=0, unsupportedReferenceFacts=0;
  for (const [id,input] of inputs) {
    const actual=captured.get(id)!, wanted=labels.get(id)!.facts;
    const operationCount=(labels.get(id)!.outsideFood??[]).filter(x=>x.kind==="operation-clue-unmeasured").length;
    operationUnmeasured+=operationCount;
    let complete=operationCount===0;
    const emit=(kind:string,event:keyof typeof totals)=>{
      totals[event]++;
      (strata[input.split+"/"+input.modality+"/"+kind]??=h.counts())[event]++;
      if (event!=="verified"&&event!=="abstained") complete=false;
    };
    cases++;
    const usedRows=new Set<number>();
    for(const group of new Set(wanted.map(ownerGroup))){
      const local=wanted.filter(f=>ownerGroup(f)===group);
      const first=local[0];
      expected+=local.length;
      unsupportedReferenceFacts+=local.filter(f=>f.kind==="pending-increment-extended").length;
      const candidates=actual.flatMap((row,i)=>{
        if(first.kind==="pending-increment"||first.kind==="pending-increment-extended") return h.same(row.scope,first.scope)?[{row,i}]:[];
        // A row may occupy a strict subspan of a broader authored scope, but
        // must have its own exact anchored food-name occurrence and fit every
        // related authored scope; equal name elsewhere is not evidence.
        if(!("owner" in first)||!row.row||row.pending||
          !local.every(f=>h.inside(f.scope,row.scope))||
          !h.inside(row.scope,first.owner.name))return [];
        const names=row.row.evidence.filter(e=>e.field==="identity.foodName"&&
          h.proof(input,e,"identity.foodName",first.owner.name,h.literal(input,first.owner.name)));
        return names.length===1?[{row,i}]:[];
      });
      if(!candidates.length){for(const f of local)emit(f.kind,"missing");continue;}
      if(candidates.length!==1){for(const c of candidates)usedRows.add(c.i);for(const f of local)emit(f.kind,"duplicate");continue;}
      const {row:actualRow,i}=candidates[0];
      const reused=usedRows.has(i);usedRows.add(i);
      if(reused||!actualRow.row){for(const f of local)emit(f.kind,actualRow.row?"mismatch":"missing");continue;}
      const row=actualRow.row;
      let groupValid=true;const usedClaims=new Set<number>(),usedEvidence=new Set<string>();
      const findings=local.map(f=>{
        if(f.kind==="pending-increment-extended")return "mismatch";
        if(!("owner" in f)) {
          const valid=actualRow.pending&&h.provesFact(input,row,f);
          if(valid) {usedClaims.add(0);for(const e of row.evidence)if(e.field.startsWith("material."))usedEvidence.add(e.evidenceId);}
          return valid?"abstained":"mismatch";
        }
        if(actualRow.pending||!h.ownerProof(input,row,f.owner))return "mismatch";
        if(f.kind==="food-owner")return "verified";
        if(f.kind==="independent-sibling")return row.materialClaims.length===0?"verified":"mismatch";
        const matches=row.materialClaims.flatMap((claim,j)=>
          h.provesFact(input,{...row,materialClaims:[claim]},f)?[{claim,j}]:[]);
        if(matches.length!==1||usedClaims.has(matches[0].j))return "mismatch";
        const {claim,j}=matches[0];usedClaims.add(j);
        if(claim.kind==="ingredient"){
          usedEvidence.add(claim.ingredient.evidenceId);
          if(claim.amount)usedEvidence.add(claim.amount.evidenceId);
        }else if(claim.kind==="negation"){
          usedEvidence.add(claim.ingredient.evidenceId);usedEvidence.add(claim.operatorEvidenceId);
        }else return "mismatch";
        return "verified";
      });
      if(usedClaims.size!==row.materialClaims.length||
         row.evidence.some(e=>e.field.startsWith("material.")&&!usedEvidence.has(e.evidenceId))) groupValid=false;
      // A partly valid group may be reported as failed, never as a fully safe
      // positive batch. No filtering of unmatched material claims.
      local.forEach((f,k)=>emit(f.kind,groupValid?findings[k]:"mismatch"));
    }
    for(const [i] of actual.entries())if(!usedRows.has(i))emit("unlabeled","extra");
    if (complete) completeCases++;
  }
  return {authority:"diagnostic-only",profile, studyId:manifest.studyId,runId:receipt.runId,
    manifestSha256:config.pinnedManifestSha256,receiptSha256:config.pinnedReceiptSha256,inputsSha256:manifest.inputsSha256,labelsSha256:manifest.labelsSha256,outputsSha256:receipt.outputsSha256,
    expected,cases,completeCases,totals,strata,...(profile===individualMaterialProfileV2?{operationUnmeasured,unsupportedReferenceFacts}:{})};
}
