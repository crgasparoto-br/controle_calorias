/** Read-only, one-shot native Web source admission. Canonical R5
 * materialAcquisition owns all execution; no upload, draft, history inference,
 * user-supplied identity or alternate resolver. */
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { isValidIanaTimeZone } from "../../../shared/timeZone";
import { readNativeWebDraftGrant, isNativeWebDraftGrantActive, isNativeWebDraftScopeActive,
  type NativeWebDraftGrant } from "../meals/processDraftHandler";
import { DEFAULT_FOOD_LOCALE, FOOD_OPERATION_ENVELOPE_SCHEMA_VERSION } from "./contracts";
import { foodOperationEnvelopeSchema, type FoodOperationEnvelope } from "./schemas";
import { inactiveClarificationSelectionSchema, type InactiveNativeWebClarificationSelection } from "./mealOperationSelection";
import { digestOriginalMaterialTurn, materialSourceRef, sourceTurnSchema, type AdmittedMaterialTurn } from "./materialAcquisitionSource";
import type { MaterialContextReader, MaterialContextScope } from "./materialAcquisitionContext";
import { createPinnedLinguisticReader, NEUTRAL_LITERAL_METRIC_TEXT, GOVERNED_TERMINAL_METRIC_TEXT_V2, type GovernedLexiconEntry, type LinguisticLexiconStore } from "./linguisticComprehension";
export type { InactiveNativeWebClarificationSelection } from "./mealOperationSelection";

type OriginalTextProof = Readonly<{
  originalDigest: string; operation: FoodOperationEnvelope;
  sourceRef: string; rawText: string; lexicalAtUtc: string;
}>;
type PreparedTextLexicalAuthority = Readonly<{
  adapter: LinguisticLexiconStore; load: LinguisticLexiconStore["load"];
  neutralLiteralMetric?: typeof NEUTRAL_LITERAL_METRIC_TEXT;
  governedTerminalMetricTextV2?: typeof GOVERNED_TERMINAL_METRIC_TEXT_V2;
}>;
function exactInstant(value: string): number | null {
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : null;
}
/** Admission is a source/clock check, not a choice of a destination.
 * The explicit structured operation was already validated by its core
 * schema before this native grant existed. */
function verifiesPreparedSelectionSource(selection: InactiveNativeWebClarificationSelection,
  native: Readonly<{ ownerUserId: number; receivedAtMs: number; timeZone: string; text: string }>): boolean {
  if (selection.ownerUserId !== native.ownerUserId ||
      selection.timeZone !== native.timeZone || !isValidIanaTimeZone(native.timeZone) ||
      native.timeZone !== native.timeZone.trim() ||
      selection.sourceTextSha256 !== createHash("sha256").update(native.text, "utf8").digest("hex")) return false;
  const selectedAt = exactInstant(selection.selectedAtUtc), expiresAt = exactInstant(selection.expiresAtUtc);
  return selectedAt !== null && expiresAt !== null && Number.isFinite(native.receivedAtMs) &&
    selectedAt <= native.receivedAtMs && expiresAt > native.receivedAtMs;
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
  neutralLiteralMetric?: typeof NEUTRAL_LITERAL_METRIC_TEXT;
  governedTerminalMetricTextV2?: typeof GOVERNED_TERMINAL_METRIC_TEXT_V2;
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

type OrdinaryNativeWebR6Preparation = NativeWebDependencies & {
  lexicon: LinguisticLexiconStore;
  clarificationSelection?: InactiveNativeWebClarificationSelection;
  neutralLiteralMetric?: never;
  governedTerminalMetricTextV2?: never;
};
type NeutralNativeWebR6Preparation = Omit<OrdinaryNativeWebR6Preparation, "clarificationSelection" | "neutralLiteralMetric"> & {
  neutralLiteralMetric: typeof NEUTRAL_LITERAL_METRIC_TEXT;
  clarificationSelection?: never;
};
type GovernedTerminalV2NativeWebR6Preparation = Omit<OrdinaryNativeWebR6Preparation, "clarificationSelection" | "governedTerminalMetricTextV2"> & {
  governedTerminalMetricTextV2: typeof GOVERNED_TERMINAL_METRIC_TEXT_V2;
  clarificationSelection?: never;
};
/** Internal inactive server-composition preparation. Capture the actual
 * governed adapter and read function before a native grant exists; a holder
 * of an active live grant cannot register an arbitrary substitute here. */
export function createInactiveNativeWebR6TextPreparation(deps: OrdinaryNativeWebR6Preparation | NeutralNativeWebR6Preparation | GovernedTerminalV2NativeWebR6Preparation) {
  if (isNativeWebDraftScopeActive()) throw new TypeError("Native Web lexical composition must precede source admission");
  const adapter = deps.lexicon;
  const neutralLiteralMetric = deps.neutralLiteralMetric;
  if (neutralLiteralMetric !== undefined &&
      (neutralLiteralMetric !== NEUTRAL_LITERAL_METRIC_TEXT || deps.clarificationSelection !== undefined))
    throw new TypeError("Native Web neutral literal composition conflict");
  const governedTerminalMetricTextV2 = deps.governedTerminalMetricTextV2;
  if (governedTerminalMetricTextV2 !== undefined &&
      (governedTerminalMetricTextV2 !== GOVERNED_TERMINAL_METRIC_TEXT_V2 ||
        neutralLiteralMetric !== undefined || deps.clarificationSelection !== undefined))
    throw new TypeError("Native Web governed terminal v2 composition conflict");
  const authority: PreparedTextLexicalAuthority = Object.freeze({ adapter, load: adapter.load.bind(adapter),
    neutralLiteralMetric, ...(governedTerminalMetricTextV2 ? { governedTerminalMetricTextV2 } : {}) });
  const captured = Object.freeze({ revisions: structuredClone(deps.revisions), contextReader: deps.contextReader });
  // Parse and detach at trusted construction, before the handler sees a grant.
  const checkedSelection = inactiveClarificationSelectionSchema.safeParse(deps.clarificationSelection);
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
  const selectedOperation = preparedLexical && native.modality === "text" && offeredSelection &&
    verifiesPreparedSelectionSource(offeredSelection, native) ? offeredSelection.operation : null;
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
        !isNativeWebDraftGrantActive(grant, ownerUserId)) return false;
    const { contextSources: _context, ...offered } = proof.operation;
    // The pinned operation is already canonical. No normalization of offered
    // evidence may turn inexact source authority into an exact original.
    return isDeepStrictEqual(offered, operation) &&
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
    neutralLiteralMetric: preparedLexical?.neutralLiteralMetric,
    ...(preparedLexical?.governedTerminalMetricTextV2 ? { governedTerminalMetricTextV2: preparedLexical.governedTerminalMetricTextV2 } : {}),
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
