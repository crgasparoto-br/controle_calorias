/**
 * #1305 — Food Intelligence Resolver V2, núcleo de domínio (sem cutover).
 *
 * Consome FoodObservation validada e conhecimento governado #1302.
 * Não interpreta MealOperation, não grava refeições, não faz matching fuzzy
 * não calibrado (#1306) e não promove evidência externa a conhecimento verificado.
 */
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { diagnoseFoodMaterialClarificationEvidence, foldFoodSurface, projectFoodLexicalMaterialObservation,
  isLexicalMaterialScalarCandidate, GOVERNED_TERMINAL_METRIC_TEXT, GOVERNED_TERMINAL_METRIC_TEXT_V2, BOUND_UNMEASURED_AFFIRMATION, type GovernedTerminalMetricSelector, type LinguisticLexiconStore } from "./linguisticComprehension";
import { nativeWebTerminalMetricSnapshotDigest, matchesNativeWebClarificationOperation, nativeWebBindingForReader } from "./materialAcquisitionWeb";
import { nativeWhatsAppClarificationBindingForReader } from "./materialAcquisitionWhatsApp";
import { normalizeFoodName } from "../../../scripts/import-foods/normalize_food_name";
import { FOOD_CONTRACT_LIMITS, FOOD_QUANTITY_EPSILON, FOOD_MATERIAL_RESOLUTION_DECISION_SCHEMA_VERSION, FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION, FOOD_LEXICAL_MATERIAL_RESOLUTION_DECISION_SCHEMA_VERSION, normalizeUnitToken } from "./contracts";
import { wholeQuantityEvidenceField, unresolvedStatus } from "./materialObservationSchemas";
import { foodMaterialSourceContextSchema, availableSourceStatus, unavailableSourceStatus } from "./materialMultisourceSchemas";
import { canPreserveAcceptedIdentity, discardSupersededDerivedEvidence,
  discardSupersededUserIdentityEvidence, hasAcceptedGovernedVariant, hasConflictingIdentityEvidence } from "./resolutionContinuity";
import { deferredFoodResolutionAttempt, detachedFoodResolutionFailure, emptyResolutionIdentity, emptyResolutionNutrition,
  emptyResolutionQuantity, identifyFoodResolutionAttempt, isDetachedResolutionFailure,
  reuseDeferredResolutionAttempt, type FoodResolutionAttempt } from "./resolutionAttempt";
import { isCurrentKnowledgeValidity } from "./knowledgeValidity";
import { foodPortionSnapshotSchema, isCurrentPortion, portionEvidenceReference, portionConversionEvidenceIds } from "./portionProvenance";
import {
  declaredPhysicalAmount, hasConflictingVerifiedNutritionEvidence,
} from "./nutritionConsistency";
import {
  isNutritionFacts, readThroughGovernedKnowledge,
  type FoodExternalLookup, type FoodKnowledgeStore, type GovernedFoodMatch,
} from "./knowledgeRead";
import {
  parseFoodObservation, parseFoodResolutionDecision, parseFoodMultisourceMaterialObservationBatch, parseFoodLexicalMaterialObservationBatch, parseFoodOperationEnvelope,
  foodMaterialResolutionDecisionSchema, type FoodMaterialResolutionDecision,
  foodLexicalMaterialResolutionDecisionSchema, type FoodLexicalMaterialResolutionDecision, type FoodLexicalMaterialObservation,
  type FoodResolutionObservation, type FoodMultisourceMaterialObservation, type FoodMaterialSourceContext,
  type FoodObservation, type FoodResolutionDecision,
  type FoodEvidence,
} from "./schemas";

export interface FoodResolverContext {
  traceId: string;
  userId: number | null;
  knowledgeRevision: string;
  policyVersion: string;
  resolverVersion: string;
  /** Must be a previously validated decision for the same observation/trace. */
  previousDecision?: FoodResolutionDecision;
  now?: Date;
}

/** #1306 will supply a calibrated policy before residual search can decide.
 * This interface is deliberately not invoked by the C2 core. */
export interface ResidualFoodCandidateSearch {
  search(observation: Readonly<FoodObservation>): Promise<readonly unknown[]>;
}

type Quantity = FoodResolutionDecision["quantity"];
type Nutrition = FoodResolutionDecision["nutrition"];
const blankNutrition = emptyResolutionNutrition;
const blankQuantity = emptyResolutionQuantity;

function amount(value: number, unit: string): { basis: "g" | "ml" | "serving"; value: number } | null {
  const physical = declaredPhysicalAmount(value, unit);
  return physical && Number.isFinite(physical.amount) && physical.amount > 0
    ? { basis: physical.basis, value: physical.amount } : null;
}

function makeEvidence(
  observation: FoodResolutionObservation, existing: FoodEvidence[], field: FoodEvidence["field"],
  value: number | string, unit: string | null, sourceId: number | null,
  verified: boolean, origin: FoodEvidence["origin"],
  anchor: FoodEvidence["anchor"] = observation.surfaceSpan,
): string {
  const ids = new Set(existing.map(item => item.evidenceId));
  let index = existing.length;
  while (ids.has("r-" + index)) index++;
  const evidenceId = "r-" + index;
  existing.push({
    evidenceId, field, value, unit, sourceId, verified, origin,
    confidence: null, anchor,
  });
  return evidenceId;
}

/** Numeric claims are reconciled by physical dimension, never raw spelling.
 * Household units have no implicit conversion into grams, milliliters or servings. */
function sameDeclaredQuantity(
  leftValue: number, leftUnit: string | null,
  rightValue: number, rightUnit: string | null,
): boolean {
  if (!leftUnit || !rightUnit) return false;
  const left = amount(leftValue, leftUnit);
  const right = amount(rightValue, rightUnit);
  if (left || right) {
    return !!left && !!right && left.basis === right.basis &&
      Math.abs(left.value - right.value) <= FOOD_QUANTITY_EPSILON;
  }
  return normalizeUnitToken(leftUnit) === normalizeUnitToken(rightUnit) &&
    Math.abs(leftValue - rightValue) <= FOOD_QUANTITY_EPSILON;
}

/** A verified physical basis is authoritative even when a persisted decision
 * omits value/unit. A household unit cannot silently equal a mass or volume. */
function conflictsWithResolvedQuantity(quantity: Quantity, value: number, unit: string | null): boolean {
  const declared = unit === null ? null : amount(value, unit);
  if (declared?.basis === "g" && quantity.grams !== null) {
    return Math.abs(quantity.grams - declared.value) > FOOD_QUANTITY_EPSILON;
  }
  if (declared?.basis === "ml" && quantity.milliliters !== null) {
    return Math.abs(quantity.milliliters - declared.value) > FOOD_QUANTITY_EPSILON;
  }
  if (quantity.value !== null && quantity.unit !== null) {
    return !sameDeclaredQuantity(quantity.value, quantity.unit, value, unit);
  }
  return quantity.grams !== null || quantity.milliliters !== null;
}

/** Strong numeric evidence cannot be used as provenance for a different quantity.
 * Compare direct value+unit claims and converted physical facts separately;
 * the latter is meaningful only after a governed conversion was performed. */
function hasConflictingQuantityEvidence(quantity: Quantity, evidence: readonly FoodEvidence[]): boolean {
  const verified = evidence.filter(item => item.verified &&
    typeof item.value === "number" && Number.isFinite(item.value));
  const valueClaims = verified.filter(item => item.field === "quantity.value");
  for (const claim of valueClaims) {
    if (conflictsWithResolvedQuantity(quantity, claim.value as number, claim.unit)) return true;
  }
  for (let i = 1; i < valueClaims.length; i++) {
    if (!sameDeclaredQuantity(valueClaims[0].value as number, valueClaims[0].unit,
        valueClaims[i].value as number, valueClaims[i].unit) &&
        !((quantity.grams !== null || quantity.milliliters !== null) &&
          !conflictsWithResolvedQuantity(quantity, valueClaims[0].value as number, valueClaims[0].unit) &&
          !conflictsWithResolvedQuantity(quantity, valueClaims[i].value as number, valueClaims[i].unit))) return true;
  }
  for (const [field, physical, unit] of [
    ["quantity.grams", quantity.grams, "g"],
    ["quantity.milliliters", quantity.milliliters, "ml"],
  ] as const) {
    const claims = verified.filter(item => item.field === field);
    for (const claim of claims) {
      if (!sameDeclaredQuantity(claim.value as number, claim.unit, claim.value as number, unit)) {
        return true;
      }
      if (physical !== null && Math.abs(physical - (claim.value as number)) > FOOD_QUANTITY_EPSILON) {
        return true;
      }
    }
    if (claims.some(claim =>
      Math.abs((claim.value as number) - (claims[0].value as number)) > FOOD_QUANTITY_EPSILON)) return true;
  }
  return false;
}

