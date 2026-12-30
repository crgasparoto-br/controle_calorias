import { describe, it } from "vitest";
import assert from "node:assert/strict";
import {
  parseFoodObservation, parseFoodMaterialObservationBatch,
  parseFoodMaterialClarificationObservationBatch, parseFoodMultisourceMaterialObservationBatch,
  parseFoodResolutionDecision, foodMaterialResolutionDecisionSchema, type FoodMultisourceMaterialObservation, type FoodMaterialSourceContext,
  type FoodOperationEnvelope, type FoodAnchor, type FoodResolutionDecision, type FoodObservation,
} from "./schemas";
import { comprehendFoodLanguage, diagnoseFoodMaterialClarificationEvidence } from "./linguisticComprehension";
import { resolveFoodObservation, resolveFoodObservations, type MaterialBatchOptions } from "./resolver";
import type { FoodKnowledgeLocalResult, FoodKnowledgeStore } from "./knowledgeRead";

type Row = FoodMultisourceMaterialObservation;
const parsed = (rows: unknown, sources: unknown) =>
  parseFoodMultisourceMaterialObservationBatch(rows, sources);
const assertAccepted = (rows: unknown, sources: unknown) => {
  const checked = parsed(rows, sources);
  assert.equal(checked.ok, true, JSON.stringify(checked));
  assert(checked.ok);
  return checked.value;
};
const reject = (rows: unknown, sources: unknown) => assert.equal(parsed(rows, sources).ok, false);
const env: FoodOperationEnvelope = {
  schemaVersion: 2, traceId: "public-trace", idempotencyKey: "public-key",
  ownerUserId: 7, conversationRef: "conversation:synthetic", turnRef: "turn:synthetic",
  effectiveTimeZone: "America/Sao_Paulo", mealOperation: null,
  contextSources: {
    previousMessage: { status: "absent", reason: "no_previous_turn", sourceRef: null },
    preferences: { status: "available", reason: null, sourceRef: "preferences:owner-7" },
    recentHistory: { status: "unavailable", reason: "store_unavailable", sourceRef: null },
  },
  revisions: { code: "public", knowledge: "kb", lexicon: "lex", policy: "policy", resolver: "c2" },
};
const rect = { x: 0, y: 0, width: 0.5, height: 0.5 };
const photoScope = { sourceRef: "photo", span: null, region: rect };
const source = (sourceRef: string, rawText: string, origin: "text" | "transcription" = "text") =>
  ({ sourceRef, origin, status: "available" as const, rawText });
const vision = { sourceRef: "photo", origin: "vision" as const, status: "available" as const, rawText: null };
const ocr = (rawText: string) =>
  ({ sourceRef: "ocr", origin: "ocr" as const, status: "available" as const, rawText, mediaSourceRef: "photo", region: rect });
function textAnchor(ref: string, raw: string, literal = raw, region: FoodAnchor["region"] = null): FoodAnchor {
  const start = raw.indexOf(literal);
  assert(start >= 0);
  return { sourceRef: ref, span: { start, end: start + literal.length }, region };
}
const contexts = (sources: FoodMaterialSourceContext["sources"],
  associations: FoodMaterialSourceContext["associations"] = [],
  independence: FoodMaterialSourceContext["independence"] = []): FoodMaterialSourceContext =>
  ({ ownerUserId: env.ownerUserId, traceId: env.traceId, sources, associations, independence });
