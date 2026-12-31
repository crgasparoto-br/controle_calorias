/** #1298/#1308: opt-in revision of the canonical material observation.
 * The caller supplies the original, authorized source inventory independently
 * of the producer's observation. Structure is checked here; it does not
 * authenticate the caller or turn model assertions into verified facts.
 */
import { z } from "zod";
import {
  FOOD_CONTRACT_LIMITS, FOOD_MULTISOURCE_MATERIAL_OBSERVATION_SCHEMA_VERSION,
  FOOD_INPUT_TYPES, isGovernedEvidenceField,
} from "./contracts";
import { foodAnchorSchema, opaqueId, positiveInt } from "./schemaShared";
import { validateFoodObservationFields } from "./observationSchemas";
import {
  materialClarificationObservationSchema, validateMaterialBatch,
  validateWrittenClarificationBatch, materialEvidenceSchemaForFields, type MaterialFields, type MaterialEvidence, unresolvedStatus,
} from "./materialObservationSchemas";
import type { FoodAnchor } from "./schemaShared";
import { foldFoodSurface } from "./linguisticSurface";

const sourceRefSchema = opaqueId(512).refine(ref => !ref.includes("://"),
  "A referência original é opaca, não uma URL de mídia.");
export const availableSourceStatus = z.literal("available");
export const unavailableSourceStatus = z.literal("unavailable");
const packageQuantityEvidenceField = z.literal("quantity.visiblePackageQuantity");
const packageUnitEvidenceField = z.literal("quantity.visiblePackageUnit");
const visualCountUnit = z.literal("un");
const textSource = z.strictObject({
  sourceRef: sourceRefSchema,
  origin: z.literal("text"),
  status: availableSourceStatus,
  rawText: z.string().min(1).max(FOOD_CONTRACT_LIMITS.rawText),
});
const transcriptionSource = textSource.extend({
  origin: z.literal("transcription"),
  // Optional for existing R5 sources. A supplied value is never stripped or
  // treated as semantic evidence. Only the authenticated transcription reader
  // may provide it.
  transcriptionConfidence: z.number().finite().min(0).max(1).nullable().optional(),
});
const ocrSource = z.strictObject({
  sourceRef: sourceRefSchema,
  origin: z.literal("ocr"),
  status: availableSourceStatus,
  rawText: z.string().min(1).max(FOOD_CONTRACT_LIMITS.rawText),
  mediaSourceRef: sourceRefSchema,
  region: foodAnchorSchema.shape.region.unwrap(),
});
const visionSource = z.strictObject({
  sourceRef: sourceRefSchema,
  origin: z.literal("vision"),
  status: availableSourceStatus,
  rawText: z.null(),
});
const unavailableSource = z.strictObject({
  sourceRef: sourceRefSchema,
  origin: z.enum(["text", "transcription", "ocr", "vision"]),
  status: unavailableSourceStatus,
  rawText: z.null(),
});
const sourceSchema = z.union([textSource, transcriptionSource, ocrSource, visionSource, unavailableSource]);
type Source = z.infer<typeof sourceSchema>;

/** The source inventory and scope associations belong to the authorized
 * adapter/context, not to the untrusted extractor response. Neither an equal
 * name nor equal offsets constitute an association.
 */
export const foodMaterialSourceContextSchema = z.strictObject({
  ownerUserId: positiveInt,
  traceId: opaqueId(),
  sources: z.array(sourceSchema).min(1).max(FOOD_CONTRACT_LIMITS.collection),
  associations: z.array(z.strictObject({
    associationId: opaqueId(),
    scopes: z.array(foodAnchorSchema).min(2).max(FOOD_CONTRACT_LIMITS.collection),
  })).max(FOOD_CONTRACT_LIMITS.observations),
  independence: z.array(z.strictObject({
    claimId: opaqueId(),
    observationId: opaqueId(),
    scope: foodAnchorSchema,
  })).max(FOOD_CONTRACT_LIMITS.collection),
});
export type FoodMaterialSourceContext = z.infer<typeof foodMaterialSourceContextSchema>;