function quantityFromObservation(
  observation: FoodResolutionObservation, evidence: FoodEvidence[], match: GovernedFoodMatch | null,
  previous: FoodResolutionDecision | null, now: Date,
): { quantity: Quantity; incompatiblePrevious: boolean } {
  const q = observation.quantityHints;
  const prior = previous?.quantity;
  let quantity = blankQuantity();
  let incompatiblePrevious = false;
  if (prior && (prior.value !== null || prior.grams !== null || prior.milliliters !== null)) {
    // A fresh lookup revalidates the conversion even for a same-ID edited portion.
    quantity = withoutUnconfirmedPortion({ ...prior, evidenceIds: [...prior.evidenceIds] }, previous?.evidence ?? []);
    incompatiblePrevious = q.value !== null && q.unit !== null &&
      conflictsWithResolvedQuantity(prior, q.value, q.unit);
  } else if (q.value !== null && q.unit !== null) {
    quantity.value = q.value;
    quantity.unit = q.unit;
    quantity.source = "observation";
    quantity.measureKind = "exact";
    quantity.evidenceIds = observation.evidence.filter(item =>
      item.field.startsWith("quantity.") && item.value !== null).map(item => item.evidenceId);
    const physical = amount(q.value, q.unit);
    if (physical?.basis === "g") quantity.grams = physical.value;
    if (physical?.basis === "ml") quantity.milliliters = physical.value;
    if (quantity.evidenceIds.length === 0) {
      quantity.evidenceIds.push(makeEvidence(observation, evidence, "quantity.value", q.value, q.unit, null, false, "text"));
    }
  }
  const value = quantity.value;
  const unit = quantity.unit;
  if (value !== null && unit !== null && !amount(value, unit) && match && !incompatiblePrevious) {
    const key = normalizeFoodName(unit);
    const eligible = match.portions.flatMap(candidate => {
      const checked = foodPortionSnapshotSchema.safeParse(candidate);
      if (!checked.success) return [];
      const p = checked.data;
      return isCurrentPortion(p, now) && p.variantId === match.variantId &&
        p.foodEntityId === match.foodId &&
        (normalizeFoodName(p.unit) === key || normalizeFoodName(p.label) === key) ? [p] : [];
    });
    if (eligible.length === 1) {
      const portion = eligible[0];
      const grams = value * portion.grams / portion.quantity;
      if (Number.isFinite(grams) && grams > 0) {
        quantity.grams = grams;
        quantity.portionId = portion.portionId;
        quantity.portionSnapshot = portion;
        quantity.source = "governed_portion";
        quantity.measureKind = portion.measureKind;
        quantity.confidence = portion.confidence;
        for (const [field, fact, physicalUnit] of [
          ["quantity.portionId", portion.portionId, null], ["quantity.grams", grams, "g"],
        ] as const) {
          const id = makeEvidence(observation, evidence, field, fact, physicalUnit, portion.sourceId, true, "catalog");
          // A catalog record is not anchored to the user's text span.
          evidence[evidence.length - 1].anchor = {
            sourceRef: portionEvidenceReference(portion), span: null, region: null,
          };
          quantity.evidenceIds.push(id);
        }
      }
    }
  }
  return { quantity, incompatiblePrevious };
}

/** Uma gramatura de porção pertence à variante usada para convertê-la.
 * Com identidade concorrente, só a quantidade expressa pelo usuário sobrevive. */
function withoutUnconfirmedPortion(quantity: Quantity, evidence: readonly FoodEvidence[]): Quantity {
  if (quantity.source !== "governed_portion") return quantity;
  const derivedIds = portionConversionEvidenceIds(quantity, [...evidence]);
  return {
    ...quantity, grams: null, portionId: null, portionSnapshot: null,
    source: "observation", measureKind: "exact", confidence: null,
    evidenceIds: quantity.evidenceIds.filter(id => !derivedIds.has(id)),
  };
}

/** Uma hipótese única pode ser descartada apenas por evidência exata,
 * mesma identidade, atributos e quantidade; S2/S3 que exige clarificação
 * explícita nunca é transformada em decisão por score. */
function soleHypothesisIsRedundant(
  observation: FoodResolutionObservation, match: GovernedFoodMatch | null,
): boolean {
  if (observation.alternatives.length !== 1 ||
      observation.unresolvedReason !== null || !match ||
      match.governanceStatus !== "verified" ||
      (match.matchingEvidence !== "exact_variant" && match.matchingEvidence !== "barcode")) return false;
  const original = observation.identityHints;
  const candidate = observation.alternatives[0].identityHints;
  const name = normalizeFoodName(match.variantName);
  if (!name || normalizeFoodName(original.foodName ?? "") !== name ||
      normalizeFoodName(candidate.foodName ?? "") !== name) return false;
  const attributes = (hints: typeof original) => JSON.stringify({
    brand: normalizeFoodName(hints.brand ?? ""),
    barcode: hints.barcode,
    variant: normalizeFoodName(hints.variant ?? ""),
    preparation: hints.preparation.map(normalizeFoodName),
    qualifiers: hints.qualifiers.map(item => [
      normalizeFoodName(item.value), item.attributeCode, item.role,
    ]),
  });
  const quantity = observation.quantityHints;
  const alternativeQuantity = observation.alternatives[0].quantityHints;
  const sameQuantity = quantity.value === null && alternativeQuantity.value === null ||
    quantity.value !== null && alternativeQuantity.value !== null &&
    sameDeclaredQuantity(quantity.value, quantity.unit,
      alternativeQuantity.value, alternativeQuantity.unit);
  return attributes(original) === attributes(candidate) && sameQuantity;
}

function sourceCompatibleWithExplicitAttributes(
  observation: FoodResolutionObservation, match: GovernedFoodMatch, exactLexicalTarget?: string,
): boolean {
  // #1302 currently returns a governed variant label, not a full materiality
  // proof snapshot. Do not silently drop explicit attributes when a generic
  // name matches. This conservative gate must be replaced by governed
  // variant-attribute compatibility rather than widening fuzzy thresholds.
  // The trusted store must return a binding to the exact asserted commercial identity.
  // A generic-family hit or an unbound exact_variant claim is not SKU evidence.
  const brand = observation.identityHints.brand?.trim();
  const barcode = observation.identityHints.barcode?.trim();
  if ((brand || barcode) && match.matchingEvidence === "generic_family") return false;
  if (brand && (!match.matchedBrand ||
      normalizeFoodName(match.matchedBrand) !== normalizeFoodName(brand))) return false;
  if (barcode && (match.matchingEvidence !== "barcode" ||
      match.matchedBarcode?.trim() !== barcode)) return false;
  const governed = normalizeFoodName(match.variantName);
  const observed = normalizeFoodName(observation.identityHints.foodName ?? "");
  // R6 canonical_term licenses a lexical surface, never an opaque variant
  // identifier. The governed store must independently return the exact
  // asserted canonical label, not a generic-family or competing alias hit.
  if (exactLexicalTarget !== undefined && (foldFoodSurface(observation.identityHints.foodName ?? "") !== exactLexicalTarget ||
      foldFoodSurface(match.variantName) !== exactLexicalTarget || match.matchingEvidence !== "exact_variant")) return false;
  const assertions = [
    observation.identityHints.variant,
    ...observation.identityHints.preparation,
    ...observation.identityHints.qualifiers.map(item => item.value),
  ].filter((value): value is string => typeof value === "string" && value.trim().length > 0);
  // A partial lexical overlap (e.g. "zero" inside "zero lactose") is not a
  // governed materiality judgment. Until #1302 exposes indexed attributes,
  // require the same complete variant name as well as the explicit assertions.
  return assertions.length === 0 ||
    (observed === governed &&
      assertions.every(value => governed.includes(normalizeFoodName(value))));
}

function snapshot(match: GovernedFoodMatch, quantity: Quantity): string {
  return "sha256:" + createHash("sha256").update(JSON.stringify({
    variantId: match.variantId, profileId: match.profileId,
    matchingEvidence: match.matchingEvidence,
    matchedBrand: match.matchedBrand ?? null, matchedBarcode: match.matchedBarcode ?? null,
    sourceId: match.sourceId, sourceVersion: match.sourceVersion,
    sourceReference: match.sourceReference, nutrition: match.nutrition,
    portion: quantity.portionSnapshot ?? null,
  })).digest("hex");
}

