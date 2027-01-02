/**
 * #1304 — Camada de Compreensão Linguística V2, sem cutover de entrypoints.
 * Observa a superfície: nunca resolve variante, nutrição ou MealOperation.
 * Fonte: ADR Food Intelligence Resolver V2 §4.1–4.2 e §7.1.1.
 */
import { z } from "zod";
import { createHash } from "node:crypto";
import { types } from "node:util";
import { DEFAULT_FOOD_LOCALE, FOOD_CONTRACT_LIMITS, FOOD_INPUT_TYPES, FOOD_MATERIAL_CLARIFICATION_OBSERVATION_SCHEMA_VERSION, FOOD_MATERIAL_OBSERVATION_SCHEMA_VERSION, FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION } from "./contracts";
import { foodQualifierSchema } from "./schemaShared";
import { foldFoodSurface, readQuantity, recognizedUnit, splitFoodSurface, trimSpan, readTerminalMetricSlots, readNeutralTerminalMetricSlots, readTerminalUnboundMetricSlots, isCompleteHardSemicolonPartition, TERMINAL_CONSTITUENT_METRIC } from "./linguisticSurface";
import type { ExplicitIngredientAffirmation, ExplicitIngredientMeasure, ExplicitIngredientNegation, PendingIncrementCue, PendingIncrementMode, FoodQuantitySourceSpans, GovernedUnitAlias, MaterialSegmentSyntax, Segment, Span, SpokenMetricContext } from "./linguisticSurface";
export { foldFoodSurface, splitFoodSurface, TERMINAL_CONSTITUENT_METRIC } from "./linguisticSurface";
import {
  parseFoodMaterialClarificationObservationBatch, parseFoodMaterialObservationBatch, parseFoodObservation,
  type FoodClarificationEvidence, type FoodMaterialClarificationObservation, type FoodMaterialObservation, type FoodObservation,
} from "./schemas";
import { materialClarificationObservationSchema, parseWrittenAffectedMeasure, type WrittenAffectedMeasure, parseNeutralWrittenAffectedMeasure, type NeutralWrittenAffectedMeasure, parseTerminalUnboundMeasure, type TerminalUnboundMeasure } from "./materialObservationSchemas";
import { isLinguisticLexiconEntryValidAt } from "./linguisticLexiconValidity";
import { lexicalSourceEvidenceField, lexicalCatalogEvidenceField, type FoodLexicalMaterialObservation } from "./materialLexicalSchemas";

export type LinguisticModality = "text" | "audio_transcript" | "image";
export type LexiconKind =
  | "slang" | "abbreviation" | "regionalism" | "typo"
  | "alias_surface" | "portion_term" | "unit_term" | "protected_token";

export type GovernedLexiconEntry = {
  id: number;
  term: string;
  normalizedTerm: string;
  kind: LexiconKind;
  targetType: "canonical_term" | "food_variant" | "none";
  targetRef: string | null;
  locale: string;
  scope: "global" | "user";
  userId: number | null;
  source: "user_confirmed" | "imported" | "system_suggested" | null;
  status: "verified" | "provisional" | "pending_review" | "rejected" | "revoked" | "active";
  confidence: number | null;
  requiresClarification: boolean;
  current: boolean;
  validFrom: Date | null;
  validTo: Date | null;
};

export interface LinguisticLexiconStore {
  load(input: { locale: "pt-BR"; ownerUserId: number | null; revision: string; now: Date }): Promise<readonly GovernedLexiconEntry[]>;
}

// The existing reader factory binds its cloned snapshot to this instance.
// Nothing on the reader exposes or can replace the private verifier.
const pinnedSnapshotReaders = new WeakMap<LinguisticLexiconStore,
  (context: SyntheticR4TranscriptContext) => LinguisticLexiconStore | null>();

/** One immutable caller-authorized lexical snapshot. This is a read view of
 * actual governed entries, not a second dictionary or provider lookup. */
export function createPinnedLinguisticReader(entries: readonly GovernedLexiconEntry[], authority: {
  ownerUserId: number | null; revision: string; lexicalAtUtc: string;
}): LinguisticLexiconStore {
  const snapshot = structuredClone(entries);
  const { ownerUserId, revision, lexicalAtUtc } = authority;
  const reader: LinguisticLexiconStore = { async load(request) {
    if (request.ownerUserId !== ownerUserId || request.revision !== revision ||
        request.now.toISOString() !== lexicalAtUtc || request.locale !== DEFAULT_FOOD_LOCALE)
      throw new TypeError("Material lexical snapshot authority");
    return structuredClone(snapshot);
  } };
  const load = reader.load;
  pinnedSnapshotReaders.set(reader, (context) => {
    const descriptor = Object.getOwnPropertyDescriptor(reader, "load");
    if (!descriptor || !("value" in descriptor) || descriptor.value !== load || context.ownerUserId !== ownerUserId ||
        context.lexiconRevision !== revision || context.lexicalAtUtc !== lexicalAtUtc ||
        typeof context.lexiconSnapshotDigest !== "string") return null;
    try {
      return context.lexiconSnapshotDigest === createHash("sha256").update(JSON.stringify(snapshot)).digest("hex")
        ? Object.freeze({ load }) : null;
    } catch { return null; }
  });
  return reader;
}

export type LinguisticRequest = {
  rawText: string;
  sourceRef: string;
  modality: LinguisticModality;
  /** Source transcript confidence in [0,1], not semantic certainty or verification. */
  transcriptionConfidence?: number | null;
  /** OCR role comes from a validated boundary, never inferred from untrusted label text. */
  imageRegionRole?: "front_identity" | "caption" | "nutrition_label" | "ingredients";
  imageRegion?: FoodObservation["surfaceSpan"]["region"];
  locale?: string | null;
  ownerUserId: number | null;
  lexiconRevision: string;
  now?: Date;
  /**
   * #1306 owns calibration and the production decision to use S3.
   * With no eligibility predicate, S3 is never called.
   */
  shouldInterpretResidual?: (observation: Readonly<FoodObservation>) => boolean;
  interpreterVersion?: string;
};

/** Independently authored synthetic transcript context, diagnostic only.
 * Equality is not authentication or ASR accuracy. No native caller uses it. */
export type SyntheticR4TranscriptContext = Readonly<{
  sourceRef: string; rawText: string; modality: "audio_transcript";
  ownerUserId: number | null; lexiconRevision: string; lexicalAtUtc: string;
  transcriptionConfidence: number | null | undefined; reader: LinguisticLexiconStore; lexiconSnapshotDigest: string;
}>;
function snapshotSyntheticR4Context(context: SyntheticR4TranscriptContext): SyntheticR4TranscriptContext | null {
  if (context === null || typeof context !== "object" || types.isProxy(context)) return null;
  const prototype = Object.getPrototypeOf(context);
  if (prototype !== Object.prototype && prototype !== null) return null;
  const keys = ["sourceRef", "rawText", "modality", "ownerUserId", "lexiconRevision", "lexicalAtUtc",
    "transcriptionConfidence", "reader", "lexiconSnapshotDigest"] as const;
  const descriptors = Object.getOwnPropertyDescriptors(context);
  if (Reflect.ownKeys(descriptors).length !== keys.length ||
      keys.some(key => !descriptors[key] || !("value" in descriptors[key]))) return null;
  // Only own data values cross this boundary. Exact scalar/reader equality
  // and the owned snapshot digest below validate the copied shape.
  return Object.freeze(Object.fromEntries(keys.map(key => [key, descriptors[key].value]))) as SyntheticR4TranscriptContext;
}

function syntheticR4TranscriptReader(request: LinguisticRequest, reader: LinguisticLexiconStore,
  offered: SyntheticR4TranscriptContext): LinguisticLexiconStore | null {
  const context = snapshotSyntheticR4Context(offered);
  const [, transcriptModality] = FOOD_INPUT_TYPES;
  if (!context || context.reader !== reader || context.modality !== transcriptModality ||
      request.modality !== context.modality || context.sourceRef !== request.sourceRef ||
      context.rawText !== request.rawText || Buffer.from(request.rawText, "utf8").toString("utf8") !== request.rawText ||
      context.transcriptionConfidence !== request.transcriptionConfidence ||
      context.ownerUserId !== request.ownerUserId || context.lexiconRevision !== request.lexiconRevision ||
      context.lexicalAtUtc !== request.now?.toISOString()) return null;
  return pinnedSnapshotReaders.get(reader)?.(context) ?? null;
}

const residualPayload = z.strictObject({
  alternatives: z.array(z.strictObject({
    foodName: z.string().trim().min(1).max(300),
    confidence: z.number().finite().min(0).max(1).nullable(),
    brand: z.string().trim().min(1).max(200).nullable().optional(),
    variant: z.string().trim().min(1).max(200).nullable().optional(),
    preparation: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
    qualifiers: z.array(foodQualifierSchema).max(FOOD_CONTRACT_LIMITS.qualifiers).optional(),
  })).max(FOOD_CONTRACT_LIMITS.alternatives),
});
export type ResidualInterpreter = (input: Readonly<FoodObservation>) => Promise<unknown>;

/**
 * Remove only unambiguous command/destination framing; the canonical operation
 * parser remains the sole owner of the action, date and target meal.
 * The returned offsets continue to address the untouched original turn.
 */
function foodOnlySpan(full: string, segment: Segment): Segment {
  let start = segment.start;
  let end = segment.end;
  let value = segment.text;
  const meal = "(?:café da manhã|cafe da manha|almoço|almoco|jantar|lanche)";
  const prefix = new RegExp(
    "^(?:(?:adicionar|registrar|anotar|comi|consumi)" +
      "(?:\\s+(?:(?:ao|no|na)\\s+" + meal + "))?" +
      "(?:\\s*,\\s*|\\s+)" +
      "|(?:no|na)\\s+" + meal + "(?:\\s*,\\s*|\\s+)(?:comi|consumi)(?:\\s*,\\s*|\\s+))", "iu",
  ).exec(value);
  if (prefix) {
    start += prefix[0].length;
    value = full.slice(start, end);
  } else {
    // A bare meal destination is framing only when a complete quantity-led
    // food phrase follows. Otherwise retain it as original surface evidence.
    const bareMeal = new RegExp("^(?:no|na)\\s+" + meal + "(?:\\s*,)?\\s+", "iu").exec(value);
    if (bareMeal) {
      const following = readQuantity(value.slice(bareMeal[0].length));
      if (following.value !== null && following.name.trim()) {
        start += bareMeal[0].length;
        value = full.slice(start, end);
      }
    }
  }
  // Meal framing may be trailing without an initial command.
  // Its semantic operation belongs exclusively to the canonical parser.
  const suffix = new RegExp(
    "\\s*,?\\s*(?:(?:ao|no|na)\\s+|para\\s+(?:o|a)\\s+)" + meal + "\\s*$", "iu",
  ).exec(value);
  if (suffix && suffix.index > 0) end -= suffix[0].length;
  return trimSpan(full, start, end) ?? segment;
}

function anchor(sourceRef: string, span: Span | null, region: FoodObservation["surfaceSpan"]["region"] = null) {
  return { sourceRef, span, region };
}
function emptyIdentity() {
  return { foodName: null as string | null, brand: null as string | null, variant: null as string | null, preparation: [] as string[], qualifiers: [] as FoodObservation["identityHints"]["qualifiers"], barcode: null as string | null };
}
function emptyQuantity() {
  return { value: null as number | null, unit: null as string | null, servingText: null as string | null, visiblePackageQuantity: null as number | null, visiblePackageUnit: null as string | null };
}
function applicable(entry: GovernedLexiconEntry, owner: number | null, now: Date): boolean {
  if (!Number.isSafeInteger(entry.id) || entry.id <= 0 || !entry.current || entry.locale !== DEFAULT_FOOD_LOCALE) return false;
  if (!isLinguisticLexiconEntryValidAt(entry.validFrom, entry.validTo, now)) return false;
  if (entry.confidence !== null && (!Number.isFinite(entry.confidence) || entry.confidence < 0 || entry.confidence > 1)) return false;
  if (entry.scope === "user") {
    return owner !== null && entry.userId === owner && entry.source === "user_confirmed" && entry.status === "active";
  }
  return entry.userId === null && entry.status === "verified";
}
/** No ungoverned morphological rewrite of food identity. A plural suffix
 * alone cannot distinguish an ordinary noun from a commercial name. Governed
 * aliases are the only authority for changing the identity hint (S2); S1
 * keeps the observed name and quantity independently of case/inflection.
 */
function selectLexicon(entries: readonly GovernedLexiconEntry[], surface: string, owner: number | null, now: Date): {
  selected: GovernedLexiconEntry | null;
  competing: GovernedLexiconEntry[];
} {
  const key = foldFoodSurface(surface);
  // Unit and portion aliases belong to the quantity slot only, even when
  // their normalized term matches a food name exactly.
  const matches = entries.filter(entry =>
    entry.kind !== "unit_term" && entry.kind !== "portion_term" &&
    applicable(entry, owner, now) && foldFoodSurface(entry.normalizedTerm) === key);
  const personal = matches.filter(entry => entry.scope === "user");
  const eligible = (personal.length ? personal : matches.filter(entry => entry.scope === "global"))
    .sort((a, b) => (b.confidence ?? -1) - (a.confidence ?? -1) || a.id - b.id);
  // Multiple current meanings are evidence of ambiguity, not permission to
  // select the first row or silently drop candidate meanings.
  return {
    selected: eligible.length === 1 ? eligible[0] : null,
    competing: eligible.length > 1 ? eligible : [],
  };
}
/** A P3 hard partition cannot preempt an applicable lexical assertion
 * covering multiple complete clauses. Compare the original contiguous
 * scopes with the same exact lexical fold, never respell or reparse them. */