function row(id: string, raw: string | null, primary: FoodAnchor, name: string | null, modality: Row["modality"] = "text"): Row {
  return {
    schemaVersion: 5, observationId: id, modality, rawInput: raw, normalizedInput: null,
    locale: { requested: null, effective: "pt-BR", status: "defaulted" }, surfaceSpan: primary,
    sourceScopes: [primary], associationId: null,
    identityHints: { foodName: name, brand: null, variant: null, preparation: [], qualifiers: [], barcode: null },
    quantityHints: { value: null, unit: null, servingText: null, visiblePackageQuantity: null, visiblePackageUnit: null },
    evidence: [], normalizationPath: [], alternatives: [], materialClaims: [], clarificationEvidence: null,
    unresolvedReason: name === null ? "unknown_surface" : null, lexiconRevision: "lex", interpreterVersion: null,
  };
}
function evidence(observation: Row, field: string, value: string | number, anchor: FoodAnchor,
  origin: Row["evidence"][number]["origin"], unit: string | null = null, ingredientEvidenceId?: string) {
  const id = observation.observationId + ":" + observation.evidence.length;
  observation.evidence.push({ evidenceId: id, field, origin, value, unit, verified: false,
    confidence: null, sourceId: null, anchor,
    ...(ingredientEvidenceId === undefined ? {} : { ingredientEvidenceId }) });
  return id;
}
function named(ref: string, name: string, origin: "text" | "transcription" = "text", quantity: number | null = null) {
  const raw = quantity === null ? name : quantity + " g de " + name;
  const a = row(ref, raw, textAnchor(ref, raw), name, origin === "text" ? "text" : "audio_transcript");
  evidence(a, "identity.foodName", name, textAnchor(ref, raw, name), origin);
  if (quantity !== null) {
    a.quantityHints.value = quantity; a.quantityHints.unit = "g";
    evidence(a, "quantity.value", quantity, textAnchor(ref, raw, quantity + " g"), origin, "g");
  }
  return a;
}
function addIngredient(owner: Row, ref: string, raw: string, ingredient: string, value: number,
  origin: Row["evidence"][number]["origin"], region: FoodAnchor["region"] = null) {
  const ingredientEvidenceId = evidence(owner, "material.ingredient", ingredient,
    textAnchor(ref, raw, ingredient, region), origin);
  const amountEvidenceId = evidence(owner, "material.amount", value,
    textAnchor(ref, raw, value + " g", region), origin, "g", ingredientEvidenceId);
  owner.materialClaims.push({
    claimId: owner.observationId + ":ingredient",
    kind: "ingredient", binding: { status: "bound", ownerObservationId: owner.observationId },
    ingredient: { name: ingredient, evidenceId: ingredientEvidenceId },
    amount: { value, unit: "g", evidenceId: amountEvidenceId },
  });
}
function pending(ref: string, candidates: string[] = []) {
  const raw = "mais 2 g";
  const a = row(ref, raw, textAnchor(ref, raw), null, "audio_transcript");
  a.materialClaims.push({
    claimId: ref + ":increment", kind: "increment", ingredient: null, target: null,
    binding: { status: "unresolved", reason: candidates.length > 0 ? "owner_ambiguous" : "owner_unknown",
      candidateObservationIds: candidates },
    operatorEvidenceId: evidence(a, "material.increment", "mais", textAnchor(ref, raw, "mais"), "transcription"),
    unresolvedAmount: { value: 2, unit: "g",
      evidenceId: evidence(a, "material.amount", 2, textAnchor(ref, raw, "2 g"), "transcription", "g") },
  });
  return a;
}
function store(local: FoodKnowledgeLocalResult = { kind: "miss", reason: "not_found" }) {
  const calls: string[] = [];
  const db: FoodKnowledgeStore = {
    async readLocal(req) { calls.push("local:" + req.normalizedName); return local; },
    async readPendingEvidence(req) { calls.push("pending:" + req.normalizedName); return null; },
    async stagePendingEvidence() { calls.push("write"); throw new Error("forbidden"); },
  };
  return { db, calls };
}
const resolveMultisourceMaterialObservations = (
  observations: unknown, sourceContext: unknown, envelope: unknown, authenticatedOwnerUserId: number,
  db: FoodKnowledgeStore, options: Omit<MaterialBatchOptions, "materialContractVersion">,
) => resolveFoodObservations(observations, { sourceContext, envelope, authenticatedOwnerUserId }, db,
  { ...options, materialContractVersion: 5 });