/** Provisional nutrition is never labelled verified, including external/cache candidates. */
function nutritionFromMatch(
  observation: FoodResolutionObservation, match: GovernedFoodMatch,
  quantity: Quantity, evidence: FoodEvidence[],
): Nutrition {
  const empty = blankNutrition();
  if (!isNutritionFacts(match.nutrition) ||
      !Number.isSafeInteger(match.profileId) || match.profileId <= 0 ||
      !Number.isSafeInteger(match.sourceId) || match.sourceId <= 0 ||
      !match.sourceVersion.trim() || !match.sourceReference.trim()) return empty;
  const basisUnit = match.nutrition.basisUnit;
  const declared = quantity.value !== null && quantity.unit !== null
    ? amount(quantity.value, quantity.unit) : null;
  const physical = basisUnit === "g" ? quantity.grams :
    basisUnit === "ml" ? quantity.milliliters :
      declared?.basis === "serving" ? declared.value : null;
  if (physical === null || !Number.isFinite(physical) || physical <= 0) return empty;
  const factor = physical / match.nutrition.basisQuantity;
  const values = {
    calories: match.nutrition.caloriesKcal, protein: match.nutrition.proteinG,
    carbs: match.nutrition.carbG, fat: match.nutrition.fatG,
    fiber: null, sugar: null, sodiumMg: null,
  };
  const consumed = {
    calories: values.calories * factor, protein: values.protein * factor,
    carbs: values.carbs * factor, fat: values.fat * factor,
    fiber: null, sugar: null, sodiumMg: null,
  };
  if (![...Object.values(values), ...Object.values(consumed)]
      .every(value => value === null || Number.isFinite(value))) return empty;
  const verified = match.governanceStatus === "verified";
  // A governed nutrient belongs to the selected versioned profile, never the
  // user's text span. The snapshot also binds the exact variant and portion.
  const nutrientAnchor: FoodEvidence["anchor"] = {
    sourceRef: "food-nutrition-profile:" + match.profileId + ":" + snapshot(match, quantity),
    span: null, region: null,
  };
  const evidenceIds = (["calories", "protein", "carbs", "fat"] as const).map(key =>
    makeEvidence(observation, evidence, "nutrition." + key,
      values[key], key === "calories" ? "kcal" : "g",
      match.sourceId, verified, "catalog", nutrientAnchor));
  return {
    profileId: match.profileId, sourceId: match.sourceId,
    verified, provisional: !verified,
    basis: { quantity: match.nutrition.basisQuantity, unit: basisUnit, values },
    consumed, snapshotHash: snapshot(match, quantity), evidenceIds,
  };
}

function sameObservation(previous: FoodResolutionDecision | undefined, context: FoodResolverContext, observation: FoodResolutionObservation) {
  if (!previous || isDetachedResolutionFailure(previous) || context.userId === null) return false;
  // Older V2 snapshots may only carry an owner inside knowledgeValidity. If
  // neither binding exists, re-resolve without importing any prior evidence.
  const owner = previous.ownerUserId === undefined
    ? previous.knowledgeValidity?.userId : previous.ownerUserId;
  return owner === context.userId &&
    (previous.knowledgeValidity === undefined || previous.knowledgeValidity.userId === context.userId) &&
    previous.traceId === context.traceId &&
    previous.observationIds.length === 1 && previous.observationIds[0] === observation.observationId;
}

/** Evidence IDs are local identifiers, not cross-turn authority. Preserve an
 * older independent fact even when the next observation reuses its ID for a
 * different payload; remap only the incoming claim and its alternative links. */
function namespaceCollidingTurnEvidence(
  observation: FoodResolutionObservation, previous: FoodResolutionDecision,
): FoodResolutionObservation {
  const oldById = new Map(previous.evidence.map(item => [item.evidenceId, item]));
  const reserved = new Set([...oldById.keys(), ...observation.evidence.map(item => item.evidenceId)]);
  const remapped = new Map<string, string>();
  const incoming = observation.evidence.map(item => {
    const old = oldById.get(item.evidenceId);
    if (!old || JSON.stringify(old) === JSON.stringify(item)) return item;
    let nextId: string;
    let attempt = 0;
    do {
      nextId = "turn-" + createHash("sha256").update(JSON.stringify([
        previous.decisionId, observation.observationId, item, attempt++,
      ])).digest("hex").slice(0, 40);
    } while (reserved.has(nextId));
    reserved.add(nextId);
    remapped.set(item.evidenceId, nextId);
    return { ...item, evidenceId: nextId };
  });
  if (remapped.size === 0) return observation;
  return { ...observation, evidence: incoming, alternatives: observation.alternatives.map(candidate => ({
    ...candidate, evidenceIds: candidate.evidenceIds.map(id => remapped.get(id) ?? id),
  })) };
}

function prepareResolutionInput(observationInput: FoodObservation, context: FoodResolverContext) {
  const parsed = parseFoodObservation(observationInput);
  if (!parsed.ok) throw new TypeError("FoodObservation V2 inválida: " + parsed.code);
  if (!context.traceId?.trim() || !context.knowledgeRevision?.trim() ||
      !context.policyVersion?.trim() || !context.resolverVersion?.trim() ||
      context.userId !== null && (!Number.isSafeInteger(context.userId) || context.userId <= 0)) {
    throw new TypeError("FoodResolverContext inválido");
  }
  const checked = parseFoodResolutionDecision(context.previousDecision);
  const previous = checked.ok && sameObservation(checked.value, context, parsed.value)
    ? checked.value : null;
  const detached = checked.ok && isDetachedResolutionFailure(checked.value) &&
    checked.value.traceId === context.traceId && checked.value.ownerUserId === context.userId &&
    checked.value.observationIds.length === 1 &&
    checked.value.observationIds[0] === parsed.value.observationId ? checked.value : null;
  return { observation: parsed.value, previous, detached };
}

type MaterialScalarInput = {
  observation: FoodMultisourceMaterialObservation | FoodLexicalMaterialObservation;
  exactLexicalTarget?: string;
};
const materialScalarInputs = new WeakSet<MaterialScalarInput>();

export type FoodResolutionAttemptOptions = {
  attemptVersion: 1;
  requestKey: string;
  savedDeferred?: unknown;
};
export type FoodResolutionBatchAttemptOptions = {
  attemptVersion: 1;
  requestKey: string;
  previousDecisions?: ReadonlyMap<string, FoodResolutionDecision>;
  savedDeferred?: ReadonlyMap<string, unknown>;
};

/**
 * The same C2 owner produces decisions and, when the caller opts in,
 * non-authoritative attempt receipts. Durable continuations use the opt-in.
 */
export function resolveFoodObservation(
  observation: FoodObservation, context: FoodResolverContext,
  store: FoodKnowledgeStore, options: FoodResolutionAttemptOptions,
): Promise<FoodResolutionAttempt>;
export function resolveFoodObservation(
  observation: FoodObservation, context: FoodResolverContext,
  store: FoodKnowledgeStore, externalLookup?: FoodExternalLookup,
): Promise<FoodResolutionDecision>;
/** The private receipt is issued only by the canonical batch after exact
 * original-source proof. An ordinary reader cannot forge such a capability
 * by presenting an object with an observation-shaped property. */