function hasCrossClauseLexicalRole(
  raw: string, parts: readonly Segment[], entries: readonly GovernedLexiconEntry[],
  owner: number | null, now: Date,
): boolean {
  const roles = new Set(entries.filter(entry => applicable(entry, owner, now) &&
    entry.kind !== "unit_term" && entry.kind !== "portion_term")
    .flatMap(entry => [foldFoodSurface(entry.normalizedTerm), foldFoodSurface(entry.term)]));
  for (let first = 0; first < parts.length - 1; first++) {
    for (let last = first + 1; last < parts.length; last++) {
      if (roles.has(foldFoodSurface(raw.slice(parts[first].start, parts[last].end)))) return true;
    }
  }
  return false;
}

/** Shape alone cannot establish a food role (e.g. an infinitive after a
 * negator). Reuse the pinned lexicon only as exact lexical evidence, without
 * rewriting the source surface or resolving the identity. */
function hasGovernedNominalRole(
  entries: readonly GovernedLexiconEntry[], surface: string, owner: number | null, now: Date,
): boolean {
  const { selected } = selectLexicon(entries, surface, owner, now);
  return selected !== null && selected.kind === "alias_surface" &&
    selected.targetType === "food_variant" && Boolean(selected.targetRef?.trim()) &&
    !selected.requiresClarification;
}

/** A constituent association is stricter than a selected hypothesis:
 * no conflicting spelling, stale, foreign, competing or repeated identity
 * may supply either nominal role in this diagnostic snapshot. */
function exactConstituentRole(entries: readonly GovernedLexiconEntry[], literal: string,
  owner: number | null, now: Date): GovernedLexiconEntry | null {
  const key = foldFoodSurface(literal);
  const matches = entries.filter(entry =>
    foldFoodSurface(entry.normalizedTerm) === key || foldFoodSurface(entry.term) === key);
  const role = matches.length === 1 ? matches[0] : null;
  return role && applicable(role, owner, now) &&
    entries.filter(entry => entry.id === role.id).length === 1 &&
    hasGovernedNominalRole(matches, literal, owner, now) ? role : null;
}

/** S2 may govern the *unit slot* as well as the food-name slot.
 * The lexical snapshot is already owner-scoped, grant-filtered and revision-pinned
 * by the repository; colliding meanings remain alternatives, not defaults.
 */
function governedUnitAliases(
  entries: readonly GovernedLexiconEntry[], owner: number | null, now: Date,
): GovernedUnitAlias[] {
  const groups = new Map<string, GovernedLexiconEntry[]>();
  for (const entry of entries) {
    if ((entry.kind !== "unit_term" && entry.kind !== "portion_term") ||
        !applicable(entry, owner, now)) continue;
    const term = foldFoodSurface(entry.normalizedTerm);
    if (!term || term.length > 160) continue;
    const group = groups.get(term) ?? [];
    group.push(entry);
    groups.set(term, group);
  }
  return [...groups].map(([term, matches]) => {
    const personal = matches.filter(item => item.scope === "user");
    const scoped = personal.length ? personal : matches.filter(item => item.scope === "global");
    const candidates = scoped.flatMap(item => {
      const unit = item.targetType === "canonical_term" ? recognizedUnit(item.targetRef ?? "") : null;
      return unit === null ? [] : [{
        entryId: item.id, unit, confidence: item.confidence, requiresClarification: item.requiresClarification,
      }];
    });
    const selected = scoped.length === 1 && !scoped[0].requiresClarification && candidates.length === 1
      ? candidates[0] : null;
    return { term, unit: selected?.unit ?? null, entryId: selected?.entryId ?? null,
      confidence: selected?.confidence ?? null, candidates };
  });
}

function detectQualifiers(name: string): FoodObservation["identityHints"]["qualifiers"] {
  // Complete material phrases must win over standalone "zero": "zero lactose"
  // is not a claim about sweetening.
  const words = [
    { expression: /\b(?:sem|com|zero)\s+a[cç][uú]car\b/iu, role: "sweetening" },
    { expression: /\b(?:sem|com|zero)\s+lactose\b/iu, role: "lactose" },
    { expression: /\b(?:sem|com|zero)\s+gl[uú]ten\b/iu, role: "gluten" },
    { expression: /\b(?:sem|com|zero)\s+sal\b/iu, role: "sodium" },
    { expression: /\b(?:sem|com|zero)\s+gordura\b/iu, role: "fat_level" },
    { expression: /\b(?:sem|com|zero)\s+cafe[ií]na\b/iu, role: "caffeine" },
    { expression: /\bzero\b(?!\s+(?:a[cç][uú]car|lactose|gl[uú]ten|sal|gordura|cafe[ií]na)\b)/iu, role: "sweetening" },
    { expression: /\blight\b/iu, role: "processing" },
    { expression: /\bdiet\b/iu, role: "processing" },
    { expression: /\bintegral\b/iu, role: "processing" },
    { expression: /\bUHT\b/iu, role: "processing" },
    { expression: /\bdesnatad[ao]s?\b/iu, role: "fat_level" },
    { expression: /\bfrit[ao]s?\b/iu, role: "preparation" },
    { expression: /\bcozid[ao]s?\b/iu, role: "preparation" },
  ];
  return words.flatMap(rule => {
    // Keep every explicit assertion, including opposite values for the same
    // attribute. A single .exec() silently dropped later "com lactose" after
    // "sem lactose" and concealed a material contradiction from downstream.
    const matches = name.matchAll(new RegExp(rule.expression.source, rule.expression.flags + "g"));
    return [...matches].map(match => ({
      offset: match.index, value: match[0], attributeCode: null,
      role: rule.role, confidence: null,
    }));
  }).sort((a, b) => a.offset - b.offset).map(({ offset: _offset, ...qualifier }) => qualifier);
}

const observationIdForPart = (sourceRef: string, index: number) => sourceRef.slice(0, 145) + ":obs:" + index;
type AffectedMaterial = Pick<FoodObservation, "observationId" | "surfaceSpan">;
type MaterialFact = ExplicitIngredientMeasure | ExplicitIngredientNegation | ExplicitIngredientAffirmation;
type MaterialProjection = {
  governedTerminalMetricText?: GovernedTerminalMetricSelector;
  governedTerminalV2Matches?: Set<string>;
  neutralLiteralMetricText?: typeof NEUTRAL_LITERAL_METRIC_TEXT;
  neutralWritten?: Map<string, NeutralWrittenAffectedMeasure>;
  terminalUnbound?: Map<string, TerminalUnboundMeasure>;
  terminalClauseBatch?: { scopes: Span[]; compose?: true; syntheticTranscript?: true; natural?: true };
  facts: Map<string, readonly MaterialFact[] | null>;
  proveUnmeasuredAffirmation?: true;
  withheld: Map<number, AffectedMaterial>;
  lateVetoes?: Map<number, AffectedMaterial>;
  pendingIncrements?: Map<string, PendingIncrementCue>;
  pendingIncrementMode?: PendingIncrementMode;
  affectedWritten?: Map<string, WrittenAffectedMeasure>;
};

function stagePendingIncrement(
  cue: PendingIncrementCue, entries: readonly GovernedLexiconEntry[],
  request: LinguisticRequest, now: Date, units: readonly GovernedUnitAlias[],
): PendingIncrementCue {
  const written = cue.writtenPrefix;
  if (!written) return cue;
  const slots = [written.measure.unit, cue.operator.text,
    request.rawText.slice(written.measure.start, cue.operator.start).trim()];
  if (written.writtenNominal) slots.push(written.writtenNominal.text);
  const conflicts = slots.some(slot => {
    const lexical = selectLexicon(entries, slot, request.ownerUserId, now);
    return lexical.competing.length > 0 || lexical.selected?.requiresClarification === true ||
      units.some(unit => unit.term === foldFoodSurface(slot));
  });
  if (!conflicts) return cue;
  // A lexical contradiction is not evidence that the nominal was absent.
  const { writtenPrefix: _withheld, ...pending } = cue;
  return pending;
}

function buildObservation(
  request: LinguisticRequest, segment: Segment, index: number, governedUnits: readonly GovernedUnitAlias[] = [],
  preciseSourceEvidence = false, expectedConflictingUnitName?: Span, expectedUncertainServingName?: Span,
  terminalMetric?: NonNullable<ReturnType<typeof readTerminalMetricSlots>>, spokenContext?: SpokenMetricContext,
): FoodObservation {
  const locale = request.locale === undefined || request.locale === null
    ? { requested: null, effective: DEFAULT_FOOD_LOCALE, status: "defaulted" as const }
    : request.locale === DEFAULT_FOOD_LOCALE
      ? { requested: request.locale, effective: DEFAULT_FOOD_LOCALE, status: "explicit" as const }
      : { requested: request.locale, effective: null, status: "unsupported" as const };
  const supported = locale.status !== "unsupported";
  const foodSegment = foodOnlySpan(request.rawText, segment);
  const sourceSpans: FoodQuantitySourceSpans | undefined = preciseSourceEvidence || expectedUncertainServingName ? {} : undefined;
  const quantity = supported ? readQuantity(foodSegment.text, governedUnits, false, sourceSpans, spokenContext) : null;
  if (quantity && terminalMetric && sourceSpans) {
    quantity.name = foodSegment.text.slice(terminalMetric.name.start, terminalMetric.name.end);
    quantity.value = terminalMetric.measure.value;
    quantity.unit = terminalMetric.measure.unit;
    quantity.servingText = terminalMetric.measure.text;
    quantity.uncertain = false;
    sourceSpans.name = terminalMetric.name;
    sourceSpans.quantity = { start: terminalMetric.measure.start, end: terminalMetric.measure.end };
  }
  const candidateName = sourceSpans?.nameAfterConflictingUnit;
  const conflictingName = expectedConflictingUnitName && candidateName &&
    foodSegment.start + candidateName.start === expectedConflictingUnitName.start &&
    foodSegment.start + candidateName.end === expectedConflictingUnitName.end ? candidateName : undefined;
  const candidateServingName = sourceSpans?.nameAfterUncertainServing;
  const servingName = expectedUncertainServingName && candidateServingName &&
    foodSegment.start + candidateServingName.start === expectedUncertainServingName.start &&
    foodSegment.start + candidateServingName.end === expectedUncertainServingName.end
    ? candidateServingName : undefined;
  const literalName = conflictingName ?? servingName;
  const name = literalName ? foodSegment.text.slice(literalName.start, literalName.end) :
    supported ? (quantity?.name ?? foodSegment.text).trim() : "";
  const observed = emptyIdentity();
  // A-019: commas coalesced with a qualifier are surface punctuation,
  // not part of the normalized food identity. Raw spans/evidence keep them.
  // Comma-coordinated material qualifiers are syntax, not food identity.
  // Keep the untouched surface/evidence while matching the same S2 alias as
  // "ovos sem lactose" for "ovos, e sem lactose". Do not strip a protected
  // brand coordinator or the conjunction between separate foods.
  const normalizedName = foldFoodSurface(name, true);
  observed.qualifiers = detectQualifiers(name);
  // A-040: a bare nutrient assertion is evidence about an attribute, not a
  // food identity. Reuse the existing qualifier grammar instead of adding
  // a second vocabulary; multiword claims can stand alone, but ambiguous
  // single-word descriptors such as "light" may still be food names.
  // A-041: qualifier syntax may leave only separators and standalone list
  // coordinators. Compare whole tokens so food names such as "azeite" retain
  // their letters, without embedding a second lexical-regex materiality rule.
  const qualifierRemainder = observed.qualifiers
    .reduce((rest, item) => rest.replace(item.value, " "), name)
    .split(/[\s,;]+/u).filter(Boolean);
  const qualifierOnly = observed.qualifiers.length > 0 &&
    observed.qualifiers.every(item => item.value.trim().split(/\s+/u).length > 1) &&
    qualifierRemainder.every(token => token.toLowerCase() === "e");
  observed.foodName = name && !qualifierOnly ? normalizedName : null;
  const originalAnchor = (span: Span | null) => anchor(request.sourceRef, span,
    request.modality === "image" ? request.imageRegion ?? null : null);
  const lexicalAnchor = (span: Span | undefined) => originalAnchor(span
    ? { start: foodSegment.start + span.start, end: foodSegment.start + span.end }
    : { start: foodSegment.start, end: foodSegment.end });
  const q = emptyQuantity();
  if (quantity) {
    q.value = quantity.value;
    q.unit = quantity.unit;
    q.servingText = quantity.servingText;
  }
  const evidence: FoodObservation["evidence"] = [];
  const origin = request.modality === "audio_transcript" ? "transcription" : request.modality === "image" ? "ocr" : "text";
  // Confidence belongs to the transcription evidence, never to the normalized identity.
  const sourceConfidence = request.modality === "audio_transcript"
    ? request.transcriptionConfidence ?? null : null;
  if (name && !qualifierOnly) evidence.push({
    evidenceId: "ev-name-" + index, field: "identity.foodName",
    origin, value: name, unit: null, confidence: sourceConfidence, verified: false,
    anchor: lexicalAnchor(literalName ?? sourceSpans?.name), sourceId: null,
  });
  if (qualifierOnly) {
    // Anchor every asserted attribute to its own UTF-16 bytes. Do not emit a
    // fictitious identity.foodName evidence for a qualifier-only utterance.
    let searchFrom = 0;
    observed.qualifiers.forEach((qualifier, qualifierIndex) => {
      const localStart = foodSegment.text.indexOf(qualifier.value, searchFrom);
      const qualifierSpan = localStart < 0
        ? { start: foodSegment.start, end: foodSegment.end }
        : { start: foodSegment.start + localStart,
            end: foodSegment.start + localStart + qualifier.value.length };
      if (localStart >= 0) searchFrom = localStart + qualifier.value.length;
      evidence.push({
        evidenceId: "ev-qualifier-" + index + "-" + qualifierIndex,
        field: "identity.qualifiers", origin, value: qualifier.value,
        unit: null, confidence: sourceConfidence, verified: false,
        anchor: originalAnchor(qualifierSpan), sourceId: null,
      });
    });
  }
  if (q.value !== null) evidence.push({
    evidenceId: "ev-quantity-" + index, field: "quantity.value",
    origin, value: q.value, unit: q.unit, confidence: sourceConfidence, verified: false,
    anchor: lexicalAnchor(sourceSpans?.quantity), sourceId: null,
  });
  // A lexical unit mapping must be distinguishable from the S1 grammar.
  const unitAlias = quantity?.governedAlias;
  if (unitAlias?.entryId !== null && unitAlias?.entryId !== undefined) {
    evidence.push({
      evidenceId: "ev-unit-" + unitAlias.entryId + "-" + index,
      field: "quantity.unit", origin: "catalog", value: unitAlias.term,
      unit: unitAlias.unit, confidence: unitAlias.confidence, verified: false,
      anchor: originalAnchor({ start: foodSegment.start, end: foodSegment.end }), sourceId: null,
    });
  }
  const alternatives: FoodObservation["alternatives"] = [];
  if (unitAlias?.unit === null) {
    for (const candidate of unitAlias.candidates) {
      const interpreted = readQuantity(foodSegment.text, [{ ...unitAlias,
        unit: candidate.unit, entryId: candidate.entryId, confidence: candidate.confidence,
        candidates: [candidate] }], false, undefined, spokenContext);
      alternatives.push({
        hypothesisId: "unit-" + candidate.entryId,
        identityHints: { ...observed, foodName: foldFoodSurface(interpreted.name) },
        quantityHints: { ...q, value: interpreted.value, unit: interpreted.unit,
          servingText: interpreted.servingText },
        evidenceIds: [], confidence: candidate.confidence,
      });
    }
  }
  if (alternatives.length > FOOD_CONTRACT_LIMITS.alternatives) throw new Error("linguistic-ambiguity-limit");
  const normalizationPath: FoodObservation["normalizationPath"] = supported ? [{
    stage: "S1", origin: "deterministic", lexiconEntryId: null,
    anchor: originalAnchor({ start: foodSegment.start, end: foodSegment.end }), confidence: null,
  }] : [];
  if (unitAlias?.entryId !== null && unitAlias?.entryId !== undefined) {
    normalizationPath.push({ stage: "S2", origin: "lexicon", lexiconEntryId: unitAlias.entryId,
      anchor: originalAnchor({ start: foodSegment.start, end: foodSegment.end }),
      confidence: unitAlias.confidence });
  }
  return {
    schemaVersion: 2, observationId: observationIdForPart(request.sourceRef, index),
    modality: request.modality, rawInput: request.rawText,
    normalizedInput: supported && !qualifierOnly ? normalizedName || null : null, locale,
    surfaceSpan: originalAnchor({ start: foodSegment.start, end: foodSegment.end }),
    identityHints: observed, quantityHints: q, evidence,
    normalizationPath, alternatives,
    unresolvedReason: !supported ? "unsupported_locale" : conflictingName ? "source_conflict" : "unknown_surface",
    lexiconRevision: request.lexiconRevision, interpreterVersion: null,
  };
}

