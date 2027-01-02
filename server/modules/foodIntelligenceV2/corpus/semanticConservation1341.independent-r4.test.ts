/** Test-only transport for one independently authored public reference.
 * No semantic verdict is implied by transport success. Never merge this one-use wrapper.
 */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { it } from "vitest";
import { z } from "zod";
import * as G from "./semanticConservation1341.generic-reference.test.support";
import * as producer from "../linguisticComprehension";

const candidate = "c3d779babbc4f86d525e28dd877b563c85ab77c6";
const candidateTree = "80659f1a22530082c19372a502a4904e8fd10121";
const adrSha256 = "df964a1a7f8b633830eed7e01f896cc63eca6e6c74067e1c6d0516d947d24caa";
const lockfileSha256 = "13e818f9072e4836c7cc0557c393a60cca3471c9b6b79398275dced4b95969d2";
const lexicalAtUtc = "2027-01-02T00:00:00.000Z";
const lexiconRevision = "c1b-1341-independent-r4-2027-01-02-v1";
const prefix = "server/modules/foodIntelligenceV2/corpus/semanticConservation1341.independent-r4.";
const paths = [prefix + "test.ts", prefix + "reference.json", prefix + "receipt.json"].sort();
const purpose = "PUBLIC_INDEPENDENT_PROSPECTIVE_TRANSPORT";
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const json = (value: unknown) => Buffer.from(JSON.stringify(value));
const decode = (bytes: Uint8Array): unknown =>
  JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes));
const id = z.string().regex(/^[0-9a-f]{32}$/u);
const digest = z.string().regex(/^[0-9a-f]{64}$/u);
const utc = z.string().refine(value => {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value;
});
const role = z.strictObject({
  id: z.number().int().positive(), term: z.string(), normalizedTerm: z.string(),
  kind: z.enum(["slang", "abbreviation", "regionalism", "typo", "alias_surface", "portion_term", "unit_term", "protected_token"]),
  targetType: z.enum(["canonical_term", "food_variant", "none"]), targetRef: z.string().nullable(),
  locale: z.literal("pt-BR"), scope: z.enum(["global", "user"]), userId: z.number().int().positive().nullable(),
  source: z.enum(["user_confirmed", "imported", "system_suggested"]).nullable(),
  status: z.enum(["verified", "provisional", "pending_review", "rejected", "revoked", "active"]),
  confidence: z.number().min(0).max(1).nullable(), requiresClarification: z.boolean(), current: z.boolean(),
  validFrom: utc.nullable(), validTo: utc.nullable(),
});
const auditPlanSchema = z.strictObject({
  cases: z.array(z.strictObject({ id, classes: z.array(z.enum(["separation", "same-ingredient-distinct-owners",
    "unassigned-increment", "unequivocal-measure"])).min(1),
    clarificationNeed: z.enum(["necessary", "unnecessary"]), reason: z.string().min(1),
    facts: z.array(z.strictObject({ id: z.string().min(1), materiality: z.enum(["material", "auxiliary"]) })).min(1),
  })).min(1),
  pairs: z.array(z.strictObject({ id, dimension: z.enum(["preserve", "food", "quantity", "negation", "binding"]) })),
  denominators: z.strictObject({ cases: z.number().int().positive(), families: z.number().int().positive(),
    facts: z.number().int().positive(), materialFacts: z.number().int().positive(),
    auxiliaryFacts: z.number().int().nonnegative(), pairs: z.number().int().positive() }),
});
const referenceSchema = z.strictObject({
  purpose: z.literal(purpose), candidate: z.literal(candidate), candidateTree: z.literal(candidateTree),
  adrSha256: z.literal(adrSha256), lockfileSha256: z.literal(lockfileSha256),
  lexicalAtUtc: z.literal(lexicalAtUtc), lexiconRevision: z.literal(lexiconRevision),
  studyId: id, inputs: z.array(z.unknown()).min(1).max(200), labels: z.unknown(),
  lexicon: z.array(role).max(5000), syntheticTranscriptIds: z.array(id).min(1).max(200),
  auditPlan: auditPlanSchema,
});
const authorReceiptSchema = z.strictObject({
  purpose: z.literal(purpose), candidate: z.literal(candidate), candidateTree: z.literal(candidateTree),
  studyId: id, referenceSha256: digest, wrapperSha256: digest,
});

function git(...args: string[]) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

function inventory(sha: string) {
  return execFileSync("git", ["ls-tree", "-r", "-z", "--full-tree", sha], { maxBuffer: 32 * 1024 * 1024 })
    .toString("utf8").split("\0").filter(Boolean);
}