export function resolveFoodObservation(
  observation: MaterialScalarInput, context: FoodResolverContext,
  store: FoodKnowledgeStore, externalLookup?: FoodExternalLookup,
): Promise<FoodResolutionDecision>;
export async function resolveFoodObservation(
  observationInput: FoodObservation | MaterialScalarInput, context: FoodResolverContext,
  store: FoodKnowledgeStore, options?: FoodResolutionAttemptOptions | FoodExternalLookup,
): Promise<FoodResolutionDecision | FoodResolutionAttempt> {
  const materialInput = materialScalarInputs.has(observationInput as MaterialScalarInput)
    ? observationInput as MaterialScalarInput : null;
  const prepared = materialInput
    ? { observation: materialInput.observation, previous: null, detached: null }
    : prepareResolutionInput(observationInput as FoodObservation, context);
  const { previous, detached } = prepared;
  let observation: FoodResolutionObservation = prepared.observation;
  const attempt = typeof options === "object" ? options : undefined;
  if (attempt && (attempt.attemptVersion !== 1 || typeof attempt.requestKey !== "string")) {
    throw new TypeError("food-resolution-attempt-contract-invalid");
  }
  const identified = attempt && identifyFoodResolutionAttempt(observation, context, previous, attempt.requestKey);
  if (detached) {
    if (attempt) throw new TypeError("food-resolution-attempt-requires-authoritative-prior");
    // Do not turn a previous detached receipt into a reset-to-revision-1 decision.
    const { scope } = identifyFoodResolutionAttempt(observation, context, detached);
    return detachedFoodResolutionFailure(scope, context);
  }
  if (attempt && identified && attempt.savedDeferred !== undefined) {
    return reuseDeferredResolutionAttempt(attempt.savedDeferred, identified.scope, identified.accepted, context);
  }
  const completed = (decision: FoodResolutionDecision): FoodResolutionAttempt | FoodResolutionDecision =>
    identified ? { ...identified.scope, outcome: "evaluated", decision } : decision;
  const deferred = (): FoodResolutionAttempt | FoodResolutionDecision => {
    if (!identified) {
      const { scope } = identifyFoodResolutionAttempt(prepared.observation, context, previous);
      return detachedFoodResolutionFailure(scope, context);
    }
    if (identified.accepted === null) throw new TypeError("food-resolution-attempt-missing-prior");
    return deferredFoodResolutionAttempt(identified.scope, identified.accepted, context);
  };
  const externalLookup = typeof options === "function" ? options : undefined;
  if (previous) observation = namespaceCollidingTurnEvidence(observation, previous);
  const now = context.now ?? new Date();
  const evidence: FoodEvidence[] = [...observation.evidence];
  if (previous) {
    for (const item of previous.evidence) {
      if (!evidence.some(other => other.evidenceId === item.evidenceId)) evidence.push(item);
    }
    // A verified statement on a new user turn supersedes older user-origin
    // assertions for the same changed field, not independent source proof.
    discardSupersededUserIdentityEvidence(observation, previous, evidence);
  }
  const decision = initialResolutionDecision(observation, context, evidence, previous);
  const identity = decision.identity;
  const verifiedFoodClaims = evidence.filter(item =>
    item.field === "classification.isFood" && typeof item.value === "boolean" &&
    item.verified && item.unit === null);
  const negative = verifiedFoodClaims.some(item => item.value === false);
  const positive = verifiedFoodClaims.some(item => item.value === true);
  if (negative && positive) {
    // Two independently accepted classifications must not be collapsed into a
    // rejection simply because one of them says this is not food.
    decision.reasonCodes = ["source_conflict"];
  } else if (negative) {
    decision.reasonCodes = ["non_food"];
    decision.nextAction = "reject";
  } else if (observation.locale.status === "unsupported") {
    decision.reasonCodes = ["unsupported_locale"];
  } else if (observation.unresolvedReason === "unreadable_evidence" ||
             observation.unresolvedReason === "image_identity_unresolved") {
    decision.reasonCodes = [observation.unresolvedReason];
  } else {
    // Continuation without a fresh identity assertion must not erase previously
    // accepted identity, nutritional provenance, or quantity. An identity claim
    // in the evidence envelope counts as new only when it differs materially.
    const acceptedLookup = previous?.evidence.find(item => previous.identity.evidenceIds.includes(item.evidenceId) &&
      item.field === "identity.foodName" && item.sourceId === null &&
      item.anchor.sourceRef === "food-lookup:" + previous.decisionId &&
      (item.origin === "memory" || (item.verified && item.origin === "catalog")) &&
      typeof item.value === "string");
    // In older decisions the name accompanying a barcode was recorded as
    // catalog regardless of the underlying proof. A clock-bound validity stamp
    // cannot distinguish that case from a revoked personal alias.
    const personalOrUncertainLookup = acceptedLookup?.origin === "memory" ||
      (acceptedLookup !== undefined && previous?.identity.barcode != null);
    const unprovenLookup = previous?.identity.variantId != null && acceptedLookup === undefined &&
      !hasAcceptedGovernedVariant(previous);
    const compatiblePreviousIdentity = previous !== null && !unprovenLookup &&
      canPreserveAcceptedIdentity(observation, previous);
    const mayReusePreviousKnowledge = previous !== null && !personalOrUncertainLookup && !unprovenLookup &&
      previous.knowledgeRevision === context.knowledgeRevision &&
      previous.policyVersion === context.policyVersion &&
      isCurrentKnowledgeValidity(previous.knowledgeValidity, now, context.userId, context.resolverVersion);
    const fillsMissingQuantity = previous !== null &&
      (previous.quantity.value === null || previous.quantity.unit === null) &&
      previous.quantity.grams === null && previous.quantity.milliliters === null &&
      observation.quantityHints.value !== null && observation.quantityHints.unit !== null;
    if (previous && previous.nextAction !== "retry" && !fillsMissingQuantity &&
        mayReusePreviousKnowledge &&
        (!previous.quantity.portionSnapshot || isCurrentPortion(previous.quantity.portionSnapshot, now)) &&
        compatiblePreviousIdentity) {
      // All still-current proofs belong to this continuation. Do not prune a
      // valid snapshot to fit more evidence, nor re-read to force a revision.
      if (evidence.length > FOOD_CONTRACT_LIMITS.collection) return deferred();
      const q = observation.quantityHints;
      const prior = previous.quantity;
      const quantityConflict = (q.value !== null && q.unit !== null &&
        conflictsWithResolvedQuantity(prior, q.value, q.unit)) ||
        hasConflictingQuantityEvidence(prior, evidence);
      const nutritionConflict = hasConflictingVerifiedNutritionEvidence(previous.nutrition, evidence);
      const conflict = quantityConflict || nutritionConflict;
      const preserved: FoodResolutionDecision = {
        ...previous, ownerUserId: context.userId, revision: previous.revision + 1, evidence,
        status: conflict ? "partially_resolved" : previous.status,
        nextAction: conflict ? "clarify" : previous.nextAction,
        unresolvedFields: conflict
          ? Array.from(new Set([
            ...previous.unresolvedFields,
            ...(quantityConflict ? ["quantity" as const] : []),
            ...(nutritionConflict ? ["nutrition" as const] : []),
          ]))
          : previous.unresolvedFields,
        reasonCodes: conflict
          ? Array.from(new Set([...previous.reasonCodes, "source_conflict" as const]))
          : previous.reasonCodes,
      };
      const checked = parseFoodResolutionDecision(preserved);
      if (checked.ok) return completed(checked.value);
    }
    if (previous) {
      // This branch must revalidate authority. Its old derived conclusions are
      // already superseded, unlike incoming and independently accepted facts.
      discardSupersededDerivedEvidence(observation, previous, evidence);
      if (evidence.length > FOOD_CONTRACT_LIMITS.collection) return deferred();
    }
    // Repeat the actual governed query (including personal aliases) when the
    // reply contains only a missing field, without guessing a canonical name.
    const acceptedName = typeof acceptedLookup?.value === "string"
      ? acceptedLookup.value : previous?.identity.canonicalName;
    const effectiveObservation = compatiblePreviousIdentity && previous ? {
      ...observation,
      identityHints: {
        ...observation.identityHints,
        foodName: observation.identityHints.foodName ?? acceptedName ?? null,
        brand: observation.identityHints.brand ?? previous.identity.brand,
        barcode: observation.identityHints.barcode ?? previous.identity.barcode,
        // The prior governed label is not a new material assertion about an
        // alias. A genuinely distinct prior explicit variant still constrains.
        variant: observation.identityHints.variant ?? (
          personalOrUncertainLookup && previous.identity.variant === previous.identity.canonicalName
            ? null : previous.identity.variant),
        preparation: observation.identityHints.preparation.length > 0
          ? observation.identityHints.preparation : previous.identity.preparation,
        qualifiers: observation.identityHints.qualifiers.length > 0
          ? observation.identityHints.qualifiers : previous.identity.qualifiers,
      },
    } : observation;
    const request = {
      normalizedName: normalizeFoodName(effectiveObservation.identityHints.foodName ?? ""),
      // A name-based personal alias was found without a brand assertion.
      // Preserve the old brand as a comparison, not as a new explicit filter
      // that would suppress the authoritative personal alias lookup.
      brand: compatiblePreviousIdentity && acceptedLookup?.origin === "memory" && !previous?.identity.barcode
        ? observation.identityHints.brand : effectiveObservation.identityHints.brand,
      barcode: effectiveObservation.identityHints.barcode,
      userId: context.userId,
      resolverVersion: context.resolverVersion,
      policyVersion: context.policyVersion,
      now,
    };
    // Revalidate locally. A later output-budget failure must not have called
    // an external provider or staged knowledge from an unaccepted turn.
    const knowledge = await readThroughGovernedKnowledge(request, store, previous ? undefined : externalLookup);
    const eligibleMatch = knowledge.kind === "match" &&
      sourceCompatibleWithExplicitAttributes(effectiveObservation, knowledge, materialInput?.exactLexicalTarget)
      ? knowledge : null;
    const conflictingHypotheses = observation.alternatives.length > 0 &&
      !soleHypothesisIsRedundant(observation, eligibleMatch);
    const identityEvidenceConflict = eligibleMatch !== null && (
      // A reply without a new name cannot implicitly replace the old item with
      // a different food when the same surface has been reassigned since.
      (previous !== null && personalOrUncertainLookup && compatiblePreviousIdentity &&
        observation.identityHints.foodName === null &&
        (previous.identity.variantId !== eligibleMatch.variantId ||
          previous.identity.foodEntityId !== eligibleMatch.foodId)) ||
      hasConflictingIdentityEvidence(effectiveObservation, eligibleMatch, evidence, request.normalizedName,
        compatiblePreviousIdentity && previous?.identity.variantId === eligibleMatch.variantId &&
          previous.identity.foodEntityId === eligibleMatch.foodId ? acceptedName : null));
    // Não usar porção ou perfil de uma identidade ainda concorrente.
    const match = conflictingHypotheses || identityEvidenceConflict ? null : eligibleMatch;
    const incompatibleAttributes = knowledge.kind === "match" && eligibleMatch === null;
    const inferred = quantityFromObservation(observation, evidence, match, previous, now);
    const quantity = conflictingHypotheses || identityEvidenceConflict
      ? withoutUnconfirmedPortion(inferred.quantity, evidence) : inferred.quantity;
    const incompatiblePrevious = inferred.incompatiblePrevious;
    const quantityEvidenceConflict = hasConflictingQuantityEvidence(quantity, evidence);
    decision.quantity = quantity;
    if (quantity.value !== null || quantity.grams !== null || quantity.milliliters !== null) {
      decision.unresolvedFields = decision.unresolvedFields.filter(field => field !== "quantity");
    }
    if (match && Number.isSafeInteger(match.foodId) && match.foodId > 0 &&
        Number.isSafeInteger(match.variantId) && match.variantId > 0 && match.variantName.trim()) {
      identity.foodEntityId = match.foodId;
      identity.variantId = match.variantId;
      identity.candidateKey = "variant:" + match.variantId;
      identity.canonicalName = match.variantName;
      // Preserve the explicit, compatible variant label separately from the
      // full canonical food name so equivalent replies retain the same fact.
      identity.variant = effectiveObservation.identityHints.variant ?? match.variantName;
      // The canonical brand belongs to the governed variant, not the user's
      // assertion. Explicit mismatches were rejected before selecting match.
      identity.brand = match.matchedBrand?.trim() || null;
      identity.preparation = effectiveObservation.identityHints.preparation;
      identity.qualifiers = effectiveObservation.identityHints.qualifiers;
      identity.evidenceIds = observation.evidence.filter(item =>
        item.field.startsWith("identity.") || item.field.startsWith("variant.")).map(item => item.evidenceId);
      if (previous?.identity.foodEntityId === match.foodId && previous.identity.variantId === match.variantId) {
        // Reconfirmation of the same governed identity retains independent
        // accepted claims omitted by a quantity-only reply. Superseded derived
        // facts were removed above and cannot be relinked by ID alone.
        const acceptedIds = new Set(previous.identity.evidenceIds);
        for (const item of evidence) {
          if (!acceptedIds.has(item.evidenceId) || identity.evidenceIds.includes(item.evidenceId)) continue;
          const accepted = previous.evidence.find(old => old.evidenceId === item.evidenceId);
          if (accepted && JSON.stringify(accepted) === JSON.stringify(item)) identity.evidenceIds.push(item.evidenceId);
        }
      }
      identity.evidenceIds.push(makeEvidence(observation, evidence, "variant.variantId", match.variantId,
        null, match.sourceId, match.governanceStatus === "verified", "catalog"));
      evidence[evidence.length - 1].anchor = {
        sourceRef: "food-variant:" + match.variantId, span: null, region: null,
      };
      if (identity.brand !== null) {
        // A variant/brand relation is not a nutrition-source assertion.
        // Revalidate this derived fact whenever the governed lookup runs again.
        identity.evidenceIds.push(makeEvidence(observation, evidence, "identity.brand", identity.brand,
          null, null, match.governanceStatus === "verified", "catalog", {
            sourceRef: "food-variant:" + match.variantId, span: null, region: null,
          }));
      }
      const requiresPersonalAlias = match.matchingEvidence === "personal_alias" ||
        match.barcodeNameRequiresPersonalAlias === true;
      if ((match.governanceStatus === "verified" || requiresPersonalAlias) && request.normalizedName) {
        // Retain the surface accepted by this governed lookup (including a
        // family name accompanying a barcode), not just explicit aliases.
        // Identity acceptance is not attributed to the nutrition source.
        identity.evidenceIds.push(makeEvidence(observation, evidence, "identity.foodName",
          request.normalizedName, null, null, match.governanceStatus === "verified",
          requiresPersonalAlias ? "memory" : "catalog"));
        evidence[evidence.length - 1].anchor = {
          sourceRef: "food-lookup:" + decision.decisionId, span: null, region: null,
        };
      }
      if (request.barcode != null) {
        identity.barcode = request.barcode;
        identity.evidenceIds.push(makeEvidence(observation, evidence, "identity.barcode",
          identity.barcode, null, null, false, "barcode"));
      }
      decision.unresolvedFields = decision.unresolvedFields.filter(field => field !== "identity" && field !== "variant");
      if (!requiresPersonalAlias &&
          isCurrentKnowledgeValidity(match.knowledgeValidity, now, context.userId, context.resolverVersion)) {
        decision.knowledgeValidity = match.knowledgeValidity;
      }
      // A provisional governed profile is not yet an authorized estimate:
      // #1306 must calibrate the policy by family before it is usable.
      decision.nutrition = match.governanceStatus === "verified" &&
        !incompatiblePrevious && !quantityEvidenceConflict
        ? nutritionFromMatch(observation, match, quantity, evidence)
        : blankNutrition();
      const nutritionEvidenceConflict =
        hasConflictingVerifiedNutritionEvidence(decision.nutrition, evidence);
      if (nutritionEvidenceConflict) decision.nutrition = blankNutrition();
      if (decision.nutrition.consumed !== null) {
        decision.unresolvedFields = decision.unresolvedFields.filter(field => field !== "nutrition");
      }
      if (incompatiblePrevious || quantityEvidenceConflict || nutritionEvidenceConflict) {
        decision.unresolvedFields = Array.from(new Set([
          ...decision.unresolvedFields,
          ...(incompatiblePrevious || quantityEvidenceConflict ? ["quantity" as const] : []),
          "nutrition" as const,
        ]));
        decision.reasonCodes = ["source_conflict"];
      } else if (match.governanceStatus !== "verified") {
        decision.reasonCodes = ["policy_not_calibrated"];
      } else if (decision.unresolvedFields.includes("quantity")) {
        decision.reasonCodes = ["quantity_missing"];
      } else if (decision.unresolvedFields.includes("nutrition")) {
        decision.reasonCodes = ["quantity_conversion_unproven"];
      } else {
        decision.reasonCodes = [];
      }
      decision.status = decision.unresolvedFields.length === 0 ? "resolved" : "partially_resolved";
      decision.nextAction = decision.status === "resolved" ? "propose" : "clarify";
    } else if (identityEvidenceConflict) {
      decision.reasonCodes = ["source_conflict"];
    } else if (quantityEvidenceConflict || incompatiblePrevious) {
      decision.reasonCodes = ["source_conflict"];
      decision.unresolvedFields = Array.from(new Set([...decision.unresolvedFields, "quantity"]));
    } else if (incompatibleAttributes) {
      decision.reasonCodes = ["brand_variant_unresolved"];
    } else if (knowledge.kind === "unavailable") {
      decision.reasonCodes = [knowledge.reason === "provider_unavailable" ?
        "provider_unavailable" : "context_unavailable"];
      decision.nextAction = "retry";
      if (previous && compatiblePreviousIdentity && mayReusePreviousKnowledge) {
        const accepted = previous.evidence.filter(item => previous.identity.evidenceIds.includes(item.evidenceId));
        // Preserve proved identity while a newly supplied quantity still needs
        // a profile read. An ID collision must not relabel different evidence.
        if (accepted.every(item => !evidence.some(current => current.evidenceId === item.evidenceId &&
            JSON.stringify(current) !== JSON.stringify(item)))) {
          for (const item of accepted) {
            if (!evidence.some(current => current.evidenceId === item.evidenceId)) evidence.push(item);
          }
          decision.identity = { ...previous.identity, evidenceIds: [...previous.identity.evidenceIds] };
          decision.status = "partially_resolved";
          decision.unresolvedFields = decision.unresolvedFields.filter(field => field !== "identity" && field !== "variant");
          decision.knowledgeValidity = previous.knowledgeValidity;
        }
      }
    } else if (knowledge.kind === "conflict") {
      decision.reasonCodes = ["source_conflict"];
    } else if (knowledge.kind === "provisional") {
      // A candidate without governed identity is not a completed SKU/food;
      // source attribution alone does not permit registration.
      decision.reasonCodes = [observation.identityHints.brand || observation.identityHints.barcode ?
        "commercial_identity_unverified" : "policy_not_calibrated"];
    } else if (knowledge.kind === "miss" && knowledge.reason === "incompatible_evidence") {
      decision.reasonCodes = ["brand_variant_unresolved"];
    } else if (knowledge.kind === "miss" && knowledge.reason === "no_governed_profile") {
      decision.reasonCodes = ["commercial_nutrition_unverified"];
    }
    // Competing, independently anchored observation hypotheses cannot be
    // silently discarded even when a candidate lookup yielded a single match.
    const identitySurfaceEvidence = observation.evidence.filter(item =>
      (item.field.startsWith("identity.") || item.field.startsWith("variant.")) &&
      item.value !== null).map(item => item.evidenceId);
    // LCL S2 ambiguity can carry multiple hypotheses with the original surface
    // evidence rather than a separate evidenceId for each hypothesis. Never
    // drop such competing meanings just because their per-hypothesis list is
    // empty; link them to the observed surface or fail closed without a choice.
    const alternatives = observation.alternatives
      .map(item => ({
        candidateKey: item.hypothesisId,
        foodEntityId: null, variantId: null,
        name: item.identityHints.foodName ?? "",
        brand: item.identityHints.brand, variant: item.identityHints.variant,
        preparation: item.identityHints.preparation,
        qualifiers: item.identityHints.qualifiers,
        evidenceIds: item.evidenceIds.length > 0 ? item.evidenceIds : identitySurfaceEvidence,
        confidence: item.confidence,
      })).filter(item => item.name.length > 0 && item.evidenceIds.length > 0);
    if (conflictingHypotheses && alternatives.length < 2) {
      decision.status = "unknown";
      decision.nextAction = "clarify";
      decision.alternatives = alternatives;
      decision.reasonCodes = ["source_conflict"];
      decision.unresolvedFields = quantity.value === null && quantity.grams === null &&
        quantity.milliliters === null
        ? ["identity", "variant", "quantity", "nutrition"]
        : ["identity", "variant", "nutrition"];
      decision.identity = {
        candidateKey: null, foodEntityId: null, variantId: null,
        canonicalName: null, brand: null, variant: null, preparation: [],
        qualifiers: [], barcode: null, confidence: null, evidenceIds: [],
      };
      decision.nutrition = blankNutrition();
    } else if (conflictingHypotheses && alternatives.length >= 2) {
      decision.status = "ambiguous";
      decision.nextAction = "clarify";
      decision.alternatives = alternatives;
      decision.reasonCodes = ["source_conflict"];
      decision.unresolvedFields = quantity.value === null ? ["identity", "variant", "quantity", "nutrition"] : ["identity", "variant", "nutrition"];
      // No single alternative may borrow a profile/identity from the candidate read.
      decision.identity = {
        candidateKey: null, foodEntityId: null, variantId: null,
        canonicalName: null, brand: null, variant: null, preparation: [],
        qualifiers: [], barcode: null, confidence: null, evidenceIds: [],
      };
      decision.nutrition = blankNutrition();
    }
  }
  const valid = parseFoodResolutionDecision(decision);
  if (!valid.ok) {
    // A first observation may retry without committed facts. A continuation
    // must not publish a higher revision that resets already accepted facts.
    if (previous) return deferred();
    // A valid observation may exhaust the bounded decision evidence envelope.
    // Discard only generated, uncommitted decision evidence and fail closed;
    // never return a payload that failed the public Zod contract.
    const fallback: FoodResolutionDecision = {
      ...decision, status: "unknown", nextAction: "retry",
      identity: { candidateKey: null, foodEntityId: null, variantId: null,
        canonicalName: null, brand: null, variant: null, preparation: [],
        qualifiers: [], barcode: null, confidence: null, evidenceIds: [] },
      quantity: blankQuantity(), nutrition: blankNutrition(),
      classification: null, alternatives: [],
      evidence: [...observation.evidence],
      unresolvedFields: ["identity", "variant", "quantity", "nutrition"],
      reasonCodes: ["decision_validation_failed"],
    };
    const checked = parseFoodResolutionDecision(fallback);
    if (!checked.ok) throw new TypeError("Invariante de contrato da decisão V2 violada");
    return completed(checked.value);
  }
  return completed(valid.value);
}

