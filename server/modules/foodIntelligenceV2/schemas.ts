/**
 * Schemas executáveis dos contratos V2.
 *
 * A superfície pública permanece neste módulo; definições internas são separadas
 * por responsabilidade para manter o contrato auditável sem alterar consumidores.
 */
import { z } from "zod";
import {
  FOOD_CONTEXT_STATUSES,
  FOOD_CONTRACT_LIMITS,
  FOOD_MATERIAL_OBSERVATION_SCHEMA_VERSION,
  FOOD_MATERIAL_CLARIFICATION_OBSERVATION_SCHEMA_VERSION,
  FOOD_MULTISOURCE_MATERIAL_OBSERVATION_SCHEMA_VERSION,
  FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION,
  FOOD_LEXICAL_MATERIAL_RESOLUTION_DECISION_SCHEMA_VERSION,
  FOOD_MATERIAL_RESOLUTION_DECISION_SCHEMA_VERSION,
  FOOD_OBSERVATION_SCHEMA_VERSION,
  FOOD_OPERATION_ENVELOPE_SCHEMA_VERSION,
  FOOD_RESOLUTION_DECISION_SCHEMA_VERSION,
  type FoodDecisionNextAction,
  type FoodDecisionStatus,
  type FoodEvidenceOrigin,
} from "./contracts";
import {
  isValidIsoDate,
  nonEmptyText,
  nullableOpaqueId,
  nullableText,
  opaqueId,
  positiveInt,
} from "./schemaShared";
import { foodObservationSchema, type FoodObservation } from "./observationSchemas";
import {
  foodMaterialObservationBatchSchema, foodMaterialClarificationObservationBatchSchema,
  type FoodMaterialObservation, type FoodMaterialClarificationObservation,
} from "./materialObservationSchemas";
import { foodResolutionDecisionSchema, type FoodResolutionDecision } from "./decisionSchemas";
import { foodMultisourceMaterialObservationBatchSchema, foodMultisourceMaterialObservationSchema, type FoodMultisourceMaterialObservation } from "./materialMultisourceSchemas";
import { foodLexicalMaterialObservationBatchSchema, foodLexicalMaterialObservationSchema, type FoodLexicalMaterialObservation } from "./materialLexicalSchemas";

export const foodMealOperationSchema = z.strictObject({
  action: nonEmptyText.max(60),
  targetMeal: nonEmptyText.max(80),
  date: z
    .string()
    .trim()
    .refine(
      isValidIsoDate,
      "MealOperation.date exige data calendárica ISO válida (YYYY-MM-DD)."
    ),
});

const foodContextSourceSchema = (name: string) =>
  z
    .strictObject({
      status: z.enum(FOOD_CONTEXT_STATUSES),
      reason: nullableText(FOOD_CONTRACT_LIMITS.shortText),
      sourceRef: nullableOpaqueId(512),
    })
    .refine(
      source => source.status === "available" || source.reason !== null,
      `Contexto ${name} indisponível exige motivo estruturado; falha de consulta não vira ausência.`
    )
    .refine(
      source => source.status !== "available" || source.sourceRef !== null,
      `Contexto ${name} disponível exige sourceRef explícito para preservar a origem.`
    );

export const foodContextSourcesSchema = z.strictObject({
  previousMessage: foodContextSourceSchema("previousMessage"),
  preferences: foodContextSourceSchema("preferences"),
  recentHistory: foodContextSourceSchema("recentHistory"),
});

export const foodOperationEnvelopeSchema = z.strictObject({
  schemaVersion: z.literal(FOOD_OPERATION_ENVELOPE_SCHEMA_VERSION),
  traceId: opaqueId(),
  idempotencyKey: opaqueId(),
  ownerUserId: positiveInt,
  conversationRef: nullableOpaqueId(200),
  turnRef: nullableOpaqueId(200),
  effectiveTimeZone: nonEmptyText.max(80),
  mealOperation: foodMealOperationSchema.nullable(),
  contextSources: foodContextSourcesSchema,
  revisions: z.strictObject({
    code: nonEmptyText.max(FOOD_CONTRACT_LIMITS.shortText),
    knowledge: nonEmptyText.max(FOOD_CONTRACT_LIMITS.shortText),
    lexicon: nonEmptyText.max(FOOD_CONTRACT_LIMITS.shortText),
    policy: nonEmptyText.max(FOOD_CONTRACT_LIMITS.shortText),
    resolver: nonEmptyText.max(FOOD_CONTRACT_LIMITS.shortText),
  }),
});


export type MealOperation = z.infer<typeof foodMealOperationSchema>;
export type FoodOperationEnvelope = z.infer<typeof foodOperationEnvelopeSchema>;
export type FoodContractIssue = {
  path: string;
  code: string;
  message: string;
};