function withLexicon(observation: FoodObservation, entry: GovernedLexiconEntry, entries: readonly GovernedLexiconEntry[], owner: number | null, now: Date): FoodObservation {
  const snapshot = { ...observation, identityHints: { ...observation.identityHints }, evidence: [...observation.evidence], normalizationPath: [...observation.normalizationPath], alternatives: [...observation.alternatives] };
  const before = snapshot.identityHints.foodName ?? "";
  const target = entry.targetType === "canonical_term" ? foldFoodSurface(entry.targetRef?.trim() ?? "") : "";
  const qualifierKey = (value: string) => foldFoodSurface(value).replace(/s$/u, "");
  const currentQualifiers = detectQualifiers(before).map(item => qualifierKey(item.value));
  const targetQualifiers = detectQualifiers(target).map(item => qualifierKey(item.value));
  const changesQualifiers = currentQualifiers.some(item => !targetQualifiers.includes(item)) || targetQualifiers.some(item => !currentQualifiers.includes(item));
  const protectedTerms = entries.filter(item => item.kind === "protected_token" && applicable(item, owner, now))
    .map(item => foldFoodSurface(item.normalizedTerm));
  const wordBoundaryContains = (full: string, term: string) =>
    full.split(/\s+/u).some((_, index, words) => words.slice(index, index + term.split(" ").length).join(" ") === term);
  const dropsProtectedToken = protectedTerms.some(term =>
    wordBoundaryContains(foldFoodSurface(before), term) && !wordBoundaryContains(foldFoodSurface(target), term));
  const requiresHypothesis = entry.kind === "typo" || entry.targetType === "food_variant" ||
    entry.requiresClarification || changesQualifiers || dropsProtectedToken;
  if (requiresHypothesis && entry.targetRef) {
    snapshot.alternatives.push({
      hypothesisId: "lex-" + entry.id,
      identityHints: { ...snapshot.identityHints, foodName: target || before, variant: entry.targetType === "food_variant" ? entry.targetRef : snapshot.identityHints.variant },
      quantityHints: { ...snapshot.quantityHints }, evidenceIds: [], confidence: entry.confidence,
    });
    snapshot.unresolvedReason = "unknown_surface";
  } else if (target && entry.kind !== "protected_token") {
    snapshot.identityHints.foodName = target;
    snapshot.identityHints.qualifiers = detectQualifiers(target);
    snapshot.normalizedInput = target;
    snapshot.unresolvedReason = null;
  }
  snapshot.normalizationPath.push({
    stage: "S2", origin: "lexicon", lexiconEntryId: entry.id, anchor: snapshot.surfaceSpan,
    confidence: entry.confidence,
  });
  snapshot.evidence.push({
    evidenceId: "ev-lex-" + entry.id + "-" + snapshot.observationId.slice(-6),
    field: "identity.foodName", origin: "catalog", value: before,
    unit: null, confidence: entry.confidence, verified: false,
    anchor: snapshot.surfaceSpan, sourceId: null,
  });
  return snapshot;
}

function addResidual(
  observation: FoodObservation, payload: unknown, interpreterVersion: string, observationIndex: number,
): FoodObservation {
  const parsed = residualPayload.safeParse(payload);
  if (!parsed.success) throw new Error("invalid-linguistic-interpreter-response");
  const alternatives = [...observation.alternatives];
  const evidence = [...observation.evidence];
  const hypotheses = [...parsed.data.alternatives].sort((a, b) =>
    (b.confidence ?? -1) - (a.confidence ?? -1) || a.foodName.localeCompare(b.foodName));
  for (let i = 0; i < hypotheses.length; i++) {
    const proposed = hypotheses[i];
    const existing = observation.identityHints;
    // A proposal may hide contradictory assertions in foodName while omitting
    // qualifiers. Check both sources and reject internal polarity conflicts.
    const proposedQualifiers = detectQualifiers(proposed.foodName);
    // Keep qualified assertions embedded in the suggested name even when the
    // interpreter omits qualifiers[]. Structured duplicates enrich, not repeat,
    // the inferred qualifier and must not change its semantic role.
    for (const structured of proposed.qualifiers ?? []) {
      const index = proposedQualifiers.findIndex(inferred =>
        foldFoodSurface(inferred.value) === foldFoodSurface(structured.value));
      if (index < 0) {
        proposedQualifiers.push(structured);
      } else {
        const inferred = proposedQualifiers[index];
        if (inferred.role && structured.role && inferred.role !== structured.role) {
          throw new Error("contradictory-linguistic-interpreter-role");
        }
        proposedQualifiers[index] = {
          ...inferred, ...structured,
          role: inferred.role ?? structured.role,
          confidence: structured.confidence ?? inferred.confidence,
        };
      }
    }
    for (const qualifier of proposedQualifiers) {
      if (qualifier.role !== null && existing.qualifiers.some(explicit =>
        explicit.role === qualifier.role &&
        foldFoodSurface(explicit.value) !== foldFoodSurface(qualifier.value))) {
        throw new Error("contradictory-linguistic-interpreter-qualifier");
      }
      if (qualifier.role !== null && proposedQualifiers.some(other =>
        other !== qualifier && other.role === qualifier.role &&
        foldFoodSurface(other.value) !== foldFoodSurface(qualifier.value))) {
        throw new Error("internally-contradictory-linguistic-interpreter-qualifier");
      }
    }
    if (proposed.preparation?.length && existing.qualifiers.some(q =>
      q.role === "preparation" &&
      !proposed.preparation!.some(value => foldFoodSurface(value) === foldFoodSurface(q.value)))) {
      throw new Error("contradictory-linguistic-interpreter-preparation");
    }
    const evidenceIds: string[] = [];
    const addEvidence = (field: string, value: string, confidence: number | null) => {
      const evidenceId = "ev-s3-" + observationIndex + "-" + i + "-" + evidenceIds.length;
      evidence.push({
        evidenceId, field, origin: "ai_estimate", value, unit: null,
        confidence, verified: false, anchor: observation.surfaceSpan, sourceId: null,
      });
      evidenceIds.push(evidenceId);
    };
    addEvidence("identity.foodName", proposed.foodName, proposed.confidence);
    if (proposed.brand) addEvidence("identity.brand", proposed.brand, proposed.confidence);
    if (proposed.variant) addEvidence("identity.variant", proposed.variant, proposed.confidence);
    for (const preparation of proposed.preparation ?? []) {
      addEvidence("identity.preparation", preparation, proposed.confidence);
    }
    for (const qualifier of proposedQualifiers) {
      addEvidence("identity.qualifiers", qualifier.value, qualifier.confidence ?? proposed.confidence);
    }
    const qualifiers = [...existing.qualifiers];
    for (const qualifier of proposedQualifiers) {
      if (!qualifiers.some(value => foldFoodSurface(value.value) === foldFoodSurface(qualifier.value))) {
        qualifiers.push(qualifier);
      }
    }
    const preparation = [...existing.preparation];
    for (const value of proposed.preparation ?? []) {
      if (!preparation.some(item => foldFoodSurface(item) === foldFoodSurface(value))) {
        preparation.push(value);
      }
    }
    alternatives.push({
      hypothesisId: "s3-" + observationIndex + "-" + i,
      identityHints: {
        ...existing, foodName: proposed.foodName,
        brand: proposed.brand ?? existing.brand,
        variant: proposed.variant ?? existing.variant,
        preparation, qualifiers,
      },
      quantityHints: { ...observation.quantityHints }, evidenceIds,
      confidence: proposed.confidence,
    });
  }
  return {
    ...observation, evidence, alternatives, interpreterVersion,
    normalizationPath: [...observation.normalizationPath, {
      stage: "S3", origin: "interpreter", lexiconEntryId: null,
      anchor: observation.surfaceSpan, confidence: null,
    }],
    unresolvedReason: alternatives.length ? "unknown_surface" : observation.unresolvedReason,
  };
}

/**
 * A LCL não persiste, consulta nutrição, cria MealOperation ou pergunta ao usuário.
 * Falha do repositório governado é explícita, nunca reclassificada como "sem léxico".
 * O caller passa owner autorizado e revisão fixada pelo envelope V2.
 */
