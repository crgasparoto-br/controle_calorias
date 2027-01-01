/** Inactive material acquisition: original turns -> canonical source inventory
 * -> default R5 or explicit native Web text/transcription R6 -> existing C2. Not loaded by any productive handler. No V1 extraction,
 * estimator, fallback, operation mutation or external nutrition lookup.
 *
 * The only non-local semantic transport is the pre-existing AI capability
 * executor. In this inactive recut only the module-owned, data-only synthetic
 * transport can enter that executor. No caller factory/credential/network
 * callback and no V1 fallback or operation mutation is available.
 */
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { AiProviderTextRequest } from "../../_core/aiProvider";
import type { AiProviderFactoryMap } from "../../_core/ai/providerResolver";
import { resolveCapabilityConfig } from "../../_core/ai/configResolver";
import { executeResolvedCapability, observeUnavailableResolvedCapability } from "../../_core/ai/capabilityExecutor";
import { createDomainTextResponse } from "../../_core/ai/domainTextResponse";
import { createDomainAudioTranscription, isUsefulTranscriptionText } from "../../_core/ai/domainAudioTranscription";
import { decodeBase64Strict, prepareInlineAudioFile } from "../../_core/voiceTranscription";
import { normalizeVerifiedInlineImage } from "../whatsapp/imageAnalysisNormalization";
import { AiOperationalError, parseJsonOutput } from "../../_core/ai/policyExecutor";
import { getAiUsageGate } from "../../_core/ai/usageGate";
import { getCurrentAiUsageScope } from "../../_core/ai/usageContext";
import { inferMealLabelByTime } from "../../mealLabelResolver";
import { FOOD_CONTRACT_LIMITS, DEFAULT_FOOD_LOCALE, FOOD_INPUT_TYPES, FOOD_MULTISOURCE_MATERIAL_OBSERVATION_SCHEMA_VERSION, FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION } from "./contracts";
import { foodAnchorSchema } from "./schemaShared";
import { foodOperationEnvelopeSchema, parseFoodMultisourceMaterialObservationBatch, parseFoodLexicalMaterialObservationBatch,
  foodLexicalMaterialResolutionDecisionSchema, heldState,
  type FoodAnchor, type FoodMaterialResolutionDecision, type FoodMaterialSourceContext,
  type FoodMultisourceMaterialObservation, type FoodOperationEnvelope,
  type FoodLexicalMaterialObservation, type FoodLexicalMaterialResolutionDecision,
} from "./schemas";
import { availableSourceStatus, unavailableSourceStatus, foodMaterialSourceContextSchema } from "./materialMultisourceSchemas";
import { ingredientClaimKind, ingredientEvidenceField, boundStatus, unresolvedStatus, wholeQuantityEvidenceField, type WrittenAffectedMeasure, parseNeutralWrittenAffectedMeasure, type NeutralWrittenAffectedMeasure } from "./materialObservationSchemas";
import { lexicalSourceEvidenceField } from "./materialLexicalSchemas";
import { diagnoseFoodMaterialClarificationEvidence, diagnoseNeutralLiteralMeasure, createPinnedLinguisticReader,
  projectFoodLexicalMaterialObservation, GOVERNED_TERMINAL_METRIC_TEXT, BOUND_UNMEASURED_AFFIRMATION, NEUTRAL_LITERAL_METRIC_TEXT, type LinguisticLexiconStore } from "./linguisticComprehension";
import { isUnqualifiedSpoonUnit, readWrittenMetricPhrase, readQuantity, type FoodQuantitySourceSpans } from "./linguisticSurface";
import { resolveFoodObservations } from "./resolver";
import type { FoodKnowledgeStore } from "./knowledgeRead";
import { ensureCurrentVerifiedSourceAllowed, isCurrentVerifiedSourceScopeActive } from "../../_core/effectFenceContext";
import { verifiedGrantForSourceReader, verifiedReaderAdmitsInlineAudio, verifiedReaderAdmitsInlineImage } from "../whatsapp/verifiedTextIngress";
import { isNativeWebDraftGrantActive, isNativeWebDraftScopeActive, type NativeWebDraftGrant } from "../meals/processDraftHandler";
import { nativeWebBindingForReader, nativeWebTerminalMetricSnapshotDigest, matchesNativeWebClarificationOperation } from "./materialAcquisitionWeb";
import { nativeWhatsAppClarificationBindingForReader } from "./materialAcquisitionWhatsApp";
import { readMaterialContext, type MaterialContextReader } from "./materialAcquisitionContext";
import { digestOriginalMaterialTurn, materialSourceRef as ref, sourceTurnSchema, originalSourceDigestSchema,
  type SourceTurn, type MaterialOriginalTurnReader } from "./materialAcquisitionSource";
export { digestOriginalMaterialTurn, type MaterialOriginalTurnReader } from "./materialAcquisitionSource";
import { consumeMaterialSyntheticTransport, type MaterialSyntheticTransport } from "./materialAcquisitionSyntheticTransport";

type Row = FoodMultisourceMaterialObservation;
type Source = FoodMaterialSourceContext["sources"][number];
type AcquisitionStatus = "prepared" | "quantity_clarification" | "source_unavailable" |
  "source_conflict" | "provider_unavailable" | "empty_acquisition" | "invalid_acquisition";
type NativeTranscriptionEvidence = Readonly<{
  sourceRef: string; originalSha256: string; bytesSha256: string | null; mimeType: string | null;
  transcriptSha256: string | null; attempted: boolean; status: "invalid_input" | "unavailable" | "transcribed";
}>;
/** The transcription stage owns the disposition of its decoder/capability
 * failures. Diagnostic evidence is not a downstream admission decision. */
type NativeTranscriptionResult =
  | { text: string; evidence: NativeTranscriptionEvidence & { status: "transcribed" } }
  | { text: null; failureStatus: "invalid_acquisition"; evidence: NativeTranscriptionEvidence & { status: "invalid_input" } }
  | { text: null; failureStatus: "source_unavailable"; evidence: NativeTranscriptionEvidence & { status: "unavailable" } };
type NativeImagePreparationEvidence = Readonly<{
  sourceRef: string; originalSha256: string; bytesSha256: string | null;
  normalizedSha256: string | null; mimeType: string | null; status: "invalid_input" | "normalized";
}>;
type NativeImagePreparationResult =
  | { analysisDataUrl: string; evidence: NativeImagePreparationEvidence & { status: "normalized" } }
  | { analysisDataUrl: null; evidence: NativeImagePreparationEvidence & { status: "invalid_input" } };
export type MaterialAcquisitionResult = {
  status: AcquisitionStatus;
  envelope: FoodOperationEnvelope;
  sourceContext: FoodMaterialSourceContext;
  observations: Row[];
  decisions: FoodMaterialResolutionDecision[];
  acquisition: { capability: "MEAL_TEXT" | "MEAL_VISION" | null; attempted: boolean };
  /** Only the native inline audio path supplies this stage evidence. */
  transcription?: NativeTranscriptionEvidence;
  /** Only the native image grant provides this pre-extraction byte lineage. */
  imagePreparation?: NativeImagePreparationEvidence;
  /** Canonical R4 affected-only diagnostic: never a quantity/owner claim,
   * input to C2, or outbound/persisted clarification. */
  writtenAffectedClarifications?: ReadonlyArray<Readonly<{
    observationId: string; surfaceSpan: FoodAnchor;
    writtenMeasureForClarification: WrittenAffectedMeasure;
  }>>;
};
/** Inactive proposal only: exact existing operation and canonical held
 * observation evidence. This is not a question, receipt, accepted identity,
 * quantity/meal decision or a pending operation eligible for persistence. */
