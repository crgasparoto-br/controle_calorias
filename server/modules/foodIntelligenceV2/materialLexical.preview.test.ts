import { describe, it } from "vitest";
import assert from "node:assert/strict";
import {
  parseFoodObservation, parseFoodMaterialObservationBatch, parseFoodMaterialClarificationObservationBatch,
  parseFoodMultisourceMaterialObservationBatch, parseFoodLexicalMaterialObservationBatch,
  parseFoodResolutionDecision, foodMaterialResolutionDecisionSchema, foodLexicalMaterialResolutionDecisionSchema,
  type FoodOperationEnvelope, type FoodMaterialSourceContext, type FoodLexicalMaterialObservation,
} from "./schemas";
import {
  diagnoseFoodMaterialClarificationEvidence, projectFoodLexicalMaterialObservation,
  type GovernedLexiconEntry,
} from "./linguisticComprehension";
import { resolveFoodObservations } from "./resolver";
import type { FoodKnowledgeLocalResult, FoodKnowledgeStore } from "./knowledgeRead";

const now = new Date("2026-12-29T00:00:00Z");
const envelope: FoodOperationEnvelope = {
  schemaVersion: 2, traceId: "public-lexical", idempotencyKey: "public-key",
  ownerUserId: 7, conversationRef: "conversation:synthetic", turnRef: "turn:synthetic",
  effectiveTimeZone: "America/Sao_Paulo", mealOperation: null,
  contextSources: {
    previousMessage: { status: "absent", reason: "no_previous_turn", sourceRef: null },
    preferences: { status: "available", reason: null, sourceRef: "preferences:owner-7" },
    recentHistory: { status: "unavailable", reason: "store_unavailable", sourceRef: null },
  },
  revisions: { code: "public", knowledge: "kb", lexicon: "lex", policy: "policy", resolver: "c2" },
};
function lexicalEntry(overrides: Partial<GovernedLexiconEntry> = {}): GovernedLexiconEntry {
  return {
    id: 101, term: "meu arroz", normalizedTerm: "meu arroz", kind: "alias_surface",
    targetType: "canonical_term", targetRef: "arroz", locale: "pt-BR", scope: "global",
    userId: null, source: null, status: "verified", confidence: 1,
    requiresClarification: false, current: true, validFrom: null, validTo: null,
    ...overrides,
  };
}
const personal = lexicalEntry({ id: 102, scope: "user", userId: 7, source: "user_confirmed", status: "active",
  validFrom: new Date("2026-12-28T00:00:00.000Z") });
const governedArroz: FoodKnowledgeLocalResult = {
  kind: "match", matchingEvidence: "exact_variant", foodId: 201, variantId: 202, profileId: 203,
  variantName: "Arroz", sourceId: 204, sourceVersion: "source-1",
  sourceReference: "https://example.org/arroz",
  nutrition: { caloriesKcal: 100, proteinG: 2, carbG: 20, fatG: 1, basisQuantity: 100, basisUnit: "g" },
  governanceStatus: "verified", portions: [],
};
function store(result: FoodKnowledgeLocalResult = governedArroz) {
  const calls: string[] = [];
  const db: FoodKnowledgeStore = {
    async readLocal(request) { calls.push("local:" + request.normalizedName); return result; },
    async readPendingEvidence(request) { calls.push("pending:" + request.normalizedName); return null; },
    async stagePendingEvidence() { calls.push("write"); throw new Error("forbidden"); },
  };
  return { db, calls };
}
async function originate(rawText: string, entries: readonly GovernedLexiconEntry[],
  modality: "text" | "audio_transcript" = "text") {
  const sourceRef = "public-original";
  const original = await diagnoseFoodMaterialClarificationEvidence({
    rawText, sourceRef, modality, ownerUserId: 7, lexiconRevision: "lex", now,
    ...(modality === "audio_transcript" ? { transcriptionConfidence: 0.87 } : {}),
  }, { load: async () => structuredClone(entries) });
  assert(original.ok, JSON.stringify(original));
  assert.equal(original.observations.length, 1);
  const rows = original.observations.map(row => projectFoodLexicalMaterialObservation(row, entries, 7, now));
  const sourceContext: FoodMaterialSourceContext = {
    traceId: envelope.traceId, ownerUserId: 7, associations: [], independence: [],
    sources: modality === "text"
      ? [{ sourceRef, rawText, status: "available", origin: "text" }]
      : [{ sourceRef, rawText, status: "available", origin: "transcription", transcriptionConfidence: 0.87 }],
  };
  assert(parseFoodLexicalMaterialObservationBatch(rows, sourceContext).ok);
  return { original: original.observations, rows, sourceContext };
}
async function resolve(rows: unknown, sourceContext: FoodMaterialSourceContext, entries: readonly GovernedLexiconEntry[],
  db: FoodKnowledgeStore, seen: string[] = []) {
  return resolveFoodObservations(rows, { sourceContext, envelope, authenticatedOwnerUserId: 7 }, db, {
    materialContractVersion: 6, skipCommercialNutritionSearch: true,
    scalarAuthority: { now, lexicon: { async load(request) {
      seen.push(JSON.stringify([request.ownerUserId, request.revision, request.now.toISOString(), request.locale]));
      return structuredClone(entries);
    } } },
  });
}
function assertHeld(decision: Awaited<ReturnType<typeof resolve>>[number], row: FoodLexicalMaterialObservation) {
  assert.equal(decision.materialState, "held");
  assert.equal(decision.nextAction, "clarify");
  assert.equal(decision.quantity.value, null);
  assert.equal(decision.quantity.grams, null);
  assert.equal(decision.nutrition.consumed, null);
  assert.equal(decision.identity.variantId, null);
  assert.deepEqual(decision.materialObservation, row);
}