export async function comprehendFoodLanguage(
  request: LinguisticRequest, lexicon: LinguisticLexiconStore,
  interpreter?: ResidualInterpreter,
  material?: MaterialProjection,
): Promise<FoodObservation[]> {
  const [textModality] = FOOD_INPUT_TYPES;
  if (!request.rawText.trim() || request.rawText.length > FOOD_CONTRACT_LIMITS.rawText ||
      !request.sourceRef.trim() || request.sourceRef.length > 145 ||
      !request.lexiconRevision.trim() || request.lexiconRevision.length > FOOD_CONTRACT_LIMITS.shortText ||
      request.ownerUserId !== null && (!Number.isSafeInteger(request.ownerUserId) || request.ownerUserId <= 0)) {
    throw new Error("invalid-linguistic-input");
  }
  // Reject unsupported channel metadata and invalid numeric confidence before any
  // lexicon/provider access. Missing transcript confidence stays explicitly null.
  if ((request.modality !== "audio_transcript" &&
       request.transcriptionConfidence !== undefined) ||
      (request.transcriptionConfidence != null &&
       (!Number.isFinite(request.transcriptionConfidence) ||
        request.transcriptionConfidence < 0 || request.transcriptionConfidence > 1))) {
    throw new Error("invalid-linguistic-transcription-confidence");
  }
  // Only an absent instant defaults to the current time; an explicit null is invalid.
  const now = request.now === undefined ? new Date() : request.now;
  if (!isLinguisticLexiconEntryValidAt(null, null, now) ||
      request.modality !== "image" && (request.imageRegion !== undefined || request.imageRegionRole !== undefined) ||
      request.modality === "image" && request.imageRegion !== undefined &&
        (request.imageRegion === null ||
          ![request.imageRegion.x, request.imageRegion.y, request.imageRegion.width,
            request.imageRegion.height].every(value => Number.isFinite(value)) ||
          request.imageRegion.x < 0 || request.imageRegion.y < 0 ||
          request.imageRegion.width <= 0 || request.imageRegion.height <= 0 ||
          request.imageRegion.x + request.imageRegion.width > 1 ||
          request.imageRegion.y + request.imageRegion.height > 1)) {
    throw new Error("invalid-linguistic-region-or-time");
  }
  // OCR label sections are not meal items. Keep exactly one evidence-only
  // observation so ingredient lines never become separate foods.
  const evidenceOnlyImage = request.modality === "image" &&
    request.imageRegionRole !== "front_identity" && request.imageRegionRole !== "caption";
  if (request.locale !== null && request.locale !== undefined && request.locale !== DEFAULT_FOOD_LOCALE) {
    const unsupportedParts = evidenceOnlyImage
      ? [{ text: request.rawText, start: 0, end: request.rawText.length }]
      : splitFoodSurface(request.rawText);
    if (unsupportedParts.length > FOOD_CONTRACT_LIMITS.observations) throw new Error("linguistic-observation-limit");
    return unsupportedParts.map((part, index) => validate(buildObservation(request, part, index)));
  }
  if (evidenceOnlyImage) {
    const item = buildObservation(request,
      { text: request.rawText, start: 0, end: request.rawText.length }, 0);
    const region = request.imageRegion ?? null;
    const spanAnchor = { ...item.surfaceSpan, region };
    item.surfaceSpan = spanAnchor;
    item.normalizedInput = null;
    item.identityHints = emptyIdentity();
    item.quantityHints = emptyQuantity();
    item.normalizationPath = [];
    item.evidence = [{
      evidenceId: "ev-ocr-0", field: request.imageRegionRole === "nutrition_label"
        ? "nutrition.basis" : "identity.qualifiers",
      origin: "ocr", value: request.rawText, unit: null, confidence: null,
      verified: false, anchor: spanAnchor, sourceId: null,
    }];
    item.unresolvedReason = "unknown_surface";
    return [validate(item)];
  }
  const entries = await lexicon.load({
    locale: DEFAULT_FOOD_LOCALE, ownerUserId: request.ownerUserId, revision: request.lexiconRevision,
    // The opt-in diagnostic uses one pinned clock for loading and arbitration,
    // without allowing a callback to mutate its local Date through the argument.
    now: material?.pendingIncrementMode?.retainWrittenMeasure || material?.proveUnmeasuredAffirmation
      ? new Date(now.getTime()) : now,
  });
  if (entries.length > 5000) throw new Error("linguistic-lexicon-limit");
  const units = governedUnitAliases(entries, request.ownerUserId, now);
  // A-026: an ungoverned splitter must not preempt the protected S2 snapshot.
  // Revoked, expired, pending and other-user terms are never shielding rules.
  const protectedTerms = entries.filter(entry =>
    entry.kind === "protected_token" && applicable(entry, request.ownerUserId, now),
  ).map(entry => entry.normalizedTerm);
  const syntax: MaterialSegmentSyntax[] | undefined = material ? [] : undefined;
  const mode = material?.pendingIncrementMode;
  // The R4-only terminal rule may consume an exact nominal role from the
  // same pinned, owner-scoped snapshot. No lexical rewrite or fallback list.
  const naturalComposition = material?.terminalClauseBatch?.compose === true &&
    (request.modality === textModality || material.terminalClauseBatch.syntheticTranscript === true) &&
    !request.rawText.includes(";") && !request.rawText.includes("\r") && !request.rawText.includes("\n");
  const terminalMode = mode?.retainWrittenMeasure ? {
    ...mode,
    proveTerminalNominal: (observedLiteral: string) =>
      hasGovernedNominalRole(entries, observedLiteral, request.ownerUserId, now),
    ...(naturalComposition ? { proveNaturalNominal: (literal: string) =>
      exactConstituentRole(entries, literal, request.ownerUserId, now) !== null,
      hasNaturalLexicalEntry: (literal: string) => {
        const key = foldFoodSurface(literal);
        return entries.some(entry => foldFoodSurface(entry.term) === key || foldFoodSurface(entry.normalizedTerm) === key);
      } } : {}),
  } : mode;
  // Reuse precisely the same governed whole-term precedence and protected
  // snapshot for the new verbal numeral syntax in both splitter and reader.
  const spokenContext: SpokenMetricContext = {
    protectedTerms,
    ...(material !== undefined ? { materialMetricPeriodGuard: true } : {}),
    hasExactWholeRole(literal) {
      const exact = selectLexicon(entries, literal, request.ownerUserId, now);
      return exact.selected !== null || exact.competing.length > 0;
    },
    boundarySurface(surface) {
      return foodOnlySpan(surface, { text: surface, start: 0, end: surface.length }).text;
    },
  };
  const parsedParts = splitFoodSurface(request.rawText, units, protectedTerms, syntax, terminalMode,
    material?.proveUnmeasuredAffirmation === true, spokenContext);
  if (parsedParts.length > FOOD_CONTRACT_LIMITS.observations) throw new Error("linguistic-observation-limit");
  if (material?.terminalClauseBatch) {
    // The actual splitter must have retained every complete hard clause.
    // Never reparse a detached prefix or join a soft split into an owner.
    if (naturalComposition) {
      const naturalPartition = parsedParts.length >= 2 && syntax?.length === parsedParts.length &&
        syntax.every(part => part.natural !== undefined);
      const fullHeld = parsedParts.length === 1 && syntax?.[0]?.withheldScope?.start === parsedParts[0].start &&
        syntax[0].withheldScope?.end === parsedParts[0].end;
      if (!naturalPartition && !fullHeld) return [];
      if (hasCrossClauseLexicalRole(request.rawText, parsedParts, entries, request.ownerUserId, now)) {
        const held = trimSpan(request.rawText, 0, request.rawText.length);
        if (!held || !syntax) return [];
        parsedParts.splice(0, parsedParts.length, held);
        syntax.splice(0, syntax.length, { measure: null, negation: null, materialOperator: true,
          continuation: false, withheldScope: { start: held.start, end: held.end } });
      }
      material.terminalClauseBatch.natural = true;
    } else if (!isCompleteHardSemicolonPartition(request.rawText, parsedParts) ||
        hasCrossClauseLexicalRole(request.rawText, parsedParts, entries, request.ownerUserId, now)) return [];
    material.terminalClauseBatch.scopes = parsedParts.map(({ start, end }) => ({ start, end }));
  }
  const constituentProfile = material?.pendingIncrementMode?.terminalConstituentMetric === TERMINAL_CONSTITUENT_METRIC;
  const crossClauseConflict = constituentProfile &&
    hasCrossClauseLexicalRole(request.rawText, parsedParts, entries, request.ownerUserId, now);
  const results: FoodObservation[] = [];
  for (let i = 0; i < parsedParts.length; i++) {
    const part = parsedParts[i];
    const segmentSyntax = syntax?.[i];
    const withheld = segmentSyntax?.withheldScope;
    if (material && withheld) {
      // This scope has no buildable observation. Keep its original position
      // and count already-checked parts before omitting internal soft splits.
      if (!material.withheld.has(withheld.start)) {
        material.withheld.set(withheld.start, {
          observationId: observationIdForPart(request.sourceRef, i),
          surfaceSpan: anchor(request.sourceRef, withheld),
        });
      }
      continue;
    }
    let observation = buildObservation(request, part, i, units, material !== undefined,
      undefined, undefined, undefined, spokenContext);
    const natural = segmentSyntax?.natural;
    if (material?.terminalClauseBatch?.natural && natural) {
      if ("increment" in natural) {
        const cue = natural.increment;
        material.facts.set(observation.observationId, null);
        if (cue.ingredient && exactConstituentRole(entries, cue.ingredient.text, request.ownerUserId, now) &&
            !selectLexicon(entries, part.text, request.ownerUserId, now).selected &&
            !selectLexicon(entries, part.text, request.ownerUserId, now).competing.length)
          material.pendingIncrements?.set(observation.observationId, cue);
        results.push(observation);
        continue;
      }
      const { owner, constituents } = natural;
      const role = exactConstituentRole(entries, owner.name.text, request.ownerUserId, now);
      const exactPart = foodOnlySpan(request.rawText, owner.scope);
      const terminal = owner.terminal ? { name: owner.terminal.prefix, measure: owner.terminal.measure } : undefined;
      const candidate = buildObservation(request, owner.scope, i, units, true,
        undefined, undefined, terminal, spokenContext);
      const name = candidate.evidence.find(item => item.field === "identity.foodName");
      const amount = candidate.evidence.find(item => item.field === "quantity.value");
      const sameSlot = (item: FoodObservation["evidence"][number] | undefined, slot: Span, value: string | number) =>
        item?.value === value && item.anchor.sourceRef === request.sourceRef && item.anchor.region === null &&
        item.anchor.span?.start === slot.start && item.anchor.span.end === slot.end;
      const metricProof = owner.amount
        ? sameSlot(amount, owner.amount, owner.amount.value) && amount?.unit === owner.amount.unit &&
          candidate.quantityHints.value === owner.amount.value && candidate.quantityHints.unit === owner.amount.unit
        : !amount && candidate.quantityHints.value === null && candidate.quantityHints.unit === null;
      const allRoles = constituents.every(fact =>
        exactConstituentRole(entries, fact.ingredient.text, request.ownerUserId, now) !== null);
      if (role && allRoles && metricProof && sameSlot(name, owner.name, owner.name.text) &&
          exactPart.start === owner.scope.start && exactPart.end === owner.scope.end &&
          candidate.identityHints.foodName !== null && !candidate.identityHints.qualifiers.length &&
          !candidate.alternatives.length) {
        observation = withLexicon({ ...candidate, surfaceSpan: anchor(request.sourceRef, { start: part.start, end: part.end }) },
          role, entries, request.ownerUserId, now);
        const facts: MaterialFact[] = constituents.map(fact => fact.negated
          ? { owner: owner.scope, ingredient: fact.ingredient, operator: fact.operator }
          : fact.measure
            ? { owner: owner.scope, ingredient: fact.ingredient,
                measureSpan: { start: fact.measure.start, end: fact.measure.end },
                value: fact.measure.value, unit: fact.measure.unit }
            : { owner: owner.scope, ingredient: fact.ingredient, operator: fact.operator, assertedPresent: true });
        if (facts.length) material.facts.set(observation.observationId, facts);
        results.push(validate(observation));
      } else {
        material.facts.set(observation.observationId, null);
        results.push(observation);
      }
      continue;
    }
    // Governed exact aliases (including personal confirmed aliases) take
    // precedence over a lossy morphological interpretation of their surface.
    let exactChoice = selectLexicon(
      entries, observation.identityHints.foodName ?? "", request.ownerUserId, now,
    );
    // Ordinary language observations only. Do not extend the R3/R4
    // material grammar or weaken an exact whole-surface lexical assertion.
    // A syntactic serving boundary is not proof of a food role. Require the
    // same existing, owner-valid unique nominal-role proof for the raw suffix.
    // The ordinary splitter does not establish cross-part negation or
    // qualifier ownership. Until that proof exists, the new association is
    // eligible only for one complete trimmed turn, not a fragment extracted
    // from a multi-part turn or from command/meal framing.
    if (!material && parsedParts.length === 1 &&
        !exactChoice.selected && !exactChoice.competing.length &&
        observation.quantityHints.value === null && observation.quantityHints.unit === null) {
      const food = foodOnlySpan(request.rawText, part);
      const completeTurn = food.start === request.rawText.length - request.rawText.trimStart().length &&
        food.end === request.rawText.trimEnd().length &&
        food.text === request.rawText.slice(food.start, food.end);
      const spans: FoodQuantitySourceSpans = {};
      if (completeTurn) readQuantity(food.text, units, false, spans, spokenContext);
      const candidate = spans.nameAfterUncertainServing;
      if (candidate && hasGovernedNominalRole(entries,
        food.text.slice(candidate.start, candidate.end), request.ownerUserId, now)) {
        const expected = { start: food.start + candidate.start, end: food.start + candidate.end };
        observation = buildObservation(request, part, i, units, false, undefined, expected, undefined, spokenContext);
        exactChoice = selectLexicon(entries, observation.identityHints.foodName ?? "", request.ownerUserId, now);
      }
    }
    // Only the explicitly selected inactive native-text lexical path can
    // ask S1 for these slots. Its caller/replay separately owns admission.
    if (material?.governedTerminalMetricText === GOVERNED_TERMINAL_METRIC_TEXT &&
        request.modality === textModality && parsedParts.length === 1 && segmentSyntax &&
        !segmentSyntax.materialOperator && !segmentSyntax.continuation &&
        !segmentSyntax.withheldScope && !segmentSyntax.possibleLateVetoScope &&
        !segmentSyntax.measure && !segmentSyntax.negation && !segmentSyntax.affirmation &&
        !segmentSyntax.pendingIncrement && !segmentSyntax.ambiguousCommaWritten &&
        !exactChoice.selected && !exactChoice.competing.length && !observation.alternatives.length &&
        observation.quantityHints.value === null && observation.quantityHints.unit === null &&
        observation.identityHints.qualifiers.length === 0) {
      const food = foodOnlySpan(request.rawText, part);
      if (food.start === part.start && food.end === part.end &&
          part.start === request.rawText.length - request.rawText.trimStart().length &&
          part.end === request.rawText.trimEnd().length) {
        const terminal = readTerminalMetricSlots(food.text, units);
        if (terminal) {
          const literal = food.text.slice(terminal.name.start, terminal.name.end);
          if (!units.some(unit => unit.term === foldFoodSurface(literal) ||
              unit.term === foldFoodSurface(food.text)) &&
              hasGovernedNominalRole(entries, literal, request.ownerUserId, now) &&
              detectQualifiers(literal).length === 0) {
            observation = buildObservation(request, part, i, units, true, undefined, undefined, terminal, spokenContext);
            exactChoice = selectLexicon(entries, observation.identityHints.foodName ?? "", request.ownerUserId, now);
          }
        }
      }
    }
    // A new, explicitly selected native R6 profile can bind the exact
    // terminal occurrence only to a unique governed nominal role. Its
    // caller/replay own the independently admitted source and snapshot.
    if (material && (material.governedTerminalMetricText === GOVERNED_TERMINAL_METRIC_TEXT_V2 ||
        material.terminalClauseBatch) && material.governedTerminalV2Matches && request.modality === textModality &&
        (material.terminalClauseBatch || parsedParts.length === 1) && segmentSyntax &&
        !segmentSyntax.materialOperator && !segmentSyntax.continuation &&
        !segmentSyntax.withheldScope && !segmentSyntax.possibleLateVetoScope &&
        !segmentSyntax.measure && !segmentSyntax.negation && !segmentSyntax.affirmation &&
        !segmentSyntax.pendingIncrement && !segmentSyntax.ambiguousCommaWritten &&
        !exactChoice.selected && !exactChoice.competing.length && !observation.alternatives.length &&
        observation.quantityHints.value === null && observation.quantityHints.unit === null &&
        observation.quantityHints.servingText === null && observation.identityHints.qualifiers.length === 0) {
      const food = foodOnlySpan(request.rawText, part);
      if (food.start === part.start && food.end === part.end &&
          (material.terminalClauseBatch || part.start === request.rawText.length - request.rawText.trimStart().length &&
          part.end === request.rawText.trimEnd().length)) {
        const proof = readTerminalUnboundMetricSlots(request.rawText, part, units, protectedTerms)?.literal;
        if (proof && proof.measure.end === part.end && detectQualifiers(proof.prefix.text).length === 0) {
          const prefix = foldFoodSurface(proof.prefix.text);
          const applicableEntries = entries.filter(entry => applicable(entry, request.ownerUserId, now));
          const roles = applicableEntries.filter(entry =>
            foldFoodSurface(entry.normalizedTerm) === prefix || foldFoodSurface(entry.term) === prefix);
          const otherSlots = new Set([food.text, proof.measure.text, proof.unitLiteral, proof.measure.unit]
            .map(value => foldFoodSurface(value)));
          const conflict = applicableEntries.some(entry =>
            otherSlots.has(foldFoodSurface(entry.normalizedTerm)) || otherSlots.has(foldFoodSurface(entry.term)));
          if (roles.length === 1 && !conflict &&
              (!material.terminalClauseBatch || applicableEntries.filter(entry => entry.id === roles[0].id).length === 1) &&
              hasGovernedNominalRole(entries, proof.prefix.text, request.ownerUserId, now) &&
              !units.some(unit => unit.term === prefix)) {
            const terminal = {
              name: { start: proof.prefix.start - food.start, end: proof.prefix.end - food.start },
              measure: { ...proof.measure, start: proof.measure.start - food.start, end: proof.measure.end - food.start },
            };
            observation = buildObservation(request, part, i, units, true, undefined, undefined, terminal, spokenContext);
            exactChoice = selectLexicon(entries, observation.identityHints.foodName ?? "", request.ownerUserId, now);
            material.governedTerminalV2Matches.add(observation.observationId);
          }
        }
      }
    }
    // An explicitly selected literal-only diagnostic may conserve the metric
    // without classifying its neighboring token. Existing canonical roles,
    // known conflicting syntax or lexical entries veto this diagnostic.
    if (material?.neutralLiteralMetricText === NEUTRAL_LITERAL_METRIC_TEXT &&
        material.neutralWritten && request.modality === textModality && parsedParts.length === 1 && segmentSyntax &&
        !segmentSyntax.materialOperator && !segmentSyntax.continuation &&
        !segmentSyntax.withheldScope && !segmentSyntax.possibleLateVetoScope &&
        !segmentSyntax.measure && !segmentSyntax.negation && !segmentSyntax.affirmation &&
        !segmentSyntax.pendingIncrement && !segmentSyntax.ambiguousCommaWritten &&
        !exactChoice.selected && !exactChoice.competing.length && !observation.alternatives.length &&
        observation.quantityHints.value === null && observation.quantityHints.unit === null &&
        observation.identityHints.qualifiers.length === 0) {
      const food = foodOnlySpan(request.rawText, part);
      if (food.start === part.start && food.end === part.end &&
          part.start === request.rawText.length - request.rawText.trimStart().length &&
          part.end === request.rawText.trimEnd().length) {
        const terminal = readNeutralTerminalMetricSlots(food.text);
        if (terminal) {
          const unclassified = food.text.slice(terminal.unclassifiedSpan.start, terminal.unclassifiedSpan.end);
          const slots = new Set([unclassified, food.text, terminal.measure.text, terminal.measure.unit].map(value => foldFoodSurface(value)));
          // Even an ineligible exact entry is a reason to withhold this
          // neutral diagnostic, not permission to infer absence of a role.
          const conflict = entries.some(entry =>
            slots.has(foldFoodSurface(entry.normalizedTerm)) || slots.has(foldFoodSurface(entry.term)));
          if (!conflict && detectQualifiers(unclassified).length === 0) {
            const measure = terminal.measure;
            material.facts.set(observation.observationId, null);
            material.neutralWritten.set(observation.observationId, {
              profile: "neutral_literal_v1", writtenNominal: null,
              measure: { literal: measure.text, value: measure.value, unit: measure.unit,
                anchor: anchor(request.sourceRef, { start: part.start + measure.start, end: part.start + measure.end }) },
            });
          }
        }
      }
    }
    // The selected LCL diagnostic retains an exact physical occurrence in
    // an independently hard-bounded clause, without guessing a nominal.
    // The existing material splitter and pinned lexicon still own conflicts.
    if (material?.terminalUnbound && (!constituentProfile || material.terminalClauseBatch?.compose) && segmentSyntax &&
        !segmentSyntax.materialOperator && !segmentSyntax.continuation &&
        !segmentSyntax.withheldScope && !segmentSyntax.possibleLateVetoScope &&
        !segmentSyntax.measure && !segmentSyntax.negation && !segmentSyntax.affirmation &&
        !segmentSyntax.pendingIncrement && !segmentSyntax.ambiguousCommaWritten &&
        !exactChoice.selected && !exactChoice.competing.length && !observation.alternatives.length &&
        observation.quantityHints.value === null && observation.quantityHints.unit === null &&
        observation.identityHints.qualifiers.length === 0) {
      const food = foodOnlySpan(request.rawText, part);
      if (food.start === part.start && food.end === part.end) {
        const terminal = readTerminalUnboundMetricSlots(request.rawText, part, units, protectedTerms);
        if (terminal?.held) {
          material.facts.set(observation.observationId, null);
        } else if (terminal?.literal && detectQualifiers(terminal.literal.prefix.text).length === 0) {
          const { prefix, measure, unitLiteral } = terminal.literal;
          const slots = new Set([prefix.text, food.text, measure.text,
            request.rawText.slice(part.start, measure.end),
            measure.unit, unitLiteral].map(value => foldFoodSurface(value)));
          const conflict = entries.some(entry =>
            slots.has(foldFoodSurface(entry.normalizedTerm)) || slots.has(foldFoodSurface(entry.term)));
          if (!conflict) {
            const descriptor = parseTerminalUnboundMeasure({
              profile: "terminal_unbound_metric_v1", writtenNominal: null,
              binding: { status: "unresolved", reason: "owner_unknown" },
              measure: { literal: measure.text, value: measure.value, unit: measure.unit,
                anchor: anchor(request.sourceRef, { start: measure.start, end: measure.end }) },
            }, request.rawText, observation.surfaceSpan);
            if (descriptor) {
              material.facts.set(observation.observationId, null);
              material.terminalUnbound.set(observation.observationId, descriptor);
            }
          }
        }
      }
    }
    // P4 spends only the existing terminal occurrence descriptor, never a
    // constituent claim or an inferred whole-food amount. The source parser
    // repeats the original full structural proof with the same selector.
    if (constituentProfile && material?.terminalUnbound && !crossClauseConflict &&
        segmentSyntax?.terminalConstituentMeasure && !segmentSyntax.withheldScope &&
        !segmentSyntax.possibleLateVetoScope && !exactChoice.selected &&
        !exactChoice.competing.length && !observation.alternatives.length &&
        observation.quantityHints.value === null && observation.quantityHints.unit === null) {
      const food = foodOnlySpan(request.rawText, part);
      const { owner, constituent, operator, measure, unitLiteral } = segmentSyntax.terminalConstituentMeasure;
      if (food.start === part.start && food.end === part.end &&
          detectQualifiers(owner.text).length === 0 && detectQualifiers(constituent.text).length === 0) {
        const slots = new Set([owner.text, constituent.text, food.text, measure.text, measure.unit, unitLiteral,
          request.rawText.slice(part.start, measure.end), request.rawText.slice(part.start, measure.start),
          request.rawText.slice(owner.end, measure.start), request.rawText.slice(owner.end, part.end),
          request.rawText.slice(constituent.start, measure.end), request.rawText.slice(constituent.start, part.end)]
          .map(value => foldFoodSurface(value)));
        const conflict = (entry: GovernedLexiconEntry) =>
          slots.has(foldFoodSurface(entry.normalizedTerm)) || slots.has(foldFoodSurface(entry.term));
        const qualifiers = observation.identityHints.qualifiers;
        const ownerRole = material.terminalClauseBatch?.compose &&
          (request.modality === textModality || material.terminalClauseBatch.syntheticTranscript === true)
          ? exactConstituentRole(entries, owner.text, request.ownerUserId, now) : null;
        const ingredientRole = ownerRole
          ? exactConstituentRole(entries, constituent.text, request.ownerUserId, now) : null;
        const localQualifier = request.rawText.slice(operator.start, constituent.end);
        const descriptor = parseTerminalUnboundMeasure({
          profile: "terminal_unbound_metric_v1", writtenNominal: null,
          binding: { status: "unresolved", reason: "owner_unknown" },
          measure: { literal: measure.text, value: measure.value, unit: measure.unit,
            anchor: anchor(request.sourceRef, { start: measure.start, end: measure.end }) },
        }, request.rawText, observation.surfaceSpan, TERMINAL_CONSTITUENT_METRIC);
        if (descriptor && ownerRole && ingredientRole &&
            qualifiers.length <= 1 && qualifiers.every(item => item.value === localQualifier) &&
            !entries.some(entry => entry !== ownerRole && entry !== ingredientRole && conflict(entry))) {
          const candidate = buildObservation(request, owner, i, units, true, undefined,
            undefined, undefined, spokenContext);
          const name = candidate.evidence.find(item => item.field === "identity.foodName");
          if (name?.anchor.sourceRef === request.sourceRef && name.anchor.region === null &&
              name.anchor.span?.start === owner.start && name.anchor.span.end === owner.end &&
              name.value === owner.text && candidate.identityHints.foodName !== null &&
              candidate.quantityHints.value === null && candidate.quantityHints.unit === null &&
              candidate.identityHints.qualifiers.length === 0 && !candidate.alternatives.length) {
            observation = { ...candidate, surfaceSpan: observation.surfaceSpan };
            exactChoice = { selected: ownerRole, competing: [] };
            material.facts.set(observation.observationId, [{ owner, ingredient: constituent,
              measureSpan: { start: measure.start, end: measure.end }, value: measure.value, unit: measure.unit }]);
          }
        } else if (descriptor && !qualifiers.length && !entries.some(conflict)) {
          material.facts.set(observation.observationId, null);
          material.terminalUnbound.set(observation.observationId, descriptor);
        }
      }
    }
    // A complete clause that did not meet the existing governed proof
    // is affected-only in this diagnostic. A literal descriptor, if any,
    // was independently validated above. Do not let a later material
    // operator or an ordinary guessed name reinterpret this disposition.
    // Let every pre-existing proven ordinary or pending shape reach its
    // canonical validator; the hard partition still owns every disposition.
    const retainPrior = material?.terminalClauseBatch?.compose &&
      material.facts.get(observation.observationId) !== null &&
      (segmentSyntax?.measure || segmentSyntax?.negation || segmentSyntax?.affirmation ||
       segmentSyntax?.pendingIncrement || observation.quantityHints.value !== null || exactChoice.selected ||
       exactChoice.competing.length > 0 || observation.alternatives.length > 0);
    if (material?.terminalClauseBatch && !retainPrior &&
        !material.governedTerminalV2Matches?.has(observation.observationId)) {
      material.facts.set(observation.observationId, null);
      results.push(observation);
      continue;
    }
    let conflictingUnitPending = false;
    if (material && segmentSyntax) {
      const previous = results.at(-1);
      const previousIsMaterial = previous !== undefined && material.facts.has(previous.observationId);
      const constituent = exactChoice.selected || exactChoice.competing.length
        ? null : segmentSyntax.measure ?? segmentSyntax.negation ?? segmentSyntax.affirmation;
      // Meal/command framing is excluded by the existing observation scope.
      // A constituent crossing that scope is not an ingredient occurrence.
      const span = observation.surfaceSpan.span;
      if (constituent && span) {
        const from = "operator" in constituent ? constituent.operator.start : constituent.measureSpan.start;
        if (from >= span.start && constituent.ingredient.end <= span.end) {
          const conflictingOwnerName = "operator" in constituent ? constituent.conflictingGovernedOwner : undefined;
          const owner = buildObservation(request, constituent.owner, i, units, true, conflictingOwnerName,
            undefined, undefined, spokenContext);
          let rolesProven = true;
          if ("operator" in constituent) {
            const name = owner.evidence.find(item => item.field === "identity.foodName");
            const nameSpan = name?.anchor.span;
            // Use the exact name evidence, not a normalized guess from the
            // entire clause. Both slots must independently prove a food role.
            // The already-governed name can add one identity hypothesis. If
            // retaining it would exhaust the existing wire budget, abstain.
            rolesProven = !!nameSpan && name?.anchor.sourceRef === request.sourceRef &&
              nameSpan.start >= span.start && nameSpan.end <= from &&
              (!conflictingOwnerName ||
                nameSpan.start === conflictingOwnerName.start && nameSpan.end === conflictingOwnerName.end &&
                owner.alternatives.length < FOOD_CONTRACT_LIMITS.alternatives) &&
              typeof name.value === "string" &&
              request.rawText.slice(nameSpan.start, nameSpan.end) === name.value &&
              hasGovernedNominalRole(entries, name.value, request.ownerUserId, now) &&
              hasGovernedNominalRole(entries, constituent.ingredient.text, request.ownerUserId, now);
          }
          if (owner.identityHints.foodName !== null && rolesProven) {
            observation = { ...owner, surfaceSpan: observation.surfaceSpan };
            conflictingUnitPending = conflictingOwnerName !== undefined;
            material.facts.set(observation.observationId, [constituent]);
          }
        }
      }
      const lateScope = segmentSyntax.possibleLateVetoScope;
      if (material.lateVetoes && lateScope && (exactChoice.selected || exactChoice.competing.length) &&
          !material.facts.has(observation.observationId) && !material.lateVetoes.has(lateScope.start)) {
        // An exact governed lexical hypothesis vetoes the syntactic
        // constituent, so no soft-split sibling in this hard clause is proven.
        material.lateVetoes.set(lateScope.start, {
          observationId: observation.observationId,
          surfaceSpan: anchor(request.sourceRef, lateScope),
        });
      }
      // An unresolved clause does not end scope: otherwise a second conjoined
      // unknown would leak as an independent food merely because the first abstained.
      const ambiguousSibling = previousIsMaterial && segmentSyntax.continuation;
      if (!material.facts.has(observation.observationId) &&
          (ambiguousSibling || segmentSyntax.materialOperator)) {
        material.facts.set(observation.observationId, null);
        const commaWritten = segmentSyntax.ambiguousCommaWritten;
        if (ambiguousSibling && material.affectedWritten && commaWritten?.writtenNominal &&
            !exactChoice.selected && exactChoice.competing.length === 0 &&
            span?.start === part.start && span.end === part.end) {
          const writtenNominal = commaWritten.writtenNominal;
          const slots = [commaWritten.measure.unit, writtenNominal.text, part.text];
          const conflicts = slots.some(slot => {
            const choice = selectLexicon(entries, slot, request.ownerUserId, now);
            return choice.competing.length > 0 || choice.selected?.requiresClarification === true ||
              units.some(unit => unit.term === foldFoodSurface(slot));
          });
          if (!conflicts) {
            const writtenSlot = ({ start, end, text }: Segment) => ({
              literal: text, anchor: anchor(request.sourceRef, { start, end }),
            });
            material.affectedWritten.set(observation.observationId, {
              measure: { ...writtenSlot(commaWritten.measure),
                value: commaWritten.measure.value, unit: commaWritten.measure.unit },
              writtenNominal: writtenSlot(writtenNominal),
            });
          }
        }
        if (segmentSyntax.pendingIncrement && !exactChoice.selected && exactChoice.competing.length === 0 &&
            span?.start === part.start && span.end === part.end) {
          const cue = segmentSyntax.pendingIncrement;
          // A governed exact lexical role cannot be replaced by the literal
          // destination grammar, even if an earlier occurrence has that name.
          if (!cue.ownerMentions || ![...cue.ownerMentions.map(mention => mention.text),
            cue.operator.text, cue.measureSpan ? request.rawText.slice(cue.measureSpan.start, cue.measureSpan.end) : ""]
            .some(slot => {
              const choice = selectLexicon(entries, slot, request.ownerUserId, now);
              return !!choice.selected || choice.competing.length > 0 ||
                units.some(unit => unit.term === foldFoodSurface(slot));
            })) {
            material.pendingIncrements?.set(observation.observationId,
              stagePendingIncrement(cue, entries, request, now, units));
          }
        }
      }
    }
    const lexiconChoice = exactChoice.selected || exactChoice.competing.length
      ? exactChoice
      : selectLexicon(entries, observation.identityHints.foodName ?? "", request.ownerUserId, now);
    if (lexiconChoice.selected) {
      observation = withLexicon(observation, lexiconChoice.selected, entries, request.ownerUserId, now);
      // This lexical identity hypothesis cannot settle a different slot.
      if (conflictingUnitPending) observation.unresolvedReason = "source_conflict";
    } else if (lexiconChoice.competing.length > 0) {
      if (lexiconChoice.competing.length > FOOD_CONTRACT_LIMITS.alternatives) {
        throw new Error("linguistic-ambiguity-limit");
      }
      observation.alternatives = lexiconChoice.competing.map(item => ({
        hypothesisId: "lex-" + item.id,
        identityHints: { ...observation.identityHints,
          foodName: item.targetType === "canonical_term" && item.targetRef
            ? foldFoodSurface(item.targetRef) : observation.identityHints.foodName },
        quantityHints: { ...observation.quantityHints },
        evidenceIds: [], confidence: item.confidence,
      }));
      observation.normalizationPath.push(...lexiconChoice.competing.map(item => ({
        stage: "S2" as const, origin: "lexicon" as const,
        lexiconEntryId: item.id, anchor: observation.surfaceSpan,
        confidence: item.confidence,
      })));
    }
    observation = validate(observation);
    if (observation.unresolvedReason !== null && request.shouldInterpretResidual?.(observation) && interpreter) {
      if (!request.interpreterVersion?.trim()) throw new Error("linguistic-interpreter-version-required");
      try {
        observation = validate(addResidual(observation, await interpreter(observation), request.interpreterVersion, i));
      } catch {
        // No silent provider fallback: record a typed unavailable evidence with
        // no invented name, nutrition, or interpreter normalization step.
        observation = validate({
          ...observation, unresolvedReason: "provider_unavailable",
          evidence: [...observation.evidence, {
            evidenceId: "ev-s3-unavailable-" + i, field: "identity.foodName",
            origin: "unavailable", value: null, unit: null, confidence: null,
            verified: false, anchor: observation.surfaceSpan, sourceId: null,
          }],
        });
      }
    }
    results.push(observation);
  }
  return results;
}