function entryPath(entry: string) {
  return entry.slice(entry.indexOf("\t") + 1);
}

function verifyFrozenTree(head: string) {
  assert.equal(git("rev-parse", candidate + "^{tree}"), candidateTree);
  git("merge-base", "--is-ancestor", candidate, head);
  const base = inventory(candidate), actual = inventory(head);
  assert(!base.some(entry => paths.includes(entryPath(entry))));
  const added = actual.filter(entry => paths.includes(entryPath(entry)));
  assert.deepEqual(added.map(entryPath).sort(), paths);
  assert(added.every(entry => entry.startsWith("100644 blob ")));
  assert.deepEqual(actual.filter(entry => !paths.includes(entryPath(entry))), base);
  // Git identity alone does not prove worktree bytes.
  git("diff", "--quiet", "HEAD", "--");
  assert.equal(git("ls-files", "--others", "--exclude-standard", "-z"), "");
}

function readCommittedFile(checkout: string, name: string, head: string) {
  const file = path.join(checkout, name);
  const stat = fs.lstatSync(file);
  assert(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 8 * 1024 * 1024);
  const bytes = fs.readFileSync(file);
  assert.equal(git("hash-object", file), git("rev-parse", head + ":" + name));
  return bytes;
}

// This checks inventory only; the existing preflight remains the sole reference schema validator.
function checkAuditInventory(reference: z.infer<typeof referenceSchema>) {
  const inputs = z.array(z.object({ id, semanticGroup: id, text: z.string() })).parse(reference.inputs);
  for (const { text } of inputs) assert.equal(Buffer.from(text, "utf8").toString("utf8"), text);
  const labels = z.object({
    rows: z.array(z.object({ id, facts: z.array(z.object({ id: z.string(), kind: z.string() })) })),
    pairs: z.array(z.object({ id, relation: z.enum(["preserve", "change"]) })),
  }).parse(reference.labels);
  const plan = reference.auditPlan, ids = inputs.map(input => input.id);
  assert.deepEqual(plan.cases.map(row => row.id), ids);
  assert.deepEqual(labels.rows.map(row => row.id), ids);
  assert.deepEqual(plan.pairs.map(row => row.id), labels.pairs.map(row => row.id));
  let material = 0, auxiliary = 0;
  for (const [i, row] of labels.rows.entries()) {
    const facts = plan.cases[i].facts;
    assert.deepEqual(facts.map(fact => fact.id), row.facts.map(fact => fact.id));
    for (const [j, fact] of facts.entries()) {
      if (!["context", "connector", "discourse", "operation"].includes(row.facts[j].kind))
        assert.equal(fact.materiality, "material");
      if (fact.materiality === "material") material++;
      else auxiliary++;
    }
  }
  for (const [i, pair] of plan.pairs.entries())
    assert.equal(pair.dimension === "preserve" ? "preserve" : "change", labels.pairs[i].relation);
  assert.deepEqual(plan.denominators, { cases: ids.length, families: new Set(inputs.map(input => input.semanticGroup)).size,
    facts: material + auxiliary, materialFacts: material, auxiliaryFacts: auxiliary, pairs: labels.pairs.length });
}

function prepare(checkout: string, head: string) {
  verifyFrozenTree(head);
  assert.equal(hash(readCommittedFile(checkout, "docs/design-docs/adr-food-intelligence-resolver-v2.md", head)), adrSha256);
  assert.equal(hash(readCommittedFile(checkout, "pnpm-lock.yaml", head)), lockfileSha256);
  const wrapper = readCommittedFile(checkout, prefix + "test.ts", head);
  const referenceBytes = readCommittedFile(checkout, prefix + "reference.json", head);
  const authorBytes = readCommittedFile(checkout, prefix + "receipt.json", head);
  const reference = referenceSchema.parse(decode(referenceBytes));
  const author = authorReceiptSchema.parse(decode(authorBytes));
  assert.equal(author.studyId, reference.studyId);
  assert.equal(author.referenceSha256, hash(referenceBytes));
  assert.equal(author.wrapperSha256, hash(wrapper));
  const roles: producer.GovernedLexiconEntry[] = reference.lexicon.map(row => ({
    ...row, validFrom: row.validFrom === null ? null : new Date(row.validFrom),
    validTo: row.validTo === null ? null : new Date(row.validTo),
  }));
  const inputs = json(reference.inputs), labels = json(reference.labels), lexiconSnapshot = json(roles);
  const manifest = json({ profile: G.genericReferenceProfileR4, schemaVersion: 1,
    studyId: reference.studyId, parserSha: head, comparatorSha: head, adrSha256, lockfileSha256,
    lexiconRevision, lexicalAtUtc, lexiconSha256: hash(lexiconSnapshot), inputsSha256: hash(inputs),
    labelsSha256: hash(labels), caseCount: reference.inputs.length, syntheticTranscriptIds: reference.syntheticTranscriptIds });
  const pins = { manifest, inputs, lexiconSnapshot, pinnedManifestSha256: hash(manifest),
    parserCheckoutSha: head, comparatorCheckoutSha: head, adrSha256, lockfileSha256, expectedLexicalAtUtc: lexicalAtUtc };
  const projection = G.prepareGenericReferenceInputsR4(pins);
  const preflight = G.preflightGenericReferenceR4({ ...pins, labels });
  assert.equal(preflight.caseCount, reference.inputs.length);
  checkAuditInventory(reference);
  const selected = projection.inputs.filter(input => input.modality === "audio_transcript").map(input => input.id).sort();
  assert.deepEqual([...reference.syntheticTranscriptIds].sort(), selected);
  return { referenceBytes, authorBytes, reference, roles, inputs, labels, lexiconSnapshot, manifest,
    pins, projection, preflight, wrapperSha256: hash(wrapper) };
}

