// Public runtime qualification only. No capture, receipt, run registration,
// private file input, semantic scoring or provider. Only aggregate stdout.
import {createHash} from "node:crypto";
import {lstatSync,readFileSync,realpathSync,readdirSync} from "node:fs";
import {execFileSync,spawnSync} from "node:child_process";
import path from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";

const HOME_DIR=path.dirname(fileURLToPath(import.meta.url));
const ENTRY=fileURLToPath(import.meta.url);
const COMMIT="a30296c64ac17da6c6b90103c233adb6974a9c11",TREE="571f349d9a5a6dfef349abc61dca6c076efd2a26";
const DRIVER="7dc129cd3d449bd80e72e6ad299652400a5f1a95a9eb1c9ec1ffe4ec9bf04c2c";
const PINS="7246e73df823f19622abf70c3e047d38c665207fa42f8f4195baf67421ad04e5";
const stop=code=>{const e=new Error(code);e.publicCode=code;throw e;};
const check=(ok,code)=>{if(!ok)stop(code);};
const digest=b=>createHash("sha256").update(b).digest("hex");
const json=b=>JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(b));
const read=p=>{const s=lstatSync(p);check(s.isFile()&&!s.isSymbolicLink()&&s.size<=8*1024*1024,"FILE_NOT_PLAIN");return readFileSync(p);};
const file=p=>{check(typeof p==="string"&&path.isAbsolute(p),"PATH_REQUIRED");const s=lstatSync(p);check(s.isFile()&&!s.isSymbolicLink(),"FILE_NOT_PLAIN");return realpathSync(p);};
const dir=p=>{check(typeof p==="string"&&path.isAbsolute(p),"PATH_REQUIRED");const s=lstatSync(p);check(s.isDirectory()&&!s.isSymbolicLink(),"DIRECTORY_NOT_PLAIN");return realpathSync(p);};
const inside=(p,r)=>{const q=path.relative(r,p);return q===""||(!q.startsWith(".."+path.sep)&&q!==".."&&!path.isAbsolute(q));};
const same=(a,b)=>path.relative(a,b)==="";
function env(gitExe){
 const e={NODE_ENV:"test",GIT_TERMINAL_PROMPT:"0",GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:process.platform==="win32"?"NUL":"/dev/null",GIT_NO_REPLACE_OBJECTS:"1",GIT_OPTIONAL_LOCKS:"0"};
 for(const key of ["SystemRoot","WINDIR","TEMP","TMP"])if(process.env[key])e[key]=process.env[key];
 e.PATH=[path.dirname(process.execPath),path.dirname(gitExe),...(e.SystemRoot?[path.join(e.SystemRoot,"System32")]:[])].join(path.delimiter);
 return e;
}
function git(c,g,args){
 try{return execFileSync(g,["-C",c,"-c","core.fsmonitor=false","-c","core.untrackedCache=false",...args],
  {env:env(g),encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:30_000,maxBuffer:8*1024*1024}).trim();}
 catch{stop("GIT_CHECK_FAILED");}
}
function packageDir(c,name,version){
 const base=dir(path.join(c,"node_modules"));
 const d=realpathSync(path.join(base,name));check(inside(d,base),"DEPENDENCY_OUTSIDE_CHECKOUT");
 check(json(read(path.join(d,"package.json"))).version===version,"DEPENDENCY_VERSION");
 return d;
}
function verify(c,g,pnpmCli){
 check(process.version==="v24.24.0","NODE_VERSION");
 const actualPnpm=execFileSync(process.execPath,[pnpmCli,"--version"],{env:env(g),encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:30_000}).trim();
 check(actualPnpm==="10.4.1","PNPM_VERSION");
 check(!inside(HOME_DIR,c)&&!inside(c,HOME_DIR),"PUBLIC_DIRECTORIES_NOT_SEPARATE");
 check(same(realpathSync(git(c,g,["rev-parse","--show-toplevel"])),c),"CHECKOUT_ROOT");
 check(git(c,g,["rev-parse","HEAD"])===COMMIT&&git(c,g,["rev-parse","HEAD^{tree}"])===TREE,"CHECKOUT_IDENTITY");
 check(git(c,g,["status","--porcelain","--untracked-files=all","--ignore-submodules=none"])==="","CHECKOUT_DIRTY");
 check(!git(c,g,["ls-files","-v"]).split("\n").some(x=>/^[a-zS] /u.test(x)),"CHECKOUT_INDEX_FLAGS");
 check(!readdirSync(c).some(n=>/^\.env(?:$|\.)/u.test(n)&&n!==".env.example"),"ROOT_ENV_FILE");
 const driver=read(path.join(HOME_DIR,"driver.mjs")),rawPins=read(path.join(HOME_DIR,"source-pins.json"));
 check(digest(driver)===DRIVER&&digest(rawPins)===PINS,"PACKAGE_HASH");
 const pins=json(rawPins);check(Array.isArray(pins)&&pins.length===28,"PIN_COUNT");
 for(const pin of pins){
  const p=path.join(c,pin.path),b=read(p);
  check(inside(realpathSync(p),c)&&git(c,g,["rev-parse",COMMIT+":"+pin.path])===pin.blob&&
   b.length===pin.bytes&&digest(b)===pin.sha256,"PUBLIC_SOURCE_PIN_FAILED");
 }
 check(json(read(path.join(c,"package.json"))).packageManager.split("+")[0]==="pnpm@10.4.1","PACKAGE_MANAGER_PIN");
 const tsx=packageDir(c,"tsx","4.20.6");packageDir(c,"zod","4.1.12");
 return path.join(tsx,"dist","loader.mjs");
}
async function actualPublicFixture(c,g,pnpm){
 const loader=verify(c,g,pnpm);
 check(lstatSync(loader).isFile(),"LOADER_MISSING");
 const importPublic=rel=>import(pathToFileURL(path.join(c,rel)).href);
 const driver=await import(pathToFileURL(path.join(HOME_DIR,"driver.mjs")).href);
 const producer=await importPublic("server/modules/foodIntelligenceV2/linguisticComprehension.ts");
 const schema=await importPublic("server/modules/foodIntelligenceV2/schemas.ts");
 const fixture=await importPublic("server/modules/foodIntelligenceV2/linguisticLocalIngredientPolarity.preview.fixture.ts");
 check(typeof driver.outputIdentity==="function"&&typeof driver.verifyManifestBytes==="function"&&
  typeof driver.manifestTemplate==="function"&&typeof producer.inspectLocalIngredientPolarity==="function"&&
  typeof producer.createPinnedLinguisticReader==="function"&&typeof schema.parseFoodMaterialObservationBatch==="function"&&
  typeof fixture.source==="function"&&Array.isArray(fixture.pairs)&&fixture.pairs.length===2&&Array.isArray(fixture.roles),"PUBLIC_ENTRYPOINT_MISSING");
 // Use two existing PUBLIC fixture utterances, one per modality, preserving
 // the public fixture's original lexical clock and optional confidence.
 // IDs and source references below are strictly local synthetic identities.
 const requests=fixture.pairs.map((p,i)=>({...fixture.source(i===0?p.positive:p.negative,p.modality),sourceRef:"runtime-public-fixture-"+i}));
 check(requests[0].modality==="text"&&requests[1].modality==="audio_transcript"&&
  requests[1].transcriptionConfidence===0.61,"PUBLIC_FIXTURE_MODALITY");
 const lexicalAtUtc=requests[0].now.toISOString(),lexiconRevision=requests[0].lexiconRevision;
 check(requests.every(r=>r.now.toISOString()===lexicalAtUtc&&r.lexiconRevision===lexiconRevision&&r.ownerUserId===null),"PUBLIC_FIXTURE_CLOCK");
 const inputs=requests.map((r,i)=>({id:String(i+1).repeat(32),rawText:r.rawText,modality:r.modality,sourceRef:r.sourceRef,
  ...(Object.hasOwn(r,"transcriptionConfidence")?{transcriptionConfidence:r.transcriptionConfidence}:{})}));
 const lexicon=structuredClone(fixture.roles),ib=driver.encode(inputs),lb=driver.encode(lexicon);
 // Pure in-memory structural fixture; NOT a committed study/manifest,
 // not a receipt and never persisted or returned. No clinical or A3 score.
 const studyId="a".repeat(32),runId="b".repeat(32);
 const mb=driver.encode(driver.manifestTemplate({studyId,runId,lexiconRevision,lexicalAtUtc,
  inputsSha256:driver.digest(ib),lexiconSha256:driver.digest(lb)},DRIVER));
 const info=driver.verifyManifestBytes(mb,ib,lb,DRIVER,{manifestSha:driver.digest(mb),studyId,runId,attempt:1});
 const reader=producer.createPinnedLinguisticReader(lexicon,{ownerUserId:null,revision:lexiconRevision,lexicalAtUtc});
 let canonicalRows=0,driverIdentityRows=0;
 for(let i=0;i<requests.length;i++){
   const result=await producer.inspectLocalIngredientPolarity(requests[i],reader);
   driver.outputIdentity(info,result,info.inputs[i]);
   driverIdentityRows++;
   check(result.ok&&schema.parseFoodMaterialObservationBatch(result.observations).ok,"PUBLIC_CANONICAL_BATCH");
   canonicalRows++;
 }
 verify(c,g,pnpm);
 const summary={status:"RUNTIME_QUALIFICATION_PUBLIC_ONLY",checkoutSha:COMMIT,tree:TREE,driverSha256:DRIVER,
  pins:28,publicCases:requests.length,canonicalRows,driverIdentityRows,node:process.version,pnpm:"10.4.1",tsx:"4.20.6",zod:"4.1.12",
  labelsRead:0,privateInputsRead:0,capture:"NOT_RUN",officialEvaluation:"NOT_RUN",receiptsWritten:0};
 console.log(JSON.stringify(summary));
}
try{
 const [mode,cArg,gArg,pArg,...extra]=process.argv.slice(2);
 check(["--public-only","--public-child"].includes(mode)&&extra.length===0,"ARGUMENTS");
 const c=dir(cArg),g=file(gArg),pnpm=file(pArg);
 if(mode==="--public-child")await actualPublicFixture(c,g,pnpm);
 else{
  const loader=verify(c,g,pnpm);
  const child=spawnSync(process.execPath,["--import",pathToFileURL(loader).href,ENTRY,"--public-child",c,g,pnpm],
   {cwd:c,env:env(g),stdio:["ignore","pipe","pipe"],encoding:"utf8",timeout:120_000,maxBuffer:1024*1024,windowsHide:true});
  if(child.status!==0||child.signal||child.error||child.stderr.trim()){
   // Only the child's sanitised stage codes may cross this boundary.
   try{const r=JSON.parse(child.stdout.trim());if(r.status==="STOPPED_PUBLIC_RUNTIME_ONLY"&&
     typeof r.reason==="string"&&/^[A-Z0-9_]{1,100}$/u.test(r.reason))stop(r.reason);}
   catch(e){if(e?.publicCode)throw e;}
   stop("PUBLIC_RUNTIME_CHILD_FAILED");
  }
  const result=JSON.parse(child.stdout.trim());
  check(result.status==="RUNTIME_QUALIFICATION_PUBLIC_ONLY"&&result.checkoutSha===COMMIT&&result.tree===TREE&&
    result.driverSha256===DRIVER&&result.pins===28&&result.publicCases===2&&result.canonicalRows===2&&result.driverIdentityRows===2&&
    result.labelsRead===0&&result.privateInputsRead===0&&result.receiptsWritten===0&&result.capture==="NOT_RUN"&&result.officialEvaluation==="NOT_RUN","PUBLIC_RUNTIME_RESULT");
  console.log(JSON.stringify(result));
 }
}catch(e){console.log(JSON.stringify({status:"STOPPED_PUBLIC_RUNTIME_ONLY",reason:e?.publicCode??e?.code??"PUBLIC_RUNTIME_FAILURE",capture:"NOT_RUN",officialEvaluation:"NOT_RUN"}));process.exitCode=1;}