export const foodMultisourceMaterialObservationSchema = z.strictObject({
  ...materialClarificationObservationSchema.shape,
  schemaVersion: z.literal(FOOD_MULTISOURCE_MATERIAL_OBSERVATION_SCHEMA_VERSION),
  modality: z.enum(FOOD_INPUT_TYPES),
  evidence: z.array(materialEvidenceSchemaForFields(field => isGovernedEvidenceField(field) ||
    field === packageQuantityEvidenceField.value || field === packageUnitEvidenceField.value))
    .max(FOOD_CONTRACT_LIMITS.collection),
  sourceScopes: z.array(foodAnchorSchema).min(1).max(FOOD_CONTRACT_LIMITS.collection),
  associationId: opaqueId().nullable(),
}).superRefine(validateFoodObservationFields);
export type FoodMultisourceMaterialObservation = z.infer<typeof foodMultisourceMaterialObservationSchema>;

export function sameAnchor(a: FoodAnchor, b: FoodAnchor) {
  return anchorKey(a) === anchorKey(b);
}
function anchorKey(a: FoodAnchor) {
  return JSON.stringify([a.sourceRef, a.span?.start ?? null, a.span?.end ?? null,
    a.region?.x ?? null, a.region?.y ?? null, a.region?.width ?? null, a.region?.height ?? null]);
}
function utf16Boundary(text: string, at: number) {
  if (at <= 0 || at >= text.length) return true;
  const before = text.charCodeAt(at - 1), after = text.charCodeAt(at);
  return !(before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff);
}
export function contains(scope: FoodAnchor, anchor: FoodAnchor) {
  if (scope.sourceRef !== anchor.sourceRef) return false;
  const span = scope.span === null ? anchor.span === null : anchor.span !== null &&
    anchor.span.start >= scope.span.start && anchor.span.end <= scope.span.end;
  const region = scope.region === null ? anchor.region === null : anchor.region !== null &&
    anchor.region.x >= scope.region.x && anchor.region.y >= scope.region.y &&
    anchor.region.x + anchor.region.width <= scope.region.x + scope.region.width &&
    anchor.region.y + anchor.region.height <= scope.region.y + scope.region.height;
  return span && region;
}
function overlaps(a: FoodAnchor, b: FoodAnchor) {
  if (a.sourceRef !== b.sourceRef) return false;
  if (a.span && b.span) return a.span.start < b.span.end && b.span.start < a.span.end;
  if (a.region && b.region) return a.region.x < b.region.x + b.region.width &&
    b.region.x < a.region.x + a.region.width && a.region.y < b.region.y + b.region.height &&
    b.region.y < a.region.y + a.region.height;
  return !a.span && !b.span && !a.region && !b.region;
}
export function validAnchor(source: Source | undefined, anchor: FoodAnchor) {
  if (!source) return false;
  if (source.status === unavailableSourceStatus.value) return anchor.span === null && anchor.region === null;
  if (source.origin === "vision") return anchor.span === null && anchor.region !== null;
  const text = source.rawText;
  const span = anchor.span;
  return span !== null && span.end <= text.length &&
    utf16Boundary(text, span.start) && utf16Boundary(text, span.end) &&
    (source.origin === "ocr" ? anchor.region !== null &&
      anchor.region.x >= source.region.x && anchor.region.y >= source.region.y &&
      anchor.region.x + anchor.region.width <= source.region.x + source.region.width &&
      anchor.region.y + anchor.region.height <= source.region.y + source.region.height : anchor.region === null);
}
function hasNoIdentityOrQuantity(row: FoodMultisourceMaterialObservation) {
  return Object.values(row.identityHints).every(value => value === null ||
    Array.isArray(value) && value.length === 0) &&
    Object.values(row.quantityHints).every(value => value === null) &&
    row.materialClaims.length === 0 && row.alternatives.length === 0 &&
    row.clarificationEvidence === null && row.normalizedInput === null;
}
function modalityFor(row: FoodMultisourceMaterialObservation, sources: Map<string, Source>) {
  const types = new Set(row.sourceScopes.map(scope => {
    const origin = sources.get(scope.sourceRef)?.origin;
    return origin === "transcription" ? "audio_transcript" :
      origin === "text" ? "text" : "image";
  }));
  return types.size > 1 ? "multimodal" : [...types][0];
}

