/** Read-only, one-shot native Web source admission. Canonical R5
 * materialAcquisition owns all execution; no upload, draft, history inference,
 * user-supplied identity or alternate resolver. */
import { createHash } from "node:crypto";
import { z } from "zod";
import { isValidIanaTimeZone } from "../../../shared/timeZone";
import { readNativeWebDraftGrant, isNativeWebDraftGrantActive, isNativeWebDraftScopeActive,
  type NativeWebDraftGrant } from "../meals/processDraftHandler";
import { DEFAULT_FOOD_LOCALE, FOOD_CONTRACT_LIMITS, FOOD_OPERATION_ENVELOPE_SCHEMA_VERSION } from "./contracts";
import { foodMealOperationSchema, foodOperationEnvelopeSchema, type FoodOperationEnvelope, type MealOperation } from "./schemas";
import { digestOriginalMaterialTurn, materialSourceRef, sourceTurnSchema, type AdmittedMaterialTurn } from "./materialAcquisitionSource";
import type { MaterialContextReader, MaterialContextScope } from "./materialAcquisitionContext";
import { createPinnedLinguisticReader, type GovernedLexiconEntry, type LinguisticLexiconStore } from "./linguisticComprehension";

type OriginalTextProof = Readonly<{
  originalDigest: string; operation: FoodOperationEnvelope;
  sourceRef: string; rawText: string; lexicalAtUtc: string;
}>;
type PreparedTextLexicalAuthority = Readonly<{
  adapter: LinguisticLexiconStore; load: LinguisticLexiconStore["load"];
}>;
// Internal fixture selection, never a public request field or a live owner
// selection. The construction owns the detached, exact configured snapshot.
const clarificationSelectionSchema = z.strictObject({
  mode: z.literal("bound-unmeasured-affirmation"),
  ownerUserId: z.number().int().positive(),
  sourceTextSha256: z.string().length(64),
  timeZone: z.string().min(1).max(80),
  selectedAtUtc: z.string().min(1).max(40),
  expiresAtUtc: z.string().min(1).max(40),
  operation: z.strictObject({
    action: z.literal("add_items_to_meal"),
    targetMeal: z.string().min(1).max(80),
    date: z.string().min(1).max(10),
  }),
  scheduleRevision: z.string().min(1).max(FOOD_CONTRACT_LIMITS.shortText),
  schedule: z.strictObject({
    ownerUserId: z.number().int().positive(),
    revision: z.string().min(1).max(FOOD_CONTRACT_LIMITS.shortText),
    entries: z.array(z.strictObject({
      mealLabel: z.string().min(1).max(80), enabled: z.boolean(),
    })).min(1).max(FOOD_CONTRACT_LIMITS.collection),
  }),
});
export type InactiveNativeWebClarificationSelection = z.infer<typeof clarificationSelectionSchema>;

function exactInstant(value: string): number | null {
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : null;
}
function exactMealOperation(offered: MealOperation | null, expected: MealOperation): boolean {
  return offered !== null && offered.action === expected.action &&
    offered.targetMeal === expected.targetMeal && offered.date === expected.date;
}
function selectExplicitMealOperation(selection: InactiveNativeWebClarificationSelection | null,
  native: Readonly<{ ownerUserId: number; receivedAtMs: number; timeZone: string; text: string }>): MealOperation | null {
  if (!selection || selection.ownerUserId !== native.ownerUserId ||
      selection.schedule.ownerUserId !== native.ownerUserId ||
      selection.scheduleRevision !== selection.schedule.revision ||
      selection.scheduleRevision !== selection.scheduleRevision.trim() ||
      selection.timeZone !== native.timeZone || !isValidIanaTimeZone(native.timeZone) ||
      native.timeZone !== native.timeZone.trim() ||
      selection.sourceTextSha256 !== createHash("sha256").update(native.text, "utf8").digest("hex")) return null;
  const selectedAt = exactInstant(selection.selectedAtUtc), expiresAt = exactInstant(selection.expiresAtUtc);
  if (selectedAt === null || expiresAt === null || !Number.isFinite(native.receivedAtMs) ||
      selectedAt > native.receivedAtMs || expiresAt <= native.receivedAtMs) return null;
  // Never authorize a probable label, or a default/fallback schedule.
  const matching = selection.schedule.entries.filter(entry => entry.mealLabel === selection.operation.targetMeal);
  if (matching.length !== 1 || !matching[0].enabled) return null;
  const parsed = foodMealOperationSchema.safeParse(selection.operation);
  return parsed.success && exactMealOperation(parsed.data, selection.operation) ? parsed.data : null;
}

