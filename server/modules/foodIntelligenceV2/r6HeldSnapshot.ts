/** Canonical inactive R6 held representation and exact structural checks.
 * A codec never establishes native authorization or durable provenance.
 * No persistence, pending-operation migration, issuer or provider capability. */
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { FOOD_INPUT_TYPES, FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION } from "./contracts";
import { foodAnchorSchema, foodOperationEnvelopeSchema, parseFoodLexicalMaterialObservationBatch,
  foodLexicalMaterialResolutionDecisionSchema, heldState, type FoodAnchor, type FoodOperationEnvelope,
  type FoodLexicalMaterialObservation, type FoodLexicalMaterialResolutionDecision } from "./schemas";
import { foodMaterialSourceContextSchema, availableSourceStatus, type FoodMaterialSourceContext } from "./materialMultisourceSchemas";
import { ingredientClaimKind, ingredientEvidenceField, boundStatus, wholeQuantityEvidenceField } from "./materialObservationSchemas";
import { lexicalSourceEvidenceField, foodLexicalMaterialObservationSchema } from "./materialLexicalSchemas";
import { originalSourceDigestSchema } from "./materialAcquisitionSource";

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
/** Structural derivation only. The acquisition must already have
 * established active native authority and exact lexical replay; the decoder
 * uses the same check for retained facts without rerunning any producer. */
export function deriveInactiveIngredientClarification(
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

const snapshotProfile = z.literal("food-v2-r6-held-snapshot-v1");
const positive = z.number().int().positive().max(2_147_483_647);
const id = z.string().min(1).max(160).refine(value => value.trim() === value);
const instant = z.iso.datetime().refine(value => Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value);
const scopeSchema = z.strictObject({
  ownerUserId: positive, connectionId: positive, conversationId: positive, messageRowId: positive,
  channelId: id, messageId: id, sourceTextSha256: originalSourceDigestSchema, scheduleRevision: id,
  selectedAtUtc: instant, selectedExpiresAtUtc: instant, sourceExpiresAtUtc: instant,
});
export type R6HeldSnapshotScope = z.infer<typeof scopeSchema>;
const participant = z.strictObject({ evidenceId: id, literal: z.string().min(1).max(16_000), anchor: foodAnchorSchema });
const proposalSchema = z.strictObject({
  reason: z.literal("quantity_missing"), operationKey: id, ownerUserId: positive, traceId: id,
  operation: foodOperationEnvelopeSchema.shape.mealOperation.unwrap(), observationId: id, claimId: id,
  owner: participant, ingredient: participant, originalDigest: originalSourceDigestSchema,
  sourceContextDigest: originalSourceDigestSchema, operationContextDigest: originalSourceDigestSchema,
  revisions: foodOperationEnvelopeSchema.shape.revisions,
  scalarProof: foodLexicalMaterialResolutionDecisionSchema.shape.scalarProof.unwrap(),
});
const absentSource = z.strictObject({ status: z.literal("absent"), reason: z.literal("context_empty"), sourceRef: z.null() });
const absentContext = z.strictObject({ previousMessage: absentSource, preferences: absentSource, recentHistory: absentSource });
export function isR6HeldEmptyContext(value: unknown) { return absentContext.safeParse(value).success; }
const heldSchema = z.strictObject({
  status: z.literal("prepared"), envelope: foodOperationEnvelopeSchema, sourceContext: foodMaterialSourceContextSchema,
  observations: z.tuple([foodLexicalMaterialObservationSchema]),
  decisions: z.tuple([foodLexicalMaterialResolutionDecisionSchema]),
  acquisition: z.strictObject({ capability: z.literal("MEAL_TEXT"), attempted: z.literal(true) }),
  clarificationProposal: proposalSchema,
});
const snapshotSchema = z.strictObject({
  profile: snapshotProfile, materialVersion: z.literal(FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION),
  scope: scopeSchema, expiresAtUtc: instant, held: heldSchema,
});
export type R6HeldSnapshot = z.infer<typeof snapshotSchema>;
export type R6HeldSnapshotBytes = Readonly<{ bytes: string; sha256: string }>;
const wireSchema = z.strictObject({ bytes: z.string().min(1).max(200_000), sha256: originalSourceDigestSchema });
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

function validate(value: unknown): R6HeldSnapshot {
  const record = snapshotSchema.parse(value);
  if (!isDeepStrictEqual(value, record)) throw new TypeError("R6 held snapshot requires exact canonical data");
  const { scope, held } = record, proposal = held.clarificationProposal;
  const expiry = Math.min(Date.parse(scope.selectedExpiresAtUtc), Date.parse(scope.sourceExpiresAtUtc));
  const originalTime = Date.parse(proposal.scalarProof.lexicalAtUtc);
  const derived = deriveInactiveIngredientClarification(held.observations, held.decisions,
    held.sourceContext, held.envelope, proposal.originalDigest, proposal.scalarProof.lexiconSnapshotDigest,
    proposal.scalarProof.lexicalAtUtc);
  if (!derived || !isDeepStrictEqual(derived, proposal) ||
      !isDeepStrictEqual(held.decisions[0].contextSources, held.envelope.contextSources) ||
      !isR6HeldEmptyContext(held.envelope.contextSources) ||
      scope.ownerUserId !== held.envelope.ownerUserId || scope.ownerUserId !== proposal.ownerUserId ||
      held.sourceContext.sources[0].rawText === null ||
      scope.sourceTextSha256 !== sha(held.sourceContext.sources[0].rawText) ||
      record.expiresAtUtc !== new Date(expiry).toISOString() ||
      originalTime < Date.parse(scope.selectedAtUtc) || originalTime >= expiry)
    throw new TypeError("R6 held snapshot incompatible");
  return record;
}

/** Data-only codec; the caller must already own a live native acquisition.
 * Hash verifies integrity, not provenance or authorization to retain data. */
export function encodeR6HeldSnapshot(held: unknown, scope: R6HeldSnapshotScope): R6HeldSnapshotBytes {
  const expiresAtUtc = new Date(Math.min(Date.parse(scope.selectedExpiresAtUtc), Date.parse(scope.sourceExpiresAtUtc))).toISOString();
  const record = validate({ profile: snapshotProfile.value, materialVersion: FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION,
    scope, expiresAtUtc, held });
  const bytes = JSON.stringify(record);
  if (Buffer.byteLength(bytes, "utf8") > 200_000 || Buffer.from(bytes, "utf8").toString("utf8") !== bytes)
    throw new TypeError("R6 held snapshot byte limit");
  return Object.freeze({ bytes, sha256: sha(bytes) });
}

/** Structural verification only. Never used on a public request or as a grant. */
export function decodeR6HeldSnapshot(input: unknown): R6HeldSnapshot {
  const wire = wireSchema.parse(input);
  if (Buffer.byteLength(wire.bytes, "utf8") > 200_000 ||
      Buffer.from(wire.bytes, "utf8").toString("utf8") !== wire.bytes || wire.sha256 !== sha(wire.bytes))
    throw new TypeError("R6 held snapshot integrity");
  const record = validate(JSON.parse(wire.bytes));
  if (JSON.stringify(record) !== wire.bytes) throw new TypeError("R6 held snapshot noncanonical bytes");
  return structuredClone(record);
}