/** Common initial state; it contains no inferred identity or nutrition. */
function initialResolutionDecision(
  observation: FoodResolutionObservation, context: FoodResolverContext,
  evidence: FoodEvidence[], previous: FoodResolutionDecision | null,
): FoodResolutionDecision {
  return {
    schemaVersion: 2,
    decisionId: previous?.decisionId ?? "resolution:" + createHash("sha256")
      .update(JSON.stringify([context.userId, context.traceId, observation.observationId])).digest("hex"),
    revision: previous ? previous.revision + 1 : 1,
    observationIds: [observation.observationId], traceId: context.traceId,
    ownerUserId: context.userId,
    status: "unknown", nextAction: "clarify", identity: emptyResolutionIdentity(),
    quantity: blankQuantity(), nutrition: blankNutrition(), classification: null,
    unresolvedFields: ["identity", "variant", "quantity", "nutrition"],
    reasonCodes: ["unknown_surface"], alternatives: [], evidence,
    knowledgeRevision: context.knowledgeRevision, policyVersion: context.policyVersion,
  };
}

type CanonicalScalarAuthority = {
  now: Date; lexicon: LinguisticLexiconStore;
  nativeOriginalText?: Readonly<{ reader: object; originalDigest: string;
    governedTerminalMetricTextV2?: typeof GOVERNED_TERMINAL_METRIC_TEXT_V2 }>;
};

