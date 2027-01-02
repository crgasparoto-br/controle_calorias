import { z } from "zod";
import {
  FOOD_CONTRACT_LIMITS,
  FOOD_MATERIAL_CLARIFICATION_OBSERVATION_SCHEMA_VERSION,
  FOOD_MATERIAL_OBSERVATION_SCHEMA_VERSION,
  isGovernedEvidenceField,
} from "./contracts";
import {
  foodObservationSchema,
  validateFoodObservationFields,
} from "./observationSchemas";
import {
  foodAnchorSchema,
  foodEvidenceSchemaForFields,
  nonEmptyText,
  opaqueId,
} from "./schemaShared";
import { hasWrittenClarificationContext, readWrittenClarificationPrefix, readWrittenMetricPhrase, readNeutralTerminalMetricSlots, readTerminalUnboundMetricSlots, splitFoodSurface, WRITTEN_MEASURE_UNITS, TERMINAL_CONSTITUENT_METRIC } from "./linguisticSurface";
import type { MaterialSegmentSyntax, Segment } from "./linguisticSurface";

// Schema-owned wire discriminants. Decoding/validation and cross-reference
// checks use the same declared values, without a vocabulary of food names.
export const ingredientEvidenceField = z.literal("material.ingredient");
const negationEvidenceField = z.literal("material.negation");
const incrementEvidenceField = z.literal("material.increment");
const measuredEvidenceField = z.literal("material.amount");
export const wholeQuantityEvidenceField = z.literal("quantity.value");
const materialEvidenceFieldSchema = z.union([
  ingredientEvidenceField,
  negationEvidenceField,
  incrementEvidenceField,
  measuredEvidenceField,
]);
export const boundStatus = z.literal("bound");
export const unresolvedStatus = z.literal("unresolved");
const unresolvedReasonSchema = z.enum([
  "owner_ambiguous",
  "owner_unknown",
  "increment_target_unresolved",
]);
export const ingredientClaimKind = z.literal("ingredient");
const negationClaimKind = z.literal("negation");
const incrementClaimKind = z.literal("increment");
const wholeQuantityTargetKind = z.literal("food_quantity");
const ingredientQuantityTargetKind = z.literal("ingredient_quantity");
const modalities = foodObservationSchema.shape.modality.enum;

export const materialEvidenceSchemaForFields = (acceptField: (field: string) => boolean) => foodEvidenceSchemaForFields(
  field => acceptField(field) || materialEvidenceFieldSchema.safeParse(field).success
)
  // The backlink belongs to the measured evidence, not the mutable claim
  // reference. Distinct anchors can carry equal values and labels.
  .safeExtend({ ingredientEvidenceId: opaqueId().optional() })
  .refine(
    evidence =>
      evidence.ingredientEvidenceId === undefined ||
      evidence.field === measuredEvidenceField.value,
    "A referência de ingrediente pertence apenas à evidência de medida material."
  );

const materialEvidenceSchema = materialEvidenceSchemaForFields(isGovernedEvidenceField);

const bindingSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: boundStatus,
    ownerObservationId: opaqueId(),
  }),
  z.strictObject({
    status: unresolvedStatus,
    reason: unresolvedReasonSchema,
    candidateObservationIds: z
      .array(opaqueId())
      .max(FOOD_CONTRACT_LIMITS.observations),
  }),
]);
const ingredientSchema = z.strictObject({
  name: nonEmptyText.max(FOOD_CONTRACT_LIMITS.nameText),
  evidenceId: opaqueId(),
});
const amountSchema = z.strictObject({
  value: z.number().finite().positive(),
  unit: nonEmptyText.max(40),
  evidenceId: opaqueId(),
});
const incrementTargetSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: wholeQuantityTargetKind,
    observationId: opaqueId(),
    evidenceId: opaqueId(),
  }),
  z.strictObject({
    kind: ingredientQuantityTargetKind,
    claimId: opaqueId(),
  }),
]);