export type InactiveIngredientClarificationProposal = Readonly<{
  reason: "quantity_missing"; operationKey: string; ownerUserId: number; traceId: string;
  operation: NonNullable<FoodOperationEnvelope["mealOperation"]>;
  observationId: string; claimId: string;
  owner: Readonly<{ evidenceId: string; literal: string; anchor: FoodAnchor }>;
  ingredient: Readonly<{ evidenceId: string; literal: string; anchor: FoodAnchor }>;
  originalDigest: string; sourceContextDigest: string; operationContextDigest: string;
  revisions: FoodOperationEnvelope["revisions"];
  scalarProof: NonNullable<FoodLexicalMaterialResolutionDecision["scalarProof"]>;
}>;
/** R6 is emitted only by the explicitly selected, validated native text lane. */
export type LexicalMaterialAcquisitionResult = Omit<MaterialAcquisitionResult, "observations" | "decisions"> & {
  observations: FoodLexicalMaterialObservation[];
  decisions: FoodLexicalMaterialResolutionDecision[];
  clarificationProposal?: InactiveIngredientClarificationProposal;
};

/** Internal literal evidence only. No observation, decision, operation,
 * clarification, provider, storage or public response is authorized. */
export type NativeNeutralLiteralMetricResult = Omit<MaterialAcquisitionResult, "status" | "observations" | "decisions"> & {
  status: "neutral_literal_v1";
  observations: [];
  decisions: [];
  neutralAffectedMeasure: Readonly<{ surfaceSpan: FoodAnchor; measure: NeutralWrittenAffectedMeasure }>;
};

/** Called only after the active native operation and exact lexical replay
 * have been revalidated by acquireMaterialTurn. No second parser or role
 * inference: a canonical retained row must already prove the unique target. */
function deriveInactiveIngredientClarification(
  rows: readonly FoodLexicalMaterialObservation[], decisions: readonly FoodLexicalMaterialResolutionDecision[],
  sourceContext: FoodMaterialSourceContext, envelope: FoodOperationEnvelope,
  originalDigest: string, expectedLexicalDigest: string, lexicalAtUtc: string,
): InactiveIngredientClarificationProposal | null {
  if (rows.length !== 1 || decisions.length !== 1 || envelope.mealOperation === null ||
      sourceContext.ownerUserId !== envelope.ownerUserId || sourceContext.traceId !== envelope.traceId ||
      sourceContext.sources.length !== 1 || sourceContext.associations.length || sourceContext.independence.length)
    return null;
  const [textModality] = FOOD_INPUT_TYPES;
  const [source] = sourceContext.sources;
  const [row] = rows;
  const [decision] = decisions;
  const validatedSource = foodMaterialSourceContextSchema.safeParse(sourceContext);
  const validatedOperation = foodOperationEnvelopeSchema.safeParse(envelope);
  if (!validatedSource.success || !validatedOperation.success ||
      !parseFoodLexicalMaterialObservationBatch(rows, validatedSource.data).ok ||
      !foodLexicalMaterialResolutionDecisionSchema.safeParse(decision).success ||
      source.origin !== textModality || source.status !== availableSourceStatus.value ||
      row.modality !== textModality || row.rawInput !== source.rawText ||
      row.lexiconRevision !== envelope.revisions.lexicon ||
      decision.ownerUserId !== envelope.ownerUserId || decision.traceId !== envelope.traceId ||
      decision.materialState !== heldState.value ||
      !isDeepStrictEqual(decision.materialObservation, row) || !decision.scalarProof ||
      decision.scalarProof.lexicalAtUtc !== lexicalAtUtc ||
      decision.scalarProof.lexiconSnapshotDigest !== expectedLexicalDigest ||
      decision.sourceContextDigest !== createHash("sha256").update(JSON.stringify(validatedSource.data)).digest("hex") ||
      decision.operationContextDigest !== createHash("sha256").update(JSON.stringify(validatedOperation.data)).digest("hex"))
    return null;
  const scope = row.surfaceSpan.span;
  const raw = source.rawText;
  if (!scope || row.surfaceSpan.region !== null || row.surfaceSpan.sourceRef !== source.sourceRef ||
      scope.start !== raw.length - raw.trimStart().length || scope.end !== raw.trimEnd().length ||
      row.sourceScopes.length !== 1 || !isDeepStrictEqual(row.sourceScopes[0], row.surfaceSpan) ||
      row.associationId !== null || row.materialClaims.length !== 1 || row.clarificationEvidence !== null)
    return null;
  const [claim] = row.materialClaims;
  if (claim.kind !== ingredientClaimKind.value || claim.binding.status !== boundStatus.value ||
      claim.binding.ownerObservationId !== row.observationId || claim.amount !== null)
    return null;
  const owners = row.evidence.filter(evidence => evidence.field === lexicalSourceEvidenceField.enum["identity.foodName"] &&
    evidence.origin === textModality);
  const ingredients = row.evidence.filter(evidence => evidence.evidenceId === claim.ingredient.evidenceId &&
    evidence.field === ingredientEvidenceField.value && evidence.origin === textModality);
  const [owner] = owners;
  const [ingredient] = ingredients;
  if (owners.length !== 1 || ingredients.length !== 1 || !owner || !ingredient ||
      typeof owner.value !== "string" || typeof ingredient.value !== "string" ||
      owner.verified || ingredient.verified || owner.unit !== null || ingredient.unit !== null ||
      ingredient.value !== claim.ingredient.name || row.identityHints.foodName === null)
    return null;
  const ownerSpan = owner.anchor.span, ingredientSpan = ingredient.anchor.span;
  if (!ownerSpan || !ingredientSpan || owner.anchor.region !== null || ingredient.anchor.region !== null ||
      owner.anchor.sourceRef !== source.sourceRef || ingredient.anchor.sourceRef !== source.sourceRef ||
      ownerSpan.start < scope.start || ownerSpan.end > ingredientSpan.start || ingredientSpan.end > scope.end ||
      raw.slice(ownerSpan.start, ownerSpan.end) !== owner.value ||
      raw.slice(ingredientSpan.start, ingredientSpan.end) !== ingredient.value)
    return null;
  // A sole missing ingredient amount is not demonstrated when the whole
  // owner's measure is also absent. Do not spend it as the ingredient amount.
  const amounts = row.evidence.filter(evidence => evidence.field === wholeQuantityEvidenceField.value &&
    evidence.origin === textModality && evidence.value === row.quantityHints.value &&
    evidence.unit === row.quantityHints.unit && evidence.anchor.sourceRef === source.sourceRef &&
    evidence.anchor.region === null && evidence.anchor.span !== null &&
    evidence.anchor.span.start >= scope.start && evidence.anchor.span.end <= ownerSpan.start);
  if (row.quantityHints.value === null || row.quantityHints.unit === null || amounts.length !== 1) return null;
  return structuredClone({
    reason: "quantity_missing" as const, operationKey: envelope.idempotencyKey, ownerUserId: envelope.ownerUserId,
    traceId: envelope.traceId, operation: envelope.mealOperation, observationId: row.observationId, claimId: claim.claimId,
    owner: { evidenceId: owner.evidenceId, literal: owner.value, anchor: owner.anchor },
    ingredient: { evidenceId: ingredient.evidenceId, literal: ingredient.value, anchor: ingredient.anchor },
    originalDigest, sourceContextDigest: decision.sourceContextDigest, operationContextDigest: decision.operationContextDigest,
    revisions: envelope.revisions, scalarProof: decision.scalarProof,
  });
}

/** Transport DTO only. A model reports locations, raw OCR and visual
 * observations, never canonical ownership, context authority or nutrition.
 * JSON-schema and local validation derive from the same strict wire shape.
 */
const spanSchema = foodAnchorSchema.shape.span.unwrap();
const regionSchema = foodAnchorSchema.shape.region.unwrap();
const reportSchema = z.strictObject({
  textualOccurrences: z.array(z.strictObject({ sourceRef: z.string(), span: spanSchema })).max(100),
  ocrBlocks: z.array(z.strictObject({
    rawText: z.string(), region: regionSchema, identitySpan: spanSchema.nullable(),
    // Explicitly a packaging report, not consumed. The adapter also checks
    // its literal against canonical written metric grammar.
    packageMeasureSpan: spanSchema.nullable(),
    packageUnitSpan: spanSchema.nullable(),
  })).max(100),
  visualObservations: z.array(z.strictObject({
    name: z.string(), region: regionSchema, count: z.number().int().positive().nullable(),
  })).max(100),
});
const { $schema: _dialect, ...reportJsonSchema } = z.toJSONSchema(reportSchema, { target: "draft-7" });
type Report = z.infer<typeof reportSchema>;
type Capability = "MEAL_TEXT" | "MEAL_VISION";

