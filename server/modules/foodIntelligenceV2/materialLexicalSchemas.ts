/**
 * R6: opt-in lexical source evidence for the same canonical observation.
 * A link records what the producer claims to have used; only exact canonical
 * replay with the adapter-owned snapshot can authorize scalar resolution.
 * R5 and historical readers remain strict.
 */
import { z } from "zod";
import {
  FOOD_CONTRACT_LIMITS, FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION,
} from "./contracts";
import { foodAnchorSchema, opaqueId, positiveInt } from "./schemaShared";
import { validateFoodObservationFields } from "./observationSchemas";
import {
  materialClarificationObservationSchema, validateMaterialBatch,
  validateWrittenClarificationBatch,
} from "./materialObservationSchemas";
import {
  availableSourceStatus, contains, foodMaterialSourceContextSchema,
  sameAnchor, validAnchor,
} from "./materialMultisourceSchemas";

const lexicalLinkSchema = z.strictObject({
  lexiconEntryId: positiveInt,
  sourceEvidenceId: opaqueId(),
  catalogEvidenceId: opaqueId().nullable(),
});
export const foodLexicalMaterialObservationSchema = z.strictObject({
  ...materialClarificationObservationSchema.shape,
  schemaVersion: z.literal(FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION),
  sourceScopes: z.tuple([foodAnchorSchema]),
  associationId: z.null(),
  lexicalLinks: z.array(lexicalLinkSchema).max(FOOD_CONTRACT_LIMITS.collection),
}).superRefine(validateFoodObservationFields);

export type FoodLexicalMaterialObservation = z.infer<typeof foodLexicalMaterialObservationSchema>;

export const lexicalSourceEvidenceField = z.enum(["identity.foodName", "quantity.value"]);
export const lexicalCatalogEvidenceField = z.enum(["identity.foodName", "quantity.unit"]);
const lexicalOrigin = z.literal("catalog");
const lexicalStage = z.literal("S2");

function validLexicalLinks(row: FoodLexicalMaterialObservation, origin: "text" | "transcription") {
  const byEvidence = new Map(row.evidence.map(item => [item.evidenceId, item]));
  const seen = new Set<number>(), catalog = new Set<string>();
  for (const link of row.lexicalLinks) {
    const literal = byEvidence.get(link.sourceEvidenceId);
    const lexical = link.catalogEvidenceId === null ? null : byEvidence.get(link.catalogEvidenceId);
    if (seen.has(link.lexiconEntryId) || literal?.origin !== origin ||
        !lexicalSourceEvidenceField.safeParse(literal.field).success ||
        !row.normalizationPath.some(step => step.stage === lexicalStage.value &&
          step.lexiconEntryId === link.lexiconEntryId)) return false;
    seen.add(link.lexiconEntryId);
    if (link.catalogEvidenceId !== null) {
      if (!lexical || lexical.origin !== lexicalOrigin.value || catalog.has(link.catalogEvidenceId) ||
          !lexicalCatalogEvidenceField.safeParse(lexical.field).success ||
          (literal.field === lexicalSourceEvidenceField.enum["identity.foodName"]
            ? lexical.field !== lexicalCatalogEvidenceField.enum["identity.foodName"]
            : lexical.field !== lexicalCatalogEvidenceField.enum["quantity.unit"])) return false;
      catalog.add(link.catalogEvidenceId);
    }
  }
  // No catalogue field can be smuggled in without its source occurrence.
  return row.evidence.every(item => item.origin !== lexicalOrigin.value || catalog.has(item.evidenceId));
}

export function foodLexicalMaterialObservationBatchSchema(contextInput: unknown) {
  const context = foodMaterialSourceContextSchema.safeParse(contextInput);
  return z.array(foodLexicalMaterialObservationSchema).max(FOOD_CONTRACT_LIMITS.observations)
    .superRefine((rows, ctx) => {
      const fail = (path: (string | number)[]) => ctx.addIssue({
        code: "custom", path, message: "Prova lexical exige a ocorrência literal na fonte textual autorizada.",
      });
      // This extension is deliberately limited to one original text/transcript.
      // Multisource, unavailable and visual inputs continue through R5 only.
      if (!context.success || context.data.sources.length !== 1 ||
          context.data.associations.length !== 0 || context.data.independence.length !== 0) {
        fail([]); return;
      }
      const source = context.data.sources[0];
      if (source.status !== availableSourceStatus.value ||
          source.origin !== "text" && source.origin !== "transcription") {
        fail([]); return;
      }
      if (rows.length === 0) fail([]);
      rows.forEach((row, index) => {
        if (row.identityHints.foodName === null && row.unresolvedReason === null ||
            row.rawInput !== source.rawText ||
            row.modality !== (source.origin === "text"
              ? materialClarificationObservationSchema.shape.modality.enum.text
              : materialClarificationObservationSchema.shape.modality.enum.audio_transcript) ||
            !sameAnchor(row.surfaceSpan, row.sourceScopes[0]) ||
            row.surfaceSpan.sourceRef !== source.sourceRef || !validAnchor(source, row.surfaceSpan)) fail([index, "sourceScopes"]);
        const inScope = (anchor: typeof row.surfaceSpan) =>
          anchor.sourceRef === source.sourceRef && validAnchor(source, anchor) && contains(row.surfaceSpan, anchor);
        for (const [i, item] of row.evidence.entries()) {
          if (!inScope(item.anchor) || item.verified || item.sourceId !== null ||
              item.origin !== source.origin && item.origin !== lexicalOrigin.value)
            fail([index, "evidence", i]);
          if (item.origin === source.origin && item.field.startsWith("identity.") &&
              typeof item.value === "string" && item.anchor.span &&
              source.rawText.slice(item.anchor.span.start, item.anchor.span.end) !== item.value)
            fail([index, "evidence", i]);
        }
        if (row.normalizationPath.some(step => step.stage === "S3" || !inScope(step.anchor)) ||
            !validLexicalLinks(row, source.origin)) fail([index, "lexicalLinks"]);
      });
      // The existing R4 material and written-clarification validators are
      // authoritative for this textual subset. No projection feeds C2.
      validateMaterialBatch(rows, ctx);
      validateWrittenClarificationBatch(rows, ctx);
    });
}