const claimBase = { claimId: opaqueId(), binding: bindingSchema };
const materialClaimSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...claimBase,
    kind: ingredientClaimKind,
    ingredient: ingredientSchema,
    amount: amountSchema.nullable(),
  }),
  z.strictObject({
    ...claimBase,
    kind: negationClaimKind,
    ingredient: ingredientSchema,
    operatorEvidenceId: opaqueId(),
  }),
  z.strictObject({
    ...claimBase,
    kind: incrementClaimKind,
    ingredient: ingredientSchema.nullable(),
    operatorEvidenceId: opaqueId(),
    target: incrementTargetSchema.nullable(),
    unresolvedAmount: amountSchema.nullable(),
  }),
]);

// Same observation contract and refinements; new wire revision is opt-in.
export const materialObservationSchema = z
  .strictObject({
    ...foodObservationSchema.shape,
    // The legacy public schema still has its literal v2 and is not widened.
    schemaVersion: z.literal(FOOD_MATERIAL_OBSERVATION_SCHEMA_VERSION),
    // This entire revision is scoped to textual evidence, even without claims.
    modality: z.enum([modalities.text, modalities.audio_transcript]),
    evidence: z
      .array(materialEvidenceSchema)
      .max(FOOD_CONTRACT_LIMITS.collection),
    materialClaims: z
      .array(materialClaimSchema)
      .max(FOOD_CONTRACT_LIMITS.collection),
  })
  .superRefine(validateFoodObservationFields);

export type FoodMaterialObservation = z.infer<typeof materialObservationSchema>;
export type MaterialFields = Omit<FoodMaterialObservation, "schemaVersion" | "modality"> & {
  modality: z.infer<typeof foodObservationSchema>["modality"];
};
type MaterialClaim = z.infer<typeof materialClaimSchema>;
export type MaterialEvidence = z.infer<typeof materialEvidenceSchema>;
type LocatedClaim = {
  claim: MaterialClaim;
  observation: MaterialFields;
  path: (string | number)[];
};

function localAnchor(
  observation: MaterialFields,
  evidence: MaterialEvidence
) {
  const surface = observation.surfaceSpan;
  const anchor = evidence.anchor;
  if (
    anchor.sourceRef !== surface.sourceRef ||
    !surface.span ||
    !anchor.span ||
    surface.region !== null ||
    anchor.region !== null ||
    observation.rawInput === null ||
    anchor.span.start < surface.span.start ||
    anchor.span.end > surface.span.end ||
    anchor.span.end > observation.rawInput.length
  )
    return null;
  if (
    evidence.origin !==
    (observation.modality === modalities.audio_transcript
      ? "transcription"
      : "text")
  ) {
    return null;
  }
  return anchor.span;
}

function occurrenceKey(
  sourceRef: string,
  span: { start: number; end: number }
) {
  return JSON.stringify([sourceRef, span.start, span.end]);
}

type Span = { start: number; end: number };
type QuantityOccurrence = { span: Span; path: (string | number)[] };
type WholeQuantityOccurrence = QuantityOccurrence & {
  ownerObservationId: string;
};

function appendToSource<T>(
  index: Map<string, T[]>,
  sourceRef: string,
  value: T
) {
  const values = index.get(sourceRef);
  if (values) values.push(value);
  else index.set(sourceRef, [value]);
}

/**
 * Before the first conflict, all intervals still active at the current
 * start have one owner: two active owners would already have collided.
 * Keeping the interval that ends last catches nested ranges without
 * comparing every pair or mistaking adjacent half-open ranges for reuse.
 */
function firstSharedWholeMeasure(measures: WholeQuantityOccurrence[]) {
  let longest: WholeQuantityOccurrence | undefined;
  for (const item of measures.sort(
    (left, right) => left.span.start - right.span.start
  )) {
    if (
      longest &&
      item.span.start < longest.span.end &&
      item.ownerObservationId !== longest.ownerObservationId
    )
      return item;
    if (!longest || item.span.end > longest.span.end) longest = item;
  }
  return undefined;
}

/** Union the typed whole-quantity ranges for the half-open overlap test. */
function unionSpans(spans: Span[]): Span[] {
  const merged: Span[] = [];
  for (const span of spans.sort((left, right) => left.start - right.start)) {
    const previous = merged.at(-1);
    if (previous && span.start <= previous.end) {
      previous.end = Math.max(previous.end, span.end);
    } else {
      merged.push({ ...span });
    }
  }
  return merged;
}

