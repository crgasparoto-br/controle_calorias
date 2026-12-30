// Versioned reuse of the prior public-only C envelope; transport only, no labels/evaluator.
import {createHash} from "node:crypto";
import {lstatSync,readFileSync,writeFileSync,openSync,closeSync,fsyncSync,mkdirSync,realpathSync,readdirSync} from "node:fs";
import {execFileSync,spawnSync} from "node:child_process";
import path from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";

const BASE={
  "protocol": "a3-sealed-evidence-adjudication-v1",
  "route": "C",
  "envelope": "ac5-local-polarity-envelope-prospective-v1",
  "producerEntrypoint": "inspectLocalIngredientPolarity",
  "wire": "canonical-R3-FoodMaterialLanguageResult",
  "repository": "crgasparoto-br/controle_calorias",
  "commit": "a30296c64ac17da6c6b90103c233adb6974a9c11",
  "tree": "571f349d9a5a6dfef349abc61dca6c076efd2a26",
  "attempt": 1,
  "expectedCount": 2,
  "node": "v24.24.0",
  "pnpm": "10.4.1",
  "tsx": "4.20.6",
  "zod": "4.1.12",
  "locale": "pt-BR",
  "sourcePins": [
    {
      "path": "docs/design-docs/adr-food-intelligence-resolver-v2.md",
      "blob": "4a99599a4c712c8f48ba2c3ec4c781ece52bca0c",
      "sha256": "ed482aba87929d96f3b0a258669ad213e23ff6fff1f1099ac59ec459e255e3f5",
      "bytes": 285915
    },
    {
      "path": "docs/testing/food-v2-semantic-conservation-1341.md",
      "blob": "79988b60cd25762b00130bfe0e382056b59e8900",
      "sha256": "59f05b2ffd8fb65393b7b326452d177fd72d3a523d63bc70a8339faee465d0cd",
      "bytes": 96663
    },
    {
      "path": "package.json",
      "blob": "29d6f6c0db843846d11e821f340bf460597c170a",
      "sha256": "ec28a064f3abb08afebd040e361d0fe6adeaa3c69bdbad2734805a611cbc0503",
      "bytes": 8736
    },
    {
      "path": "pnpm-lock.yaml",
      "blob": "7eb48f01853476e48a867f4e2dfc0f593e4ad235",
      "sha256": "13e818f9072e4836c7cc0557c393a60cca3471c9b6b79398275dced4b95969d2",
      "bytes": 360416
    },
    {
      "path": "scripts/import-foods/normalize_food_name.ts",
      "blob": "7052d1e256b31eb31bd4bb10d420d438ace0ebc6",
      "sha256": "46d260183d5938cd170b1ae320304a1547f9dcb2013bc7a5b67cd961655df389",
      "bytes": 753
    },
    {
      "path": "server/modules/foodIntelligenceV2/contracts.ts",
      "blob": "94a896f0c8b076ec5074d38ff2e7b8ac36795480",
      "sha256": "32710bfc89c252cbb85e30918c7ac8954daecac2a42d34ba9c87bdef7ac3f8e8",
      "bytes": 10524
    },
    {
      "path": "server/modules/foodIntelligenceV2/corpus/semanticConservation1341.generic-reference.test.support.ts",
      "blob": "ca69c1a948a7dd2b1e4108accbe69ab4cb859541",
      "sha256": "64fa31c31a1a177b8ed0c55460e934cb74f9d8c0a87fc762ef58ccb1f5ba2882",
      "bytes": 44410
    },
    {
      "path": "server/modules/foodIntelligenceV2/corpus/semanticConservation1341.generic-reference.test.ts",
      "blob": "8ead6329026b17626e4ffe4cf2d442c2f446d769",
      "sha256": "4bf14b84d1fcca36ecae08bb7437859444c8d857892967c094a0eeef63a52c61",
      "bytes": 38264
    },
    {
      "path": "server/modules/foodIntelligenceV2/corpus/semanticConservation1341.material-pair.test.support.ts",
      "blob": "36bff51db6f5ab8f1c6ca98e82daffc9ae8ebbd1",
      "sha256": "8acd1efd7178f8afbc7367e0e3c846428e46ac1db50ce94f39baec1657cd5bec",
      "bytes": 4123
    },
    {
      "path": "server/modules/foodIntelligenceV2/corpus/semanticConservation1341.material-proof-reference.test.ts",
      "blob": "f4ee13603576bd24f8f178eb6560b227c62fa68a",
      "sha256": "7bc6f2b6a0d89cc6bc9b28d17af3ecb130fc69ac866330f8cdbfad32d98842fe",
      "bytes": 12921
    },
    {
      "path": "server/modules/foodIntelligenceV2/corpus/semanticConservation1341.material-proof.test.support.ts",
      "blob": "15d5625ed5c89276a5c4ce28cffbd6e4c7e6d8a4",
      "sha256": "7b9e53b80c958da1abeadc41b6de81c51463e05cef424fa865f63eea80de5d30",
      "bytes": 88342
    },
    {
      "path": "server/modules/foodIntelligenceV2/corpus/semanticConservation1341.public-viability.test.ts",
      "blob": "5d0be7633ab56233f477db20a17bc603be69e260",
      "sha256": "cdce429eb2d834f0774fdc76f7cd12594ac02a31d3479bf275b37f266134e6df",
      "bytes": 17644
    },
    {
      "path": "server/modules/foodIntelligenceV2/corpus/sourceUtf16Boundary.ts",
      "blob": "4052d3e3ad9250a5080aa4b3611e4b674178c8d3",
      "sha256": "02161080aaefe4b5d3da05da1854a628c7d4e84d3dc9c11905e658c7f0bbe711",
      "bytes": 178
    },
    {
      "path": "server/modules/foodIntelligenceV2/decisionSchemas.ts",
      "blob": "5eeb498a585b720b5f92f416106cc19afdf4969f",
      "sha256": "0bb6ba8f0957aff1ad5e66e1b1ad936254dd98b6c5bf9edef34fc507cc484566",
      "bytes": 20627
    },
    {
      "path": "server/modules/foodIntelligenceV2/knowledgeValidity.ts",
      "blob": "eac2900326ee81ccb7d434a7a787fa4a29804ac4",
      "sha256": "781e40dfbd4521184ce1f6730d5e8ef94ec41285ff0781bb3f143d86a3dff238",
      "bytes": 2743
    },
    {
      "path": "server/modules/foodIntelligenceV2/linguisticComprehension.ts",
      "blob": "b3e9a4b9dda8d2eef1711bda582b6f20e3385729",
      "sha256": "c871e63f04ca110c2d596d23bfd15a0e341d631e01d95b0c1f165d1289748019",
      "bytes": 66401
    },
    {
      "path": "server/modules/foodIntelligenceV2/linguisticLexiconValidity.ts",
      "blob": "5c54f20c97772fabf13434c9fef73c89321da6fe",
      "sha256": "2e70e80307cafc9ec0ca1267aaa8e268dae9461b47b10f915c0a84ad044ec9ea",
      "bytes": 747
    },
    {
      "path": "server/modules/foodIntelligenceV2/linguisticLocalIngredientPolarity.preview.fixture.ts",
      "blob": "b0e84ba1ce6d78219f0d159d82ac6813eb5acef7",
      "sha256": "5c7d1e90cd57198ba87efb892b947e88b1c76b6cf5e6192c5d991716e3b23232",
      "bytes": 5302
    },
    {
      "path": "server/modules/foodIntelligenceV2/linguisticSurface.ts",
      "blob": "f9fa59bbbe337770b4ac793ad15ac6646cd83f27",
      "sha256": "aff367202cdf9b493ce951cfeb463b8032458209c3a81df2d9751dca7b19e85d",
      "bytes": 63257
    },
    {
      "path": "server/modules/foodIntelligenceV2/materialMultisourceSchemas.ts",
      "blob": "945133b74c74eee78632df03eae183f0990da468",
      "sha256": "a234d3c7d74bf1fa536b0f8e3820dac535ec6da2f12080024d5cb54fe18e9da8",
      "bytes": 20066
    },
    {
      "path": "server/modules/foodIntelligenceV2/materialObservationSchemas.ts",
      "blob": "e625489fdfda37dedc83cc850332e16431fd23b9",
      "sha256": "5ffa62b93ad1699f6bdeb7e3cb308bcd9f909986652556bf4f8f3040d53c6a61",
      "bytes": 29211
    },
    {
      "path": "server/modules/foodIntelligenceV2/nutritionConsistency.ts",
      "blob": "5961e339c45cfc5efa8574bab76252b691adc5de",
      "sha256": "23f49bc7df847eb2967f0e8bf56e8c82d638caf55cf3ec3b0eefb0fbd0fba6f8",
      "bytes": 14987
    },
    {
      "path": "server/modules/foodIntelligenceV2/observationSchemas.ts",
      "blob": "502bd45075fff501fc6c72921184135fd81d3baa",
      "sha256": "9dc4c140aef66262c06d8d77c26af8ec2a2303672ccf137227f2d5dc569ba3f0",
      "bytes": 9388
    },
    {
      "path": "server/modules/foodIntelligenceV2/portionProvenance.ts",
      "blob": "6003cc060d378da3f951df475065460001f6ae5b",
      "sha256": "f23b4cf2305993a3b02dc747fefe5a6ea8c94264a29d7ca9294daecb9e300953",
      "bytes": 4424
    },
    {
      "path": "server/modules/foodIntelligenceV2/schemaShared.ts",
      "blob": "dd0656f56a9c3d3b337ae2a0a978eb3ceb9bd8b0",
      "sha256": "099447c292c2fb079165da6c3ada6a93da35e94760811c0e51b6f9d0b84d52e2",
      "bytes": 6117
    },
    {
      "path": "server/modules/foodIntelligenceV2/schemas.ts",
      "blob": "4af111ec00974917bd31293a960674163c2eca12",
      "sha256": "9fbeaff5841f08e72193cf1727e7d5aa09e557a1aa500ff57d2ec00054a85c3a",
      "bytes": 11379
    },
    {
      "path": "server/modules/foodIntelligenceV2/sourceGrants.ts",
      "blob": "254175080fdf4bf8da0f91326396e919e06a4b58",
      "sha256": "1e8bbb2084515b0d586f921a1faaff1d44e3f4ac1659c1cf31c0859d05ba9e16",
      "bytes": 3106
    },
    {
      "path": "tsconfig.json",
      "blob": "b02aa605869b8147c86913b3bcb40ab3350afbd8",
      "sha256": "4ea0fbb62b1a8ff6040afaaaa886ac22ea0e5a30953d225cac8aede988d04c05",
      "bytes": 681
    }
  ]
};
const SCRIPT=fileURLToPath(import.meta.url);
const MAX=8*1024*1024;
const HASH=/^[a-f0-9]{64}$/u;
export class Stop extends Error{constructor(code){super(code);this.code=code;}}
const check=(ok,code)=>{if(!ok)throw new Stop(code);};
export const digest=b=>createHash("sha256").update(b).digest("hex");
export const encode=v=>Buffer.from(JSON.stringify(v),"utf8");
const equal=(a,b)=>encode(a).equals(encode(b));
function json(b){try{return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(b));}catch{throw new Stop("JSON_INVALID");}}
function directory(v){
 check(typeof v==="string"&&path.isAbsolute(v),"PATH_ABSOLUTE");
 const st=lstatSync(v);check(st.isDirectory()&&!st.isSymbolicLink(),"DIRECTORY_PLAIN");return realpathSync(v);
}
function file(v){
 check(typeof v==="string"&&path.isAbsolute(v),"PATH_ABSOLUTE");
 const st=lstatSync(v);check(st.isFile()&&!st.isSymbolicLink(),"FILE_PLAIN");return realpathSync(v);
}
const inside=(p,root)=>{const rel=path.relative(root,p);return rel===""||(!rel.startsWith(".."+path.sep)&&rel!==".."&&!path.isAbsolute(rel));};
const same=(a,b)=>path.relative(a,b)==="";
function read(p,max=MAX){
 const f=file(p);check(lstatSync(f).size<=max,"BYTE_LIMIT");
 const b=readFileSync(f);check(b.length<=max,"BYTE_LIMIT");return b;
}
function writeExclusive(p,b){
 check(b.length<=MAX,"BYTE_LIMIT");const fd=openSync(p,"wx",0o600);
 try{writeFileSync(fd,b);fsyncSync(fd);}finally{closeSync(fd);}
 const sha=digest(b);check(digest(read(p))===sha,"WRITE_READBACK");return sha;
}
function restricted(gitExe){
 const env={};
 for(const k of ["SystemRoot","WINDIR","TEMP","TMP"])if(process.env[k])env[k]=process.env[k];
 const dirs=[path.dirname(process.execPath),path.dirname(gitExe)];
 if(env.SystemRoot)dirs.push(path.join(env.SystemRoot,"System32"));
 env.PATH=dirs.join(path.delimiter);env.NODE_ENV="test";
 env.GIT_TERMINAL_PROMPT="0";env.GIT_CONFIG_NOSYSTEM="1";
 env.GIT_CONFIG_GLOBAL=process.platform==="win32"?"NUL":"/dev/null";
 env.GIT_NO_REPLACE_OBJECTS="1";env.GIT_OPTIONAL_LOCKS="0";
 return env;
}
function git(checkout,exe,args){
 return execFileSync(exe,["-C",checkout,"-c","core.fsmonitor=false","-c","core.untrackedCache=false",...args],
 {encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:30000,maxBuffer:MAX,env:restricted(exe)}).trim();
}
function pinnedPackage(checkout,name,version){
 const dir=realpathSync(path.join(checkout,"node_modules",name));
 check(inside(dir,path.join(checkout,"node_modules")),"DEPENDENCY_OUTSIDE_CHECKOUT");
 check(json(read(path.join(dir,"package.json"))).version===version,"DEPENDENCY_VERSION");
 return dir;
}
function verifyCheckout(checkout,gitExe){
 check(process.version===BASE.node,"NODE_VERSION");
 check(same(realpathSync(git(checkout,gitExe,["rev-parse","--show-toplevel"])),checkout),"CHECKOUT_ROOT");
 check(git(checkout,gitExe,["rev-parse","HEAD"])===BASE.commit,"CHECKOUT_SHA");
 check(git(checkout,gitExe,["rev-parse","HEAD^{tree}"])===BASE.tree,"CHECKOUT_TREE");
 check(git(checkout,gitExe,["status","--porcelain","--untracked-files=all","--ignore-submodules=none"])==="","CHECKOUT_DIRTY");
 check(!git(checkout,gitExe,["ls-files","-v"]).split("\n").some(x=>/^[a-zS] /u.test(x)),"CHECKOUT_INDEX_FLAGS");
 check(!readdirSync(checkout).some(name=>/^\.env(?:$|\.)/u.test(name)&&name!==".env.example"),"ROOT_ENV_FILE");
 for(const pin of BASE.sourcePins){
   const p=file(path.join(checkout,pin.path));check(inside(p,checkout),"SOURCE_PATH");
   check(git(checkout,gitExe,["rev-parse",BASE.commit+":"+pin.path])===pin.blob,"SOURCE_BLOB");
   const b=read(p);check(b.length===pin.bytes&&digest(b)===pin.sha256,"SOURCE_BYTES");
 }
 check(json(read(path.join(checkout,"package.json"))).packageManager.split("+")[0]==="pnpm@"+BASE.pnpm,"PACKAGE_MANAGER_PIN");
 const tsx=pinnedPackage(checkout,"tsx",BASE.tsx);
 pinnedPackage(checkout,"zod",BASE.zod);
 return file(path.join(tsx,"dist","loader.mjs"));
}