function textAnchor(sourceRef: string, rawText: string, region: FoodAnchor["region"] = null): FoodAnchor {
  return { sourceRef, span: { start: 0, end: rawText.length }, region };
}
function unavailableRow(source: Source, modality: Row["modality"], lexiconRevision: string): Row {
  return baseRow(source, { sourceRef: source.sourceRef, span: null, region: null }, modality, lexiconRevision);
}
function baseRow(source: Source, anchor: FoodAnchor, modality: Row["modality"], lexiconRevision: string): Row {
  return {
    schemaVersion: FOOD_MULTISOURCE_MATERIAL_OBSERVATION_SCHEMA_VERSION, observationId: `${source.sourceRef}:observation`,
    modality, rawInput: source.rawText, normalizedInput: null,
    locale: { requested: null, effective: DEFAULT_FOOD_LOCALE, status: "defaulted" },
    surfaceSpan: anchor, sourceScopes: [anchor], associationId: null,
    identityHints: { foodName: null, brand: null, variant: null, preparation: [], qualifiers: [], barcode: null },
    quantityHints: { value: null, unit: null, servingText: null, visiblePackageQuantity: null, visiblePackageUnit: null },
    evidence: [], normalizationPath: [], alternatives: [],
    materialClaims: [], clarificationEvidence: null, unresolvedReason: "unknown_surface",
    lexiconRevision, interpreterVersion: null,
  };
}
function literalAt(rawText: string, span: NonNullable<FoodAnchor["span"]>) {
  // Shared schema subsequently rejects split UTF-16 boundaries. No rematching,
  // case-fold location recovery, or scanning to find a plausible substring.
  return span.end <= rawText.length && span.start < span.end ? rawText.slice(span.start, span.end) : null;
}
function withheldBareSpoon(row: Row): boolean {
  // Only the canonical producer's exact withheld source scope is examined.
  // Its quantity grammar may justify abstention, never a new quantity/owner.
  const span = row.surfaceSpan.span;
  if (row.rawInput === null || !span) return false;
  const literal = literalAt(row.rawInput, span);
  if (literal === null) return false;
  const evidence: FoodQuantitySourceSpans = {};
  const quantity = readQuantity(literal, [], true, evidence);
  return isUnqualifiedSpoonUnit(quantity.unit) && quantity.value !== null &&
    evidence.quantity !== undefined && literalAt(literal, evidence.quantity) !== null;
}
function reportEvidence(row: Row, field: string, value: string | number, unit: string | null,
  origin: "vision" | "ocr", anchor: FoodAnchor) {
  row.evidence.push({ evidenceId: `${row.observationId}:e:${row.evidence.length}`, field, value, unit,
    origin, verified: false, confidence: null, sourceId: null, anchor });
}
function appendImageReports(turn: SourceTurn, imageRef: string, report: Report,
  sources: Source[], rows: Row[]): boolean {
  if (!report.ocrBlocks.length && !report.visualObservations.length) return false;
  const imageSource: Source = { sourceRef: imageRef, origin: "vision", status: availableSourceStatus.value, rawText: null };
  sources.push(imageSource);
  for (const [index, block] of report.ocrBlocks.entries()) {
    if (!block.rawText.trim() || block.rawText.length > FOOD_CONTRACT_LIMITS.rawText ||
        Buffer.from(block.rawText, "utf8").toString("utf8") !== block.rawText) return false;
    const source: Source = {
      sourceRef: ref(turn, `ocr:${index}:${imageRef}`), origin: "ocr", status: availableSourceStatus.value,
      rawText: block.rawText, region: block.region, mediaSourceRef: imageRef,
    };
    sources.push(source);
    const row = baseRow(source, textAnchor(source.sourceRef, block.rawText, block.region), "image", turn.operation.revisions.lexicon);
    if (block.identitySpan) {
      const name = literalAt(block.rawText, block.identitySpan);
      if (!name?.trim() || name.length > FOOD_CONTRACT_LIMITS.nameText) return false;
      row.identityHints.foodName = name;
      reportEvidence(row, "identity.foodName", name, null, "ocr",
        { sourceRef: source.sourceRef, span: block.identitySpan, region: block.region });
    }
    if (block.packageMeasureSpan || block.packageUnitSpan) {
      if (!block.packageMeasureSpan || !block.packageUnitSpan) return false;
      const written = literalAt(block.rawText, block.packageMeasureSpan);
      const unitLiteral = literalAt(block.rawText, block.packageUnitSpan);
      const metric = written && readWrittenMetricPhrase({
        text: written, start: block.packageMeasureSpan.start, end: block.packageMeasureSpan.end,
      }, []);
      // The canonical parser proves the complete written metric and its
      // canonical unit. The DTO must identify the exact literal suffix, not
      // use the canonical spelling as a substitute for the original bytes.
      if (!metric || metric.writtenNominal !== null ||
          metric.measure.start !== block.packageMeasureSpan.start ||
          metric.measure.end !== block.packageMeasureSpan.end ||
          block.packageUnitSpan.start !== metric.measure.end - metric.measure.unit.length ||
          block.packageUnitSpan.end !== metric.measure.end ||
          unitLiteral !== metric.measure.text.slice(-metric.measure.unit.length)) return false;
      row.quantityHints.visiblePackageQuantity = metric.measure.value;
      row.quantityHints.visiblePackageUnit = metric.measure.unit;
      reportEvidence(row, "quantity.visiblePackageQuantity", metric.measure.value, metric.measure.unit, "ocr",
        { sourceRef: source.sourceRef, span: block.packageMeasureSpan, region: block.region });
      reportEvidence(row, "quantity.visiblePackageUnit", metric.measure.unit, null, "ocr",
        { sourceRef: source.sourceRef, span: block.packageUnitSpan, region: block.region });
    }
    rows.push(row);
  }
  for (const [index, item] of report.visualObservations.entries()) {
    if (!item.name.trim() || item.name.length > FOOD_CONTRACT_LIMITS.nameText ||
        Buffer.from(item.name, "utf8").toString("utf8") !== item.name ||
        item.count !== null && item.count > 5000) return false;
    const anchor = { sourceRef: imageRef, span: null, region: item.region };
    const row = baseRow(imageSource, anchor, "image", turn.operation.revisions.lexicon);
    row.observationId = `${imageRef}:visual:${index}`;
    row.identityHints.foodName = item.name;
    reportEvidence(row, "identity.foodName", item.name, null, "vision", anchor);
    if (item.count !== null) {
      row.quantityHints.value = item.count;
      row.quantityHints.unit = "un";
      reportEvidence(row, "quantity.value", item.count, "un", "vision", anchor);
    }
    rows.push(row);
  }
  return true;
}
function completeTextReports(rows: readonly Pick<Row, "surfaceSpan">[], report: Report): boolean {
  // A provider cannot introduce or erase an occurrence. R4 owns material
  // semantics and exact boundaries; the transport reports whole source scopes.
  const scopes = rows.flatMap(row => row.surfaceSpan.span ? [{
    sourceRef: row.surfaceSpan.sourceRef, span: row.surfaceSpan.span,
  }] : []);
  const keys = (items: typeof scopes) => items.map(item =>
    JSON.stringify([item.sourceRef, item.span.start, item.span.end])).sort();
  return JSON.stringify(keys(scopes)) === JSON.stringify(keys(report.textualOccurrences));
}
async function acquireReport(capability: Capability, input: AiProviderTextRequest["input"],
  providerFactories: AiProviderFactoryMap, env: NodeJS.ProcessEnv,
  webGrant: NativeWebDraftGrant | null, ownerUserId: number, ensureVerified?: () => Promise<void>): Promise<{ report: Report | null; attempted: boolean }> {
  const config = resolveCapabilityConfig(capability, env);
  const observability = { origin: "system" as const,
    flow: capability === "MEAL_VISION" ? "meal_vision_extraction" as const : "meal_text_extraction" as const };
  if (!config.primary || config.state === "disabled" || config.state === "invalid") {
    await observeUnavailableResolvedCapability(config, observability, null);
    return { report: null, attempted: false };
  }
  // Inactive preparation is not permitted to bypass live usage governance,
  // submit billable requests, or persist telemetry via the default sink.
  // The sole scoped exception is an actual native Web grant bound to the
  // data-only transport in this inactive path. A live gate always refuses;
  // arbitrary attribution scope still refuses. No scope is cleared/replaced.
  if (getAiUsageGate() || getCurrentAiUsageScope() &&
      (!webGrant || !isNativeWebDraftGrantActive(webGrant, ownerUserId)))
    return { report: null, attempted: false };
  let attempted = false;
  try {
    const result = await executeResolvedCapability(config, async attempt => {
      if (webGrant && !isNativeWebDraftGrantActive(webGrant, ownerUserId))
        throw new TypeError("Native Web draft authority lost");
      if (ensureVerified) await ensureVerified();
      attempted = true;
      const response = await createDomainTextResponse(attempt.provider, {
        model: attempt.model,
        instructions: "Inventarie somente ocorrências nas fontes originais, sem calcular nutrição, inferir vínculos entre fontes ou usar memória como alimento. Retorne spans UTF-16 [start,end) por fonte textual, inclusive trechos pendentes. Para imagem reporte blocos OCR literais com região normalizada, spans de identidade e de medida de embalagem apenas quando legíveis, e observações visuais com região e contagem inteira somente quando visível. Sem fonte ou ocorrência identificável, use listas vazias. Não atribua consumo a embalagem.",
        input,
        format: { type: "json_schema", name: "material_acquisition_r5", schema: reportJsonSchema, strict: true },
      }, { signal: attempt.signal });
      if (webGrant && !isNativeWebDraftGrantActive(webGrant, ownerUserId))
        throw new TypeError("Native Web draft authority lost");
      if (ensureVerified) await ensureVerified();
      const parsed = reportSchema.safeParse(parseJsonOutput(response));
      if (!parsed.success) throw new AiOperationalError("Invalid material acquisition payload", undefined, "invalid_payload");
      return parsed.data;
    }, { providerFactories, observability, observabilitySink: null });
    return { report: result.value, attempted };
  } catch {
    return { report: null, attempted };
  }
}