/** Position is source-qualified, so equal offsets in different sources are not
 * the same occurrence. R3/R4 retain their exact single-source policy. */
export type MaterialPosition = z.infer<typeof foodAnchorSchema>;
type MaterialSourcePolicy = {
  position: (row: MaterialFields, evidence: MaterialEvidence) => MaterialPosition | null;
  sourceLiteral: (row: MaterialFields, position: MaterialPosition) => string | null;
  visualReported?: (evidence: MaterialEvidence) => boolean;
  candidate: (row: MaterialFields, candidate: MaterialFields) => boolean;
  visualCount?: (row: MaterialFields, evidence: MaterialEvidence, position: MaterialPosition) => boolean;
};
const singleSourcePolicy: MaterialSourcePolicy = {
  position: (row, evidence) => localAnchor(row, evidence) ? evidence.anchor : null,
  sourceLiteral: (row, position) => position.span ? row.rawInput?.slice(position.span.start, position.span.end) ?? null : null,
  candidate: (row, candidate) => candidate.surfaceSpan.sourceRef === row.surfaceSpan.sourceRef &&
    candidate.rawInput === row.rawInput && candidate.modality === row.modality,
};
function precedes(first: MaterialPosition | null, second: MaterialPosition | null) {
  return first !== null && second !== null && first.sourceRef === second.sourceRef &&
    first.span !== null && second.span !== null && first.span.end <= second.span.start;
}