type MaterialLanguageResult =
  | { ok: true; observations: FoodMaterialObservation[] }
  | { ok: false; reason: "unsupported-input" | "invalid-material-observations" }
  | { ok: false; reason: "unproven-material";
      affected: Pick<FoodObservation, "observationId" | "surfaceSpan">[];
      observations: FoodMaterialObservation[] };

export type FoodMaterialLanguageResult = MaterialLanguageResult & { diagnosticProfile?: never };

const pendingIncrementProfile = "r3-pending-increment-v1" as const;
const unquantifiedIncrementProfile = "r3-pending-increment-v2" as const;
const ownerAlternativesProfile = "r3-pending-owner-alternatives-v1" as const;
type IncrementProfile = typeof pendingIncrementProfile | typeof unquantifiedIncrementProfile | typeof ownerAlternativesProfile;
type PendingIncrementDiagnostic<P extends IncrementProfile> = { diagnosticProfile: P } & (
  Exclude<MaterialLanguageResult, { reason: "unproven-material" }> |
  { ok: false; reason: "unproven-material";
    affected: (AffectedMaterial & { pendingObservation?: FoodMaterialObservation })[];
    observations: FoodMaterialObservation[] }
);

/** Internal fixture/diagnostic producer. No provider, resolver or persistent
 * consumer accepts this shape. Unsupported clauses cannot yield a batch pass. */