async function capture(
  projection: ReturnType<typeof G.prepareGenericReferenceInputsR4>,
  roles: readonly producer.GovernedLexiconEntry[], snapshotDigest: string,
) {
  const rows: { id: string; result?: unknown; status?: "NOT_MEASURED_TECHNICAL_FAILURE" }[] = [];
  for (const { id: caseId, ...input } of projection.inputs) {
    try {
      const request = { ...input, ownerUserId: null, locale: "pt-BR" as const,
        lexiconRevision, now: new Date(lexicalAtUtc) };
      const reader = producer.createPinnedLinguisticReader(roles, { ownerUserId: null, revision: lexiconRevision, lexicalAtUtc });
      const context: producer.SyntheticR4TranscriptContext | undefined = projection.syntheticTranscriptIds?.includes(caseId) ?
        Object.freeze({ sourceRef: input.sourceRef, rawText: input.rawText, modality: "audio_transcript",
          ownerUserId: null, lexiconRevision, lexicalAtUtc, transcriptionConfidence: undefined,
          reader, lexiconSnapshotDigest: snapshotDigest }) : undefined;
      const result = context ?
        await producer.diagnoseFoodMaterialClarificationEvidence(request, reader,
          undefined, undefined, producer.TERMINAL_MATERIAL_CLAUSE_COMPOSITION, context) :
        await producer.diagnoseFoodMaterialClarificationEvidence(request, reader,
          undefined, undefined, producer.TERMINAL_MATERIAL_CLAUSE_COMPOSITION);
      rows.push({ id: caseId, result });
    } catch {
      rows.push({ id: caseId, status: "NOT_MEASURED_TECHNICAL_FAILURE" });
    }
  }
  return rows;
}

const repository = "crgasparoto-br/controle_calorias";
const openedEventSchema = z.object({
  action: z.literal("opened"), number: z.number().int().positive(),
  repository: z.object({ full_name: z.literal(repository) }),
  pull_request: z.object({ number: z.number().int().positive(),
    head: z.object({ sha: z.string(), ref: z.string(), repo: z.object({ full_name: z.literal(repository) }) }),
    base: z.object({ sha: z.literal(candidate), ref: z.literal("develop"),
      repo: z.object({ full_name: z.literal(repository) }) }),
  }),
});

function openedEvent() {
  if (!process.env.C3_EVIDENCE_OUTPUT_DIR || process.env.GITHUB_EVENT_NAME !== "pull_request") return undefined;
  const eventPath = process.env.GITHUB_EVENT_PATH;
  assert(eventPath);
  const bytes = fs.readFileSync(eventPath);
  const event = decode(bytes);
  // Only the initial natural opened event may capture. Other events expressly skip.
  if (z.object({ action: z.string() }).parse(event).action !== "opened") return undefined;
  return { event: openedEventSchema.parse(event), eventSha256: hash(bytes) };
}