export function validateMaterialBatch(
  observations: MaterialFields[],
  ctx: z.RefinementCtx,
  policy: MaterialSourcePolicy = singleSourcePolicy,
) {
  const addIssue = (path: (string | number)[], message: string) =>
    ctx.addIssue({ code: "custom", path, message });
  const byId = new Map<string, MaterialFields>();
  const sources = new Map<string, string>();
  const byClaim = new Map<string, LocatedClaim>();
  const usedEvidence = new Map<MaterialFields, Set<string>>();
  const occurrences = new Set<string>();
  const wholeQuantityOccurrences = new Map<string, WholeQuantityOccurrence[]>();
  const measuredOccurrences = new Map<string, QuantityOccurrence[]>();
  const incrementTargets = new Set<string>();
  const visualWholeCounts: { position: MaterialPosition; owner: string; path: (string | number)[] }[] = [];
  observations.forEach((observation, index) => {
    if (byId.has(observation.observationId)) {
      addIssue([index, "observationId"], "ID de observação duplicado no lote.");
    }
    byId.set(observation.observationId, observation);
    if (observation.rawInput !== null) {
      const ref = observation.surfaceSpan.sourceRef;
      if (sources.has(ref) && sources.get(ref) !== observation.rawInput) {
        addIssue(
          [index, "surfaceSpan"],
          "A mesma referência não pode ter textos diferentes."
        );
      }
      sources.set(ref, observation.rawInput);
    }
    let hasLocalWholeQuantity = false;
    for (const [evidenceIndex, evidence] of observation.evidence.entries()) {
      if (
        evidence.field !== wholeQuantityEvidenceField.value ||
        observation.quantityHints.value === null ||
        evidence.value !== observation.quantityHints.value ||
        evidence.unit !== observation.quantityHints.unit
      )
        continue;
      const position = policy.position(observation, evidence);
      if (position?.span) {
        hasLocalWholeQuantity = true;
        appendToSource(
          wholeQuantityOccurrences,
          position.sourceRef,
          {
            span: position.span,
            path: [index, "evidence", evidenceIndex],
            ownerObservationId: observation.observationId,
          }
        );
      } else if (position?.region && policy.visualCount?.(observation, evidence, position)) {
        hasLocalWholeQuantity = true;
        const region = position.region;
        if (visualWholeCounts.some(item => {
          const other = item.position.region!;
          return item.owner !== observation.observationId &&
            item.position.sourceRef === position.sourceRef &&
            other.x < region.x + region.width && region.x < other.x + other.width &&
            other.y < region.y + region.height && region.y < other.y + other.height;
        })) addIssue([index, "evidence", evidenceIndex], "Contagem visual não pode ser compartilhada entre donos.");
        visualWholeCounts.push({ position, owner: observation.observationId, path: [index, "evidence", evidenceIndex] });
      }
    }
    if (observation.quantityHints.value !== null && !hasLocalWholeQuantity) {
      addIssue(
        [index, "quantityHints"],
        "A quantidade do alimento exige evidência local com valor e unidade correspondentes."
      );
    }
    observation.materialClaims.forEach((claim, claimIndex) => {
      const path = [index, "materialClaims", claimIndex];
      if (byClaim.has(claim.claimId))
        addIssue(path, "ID de ocorrência duplicado no lote.");
      byClaim.set(claim.claimId, { claim, observation, path });
    });
  });

  for (const { claim, observation, path } of byClaim.values()) {
    const fail = (message: string) => addIssue(path, message);
    const used = usedEvidence.get(observation) ?? new Set<string>();
    usedEvidence.set(observation, used);
    const binding = claim.binding;
    if (binding.status === boundStatus.value) {
      if (
        binding.ownerObservationId !== observation.observationId ||
        observation.identityHints.foodName === null
      )
        fail("Vínculo deve estar na ocorrência do alimento dono.");
    } else {
      if (
        binding.reason ===
          unresolvedReasonSchema.enum.increment_target_unresolved &&
        (claim.kind !== incrementClaimKind.value ||
          binding.candidateObservationIds.length !== 1)
      ) {
        fail(
          "Um alvo de incremento pendente deve identificar o único dono comprovado."
        );
      }
      if (
        observation.identityHints.foodName !== null ||
        observation.unresolvedReason === null
      ) {
        fail("Vínculo pendente não pode materializar um item alimentar.");
      }
      const candidateIds = binding.candidateObservationIds;
      if (
        new Set(candidateIds).size !== candidateIds.length ||
        (binding.reason === unresolvedReasonSchema.enum.owner_ambiguous &&
          candidateIds.length < 2) ||
        (binding.reason === unresolvedReasonSchema.enum.owner_unknown &&
          candidateIds.length !== 0)
      ) {
        fail("Candidatos não correspondem à razão da pendência.");
      }
      for (const id of candidateIds) {
        const candidate = byId.get(id);
        if (
          !candidate ||
          candidate.identityHints.foodName === null ||
          !policy.candidate(observation, candidate)
        ) {
          fail("Candidato não identifica alimento na mesma fonte do lote.");
        }
      }
    }

    const fact = (
      id: string,
      field: string,
      expected?: string | number,
      unit?: string
    ) => {
      const evidence = observation.evidence.find(
        item => item.evidenceId === id
      );
      const position = evidence ? policy.position(observation, evidence) : null;
      used.add(id);
      if (
        !evidence ||
        !position ||
        (!position.span && field !== ingredientEvidenceField.value) ||
        evidence.field !== field ||
        (expected === undefined
          ? typeof evidence.value !== "string" || !evidence.value.trim()
          : evidence.value !== expected) ||
        evidence.unit !== (unit ?? null) ||
        (typeof evidence.value === "string" &&
          (position.span ? policy.sourceLiteral(observation, position) !== evidence.value :
            !policy.visualReported?.(evidence)))
      ) {
        fail(
          "Fato material exige evidência do campo, valor e fonte correspondentes."
        );
        return null;
      }
      return position;
    };
    const registerOccurrence = (
      kind: string,
      position: MaterialPosition | null
    ) => {
      if (!position) return;
      const sourceSpan = position.span ? occurrenceKey(position.sourceRef, position.span) :
        JSON.stringify([position.sourceRef, position.region]);
      const key = JSON.stringify([kind, sourceSpan]);
      if (occurrences.has(key))
        fail("A mesma ocorrência de origem foi utilizada mais de uma vez.");
      occurrences.add(key);
    };

    const registerMeasuredOccurrence = (position: MaterialPosition | null) => {
      if (position?.span)
        appendToSource(measuredOccurrences, position.sourceRef, {
          span: position.span,
          path,
        });
    };

    const ingredient = claim.ingredient;
    const ingredientSpan = ingredient
      ? fact(
          ingredient.evidenceId,
          ingredientEvidenceField.value,
          ingredient.name
        )
      : null;
    if (claim.kind === ingredientClaimKind.value) {
      registerOccurrence("ingredient", ingredientSpan);
      if (claim.amount) {
        const amountId = claim.amount.evidenceId;
        const evidence = observation.evidence.find(
          item => item.evidenceId === amountId
        );
        if (evidence?.ingredientEvidenceId !== claim.ingredient.evidenceId) {
          addIssue(
            [...path, "amount", "evidenceId"],
            "Evidência de medida deve preservar a referência à sua ocorrência de ingrediente."
          );
        }
        registerMeasuredOccurrence(
          fact(
            claim.amount.evidenceId,
            measuredEvidenceField.value,
            claim.amount.value,
            claim.amount.unit
          )
        );
      }
    } else {
      const operatorField =
        claim.kind === negationClaimKind.value
          ? negationEvidenceField
          : incrementEvidenceField;
      const operator = fact(claim.operatorEvidenceId, operatorField.value);
      registerOccurrence(claim.kind, operator);
      if (
        !operator ||
        (ingredientSpan && !precedes(operator, ingredientSpan))
      ) {
        fail("Operador deve anteceder o ingrediente ancorado no mesmo trecho.");
      }
      if (claim.kind === negationClaimKind.value) {
        registerOccurrence("ingredient", ingredientSpan);
        continue;
      }
      if (binding.status === unresolvedStatus.value) {
        registerOccurrence("ingredient", ingredientSpan);
        if (claim.target !== null)
          fail("Incremento pendente não pode indicar alvo resolvido.");
        if (claim.unresolvedAmount) {
          const amountId = claim.unresolvedAmount.evidenceId;
          const evidence = observation.evidence.find(
            item => item.evidenceId === amountId
          );
          if (evidence?.ingredientEvidenceId !== ingredient?.evidenceId) {
            fail(
              "Medida pendente deve referenciar sua ocorrência de ingrediente, quando presente."
            );
          }
          const amountSpan = fact(
            amountId,
            measuredEvidenceField.value,
            claim.unresolvedAmount.value,
            claim.unresolvedAmount.unit
          );
          if (amountSpan && !precedes(operator, amountSpan)) {
            fail(
              "Medida pendente deve estar ancorada após o operador do próprio incremento."
            );
          }
          registerMeasuredOccurrence(amountSpan);
        }
        continue;
      }
      const target = claim.target;
      if (claim.unresolvedAmount !== null || target === null) {
        fail(
          "Incremento vinculado exige ocorrência de quantidade sem valor duplicado."
        );
        continue;
      }
      const ingredientTarget =
        target.kind === ingredientQuantityTargetKind.value
          ? byClaim.get(target.claimId)
          : null;
      const targetId =
        target.kind === wholeQuantityTargetKind.value
          ? target.evidenceId
          : ingredientTarget?.claim.kind === ingredientClaimKind.value
            ? ingredientTarget.claim.amount?.evidenceId
            : null;
      const targetEvidence = observation.evidence.find(
        item => item.evidenceId === targetId
      );
      const targetSpan = targetEvidence
        ? policy.position(observation, targetEvidence)
        : null;
      const targetValid =
        target.kind === wholeQuantityTargetKind.value
          ? target.observationId === observation.observationId &&
            ingredient === null &&
            targetEvidence?.field === wholeQuantityEvidenceField.value &&
            observation.quantityHints.value !== null &&
            targetEvidence.value === observation.quantityHints.value &&
            targetEvidence.unit === observation.quantityHints.unit
          : ingredientTarget?.observation.observationId ===
              observation.observationId &&
            ingredientTarget.claim.kind === ingredientClaimKind.value &&
            ingredientTarget.claim.binding.status === boundStatus.value &&
            ingredientTarget.claim.ingredient.evidenceId ===
              ingredient?.evidenceId &&
            targetEvidence?.field === measuredEvidenceField.value;
      if (
        !targetValid ||
        !operator ||
        !targetSpan ||
        !precedes(operator, targetSpan)
      ) {
        fail(
          "Alvo do incremento deve identificar a medida posterior da mesma ocorrência dona."
        );
      }
      if (targetSpan?.span) {
        const key = occurrenceKey(
          targetSpan.sourceRef,
          targetSpan.span
        );
        if (incrementTargets.has(key))
          fail("Operadores distintos não podem compartilhar o mesmo alvo.");
        incrementTargets.add(key);
      }
    }
  }
  for (const wholeMeasures of wholeQuantityOccurrences.values()) {
    const shared = firstSharedWholeMeasure(wholeMeasures);
    if (shared)
      addIssue(
        shared.path,
        "Uma ocorrência de medida não pode ter dois alimentos donos."
      );
  }

  // Compare typed source spans, not numeric text. Touching half-open ranges
  // are distinct. Whole quantities and measured occurrences own different
  // indexes; a reference to a quantity (e.g. an increment) adds no measure.
  for (const [sourceRef, measures] of measuredOccurrences) {
    const occupied = unionSpans(
      (wholeQuantityOccurrences.get(sourceRef) ?? []).map(item => item.span)
    );
    let nextOccupied = 0;
    let previousMeasureEnd = -1;
    for (const { span, path } of measures.sort(
      (left, right) => left.span.start - right.span.start
    )) {
      while (
        nextOccupied < occupied.length &&
        occupied[nextOccupied].end <= span.start
      )
        nextOccupied++;
      if (
        nextOccupied < occupied.length &&
        occupied[nextOccupied].start < span.end
      ) {
        addIssue(
          path,
          "Medida material não pode sobrepor a quantidade do alimento."
        );
      }
      if (span.start < previousMeasureEnd) {
        addIssue(path, "Ocorrências de medida material não podem se sobrepor.");
      }
      previousMeasureEnd = Math.max(previousMeasureEnd, span.end);
    }
  }
  observations.forEach((observation, index) => {
    const used = usedEvidence.get(observation);
    observation.evidence.forEach((evidence, evidenceIndex) => {
      if (
        materialEvidenceFieldSchema.safeParse(evidence.field).success &&
        !used?.has(evidence.evidenceId)
      ) {
        addIssue(
          [index, "evidence", evidenceIndex],
          "Evidência material exige ocorrência correspondente."
        );
      }
    });
  });
}