type NativeTextLexicalSnapshot = Readonly<{
  reader: LinguisticLexiconStore; entries: readonly GovernedLexiconEntry[];
}>;
type NativeWebBinding = Readonly<{
  grant: NativeWebDraftGrant;
  contextReader: MaterialContextReader;
  /** Derived from the original admitted source, not the public marker on a grant. */
  admitsText: boolean;
  admitsInlineAudio: boolean;
  admitsInlineImage: boolean;
  matchesOriginalText(proof: OriginalTextProof): boolean;
  matchesClarificationOperation(proof: OriginalTextProof): boolean;
  terminalMetricAdapter?: LinguisticLexiconStore;
  loadTerminalMetricSnapshot?: () => Promise<NativeTextLexicalSnapshot>;
  terminalMetricSnapshotDigest(proof: OriginalTextProof, lexicalReader: LinguisticLexiconStore): string | null;
}>;
const nativeReaders = new WeakMap<object, NativeWebBinding>();
export function nativeWebBindingForReader(reader: object) {
  // Retain the marker on a retained reader after native lifetime ends.
  // It cannot downgrade into the general inactive path.
  return nativeReaders.get(reader) ?? null;
}

/** Only the existing consumed, active native source reader can attest its exact
 * original text. No caller-supplied marker, new credential or mint. */
export function matchesNativeWebOriginalText(reader: object, proof: OriginalTextProof): boolean {
  return nativeReaders.get(reader)?.matchesOriginalText(proof) === true;
}

/** The operation-selection mode shares the existing admitted-reader proof.
 * Mere suffix preparation, a structural envelope, or a retained grant cannot
 * authorize clarification preparation. No question, receipt or effect follows. */
export function matchesNativeWebClarificationOperation(reader: object, proof: OriginalTextProof): boolean {
  return nativeReaders.get(reader)?.matchesClarificationOperation(proof) === true;
}

/** A verifier, never a setter: even equal entries in a substituted reader
 * cannot supply the snapshot actually acquired for this native grant. */
export function nativeWebTerminalMetricSnapshotDigest(reader: object, proof: OriginalTextProof,
  lexicalReader: LinguisticLexiconStore): string | null {
  return nativeReaders.get(reader)?.terminalMetricSnapshotDigest(proof, lexicalReader) ?? null;
}

type NativeWebDependencies = {
  revisions: FoodOperationEnvelope["revisions"];
  contextReader: MaterialContextReader;
};

/** Internal inactive server-composition preparation. Capture the actual
 * governed adapter and read function before a native grant exists; a holder
 * of an active live grant cannot register an arbitrary substitute here. */
export function createInactiveNativeWebR6TextPreparation(deps: NativeWebDependencies & {
  lexicon: LinguisticLexiconStore;
  clarificationSelection?: InactiveNativeWebClarificationSelection;
}) {
  if (isNativeWebDraftScopeActive()) throw new TypeError("Native Web lexical composition must precede source admission");
  const adapter = deps.lexicon;
  const authority: PreparedTextLexicalAuthority = Object.freeze({ adapter, load: adapter.load.bind(adapter) });
  const captured = Object.freeze({ revisions: structuredClone(deps.revisions), contextReader: deps.contextReader });
  // Parse and detach at trusted construction, before the handler sees a grant.
  const checkedSelection = clarificationSelectionSchema.safeParse(deps.clarificationSelection);
  let remainingSelection = checkedSelection.success ? structuredClone(checkedSelection.data) : null;
  return (grant: NativeWebDraftGrant) => {
    // Burn on the first attempted preparation, including invalid/wrong-origin
    // selections and rejected grants. Never defer to a later independent meal.
    const offered = remainingSelection;
    remainingSelection = null;
    return prepareInactiveNativeWebSource(grant, captured, "text", authority, offered);
  };
}