async function transport(parent: string, opened: NonNullable<ReturnType<typeof openedEvent>>) {
  const checkout = git("rev-parse", "--show-toplevel"), head = git("rev-parse", "HEAD");
  const tree = git("rev-parse", "HEAD^{tree}");
  const identity = { purpose, candidate, candidateTree, head, tree, adrSha256, lockfileSha256,
    githubRunId: process.env.GITHUB_RUN_ID, githubRunAttempt: process.env.GITHUB_RUN_ATTEMPT,
    githubJob: process.env.GITHUB_JOB, verifiedHead: process.env.VERIFICATION_HEAD_SHA,
    prNumber: process.env.C3_PR_NUMBER, node: process.version, githubEventName: "pull_request",
    action: opened.event.action, eventSha256: opened.eventSha256, headRef: opened.event.pull_request.head.ref,
    baseRef: opened.event.pull_request.base.ref, baseSha: opened.event.pull_request.base.sha };
  for (const value of [identity.githubRunId, identity.githubRunAttempt, identity.prNumber])
    assert(value && /^[1-9][0-9]*$/u.test(value));
  assert.equal(identity.githubRunAttempt, "1");
  assert.equal(process.env.GITHUB_REPOSITORY, repository);
  assert.equal(opened.event.number, opened.event.pull_request.number);
  assert.equal(identity.prNumber, String(opened.event.number));
  assert.equal(opened.event.pull_request.head.sha, head);
  assert(identity.githubJob);
  assert.equal(identity.verifiedHead, head);
  const prepared = prepare(checkout, head); // Invalid source/reference: throw before any capture.
  fs.mkdirSync(parent, { recursive: true });
  const out = path.join(parent, "c1b-1341-independent-r4");
  fs.mkdirSync(out); // No recapture into an existing destination.
  const files: { name: string; bytes: number; sha256: string }[] = [];
  const save = (name: string, bytes: Buffer) => {
    const file = path.join(out, name);
    fs.writeFileSync(file, bytes, { flag: "wx" });
    assert.equal(hash(fs.readFileSync(file)), hash(bytes));
    files.push({ name, bytes: bytes.length, sha256: hash(bytes) });
  };
  save("reference.json", prepared.referenceBytes);
  save("author-receipt.json", prepared.authorBytes);
  save("inputs.json", prepared.inputs);
  save("labels.json", prepared.labels);
  save("lexicon.json", prepared.lexiconSnapshot);
  save("manifest.json", prepared.manifest);
  save("preflight.json", json(prepared.preflight));
  save("projection.json", json(prepared.projection));
  save("identity.json", json({ ...identity, wrapperSha256: prepared.wrapperSha256,
    referenceSha256: hash(prepared.referenceBytes), authorReceiptSha256: hash(prepared.authorBytes) }));
  const runId = hash(json(identity)).slice(0, 32), startedAt = new Date().toISOString();
  const rows = await capture(prepared.projection, prepared.roles, hash(prepared.lexiconSnapshot));
  assert.deepEqual(rows.map(row => row.id), prepared.projection.inputs.map(row => row.id));
  const outputs = json(rows), receipt = json({ profile: G.genericReferenceProfileR4, schemaVersion: 1,
    studyId: prepared.reference.studyId, runId, parserSha: head, manifestSha256: hash(prepared.manifest),
    outputsSha256: hash(outputs), lexicalAtUtc });
  save("outputs.json", outputs);
  save("receipt.json", receipt);
  save("capture-completion.json", json({ identity, runId, startedAt, completedAt: new Date().toISOString(),
    count: rows.length, outputsSha256: hash(outputs), receiptSha256: hash(receipt) }));
  // All outputs and receipt are sealed before labels enter comparison.
  let report: unknown;
  try {
    report = G.compareGenericReferenceR4({ ...prepared.pins, outputs, receipt, pinnedReceiptSha256: hash(receipt),
      expectedRunId: runId, readLabels: () => prepared.labels });
  } catch {
    // An adverse or malformed capture stays complete as an artifact; it is not a semantic pass.
    report = { status: "NOT_MEASURED_TECHNICAL_FAILURE", comparison: "COMPARISON_FAILED",
      caseCount: prepared.preflight.caseCount, pairCount: prepared.preflight.pairCount,
      materialPairCount: prepared.preflight.materialPairCount ?? 0,
      expected: Object.values(prepared.preflight.counts).reduce((sum, count) => sum + count, 0),
      outputsSha256: hash(outputs), receiptSha256: hash(receipt), authority: "NO_SEMANTIC_APPROVAL" };
  }
  save("report.json", json(report));
  assert.equal(git("rev-parse", "HEAD"), head);
  verifyFrozenTree(head);
  save("inventory.json", json({ identity, files, authority: "INDEPENDENT_REVIEW_REQUIRED" }));
}

const opened = openedEvent();
it.skipIf(!opened)("transports one frozen public independent R4 reference, without granting semantic approval", async () => {
  assert(opened && process.env.C3_EVIDENCE_OUTPUT_DIR);
  await transport(process.env.C3_EVIDENCE_OUTPUT_DIR, opened);
}, 120_000);