export const foodMaterialObservationBatchSchema = z
  .array(materialObservationSchema)
  .max(FOOD_CONTRACT_LIMITS.observations)
  .superRefine((rows, ctx) => validateMaterialBatch(rows, ctx));


const writtenLiteralShape = {
  literal: z.string().min(1).max(FOOD_CONTRACT_LIMITS.shortText),
  anchor: foodAnchorSchema,
};
const writtenMeasureSchema = z.strictObject({
  ...writtenLiteralShape,
  value: z.number().finite().positive(),
  unit: z.enum(WRITTEN_MEASURE_UNITS),
});
const affectedWrittenMeasureSchema = z.strictObject({
  measure: writtenMeasureSchema,
  writtenNominal: z.strictObject(writtenLiteralShape),
});
export type WrittenAffectedMeasure = z.infer<typeof affectedWrittenMeasureSchema>;

// Internal affected-only variant, never accepted by the legacy parser or
// any observation schema. A written metric does not classify its neighbor.
const neutralWrittenMeasureSchema = z.strictObject({
  profile: z.literal("neutral_literal_v1"),
  measure: writtenMeasureSchema,
  writtenNominal: z.null(),
});
export type NeutralWrittenAffectedMeasure = z.infer<typeof neutralWrittenMeasureSchema>;