/** An authenticated original image is decoded and normalized by the existing
 * analysis codec. This stage supplies bytes, never semantic observations. */
async function prepareNativeImage(
  inline: NonNullable<NonNullable<SourceTurn["image"]>["inline"]>,
  sourceRef: string, originalSha256: string, assertActive: () => void | Promise<void>,
): Promise<NativeImagePreparationResult> {
  await assertActive();
  const invalid = { sourceRef, originalSha256, bytesSha256: null, normalizedSha256: null,
    mimeType: null, status: "invalid_input" } as const;
  const prefix = `data:${inline.mimeType};base64,`;
  const payload = inline.base64.startsWith(prefix) ? inline.base64.slice(prefix.length) : inline.base64;
  const bytes = decodeBase64Strict(payload);
  if (!bytes?.length) return { analysisDataUrl: null, evidence: invalid };
  const inspected = { ...invalid, bytesSha256: createHash("sha256").update(bytes).digest("hex") };
  try {
    const normalized = await normalizeVerifiedInlineImage(bytes, inline.mimeType);
    await assertActive();
    const analysisDataUrl = `data:${normalized.mimeType};base64,${normalized.buffer.toString("base64")}`;
    if (analysisDataUrl.length > 12_000_000)
      return { analysisDataUrl: null, evidence: inspected };
    return { analysisDataUrl, evidence: { ...inspected, mimeType: normalized.mimeType,
      normalizedSha256: createHash("sha256").update(normalized.buffer).digest("hex"), status: "normalized" } };
  } catch {
    await assertActive();
    return { analysisDataUrl: null, evidence: inspected };
  }
}

/** Native inline audio is a separate governed capability from R5 extraction.
 * The data-only handle owns all factories; no provider URL or live sink. */
async function acquireNativeInlineTranscript(
  inline: NonNullable<NonNullable<SourceTurn["audio"]>["inline"]>,
  sourceRef: string, originalSha256: string, assertActive: () => void | Promise<void>,
  factories: AiProviderFactoryMap, env: NodeJS.ProcessEnv,
): Promise<NativeTranscriptionResult> {
  await assertActive();
  const file = prepareInlineAudioFile({ audioBase64: inline.base64, mimeType: inline.mimeType });
  const initial = { sourceRef, originalSha256, bytesSha256: null, mimeType: null,
    transcriptSha256: null, attempted: false } as const;
  if ("error" in file) return { text: null, failureStatus: "invalid_acquisition", evidence: { ...initial, status: "invalid_input" } };
  const bytesSha256 = createHash("sha256").update(new Uint8Array(await file.arrayBuffer())).digest("hex");
  await assertActive();
  const decoded = { ...initial, bytesSha256, mimeType: file.type };
  const config = resolveCapabilityConfig("TRANSCRIPTION", env);
  if (config.state !== "ready" && config.state !== "degraded")
    return { text: null, failureStatus: "source_unavailable", evidence: { ...decoded, status: "unavailable" } };
  let attempted = false;
  try {
    const result = await executeResolvedCapability(config, async attempt => {
      await assertActive();
      attempted = true;
      const response = await createDomainAudioTranscription(attempt.provider,
        { file, model: attempt.model, language: "pt" }, { signal: attempt.signal });
      await assertActive();
      return response;
    }, { providerFactories: factories, observability: { origin: "system", flow: "voice_transcription" },
      observabilitySink: null, validateResult: value => {
        if (!isUsefulTranscriptionText(value.text) || value.text.length > FOOD_CONTRACT_LIMITS.rawText ||
            Buffer.from(value.text, "utf8").toString("utf8") !== value.text)
          throw new AiOperationalError("Invalid transcription for material source", undefined, "invalid_payload");
      } });
    await assertActive();
    const text = result.value.text;
    return { text, evidence: { ...decoded, attempted, status: "transcribed",
      transcriptSha256: createHash("sha256").update(text).digest("hex") } };
  } catch {
    await assertActive();
    return { text: null, failureStatus: "source_unavailable", evidence: { ...decoded, attempted, status: "unavailable" } };
  }
}

/** Actual inactive product capability. All source and context reads are
 * adapter-owned and read-only; no code short-circuits to V1. The return is
 * a provisional material batch and domain decisions, never an accepted meal.
 */
