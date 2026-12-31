/**
 * #1341 prospective public C1b: evidence transport only, not a new evaluator.
 * Keep this proof on its dedicated branch; the candidate tree is intentionally fixed.
 */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { it } from "vitest";
import { z } from "zod";
import * as G from "./semanticConservation1341.generic-reference.test.support";
import * as producer from "../linguisticComprehension";
import { roles } from "../linguisticLocalIngredientPolarity.preview.fixture";

const candidate = "98de63b8295ed6cf02dcce48c64378eb31d056a6";
const candidateTree = "b81b00c583870b586561e9dfdb1a4d8b3672582c";
const clock = "2026-12-31T00:00:00.000Z";
const revision = "c1b-1341-prospective-public-2026-12-31-v1";
const root = "server/modules/foodIntelligenceV2/corpus/";
const prefix = root + "semanticConservation1341.prospective-public.";
const wrapperPath = prefix + "test.ts";
const referencePath = prefix + "reference.json";
const receiptPath = prefix + "receipt.json";
const allowed = new Set([wrapperPath, referencePath, receiptPath]);
const hash = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const json = (x: unknown) => Buffer.from(JSON.stringify(x));
const id = z.string().regex(/^[0-9a-f]{32}$/u);
const input = z.strictObject({ id, text: z.string().min(1), modality: z.enum(["text", "audio_transcript"]),
  split: z.enum(["calibration", "holdout"]), semanticGroup: id });
const classes = z.enum(["separation", "distinct-owners", "unassigned-increment", "unequivocal-measure"]);
const packetSchema = z.strictObject({
  purpose: z.literal("PUBLIC_SYNTHETIC_PROSPECTIVE_ONLY"),
  studyId: id,
  candidate: z.literal(candidate),
  candidateTree: z.literal(candidateTree),
  inputs: z.array(input).min(1).max(200),
  labels: z.unknown(), // existing V3 preflight owns the strict reference schema
  selection: z.array(z.strictObject({
    id, classes: z.array(classes).min(1),
    localPolarity: z.boolean(),
  })).min(1).max(200),
  // Independence/selection and fact/pair/negative plan are independently audited,
  // not inferred from output or treated as a signed authority by this wrapper.
  authorPlan: z.unknown(),
});
const receiptSchema = z.strictObject({
  purpose: z.literal("PUBLIC_REFERENCE_FROZEN_BEFORE_CI"),
  candidate: z.literal(candidate),
  referenceSha256: z.string().regex(/^[0-9a-f]{64}$/u),
  authorReferenceUrl: z.string().url(),
});
const err = (e: unknown) => e instanceof Error ? e.message : String(e);