export function parseNeutralWrittenAffectedMeasure(
  input: unknown, rawInput: string, affected: FoodMaterialClarificationObservation["surfaceSpan"],
): NeutralWrittenAffectedMeasure | null {
  const parsed = neutralWrittenMeasureSchema.safeParse(input);
  const { span, sourceRef, region } = affected;
  if (!parsed.success || region !== null || !span ||
      span.start !== rawInput.length - rawInput.trimStart().length ||
      span.end !== rawInput.trimEnd().length) return null;
  const slots = readNeutralTerminalMetricSlots(rawInput.slice(span.start, span.end));
  if (!slots) return null;
  const projected = { ...slots.measure, start: span.start + slots.measure.start, end: span.start + slots.measure.end };
  if (!sameWrittenSlot(sourceRef, projected, parsed.data.measure) ||
      projected.value !== parsed.data.measure.value || projected.unit !== parsed.data.measure.unit) return null;
  return parsed.data;
}

/** Explicit new affected-only material profile. Its structure is not a
 * source grant, lexical role or permission to consume a measured amount. */
const terminalUnboundMeasureSchema = z.strictObject({
  profile: z.literal("terminal_unbound_metric_v1"),
  measure: writtenMeasureSchema,
  writtenNominal: z.null(),
  binding: z.strictObject({ status: unresolvedStatus, reason: z.literal("owner_unknown") }),
});
export type TerminalUnboundMeasure = z.infer<typeof terminalUnboundMeasureSchema>;