const scalarAuthority = { now: new Date("2026-12-29T00:00:00Z"), lexicon: { load: async () => [] } };
async function canonicalRows(ref: string, rawText: string, origin: "text" | "transcription" = "text"): Promise<Row[]> {
  const result = await diagnoseFoodMaterialClarificationEvidence({
    rawText, sourceRef: ref, modality: origin === "text" ? "text" : "audio_transcript",
    ownerUserId: env.ownerUserId, lexiconRevision: env.revisions.lexicon, now: scalarAuthority.now,
  }, scalarAuthority.lexicon);
  assert(result.ok || result.reason === "unproven-material");
  const observations = result.ok ? result.observations : [...result.observations,
    ...result.affected.map(item => { assert(item.pendingObservation); return item.pendingObservation; })];
  return observations.map(item => ({ ...item, schemaVersion: 5,
    sourceScopes: [item.surfaceSpan], associationId: null }));
}
const resolve = (rows: Row[], sources: FoodMaterialSourceContext, db: FoodKnowledgeStore,
  skip = true, externalLookup?: Parameters<typeof resolveMultisourceMaterialObservations>[5]["externalLookup"]) =>
  resolveMultisourceMaterialObservations(rows, sources, env, 7, db, { skipCommercialNutritionSearch: skip, externalLookup, scalarAuthority });