type MaterialAcquisitionDependencies = {
  contextReader: MaterialContextReader;
  lexicon: LinguisticLexiconStore;
  knowledge: FoodKnowledgeStore;
  sourceReader: MaterialOriginalTurnReader;
  /** Module-owned data-only transport; never an arbitrary SDK factory. */
  syntheticTransport: MaterialSyntheticTransport;
  /** Authenticated operation clock, distinct from original event time. */
  now: Date;
  skipCommercialNutritionSearch?: boolean;
  materialContractVersion?: typeof FOOD_MULTISOURCE_MATERIAL_OBSERVATION_SCHEMA_VERSION;
  neutralLiteralMetric?: never;
};
type LexicalMaterialAcquisitionDependencies = Omit<MaterialAcquisitionDependencies,
  "materialContractVersion" | "skipCommercialNutritionSearch"> & {
  /** Trusted internal composition only; never part of sourceTurnSchema. */
  materialContractVersion: typeof FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION;
  skipCommercialNutritionSearch: true;
};
type NeutralLexicalMaterialAcquisitionDependencies = Omit<LexicalMaterialAcquisitionDependencies, "neutralLiteralMetric"> & {
  /** An explicit request for the internal diagnostic, never source authority. */
  neutralLiteralMetric: typeof NEUTRAL_LITERAL_METRIC_TEXT;
};
export function acquireMaterialTurn(
  input: unknown, authenticatedOwnerUserId: number, deps: NeutralLexicalMaterialAcquisitionDependencies,
): Promise<MaterialAcquisitionResult | NativeNeutralLiteralMetricResult>;
export function acquireMaterialTurn(
  input: unknown, authenticatedOwnerUserId: number, deps: LexicalMaterialAcquisitionDependencies,
): Promise<MaterialAcquisitionResult | LexicalMaterialAcquisitionResult>;
export function acquireMaterialTurn(
  input: unknown, authenticatedOwnerUserId: number, deps: MaterialAcquisitionDependencies,
): Promise<MaterialAcquisitionResult>;
export async function acquireMaterialTurn(
  input: unknown, authenticatedOwnerUserId: number,
  deps: MaterialAcquisitionDependencies | LexicalMaterialAcquisitionDependencies | NeutralLexicalMaterialAcquisitionDependencies,
): Promise<MaterialAcquisitionResult | LexicalMaterialAcquisitionResult | NativeNeutralLiteralMetricResult> {
  const turn = sourceTurnSchema.parse(input);
  const offeredContractVersion = deps.materialContractVersion;
  const contractVersion = offeredContractVersion === undefined
    ? FOOD_MULTISOURCE_MATERIAL_OBSERVATION_SCHEMA_VERSION : offeredContractVersion;
  const lexicalRequested = contractVersion === FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION;
  const requestedLexicalSuppression = lexicalRequested ? deps.skipCommercialNutritionSearch : undefined;
  if (contractVersion !== FOOD_MULTISOURCE_MATERIAL_OBSERVATION_SCHEMA_VERSION && !lexicalRequested)
    throw new TypeError("Material acquisition contract version");
  if (!Number.isSafeInteger(authenticatedOwnerUserId) || authenticatedOwnerUserId <= 0 ||
      turn.operation.ownerUserId !== authenticatedOwnerUserId ||
      turn.operation.conversationRef === null || turn.operation.turnRef === null ||
      !turn.text && !turn.audio && !turn.image) throw new TypeError("Material acquisition authority");
  // Pin every reference before the first suspension, including the
  // independently authenticated source reader. The data-only handle is
  // consumable exactly once; an object shaped like a handle is insufficient.
  const admittedReader = deps.sourceReader;
  const verifiedGrant = verifiedGrantForSourceReader(admittedReader);
  if (!verifiedGrant && isCurrentVerifiedSourceScopeActive())
    throw new TypeError("Native verified source reader required");
  const webBinding = nativeWebBindingForReader(admittedReader);
  const webGrant = webBinding?.grant ?? null;
  const waClarification = nativeWhatsAppClarificationBindingForReader(admittedReader);
  if (waClarification && (!verifiedGrant || webGrant || waClarification.contextReader !== deps.contextReader ||
      !turn.text || turn.audio || turn.image || getAiUsageGate() || getCurrentAiUsageScope()))
    throw new TypeError("Native WhatsApp clarification composition mismatch");
  const offeredNeutralLiteralMetric = deps.neutralLiteralMetric;
  const neutralLiteralMetric = webBinding?.neutralLiteralMetric === NEUTRAL_LITERAL_METRIC_TEXT;
  if (offeredNeutralLiteralMetric !== webBinding?.neutralLiteralMetric ||
      offeredNeutralLiteralMetric !== undefined && offeredNeutralLiteralMetric !== NEUTRAL_LITERAL_METRIC_TEXT)
    throw new TypeError("Native neutral literal mode mismatch");
  if (neutralLiteralMetric && (!lexicalRequested || !webGrant || waClarification || verifiedGrant ||
      !turn.text || turn.audio || turn.image || turn.operation.mealOperation !== null))
    throw new TypeError("Native neutral literal composition mismatch");
  const boundTerminalAdapter = waClarification?.adapter ?? webBinding?.terminalMetricAdapter;
  const loadOwnedTerminalSnapshot = waClarification?.loadSnapshot ?? webBinding?.loadTerminalMetricSnapshot;
  if (boundTerminalAdapter && (!lexicalRequested || deps.lexicon !== boundTerminalAdapter || !loadOwnedTerminalSnapshot))
    throw new TypeError("Native lexical composition mismatch");
  if (!webGrant && isNativeWebDraftScopeActive()) throw new TypeError("Native Web draft source reader required");
  const nativeInline = turn.audio?.inline;
  const nativeAudioAdmitted = webBinding?.admitsInlineAudio === true;
  const verifiedAudioAdmitted = verifiedGrant !== null && verifiedReaderAdmitsInlineAudio(admittedReader);
  const nativeImage = turn.image?.inline;
  const nativeImageAdmitted = webBinding?.admitsInlineImage === true;
  const verifiedImageAdmitted = verifiedGrant !== null && verifiedReaderAdmitsInlineImage(admittedReader);
  if (nativeInline && !(webGrant && nativeAudioAdmitted || verifiedAudioAdmitted))
    throw new TypeError("Native audio source required");
  if (verifiedAudioAdmitted && (!nativeInline || turn.text || turn.image || getAiUsageGate() || getCurrentAiUsageScope()))
    throw new TypeError("Native WhatsApp audio source conflict");
  if (nativeImage && !(webGrant && nativeImageAdmitted || verifiedImageAdmitted))
    throw new TypeError("Native image source required");
  if (verifiedImageAdmitted && (!nativeImage || turn.audio || getAiUsageGate() || getCurrentAiUsageScope()))
    throw new TypeError("Native WhatsApp image source conflict");
  if (webGrant && (verifiedGrant || webBinding?.contextReader !== deps.contextReader ||
      (turn.text !== undefined) !== webBinding?.admitsText ||
      (turn.audio !== undefined) !== nativeAudioAdmitted || (nativeInline !== undefined) !== nativeAudioAdmitted ||
      (turn.image !== undefined) !== nativeImageAdmitted || (nativeImage !== undefined) !== nativeImageAdmitted))
    throw new TypeError("Native Web draft source conflict");
  // Existing Web R6 remains unchanged. Only the selected verified text
  // WhatsApp clarification lane can now consume the same canonical replay.
  // Default WhatsApp, mixed/visual sources and caller transcripts stay excluded.
  if (lexicalRequested && (requestedLexicalSuppression !== true ||
      (!waClarification && (!webGrant || turn.image || verifiedGrant ||
        !(webBinding?.admitsText && turn.text && !turn.audio ||
          nativeAudioAdmitted && nativeInline && turn.audio?.transcript === null &&
          turn.audio.confidence === undefined && !turn.text)))))
    throw new TypeError("Native lexical acquisition requires an admitted scalar source and local-only policy");
  const assertWeb = () => {
    if (webGrant && !isNativeWebDraftGrantActive(webGrant, authenticatedOwnerUserId))
      throw new TypeError("Native Web draft authority lost");
  };
  assertWeb();
  const dispatch = consumeMaterialSyntheticTransport(deps.syntheticTransport);
  if (!dispatch || lexicalRequested && dispatch.externalLookup !== undefined)
    throw new TypeError("Material acquisition transport authority");
  const readOriginal = admittedReader.readOriginalTurn.bind(admittedReader);
  const contextReader = { readSource: deps.contextReader.readSource.bind(deps.contextReader) };
  const lexicalRead = boundTerminalAdapter ? undefined : deps.lexicon.load.bind(deps.lexicon);
  const readLocal = deps.knowledge.readLocal.bind(deps.knowledge);
  const readPending = deps.knowledge.readPendingEvidence.bind(deps.knowledge);
  const knowledge: FoodKnowledgeStore = {
    readLocal: verifiedGrant || webGrant ? async request => {
      if (verifiedGrant) await ensureCurrentVerifiedSourceAllowed(verifiedGrant);
      assertWeb();
      const result = await readLocal(request);
      if (verifiedGrant) await ensureCurrentVerifiedSourceAllowed(verifiedGrant);
      assertWeb();
      return result;
    } : readLocal,
    readPendingEvidence: verifiedGrant || webGrant ? async request => {
      if (verifiedGrant) await ensureCurrentVerifiedSourceAllowed(verifiedGrant);
      assertWeb();
      const result = await readPending(request);
      if (verifiedGrant) await ensureCurrentVerifiedSourceAllowed(verifiedGrant);
      assertWeb();
      return result;
    } : readPending,
    stagePendingEvidence: async () => false,
  };
  const skipCommercialNutritionSearch = lexicalRequested ? requestedLexicalSuppression : deps.skipCommercialNutritionSearch ?? true;
  if (typeof skipCommercialNutritionSearch !== "boolean") throw new TypeError("Material acquisition commercial policy");
  const occurredAt = new Date(turn.occurredAtUtc);
  const now = deps.now instanceof Date ? new Date(deps.now.getTime()) : new Date(NaN);
  if (!Number.isFinite(now.getTime()) || occurredAt.getTime() > now.getTime())
    throw new TypeError("Material acquisition clock authority");
  const lexicalAtUtc = now.toISOString();
  const scope = Object.freeze({ ownerUserId: authenticatedOwnerUserId, traceId: turn.operation.traceId,
    conversationRef: turn.operation.conversationRef, turnRef: turn.operation.turnRef });
  let admission: Awaited<ReturnType<MaterialOriginalTurnReader["readOriginalTurn"]>>;
  if (verifiedGrant) await ensureCurrentVerifiedSourceAllowed(verifiedGrant);
  assertWeb();
  try { admission = structuredClone(await readOriginal({ ...scope, admissionAtUtc: lexicalAtUtc })); }
  catch { throw new TypeError("Material original source unavailable"); }
  // Check original reader bytes AND pre-existing digest AND the offered turn.
  // No context, provider, lexical or governed lookup is reached on mismatch.
  if (!admission || !originalSourceDigestSchema.safeParse(admission.sha256).success)
    throw new TypeError("Material original source authority");
  let originalDigest: string;
  try { originalDigest = digestOriginalMaterialTurn(admission.original); }
  catch { throw new TypeError("Material original source authority"); }
  if (admission.sha256 !== originalDigest || originalDigest !== digestOriginalMaterialTurn(turn))
    throw new TypeError("Material original source authority");
  if (verifiedGrant) await ensureCurrentVerifiedSourceAllowed(verifiedGrant);
  assertWeb();
  const context = await readMaterialContext(contextReader, scope, now, occurredAt);
  if (verifiedGrant) await ensureCurrentVerifiedSourceAllowed(verifiedGrant);
  assertWeb();
  const envelope = foodOperationEnvelopeSchema.parse({ ...turn.operation, contextSources: context.contextSources });
  const sources: Source[] = [], rows: Row[] = [];
  const writtenAffectedClarifications: NonNullable<MaterialAcquisitionResult["writtenAffectedClarifications"]>[number][] = [];
  const sourceContext: FoodMaterialSourceContext = {
    traceId: envelope.traceId, ownerUserId: authenticatedOwnerUserId, sources, associations: [], independence: [],
  };
  const imageRef = turn.image ? ref(turn, `image:${turn.image.sourceRef}`) : null;
  let transcription: NativeTranscriptionEvidence | undefined;
  let imagePreparation: NativeImagePreparationEvidence | undefined;
  let analysisDataUrl = turn.image?.analysisDataUrl;
  const disposition = (status: AcquisitionStatus, capability: Capability | null, attempted: boolean,
    decisions: FoodMaterialResolutionDecision[] = []): MaterialAcquisitionResult => ({
    status, envelope, sourceContext, observations: rows, decisions, acquisition: { capability, attempted },
    ...(transcription ? { transcription } : {}),
    ...(imagePreparation ? { imagePreparation } : {}),
    ...(writtenAffectedClarifications.length ? { writtenAffectedClarifications } : {}),
  });
  const missingImage = () => {
    if (!imageRef) return;
    const source: Source = { sourceRef: imageRef, origin: "vision", status: unavailableSourceStatus.value, rawText: null };
    sources.push(source);
    rows.push(unavailableRow(source, "image", envelope.revisions.lexicon));
  };
  // A failed native media stage must not erase another admitted source.
  // Keep its literal scope pending without inferring a fact or using an
  // absent derivative. This is still before R4 and meal extraction.
  const retainUnresolvedScalarSources = () => {
    for (const source of sources) {
      const modality = source.origin === "text" ? "text" : "audio_transcript";
      rows.push(baseRow(source, source.rawText === null ? { sourceRef: source.sourceRef, span: null, region: null } :
        textAnchor(source.sourceRef, source.rawText), modality, envelope.revisions.lexicon));
    }
  };
  const mediaFailure = (status: AcquisitionStatus) => {
    retainUnresolvedScalarSources();
    missingImage();
    return disposition(parseFoodMultisourceMaterialObservationBatch(rows, sourceContext).ok ? status :
      "invalid_acquisition", null, false);
  };
  if (turn.text) sources.push({ sourceRef: ref(turn, "text"), origin: "text", status: availableSourceStatus.value, rawText: turn.text });
  if (nativeInline && (webGrant || verifiedAudioAdmitted) && turn.audio) {
    const sourceRef = ref(turn, `transcript:${turn.audio.sourceRef}`);
    const assertAudio = async () => {
      if (getAiUsageGate()) throw new TypeError("Native audio authority lost");
      assertWeb();
      if (verifiedGrant) {
        if (getCurrentAiUsageScope()) throw new TypeError("Native WhatsApp audio scope conflict");
        await ensureCurrentVerifiedSourceAllowed(verifiedGrant);
      }
    };
    const acquired = await acquireNativeInlineTranscript(nativeInline, sourceRef, originalDigest, assertAudio,
      dispatch.factories, dispatch.configuration);
    await assertAudio();
    transcription = acquired.evidence;
    const source: Source = acquired.text === null
      ? { sourceRef, origin: "transcription", status: unavailableSourceStatus.value, rawText: null }
      : { sourceRef, origin: "transcription", status: availableSourceStatus.value, rawText: acquired.text };
    sources.push(source);
    if (acquired.text === null) return mediaFailure(acquired.failureStatus);
  } else if (turn.audio) sources.push(turn.audio.transcript?.trim() ?
    { sourceRef: ref(turn, `transcript:${turn.audio.sourceRef}`), origin: "transcription", status: availableSourceStatus.value,
      rawText: turn.audio.transcript, ...(turn.audio.confidence !== undefined ? { transcriptionConfidence: turn.audio.confidence } : {}) } :
    { sourceRef: ref(turn, `transcript:${turn.audio.sourceRef}`), origin: "transcription", status: unavailableSourceStatus.value, rawText: null });
  if (nativeImage && (webGrant || verifiedImageAdmitted) && imageRef) {
    const assertImage = async () => {
      if (getAiUsageGate()) throw new TypeError("Native image authority lost");
      assertWeb();
      if (verifiedGrant) {
        if (getCurrentAiUsageScope()) throw new TypeError("Native WhatsApp image scope conflict");
        await ensureCurrentVerifiedSourceAllowed(verifiedGrant);
      }
    };
    const prepared = await prepareNativeImage(nativeImage, imageRef, originalDigest, assertImage);
    await assertImage();
    imagePreparation = prepared.evidence;
    if (prepared.analysisDataUrl === null) return mediaFailure("invalid_acquisition");
    analysisDataUrl = prepared.analysisDataUrl;
  }
  let entries: Awaited<ReturnType<LinguisticLexiconStore["load"]>>;
  let pinnedLexicon: LinguisticLexiconStore;
  try {
    if (loadOwnedTerminalSnapshot) {
      const owned = await loadOwnedTerminalSnapshot();
      entries = owned.entries;
      pinnedLexicon = owned.reader;
    } else {
      if (!lexicalRead) throw new TypeError("Material lexical source unavailable");
      entries = structuredClone(await lexicalRead({ locale: DEFAULT_FOOD_LOCALE, ownerUserId: authenticatedOwnerUserId,
        revision: envelope.revisions.lexicon, now: new Date(now.getTime()) }));
      if (entries.length > 5000) throw new TypeError("Material lexical snapshot limit");
      pinnedLexicon = createPinnedLinguisticReader(entries, {
        ownerUserId: authenticatedOwnerUserId, revision: envelope.revisions.lexicon, lexicalAtUtc,
      });
    }
  } catch {
    assertWeb();
    retainUnresolvedScalarSources();
    missingImage();
    return disposition("source_unavailable", null, false);
  }
  if (verifiedGrant) await ensureCurrentVerifiedSourceAllowed(verifiedGrant);
  assertWeb();
  const originalTextSource = sources.length === 1 && sources[0].origin === "text" &&
    sources[0].status === availableSourceStatus.value ? sources[0] : null;
  const nativeOriginalText = loadOwnedTerminalSnapshot
    ? Object.freeze({ reader: admittedReader, originalDigest }) : undefined;
  const originalTextProof = nativeOriginalText && originalTextSource ? {
    originalDigest, operation: envelope, sourceRef: originalTextSource.sourceRef,
    rawText: originalTextSource.rawText, lexicalAtUtc,
  } : null;
  const expectedLexicalDigest = nativeOriginalText ? createHash("sha256").update(JSON.stringify(entries)).digest("hex") : null;
  const webLexicalDigest = () => nativeOriginalText && originalTextProof
    ? nativeWebTerminalMetricSnapshotDigest(nativeOriginalText.reader, originalTextProof, pinnedLexicon) : null;
  const waLexicalDigest = () => waClarification && originalTextProof
    ? waClarification.snapshotDigest(originalTextProof, pinnedLexicon) : Promise.resolve(null);
  const webOperationProven = () => !!nativeOriginalText && !!originalTextProof &&
    matchesNativeWebClarificationOperation(nativeOriginalText.reader, originalTextProof);
  // Preserve the synchronous Web grant checks; only the selected WhatsApp
  // lane suspends for persistent-claim/source revalidation.
  if (nativeOriginalText && (waClarification ? await waLexicalDigest() : webLexicalDigest()) !== expectedLexicalDigest)
    throw new TypeError("Native original text lexical authority lost");
  const operationProven = waClarification
    ? expectedLexicalDigest !== null && await waLexicalDigest() === expectedLexicalDigest : webOperationProven();
  const boundAffirmation = operationProven ? BOUND_UNMEASURED_AFFIRMATION : undefined;
  assertWeb();
  if (neutralLiteralMetric) {
    // This pre-extraction diagnostic is not an R6 observation or a scalar
    // replay. Only the existing admitted native reader owns these bytes.
    const checkedSource = foodMaterialSourceContextSchema.safeParse(sourceContext);
    if (!originalTextSource || !originalTextProof || !nativeOriginalText || expectedLexicalDigest === null ||
        envelope.mealOperation !== null || operationProven ||
        !checkedSource.success || !isDeepStrictEqual(sourceContext, checkedSource.data) ||
        sourceContext.associations.length || sourceContext.independence.length ||
        webLexicalDigest() !== expectedLexicalDigest) throw new TypeError("Native neutral literal authority");
    const affected = await diagnoseNeutralLiteralMeasure({
      rawText: originalTextSource.rawText, sourceRef: originalTextSource.sourceRef,
      modality: "text", ownerUserId: authenticatedOwnerUserId,
      lexiconRevision: envelope.revisions.lexicon, now: new Date(now.getTime()),
    }, pinnedLexicon, NEUTRAL_LITERAL_METRIC_TEXT);
    assertWeb();
    if (webLexicalDigest() !== expectedLexicalDigest) throw new TypeError("Native neutral literal authority lost");
    const measure = affected && affected.surfaceSpan.sourceRef === originalTextSource.sourceRef
      ? parseNeutralWrittenAffectedMeasure(affected.measure, originalTextSource.rawText, affected.surfaceSpan)
      : null;
    // No fallback into ordinary extraction or C2 on refusal.
    if (!affected || !measure) return disposition("source_conflict", null, false);
    assertWeb();
    return {
      ...disposition("source_conflict", null, false),
      status: "neutral_literal_v1", observations: [], decisions: [],
      neutralAffectedMeasure: { surfaceSpan: affected.surfaceSpan, measure },
    };
  }
  let textualUnproven = false, textualUnavailable = false;
  let lexicalProjection: FoodLexicalMaterialObservation[] | null = null;
  const withheldRows: Row[] = [];
  for (const source of sources) {
    if (source.origin !== "text" && source.origin !== "transcription") continue;
    const modality = source.origin === "text" ? "text" : "audio_transcript";
    if (source.status !== availableSourceStatus.value) {
      rows.push(unavailableRow(source, modality, envelope.revisions.lexicon));
      continue;
    }
    let produced: Awaited<ReturnType<typeof diagnoseFoodMaterialClarificationEvidence>>;
    assertWeb();
    try { produced = await diagnoseFoodMaterialClarificationEvidence({
      rawText: source.rawText, sourceRef: source.sourceRef, modality, ownerUserId: authenticatedOwnerUserId,
      lexiconRevision: envelope.revisions.lexicon, now: new Date(now.getTime()),
      ...(source.origin === "transcription" && source.transcriptionConfidence !== undefined
        ? { transcriptionConfidence: source.transcriptionConfidence } : {}),
    }, pinnedLexicon, nativeOriginalText ? GOVERNED_TERMINAL_METRIC_TEXT : undefined, boundAffirmation); } catch {
      assertWeb();
      textualUnavailable = true;
      rows.push(baseRow(source, textAnchor(source.sourceRef, source.rawText), modality, envelope.revisions.lexicon));
      continue;
    }
    assertWeb();
    const affected = "affected" in produced ? produced.affected : [];
    const proven = produced.ok ? produced.observations : "observations" in produced ?
      [...produced.observations, ...affected.flatMap(item => item.pendingObservation ? [item.pendingObservation] : [])] : [];
    if (!produced.ok) textualUnproven = true;
    if (lexicalRequested && produced.ok) {
      // Preserve all actual R4 rows, including hypotheses, with the same
      // snapshot and clock used to produce them. No R5-to-R6 conversion.
      try { lexicalProjection = produced.observations.map(row =>
        projectFoodLexicalMaterialObservation(row, entries, authenticatedOwnerUserId, now)); }
      catch { lexicalProjection = null; }
    }
    const projected = proven.map((row): Row => ({ ...row, schemaVersion: FOOD_MULTISOURCE_MATERIAL_OBSERVATION_SCHEMA_VERSION,
      sourceScopes: [row.surfaceSpan], associationId: null }));
    // R4 may withhold a literal scope without a full pending observation
    // (e.g. an unmeasured constituent). Keep that exact disposition even
    // when an independent sibling is proven. Never invent a material fact.
    const withheld = affected.filter(item => !item.pendingObservation).map((item): Row => {
      // R4 has already checked these exact measure/nominal anchors against
      // the original affected span. Retain the descriptor, not a new row or
      // material claim; the placeholder below still has no owner or quantity.
      if (item.writtenMeasureForClarification) writtenAffectedClarifications.push({
        observationId: item.observationId, surfaceSpan: item.surfaceSpan,
        writtenMeasureForClarification: item.writtenMeasureForClarification,
      });
      return { ...baseRow(source, item.surfaceSpan, modality, envelope.revisions.lexicon),
        observationId: item.observationId };
    });
    withheldRows.push(...withheld);
    if (withheld.length) {
      projected.push(...withheld);
      projected.sort((left, right) => (left.surfaceSpan.span?.start ?? -1) - (right.surfaceSpan.span?.start ?? -1));
    }
    rows.push(...projected);
    if (!projected.length) rows.push(baseRow(source, textAnchor(source.sourceRef, source.rawText), modality, envelope.revisions.lexicon));
  }
  if (textualUnavailable) {
    missingImage();
    return disposition("source_unavailable", null, false);
  }
  // Validate the withheld scopes against the existing R5 contract before
  // using any as an admission blocker. No permissive fallback on invalid wire.
  if (withheldRows.length && !parseFoodMultisourceMaterialObservationBatch(rows, sourceContext).ok) {
    missingImage();
    return disposition("invalid_acquisition", null, false);
  }
  // Unqualified spoon has no safe size: stop BEFORE MEAL_TEXT/MEAL_VISION,
  // including when a valid image is present. A withheld scope may have lost
  // its quantity assertion; use the same literal grammar solely to abstain.
  // The exact owner-alternative pending row carries its measure in the material
  // claim, not the owner's quantityHints. R4 validates multiple candidates only
  // for this unresolved binding; the written evidence is still no serving size.
  const pendingAlternativeBareSpoon = rows.some(row => row.materialClaims.some(claim =>
    claim.binding.status === unresolvedStatus.value && claim.binding.candidateObservationIds.length > 1 &&
    "unresolvedAmount" in claim && isUnqualifiedSpoonUnit(claim.unresolvedAmount?.unit ?? null)));
  if (rows.some(row => isUnqualifiedSpoonUnit(row.quantityHints.unit)) ||
      withheldRows.some(withheldBareSpoon) || pendingAlternativeBareSpoon) {
    missingImage();
    return disposition("quantity_clarification", null, false);
  }
  let lexicalRows: FoodLexicalMaterialObservation[] | null = null;
  if (lexicalRequested) {
    // Source/producer failures retain the existing diagnostic disposition,
    // never a finer lexical claim. Only the complete validated R6 batch can
    // reach extraction and C2. Existing R5 callers are untouched.
    if (textualUnproven) return disposition("quantity_clarification", null, false);
    const checkedLexical = parseFoodLexicalMaterialObservationBatch(lexicalProjection ?? [], sourceContext);
    if (!checkedLexical.ok) return disposition("invalid_acquisition", null, false);
    lexicalRows = checkedLexical.value;
  }
  const reportDisposition = (status: AcquisitionStatus, capability: Capability, attempted: boolean) =>
    lexicalRows === null ? disposition(status, capability, attempted) :
      { ...disposition(status, capability, attempted), observations: lexicalRows, decisions: [] };
  const capability: Capability = turn.image ? "MEAL_VISION" : "MEAL_TEXT";
  const content = [{
    type: "input_text" as const,
    text: JSON.stringify({
      sources: sources.map(item => ({ sourceRef: item.sourceRef, origin: item.origin, status: item.status, rawText: item.rawText })),
      contextSources: envelope.contextSources, contextGuidance: context.guidance,
      clock: lexicalAtUtc, occurredAtUtc: turn.occurredAtUtc, timeZone: envelope.effectiveTimeZone,
      suggestedMealLabel: envelope.mealOperation?.targetMeal ?? inferMealLabelByTime(occurredAt, envelope.effectiveTimeZone),
      mealOperation: envelope.mealOperation,
    }),
  }, ...(analysisDataUrl !== undefined ? [{ type: "input_image" as const, image_url: analysisDataUrl, detail: "high" as const }] : [])];
  if (verifiedGrant) await ensureCurrentVerifiedSourceAllowed(verifiedGrant);
  assertWeb();
  const acquired = await acquireReport(capability, [{ role: "user", content }], dispatch.factories, dispatch.configuration,
    webGrant, authenticatedOwnerUserId,
    verifiedGrant ? () => ensureCurrentVerifiedSourceAllowed(verifiedGrant) : undefined);
  if (verifiedGrant) await ensureCurrentVerifiedSourceAllowed(verifiedGrant);
  assertWeb();
  if (!acquired.report) { missingImage(); return reportDisposition("provider_unavailable", capability, acquired.attempted); }
  const report = acquired.report;
  if (!turn.image && (report.ocrBlocks.length || report.visualObservations.length)) {
    return reportDisposition("source_conflict", capability, acquired.attempted);
  }
  if (!completeTextReports(lexicalRows ?? rows, report)) {
    missingImage();
    return reportDisposition(report.textualOccurrences.length ? "source_conflict" : "empty_acquisition", capability, acquired.attempted);
  }
  if (lexicalRows !== null) {
    // The transport supplies only occurrence coverage. The native grant is
    // still required for the actual C2 read and its return. R6 independently
    // replays LCL with the pinned original and snapshot, with no external lookup.
    assertWeb();
    const decisions = await resolveFoodObservations(lexicalRows,
      { sourceContext, envelope, authenticatedOwnerUserId }, knowledge, {
        materialContractVersion: FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION,
        scalarAuthority: { now, lexicon: pinnedLexicon, nativeOriginalText },
        skipCommercialNutritionSearch: true,
      });
    assertWeb();
    if (nativeOriginalText && ((waClarification ? await waLexicalDigest() : webLexicalDigest()) !== expectedLexicalDigest ||
        !!boundAffirmation !== (waClarification ? expectedLexicalDigest !== null && await waLexicalDigest() === expectedLexicalDigest :
          webOperationProven())))
      throw new TypeError("Native original text clarification authority lost");
    assertWeb();
    const clarificationProposal = boundAffirmation && expectedLexicalDigest !== null ? deriveInactiveIngredientClarification(
      lexicalRows, decisions, sourceContext, envelope, originalDigest, expectedLexicalDigest, lexicalAtUtc) : null;
    if (waClarification && !clarificationProposal)
      throw new TypeError("Native WhatsApp clarification proposal unavailable");
    if (verifiedGrant) await ensureCurrentVerifiedSourceAllowed(verifiedGrant);
    assertWeb();
    return { ...disposition("prepared", capability, acquired.attempted), observations: lexicalRows, decisions,
      ...(clarificationProposal ? { clarificationProposal } : {}) };
  }
  const rewindImage = () => {
    while (sources.some(item => item.origin === "ocr" || item.origin === "vision")) {
      const last = sources[sources.length - 1];
      if (last.origin !== "ocr" && last.origin !== "vision") break;
      sources.pop();
      for (let i = rows.length - 1; i >= 0; i--) if (rows[i].surfaceSpan.sourceRef === last.sourceRef) rows.splice(i, 1);
    }
    missingImage();
  };
  if (imageRef && !appendImageReports(turn, imageRef, report, sources, rows)) {
    rewindImage();
    return disposition(report.ocrBlocks.length || report.visualObservations.length ? "invalid_acquisition" :
      "empty_acquisition", capability, acquired.attempted);
  }
  const checked = parseFoodMultisourceMaterialObservationBatch(rows, sourceContext);
  if (!checked.ok) {
    rewindImage();
    return disposition("invalid_acquisition", capability, acquired.attempted);
  }
  if (sources.every(item => item.status === unavailableSourceStatus.value))
    return disposition("source_unavailable", capability, acquired.attempted);
  if (textualUnproven) return disposition("quantity_clarification", capability, acquired.attempted);
  // No provider-produced authority or raw source roles are promoted. Existing
  // C2's exact original-source proof determines eligible scalar outcomes;
  // media is held and no external provisional lookup is permitted here.
  if (verifiedGrant) await ensureCurrentVerifiedSourceAllowed(verifiedGrant);
  assertWeb();
  const externalLookup = dispatch.externalLookup;
  const decisions = await resolveFoodObservations(checked.value,
    { sourceContext, envelope, authenticatedOwnerUserId }, knowledge, {
      materialContractVersion: FOOD_MULTISOURCE_MATERIAL_OBSERVATION_SCHEMA_VERSION,
      scalarAuthority: { now, lexicon: pinnedLexicon },
      skipCommercialNutritionSearch,
      externalLookup: (verifiedGrant || webGrant) && externalLookup ? async request => {
        if (verifiedGrant) await ensureCurrentVerifiedSourceAllowed(verifiedGrant);
        assertWeb();
        const result = await externalLookup(request);
        if (verifiedGrant) await ensureCurrentVerifiedSourceAllowed(verifiedGrant);
        assertWeb();
        return result;
      } : externalLookup,
    });
  if (verifiedGrant) await ensureCurrentVerifiedSourceAllowed(verifiedGrant);
  assertWeb();
  return disposition("prepared", capability, acquired.attempted, decisions);
}