export async function comprehendFoodMaterialLanguage(
  request: LinguisticRequest, lexicon: LinguisticLexiconStore,
): Promise<FoodMaterialLanguageResult> {
  return collectFoodMaterialLanguage(request, lexicon);
}

/** Inactive public/synthetic comparison only; no authority to resolve, persist or consume. */
export function inspectLocalIngredientPolarity(
  request: LinguisticRequest, lexicon: LinguisticLexiconStore,
): Promise<FoodMaterialLanguageResult> {
  if (!(request.now instanceof Date) || !Number.isFinite(request.now.getTime())) {
    return Promise.resolve({ ok: false, reason: "unsupported-input" });
  }
  const snapshot = { ...request, now: new Date(request.now.getTime()) };
  return collectFoodMaterialLanguage(snapshot, lexicon, { proveUnmeasuredAffirmation: true });
}

/** The explicitly selected diagnostic profile does not redefine legacy R3
 * observations. Full canonical pending observations are confined to affected.
 */
export async function diagnoseFoodMaterialPendingIncrements(
  request: LinguisticRequest, lexicon: LinguisticLexiconStore,
): Promise<PendingIncrementDiagnostic<typeof pendingIncrementProfile>> {
  return diagnosePendingIncrements(request, lexicon, pendingIncrementProfile);
}

/** Test-only successor; never changes the ordinary material result or v1. */
export async function diagnoseFoodMaterialUnquantifiedIncrements(
  request: LinguisticRequest, lexicon: LinguisticLexiconStore,
): Promise<PendingIncrementDiagnostic<typeof unquantifiedIncrementProfile>> {
  return diagnosePendingIncrements(request, lexicon, unquantifiedIncrementProfile);
}

/** Inactive diagnostic only; versioned separately from the historical v2. */
export async function diagnoseFoodMaterialOwnerAlternatives(
  request: LinguisticRequest, lexicon: LinguisticLexiconStore,
): Promise<PendingIncrementDiagnostic<typeof ownerAlternativesProfile>> {
  return diagnosePendingIncrements(request, lexicon, ownerAlternativesProfile);
}

export type FoodMaterialClarificationLanguageResult =
  | { ok: true; observations: FoodMaterialClarificationObservation[] }
  | { ok: false; reason: "unsupported-input" | "invalid-material-observations" }
  | { ok: false; reason: "unproven-material";
      affected: (AffectedMaterial & {
        pendingObservation?: FoodMaterialClarificationObservation;
        writtenMeasureForClarification?: WrittenAffectedMeasure;
      })[];
      observations: FoodMaterialClarificationObservation[] };

type NeutralFoodMaterialClarificationLanguageResult =
  | Exclude<FoodMaterialClarificationLanguageResult, { reason: "unproven-material" }>
  | (Omit<Extract<FoodMaterialClarificationLanguageResult, { reason: "unproven-material" }>, "affected"> & {
      affected: (AffectedMaterial & {
        pendingObservation?: FoodMaterialClarificationObservation;
        writtenMeasureForClarification?: WrittenAffectedMeasure;
        neutralWrittenMeasure?: NeutralWrittenAffectedMeasure;
      })[];
    });

type TerminalUnboundLanguageResult =
  | Exclude<FoodMaterialClarificationLanguageResult, { reason: "unproven-material" }>
  | (Omit<Extract<FoodMaterialClarificationLanguageResult, { reason: "unproven-material" }>, "affected"> & {
      affected: (AffectedMaterial & {
        pendingObservation?: FoodMaterialClarificationObservation;
        writtenMeasureForClarification?: WrittenAffectedMeasure;
        terminalUnboundMeasure?: TerminalUnboundMeasure;
      })[];
    });

/** Pure opt-in lexical production selector, not a source grant. Only the
 * native R6 admission and canonical replay may spend its exact evidence. */
export const GOVERNED_TERMINAL_METRIC_TEXT = Symbol("governed-terminal-metric-text");
/** Separately selected exact multiword/spelled terminal proof in native R6 Web text. */
export const GOVERNED_TERMINAL_METRIC_TEXT_V2 = Symbol("governed-terminal-metric-text-v2");
export type GovernedTerminalMetricSelector =
  typeof GOVERNED_TERMINAL_METRIC_TEXT | typeof GOVERNED_TERMINAL_METRIC_TEXT_V2;
/** Pure diagnostic selector, never a grant or a learned role. */
export const NEUTRAL_LITERAL_METRIC_TEXT = Symbol("neutral-literal-metric-text");
/** Explicit affected-only terminal occurrence profile; no native grant or
 * operative consumer. Old lexical profiles and observation readers stay exact. */
export const TERMINAL_UNBOUND_METRIC = Symbol("terminal-unbound-metric");
/** Explicit diagnostic only: complete independent hard clauses, no R6 reader. */
export const TERMINAL_METRIC_CLAUSE_BATCH = Symbol("terminal-metric-clause-batch");
/** One diagnostic composition of the prior exact per-clause proofs, no native reader. */
export const TERMINAL_MATERIAL_CLAUSE_COMPOSITION = Symbol("terminal-material-clause-composition-v1");
/** Pure selector for the existing canonical affirmation production. A native
 * operation-selection proof, not this symbol, authorizes its consumption. */
