import { describe, expect, it } from "vitest";
import {
  comprehendFoodMaterialLanguage, diagnoseFoodMaterialClarificationEvidence,
  diagnoseFoodMaterialPendingIncrements, diagnoseFoodMaterialUnquantifiedIncrements,
  type GovernedLexiconEntry, type LinguisticRequest,
} from "../linguisticComprehension";
import type { WrittenAffectedMeasure } from "../materialObservationSchemas";

type Fixture = {
  id: string; raw: string; expectedLiteral?: string; expectedNominal?: string;
  expectedValue?: number; expectedUnit?: "ml" | "g" | "kg";
  terms?: GovernedLexiconEntry[]; owner?: number;
};
const now = new Date("2026-12-01T00:00:00Z");
const sugar = "Café com 1 colher de chá de açúcar";
const rice = "; 150 g de arroz";
const phrase = (text: string) => sugar + ", " + text + rice;
const entry = (extra: Partial<GovernedLexiconEntry>): GovernedLexiconEntry => ({
  id: 900, term: "leite", normalizedTerm: "leite", kind: "alias_surface",
  targetType: "food_variant", targetRef: "synthetic-test-variant", locale: "pt-BR",
  scope: "global", userId: null, source: "imported", status: "verified", confidence: 1,
  requiresClarification: false, current: true, validFrom: null, validTo: null, ...extra,
});
const milkMatch = { expectedLiteral: "100 ml", expectedNominal: "leite", expectedValue: 100, expectedUnit: "ml" } as const;
const fixtures: Fixture[] = [
  { id: "exact-comma", raw: phrase("100 ml de leite"), ...milkMatch },
  { id: "g-decimal-comma", raw: phrase("15,5 g de jaca"), expectedLiteral: "15,5 g", expectedNominal:"jaca",expectedValue:15.5,expectedUnit:"g" },
  { id: "kg-decimal-dot", raw: phrase("0.25 kg de caju"), expectedLiteral: "0.25 kg",expectedNominal:"caju",expectedValue:0.25,expectedUnit:"kg" },
  { id: "discrete", raw: sugar + "; 100 ml de leite" + rice },
  { id: "increment", raw: sugar + " e 100 ml de leite com mais um pouco" },
  { id: "vague", raw: phrase("cerca de 100 ml de leite") },
  { id: "imprecise", raw: phrase("15,500000000000000001 g de jaca") },
  { id: "abbreviated-unknown", raw: phrase("100 gr de leite") },
  { id: "unsupported-nominal", raw: phrase("100 ml de inventadomo") },
  { id: "semantic-operator", raw: phrase("100 ml de leite ou cacau") },
  { id: "two-commas", raw: sugar + ", mais um pouco, 100 ml de leite" + rice },
  { id: "balanced", raw: phrase("(100 ml de leite)") },
  { id: "unbalanced", raw: phrase("(100 ml de leite") },
  { id: "quoted", raw: phrase('"100 ml de leite"') },
  { id: "linebreak", raw: sugar + ",\n100 ml de leite" + rice },
  { id: "previous-negation", raw: sugar + " sem cacau, 100 ml de leite" + rice },
  { id: "active-protected-prefix", raw: phrase("100 ml de leite"),
    terms: [entry({term:"açúcar",normalizedTerm:"açúcar",kind:"protected_token",targetType:"none",targetRef:null})] },
  { id: "ambiguous-nominal", raw: phrase("100 ml de leite"),
    terms: [entry({}), entry({id:901,targetRef:"alternative-synthetic-variant"})] },
  { id: "requires-clarification", raw: phrase("100 ml de leite"), terms:[entry({requiresClarification:true})] },
  { id: "unit-alias", raw: phrase("100 ml de leite"),
    terms:[entry({kind:"unit_term",targetType:"canonical_term",targetRef:"copo"})] },
  { id: "portion-alias", raw: phrase("100 ml de leite"),
    terms:[entry({kind:"portion_term",targetType:"canonical_term",targetRef:"copo"})] },
  { id: "expired", raw: phrase("100 ml de leite"), ...milkMatch, terms:[entry({validTo:now})] },
  { id: "revoked", raw: phrase("100 ml de leite"), ...milkMatch, terms:[entry({status:"revoked"})] },
  { id: "other-user", raw: phrase("100 ml de leite"), ...milkMatch, owner:7,
    terms:[entry({scope:"user",userId:8,source:"user_confirmed",status:"active"})] },
  { id: "global-phrase-conflict", raw: phrase("100 ml de leite"), owner:7,
    terms:[entry({term:"100 ml de leite",normalizedTerm:"100 ml de leite",requiresClarification:true})] },
  { id: "personal-active-overrides-phrase-conflict", raw: phrase("100 ml de leite"), ...milkMatch, owner:7,
    terms:[entry({term:"100 ml de leite",normalizedTerm:"100 ml de leite",requiresClarification:true}),
      entry({id:901,scope:"user",userId:7,source:"user_confirmed",status:"active",
        term:"100 ml de leite",normalizedTerm:"100 ml de leite"})] },
  { id: "personal-active-requires-clarification", raw: phrase("100 ml de leite"), owner:7,
    terms:[entry({term:"100 ml de leite",normalizedTerm:"100 ml de leite"}),
      entry({id:901,scope:"user",userId:7,source:"user_confirmed",status:"active",requiresClarification:true,
        term:"100 ml de leite",normalizedTerm:"100 ml de leite"})] },
  { id: "actual-ml-slot-conflict", raw: phrase("100 ml de leite"),
    terms:[entry({term:"ml",normalizedTerm:"ml",kind:"unit_term",targetType:"canonical_term",targetRef:"g"})] },
  { id: "actual-g-slot-conflict", raw: phrase("15,5 g de jaca"),
    terms:[entry({term:"g",normalizedTerm:"g",kind:"unit_term",targetType:"canonical_term",targetRef:"ml"})] },
  { id: "actual-kg-slot-conflict", raw: phrase("0.25 kg de caju"),
    terms:[entry({term:"kg",normalizedTerm:"kg",kind:"unit_term",targetType:"canonical_term",targetRef:"ml"})] },
];