export type FoodContractParseResult<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      code: "unsupported-schema-version" | "invalid-contract";
      issues: FoodContractIssue[];
    };

function toIssues(error: z.ZodError): FoodContractIssue[] {
  return error.issues.map(issue => ({
    path: issue.path.map(String).join("."),
    code: String(issue.code),
    message: issue.message,
  }));
}

function readSchemaVersion(input: unknown): number | null {
  if (typeof input !== "object" || input === null) return null;
  const value = (input as { schemaVersion?: unknown }).schemaVersion;
  return typeof value === "number" ? value : null;
}

function parseContract<T>(
  schema: z.ZodType<T>,
  supportedVersion: number,
  input: unknown
): FoodContractParseResult<T> {
  const version = readSchemaVersion(input);
  if (version !== null && version !== supportedVersion) {
    return {
      ok: false,
      code: "unsupported-schema-version",
      issues: [
        {
          path: "schemaVersion",
          code: "unsupported_schema_version",
          message: `Versão de contrato não suportada: ${version}. Versão exigida: ${supportedVersion}.`,
        },
      ],
    };
  }
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      code: "invalid-contract",
      issues: toIssues(parsed.error),
    };
  }
  return { ok: true, value: parsed.data };
}

/** Valida `FoodObservation` sem mutar a entrada. */
export function parseFoodObservation(
  input: unknown
): FoodContractParseResult<FoodObservation> {
  return parseContract(
    foodObservationSchema,
    FOOD_OBSERVATION_SCHEMA_VERSION,
    input
  );
}

/** Valida só a revisão material 3 em lote; não converte observações históricas. */
export function parseFoodMaterialObservationBatch(
  input: unknown
): FoodContractParseResult<FoodMaterialObservation[]> {
  return parseMaterialBatch(input, FOOD_MATERIAL_OBSERVATION_SCHEMA_VERSION, foodMaterialObservationBatchSchema);
}

/** Revisão material 4 opt-in, sem conversão de fragmentos ou de revisões anteriores. */
export function parseFoodMaterialClarificationObservationBatch(
  input: unknown
): FoodContractParseResult<FoodMaterialClarificationObservation[]> {
  return parseMaterialBatch(input, FOOD_MATERIAL_CLARIFICATION_OBSERVATION_SCHEMA_VERSION,
    foodMaterialClarificationObservationBatchSchema);
}

/** R5 valida o lote inteiro contra o inventário fornecido pelo adaptador. */
export function parseFoodMultisourceMaterialObservationBatch(
  input: unknown, sourceContext: unknown,
): FoodContractParseResult<FoodMultisourceMaterialObservation[]> {
  return parseMaterialBatch(input, FOOD_MULTISOURCE_MATERIAL_OBSERVATION_SCHEMA_VERSION,
    foodMultisourceMaterialObservationBatchSchema(sourceContext));
}

/** R6 is an explicit lexical revision, not a widening of R5. */
export function parseFoodLexicalMaterialObservationBatch(
  input: unknown, sourceContext: unknown,
): FoodContractParseResult<FoodLexicalMaterialObservation[]> {
  return parseMaterialBatch(input, FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION,
    foodLexicalMaterialObservationBatchSchema(sourceContext));
}

function parseMaterialBatch<T>(input: unknown, revision: number, schema: z.ZodType<T[]>): FoodContractParseResult<T[]> {
  if (Array.isArray(input) && input.length <= FOOD_CONTRACT_LIMITS.observations) {
    const incompatible = input.findIndex(row => {
      const version = readSchemaVersion(row);
      return version !== null && version !== revision;
    });
    if (incompatible >= 0) {
      return {
        ok: false,
        code: "unsupported-schema-version",
        issues: [{
          path: incompatible + ".schemaVersion",
          code: "unsupported_schema_version",
          message: `Lote de vínculos materiais exige observações da mesma revisão ${revision}.`,
        }],
      };
    }
  }
  const parsed = schema.safeParse(input);
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, code: "invalid-contract", issues: toIssues(parsed.error) };
}

/** Valida `FoodResolutionDecision` sem mutar a entrada. */
export function parseFoodResolutionDecision(
  input: unknown
): FoodContractParseResult<FoodResolutionDecision> {
  return parseContract(
    foodResolutionDecisionSchema,
    FOOD_RESOLUTION_DECISION_SCHEMA_VERSION,
    input
  );
}

/** Valida o envelope interno da operação (inclui `MealOperation` separado). */
export function parseFoodOperationEnvelope(
  input: unknown
): FoodContractParseResult<FoodOperationEnvelope> {
  return parseContract(
    foodOperationEnvelopeSchema,
    FOOD_OPERATION_ENVELOPE_SCHEMA_VERSION,
    input
  );
}