export const BOUND_UNMEASURED_AFFIRMATION = Symbol("bound-unmeasured-affirmation");
/** Explicit R4 diagnostic: reuses the existing splitter and pending projection.
 * No provider, operation, persistence, or legacy consumer accepts these rows. */
export function diagnoseFoodMaterialClarificationEvidence(
  request: LinguisticRequest, lexicon: LinguisticLexiconStore,
  governedTerminalMetricText: undefined, boundUnmeasuredAffirmation: undefined,
  neutralLiteralMetricText: typeof NEUTRAL_LITERAL_METRIC_TEXT,
): Promise<NeutralFoodMaterialClarificationLanguageResult>;
export function diagnoseFoodMaterialClarificationEvidence(
  request: LinguisticRequest, lexicon: LinguisticLexiconStore,
  governedTerminalMetricText: undefined, boundUnmeasuredAffirmation: undefined,
  terminalProfile: typeof TERMINAL_UNBOUND_METRIC | typeof TERMINAL_METRIC_CLAUSE_BATCH | typeof TERMINAL_CONSTITUENT_METRIC | typeof TERMINAL_MATERIAL_CLAUSE_COMPOSITION,
): Promise<TerminalUnboundLanguageResult>;
export function diagnoseFoodMaterialClarificationEvidence(
  request: LinguisticRequest, lexicon: LinguisticLexiconStore,
  governedTerminalMetricText: undefined, boundUnmeasuredAffirmation: undefined,
  terminalProfile: typeof TERMINAL_MATERIAL_CLAUSE_COMPOSITION,
  syntheticTranscript: SyntheticR4TranscriptContext,
): Promise<TerminalUnboundLanguageResult>;
export function diagnoseFoodMaterialClarificationEvidence(
  request: LinguisticRequest, lexicon: LinguisticLexiconStore,
  governedTerminalMetricText?: GovernedTerminalMetricSelector,
  boundUnmeasuredAffirmation?: typeof BOUND_UNMEASURED_AFFIRMATION,
): Promise<FoodMaterialClarificationLanguageResult>;
export async function diagnoseFoodMaterialClarificationEvidence(
  request: LinguisticRequest, lexicon: LinguisticLexiconStore,
  governedTerminalMetricText?: GovernedTerminalMetricSelector,
  boundUnmeasuredAffirmation?: typeof BOUND_UNMEASURED_AFFIRMATION,
  terminalProfile?: typeof NEUTRAL_LITERAL_METRIC_TEXT | typeof TERMINAL_UNBOUND_METRIC | typeof TERMINAL_METRIC_CLAUSE_BATCH | typeof TERMINAL_CONSTITUENT_METRIC | typeof TERMINAL_MATERIAL_CLAUSE_COMPOSITION,
  syntheticTranscript?: SyntheticR4TranscriptContext,
): Promise<FoodMaterialClarificationLanguageResult | NeutralFoodMaterialClarificationLanguageResult | TerminalUnboundLanguageResult> {
  if (!(request.now instanceof Date) || !Number.isFinite(request.now.getTime()) ||
      terminalProfile !== undefined && (terminalProfile !== NEUTRAL_LITERAL_METRIC_TEXT &&
        terminalProfile !== TERMINAL_UNBOUND_METRIC && terminalProfile !== TERMINAL_METRIC_CLAUSE_BATCH &&
        terminalProfile !== TERMINAL_CONSTITUENT_METRIC && terminalProfile !== TERMINAL_MATERIAL_CLAUSE_COMPOSITION ||
        governedTerminalMetricText !== undefined || boundUnmeasuredAffirmation !== undefined)) {
    return { ok: false, reason: "unsupported-input" };
  }
  const snapshot = { ...request, now: new Date(request.now.getTime()) };
  const compose = terminalProfile === TERMINAL_MATERIAL_CLAUSE_COMPOSITION;
  const admittedTranscriptReader = syntheticTranscript !== undefined && compose
    ? syntheticR4TranscriptReader(snapshot, lexicon, syntheticTranscript) : null;
  if (syntheticTranscript !== undefined && !admittedTranscriptReader)
    return { ok: false, reason: "unsupported-input" };
  const terminalClauseBatch: MaterialProjection["terminalClauseBatch"] = terminalProfile === TERMINAL_METRIC_CLAUSE_BATCH || compose
    ? { scopes: [] as Span[], ...(compose ? { compose: true } as const : {}),
      ...(syntheticTranscript !== undefined ? { syntheticTranscript: true } as const : {}) } : undefined;
  const governedTerminalV2Matches = governedTerminalMetricText === GOVERNED_TERMINAL_METRIC_TEXT_V2 || terminalClauseBatch
    ? new Set<string>() : undefined;
  if (governedTerminalV2Matches && boundUnmeasuredAffirmation !== undefined)
    return { ok: false, reason: "unsupported-input" };
  const pending = new Map<string, FoodMaterialObservation>();
  const written = new Map<string, FoodClarificationEvidence>();
  const affectedWritten = new Map<string, WrittenAffectedMeasure>();
  const neutralLiteralMetricText = terminalProfile === NEUTRAL_LITERAL_METRIC_TEXT ? terminalProfile : undefined;
  const neutralWritten = neutralLiteralMetricText
    ? new Map<string, NeutralWrittenAffectedMeasure>() : undefined;
  const terminalUnbound = terminalProfile === TERMINAL_UNBOUND_METRIC || terminalClauseBatch || terminalProfile === TERMINAL_CONSTITUENT_METRIC
    ? new Map<string, TerminalUnboundMeasure>() : undefined;
  const result = await collectFoodMaterialLanguage(snapshot, admittedTranscriptReader ?? lexicon, {
    pending, written, affectedWritten, governedTerminalMetricText, governedTerminalV2Matches,
    neutralLiteralMetricText, neutralWritten, terminalUnbound, terminalClauseBatch,
    proveUnmeasuredAffirmation: compose || boundUnmeasuredAffirmation === BOUND_UNMEASURED_AFFIRMATION ? true : undefined,
    pendingIncrementMode: { allowUnquantified: true, retainWrittenMeasure: true, allowExplicitOwnerAlternatives: true,
      ...(terminalProfile === TERMINAL_CONSTITUENT_METRIC || compose
        ? { terminalConstituentMetric: TERMINAL_CONSTITUENT_METRIC } as const : {}) },
  });
  if (terminalClauseBatch) {
    if (!("observations" in result) || terminalClauseBatch.scopes.length < (terminalClauseBatch.natural ? 1 : 2) ||
        !compose && result.observations.some(row => !governedTerminalV2Matches?.has(row.observationId)))
      return { ok: false, reason: "unsupported-input" };
    const partition = [...result.observations, ...("affected" in result ? result.affected : [])];
    if (partition.length !== terminalClauseBatch.scopes.length ||
        !terminalClauseBatch.scopes.every((scope, index) => partition.filter(row =>
          row.observationId === observationIdForPart(snapshot.sourceRef, index) &&
          row.surfaceSpan.sourceRef === snapshot.sourceRef && row.surfaceSpan.region === null &&
          row.surfaceSpan.span?.start === scope.start && row.surfaceSpan.span.end === scope.end).length === 1))
      return { ok: false, reason: "unsupported-input" };
  }
  if (!terminalClauseBatch && governedTerminalV2Matches && (!result.ok || result.observations.length !== 1 ||
      governedTerminalV2Matches.size !== 1 || !governedTerminalV2Matches.has(result.observations[0].observationId)))
    return { ok: false, reason: "unsupported-input" };
  if (!("observations" in result)) return result;
  const revision4 = (row: FoodMaterialObservation): FoodMaterialClarificationObservation => ({
    ...row, schemaVersion: FOOD_MATERIAL_CLARIFICATION_OBSERVATION_SCHEMA_VERSION,
    clarificationEvidence: written.get(row.observationId) ?? null,
  });
  const checked = parseFoodMaterialClarificationObservationBatch(
    [...result.observations, ...pending.values()].map(revision4),
  );
  if (!checked.ok) return { ok: false, reason: "invalid-material-observations" };
  const observations = checked.value.slice(0, result.observations.length);
  if (result.ok) return { ok: true, observations };
  const checkedPending = new Map(checked.value.slice(result.observations.length).map(row => [row.observationId, row]));
  return { ok: false, reason: "unproven-material", observations,
    affected: result.affected.map(row => {
      const pendingObservation = checkedPending.get(row.observationId);
      if (pendingObservation) return { ...row, pendingObservation };
      const terminal = terminalUnbound?.get(row.observationId);
      if (terminal) return { ...row, terminalUnboundMeasure: terminal };
      const neutral = neutralWritten?.get(row.observationId);
      if (neutral) {
        const neutralWrittenMeasure = parseNeutralWrittenAffectedMeasure(neutral, snapshot.rawText, row.surfaceSpan);
        return neutralWrittenMeasure ? { ...row, neutralWrittenMeasure } : row;
      }
      const evidence = affectedWritten.get(row.observationId);
      const writtenMeasureForClarification = evidence
        ? parseWrittenAffectedMeasure(evidence, snapshot.rawText, row.surfaceSpan) : null;
      return writtenMeasureForClarification ? { ...row, writtenMeasureForClarification } : row;
    }),
  };
}

/** The existing linguistic owner selects the sole affected-only literal.
 * No source grant or downstream observation is implied. The typed affected
 * variant is exclusive to unproven material; any retained observation or
 * pending/legacy evidence prevents this neutral projection. */
export async function diagnoseNeutralLiteralMeasure(
  request: LinguisticRequest, lexicon: LinguisticLexiconStore,
  selector: typeof NEUTRAL_LITERAL_METRIC_TEXT,
): Promise<Readonly<{ surfaceSpan: AffectedMaterial["surfaceSpan"]; measure: NeutralWrittenAffectedMeasure }> | null> {
  const produced = await diagnoseFoodMaterialClarificationEvidence(request, lexicon, undefined, undefined, selector);
  if (produced.ok || !("affected" in produced) || produced.observations.length !== 0 ||
      produced.affected.length !== 1) return null;
  const affected = produced.affected[0];
  if (affected.pendingObservation || affected.writtenMeasureForClarification ||
      !affected.neutralWrittenMeasure) return null;
  return { surfaceSpan: affected.surfaceSpan, measure: affected.neutralWrittenMeasure };
}

/** R6 preserves the actual R4 facts, with explicit S2-to-source links.
 * The supplied entries must be the same pinned snapshot used by R4. A link
 * is not a second lexical choice, nor an authorization to resolve targetRef.
 */
export function projectFoodLexicalMaterialObservation(
  row: FoodMaterialClarificationObservation, entries: readonly GovernedLexiconEntry[],
  owner: number, now: Date,
): FoodLexicalMaterialObservation {
  const lexicalLinks: FoodLexicalMaterialObservation["lexicalLinks"] = [];
  const origin = row.modality === materialClarificationObservationSchema.shape.modality.enum.audio_transcript
    ? "transcription" : "text";
  const units = governedUnitAliases(entries, owner, now);
  for (const step of row.normalizationPath) {
    if (step.stage !== "S2" || step.lexiconEntryId === null) continue;
    const candidates = entries.filter(item => item.id === step.lexiconEntryId && applicable(item, owner, now));
    if (candidates.length !== 1) continue;
    const entry = candidates[0];
    const quantitySlot = units.some(alias => alias.entryId === entry.id ||
      alias.candidates.some(candidate => candidate.entryId === entry.id));
    const literals = row.evidence.filter(item => item.origin === origin && item.anchor.span !== null &&
      item.field === (quantitySlot ? lexicalSourceEvidenceField.enum["quantity.value"] : lexicalSourceEvidenceField.enum["identity.foodName"]));
    const catalog = row.evidence.filter(item => item.origin === "catalog" &&
      item.field === (quantitySlot ? lexicalCatalogEvidenceField.enum["quantity.unit"] : lexicalCatalogEvidenceField.enum["identity.foodName"]) &&
      typeof item.value === "string" && foldFoodSurface(item.value) === foldFoodSurface(entry.normalizedTerm));
    // R4 supplies the source-local amount span. Do not search the whole
    // utterance for a unit or derive a new nominal boundary here.
    if (literals.length !== 1 || catalog.length > 1 ||
        quantitySlot && catalog.length !== 1 ||
        !quantitySlot && (typeof literals[0].value !== "string" ||
          foldFoodSurface(literals[0].value) !== foldFoodSurface(entry.normalizedTerm))) continue;
    lexicalLinks.push({ lexiconEntryId: entry.id, sourceEvidenceId: literals[0].evidenceId,
      catalogEvidenceId: catalog[0]?.evidenceId ?? null });
  }
  const alternatives = row.alternatives.map(alternative => {
    const link = lexicalLinks.find(item => alternative.hypothesisId === "lex-" + item.lexiconEntryId ||
      alternative.hypothesisId === "unit-" + item.lexiconEntryId);
    return !link ? alternative : { ...alternative,
      evidenceIds: [...new Set([...alternative.evidenceIds, link.sourceEvidenceId,
        ...(link.catalogEvidenceId === null ? [] : [link.catalogEvidenceId])])] };
  });
  return { ...row, schemaVersion: FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION,
    sourceScopes: [row.surfaceSpan], associationId: null, lexicalLinks, alternatives };
}

/** Only selected, exact canonical-term S2 evidence is eligible for the
 * existing governed C2 read. A food_variant target is an opaque hypothesis:
 * without an independent governed variant binding it remains retained.
 */