export function parseTerminalUnboundMeasure(
  input: unknown, rawInput: string, affected: FoodMaterialClarificationObservation["surfaceSpan"],
  selector?: typeof TERMINAL_CONSTITUENT_METRIC,
): TerminalUnboundMeasure | null {
  const parsed = terminalUnboundMeasureSchema.safeParse(input);
  const { span, sourceRef, region } = affected;
  if (!parsed.success || region !== null || !span ||
      selector !== undefined && selector !== TERMINAL_CONSTITUENT_METRIC) return null;
  const constituentProfile = selector === TERMINAL_CONSTITUENT_METRIC;
  const previousSlots = constituentProfile ? null : readTerminalUnboundMetricSlots(rawInput, span)?.literal;
  if (!constituentProfile && !previousSlots) return null;
  const syntax: MaterialSegmentSyntax[] = [];
  const parts = splitFoodSurface(rawInput, [], [], syntax, {
    allowUnquantified: true, retainWrittenMeasure: true, allowExplicitOwnerAlternatives: true,
    ...(constituentProfile ? { terminalConstituentMetric: TERMINAL_CONSTITUENT_METRIC } as const : {}),
  });
  const index = parts.findIndex(part => part.start === span.start && part.end === span.end);
  const shape = syntax[index];
  if (!shape || shape.materialOperator !== constituentProfile || shape.continuation || shape.withheldScope ||
      shape.possibleLateVetoScope || shape.measure || shape.negation || shape.affirmation ||
      shape.pendingIncrement || shape.ambiguousCommaWritten) return null;
  const slots = constituentProfile ? shape.terminalConstituentMeasure : previousSlots;
  if (!slots || !sameWrittenSlot(sourceRef, slots.measure, parsed.data.measure) ||
      slots.measure.value !== parsed.data.measure.value || slots.measure.unit !== parsed.data.measure.unit) return null;
  return parsed.data;
}

const clarificationEvidenceSchema = z.strictObject({
  operatorEvidenceId: opaqueId(),
  measure: writtenMeasureSchema,
  writtenNominal: z.strictObject(writtenLiteralShape).nullable(),
});
export type FoodClarificationEvidence = z.infer<typeof clarificationEvidenceSchema>;

export const materialClarificationObservationSchema = z
  .strictObject({
    ...materialObservationSchema.shape,
    schemaVersion: z.literal(FOOD_MATERIAL_CLARIFICATION_OBSERVATION_SCHEMA_VERSION),
    clarificationEvidence: clarificationEvidenceSchema.nullable(),
  })
  .superRefine(validateFoodObservationFields);
export type FoodMaterialClarificationObservation = z.infer<typeof materialClarificationObservationSchema>;

function sameWrittenSlot(
  sourceRef: string, projected: Segment,
  written: Pick<FoodClarificationEvidence["measure"], "anchor" | "literal">
) {
  const { anchor, literal } = written;
  return anchor.sourceRef === sourceRef && anchor.region === null &&
    anchor.span?.start === projected.start && anchor.span.end === projected.end &&
    literal === projected.text;
}