it("captures the frozen prospective public panel and reports existing V3 results without hiding unmeasured cases", async () => {
  assert.equal(process.env.GITHUB_ACTIONS, "true");
  assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted");
  assert.equal(process.version, "v20.20.2");
  const require = createRequire(import.meta.url);
  assert.equal(require("vitest/package.json").version, "2.1.9");
  assert.equal(require("zod/package.json").version, "4.1.12");
  assert.equal(execFileSync("pnpm", ["--version"], {encoding:"utf8"}).trim(), "10.4.1");
  const git = (...args: string[]) => execFileSync("git", args, {encoding:"utf8", maxBuffer: 32 * 1024 * 1024});
  const checkout = git("rev-parse", "--show-toplevel").trim();
  const head = git("rev-parse", "HEAD").trim();
  const tree = git("rev-parse", "HEAD^{tree}").trim();
  assert.equal(head, process.env.VERIFICATION_HEAD_SHA);
  assert.equal(git("rev-parse", candidate + "^{tree}").trim(), candidateTree);
  git("merge-base", "--is-ancestor", candidate, head);
  const entries = (ref: string) => new Map(git("ls-tree", "-r", "-z", ref).split("\0").filter(Boolean)
    .map(row => { const sep = row.indexOf("\t"); assert(sep > 0); return [row.slice(sep + 1), row.slice(0, sep)] as const; }));
  const frozen = entries(candidate), actual = entries(head);
  for (const p of allowed) {
    assert(!frozen.has(p), "preexisting proof path: " + p);
    assert(actual.get(p)?.startsWith("100644 blob "), "missing/non-regular proof file: " + p);
    actual.delete(p);
  }
  assert.deepEqual(actual, frozen, "frozen candidate material changed");
  assert.equal(git("status", "--porcelain", "--untracked-files=no"), "", "tracked worktree differs");

  const artifactParent = process.env.C3_EVIDENCE_OUTPUT_DIR;
  assert(artifactParent, "official CI evidence directory required");
  const out = path.join(artifactParent, "c1b-1341-prospective-public");
  fs.mkdirSync(artifactParent, {recursive:true});
  fs.mkdirSync(out); // exclusive: never overwrite a capture
  const inventory: {name:string, bytes:number, sha256:string}[] = [];
  const save = (name:string, bytes:Buffer) => {
    const destination = path.join(out, name);
    fs.writeFileSync(destination, bytes, {flag:"wx"});
    assert.equal(hash(fs.readFileSync(destination)), hash(bytes));
    const pin = {name,bytes:bytes.length,sha256:hash(bytes)}; inventory.push(pin); return pin;
  };
  const refBytes = fs.readFileSync(path.join(checkout, referencePath));
  const receiptBytes = fs.readFileSync(path.join(checkout, receiptPath));
  const ref = packetSchema.parse(JSON.parse(refBytes.toString("utf8")));
  const authorReceipt = receiptSchema.parse(JSON.parse(receiptBytes.toString("utf8")));
  assert.equal(hash(refBytes), authorReceipt.referenceSha256);
  const map = new Map(ref.selection.map(row => [row.id, row]));
  assert.equal(map.size, ref.selection.length);
  assert.equal(ref.inputs.length, new Set(ref.inputs.map(row=>row.id)).size);
  assert.deepEqual([...map.keys()].sort(), ref.inputs.map(row=>row.id).sort());
  for (const kind of classes.options) for (const modality of ["text", "audio_transcript"] as const)
    assert(ref.inputs.some(i=>i.modality===modality && map.get(i.id)!.classes.includes(kind)),
      "missing declared class/modality: "+kind+"/"+modality);
  // Label input order and full labels/plan are immutable in the independent file.
  save("reference.json", refBytes); save("author-receipt.json", receiptBytes);
  const inputs = json(ref.inputs), labels = json(ref.labels), lexiconSnapshot = json([]);
  const adrSha256 = hash(fs.readFileSync(path.join(checkout,"docs/design-docs/adr-food-intelligence-resolver-v2.md")));
  const lockfileSha256 = hash(fs.readFileSync(path.join(checkout,"pnpm-lock.yaml")));
  assert.equal(adrSha256,"2cbc1bfece5da3be0c9430324bb4cc0c1f859a62f42d6ea7b2b288bd99bc8a5f");
  assert.equal(lockfileSha256,"13e818f9072e4836c7cc0557c393a60cca3471c9b6b79398275dced4b95969d2");
  // Existing comparator binds the actual checkout SHA; the candidate is separate,
  // authenticated by the full-tree equality check above. Never claim equality of commit IDs.
  const profile = G.genericReferenceProfileV3;
  const manifest = json({profile,schemaVersion:1,studyId:ref.studyId,parserSha:head,comparatorSha:head,
    adrSha256,lockfileSha256,lexiconRevision:revision,lexiconSha256:hash(lexiconSnapshot),
    inputsSha256:hash(inputs),labelsSha256:hash(labels),caseCount:ref.inputs.length,lexicalAtUtc:clock});
  save("inputs.json",inputs); save("labels.json",labels); save("empty-lexicon.json",lexiconSnapshot);
  save("polarity-lexicon.json",json(roles)); save("manifest.json", manifest);
  const identity = {candidate,candidateTree,head,tree,referenceSha256:hash(refBytes),
    githubRunId:process.env.GITHUB_RUN_ID,githubRunAttempt:process.env.GITHUB_RUN_ATTEMPT,githubJob:process.env.GITHUB_JOB,
    node:process.version,pnpm:"10.4.1",vitest:"2.1.9",zod:"4.1.12",checkedAllTrackedPaths:true};
  assert(identity.githubRunId && identity.githubRunAttempt && identity.githubJob);
  const runId = hash(json(identity)).slice(0,32);
  save("identity.json",json(identity));
  const pins = {manifest,inputs,lexiconSnapshot,pinnedManifestSha256:hash(manifest),
    parserCheckoutSha:head,comparatorCheckoutSha:head,adrSha256,lockfileSha256,expectedLexicalAtUtc:clock};
  const projection = G.prepareGenericReferenceInputsV3(pins);
  save("projection.json",json(projection));
  // Reference validation before the first producer call, not an evaluator outcome.
  try {
    save("preflight.json",json(G.preflightGenericReferenceV3({...pins,labels})));
  } catch (e) {
    save("preflight-failure.json",json({status:"NOT_RUN_REFERENCE_INVALID",error:err(e)}));
    save("inventory.json",json(inventory));
    throw e;
  }
  const start = new Date().toISOString();
  const generic: {id:string,result?:unknown,error?:string}[] = [];
  const canonical: {id:string,result?:unknown,error?:string}[] = [];
  const polarity: {id:string,result?:unknown,error?:string}[] = [];
  // Each path is preregistered; no selection by result. The two native paths
  // are separate evidence surfaces of the same cases, NEVER extra independent cases.
  const lex = {load:async()=>[]};
  for (const {id,...row} of projection.inputs) {
    const request = {...row,ownerUserId:null,locale:"pt-BR",lexiconRevision:revision,now:new Date(clock)};
    try {generic.push({id,result:await producer.diagnoseFoodMaterialOwnerAlternatives(request,lex)});}
    catch(e){generic.push({id,error:err(e)});}
    try {canonical.push({id,result:await producer.diagnoseFoodMaterialClarificationEvidence(request,lex)});}
    catch(e){canonical.push({id,error:err(e)});}
    if(map.get(id)!.localPolarity){
      const polarityRequest = {...request,...(row.modality==="audio_transcript"?{transcriptionConfidence:0.61}:{})};
      try{polarity.push({id,result:await producer.inspectLocalIngredientPolarity(polarityRequest,{load:async()=>roles})});}
      catch(e){polarity.push({id,error:err(e)});}
    }
  }
  const outputs=json(generic), canonicalPin=save("canonical-r4-outputs.json",json(canonical)),
    polarityPin=save("local-polarity-outputs.json",json(polarity)), outputsPin=save("generic-v3-outputs.json",outputs);
  const receipt=json({profile,schemaVersion:1,studyId:ref.studyId,runId,parserSha:head,
    manifestSha256:hash(manifest),outputsSha256:hash(outputs),lexicalAtUtc:clock});
  const capturePin=save("capture-receipt.json",receipt);
  save("capture-completion.json",json({identity,runId,start,completedAt:new Date().toISOString(),
    generic:outputsPin,canonical:canonicalPin,polarity:polarityPin,receipt:capturePin,
    attempted:ref.inputs.length,polarityAttempted:ref.selection.filter(x=>x.localPolarity).length}));
  // Only capture, evidence and existing comparator here. NOT_MEASURED and
  // UNSUPPORTED remain present; independent review must adjudicate raw native
  // evidence for any uncovered fact/pair against the frozen plan.
  try {
    const report=G.compareGenericReferenceV3({...pins,outputs,receipt,pinnedReceiptSha256:hash(receipt),
      expectedRunId:runId,readLabels:()=>labels});
    save("generic-v3-report.json",json(report));
    save("generic-v3-aggregate.json",json(G.summarizeGenericReferenceV3(report)));
  } catch(e) {
    save("generic-v3-comparison-error.json",json({status:"INCONCLUSIVE",error:err(e),
      denominator:ref.inputs.length,allEvidencePreserved:true}));
  }
  save("disposition.json",json({status:"CAPTURE_COMPLETE_REQUIRES_INDEPENDENT_FACT_AND_PAIR_AUDIT",
    semanticAcceptance:"NOT_DECLARED",cost:"NOT_MEASURED",latency:"NOT_MEASURED",historicalA3:"NOT_ACCESSED",
    effects:"NOT_MEASURED",candidate,head,runId}));
  save("inventory.json",json(inventory));
  assert.equal(git("rev-parse","HEAD").trim(),head);
  assert.equal(git("status","--porcelain","--untracked-files=no"),"");
});