const ID=/^[a-f0-9]{32}$/u;
const hashValue=v=>typeof v==="string"&&HASH.test(v);
const idValue=v=>typeof v==="string"&&ID.test(v);
const OLD_RUN="1a293216936c3e84d3a1f27fb49d10b9";
const sameKeys=(value,keys)=>value&&typeof value==="object"&&!Array.isArray(value)&&equal(Object.keys(value).sort(),keys.slice().sort());
function timeValid(value){return typeof value==="string"&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value;}
const textValid=s=>typeof s==="string"&&s.length>0&&Buffer.from(s,"utf8").toString("utf8")===s;
const opaque=(s,max=200)=>textValid(s)&&s===s.trim()&&s.length<=max&&!s.includes("://");
const finiteConfidence=v=>v===null||(typeof v==="number"&&Number.isFinite(v)&&v>=0&&v<=1);
export function manifestTemplate(fields,driverSha){
  // Convenience for public fixture creation ONLY. The actual custodian pins
  // the final serialized bytes independently; this creates no authority.
  return {...structuredClone(BASE),...fields,driverSha256:driverSha};
}
export function verifyManifestBytes(manifestBytes,inputsBytes,lexBytes,driverSha,external){
  check(hashValue(external.manifestSha)&&idValue(external.studyId)&&idValue(external.runId)&&
    external.runId!==OLD_RUN&&external.runId!==external.studyId&&external.attempt===1,"EXTERNAL_EXPECTATION");
  // Mandatory independent pin, not computed from the offered manifest.
  check(digest(manifestBytes)===external.manifestSha,"MANIFEST_DIGEST");
  const m=json(manifestBytes);
  check(m&&m.studyId===external.studyId&&m.runId===external.runId&&m.attempt===external.attempt,"MANIFEST_IDENTITY");
  check(hashValue(driverSha)&&sameKeys(m,[...Object.keys(BASE),"studyId","runId","lexiconRevision","lexicalAtUtc","inputsSha256","lexiconSha256","driverSha256"]),
    "MANIFEST_KEYS");
  for(const key of Object.keys(BASE))check(equal(m[key],BASE[key]),"MANIFEST_FIXED_PIN");
  check(m.driverSha256===driverSha&&opaque(m.lexiconRevision,120)&&timeValid(m.lexicalAtUtc)&&
    hashValue(m.inputsSha256)&&hashValue(m.lexiconSha256),"MANIFEST_CONTENT");
  check(digest(inputsBytes)===m.inputsSha256,"INPUT_DIGEST");
  check(digest(lexBytes)===m.lexiconSha256,"LEXICON_DIGEST");
  const inputs=json(inputsBytes),lexicon=json(lexBytes);
  check(Array.isArray(inputs)&&inputs.length===BASE.expectedCount&&
    new Set(inputs.map(row=>row?.id)).size===inputs.length&&
    new Set(inputs.map(row=>row?.sourceRef)).size===inputs.length&&inputs.every(row=>{
      const confidence=Object.hasOwn(row??{},"transcriptionConfidence");
      return sameKeys(row,["id","rawText","modality","sourceRef",...(confidence?["transcriptionConfidence"]:[])])&&
        idValue(row.id)&&textValid(row.rawText)&&row.rawText.trim().length>0&&row.rawText.length<=20000&&
        opaque(row.sourceRef,512)&&(row.modality==="text"||row.modality==="audio_transcript")&&
        (!confidence||(row.modality==="audio_transcript"&&finiteConfidence(row.transcriptionConfidence)));
    }),"INPUT_SHAPE");
  // The prior qualifier allowed only unbounded lexical rows. Explicit ISO
  // date bounds may be decoded without changing their value. Other shapes
  // are fail-closed; a private reviewer verifies actual lexical authority.
  check(Array.isArray(lexicon)&&lexicon.length<=5000&&new Set(lexicon.map(row=>row?.id)).size===lexicon.length&&
    lexicon.every(row=>sameKeys(row,["id","term","normalizedTerm","kind","targetType","targetRef","locale","scope","userId","source","status","confidence","requiresClarification","current","validFrom","validTo"])&&
      Number.isSafeInteger(row.id)&&row.id>0&&textValid(row.term)&&textValid(row.normalizedTerm)&&
      ["slang","abbreviation","regionalism","typo","alias_surface","portion_term","unit_term","protected_token"].includes(row.kind)&&
      ["canonical_term","food_variant","none"].includes(row.targetType)&&(row.targetRef===null||opaque(row.targetRef))&&
      row.locale==="pt-BR"&&row.scope==="global"&&row.userId===null&&
      [null,"user_confirmed","imported","system_suggested"].includes(row.source)&&
      ["verified","provisional","pending_review","rejected","revoked","active"].includes(row.status)&&
      finiteConfidence(row.confidence)&&typeof row.requiresClarification==="boolean"&&typeof row.current==="boolean"&&
      (row.validFrom===null||timeValid(row.validFrom))&&(row.validTo===null||timeValid(row.validTo))&&
      (row.validFrom===null||row.validTo===null||Date.parse(row.validFrom)<Date.parse(row.validTo))),"LEXICON_SHAPE");
  return {config:m,driverSha,inputs,lexicon,manifestSha:external.manifestSha};
}
function verifyBundle(bundle,external){
 check(same(path.dirname(file(SCRIPT)),bundle),"DRIVER_LOCATION");
 check(equal(readdirSync(bundle).sort(),["driver.mjs","inputs.json","lexicon.json","manifest.json"]),"BLIND_BUNDLE_FILES");
 return verifyManifestBytes(read(path.join(bundle,"manifest.json")),read(path.join(bundle,"inputs.json")),
   read(path.join(bundle,"lexicon.json")),digest(read(SCRIPT)),external);
}
function boundary(text,n){return Number.isSafeInteger(n)&&n>=0&&n<=text.length&&
 !(n>0&&n<text.length&&/[\uD800-\uDBFF]/u.test(text[n-1])&&/[\uDC00-\uDFFF]/u.test(text[n]));}