/** `status`/`nextAction` aceitos pelo contrato (reexportado para consumidores). */
export type { FoodDecisionNextAction, FoodDecisionStatus, FoodEvidenceOrigin };

export { foodAnchorSchema, foodEvidenceSchema, foodQualifierSchema } from "./schemaShared";
export type { FoodAnchor, FoodEvidence, FoodQualifier } from "./schemaShared";
export * from "./observationSchemas";
export * from "./decisionSchemas";

export type { FoodMaterialObservation, FoodMaterialClarificationObservation, FoodClarificationEvidence } from "./materialObservationSchemas";

export type { FoodMultisourceMaterialObservation, FoodMaterialSourceContext } from "./materialMultisourceSchemas";
export type { FoodLexicalMaterialObservation } from "./materialLexicalSchemas";

/** New canonical decision revision. R2 validation is untouched. The material
 * reference is embedded without a downgrade; the context source dispositions
 * are those of the separately authenticated envelope, not producer claims.
 */
export const heldState = z.literal("held");
const independentState = z.literal("independent");
const materialDecisionBase = z.strictObject({
  ...foodResolutionDecisionSchema.shape,
  schemaVersion: z.literal(FOOD_MATERIAL_RESOLUTION_DECISION_SCHEMA_VERSION),
  ownerUserId: positiveInt,
  revision: z.literal(1),
  materialObservation: foodMultisourceMaterialObservationSchema,
  sourceContextDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  operationContextDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  contextSources: foodContextSourcesSchema,
  scalarProof: z.strictObject({
    profile: z.literal("r4-source-exact"),
    lexicalAtUtc: z.string().datetime(),
    lexiconSnapshotDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  }).nullable(),
  materialState: z.union([heldState, independentState]),
});
const lexicalMaterialDecisionBase = z.strictObject({
  ...materialDecisionBase.shape,
  schemaVersion: z.literal(FOOD_LEXICAL_MATERIAL_RESOLUTION_DECISION_SCHEMA_VERSION),
  materialObservation: foodLexicalMaterialObservationSchema,
  scalarProof: z.strictObject({
    ...materialDecisionBase.shape.scalarProof.unwrap().shape,
    profile: z.literal("r6-lexical-source-exact"),
  }).nullable(),
});
function validateMaterialDecisionFields(
  decision: z.infer<typeof materialDecisionBase> | z.infer<typeof lexicalMaterialDecisionBase>,
  ctx: z.RefinementCtx,
) {
  // Common decision invariants only. This is not an observation downgrade:
  // the original R5 retains all material scopes, claims and anchors.
  const { materialObservation, sourceContextDigest, operationContextDigest,
    contextSources, scalarProof, materialState, ...common } = decision;
  const checked = foodResolutionDecisionSchema.safeParse({
    ...common, schemaVersion: FOOD_RESOLUTION_DECISION_SCHEMA_VERSION,
  });
  if (!checked.success) for (const issue of checked.error.issues) ctx.addIssue({ ...issue });
  const row = decision.materialObservation;
  const held = decision.materialState === heldState.value;
  const emptyFields = (value: Record<string, unknown>) =>
    Object.values(value).every(field => field == null || field === false ||
      Array.isArray(field) && field.length === 0);
  if (decision.observationIds.length !== 1 || decision.observationIds[0] !== row.observationId ||
      !held && (row.materialClaims.length !== 0 || decision.scalarProof === null) ||
      held && (decision.status !== "unknown" || decision.nextAction !== "clarify" ||
        !emptyFields(decision.quantity) || !emptyFields(decision.nutrition) ||
        !emptyFields(decision.identity) || decision.classification !== null ||
        decision.evidence.length !== 0 || decision.alternatives.length !== 0 ||
        decision.knowledgeValidity !== undefined ||
        decision.reasonCodes.includes("non_food"))) {
    ctx.addIssue({ code: "custom", path: ["materialState"],
      message: "Decisão material exige a observação original; fatos retidos não autorizam proposta." });
  }
}
export const foodMaterialResolutionDecisionSchema = materialDecisionBase.superRefine(validateMaterialDecisionFields);
export type FoodMaterialResolutionDecision = z.infer<typeof foodMaterialResolutionDecisionSchema>;
const resolvedLexicalStatus = z.literal("resolved");
export const foodLexicalMaterialResolutionDecisionSchema = lexicalMaterialDecisionBase.superRefine((decision, ctx) => {
  validateMaterialDecisionFields(decision, ctx);
  if (decision.materialState === independentState.value && decision.status !== resolvedLexicalStatus.value)
    ctx.addIssue({ code: "custom", path: ["materialState"], message: "Prova lexical sem resolução governada completa permanece retida." });
});
export type FoodLexicalMaterialResolutionDecision = z.infer<typeof foodLexicalMaterialResolutionDecisionSchema>;
