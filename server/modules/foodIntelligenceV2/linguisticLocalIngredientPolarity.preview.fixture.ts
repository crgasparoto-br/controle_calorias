import assert from "node:assert/strict";
import type { FoodMaterialLanguageResult, GovernedLexiconEntry, LinguisticRequest } from "./linguisticComprehension";
import type { FoodMaterialObservation } from "./schemas";

// Public/synthetic labels authored independently of the parser. The operator
// is the sole byte change within each pair; each range is UTF-16 in rawInput.
const pairs = [
  { modality: "text", positive: "Café com açúcar; 100 ml de leite", negative: "Café sem açúcar; 100 ml de leite",
    owner: [0, 4], operator: [5, 8], ingredient: [9, 15], sibling: [17, 32], siblingMeasure: [17, 23], rows: 2 },
  { modality: "audio_transcript", positive: "🥣 caldo; Crepe com gergelim-tostado; 100 ml de leite",
    negative: "🥣 caldo; Crepe sem gergelim-tostado; 100 ml de leite",
    owner: [10, 15], operator: [16, 19], ingredient: [20, 36], sibling: [38, 53], siblingMeasure: [38, 44], rows: 3 },
] as const;

const nominal = (term: string, id: number, extra: Partial<GovernedLexiconEntry> = {}): GovernedLexiconEntry => ({
  id, term, normalizedTerm: term, kind: "alias_surface", targetType: "food_variant", targetRef: "synthetic-" + id,
  locale: "pt-BR", scope: "global", userId: null, source: null, status: "verified", confidence: null,
  requiresClarification: false, current: true, validFrom: null, validTo: null, ...extra,
});
const roles = ["Café", "crepe", "açúcar", "gergelim-tostado", "leite", "caldo", "banana", "fatias"]
  .map((term, i) => nominal(term, i + 1));
const lexicon = (entries: readonly GovernedLexiconEntry[] = roles) => ({ load: async () => entries });
const source = (rawText: string, modality: LinguisticRequest["modality"] = "text"): LinguisticRequest => ({
  rawText, sourceRef: "authored:ingredient-polarity", modality, ownerUserId: null, lexiconRevision: "synthetic",
  now: new Date("2026-12-22T00:00:00Z"),
  ...(modality === "audio_transcript" ? { transcriptionConfidence: 0.61 } : {}),
});
const offsets = (span: { start: number; end: number } | null | undefined) => span && [span.start, span.end];
const fact = (row: FoodMaterialObservation, field: string) => row.evidence.find(item => item.field === field);

function assertScopedPolarity(
  result: FoodMaterialLanguageResult, request: LinguisticRequest, expected: typeof pairs[number], operator: "com" | "sem",
) {
  assert(result.ok);
  assert.equal(result.observations.length, expected.rows);
  const row = result.observations.find(r => fact(r, "identity.foodName")?.anchor.span?.start === expected.owner[0]);
  assert(row);
  const [claim] = row.materialClaims;
  const owner = fact(row, "identity.foodName");
  const ingredient = fact(row, "material.ingredient");
  assert(owner && ingredient && claim && (claim.kind === "ingredient" || claim.kind === "negation"));
  assert.equal(row.materialClaims.length, 1);
  assert.equal(row.rawInput, request.rawText);
  assert.equal(row.surfaceSpan.sourceRef, request.sourceRef);
  assert.deepEqual(offsets(row.surfaceSpan.span), [expected.owner[0], expected.ingredient[1]]);
  assert.deepEqual(offsets(owner.anchor.span), expected.owner);
  assert.deepEqual(offsets(ingredient.anchor.span), expected.ingredient);
  assert.equal(owner.value, request.rawText.slice(expected.owner[0], expected.owner[1]));
  assert.equal(ingredient.value, request.rawText.slice(expected.ingredient[0], expected.ingredient[1]));
  assert.equal(owner.anchor.sourceRef, request.sourceRef);
  assert.equal(ingredient.anchor.sourceRef, request.sourceRef);
  assert.equal(ingredient.origin, request.modality === "audio_transcript" ? "transcription" : "text");
  assert.equal(ingredient.confidence, request.transcriptionConfidence ?? null);
  assert.equal(ingredient.evidenceId, claim.ingredient.evidenceId);
  assert.equal(ingredient.value, claim.ingredient.name);
  assert.deepEqual(claim.binding, { status: "bound", ownerObservationId: row.observationId });
  assert.deepEqual([row.quantityHints.value, row.quantityHints.unit], [null, null]);
  assert(!row.evidence.some(e => e.field === "material.amount" || e.field.startsWith("nutrition.")));
  assert.equal(request.rawText.slice(expected.operator[0], expected.operator[1]), operator);
  assert.equal(request.rawText.slice(expected.owner[1], expected.ingredient[0]).trim(), operator);
  if (operator === "com") {
    assert(claim.kind === "ingredient");
    assert.equal(claim.amount, null);
    assert.equal(fact(row, "material.negation"), undefined);
  } else {
    assert(claim.kind === "negation");
    const negative = fact(row, "material.negation");
    assert(negative);
    assert.equal(negative.evidenceId, claim.operatorEvidenceId);
    assert.equal(negative.value, "sem");
    assert.deepEqual(offsets(negative.anchor.span), expected.operator);
  }
  const sibling = result.observations.find(r => r.surfaceSpan.span?.start === expected.sibling[0]);
  assert(sibling);
  assert.deepEqual(offsets(sibling.surfaceSpan.span), expected.sibling);
  assert.deepEqual([sibling.quantityHints.value, sibling.quantityHints.unit], [100, "ml"]);
  assert.deepEqual(offsets(fact(sibling, "quantity.value")?.anchor.span), expected.siblingMeasure);
  assert.deepEqual(sibling.materialClaims, []);
  return row.observationId;
}

export { pairs, nominal, roles, lexicon, source, offsets, fact, assertScopedPolarity };