/**
 * Structural agreement of a wire is not authority to spend its quantity.
 * The same existing R4 source producer runs on the independently authorized
 * ORIGINAL text/transcript (never on wire hints or evidence values). Require
 * exact whole-source agreement including every owner/quantity/role, all
 * pending occurrences, identifiers and anchors. This is deliberately a
 * narrow gate, not a new interpretation or alternate resolver.
 */
async function canonicalScalarProof(
  rows: readonly (FoodMultisourceMaterialObservation | FoodLexicalMaterialObservation)[],
  inventory: FoodMaterialSourceContext,
  lexiconRevision: string,
  authority: CanonicalScalarAuthority | undefined,
  lexicalProfile: boolean,
  governedTerminalMetricText?: GovernedTerminalMetricSelector,
  boundUnmeasuredAffirmation?: typeof BOUND_UNMEASURED_AFFIRMATION,
): Promise<{
  proof: { profile: "r4-source-exact" | "r6-lexical-source-exact"; lexicalAtUtc: string; lexiconSnapshotDigest: string };
  lexicalEligible: ReadonlySet<string>;
} | null> {
  if (!authority || !(authority.now instanceof Date) || !Number.isFinite(authority.now.getTime()) ||
      inventory.sources.some(item => item.status !== availableSourceStatus.value ||
        item.origin !== "text" && item.origin !== "transcription") ||
      rows.some(item => item.sourceScopes.length !== 1 || item.associationId !== null)) return null;
  const now = new Date(authority.now.getTime());
  try {
    // One adapter-owned lexical snapshot for every original source. The
    // caller confirms the pinned revision; neither wire nor provider supplies
    // context, and no residual interpreter or external search is requested.
    const entries = structuredClone(await authority.lexicon.load({
      locale: "pt-BR", ownerUserId: inventory.ownerUserId, revision: lexiconRevision, now: new Date(now.getTime()),
    }));
    if (entries.length > 5000) return null;
    const lexicalAtUtc = now.toISOString();
    const lexiconSnapshotDigest = createHash("sha256").update(JSON.stringify(entries)).digest("hex");
    const canonical: unknown[] = [];
    const lexicalEligible = new Set<string>();
    const remember = (row: Parameters<typeof projectFoodLexicalMaterialObservation>[0]) => {
      if (!lexicalProfile) { canonical.push(row); return; }
      const projected = projectFoodLexicalMaterialObservation(row, entries, inventory.ownerUserId, now);
      canonical.push(projected);
      if (isLexicalMaterialScalarCandidate(projected))
        lexicalEligible.add(projected.observationId);
    };
    for (const source of inventory.sources) {
      if (source.status !== availableSourceStatus.value || source.origin !== "text" && source.origin !== "transcription")
        return null;
      const produced = await diagnoseFoodMaterialClarificationEvidence({
        rawText: source.rawText, sourceRef: source.sourceRef, ownerUserId: inventory.ownerUserId,
        modality: source.origin === "text" ? "text" : "audio_transcript",
        ...(source.origin === "transcription" && source.transcriptionConfidence !== undefined
          ? { transcriptionConfidence: source.transcriptionConfidence } : {}),
        lexiconRevision, now: new Date(now.getTime()),
      }, { load: async request => {
        if (request.ownerUserId !== inventory.ownerUserId || request.revision !== lexiconRevision ||
            request.locale !== "pt-BR" || request.now.toISOString() !== lexicalAtUtc)
          throw new TypeError("Snapshot lexical incompatível");
        return structuredClone(entries);
      } }, governedTerminalMetricText, boundUnmeasuredAffirmation);
      if (produced.ok) produced.observations.forEach(remember);
      else if (produced.reason === "unproven-material") {
        produced.observations.forEach(remember);
        for (const affected of produced.affected) {
          if (!affected.pendingObservation) return null;
          remember(affected.pendingObservation);
        }
      } else return null;
    }
    if (canonical.length !== rows.length) return null;
    // Compare the actual canonical producer to R5. Ignore only the revision
    // and the new source association fields; no converted row feeds C2.
    const matched = new Set<number>();
    for (const original of rows) {
      const { schemaVersion, sourceScopes, associationId, ...scalarAndMaterial } = original;
      const index = canonical.findIndex((value, i) => !matched.has(i) &&
        isDeepStrictEqual(value, lexicalProfile ? original : { ...scalarAndMaterial, schemaVersion: 4 }));
      if (index < 0) return null;
      matched.add(index);
    }
    return {
      proof: { profile: lexicalProfile ? "r6-lexical-source-exact" : "r4-source-exact",
        lexicalAtUtc, lexiconSnapshotDigest },
      lexicalEligible,
    };
  } catch {
    return null;
  }
}