/** Exact same claim/link validator as R3/R4, with source-local positions supplied
 * by the R5 inventory. Its structural proof is not evidence of correct binding.
 */
export function foodMultisourceMaterialObservationBatchSchema(contextInput: unknown) {
  const context = foodMaterialSourceContextSchema.safeParse(contextInput);
  return z.array(foodMultisourceMaterialObservationSchema).max(FOOD_CONTRACT_LIMITS.observations)
    .superRefine((rows, ctx) => {
      const fail = (path: (string | number)[], message: string) =>
        ctx.addIssue({ code: "custom", path, message });
      if (!context.success) {
        fail([], "Inventário autorizado de fontes inválido.");
        return;
      }
      const sources = new Map(context.data.sources.map(source => [source.sourceRef, source]));
      if (sources.size !== context.data.sources.length) fail([], "Referência de fonte duplicada.");
      for (const source of sources.values()) {
        if (source.status === availableSourceStatus.value && source.origin === "ocr") {
          const media = sources.get(source.mediaSourceRef);
          if (!media || media.origin !== "vision" || media.status !== availableSourceStatus.value)
            fail([], "OCR exige mídia original disponível, com referência distinta.");
        }
      }

      const associations = new Map(context.data.associations.map(item => [item.associationId, item.scopes]));
      if (associations.size !== context.data.associations.length) fail([], "Associação duplicada.");
      const priorScopes: { id: string; scope: FoodAnchor }[] = [];
      for (const [id, scopes] of associations) {
        if (new Set(scopes.map(anchorKey)).size !== scopes.length ||
            new Set(scopes.map(scope => scope.sourceRef)).size < 2 ||
            scopes.some(scope => !validAnchor(sources.get(scope.sourceRef), scope) ||
              sources.get(scope.sourceRef)?.status !== availableSourceStatus.value))
          fail([], "Associação exige fontes disponíveis, distintas e âncoras válidas.");
        for (const scope of scopes) {
          if (priorScopes.some(other => other.id !== id && overlaps(other.scope, scope)))
            fail([], "Uma ocorrência de origem não pode pertencer a associações concorrentes.");
          priorScopes.push({ id, scope });
        }
      }
      const byRow = new Map(rows.map(row => [row.observationId, row]));
      const occupiedAssociations = new Set<string>();
      const seenSources = new Set<string>();
      const usedImageMedia = new Set<string>();
      const usedScopes: { row: string; scope: FoodAnchor }[] = [];
      function position(row: MaterialFields, evidence: MaterialEvidence) {
        const original = byRow.get(row.observationId);
        const source = sources.get(evidence.anchor.sourceRef);
        if (!original || !source || source.status !== availableSourceStatus.value ||
            evidence.origin !== source.origin ||
            !validAnchor(source, evidence.anchor) ||
            !original.sourceScopes.some(scope => contains(scope, evidence.anchor))) return null;
        return evidence.anchor;
      }
      rows.forEach((row, index) => {
        const source = sources.get(row.surfaceSpan.sourceRef);
        if (row.identityHints.foodName === null && row.unresolvedReason === null)
          fail([index, "unresolvedReason"], "Observação sem identidade exige disposição explícita.");
        if (!source || row.rawInput !== source.rawText || row.modality !== modalityFor(row, sources) ||
            row.normalizedInput !== null && row.rawInput === null)
          fail([index, "surfaceSpan"], "Fonte primária, conteúdo ou modalidade incompatível.");
        if (!row.sourceScopes.some(scope => sameAnchor(scope, row.surfaceSpan)) ||
            new Set(row.sourceScopes.map(anchorKey)).size !== row.sourceScopes.length)
          fail([index, "sourceScopes"], "Escopo primário obrigatório e escopos únicos.");
        if (row.associationId === null) {
          if (row.sourceScopes.length !== 1)
            fail([index, "sourceScopes"], "Múltiplas fontes exigem associação explícita do adaptador.");
        } else {
          const authorized = associations.get(row.associationId);
          if (occupiedAssociations.has(row.associationId) || !authorized ||
              authorized.length !== row.sourceScopes.length ||
              !authorized.every(scope => row.sourceScopes.some(item => sameAnchor(scope, item))))
            fail([index, "associationId"], "Associação ausente, incompleta ou reutilizada.");
          occupiedAssociations.add(row.associationId);
        }
        for (const scope of row.sourceScopes) {
          const scopedSource = sources.get(scope.sourceRef);
          if (!validAnchor(scopedSource, scope))
            fail([index, "sourceScopes"], "Âncora fora da fonte original autorizada.");
          if (scopedSource?.status === unavailableSourceStatus.value && (row.sourceScopes.length !== 1 ||
              row.rawInput !== null || row.evidence.length > 0 || row.normalizationPath.length > 0 ||
              row.unresolvedReason === null || !hasNoIdentityOrQuantity(row)))
            fail([index, "sourceScopes"], "Fonte indisponível exige pendência explícita sem fatos inventados.");
          seenSources.add(scope.sourceRef);
          if (scopedSource?.status === availableSourceStatus.value && scopedSource.origin === "ocr")
            usedImageMedia.add(scopedSource.mediaSourceRef);
          // Association may be consumed only by one observation. A distinct row
          // may not independently claim any part of those authorized scopes.
          if (usedScopes.some(other => other.row !== row.observationId &&
              overlaps(other.scope, scope) &&
              priorScopes.some(group => sameAnchor(group.scope, scope) ||
                sameAnchor(group.scope, other.scope))))
            fail([index, "sourceScopes"], "Escopo associado reaproveitado por outro dono.");
          usedScopes.push({ row: row.observationId, scope });
        }
        for (const [i, evidence] of row.evidence.entries()) {
          // Original source authority is separate from governed knowledge;
          // a caller/provider cannot pre-label its hints as memory or verified.
          if (!position(row, evidence) || evidence.verified || evidence.sourceId !== null)
            fail([index, "evidence", i], "Evidência de observação exige fonte local, sem autoridade autodeclarada.");
          const original = sources.get(evidence.anchor.sourceRef);
          if (evidence.field.startsWith("identity.") && evidence.anchor.span &&
              typeof evidence.value === "string" && original?.rawText?.slice(
                evidence.anchor.span.start, evidence.anchor.span.end) !== evidence.value)
            fail([index, "evidence", i], "A asserção literal não corresponde à fonte original.");
        }
        // Scalar hints are assertions tied to their own evidence, not to a
        // food-name dictionary or a value borrowed from another observation.
        const named = (field: string, value: string | null) => value === null ||
          row.evidence.some(item => item.field === field && typeof item.value === "string" &&
            foldFoodSurface(item.value, true) === foldFoodSurface(value, true) && position(row, item) !== null);
        if (!named("identity.foodName", row.identityHints.foodName) ||
            !named("identity.brand", row.identityHints.brand) ||
            !named("identity.variant", row.identityHints.variant) ||
            !named("identity.barcode", row.identityHints.barcode) ||
            row.identityHints.preparation.some(value => !named("identity.preparation", value)) ||
            row.identityHints.qualifiers.some(item => !named("identity.qualifiers", item.value)))
          fail([index, "identityHints"], "A identidade observada exige sua própria evidência.");
        // Package-label measurement is separate from consumed quantity:
        // this revision preserves it, but does not convert it into a portion.
        const packageQuantity = row.quantityHints.visiblePackageQuantity;
        const packageUnit = row.quantityHints.visiblePackageUnit;
        if ((packageQuantity === null) !== (packageUnit === null) ||
            packageQuantity !== null && !row.evidence.some(item =>
              item.field === packageQuantityEvidenceField.value && item.value === packageQuantity &&
              item.unit === packageUnit && item.origin === "ocr" && !!position(row, item)?.span) ||
            packageUnit !== null && !row.evidence.some(item =>
              item.field === packageUnitEvidenceField.value && item.value === packageUnit &&
              item.origin === "ocr" && !!position(row, item)?.span) ||
            row.evidence.some(item => item.field === packageQuantityEvidenceField.value && item.value !== packageQuantity ||
              item.field === packageUnitEvidenceField.value && item.value !== packageUnit))
          fail([index, "quantityHints"], "Medida de embalagem exige valor e unidade OCR correspondentes, sem atribuição implícita ao consumo.");
        if (row.alternatives.some(item => item.evidenceIds.length === 0))
          fail([index, "alternatives"], "Alternativa exige evidência de origem.");
        for (const [i, step] of row.normalizationPath.entries()) {
          if (step.stage === "S3" || !validAnchor(sources.get(step.anchor.sourceRef), step.anchor) ||
              !row.sourceScopes.some(scope => contains(scope, step.anchor)))
            fail([index, "normalizationPath", i], "Normalização sem âncora original.");
        }
        // R4 writing/clarification semantics are still single local text or
        // transcript only, never generalized to a visual ordering hypothesis.
        if (row.clarificationEvidence && (row.sourceScopes.length !== 1 ||
            !(source?.origin === "text" || source?.origin === "transcription")))
          fail([index, "clarificationEvidence"], "Medida de esclarecimento exige fonte textual única.");
      });
      for (const source of sources.values()) {
        if (!seenSources.has(source.sourceRef) && !usedImageMedia.has(source.sourceRef))
          fail([], "Fonte original sem observação ou disposição explícita de indisponibilidade.");
      }

      validateMaterialBatch(rows, ctx, {
        position,
        sourceLiteral: (_row, anchor) => anchor.span ?
          sources.get(anchor.sourceRef)?.rawText?.slice(anchor.span.start, anchor.span.end) ?? null : null,
        // A visual ingredient is a reported observation only; no literal,
        // numeric measure or operator is derived from its region.
        visualReported: evidence => evidence.origin === "vision",
        // The alternatives are declarations, not a resolved association.
        // Existence and identity are checked by the common validator.
        candidate: (_row, candidate) => byRow.has(candidate.observationId),
        // A reported, integral visual count is not a mass or volume. It is
        // preserved as observation, with material resolution withheld.
        visualCount: (_row, evidence) => evidence.origin === "vision" &&
          evidence.unit === visualCountUnit.value && typeof evidence.value === "number" &&
          Number.isInteger(evidence.value) && evidence.value > 0,
      });
      validateWrittenClarificationBatch(rows, ctx);
      const pending = new Map(rows.flatMap(row => row.materialClaims
        .filter(claim => claim.binding.status === unresolvedStatus.value)
        .map(claim => [claim.claimId, claim] as const)));
      const independent = new Set<string>();
      for (const check of context.data.independence) {
        const claim = pending.get(check.claimId);
        const row = byRow.get(check.observationId);
        const key = JSON.stringify([check.claimId, check.observationId]);
        if (independent.has(key) || !claim || claim.binding.status !== unresolvedStatus.value ||
            claim.binding.candidateObservationIds.includes(check.observationId) ||
            !row || row.identityHints.foodName === null ||
            !row.sourceScopes.some(scope => sameAnchor(scope, check.scope)))
          fail([], "Independência declarada não se refere a ocorrência e pendência compatíveis.");
        independent.add(key);
      }
    });
}