export function outputIdentity(info,result,input){
 const cfg=info.config;
 check(result&&typeof result==="object"&&!Object.hasOwn(result,"diagnosticProfile"),"RAW_WIRE_IDENTITY");
 // Preserve genuine unsupported results in partial output and STOP; no
 // manufactured rows or implicit material proof.
 check(sameKeys(result,["ok","observations"])&&result.ok===true&&Array.isArray(result.observations)&&
    result.observations.length>0,"RESULT_INCOMPLETE");
 const anchor=a=>a&&a.sourceRef===input.sourceRef&&a.region===null&&a.span&&
   boundary(input.rawText,a.span.start)&&boundary(input.rawText,a.span.end)&&a.span.start<a.span.end;
 const evidenceIds=new Set();
 const within=(outer,inner)=>anchor(inner)&&outer.span.start<=inner.span.start&&inner.span.end<=outer.span.end;
 check(new Set(result.observations.map(o=>o?.observationId)).size===result.observations.length&&
   result.observations.every(o=>o&&o.rawInput===input.rawText&&o.modality===input.modality&&
     o.lexiconRevision===cfg.lexiconRevision&&anchor(o.surfaceSpan)&&
     Array.isArray(o.evidence)&&o.evidence.every(e=>e&&typeof e.evidenceId==="string"&&!evidenceIds.has(e.evidenceId)&&
       (evidenceIds.add(e.evidenceId),true)&&within(o.surfaceSpan,e.anchor)&&
       (!["text","transcription"].includes(e.origin)||(e.origin===(input.modality==="text"?"text":"transcription")&&
         e.confidence===(input.transcriptionConfidence??null)&&e.verified===false&&e.sourceId===null)))&&
     Array.isArray(o.normalizationPath)&&o.normalizationPath.every(step=>step&&within(o.surfaceSpan,step.anchor))),"RESULT_PROVENANCE");
}
export function receiptFor(info,registrationSha,startedSha,outputsSha){
 return {protocol:info.config.protocol,route:info.config.route,envelope:info.config.envelope,studyId:info.config.studyId,producerEntrypoint:info.config.producerEntrypoint,wire:info.config.wire,runId:info.config.runId,attempt:info.config.attempt,
   repository:info.config.repository,commit:info.config.commit,tree:info.config.tree,driverSha256:info.driverSha,
   manifestSha256:info.manifestSha,registrationSha256:registrationSha,startedSha256:startedSha,inputsSha256:info.config.inputsSha256,
   lexiconSha256:info.config.lexiconSha256,lexicalAtUtc:info.config.lexicalAtUtc,lexiconRevision:info.config.lexiconRevision,outputsSha256:outputsSha,caseCount:info.config.expectedCount};
}
export function registrationFor(info,registeredAt){
 return {protocol:info.config.protocol,route:info.config.route,envelope:info.config.envelope,studyId:info.config.studyId,producerEntrypoint:info.config.producerEntrypoint,wire:info.config.wire,runId:info.config.runId,attempt:info.config.attempt,
   commit:info.config.commit,tree:info.config.tree,manifestSha256:info.manifestSha,driverSha256:info.driverSha,
   inputsSha256:info.config.inputsSha256,lexiconSha256:info.config.lexiconSha256,registeredAt};
}
export function completionFor(info,registrationSha,startedSha,outputsSha,receiptSha,startedAt,completedAt){
 return {status:"CAPTURE_BYTES_SEALED_PROSPECTIVE_TRANSPORT_ONLY",protocol:info.config.protocol,route:info.config.route,envelope:info.config.envelope,studyId:info.config.studyId,producerEntrypoint:info.config.producerEntrypoint,
   wire:info.config.wire,runId:info.config.runId,attempt:info.config.attempt,commit:info.config.commit,tree:info.config.tree,manifestSha256:info.manifestSha,
   driverSha256:info.driverSha,registrationSha256:registrationSha,startedSha256:startedSha,outputsSha256:outputsSha,receiptSha256:receiptSha,
   caseCount:info.config.expectedCount,startedAt,completedAt};
}
export function validateReadback(info,pack,external){
 const {registration,started,receipt,outputs,completion}=pack;
 check(digest(registration)===external.registrationSha,"REGISTRATION_DIGEST");
 const reg=json(registration);check(timeValid(reg.registeredAt)&&equal(reg,registrationFor(info,reg.registeredAt)),"REGISTRATION_CONTENT");
 check(digest(started)===external.startedSha,"STARTED_DIGEST");
 const start=json(started);check(timeValid(start.startedAt)&&equal(start,startedFor(info,external.registrationSha,start.startedAt)),"STARTED_CONTENT");
 check(digest(receipt)===external.receiptSha,"RECEIPT_DIGEST");
 const rec=json(receipt);
 check(rec.protocol===info.config.protocol&&rec.route===info.config.route&&rec.envelope===info.config.envelope&&rec.producerEntrypoint===info.config.producerEntrypoint&&rec.wire===info.config.wire,"RECEIPT_ROUTE");
 check(rec.studyId===info.config.studyId&&rec.runId===info.config.runId&&rec.attempt===info.config.attempt,"RECEIPT_RUN");
 check(equal(rec,receiptFor(info,external.registrationSha,external.startedSha,external.outputsSha)),"RECEIPT_CONTENT");
 check(digest(outputs)===external.outputsSha,"OUTPUT_DIGEST");
 check(digest(completion)===external.completionSha,"COMPLETION_DIGEST");
 const done=json(completion);
 check(timeValid(done.startedAt)&&done.startedAt===start.startedAt&&timeValid(done.completedAt)&&Date.parse(reg.registeredAt)<=Date.parse(done.startedAt)&&
   Date.parse(done.startedAt)<=Date.parse(done.completedAt),"COMPLETION_TIME");
 check(equal(done,completionFor(info,external.registrationSha,external.startedSha,external.outputsSha,external.receiptSha,done.startedAt,done.completedAt)),"COMPLETION_CONTENT");
 const rows=json(outputs);check(Array.isArray(rows)&&rows.length===info.inputs.length,"OUTPUT_COUNT");
 for(let i=0;i<rows.length;i++){
   check(equal(Object.keys(rows[i]).sort(),["id","result"])&&rows[i].id===info.inputs[i].id,"OUTPUT_ROW_ID");
   outputIdentity(info,rows[i].result,info.inputs[i]);
 }
 return rows.length;
}
function cleanError(e){return e instanceof Stop?e.code:"UNEXPECTED_FAILURE";}
function stopFile(info,runDir,code){
 try{writeExclusive(path.join(runDir,"capture-stop.json"),encode({status:"STOP_NO_RETRY",runId:info.config.runId,code}));}catch{}
}

