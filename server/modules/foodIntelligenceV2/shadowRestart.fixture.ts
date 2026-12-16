import { writeSync } from "node:fs";
import { installRuntimeTerminationDiagnostics } from "../../_core/runtimeTerminationDiagnostics";
import { runMealWithFoodV2Shadow, type FoodShadowDependencies } from "./shadowRunner";
import { buildV1HistoricalSnapshotFixture } from "./fixtures";

const bootId = String(process.argv[2]);
const mark = (event: string, detail?: unknown) => writeSync(1, JSON.stringify({ event, detail, bootId, pid: process.pid }) + "\n");
installRuntimeTerminationDiagnostics({bootId,bootStartedAt:Date.now(),commit:null,
  logError:(message, detail)=>mark(message,detail),logInfo:(message, detail)=>mark(message,detail)});
const counts = {v1:0, gate:0, tracked:0, lookup:0, stage:0, sink:0};
const v1 = buildV1HistoricalSnapshotFixture() as Awaited<ReturnType<FoodShadowDependencies["runV1"]>>;
const deps: FoodShadowDependencies = {
  runV1:async()=>{ counts.v1++; return v1; },
  verifyGateA:async()=>{counts.gate++; mark("gate-pending"); return new Promise(()=>{});},
  trackShadowTask:()=>{counts.tracked++;},
  lexicon:{load:async()=>{counts.lookup++; return [];}}, userId:null,
  knowledge:{readLocal:async()=>{counts.lookup++;return {kind:"miss",reason:"not_found"};},
    readPendingEvidence:async()=>{counts.lookup++;return null;},stagePendingEvidence:async()=>{counts.stage++;return false;}},
  emit:async()=>{counts.sink++;},enabled:true,knowledgeRevision:"k",lexiconRevision:"l",
  policyVersion:"p",resolverVersion:"r",entrypoint:"web",scenarioClass:"generic"
};
if(bootId==="old")setInterval(()=>{},1000);
const result = await runMealWithFoodV2Shadow({text:"arroz"},deps);
await new Promise<void>(resolve=>setImmediate(resolve));
mark("complete",{sameV1: result===v1, ...counts});