/** Validate the affected-only projection without adding any claim or identity. */
export function parseWrittenAffectedMeasure(
  input: unknown, rawInput: string, affected: FoodMaterialClarificationObservation["surfaceSpan"],
): WrittenAffectedMeasure | null {
  const parsed = affectedWrittenMeasureSchema.safeParse(input);
  const { span, sourceRef, region } = affected;
  if (!parsed.success || region !== null || !span || span.end > rawInput.length) return null;
  const projected = readWrittenMetricPhrase({ ...span, text: rawInput.slice(span.start, span.end) }, []);
  if (!projected?.writtenNominal ||
      !sameWrittenSlot(sourceRef, projected.measure, parsed.data.measure) ||
      !sameWrittenSlot(sourceRef, projected.writtenNominal, parsed.data.writtenNominal) ||
      projected.measure.value !== parsed.data.measure.value ||
      projected.measure.unit !== parsed.data.measure.unit) return null;
  return parsed.data;
}

type ClarificationFields = MaterialFields & { clarificationEvidence: FoodClarificationEvidence | null };

function isOnlyPendingIncrement(row: ClarificationFields, evidenceId: string) {
  const [claim] = row.materialClaims;
  const [operator] = row.evidence;
  return row.normalizedInput === null && row.unresolvedReason === "unknown_surface" &&
    row.alternatives.length === 0 && row.normalizationPath.length === 0 &&
    Object.values(row.quantityHints).every(value => value === null) &&
    Object.values(row.identityHints).every(value => value === null || Array.isArray(value) && value.length === 0) &&
    row.materialClaims.length === 1 && claim?.kind === "increment" &&
    claim.binding.status === "unresolved" && claim.binding.reason === "owner_unknown" &&
    claim.binding.candidateObservationIds.length === 0 &&
    claim.unresolvedAmount === null && claim.ingredient === null && claim.target === null &&
    claim.operatorEvidenceId === evidenceId &&
    row.evidence.length === 1 && operator?.evidenceId === evidenceId &&
    !operator.verified && operator.sourceId === null;
}

function hasMatchingClarificationSource(
  row: ClarificationFields, clarification: FoodClarificationEvidence
) {
  const { rawInput, surfaceSpan: { sourceRef, span } } = row;
  const operator = localAnchor(row, row.evidence[0]);
  if (!span || !operator || rawInput === null || !hasWrittenClarificationContext(rawInput, span)) return false;
  const written = readWrittenClarificationPrefix({
    ...span, text: rawInput.slice(span.start, span.end),
  }, operator);
  if (!written || written.measure.value !== clarification.measure.value ||
      written.measure.unit !== clarification.measure.unit ||
      !sameWrittenSlot(sourceRef, written.measure, clarification.measure)) return false;
  if (written.writtenNominal === null) return clarification.writtenNominal === null;
  return clarification.writtenNominal !== null &&
    sameWrittenSlot(sourceRef, written.writtenNominal, clarification.writtenNominal);
}

export function validateWrittenClarificationBatch(
  observations: ClarificationFields[], ctx: z.RefinementCtx
) {
  observations.forEach((row, index) => {
    const clarification = row.clarificationEvidence;
    if (clarification === null) return;
    const { span, sourceRef } = row.surfaceSpan;
    const overlaps = observations.some(other => {
      const anchor = other.surfaceSpan;
      return other !== row && anchor.sourceRef === sourceRef && span !== null && anchor.span !== null &&
        anchor.span.start < span.end && span.start < anchor.span.end;
    });
    if (overlaps || !isOnlyPendingIncrement(row, clarification.operatorEvidenceId) ||
        !hasMatchingClarificationSource(row, clarification)) {
      ctx.addIssue({ code: "custom", path: [index, "clarificationEvidence"],
        message: "Medida de esclarecimento exige uma única pendência local, sem atribuição material." });
    }
  });
}

export const foodMaterialClarificationObservationBatchSchema = z
  .array(materialClarificationObservationSchema)
  .max(FOOD_CONTRACT_LIMITS.observations)
  .superRefine((rows, ctx) => {
    validateMaterialBatch(rows, ctx);
    validateWrittenClarificationBatch(rows, ctx);
  });