export function startedFor(info,registrationSha,startedAt){
 const c=info.config;
 return {protocol:c.protocol,route:c.route,envelope:c.envelope,studyId:c.studyId,runId:c.runId,
   attempt:c.attempt,manifestSha256:info.manifestSha,registrationSha,startedAt};
}
function readPack(runDir){
 check(equal(readdirSync(runDir).sort(),["capture-completion.json","outputs.json","receipt.json","registration.json","started.json"]),"CAPTURE_FILES");
 return {registration:read(path.join(runDir,"registration.json")),started:read(path.join(runDir,"started.json")),
    outputs:read(path.join(runDir,"outputs.json")),receipt:read(path.join(runDir,"receipt.json")),
    completion:read(path.join(runDir,"capture-completion.json"))};
}
function checkExternalDigests(external){
 check(sameKeys(external,["registrationSha","startedSha","outputsSha","receiptSha","completionSha"])&&
    Object.values(external).every(v=>typeof v==="string"&&HASH.test(v)),"EXTERNAL_READBACK_PINS");
}
function capturePaths(checkout,bundle,runArg,info,existing){
 check(path.isAbsolute(runArg)&&path.basename(runArg)===info.config.runId,"RUN_DIRECTORY_NAME");
 const parentDir=directory(path.dirname(runArg)),runDir=path.join(parentDir,info.config.runId);
 check(!inside(parentDir,checkout)&&!inside(parentDir,bundle)&&!inside(bundle,checkout)&&!inside(checkout,bundle),"DIRECTORIES_NOT_SEPARATE");
 return existing?directory(runDir):runDir;
}
async function loadSchema(checkout){
 const schema=await import(pathToFileURL(path.join(checkout,"server/modules/foodIntelligenceV2/schemas.ts")).href);
 check(typeof schema.parseFoodMaterialObservationBatch==="function","ENTRYPOINT_MISSING");
 return schema;
}
async function canonicalReadback(checkout,info,pack,external){
 const count=validateReadback(info,pack,external),schema=await loadSchema(checkout);
 for(const row of json(pack.outputs))check(schema.parseFoodMaterialObservationBatch(row.result.observations).ok,"CANONICAL_BATCH");
 return count;
}
async function child(checkout,gitExe,bundle,runDir,authority,registrationSha){
 const info=verifyBundle(bundle,authority),cfg=info.config;verifyCheckout(checkout,gitExe);
 capturePaths(checkout,bundle,runDir,info,true);
 check(equal(readdirSync(runDir),["registration.json"]),"RUN_ALREADY_STARTED");
 const regBytes=read(path.join(runDir,"registration.json"));
 check(digest(regBytes)===registrationSha,"REGISTRATION_DIGEST");
 const reg=json(regBytes);check(timeValid(reg.registeredAt)&&equal(reg,registrationFor(info,reg.registeredAt)),"REGISTRATION_CONTENT");
 const startedAt=new Date().toISOString(),rows=[];
 check(Date.parse(reg.registeredAt)<=Date.parse(startedAt),"START_TIME");
 const startedSha=writeExclusive(path.join(runDir,"started.json"),encode(startedFor(info,registrationSha,startedAt)));
 try{
   const producer=await import(pathToFileURL(path.join(checkout,"server/modules/foodIntelligenceV2/linguisticComprehension.ts")).href);
   const schema=await loadSchema(checkout);
   check(typeof producer.inspectLocalIngredientPolarity==="function"&&typeof producer.createPinnedLinguisticReader==="function","ENTRYPOINT_MISSING");
   const lexicon=info.lexicon.map(row=>({...row,validFrom:row.validFrom===null?null:new Date(row.validFrom),validTo:row.validTo===null?null:new Date(row.validTo)}));
   const reader=producer.createPinnedLinguisticReader(lexicon,{ownerUserId:null,revision:cfg.lexiconRevision,lexicalAtUtc:cfg.lexicalAtUtc});
   for(const input of info.inputs){
     const result=await producer.inspectLocalIngredientPolarity({
       rawText:input.rawText,sourceRef:input.sourceRef,modality:input.modality,ownerUserId:null,
       locale:cfg.locale,lexiconRevision:cfg.lexiconRevision,now:new Date(cfg.lexicalAtUtc),
       ...(Object.hasOwn(input,"transcriptionConfidence")?{transcriptionConfidence:input.transcriptionConfidence}:{})
     },reader);
     rows.push({id:input.id,result});
     outputIdentity(info,result,input);
     check(schema.parseFoodMaterialObservationBatch(result.observations).ok,"CANONICAL_BATCH");
   }
   verifyCheckout(checkout,gitExe);
   check(digest(read(path.join(bundle,"manifest.json")))===authority.manifestSha&&
     digest(read(path.join(bundle,"inputs.json")))===cfg.inputsSha256&&
     digest(read(path.join(bundle,"lexicon.json")))===cfg.lexiconSha256&&digest(read(SCRIPT))===info.driverSha,"BUNDLE_CHANGED");
   const completedAt=new Date().toISOString();
   const outputsSha=writeExclusive(path.join(runDir,"outputs.json"),encode(rows));
   const receiptSha=writeExclusive(path.join(runDir,"receipt.json"),encode(receiptFor(info,registrationSha,startedSha,outputsSha)));
   const completionSha=writeExclusive(path.join(runDir,"capture-completion.json"),
     encode(completionFor(info,registrationSha,startedSha,outputsSha,receiptSha,startedAt,completedAt)));
   console.log(JSON.stringify({registrationSha,startedSha,outputsSha,receiptSha,completionSha}));
 }catch(e){
   try{writeExclusive(path.join(runDir,"partial-outputs.json"),encode(rows));}catch{}
   stopFile(info,runDir,cleanError(e));throw e;
 }
}
export function claimFreshRunDirectory(runDir){
 // Atomic filesystem claim; this is not a global execution authority.
 try{mkdirSync(runDir,{mode:0o700});}catch(e){if(e?.code==="EEXIST")throw new Stop("RUN_ALREADY_STARTED");throw e;}
}
function parent(checkout,gitExe,bundle,newRun,authority){
 const info=verifyBundle(bundle,authority),loader=verifyCheckout(checkout,gitExe);
 const runDir=capturePaths(checkout,bundle,newRun,info,false);
 claimFreshRunDirectory(runDir); // never reuse an existing run directory
 try{
   const registrationSha=writeExclusive(path.join(runDir,"registration.json"),encode(registrationFor(info,new Date().toISOString())));
   const result=spawnSync(process.execPath,["--import",pathToFileURL(loader).href,SCRIPT,"--child",checkout,gitExe,bundle,runDir,
      authority.manifestSha,authority.studyId,authority.runId,String(authority.attempt),registrationSha],
     {cwd:checkout,env:restricted(gitExe),stdio:["ignore","pipe","pipe"],encoding:"utf8",timeout:120000,maxBuffer:1024*1024,windowsHide:true});
   check(result.status===0&&!result.signal&&!result.error,"CHILD_FAILED_OR_UNCERTAIN");
   check(result.stderr.trim()==="","CHILD_STDERR");
   const external=json(Buffer.from(result.stdout.trim(),"utf8"));checkExternalDigests(external);
   check(external.registrationSha===registrationSha,"CHILD_READBACK");
   const pack=readPack(runDir),count=validateReadback(info,pack,external);
   // These are the hashes returned by the actual child plus readback. They
   // are NOT independent custody attestation. A separate external pin
   // readback is required before opening references.
   console.log(JSON.stringify({status:"CAPTURE_COMPLETE_TRANSPORT_ONLY",studyId:authority.studyId,runId:authority.runId,
     attempt:authority.attempt,route:"C",manifestSha256:authority.manifestSha,driverSha256:info.driverSha,
     inputsSha256:info.config.inputsSha256,lexiconSha256:info.config.lexiconSha256,...external,canonicalRows:count,
     labelsRead:0,semanticEvaluation:"NOT_RUN",independentReadback:"REQUIRED"}));
 }catch(e){stopFile(info,runDir,cleanError(e));throw e;}
}
async function main(){
 const [mode,checkoutArg,gitArg,bundleArg,runArg,manifestSha,studyId,runId,attempt,...extra]=process.argv.slice(2);
 check(["--prepare","--capture","--child","--verify","--verify-child"].includes(mode)&&attempt==="1","ARGUMENTS");
 const authority={manifestSha,studyId,runId,attempt:1};
 const checkout=directory(checkoutArg),gitExe=file(gitArg),bundle=directory(bundleArg);
 // The external expectation is checked before any run directory, registration,
 // start, producer import, or receipt read.
 const info=verifyBundle(bundle,authority),loader=verifyCheckout(checkout,gitExe);
 if(mode==="--prepare"){
   check(extra.length===0,"ARGUMENTS");
   const runDir=capturePaths(checkout,bundle,runArg,info,false);
   try{lstatSync(runDir);throw new Stop("RUN_ALREADY_STARTED");}catch(e){if(e?.code!=="ENOENT")throw e;}
   console.log(JSON.stringify({status:"PREPARED_NOT_EXECUTED",route:"C",studyId,runId,attempt:1,manifestSha256:manifestSha,labelsRead:0}));
 }else if(mode==="--capture"){
   check(extra.length===0,"ARGUMENTS");parent(checkout,gitExe,bundle,runArg,authority);
 }else if(mode==="--child"){
   check(extra.length===1&&HASH.test(extra[0]),"CHILD_REGISTRATION_PIN");
   await child(checkout,gitExe,bundle,directory(runArg),authority,extra[0]);
 }else{
   check(extra.length===5,"EXTERNAL_READBACK_PINS");
   const external=Object.fromEntries(["registrationSha","startedSha","outputsSha","receiptSha","completionSha"].map((key,i)=>[key,extra[i]]));
   checkExternalDigests(external);
   const runDir=capturePaths(checkout,bundle,runArg,info,true);
   if(mode==="--verify"){
     const result=spawnSync(process.execPath,["--import",pathToFileURL(loader).href,SCRIPT,"--verify-child",checkout,gitExe,bundle,runDir,
       manifestSha,studyId,runId,attempt,...extra],{cwd:checkout,env:restricted(gitExe),stdio:["ignore","pipe","pipe"],encoding:"utf8",timeout:30000,maxBuffer:1024*1024,windowsHide:true});
     check(result.status===0&&!result.signal&&!result.error&&!result.stderr.trim(),"READBACK_FAILED_OR_UNCERTAIN");
     const checked=json(Buffer.from(result.stdout.trim(),"utf8"));
     check(equal(checked,{status:"TRANSPORT_READBACK_ONLY",route:"C",studyId,runId,attempt:1,manifestSha256:manifestSha,canonicalRows:BASE.expectedCount,labelsRead:0}),"READBACK_RESULT");
     console.log(JSON.stringify(checked));
   }else{
     const count=await canonicalReadback(checkout,info,readPack(runDir),external);
     verifyCheckout(checkout,gitExe);
     console.log(JSON.stringify({status:"TRANSPORT_READBACK_ONLY",route:"C",studyId,runId,attempt:1,manifestSha256:manifestSha,canonicalRows:count,labelsRead:0}));
   }
 }
}
if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(SCRIPT)){
 try{await main();}catch(e){console.log(JSON.stringify({status:"STOP_NO_RETRY",code:cleanError(e)}));process.exitCode=1;}
}
