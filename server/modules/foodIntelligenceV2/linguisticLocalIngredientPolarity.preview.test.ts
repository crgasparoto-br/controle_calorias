import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  comprehendFoodLanguage,
  comprehendFoodMaterialLanguage,
  diagnoseFoodMaterialClarificationEvidence,
  diagnoseFoodMaterialPendingIncrements,
  diagnoseFoodMaterialUnquantifiedIncrements,
  inspectLocalIngredientPolarity,
  type FoodMaterialLanguageResult,
  type GovernedLexiconEntry,
  type LinguisticRequest,
} from "./linguisticComprehension";
import { parseFoodMaterialObservationBatch, type FoodMaterialObservation } from "./schemas";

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

function assertWholeAbstention(result: FoodMaterialLanguageResult, end: number) {
  assert(!result.ok && result.reason === "unproven-material");
  assert.deepEqual(result.affected.map(r => offsets(r.surfaceSpan.span)), [[0, end]]);
  assert.deepEqual(result.observations.map(r => r.identityHints.foodName), ["banana"]);
  assert.deepEqual(result.observations.flatMap(r => r.materialClaims), []);
}

describe("inactive local ingredient polarity without an inferred amount", () => {
  for (const expected of pairs) {
    it("retains only the authored polarity contrast in " + expected.modality, async () => {
      assert.equal(expected.positive.slice(0, expected.operator[0]) + "sem" +
        expected.positive.slice(expected.operator[1]), expected.negative);
      const positive = source(expected.positive, expected.modality);
      const negative = source(expected.negative, expected.modality);
      const result = await inspectLocalIngredientPolarity(positive, lexicon());
      const id = assertScopedPolarity(result, positive, expected, "com");
      assertScopedPolarity(await inspectLocalIngredientPolarity(negative, lexicon()), negative, expected, "sem");

      // Both mutations preserve the structural contract. Only the independently
      // authored source and expected polarity can reject them.
      assert(result.ok);
      const missing = structuredClone(result);
      const missingRow = missing.observations.find(r => r.observationId === id);
      assert(missingRow);
      missingRow.materialClaims = [];
      missingRow.evidence = missingRow.evidence.filter(e => e.field !== "material.ingredient");
      assert(parseFoodMaterialObservationBatch(missing.observations).ok);
      assert.throws(() => assertScopedPolarity(missing, positive, expected, "com"));
      const inverted = structuredClone(result);
      const invertedRow = inverted.observations.find(r => r.observationId === id);
      assert(invertedRow);
      const [claim] = invertedRow.materialClaims;
      const ingredient = fact(invertedRow, "material.ingredient");
      assert(claim?.kind === "ingredient" && ingredient);
      const operatorEvidenceId = claim.claimId + ":operator";
      invertedRow.materialClaims = [{ kind: "negation", claimId: claim.claimId,
        ingredient: claim.ingredient, binding: claim.binding, operatorEvidenceId }];
      invertedRow.evidence.push({ ...ingredient, field: "material.negation", evidenceId: operatorEvidenceId,
        value: "com", anchor: { ...ingredient.anchor, span: { start: expected.operator[0], end: expected.operator[1] } } });
      assert(parseFoodMaterialObservationBatch(inverted.observations).ok);
      assert.throws(() => assertScopedPolarity(inverted, positive, expected, "com"));

      // Existing public/diagnostic callers do not select the opt-in. Plain
      // parsing remains v2; formerly unproved R3/R4 are still unproved.
      const plain = await comprehendFoodLanguage(positive, lexicon());
      assert(plain.length > 0);
      assert(plain.every(row => row.schemaVersion === 2 && !("materialClaims" in row)));
      for (const existing of [comprehendFoodMaterialLanguage, diagnoseFoodMaterialClarificationEvidence,
        diagnoseFoodMaterialPendingIncrements, diagnoseFoodMaterialUnquantifiedIncrements]) {
        const legacy = await existing(positive, lexicon());
        assert(!legacy.ok && legacy.reason === "unproven-material");
        assert.deepEqual(legacy.affected.map(r => offsets(r.surfaceSpan.span)), [[expected.owner[0], expected.ingredient[1]]]);
        assert(!legacy.observations.some(row => row.materialClaims.length));
      }
    });
  }

  for (const modality of ["text", "audio_transcript"] as const) {
    it("retains the hard clause when a later exact lexical choice vetoes a measured constituent: " + modality, async () => {
      const raw = "Café e crepe com 2 g de açúcar; banana";
      const request = source(raw, modality);
      const ambiguous = nominal("crepe com 2 g de açúcar", 50, { requiresClarification: true });
      const entries = [...roles, ambiguous];
      assert.equal(raw[30], ";");
      // Independent semicolon is the only hard boundary; the lexical veto
      // invalidates the proposed soft partition even with a real measure.
      assertWholeAbstention(await inspectLocalIngredientPolarity(request, lexicon(entries)), 30);
      const conflicting = [...roles, nominal(ambiguous.term, 51), nominal(ambiguous.term, 52)];
      assertWholeAbstention(await inspectLocalIngredientPolarity(request, lexicon(conflicting)), 30);
      const positive = await inspectLocalIngredientPolarity(request, lexicon());
      assert(positive.ok);
      assert.deepEqual(positive.observations.map(r => r.identityHints.foodName), ["cafe", "crepe", "banana"]);
      const measured = positive.observations[1].materialClaims[0];
      assert(measured?.kind === "ingredient");
      assert.deepEqual([measured.amount?.value, measured.amount?.unit], [2, "g"]);
      // Prior material profile intentionally keeps its historical partition.
      const prior = await comprehendFoodMaterialLanguage(request, lexicon(entries));
      assert(!prior.ok && prior.reason === "unproven-material");
      assert.deepEqual(prior.affected.map(r => offsets(r.surfaceSpan.span)), [[7, 30]]);
      assert.deepEqual(prior.observations.map(r => r.identityHints.foodName), ["cafe", "banana"]);
    });
  }

  for (const [raw, end] of [
    ["Café e crepe com açúcar; banana", 23],
    ["Café com açúcar e leite; banana", 23],
    ["Café e crepe com 2 g de açúcar com 3 g de leite; banana", 47],
    ["Café e crepe com 2 g; banana", 20],
  ] as const) {
    it("withholds the full ambiguous clause and retains the independent sibling: " + raw, async () => {
      const request = source(raw);
      const result = await inspectLocalIngredientPolarity(request, lexicon());
      assert.equal(raw[end], ";");
      assertWholeAbstention(result, end);
      const partial = await comprehendFoodMaterialLanguage(request, lexicon());
      assert(!partial.ok && partial.reason === "unproven-material");
      assert(parseFoodMaterialObservationBatch(partial.observations).ok);
      assert.throws(() => assertWholeAbstention(partial, end));
    });
  }

  it("uses the canonical whole-word ingredient connector, not lookalike or longer tokens", async () => {
    const upper = await inspectLocalIngredientPolarity(source("Café COM açúcar; banana"), lexicon());
    assert(upper.ok);
    const [claim] = upper.observations.flatMap(row => row.materialClaims);
    assert(claim?.kind === "ingredient" && claim.amount === null);
    for (const operator of ["como", "c0m", "com\u0323"]) {
      const result = await inspectLocalIngredientPolarity(source("Café " + operator + " açúcar; banana"), lexicon());
      assert("observations" in result);
      assert(result.observations.some(row => row.identityHints.foodName === "banana"));
      assert(!result.observations.some(row => row.materialClaims.length));
    }
  });

  it("does not promote guarded spellings, intervals, units, conflicting operators or unproven lexical roles", async () => {
    const cases = [
      { raw: "Café com açúcar; banana", extra: [nominal("Café com açúcar", 91,
        { kind: "protected_token", targetType: "none", targetRef: null })], omit: "", pending: false },
      { raw: "Café com açúcar; banana", extra: [nominal("Café com açúcar", 91), nominal("Café com açúcar", 92)], omit: "", pending: true },
      { raw: "Café com 2 ou 3 g de açúcar; banana", extra: [], omit: "", pending: true },
      { raw: "Café com fatias; banana", extra: [], omit: "", pending: true },
      { raw: "Café com açúcar sem leite; banana", extra: [], omit: "", pending: true },
      { raw: "Café com açúcar; banana", extra: [nominal("açúcar", 91,
        { scope: "user", userId: 15, source: "user_confirmed" })], omit: "açúcar", pending: true },
      { raw: "Café com açúcar; banana", extra: [nominal("açúcar", 91)], omit: "", pending: true },
      { raw: "\"farelo; Café com açúcar; banana", extra: [], omit: "", pending: true },
      { raw: "Café com açúcar\nde leite; banana", extra: [], omit: "", pending: true },
    ];
    for (const { raw, extra, omit, pending } of cases) {
      const result = await inspectLocalIngredientPolarity(source(raw), lexicon([...roles.filter(r => r.term !== omit), ...extra]));
      if (pending) assert(!result.ok && result.reason === "unproven-material");
      assert("observations" in result);
      assert(result.observations.some(r => r.identityHints.foodName === "banana"));
      assert(!result.observations.some(r => r.materialClaims.length));
    }
    for (const [raw, expectedOwners] of [
      ["Café com 2 g de açúcar; banana", ["cafe", "banana"]],
      ["Café e crepe com 2 g de açúcar; banana", ["cafe", "crepe", "banana"]],
    ] as const) {
      const request = source(raw);
      const measured = await inspectLocalIngredientPolarity(request, lexicon());
      assert(measured.ok);
      assert.deepEqual(measured.observations.map(row => row.identityHints.foodName), expectedOwners);
      const [ingredient] = measured.observations.flatMap(r => r.materialClaims);
      assert(ingredient?.kind === "ingredient" && ingredient.amount);
      assert.deepEqual([ingredient.amount.value, ingredient.amount.unit], [2, "g"]);
      assert.deepEqual(measured, await comprehendFoodMaterialLanguage(request, lexicon()));
    }
    assert.deepEqual(await inspectLocalIngredientPolarity(source("Café com açúcar", "image"), lexicon()),
      { ok: false, reason: "unsupported-input" });
    assert.deepEqual(await inspectLocalIngredientPolarity({ ...source("Café com açúcar"), now: undefined }, lexicon()),
      { ok: false, reason: "unsupported-input" });
  });
});