export function prepareInactiveNativeWebText(grant: NativeWebDraftGrant, deps: NativeWebDependencies): AdmittedMaterialTurn {
  return prepareInactiveNativeWebSource(grant, deps, "text");
}

export function prepareInactiveNativeWebAudio(grant: NativeWebDraftGrant, deps: NativeWebDependencies): AdmittedMaterialTurn {
  return prepareInactiveNativeWebSource(grant, deps, "audio");
}

export function prepareInactiveNativeWebImage(grant: NativeWebDraftGrant, deps: NativeWebDependencies): AdmittedMaterialTurn {
  return prepareInactiveNativeWebSource(grant, deps, "image");
}

export function prepareInactiveNativeWebMixed(grant: NativeWebDraftGrant, deps: NativeWebDependencies): AdmittedMaterialTurn {
  return prepareInactiveNativeWebSource(grant, deps, "mixed");
}

function prepareInactiveNativeWebSource(grant: NativeWebDraftGrant, deps: NativeWebDependencies,
  modality: "text" | "audio" | "image" | "mixed",
  preparedLexical?: PreparedTextLexicalAuthority,
  offeredSelection: InactiveNativeWebClarificationSelection | null = null): AdmittedMaterialTurn {
  const native = readNativeWebDraftGrant(grant);
  if (!native || (modality === "mixed" ? native.modality !== "caption" && native.modality !== "multimodal" :
      native.modality !== modality)) throw new TypeError("Native Web draft source unavailable");
  const { ownerUserId, requestRef, receivedAtMs, timeZone } = native;
  const at = new Date(receivedAtMs).toISOString();
  if (!isNativeWebDraftGrantActive(grant, ownerUserId)) throw new TypeError("Native Web draft authority lost");
  const selectedOperation = preparedLexical && native.modality === "text"
    ? selectExplicitMealOperation(offeredSelection, native) : null;
  const traceId = `web-material:${requestRef}`;
  const scope = Object.freeze({ ownerUserId, traceId,
    conversationRef: `${traceId}:standalone`, turnRef: `${traceId}:turn` });
  const operation = foodOperationEnvelopeSchema.omit({ contextSources: true }).parse({
    ...scope, schemaVersion: FOOD_OPERATION_ENVELOPE_SCHEMA_VERSION,
    idempotencyKey: traceId, effectiveTimeZone: timeZone,
    revisions: structuredClone(deps.revisions), mealOperation: selectedOperation,
  });
  const original = sourceTurnSchema.parse({ operation, occurredAtUtc: at,
    ...("text" in native ? { text: native.text } : {}),
    ...("audio" in native ? { audio: { sourceRef: `${traceId}:audio`, transcript: null, inline: native.audio } } : {}),
    ...("image" in native ? { image: { sourceRef: `${traceId}:image`, inline: native.image } } : {}),
  });
  const sha256 = digestOriginalMaterialTurn(original);
  const sameScope = (offered: MaterialContextScope) =>
    offered.ownerUserId === scope.ownerUserId && offered.traceId === scope.traceId &&
    offered.conversationRef === scope.conversationRef && offered.turnRef === scope.turnRef;
  const assertActive = () => {
    if (!isNativeWebDraftGrantActive(grant, ownerUserId)) throw new TypeError("Native Web draft authority lost");
  };
  const readContext = deps.contextReader.readSource.bind(deps.contextReader);
  let consumed = false, admitted = false;
  const contextReads = new Set<string>();
  const sourceReader = Object.freeze<AdmittedMaterialTurn["sourceReader"]>({
    async readOriginalTurn(offered) {
      if (consumed) return null;
      consumed = true;
      if (!sameScope(offered) || offered.admissionAtUtc !== at) return null;
      assertActive();
      admitted = true;
      return { original: structuredClone(original), sha256 };
    },
  });
  const contextReader = Object.freeze<MaterialContextReader>({
    async readSource(key, offered, now, turnAt) {
      assertActive();
      if (!admitted || !sameScope(offered) || now.toISOString() !== at || turnAt.toISOString() !== at ||
          contextReads.has(key)) return { entries: null };
      contextReads.add(key);
      // This is one standalone Web submission, not a durable conversation.
      // Never import WhatsApp or global previous-turn memory.
      if (key === "previousMessage") return { entries: [], nonApplicable: true };
      const result = await readContext(key, { ...scope }, new Date(receivedAtMs), new Date(receivedAtMs));
      assertActive();
      return result;
    },
  });
  let lexicalReadConsumed = false;
  let ownedLexical: Readonly<{ reader: LinguisticLexiconStore; digest: string }> | null = null;
  const matchesOriginalText = (proof: OriginalTextProof) => {
    if (!admitted || native.modality !== "text" || original.text === undefined ||
        !isNativeWebDraftGrantActive(grant, ownerUserId) ||
        (selectedOperation !== null && !exactMealOperation(proof.operation.mealOperation, selectedOperation))) return false;
    const { contextSources: _context, ...offered } = proof.operation;
    const checked = foodOperationEnvelopeSchema.omit({ contextSources: true }).safeParse(offered);
    return checked.success && JSON.stringify(checked.data) === JSON.stringify(operation) &&
      proof.originalDigest === sha256 && proof.sourceRef === materialSourceRef(original, "text") &&
      proof.rawText === original.text && proof.lexicalAtUtc === at;
  };
  // Only the captured adapter can load this snapshot, and only after the
  // original reader has been actually admitted once. No post-issuance binding.
  const loadTerminalMetricSnapshot = preparedLexical ? async (): Promise<NativeTextLexicalSnapshot> => {
    if (!admitted || lexicalReadConsumed || native.modality !== "text")
      throw new TypeError("Native Web lexical source admission");
    lexicalReadConsumed = true;
    assertActive();
    const entries = structuredClone(await preparedLexical.load({
      locale: DEFAULT_FOOD_LOCALE, ownerUserId, revision: operation.revisions.lexicon, now: new Date(at),
    }));
    assertActive();
    if (entries.length > 5000) throw new TypeError("Material lexical snapshot limit");
    // The private reader owns an additional clone; the caller receives only
    // a detached copy. Dates and entry objects cannot mutate the owned bytes.
    const reader = Object.freeze(createPinnedLinguisticReader(entries, {
      ownerUserId, revision: operation.revisions.lexicon, lexicalAtUtc: at,
    }));
    ownedLexical = Object.freeze({ reader, digest: createHash("sha256").update(JSON.stringify(entries)).digest("hex") });
    return Object.freeze({ reader, entries: structuredClone(entries) });
  } : undefined;
  assertActive();
  nativeReaders.set(sourceReader, Object.freeze({ grant, contextReader,
    admitsText: original.text !== undefined,
    admitsInlineAudio: original.audio?.inline !== undefined,
    admitsInlineImage: original.image?.inline !== undefined,
    matchesOriginalText,
    matchesClarificationOperation(proof: OriginalTextProof) {
      return selectedOperation !== null && matchesOriginalText(proof);
    },
    terminalMetricAdapter: preparedLexical?.adapter,
    loadTerminalMetricSnapshot,
    terminalMetricSnapshotDigest(proof: OriginalTextProof, lexicalReader: LinguisticLexiconStore) {
      return matchesOriginalText(proof) && ownedLexical && ownedLexical.reader === lexicalReader ? ownedLexical.digest : null;
    },
  }));
  return Object.freeze({ status: "admitted", original: structuredClone(original),
    authenticatedOwnerUserId: ownerUserId, sourceReader, contextReader,
    get now() { return new Date(receivedAtMs); } });
}