describe("R6 inactive exact lexical source proof", () => {
  it.each([
    ["global text", [lexicalEntry()], "text"],
    ["personal transcription", [lexicalEntry({ targetRef: "feijão" }), personal], "audio_transcript"],
  ] as const)("preserves literal 5 g and canonical-term authority (%s)", async (_name, entries, modality) => {
    const raw = "5 g de meu arroz";
    const { original, rows, sourceContext } = await originate(raw, entries, modality);
    const row = rows[0], old = original[0];
    const state = store(), seen: string[] = [];
    assert.equal(row.schemaVersion, 6);
    assert.equal(row.identityHints.foodName, "arroz");
    assert.deepEqual(row.evidence, old.evidence);
    assert.deepEqual(row.materialClaims, old.materialClaims);
    assert.equal(row.lexicalLinks.length, 1);
    assert.equal(row.lexicalLinks[0].lexiconEntryId, modality === "text" ? 101 : 102);
    const literal = row.evidence.find(item => item.evidenceId === row.lexicalLinks[0].sourceEvidenceId)!;
    const lexical = row.evidence.find(item => item.evidenceId === row.lexicalLinks[0].catalogEvidenceId)!;
    assert.equal(literal.origin, modality === "text" ? "text" : "transcription");
    assert.equal(literal.confidence, modality === "text" ? null : 0.87);
    assert.deepEqual(literal.anchor.span, { start: 7, end: 16 });
    assert.equal(raw.slice(literal.anchor.span!.start, literal.anchor.span!.end), "meu arroz");
    assert.equal(lexical.origin, "catalog");
    assert.equal(lexical.verified, false);
    assert.equal(lexical.sourceId, null);
    assert.equal(parseFoodObservation(row).ok, false);
    assert.equal(parseFoodMaterialObservationBatch(rows).ok, false);
    assert.equal(parseFoodMaterialClarificationObservationBatch(rows).ok, false);
    assert.equal(parseFoodMultisourceMaterialObservationBatch(rows, sourceContext).ok, false);
    assert(parseFoodMaterialClarificationObservationBatch(original).ok);
    const [decision] = await resolve(rows, sourceContext, entries, state.db, seen);
    assert.equal(decision.schemaVersion, 4);
    assert.deepEqual(decision.materialObservation, row);
    assert.equal(decision.scalarProof?.profile, "r6-lexical-source-exact");
    assert.equal(decision.scalarProof?.lexicalAtUtc, now.toISOString());
    assert.equal(decision.materialState, "independent");
    assert.equal(decision.status, "resolved");
    assert.equal(decision.identity.variantId, 202);
    assert.equal(decision.quantity.grams, 5);
    assert.equal(decision.nutrition.consumed?.calories, 5);
    assert.deepEqual(seen, [JSON.stringify([7, "lex", now.toISOString(), "pt-BR"])]);
    assert.deepEqual(state.calls, ["local:arroz"]);
    assert(foodLexicalMaterialResolutionDecisionSchema.safeParse(decision).success);
    assert.equal(foodMaterialResolutionDecisionSchema.safeParse(decision).success, false);
    assert.equal(parseFoodResolutionDecision(decision).ok, false);
  });

  it("binds a genuine governed unit to the original written amount, without deriving a portion", async () => {
    const unit = lexicalEntry({ id: 104, term: "grsint", normalizedTerm: "grsint",
      kind: "unit_term", targetRef: "g" });
    const raw = "5 grsint de meu arroz";
    const entries = [lexicalEntry(), unit];
    const { rows, sourceContext } = await originate(raw, entries);
    assert.equal(rows[0].lexicalLinks.length, 2);
    const link = rows[0].lexicalLinks.find(item => item.lexiconEntryId === unit.id)!;
    const amount = rows[0].evidence.find(item => item.evidenceId === link.sourceEvidenceId)!;
    assert.equal(amount.field, "quantity.value");
    assert.equal(raw.slice(amount.anchor.span!.start, amount.anchor.span!.end), "5 grsint");
    assert.equal(amount.value, 5);
    assert.equal(amount.unit, "g");
    const state = store();
    const [decision] = await resolve(rows, sourceContext, entries, state.db);
    assert.equal(decision.materialState, "independent");
    assert.equal(decision.quantity.grams, 5);
    assert.equal(decision.quantity.portionId, null);
    assert.equal(decision.nutrition.consumed?.calories, 5);
    assert.deepEqual(state.calls, ["local:arroz"]);
    const household = { ...unit, targetRef: "copo" };
    const unmeasured = await originate(raw, [lexicalEntry(), household]);
    const noGrams = store();
    const [held] = await resolve(unmeasured.rows, unmeasured.sourceContext, [lexicalEntry(), household], noGrams.db);
    assertHeld(held, unmeasured.rows[0]);
    assert.equal(held.scalarProof?.profile, "r6-lexical-source-exact");
    assert.deepEqual(noGrams.calls, []);
  });

  it("does not use opaque food_variant targetRef as a governed variant ID", async () => {
    const entries = [lexicalEntry({ targetType: "food_variant", targetRef: "202" })];
    const { rows, sourceContext } = await originate("5 g de meu arroz", entries);
    assert.equal(rows[0].alternatives.length, 1);
    assert.equal(rows[0].alternatives[0].identityHints.variant, "202");
    assert(rows[0].alternatives[0].evidenceIds.length > 0);
    const state = store();
    const [decision] = await resolve(rows, sourceContext, entries, state.db);
    assertHeld(decision, rows[0]);
    assert.deepEqual(state.calls, []);
  });

  it("retains competing hypotheses and does not choose qualifiers or vague portions", async () => {
    const cases = [
      { raw: "5 g de meu arroz", entries: [lexicalEntry(), lexicalEntry({ id: 103, targetRef: "feijão" })], hypotheses: 2 },
      { raw: "5 g de meu arroz integral", entries: [lexicalEntry({ term: "meu arroz integral", normalizedTerm: "meu arroz integral" })], hypotheses: 1 },
      { raw: "meu arroz", entries: [lexicalEntry()], hypotheses: 0 },
    ];
    for (const { raw, entries, hypotheses } of cases) {
      const { rows, sourceContext } = await originate(raw, entries);
      assert.equal(rows[0].alternatives.length, hypotheses);
      if (hypotheses) assert(rows[0].alternatives.every(item => item.evidenceIds.length > 0));
      const state = store();
      const [decision] = await resolve(rows, sourceContext, entries, state.db);
      assertHeld(decision, rows[0]);
      assert.deepEqual(state.calls, []);
    }
  });

  it("holds formerly valid proof after revocation, foreign ownership, expiry or stale revision", async () => {
    const { rows, sourceContext } = await originate("5 g de meu arroz", [personal]);
    for (const entries of [
      [{ ...personal, status: "revoked" as const }],
      [{ ...personal, userId: 8 }],
      [{ ...personal, validTo: new Date(now.getTime() - 1) }],
      [{ ...personal, current: false }],
    ]) {
      const state = store();
      const [decision] = await resolve(rows, sourceContext, entries, state.db);
      assertHeld(decision, rows[0]);
      assert.equal(decision.scalarProof, null);
      assert.deepEqual(state.calls, []);
    }
    const state = store();
    const [unavailable] = await resolveFoodObservations(rows, { sourceContext, envelope, authenticatedOwnerUserId: 7 }, state.db, {
      materialContractVersion: 6, skipCommercialNutritionSearch: true,
      scalarAuthority: { now, lexicon: { async load() { throw new Error("stale-governed-lexicon-revision"); } } },
    });
    assertHeld(unavailable, rows[0]);
    assert.deepEqual(state.calls, []);
  });

  it("rejects false source scope and holds coherent wire or governed-target disagreement", async () => {
    const entries = [lexicalEntry()];
    const { rows, sourceContext } = await originate("5 g de meu arroz", entries);
    const wrong = structuredClone(rows);
    wrong[0].normalizedInput = "feijão";
    wrong[0].identityHints.foodName = "feijão";
    assert(parseFoodLexicalMaterialObservationBatch(wrong, sourceContext).ok);
    const state = store();
    const [mismatch] = await resolve(wrong, sourceContext, entries, state.db);
    assertHeld(mismatch, wrong[0]);
    assert.equal(mismatch.scalarProof, null);
    assert.deepEqual(state.calls, []);
    const wrongQuantity = structuredClone(rows);
    wrongQuantity[0].quantityHints.value = 50;
    wrongQuantity[0].evidence.find(item => item.field === "quantity.value")!.value = 50;
    const [quantityMismatch] = await resolve(wrongQuantity, sourceContext, entries, state.db);
    assertHeld(quantityMismatch, wrongQuantity[0]);
    assert.deepEqual(state.calls, []);
    const wrongRef = structuredClone(rows);
    wrongRef[0].surfaceSpan.sourceRef = "foreign";
    wrongRef[0].sourceScopes[0].sourceRef = "foreign";
    assert.equal(parseFoodLexicalMaterialObservationBatch(wrongRef, sourceContext).ok, false);
    const missingLink = structuredClone(rows);
    missingLink[0].lexicalLinks = [];
    assert.equal(parseFoodLexicalMaterialObservationBatch(missingLink, sourceContext).ok, false);
    const otherSource = structuredClone(sourceContext.sources[0]);
    otherSource.sourceRef = "other";
    assert.equal(parseFoodLexicalMaterialObservationBatch(rows, {
      ...sourceContext, sources: [...sourceContext.sources, otherSource],
    }).ok, false);
    let lexicalReads = 0;
    await assert.rejects(() => resolveFoodObservations(rows, {
      sourceContext, envelope, authenticatedOwnerUserId: 8,
    }, state.db, { materialContractVersion: 6, skipCommercialNutritionSearch: true,
      scalarAuthority: { now, lexicon: { async load() { lexicalReads++; return entries; } } },
    }));
    assert.equal(lexicalReads, 0);
    assert.deepEqual(state.calls, []);
    let externalCalls = 0;
    // Runtime negative: a caller bypassing TypeScript cannot authorize a
    // provisional callback in this local-only profile.
    await assert.rejects(() => Reflect.apply(resolveFoodObservations, null, [
      rows, { sourceContext, envelope, authenticatedOwnerUserId: 7 }, state.db,
      { materialContractVersion: 6, skipCommercialNutritionSearch: false,
        externalLookup: async () => { externalCalls++; return null; },
        scalarAuthority: { now, lexicon: { async load() { lexicalReads++; return entries; } } } },
    ]));
    assert.equal(externalCalls, 0);
    assert.equal(lexicalReads, 0);
    assert.deepEqual(state.calls, []);
    const wrongMatch = store({ ...governedArroz, variantName: "Feijão", variantId: 999 });
    const [heldTarget] = await resolve(rows, sourceContext, entries, wrongMatch.db);
    assertHeld(heldTarget, rows[0]);
    assert.equal(heldTarget.scalarProof?.profile, "r6-lexical-source-exact");
    assert.deepEqual(wrongMatch.calls, ["local:arroz"]);
    // The normal catalog search key removes parentheticals; that cannot be
    // used as exact lexical identity authority for a material variant.
    const modifiedLabel = store({ ...governedArroz, variantName: "Arroz (integral)", variantId: 998 });
    const [heldModifier] = await resolve(rows, sourceContext, entries, modifiedLabel.db);
    assertHeld(heldModifier, rows[0]);
    assert.deepEqual(modifiedLabel.calls, ["local:arroz"]);
    const genericMatch = store({ ...governedArroz, matchingEvidence: "generic_family" });
    const [heldGeneric] = await resolve(rows, sourceContext, entries, genericMatch.db);
    assertHeld(heldGeneric, rows[0]);
    assert.deepEqual(genericMatch.calls, ["local:arroz"]);
  });
});