export function isLexicalMaterialScalarCandidate(row: FoodLexicalMaterialObservation): boolean {
  const steps = row.normalizationPath.filter(step => step.stage === "S2");
  // The existing LCL decides the lexical type/eligibility. Every selected
  // S2 has its actual source and catalogue link; the existing unresolved
  // dispositions and hypotheses veto credit rather than being reinterpreted.
  return steps.length > 0 && steps.length === row.lexicalLinks.length &&
    row.lexicalLinks.every(link => link.catalogEvidenceId !== null) &&
    row.alternatives.length === 0 && row.unresolvedReason === null &&
    row.identityHints.qualifiers.length === 0 && row.identityHints.foodName !== null &&
    row.quantityHints.value !== null && row.quantityHints.unit !== null;
}

async function diagnosePendingIncrements<P extends IncrementProfile>(
  request: LinguisticRequest, lexicon: LinguisticLexiconStore, diagnosticProfile: P,
): Promise<PendingIncrementDiagnostic<P>> {
  const pending = new Map<string, FoodMaterialObservation>();
  const result = await collectFoodMaterialLanguage(request, lexicon, {
    pending, pendingIncrementMode: {
      allowUnquantified: diagnosticProfile !== pendingIncrementProfile,
      ...(diagnosticProfile === ownerAlternativesProfile ? { allowExplicitOwnerAlternatives: true } : {}),
    },
  });
  if (!("affected" in result)) return { ...result, diagnosticProfile };
  return { ...result, diagnosticProfile,
    affected: result.affected.map(row => {
      const pendingObservation = pending.get(row.observationId);
      return pendingObservation ? { ...row, pendingObservation } : row;
    }),
  };
}

/** A literal mention proves an occurrence only through its unique original
 * source-name evidence, never through proximity, an inferred name or alias.
 * Same-named prior rows are ambiguous even if one alone looks eligible. */
function exactPriorOwnerIds(pending: FoodMaterialObservation, mentions: readonly Segment[],
  candidates: readonly FoodMaterialObservation[]): string[] | null {
  const scope = pending.surfaceSpan.span;
  const raw = pending.rawInput;
  if (!scope || typeof raw !== "string" || mentions.length < 2) return null;
  const ids = new Set<string>();
  const origin = pending.modality === "audio_transcript" ? "transcription" : "text";
  for (const mention of mentions) {
    if (mention.start < scope.start || mention.end > scope.end ||
        raw.slice(mention.start, mention.end) !== mention.text) return null;
    const matches = candidates.filter(row => {
      const span = row.surfaceSpan.span;
      return span && span.end <= scope.start && row.rawInput === raw &&
        row.modality === pending.modality && row.surfaceSpan.sourceRef === pending.surfaceSpan.sourceRef &&
        row.evidence.some(e => {
          const name = e.anchor.span;
          return e.field === "identity.foodName" && e.origin === origin && e.value === mention.text &&
            e.anchor.sourceRef === row.surfaceSpan.sourceRef && name && name.start >= span.start && name.end <= span.end &&
            raw.slice(name.start, name.end) === mention.text;
        });
    });
    if (matches.length !== 1) return null;
    const [owner] = matches;
    if (ids.has(owner.observationId) || owner.identityHints.foodName !== foldFoodSurface(mention.text, true) ||
        (owner.unresolvedReason !== null && owner.unresolvedReason !== "unknown_surface") ||
        owner.alternatives.length || owner.normalizationPath.some(step => step.stage === "S2")) return null;
    ids.add(owner.observationId);
  }
  return [...ids];
}

async function collectFoodMaterialLanguage(
  request: LinguisticRequest, lexicon: LinguisticLexiconStore,
  {
    pending, pendingIncrementMode, written, affectedWritten, proveUnmeasuredAffirmation, governedTerminalMetricText,
    governedTerminalV2Matches, neutralLiteralMetricText, neutralWritten, terminalUnbound, terminalClauseBatch,
  }: {
    pending?: Map<string, FoodMaterialObservation>;
    pendingIncrementMode?: PendingIncrementMode;
    written?: Map<string, FoodClarificationEvidence>;
    affectedWritten?: Map<string, WrittenAffectedMeasure>;
    proveUnmeasuredAffirmation?: true;
    governedTerminalMetricText?: GovernedTerminalMetricSelector;
    governedTerminalV2Matches?: Set<string>;
    neutralLiteralMetricText?: typeof NEUTRAL_LITERAL_METRIC_TEXT;
    neutralWritten?: Map<string, NeutralWrittenAffectedMeasure>;
    terminalUnbound?: Map<string, TerminalUnboundMeasure>;
    terminalClauseBatch?: { scopes: Span[]; compose?: true; syntheticTranscript?: true; natural?: true };
  } = {},
): Promise<FoodMaterialLanguageResult> {
  const [textModality, transcriptModality] = FOOD_INPUT_TYPES;
  const modality = request.modality;
  if (modality !== textModality && modality !== transcriptModality ||
      request.locale != null && request.locale !== DEFAULT_FOOD_LOCALE) {
    return { ok: false, reason: "unsupported-input" };
  }
  const material: MaterialProjection = {
    facts: new Map(), withheld: new Map(),
    lateVetoes: proveUnmeasuredAffirmation ? new Map() : undefined,
    pendingIncrements: pending ? new Map() : undefined, pendingIncrementMode, affectedWritten,
    proveUnmeasuredAffirmation, governedTerminalMetricText, governedTerminalV2Matches, neutralLiteralMetricText, neutralWritten, terminalUnbound, terminalClauseBatch,
  };
  const base = await comprehendFoodLanguage({
    ...request, shouldInterpretResidual: undefined, interpreterVersion: undefined,
  }, lexicon, undefined, material);
  if (base.some(item => item.modality !== modality)) {
    return { ok: false, reason: "invalid-material-observations" };
  }
  const lateVetoes = [...(material.lateVetoes?.values() ?? [])];
  const affected = [...material.withheld.values(), ...lateVetoes];
  // Keep the statically typed increment projection deferred until all
  // ordinary candidates and vetoes are final. No unknown binding is inserted
  // for an explicitly named alternative awaiting its source proof.
  const deferred: { row: FoodMaterialObservation;
    claim: Extract<FoodMaterialObservation["materialClaims"][number], { kind: "increment" }>;
    mentions: readonly Segment[] }[] = [];
  const candidates = base.flatMap<FoodMaterialObservation>(observation => {
    const span = observation.surfaceSpan.span;
    // Only the opt-in diagnostic produces late vetoes; keep independent
    // hard clauses intact and never expose a partial interpretation here.
    if (span && lateVetoes.some(item => {
      const scope = item.surfaceSpan.span;
      return !!scope && span.start < scope.end && scope.start < span.end;
    })) return [];
    const fact = material.facts.get(observation.observationId);
    if (fact === null) {
      const { observationId, surfaceSpan } = observation;
      affected.push({ observationId, surfaceSpan });
      const increment = material.pendingIncrements?.get(observationId);
      if (increment && pending) {
        const claimId = observationId + ":material";
        const operatorEvidenceId = claimId + ":operator";
        const amountId = claimId + ":amount";
        if (written && increment.writtenPrefix) {
          const { measure, writtenNominal } = increment.writtenPrefix;
          const writtenSlot = ({ start, end, text }: Segment) => ({
            literal: text, anchor: anchor(request.sourceRef, { start, end }),
          });
          written.set(observationId, {
            operatorEvidenceId,
            measure: { ...writtenSlot(measure), value: measure.value, unit: measure.unit },
            writtenNominal: writtenNominal === null ? null : writtenSlot(writtenNominal),
          });
        }
        const evidence = {
          origin: modality === transcriptModality ? "transcription" as const : "text" as const,
          confidence: request.transcriptionConfidence ?? null, verified: false, sourceId: null,
        };
        const claim: Extract<FoodMaterialObservation["materialClaims"][number], { kind: "increment" }> = {
          kind: "increment", claimId, operatorEvidenceId,
          ingredient: increment.ingredient
            ? { name: increment.ingredient.text, evidenceId: claimId + ":ingredient" } : null,
          target: null,
          binding: { status: "unresolved", reason: "owner_unknown", candidateObservationIds: [] },
          unresolvedAmount: increment.measureSpan
            ? { value: increment.value, unit: increment.unit, evidenceId: amountId } : null,
        };
        const row: FoodMaterialObservation = {
          ...observation, modality, schemaVersion: FOOD_MATERIAL_OBSERVATION_SCHEMA_VERSION,
          normalizedInput: null, identityHints: emptyIdentity(), quantityHints: emptyQuantity(),
          alternatives: [], normalizationPath: [], unresolvedReason: "unknown_surface",
          evidence: [{
            ...evidence, evidenceId: operatorEvidenceId, field: "material.increment", value: increment.operator.text,
            unit: null, anchor: anchor(request.sourceRef, { start: increment.operator.start, end: increment.operator.end }),
          }, ...(increment.ingredient ? [{
            ...evidence, evidenceId: claimId + ":ingredient", field: "material.ingredient" as const,
            value: increment.ingredient.text, unit: null, anchor: anchor(request.sourceRef,
              { start: increment.ingredient.start, end: increment.ingredient.end }),
          }] : []), ...(increment.measureSpan ? [{
            ...evidence, evidenceId: amountId, field: "material.amount", value: increment.value, unit: increment.unit,
            anchor: anchor(request.sourceRef, increment.measureSpan),
          }] : [])],
          materialClaims: [claim],
        };
        if (increment.ownerMentions) deferred.push({ row, claim, mentions: increment.ownerMentions });
        else pending.set(observationId, row);
      }
      return []; // Never expose a guessed food for the clause that needs clarification.
    }
    const candidate: FoodMaterialObservation = {
      ...observation, modality,
      schemaVersion: FOOD_MATERIAL_OBSERVATION_SCHEMA_VERSION, materialClaims: [],
      evidence: [...observation.evidence],
    };
    if (!fact) return [candidate];
    const origin = modality === transcriptModality ? "transcription" : "text";
    const evidence = {
      origin, confidence: request.transcriptionConfidence ?? null, verified: false, sourceId: null,
    } as const;
    const binding = { status: "bound", ownerObservationId: observation.observationId } as const;
    const sourceEvidence = <Field extends "material.ingredient" | "material.negation">(
      field: Field, evidenceId: string, source: Segment,
    ) => ({
      ...evidence, evidenceId, field, value: source.text, unit: null,
      anchor: anchor(request.sourceRef, { start: source.start, end: source.end }),
    });
    for (const [index, member] of fact.entries()) {
      const claimId = observation.observationId + ":material" + (fact.length === 1 ? "" : ":" + index);
      const ingredientId = claimId + ":ingredient";
      const ingredient = { name: member.ingredient.text, evidenceId: ingredientId };
      candidate.evidence.push(sourceEvidence("material.ingredient", ingredientId, member.ingredient));
      if ("assertedPresent" in member) {
        candidate.materialClaims.push({ kind: "ingredient", claimId, binding, ingredient, amount: null });
      } else if ("operator" in member) {
        const operatorEvidenceId = claimId + ":operator";
        candidate.materialClaims.push({ kind: "negation", claimId, binding, ingredient, operatorEvidenceId });
        candidate.evidence.push(sourceEvidence("material.negation", operatorEvidenceId, member.operator));
      } else {
        const amountId = claimId + ":amount";
        candidate.materialClaims.push({ kind: "ingredient", claimId, binding, ingredient,
          amount: { value: member.value, unit: member.unit, evidenceId: amountId } });
        candidate.evidence.push({ ...evidence, evidenceId: amountId, field: "material.amount",
          ingredientEvidenceId: ingredientId, value: member.value, unit: member.unit,
          anchor: anchor(request.sourceRef, member.measureSpan) });
      }
    }
    return [candidate];
  });
  // Explicit alternatives are resolved only against the final ordinary
  // candidate partition, after all late vetoes. No partial candidate set.
  if (pending && pendingIncrementMode?.allowExplicitOwnerAlternatives) {
    for (const { row, claim, mentions } of deferred) {
      const scope = row.surfaceSpan.span;
      // A prior withheld scope can hide another occurrence of a destination.
      // Keep this first dialect conservative rather than infer uniqueness.
      const earlierWithheld = !scope || affected.some(a =>
        a.observationId !== row.observationId && (a.surfaceSpan.span?.start ?? -1) < scope.start);
      const ids = earlierWithheld ? null : exactPriorOwnerIds(row, mentions, candidates);
      if (ids) pending.set(row.observationId, { ...row, materialClaims: [{
        ...claim, binding: { status: "unresolved", reason: "owner_ambiguous", candidateObservationIds: ids },
      }] });
    }
  }
  // Validate both partitions together for shared batch limits and distinct
  // provenance; after validation emit evidence-only rows under affected only.
  const checked = parseFoodMaterialObservationBatch(pending ? [...candidates, ...pending.values()] : candidates);
  if (!checked.ok) return { ok: false, reason: "invalid-material-observations" };
  if (pending) {
    pending.clear();
    for (const row of checked.value.slice(candidates.length)) pending.set(row.observationId, row);
  }
  const observations = pending ? checked.value.slice(0, candidates.length) : checked.value;
  return affected.length
    ? { ok: false, reason: "unproven-material",
      affected: affected.sort((left, right) => left.surfaceSpan.span!.start - right.surfaceSpan.span!.start),
      observations }
    : { ok: true, observations };
}

function validate(input: FoodObservation): FoodObservation {
  const checked = parseFoodObservation(input);
  if (!checked.ok) throw new Error("invalid-food-observation:" + checked.code);
  return checked.value;
}