/** Inactive first-turn source context; additional batch overload, not a new
 * resolver entrypoint or competing implementation. */
export type MaterialBatchContext = {
  sourceContext: unknown; envelope: unknown; authenticatedOwnerUserId: number;
};
export type MaterialBatchOptions = {
  materialContractVersion: 5;
  skipCommercialNutritionSearch: boolean;
  externalLookup?: FoodExternalLookup;
  scalarAuthority?: CanonicalScalarAuthority;
};

/** Lexical preparation does not authorize an external provisional read. */
export type LexicalMaterialBatchOptions = {
  materialContractVersion: typeof FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION;
  skipCommercialNutritionSearch: true;
  externalLookup?: never;
  scalarAuthority?: CanonicalScalarAuthority;
};

function assertDistinctObservations(observations: readonly FoodObservation[]): void {
  const ids = new Set<string>();
  for (const item of observations) {
    if (ids.has(item.observationId)) throw new TypeError("observationId duplicado");
    ids.add(item.observationId);
  }
}

/** Maps each valid observation independently, without writing a meal. */
export function resolveFoodObservations(
  observations: readonly FoodObservation[], context: Omit<FoodResolverContext, "previousDecision">,
  store: FoodKnowledgeStore, options: FoodResolutionBatchAttemptOptions,
): Promise<FoodResolutionAttempt[]>;
export function resolveFoodObservations(
  observations: readonly FoodObservation[], context: Omit<FoodResolverContext, "previousDecision">,
  store: FoodKnowledgeStore, externalLookup?: FoodExternalLookup,
): Promise<FoodResolutionDecision[]>;
export function resolveFoodObservations(
  observations: unknown, context: MaterialBatchContext, store: FoodKnowledgeStore,
  options: MaterialBatchOptions,
): Promise<FoodMaterialResolutionDecision[]>;
export function resolveFoodObservations(
  observations: unknown, context: MaterialBatchContext, store: FoodKnowledgeStore,
  options: LexicalMaterialBatchOptions,
): Promise<FoodLexicalMaterialResolutionDecision[]>;
export async function resolveFoodObservations(
  observationsInput: unknown, batchContext: Omit<FoodResolverContext, "previousDecision"> | MaterialBatchContext,
  store: FoodKnowledgeStore, options?: FoodResolutionBatchAttemptOptions | FoodExternalLookup | MaterialBatchOptions | LexicalMaterialBatchOptions,
): Promise<FoodResolutionDecision[] | FoodResolutionAttempt[] | FoodMaterialResolutionDecision[] | FoodLexicalMaterialResolutionDecision[]> {
  if (typeof options === "object" && "materialContractVersion" in options &&
      (options.materialContractVersion === 5 || options.materialContractVersion === FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION) && "sourceContext" in batchContext) {
    const lexicalProfile = options.materialContractVersion === FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION;
    // Freeze this operation's adapter choices by value/function reference
    // before the first suspension. Lexical IO must not reopen an originally
    // suppressed external lookup or replace the approved read endpoints.
    const { skipCommercialNutritionSearch, externalLookup, scalarAuthority } = options;
    const { sourceContext: sourceContextInput, envelope: envelopeInput, authenticatedOwnerUserId } = batchContext;
    const sourceContext = foodMaterialSourceContextSchema.safeParse(sourceContextInput);
    if (!sourceContext.success)
      throw new TypeError("Material multimodal: lote, contexto ou autoridade incompatível");
    const parsed = lexicalProfile
      ? parseFoodLexicalMaterialObservationBatch(observationsInput, sourceContext.data)
      : parseFoodMultisourceMaterialObservationBatch(observationsInput, sourceContext.data);
    const envelope = parseFoodOperationEnvelope(envelopeInput);
    if (!parsed.ok || !envelope.ok ||
        !Number.isSafeInteger(authenticatedOwnerUserId) || authenticatedOwnerUserId <= 0 ||
        envelope.value.ownerUserId !== authenticatedOwnerUserId ||
        sourceContext.data.ownerUserId !== authenticatedOwnerUserId ||
        sourceContext.data.traceId !== envelope.value.traceId ||
        typeof skipCommercialNutritionSearch !== "boolean" ||
        lexicalProfile && (skipCommercialNutritionSearch !== true || externalLookup !== undefined)) {
      throw new TypeError("Material multimodal: lote, contexto ou autoridade incompatível");
    }
    const observations = parsed.value;
    const execution = envelope.value;
    const context: FoodResolverContext = {
      userId: authenticatedOwnerUserId, traceId: execution.traceId,
      knowledgeRevision: execution.revisions.knowledge,
      policyVersion: execution.revisions.policy, resolverVersion: execution.revisions.resolver,
    };
    if (observations.some(row => row.lexiconRevision !== execution.revisions.lexicon))
      throw new TypeError("Material multimodal: revisão de léxico incompatível");
    const clock = scalarAuthority?.now;
    const lexicon = scalarAuthority?.lexicon;
    const nativeText = scalarAuthority?.nativeOriginalText;
    const nativeOriginalText = nativeText ? Object.freeze({
      reader: nativeText.reader, originalDigest: nativeText.originalDigest,
      ...(nativeText.governedTerminalMetricTextV2 !== undefined ? { governedTerminalMetricTextV2: nativeText.governedTerminalMetricTextV2 } : {}),
    }) : undefined;
    const lexicalAuthority = clock instanceof Date && typeof lexicon?.load === "function"
      ? { now: new Date(clock.getTime()), lexicon: { load: lexicon.load.bind(lexicon) } }
      : undefined;
    const originalText = sourceContext.data.sources.length === 1 && sourceContext.data.sources[0].origin === "text" &&
      sourceContext.data.sources[0].status === availableSourceStatus.value
      ? sourceContext.data.sources[0] : null;
    const waClarification = nativeOriginalText ? nativeWhatsAppClarificationBindingForReader(nativeOriginalText.reader) : null;
    const webBinding = nativeOriginalText ? nativeWebBindingForReader(nativeOriginalText.reader) : null;
    const offeredGovernedTerminalV2 = nativeOriginalText?.governedTerminalMetricTextV2;
    const governedTerminalV2 = webBinding?.governedTerminalMetricTextV2 === GOVERNED_TERMINAL_METRIC_TEXT_V2;
    if (offeredGovernedTerminalV2 !== webBinding?.governedTerminalMetricTextV2 ||
        offeredGovernedTerminalV2 !== undefined && offeredGovernedTerminalV2 !== GOVERNED_TERMINAL_METRIC_TEXT_V2)
      throw new TypeError("Native governed terminal v2 replay mode mismatch");
    if (governedTerminalV2 && (!lexicalProfile || !skipCommercialNutritionSearch || waClarification || !originalText ||
        execution.mealOperation !== null))
      throw new TypeError("Native governed terminal v2 replay authority");
    const originalTextProof = nativeOriginalText && originalText && lexicalAuthority &&
      Number.isFinite(lexicalAuthority.now.getTime()) ? {
        originalDigest: nativeOriginalText.originalDigest, operation: execution,
        sourceRef: originalText.sourceRef, rawText: originalText.rawText,
        lexicalAtUtc: lexicalAuthority.now.toISOString(),
      } : null;
    const scopeEligible = lexicalProfile && sourceContext.data.associations.length === 0 && sourceContext.data.independence.length === 0;
    const webNativeDigest = () => nativeOriginalText && originalTextProof && lexicon && scopeEligible
      ? nativeWebTerminalMetricSnapshotDigest(nativeOriginalText.reader, originalTextProof, lexicon) : null;
    const waNativeDigest = () => waClarification && originalTextProof && lexicon && scopeEligible
      ? waClarification.snapshotDigest(originalTextProof, lexicon) : Promise.resolve(null);
    const expectedNativeDigest = waClarification ? await waNativeDigest() : webNativeDigest();
    if (nativeOriginalText && expectedNativeDigest === null) throw new TypeError("Native lexical snapshot authority");
    const webOperationProven = () => !!nativeOriginalText && !!originalTextProof &&
      expectedNativeDigest !== null && matchesNativeWebClarificationOperation(nativeOriginalText.reader, originalTextProof);
    const operationProven = waClarification ? expectedNativeDigest !== null && await waNativeDigest() === expectedNativeDigest :
      webOperationProven();
    const boundAffirmation = operationProven ? BOUND_UNMEASURED_AFFIRMATION : undefined;
    // The selected clarification mode requires raw canonical agreement.
    // A padded or otherwise normalized operation/source/row is not exact.
    if ((boundAffirmation || governedTerminalV2) && (!isDeepStrictEqual(envelopeInput, execution) ||
        !isDeepStrictEqual(sourceContextInput, sourceContext.data) ||
        !isDeepStrictEqual(observationsInput, observations)))
      throw new TypeError("Native Web original text canonical evidence mismatch");
    const readOnlyStore: FoodKnowledgeStore = {
      readLocal: store.readLocal.bind(store),
      readPendingEvidence: store.readPendingEvidence.bind(store),
      stagePendingEvidence: async () => false,
    };
    // The current governed external provisional boundary, not the uncalibrated
    // historical semantic catalog search. Local reads remain enabled.
    const lookup = skipCommercialNutritionSearch ? undefined : externalLookup;
    const canonical = await canonicalScalarProof(
      observations, sourceContext.data, execution.revisions.lexicon, lexicalAuthority, lexicalProfile,
      governedTerminalV2 ? GOVERNED_TERMINAL_METRIC_TEXT_V2 :
        nativeOriginalText ? GOVERNED_TERMINAL_METRIC_TEXT : undefined, boundAffirmation);
    if (nativeOriginalText && ((waClarification ? await waNativeDigest() : webNativeDigest()) !== expectedNativeDigest ||
        canonical && canonical.proof.lexiconSnapshotDigest !== expectedNativeDigest ||
        !!boundAffirmation !== (waClarification ? expectedNativeDigest !== null && await waNativeDigest() === expectedNativeDigest :
          webOperationProven())))
      throw new TypeError("Native lexical snapshot authority lost");
    // This inactive WhatsApp scope is proposal-only. Do not let an unsupported
    // or independent row reach nutrition/C2; canonical replay must prove the
    // actual material-bearing owner, which is always held below.
    if (waClarification && (!canonical || !boundAffirmation || observations.length !== 1 ||
        observations[0].materialClaims.length === 0))
      throw new TypeError("Native WhatsApp clarification material authority");
    if (governedTerminalV2 && (!canonical || boundAffirmation || canonical.lexicalEligible.size !== 0 ||
        observations.length !== 1 || observations[0].materialClaims.length !== 0))
      throw new TypeError("Native governed terminal v2 held lexical authority");
    const scalarProof = canonical?.proof ?? null;
    if (scalarProof) context.now = new Date(scalarProof.lexicalAtUtc);
    // An unresolved owner may affect any non-independent observation. Explicit
    // independence is an authenticated adapter declaration, not an inference
    // from absence, position, a similar name or equal quantities.
    const pending = observations.flatMap(row => row.materialClaims
      .filter(claim => claim.binding.status === unresolvedStatus.value));
    const independence = new Set(sourceContext.data.independence.map(item =>
      JSON.stringify([item.claimId, item.observationId])));
    const sourceContextDigest = createHash("sha256").update(JSON.stringify(sourceContext.data)).digest("hex");
    const operationContextDigest = createHash("sha256").update(JSON.stringify(execution)).digest("hex");
    const unavailableSource = sourceContext.data.sources.some(source => source.status === unavailableSourceStatus.value);
    const result = await Promise.all(observations.map(async observation => {
      const lexicalTarget = lexicalProfile ? foldFoodSurface(observation.identityHints.foodName ?? "") : undefined;
      const physical = lexicalProfile && observation.quantityHints.value !== null && observation.quantityHints.unit !== null
        ? amount(observation.quantityHints.value, observation.quantityHints.unit) : null;
      let held = scalarProof === null || unavailableSource || observation.identityHints.foodName === null ||
        lexicalProfile && (!canonical?.lexicalEligible.has(observation.observationId) ||
          !lexicalTarget || physical === null || physical.basis === "serving") ||
        // Vision-only candidate is not a verified identity, even with a region.
        !observation.evidence.some(item => item.field === "identity.foodName" && item.origin !== "vision") ||
        observation.quantityHints.visiblePackageQuantity !== null ||
        observation.identityHints.barcode !== null ||
        observation.evidence.some(item => item.field === wholeQuantityEvidenceField.value && item.origin === "vision") ||
        observation.materialClaims.length > 0 || pending.some(claim => {
          const key = JSON.stringify([claim.claimId, observation.observationId]);
          return !independence.has(key) || (claim.binding.status === unresolvedStatus.value &&
            claim.binding.candidateObservationIds.includes(observation.observationId));
        });
      let scalar: FoodResolutionDecision;
      if (held) {
        // Keep the entire original material observation attached to the decision.
        // No lookup or scalar calculation for a material-dependent owner.
        scalar = initialResolutionDecision(observation, context, [], null);
        scalar.reasonCodes = [unavailableSource ? "context_unavailable" : "policy_not_calibrated"];
      } else {
        // Input remains the selected material revision, including its source information. This caller has
        // no material claims by construction; the scalar core is unchanged.
        const prepared: MaterialScalarInput = { observation,
          ...(lexicalTarget !== undefined ? { exactLexicalTarget: lexicalTarget } : {}) };
        materialScalarInputs.add(prepared);
        try {
          scalar = await resolveFoodObservation(prepared, context, readOnlyStore, lookup);
        } finally {
          materialScalarInputs.delete(prepared);
        }
        // The lexical proof licenses the scoped read, not an estimate or
        // partial target. Retain the original row if governed C2 cannot
        // complete the exact match, including disagreement about its label.
        if (lexicalProfile && scalar.status !== "resolved") {
          held = true;
          scalar = initialResolutionDecision(observation, context, [], null);
          scalar.reasonCodes = ["policy_not_calibrated"];
        }
      }
      const decision = {
        ...scalar, schemaVersion: lexicalProfile ? FOOD_LEXICAL_MATERIAL_RESOLUTION_DECISION_SCHEMA_VERSION : FOOD_MATERIAL_RESOLUTION_DECISION_SCHEMA_VERSION,
        materialObservation: observation, sourceContextDigest, operationContextDigest, scalarProof,
        contextSources: execution.contextSources,
        materialState: held ? "held" : "independent",
      };
      return lexicalProfile ? foodLexicalMaterialResolutionDecisionSchema.parse(decision)
        : foodMaterialResolutionDecisionSchema.parse(decision);
    }));
    // The final await above can outlive a grant even with a valid replay.
    // Do not return a retained proof from either native lane after its authority ends.
    if (nativeOriginalText && (waClarification ? await waNativeDigest() : webNativeDigest()) !== expectedNativeDigest)
      throw new TypeError("Native lexical snapshot authority lost");
    // Each row is parsed before its promise settles, as in R5. A foreign
    // decision revision is never dropped or converted to satisfy an overload.
    if (lexicalProfile) {
      if (!result.every((row): row is FoodLexicalMaterialResolutionDecision =>
        row.schemaVersion === FOOD_LEXICAL_MATERIAL_RESOLUTION_DECISION_SCHEMA_VERSION))
        throw new TypeError("Material lexical: revisão de decisão incompatível");
      return result;
    }
    if (!result.every((row): row is FoodMaterialResolutionDecision =>
      row.schemaVersion === FOOD_MATERIAL_RESOLUTION_DECISION_SCHEMA_VERSION))
      throw new TypeError("Material: revisão de decisão incompatível");
    return result;
  }
  if ("sourceContext" in batchContext || typeof options === "object" && "materialContractVersion" in options)
    throw new TypeError("Material multimodal: versão ou contexto incompatível");
  const context = batchContext;
  const legacyObservations = observationsInput as readonly FoodObservation[];
  assertDistinctObservations(legacyObservations);
  if (typeof options === "object") {
    // The batch routes validated observations with their own structured scope;
    // it never converts a decision or any of its fields back into input text.
    const items = legacyObservations.map(observation => ({
      observation,
      scope: { ...context, previousDecision: options.previousDecisions?.get(observation.observationId) },
      attempt: {
        attemptVersion: options.attemptVersion, requestKey: options.requestKey,
        savedDeferred: options.savedDeferred?.get(observation.observationId),
      },
    }));
    return Promise.all(items.map(({ observation, scope, attempt }) =>
      resolveFoodObservation(observation, scope, store, attempt)));
  }
  return Promise.all(legacyObservations.map(item => resolveFoodObservation(item, context, store, options)));
}