describe("#1298/#1308 canonical R5 inactive material preparation", () => {
  it("preserves the actual R4 producer's textual material and keeps readers strict", async () => {
    const rawText = "café com 2 g de açúcar; 30 g de mortadela";
    const actual = await diagnoseFoodMaterialClarificationEvidence({
      rawText, sourceRef: "actual", modality: "text", ownerUserId: 7, lexiconRevision: "lex",
      now: new Date("2026-12-29T00:00:00Z"),
    }, { load: async () => [] });
    assert(actual.ok);
    const original = structuredClone(actual.observations);
    assert(parseFoodMaterialClarificationObservationBatch(original).ok);
    // Independent source context is supplied, not fabricated from a decision.
    // The adaptation here is a test fixture, not an activated R5 producer.
    const rows: Row[] = original.map(item => ({ ...item, schemaVersion: 5,
      sourceScopes: [item.surfaceSpan], associationId: null }));
    const sources = contexts([source("actual", rawText)]);
    assert.deepEqual(assertAccepted(rows, sources).map(item => item.materialClaims), original.map(item => item.materialClaims));
    assert.deepEqual(assertAccepted(rows, sources).map(item => item.evidence), original.map(item => item.evidence));
    assert.equal(parseFoodObservation(rows[0]).ok, false);
    assert.equal(parseFoodMaterialObservationBatch(rows).ok, false);
    assert.equal(parseFoodMaterialClarificationObservationBatch(rows).ok, false);
    reject([rows[0], original[1]], sources);
    const state = store();
    const result = await resolve(rows, sources, state.db);
    assert.equal(result[0].materialState, "held");
    assert.deepEqual(result[0].materialObservation, assertAccepted(rows, sources)[0]);
    assert.equal(result[0].nextAction, "clarify");
    assert.equal(result[0].nutrition.consumed, null);
    assert.equal(result[1].materialState, "independent");
    assert.deepEqual(state.calls, ["local:mortadela", "pending:mortadela"]);
    assert.equal(parseFoodResolutionDecision(result[1]).ok, false);
    assert.deepEqual(result[1].contextSources, env.contextSources);
    assert.equal(result[0].sourceContextDigest, result[1].sourceContextDigest);
    assert.deepEqual(actual.observations, original);
  });

  it("retains a cross-source ingredient link only with the exact adapter association", async () => {
    const owner = named("caption", "café");
    owner.modality = "multimodal";
    const raw = "2 g de açúcar";
    const linked = textAnchor("ocr", raw, raw, rect);
    owner.sourceScopes.push(linked);
    owner.associationId = "subject-1";
    addIngredient(owner, "ocr", raw, "açúcar", 2, "ocr", rect);
    const sources = contexts([source("caption", "café"), vision, ocr(raw)], [
      { associationId: "subject-1", scopes: owner.sourceScopes },
    ]);
    const expected = assertAccepted([owner], sources);
    const state = store();
    const [decision] = await resolve([owner], sources, state.db);
    assert.deepEqual(decision.materialObservation, expected[0]);
    assert.equal(decision.status, "unknown");
    assert.equal(decision.quantity.value, null);
    assert.deepEqual(state.calls, []);
    reject([owner], { ...sources, associations: [] });
    reject([owner], { ...sources, associations: [{ associationId: "subject-1", scopes: [
      owner.sourceScopes[0], { ...linked, span: { start: 0, end: 3 } },
    ] }] });
    const changed = structuredClone(owner);
    changed.evidence[1].anchor.sourceRef = "caption";
    reject([changed], sources);
  });

  it("does not conflate equal UTF-16 ranges in distinct sources; owner identity is by occurrence", () => {
    const first = named("left", "café");
    first.rawInput = "café com 2 g açúcar";
    first.surfaceSpan = textAnchor("left", first.rawInput);
    first.sourceScopes = [first.surfaceSpan];
    const second = named("right", "chá", "transcription");
    second.rawInput = "chá com 2 g açúcar";
    second.surfaceSpan = textAnchor("right", second.rawInput);
    second.sourceScopes = [second.surfaceSpan];
    addIngredient(first, "left", first.rawInput, "açúcar", 2, "text");
    addIngredient(second, "right", second.rawInput, "açúcar", 2, "transcription");
    const sources = contexts([source("left", first.rawInput), source("right", second.rawInput, "transcription")]);
    assert.equal(assertAccepted([first, second], sources).length, 2);
    const swapped = structuredClone(second);
    swapped.materialClaims[0].binding = { status: "bound", ownerObservationId: "left" };
    reject([first, swapped], sources);
  });

  it("fails closed for invalid source, surrogate boundary, and unsupported self-declared authority", () => {
    const a = row("surrogate", "☕😀café", textAnchor("s", "☕😀café"), "café");
    evidence(a, "identity.foodName", "café", textAnchor("s", a.rawInput!, "café"), "text");
    const sources = contexts([source("s", a.rawInput!)]);
    assertAccepted([a], sources);
    const invalid = structuredClone(a);
    invalid.surfaceSpan.span!.start = 2;
    invalid.sourceScopes[0].span!.start = 2; // splits the surrogate pair
    reject([invalid], sources);
    const authority = structuredClone(a);
    authority.evidence[0].origin = "memory";
    reject([authority], sources);
    const verified = structuredClone(a);
    verified.evidence[0].verified = true;
    reject([verified], sources);
    reject([a], contexts([source("s", "different")]));
    reject([a], contexts([source("s", a.rawInput!), source("s", a.rawInput!)]));
    reject([a], contexts([source("s", a.rawInput!), source("unseen", "other")]));
    const badName = structuredClone(a);
    badName.identityHints.foodName = "pudim";
    reject([badName], sources);
  });

  it("preserves visual count and OCR package measure but does not treat either as consumed nutrition", async () => {
    const p = row("observed", null, photoScope, "banana", "image");
    evidence(p, "identity.foodName", "banana", photoScope, "vision");
    p.quantityHints.value = 2; p.quantityHints.unit = "un";
    evidence(p, "quantity.value", 2, photoScope, "vision", "un");
    const raw = "Peso 200 g";
    const linked = textAnchor("ocr", raw, raw, rect);
    p.sourceScopes.push(linked); p.associationId = "package";
    p.quantityHints.visiblePackageQuantity = 200;
    p.quantityHints.visiblePackageUnit = "g";
    evidence(p, "quantity.visiblePackageQuantity", 200, textAnchor("ocr", raw, "200", rect), "ocr", "g");
    evidence(p, "quantity.visiblePackageUnit", "g", textAnchor("ocr", raw, "g", rect), "ocr");
    const sources = contexts([vision, ocr(raw)], [{ associationId: "package", scopes: p.sourceScopes }]);
    assertAccepted([p], sources);
    const state = store();
    const [decision] = await resolve([p], sources, state.db);
    assert.deepEqual(decision.materialObservation.quantityHints, p.quantityHints);
    assert.equal(decision.materialState, "held");
    assert.equal(decision.quantity.value, null);
    assert.deepEqual(state.calls, []);
    const fabricatedGrams = structuredClone(p);
    fabricatedGrams.quantityHints.unit = "g";
    fabricatedGrams.evidence[1].unit = "g";
    reject([fabricatedGrams], sources);
    reject([p], contexts([ocr(raw)], [{ associationId: "package", scopes: p.sourceScopes }]));
  });

  it("retains a reported visual ingredient with region, never invents visual mass or negation", () => {
    const p = row("image-item", null, photoScope, "salada", "image");
    evidence(p, "identity.foodName", "salada", photoScope, "vision");
    const ingredientRegion = { sourceRef: "photo", span: null, region: { x: 0.1, y: 0.1, width: 0.1, height: 0.1 } };
    const ingredientEvidenceId = evidence(p, "material.ingredient", "tomate", ingredientRegion, "vision");
    p.materialClaims.push({ claimId: "visible-ingredient", kind: "ingredient",
      binding: { status: "bound", ownerObservationId: p.observationId },
      ingredient: { name: "tomate", evidenceId: ingredientEvidenceId }, amount: null });
    assertAccepted([p], contexts([vision]));
    const amount = structuredClone(p);
    const claim = amount.materialClaims[0];
    assert(claim.kind === "ingredient");
    claim.amount = { value: 10, unit: "g", evidenceId: evidence(amount, "material.amount", 10, ingredientRegion,
      "vision", "g", ingredientEvidenceId) };
    reject([amount], contexts([vision]));
  });

  it("holds all unknown affected owners unless explicitly independent; a sibling uses the actual C2", async () => {
    const [a] = await canonicalRows("a", "30 g de café");
    const [b] = await canonicalRows("b", "50 g de pudim");
    const [c] = await canonicalRows("c", "30 g de mortadela");
    const [p] = await canonicalRows("pending", "mais 2 g", "transcription");
    const ss = [source("a", a.rawInput!), source("b", b.rawInput!), source("c", c.rawInput!),
      source("pending", p.rawInput!, "transcription")];
    const state = store();
    const noProof = await resolve([a, b, c, p], contexts(ss), state.db);
    assert(noProof.every(item => item.materialState === "held"));
    assert.deepEqual(state.calls, []);
    const independent = contexts(ss, [], [{ claimId: p.materialClaims[0].claimId, observationId: c.observationId, scope: c.surfaceSpan }]);
    const match = {
      kind: "match", matchingEvidence: "exact_variant", foodId: 101, variantId: 102, profileId: 103,
      variantName: "Mortadela", sourceId: 104, sourceVersion: "source-1",
      sourceReference: "https://example.org/mortadela",
      nutrition: { caloriesKcal: 270, proteinG: 12, carbG: 3, fatG: 23, basisQuantity: 100, basisUnit: "g" },
      governanceStatus: "verified", portions: [],
    } as const;
    const actual = store(match);
    const result = await resolve([a, b, c, p], independent, actual.db);
    assert.deepEqual(result.map(item => item.materialState), ["held", "held", "independent", "held"]);
    assert.deepEqual(actual.calls, ["local:mortadela"]);
    assert.equal(result[2].status, "resolved");
    assert.equal(result[2].nutrition.consumed?.calories, 81);
    assert.equal(result[0].nutrition.consumed, null);
    assert.deepEqual(result[3].materialObservation.materialClaims, p.materialClaims);
    // The legacy call is a separate reference with the SAME independently
    // declared scalar information, not the input used by the R5 consumer.
    const { sourceScopes, associationId, materialClaims, clarificationEvidence, schemaVersion, ...scalar } = c;
    const legacyInput: FoodObservation = { ...scalar, schemaVersion: 2 };
    const legacy: FoodResolutionDecision = await resolveFoodObservation(legacyInput, {
      traceId: env.traceId, userId: env.ownerUserId, knowledgeRevision: env.revisions.knowledge,
      policyVersion: env.revisions.policy, resolverVersion: env.revisions.resolver,
    }, store(match).db);
    const { materialObservation, materialState, sourceContextDigest, contextSources, operationContextDigest, scalarProof,
      schemaVersion: version, ...common } = result[2];
    assert.deepEqual({ ...common, schemaVersion: 2 }, { ...legacy, schemaVersion: 2 });
    const invalid = structuredClone(independent);
    invalid.independence[0].scope.sourceRef = "a";
    reject([a, b, c, p], invalid);
  });

  it("preserves explicit cross-source alternatives and rejects contradictory independence", async () => {
    const a = named("a", "café");
    const b = named("b", "chá", "transcription");
    const p = pending("p", ["a", "b"]);
    const ss = [source("a", a.rawInput!), source("b", b.rawInput!, "transcription"), source("p", p.rawInput!, "transcription")];
    const ctx = contexts(ss);
    assertAccepted([a, b, p], ctx);
    assert.deepEqual((await resolve([a, b, p], ctx, store().db))[2].materialObservation.materialClaims, p.materialClaims);
    reject([a, b, p], contexts(ss, [], [
      { claimId: p.materialClaims[0].claimId, observationId: "a", scope: a.surfaceSpan },
    ]));
    const oneCandidate = structuredClone(p);
    const claim = oneCandidate.materialClaims[0];
    assert(claim.binding.status === "unresolved");
    claim.binding.candidateObservationIds = ["a"];
    reject([a, b, oneCandidate], ctx);
  });

  it("does not invent a source from absent transcript or image, and fails before governed reads", async () => {
    const a = row("missing", null, { sourceRef: "missing", span: null, region: null }, null, "audio_transcript");
    const ctx = contexts([{ sourceRef: "missing", origin: "transcription", status: "unavailable", rawText: null }]);
    const state = store();
    assertAccepted([a], ctx);
    const [result] = await resolve([a], ctx, state.db);
    assert.equal(result.materialState, "held");
    assert.equal(result.nextAction, "clarify");
    assert.deepEqual(result.reasonCodes, ["context_unavailable"]);
    assert.deepEqual(state.calls, []);
    reject([{ ...a, identityHints: { ...a.identityHints, foodName: "banana" } }], ctx);
  });

  it("checks authenticated owner and envelope revisions before any store callback", async () => {
    const a = named("a", "pudim");
    const ctx = contexts([source("a", a.rawInput!)]);
    const state = store();
    await assert.rejects(() => resolveMultisourceMaterialObservations([a], ctx, env, 8, state.db,
      { skipCommercialNutritionSearch: true }));
    await assert.rejects(() => resolveMultisourceMaterialObservations([a], ctx,
      { ...env, revisions: { ...env.revisions, lexicon: "wrong" } }, 7, state.db,
      { skipCommercialNutritionSearch: true }));
    await assert.rejects(() => resolveMultisourceMaterialObservations([a], { ...ctx, ownerUserId: 8 }, env, 7, state.db,
      { skipCommercialNutritionSearch: true }));
    await assert.rejects(() => resolveMultisourceMaterialObservations([a], { ...ctx, traceId: "other" }, env, 7, state.db,
      { skipCommercialNutritionSearch: true }));
    assert.deepEqual(state.calls, []);
  });

  it("rejects attempts to turn a held observation into a scalar decision or manufacture proof", async () => {
    const a = pending("pending");
    const ctx = contexts([source("pending", a.rawInput!, "transcription")]);
    const [held] = await resolve([a], ctx, store().db);
    assert(foodMaterialResolutionDecisionSchema.safeParse(held).success);
    for (const changed of [
      { ...held, materialState: "independent" },
      { ...held, revision: 2 }, { ...held, ownerUserId: null },
      { ...held, observationIds: ["different"] },
      { ...held, quantity: { ...held.quantity, unit: "g" } },
      { ...held, identity: { ...held.identity, brand: "invented" } },
    ]) assert(!foodMaterialResolutionDecisionSchema.safeParse(changed).success);
    const bad = structuredClone(a);
    const claim = bad.materialClaims[0];
    assert(claim.kind === "increment" && claim.unresolvedAmount);
    claim.unresolvedAmount.value = 7;
    reject([bad], ctx);
  });

  it("holds a coherent fabricated quantity and an ingredient relabelled as the whole owner", async () => {
    const originals = await diagnoseFoodMaterialClarificationEvidence({
      rawText: "30 g de mortadela", sourceRef: "quantity", modality: "text",
      ownerUserId: 7, lexiconRevision: "lex", now: new Date("2026-12-29T00:00:00Z"),
    }, { load: async () => [] });
    assert(originals.ok);
    const a: Row = { ...originals.observations[0], schemaVersion: 5,
      sourceScopes: [originals.observations[0].surfaceSpan], associationId: null };
    const sources = contexts([source("quantity", a.rawInput!)]);
    a.quantityHints.value = 300;
    a.evidence.find(item => item.field === "quantity.value")!.value = 300;
    assertAccepted([a], sources);
    const db = store();
    assert.equal((await resolve([a], sources, db.db))[0].materialState, "held");
    assert.deepEqual(db.calls, []);
    const role = row("role", "café com 2 g de açúcar", textAnchor("role", "café com 2 g de açúcar"),
      "açúcar");
    evidence(role, "identity.foodName", "açúcar", textAnchor("role", role.rawInput!, "açúcar"), "text");
    role.quantityHints.value = 2; role.quantityHints.unit = "g";
    evidence(role, "quantity.value", 2, textAnchor("role", role.rawInput!, "2 g"), "text", "g");
    const roleContext = contexts([source("role", role.rawInput!)]);
    assertAccepted([role], roleContext);
    assert.equal((await resolve([role], roleContext, db.db))[0].materialState, "held");
    assert.deepEqual(db.calls, []);
  });

  it("holds coherent OCR package-to-consumption relabelling even when not marked as a package", async () => {
    const raw = "mortadela peso líquido 300 g";
    const p = row("ocr-role", raw, textAnchor("ocr", raw, raw, rect), "mortadela", "image");
    p.quantityHints.value = 300; p.quantityHints.unit = "g";
    evidence(p, "identity.foodName", "mortadela", textAnchor("ocr", raw, "mortadela", rect), "ocr");
    evidence(p, "quantity.value", 300, textAnchor("ocr", raw, "300 g", rect), "ocr", "g");
    const ctx = contexts([vision, ocr(raw)]);
    assertAccepted([p], ctx);
    const state = store();
    const [result] = await resolve([p], ctx, state.db);
    assert.equal(result.materialState, "held");
    assert.deepEqual(result.materialObservation, assertAccepted([p], ctx)[0]);
    assert.deepEqual(state.calls, []);
  });

  it("requires complete source proof and loads one owner/revision/time-bound lexical snapshot", async () => {
    const full = await canonicalRows("full", "30 g de mortadela; 20 g de queijo");
    const [other] = await canonicalRows("other", "50 g de pudim", "transcription");
    const ctx = contexts([source("full", full[0].rawInput!), source("other", other.rawInput!, "transcription")]);
    const state = store();
    assertAccepted([full[0], other], ctx);
    const incomplete = await resolve([full[0], other], ctx, state.db);
    assert(incomplete.every(item => item.materialState === "held" && item.scalarProof === null));
    assert.deepEqual(state.calls, []);
    const absent = await resolveMultisourceMaterialObservations([...full, other], ctx, env, 7, state.db,
      { skipCommercialNutritionSearch: true });
    assert(absent.every(item => item.materialState === "held"));
    assert.deepEqual(state.calls, []);
    let loads = 0;
    const verified = await resolveMultisourceMaterialObservations([...full, other], ctx, env, 7, state.db, {
      skipCommercialNutritionSearch: true, scalarAuthority: {
        now: scalarAuthority.now, lexicon: { async load(request) {
          loads++;
          assert.equal(request.ownerUserId, 7);
          assert.equal(request.revision, env.revisions.lexicon);
          assert.equal(request.now.toISOString(), scalarAuthority.now.toISOString());
          return [];
        } },
      },
    });
    assert.equal(loads, 1);
    assert(verified.every(item => item.materialState === "independent" && item.scalarProof?.profile === "r4-source-exact"));
    assert.equal(new Set(verified.map(item => item.scalarProof?.lexiconSnapshotDigest)).size, 1);
    const failed = store();
    const held = await resolveMultisourceMaterialObservations([...full, other], ctx, env, 7, failed.db, {
      skipCommercialNutritionSearch: true, scalarAuthority: {
        now: scalarAuthority.now, lexicon: { async load() { throw new Error("unavailable"); } },
      },
    });
    assert(held.every(item => item.materialState === "held" && item.scalarProof === null));
    assert.deepEqual(failed.calls, []);
  });

  it("cannot enter the canonical scalar owner via a forged internal material capability", async () => {
    const [a] = await canonicalRows("scope", "30 g de mortadela");
    const state = store();
    const ctx = {
      traceId: env.traceId, userId: env.ownerUserId, knowledgeRevision: env.revisions.knowledge,
      policyVersion: env.revisions.policy, resolverVersion: env.revisions.resolver,
    };
    await assert.rejects(() => resolveFoodObservation({ observation: a }, ctx, state.db));
    await assert.rejects(() => resolveFoodObservation(a as unknown as FoodObservation, ctx, state.db));
    await assert.rejects(() => resolveFoodObservations([a as unknown as FoodObservation], ctx, state.db));
    assert.deepEqual(state.calls, []);
  });

  it("pins the original commercial suppression and operation references across deferred lexical proof", async () => {
    const [a] = await canonicalRows("race", "20 g de queijo");
    const ctx = contexts([source("race", a.rawInput!)]);
    const state = store();
    const now = new Date(scalarAuthority.now);
    let release!: () => void;
    let entered!: () => void;
    const paused = new Promise<void>(done => { entered = done; });
    const resume = new Promise<void>(done => { release = done; });
    let externalCalls = 0, replacementReads = 0, replacementLexical = 0;
    const mutable: MaterialBatchOptions = {
      materialContractVersion: 5,
      skipCommercialNutritionSearch: true,
      externalLookup: async () => { externalCalls++; return null; },
      scalarAuthority: { now, lexicon: { async load() {
        entered();
        await resume;
        return [];
      } } },
    };
    const result = resolveFoodObservations([a],
      { sourceContext: ctx, envelope: env, authenticatedOwnerUserId: 7 }, state.db, mutable);
    await paused;
    mutable.skipCommercialNutritionSearch = false;
    mutable.externalLookup = async () => { externalCalls++; return null; };
    now.setTime(0);
    mutable.scalarAuthority!.lexicon.load = async () => { replacementLexical++; return []; };
    state.db.readLocal = async () => { replacementReads++; return { kind: "miss", reason: "not_found" }; };
    release();
    const [decision] = await result;
    assert.equal(decision.materialState, "independent");
    assert.equal(externalCalls, 0);
    assert.equal(replacementReads, 0);
    assert.equal(replacementLexical, 0);
    assert.deepEqual(state.calls, ["local:queijo", "pending:queijo"]);
    assert.equal(decision.scalarProof?.lexicalAtUtc, scalarAuthority.now.toISOString());
  });

  it("nonvacuous suppression at the actual V2 provisional lookup after a local miss; no write", async () => {
    const [a] = await canonicalRows("a", "20 g de queijo");
    const ctx = contexts([source("a", a.rawInput!)]);
    const blocked = store();
    let calls = 0;
    const lookup = async () => { calls++; return null; };
    await resolve([a], ctx, blocked.db, true, lookup);
    assert.equal(calls, 0);
    assert.deepEqual(blocked.calls, ["local:queijo", "pending:queijo"]);
    const allowed = store();
    await resolve([a], ctx, allowed.db, false, lookup);
    assert.equal(calls, 1);
    assert.deepEqual(allowed.calls, blocked.calls);
    // This is not legacy findCatalogFoodSemantic/H05, and does not claim
    // calibrated residual search. Positive callback is a boundary fixture.
  });
});