describe.each(["text", "audio_transcript"] as const)("complete projection %s", modality => {
  it.each(fixtures)("$id", async ({ id, raw, owner, terms, expectedLiteral, expectedNominal, expectedValue, expectedUnit }) => {
    const sourceRef = "fixture:1341:complete-projection:" + modality + ":" + id;
    const request: LinguisticRequest = { rawText:raw,sourceRef,modality,ownerUserId:owner ?? null,
      lexiconRevision:"synthetic-writes-only",now };
    const lexicon = {load:async () => terms ?? []};
    const r4 = await diagnoseFoodMaterialClarificationEvidence(request,lexicon);
    const previous = await diagnoseFoodMaterialPendingIncrements(request,lexicon);
    const unquantified = await diagnoseFoodMaterialUnquantifiedIncrements(request,lexicon);
    const ordinary = await comprehendFoodMaterialLanguage(request,lexicon);
    const affected = !r4.ok && r4.reason === "unproven-material" ? r4.affected : [];
    const field = "writtenMeasureForClarification";
    const written = affected.flatMap(row => field in row ? [row] : []);
    expect(written).toHaveLength(expectedLiteral ? 1 : 0);
    if (id === "increment") {
      // The old field must stay absent. R4 carries this literal only on the
      // unresolved increment, not as a resolved amount or food identity.
      expect(affected).toHaveLength(1);
      const pending = affected[0]?.pendingObservation;
      const anchor = (literal: string) => {
        const start = raw.indexOf(literal);
        expect(start).toBeGreaterThanOrEqual(0);
        return { sourceRef, region: null, span: { start, end: start + literal.length } };
      };
      // Assert the entire independent side too: a correct pending row cannot
      // compensate for a dropped sibling or duplicated/promoted evidence.
      expect(r4.observations).toHaveLength(1);
      const [coffee] = r4.observations;
      expect(coffee).toMatchObject({
        schemaVersion: 4,
        modality,
        surfaceSpan: anchor(sugar),
        identityHints: { foodName: "cafe" },
        quantityHints: { value: null, unit: null, servingText: null },
        clarificationEvidence: null,
      });
      expect(coffee.observationId).not.toBe(pending?.observationId);
      expect(coffee.materialClaims).toHaveLength(1);
      expect(coffee.materialClaims[0]).toMatchObject({
        kind: "ingredient",
        binding: { status: "bound", ownerObservationId: coffee.observationId },
        ingredient: { name: "açúcar" },
        amount: { value: 1, unit: "colher de chá" },
      });
      const origin = modality === "text" ? "text" : "transcription";
      expect(coffee.evidence).toContainEqual(expect.objectContaining({
        field: "material.ingredient", value: "açúcar", origin, anchor: anchor("açúcar"),
      }));
      expect(coffee.evidence).toContainEqual(expect.objectContaining({
        field: "material.amount", value: 1, unit: "colher de chá", origin, anchor: anchor("1 colher de chá"),
      }));
      // The public fixture is the oracle for the facts above. This separate
      // comparison detects any change to the independent R3 projection.
      expect(r4.observations.map(({ clarificationEvidence: _proof, ...row }) => ({
        ...row, schemaVersion: 3,
      }))).toEqual(unquantified.observations);
      const proof = pending?.clarificationEvidence;
      expect(proof).toMatchObject({
        measure: { literal: "100 ml", value: 100, unit: "ml", anchor: anchor("100 ml") },
        writtenNominal: { literal: "leite", anchor: anchor("leite") },
      });
      expect(pending?.identityHints.foodName).toBeNull();
      expect(pending?.quantityHints).toMatchObject({ value: null, unit: null, servingText: null });
      expect(pending?.materialClaims).toHaveLength(1);
      expect(pending?.materialClaims[0]).toMatchObject({
        kind: "increment", target: null, ingredient: null, unresolvedAmount: null,
        binding: { status: "unresolved", reason: "owner_unknown", candidateObservationIds: [] },
        operatorEvidenceId: proof?.operatorEvidenceId,
      });
      expect(pending?.evidence).toContainEqual(expect.objectContaining({
        evidenceId: proof?.operatorEvidenceId, field: "material.increment", anchor: anchor("mais"),
      }));
      expect(JSON.stringify({ previous, unquantified, ordinary })).not.toContain("clarificationEvidence");
    }
    if (written.length > 0) {
      const row = written[0] as typeof written[number] & {writtenMeasureForClarification:WrittenAffectedMeasure};
      const proof = row.writtenMeasureForClarification;
      const i = raw.indexOf(expectedLiteral!);
      const j = raw.indexOf(expectedNominal!,i);
      expect(proof).toEqual({measure:{literal:expectedLiteral,value:expectedValue,unit:expectedUnit,
        anchor:{sourceRef,region:null,span:{start:i,end:i+expectedLiteral!.length}}},
        writtenNominal:{literal:expectedNominal,anchor:{sourceRef,region:null,span:{start:j,end:j+expectedNominal!.length}}}});
      expect(row.pendingObservation).toBeUndefined();
      expect(r4.ok).toBe(false);
    }
    expect(JSON.stringify({previous,unquantified,ordinary})).not.toContain(field);
  });
});
