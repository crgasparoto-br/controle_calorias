/** Inactive WhatsApp material admission. No public route, secret/config lookup,
 * V1 or media retrieval. Exact signed bytes are required before
 * repository reads, which establish current owner and persisted turn scope.
 * Supplies only the original-source and context ports; execution remains in
 * the canonical acquisition module. */
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { ensureCurrentVerifiedSourceAllowed, isCurrentVerifiedSourceScopeActive } from "../../_core/effectFenceContext";
import { createPinnedLinguisticReader, type GovernedLexiconEntry, type LinguisticLexiconStore } from "./linguisticComprehension";
import { inactiveClarificationSelectionSchema, type InactiveNativeWebClarificationSelection } from "./mealOperationSelection";
import type { IncomingMessage } from "node:http";
import { bindVerifiedSourceReader, consumeVerifiedSourceBinding, invalidateVerifiedInboundOrigin,
  verifySignedWhatsAppText, verifyCapturedWhatsAppText, verifiedReaderAdmitsOriginalText, type SignedTextIngressInput,
  type InactiveVerifiedHttpIngress, type SyntheticAudioAsset, type SyntheticImageAsset } from "../whatsapp/verifiedTextIngress";
import type { WhatsAppMaterialConnectionRepository } from "../../repositories/whatsappRepository";
import type { WhatsAppMaterialSourceRepository, WhatsAppVerifiedMaterialSourceRepository, WhatsAppConversationMessageRecord } from "../../repositories/whatsappConversationRepository";
import { digestOriginalMaterialTurn, materialSourceRef, type SourceTurn, type AdmittedMaterialTurn } from "./materialAcquisitionSource";
import { readMaterialContext, type MaterialContextReader } from "./materialAcquisitionContext";
import { decodeR6HeldSnapshot, isR6HeldEmptyContext, type R6HeldSnapshotBytes, type R6HeldSnapshotScope } from "./r6HeldSnapshot";
import { DEFAULT_FOOD_LOCALE, FOOD_CONTRACT_LIMITS, FOOD_OPERATION_ENVELOPE_SCHEMA_VERSION } from "./contracts";
import { foodOperationEnvelopeSchema, type FoodOperationEnvelope } from "./schemas";

type Policy = Pick<FoodOperationEnvelope, "effectiveTimeZone" | "revisions">;
type Dependencies = {
  contextReader: MaterialContextReader;
  now: Date;
  connections: WhatsAppMaterialConnectionRepository;
  messages: WhatsAppMaterialSourceRepository;
  /** Explicit inactive fixture configuration, never fetched from environment. */
  syntheticSigningKey: Uint8Array;
  expectedChannelId: string;
  policy: Policy;
};
type Input = SignedTextIngressInput;
type HttpInput = { ingress: InactiveVerifiedHttpIngress; request: IncomingMessage;
  /** Bounded local fixture bytes only, never a media downloader or URL. */
  syntheticAudio?: SyntheticAudioAsset; syntheticImage?: SyntheticImageAsset };
type NativeIngress = { mode: "direct"; input: Input } | { mode: "http"; input: HttpInput };
type Blocked = { status: "blocked"; reason: "invalid_ingress" | "media_authority_unavailable" | "connection_unavailable" |
    "turn_unavailable" | "turn_conflict" | "already_processed" | "claim_unavailable" | "claim_inflight" };
type Result = AdmittedMaterialTurn | Blocked;
type NativeLifecycle = Pick<typeof import("../whatsapp/messageLifecycle"),
  "beginVerifiedInboundMessage" | "claimVerifiedMessageForProcessingState" |
  "ensureVerifiedMessageProcessingOwnership" | "releaseVerifiedMessageForRetry">;
const fail = (reason: Blocked["reason"]): Blocked => ({ status: "blocked", reason });
function safeId(value: unknown, limit = 128): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= limit &&
    value.trim() === value && !/[\x00-\x1f\x7f]/u.test(value);
}
function positive(value: number) { return Number.isSafeInteger(value) && value > 0; }
function opaque(purpose: string, ...parts: unknown[]) {
  return "wa-material:" + createHash("sha256").update(JSON.stringify([purpose, ...parts])).digest("hex");
}
function textOnlyRow(row: WhatsAppConversationMessageRecord) {
  return row.direction === "inbound" && row.channel === "whatsapp" && row.contentType === "text" &&
    row.captionText === null && row.transcript === null && row.mediaStorageKey === null && row.mediaMimeType === null;
}
function retainedText(row: WhatsAppConversationMessageRecord, now: number) {
  return row.rawTextStored === true && safeId(row.privacyPolicyVersion, 32) && row.retentionExpiresAt instanceof Date &&
    row.retentionExpiresAt.getTime() > now && typeof row.text === "string" &&
    row.text.trim().length > 0 && row.text.length <= FOOD_CONTRACT_LIMITS.rawText;
}
function retainedSanitizedProjection(row: WhatsAppConversationMessageRecord, now: number) {
  return row.rawTextStored === false && row.text === null && safeId(row.privacyPolicyVersion, 32) &&
    row.retentionExpiresAt instanceof Date && row.retentionExpiresAt.getTime() > now &&
    typeof row.sanitizedText === "string" && row.sanitizedText.trim().length > 0;
}
function validAt(value: Date, at: number) {
  return value instanceof Date && value.getTime() <= at;
}
function exactTime(row: WhatsAppConversationMessageRecord, occurredAt: number) {
  return row.occurredAt instanceof Date && row.occurredAt.getTime() === occurredAt;
}
function admittedPrevious(row: WhatsAppConversationMessageRecord, current: WhatsAppConversationMessageRecord, now: number, connectionStart: number, persistenceStart: number, sanitizedProjection = false) {
  return row.userId === current.userId && row.conversationId === current.conversationId &&
    positive(row.id) && row.id < current.id && safeId(row.externalMessageId) && row.externalMessageId !== current.externalMessageId &&
    row.idempotencyKey === `whatsapp:inbound:${row.externalMessageId}` && textOnlyRow(row) && row.occurredAt instanceof Date &&
    row.occurredAt.getTime() >= connectionStart && row.occurredAt.getTime() < current.occurredAt.getTime() &&
    row.createdAt instanceof Date && row.createdAt.getTime() >= row.occurredAt.getTime() && row.createdAt.getTime() >= persistenceStart && row.createdAt.getTime() <= current.createdAt.getTime() &&
    (sanitizedProjection ? retainedSanitizedProjection(row, now) : retainedText(row, now));
}

async function verifyInactiveWhatsAppIngress(incoming: NativeIngress, deps: Dependencies) {
  // Pin policy and all trusted references before the signed verification awaits.
  const { effectiveTimeZone, revisions } = structuredClone(deps.policy);
  const findConnections = deps.connections.findMaterialActiveConnections.bind(deps.connections);
  const findOriginal = deps.messages.findMaterialSource.bind(deps.messages);
  const findPrevious = deps.messages.findMaterialPreviousMessages.bind(deps.messages);
  const readContext = deps.contextReader.readSource.bind(deps.contextReader);
  const verification = {
    now: new Date(deps.now.getTime()), expectedChannelId: deps.expectedChannelId, syntheticSigningKey: deps.syntheticSigningKey,
    maximumTextLength: FOOD_CONTRACT_LIMITS.rawText, findConnections,
  };
  const verified = incoming.mode === "direct" ? await verifySignedWhatsAppText(incoming.input, verification) :
    await verifyCapturedWhatsAppText(incoming.input.ingress, incoming.input.request, verification, incoming.input.syntheticAudio, incoming.input.syntheticImage);
  if (verified.status === "blocked") return verified;
  return { status: "verified" as const, snapshot: Object.freeze({ ...verified.snapshot,
    effectiveTimeZone, revisions, findConnections, findOriginal, findPrevious, readContext }) };
}
type VerifiedIngress = Extract<Awaited<ReturnType<typeof verifyInactiveWhatsAppIngress>>, { status: "verified" }>["snapshot"];
type ClaimedOrigin = {
  messageId: number; conversationId: number; ensure: () => Promise<unknown>;
  findOriginal: WhatsAppMaterialSourceRepository["findMaterialSource"];
  findPrevious: WhatsAppMaterialSourceRepository["findMaterialPreviousMessages"];
};

type ClarificationOrigin = Readonly<{ channelId: string; messageId: string; connectionId: number; conversationId: number }>;
export const NATIVE_R6_HELD_CAPTURE = Symbol("native-r6-held-capture");
export const NATIVE_R6_HELD_RESUME = Symbol("native-r6-held-resume");
type HeldSnapshotMode = typeof NATIVE_R6_HELD_CAPTURE | typeof NATIVE_R6_HELD_RESUME;
type ClarificationAuthority = Readonly<{
  origin: ClarificationOrigin;
  selection: InactiveNativeWebClarificationSelection;
  adapter: LinguisticLexiconStore;
  load: LinguisticLexiconStore["load"];
  heldSnapshotMode?: HeldSnapshotMode;
}>;
type ClarificationTextProof = Readonly<{
  originalDigest: string; operation: FoodOperationEnvelope;
  sourceRef: string; rawText: string; lexicalAtUtc: string;
}>;
type ClarificationBinding = Readonly<{
  contextReader: MaterialContextReader;
  adapter: LinguisticLexiconStore;
  loadSnapshot: () => Promise<Readonly<{ reader: LinguisticLexiconStore; entries: readonly GovernedLexiconEntry[] }>>;
  snapshotDigest: (proof: ClarificationTextProof, reader: LinguisticLexiconStore) => Promise<string | null>;
  heldSnapshotMode?: HeldSnapshotMode;
  heldSnapshotAuthority?: () => Promise<Readonly<{ scope: R6HeldSnapshotScope; currentAtUtc: string; originalDigest: string; lexicalDigest: string }>>;
}>;
const clarificationReaders = new WeakMap<object, ClarificationBinding>();
/** Read-only verifier of the actual selected signed source, never a mint. */
export function nativeWhatsAppClarificationBindingForReader(reader: object) {
  return clarificationReaders.get(reader) ?? null;
}

function admittedClarificationSelection(selection: InactiveNativeWebClarificationSelection,
  verified: VerifiedIngress, at: number) {
  const selected = Date.parse(selection.selectedAtUtc), expires = Date.parse(selection.expiresAtUtc);
  return verified.text !== null && !verified.audio && !verified.image &&
    selection.ownerUserId === verified.ownerUserId && selection.timeZone === verified.effectiveTimeZone &&
    selection.sourceTextSha256 === createHash("sha256").update(verified.text, "utf8").digest("hex") &&
    Number.isFinite(selected) && Number.isFinite(expires) &&
    new Date(selected).toISOString() === selection.selectedAtUtc && new Date(expires).toISOString() === selection.expiresAtUtc &&
    selected <= at && expires > at;
}

async function prepareVerifiedWhatsAppText(verified: VerifiedIngress, at: number, claim?: ClaimedOrigin,
  clarification?: ClarificationAuthority): Promise<Result> {
  const { currentAt, channel, messageId, phone, occurredAt, text, audio, image, active, ownerUserId, connectionId,
    effectiveTimeZone, revisions, findConnections, readContext } = verified;
  if (clarification && (!claim || clarification.origin.channelId !== channel ||
      clarification.origin.messageId !== messageId || clarification.origin.connectionId !== connectionId ||
      clarification.origin.conversationId !== claim.conversationId ||
      !admittedClarificationSelection(clarification.selection, verified, at)))
    return fail("turn_conflict");
  const findOriginal = claim?.findOriginal ?? verified.findOriginal;
  const findPrevious = claim?.findPrevious ?? verified.findPrevious;
  // The new lane holds the original only in the signed in-memory authority.
  // Its durable readback is a sanitized projection, never reconstructed raw.
  const mediaRow = (row: WhatsAppConversationMessageRecord) => Boolean((audio || image) && claim &&
    row.direction === "inbound" && row.channel === "whatsapp" && row.contentType === (audio ? "audio" : "image") &&
    row.mediaMimeType === (audio?.inline.mimeType ?? image?.inline.mimeType) && row.mediaStorageKey === null &&
    row.rawTextStored === false && row.text === null && row.sanitizedText === null &&
    row.transcript === null && row.sanitizedTranscript === null && row.captionText === null);
  const retained = audio || image ? (row: WhatsAppConversationMessageRecord, now: number) => mediaRow(row) &&
    safeId(row.privacyPolicyVersion, 32) && row.retentionExpiresAt instanceof Date && row.retentionExpiresAt.getTime() > now :
    claim ? retainedSanitizedProjection : retainedText;
  let record: Awaited<ReturnType<WhatsAppMaterialSourceRepository["findMaterialSource"]>>;
  try { record = structuredClone(await findOriginal({ ownerUserId, externalMessageId: messageId, phoneNumber: phone, at: new Date(at) })); }
  catch { return fail("turn_unavailable"); }
  if (!record || !record.message || !record.conversation) return fail("turn_unavailable");
  const { message: current, conversation } = record;
  if (claim && (claim.messageId !== current.id || claim.conversationId !== conversation.id)) return fail("turn_conflict");
  if (conversation.userId !== ownerUserId || conversation.phoneNumber !== phone ||
      conversation.status !== "active" || conversation.endedAt !== null ||
      conversation.whatsappConnectionId !== connectionId ||
      current.userId !== ownerUserId || !positive(conversation.id) || !positive(current.id) ||
      current.conversationId !== conversation.id || current.externalMessageId !== messageId ||
      current.idempotencyKey !== `whatsapp:inbound:${messageId}` ||
      !((audio || image) ? mediaRow(current) : textOnlyRow(current)) || !exactTime(current, occurredAt) || !validAt(current.createdAt, at) ||
      !validAt(conversation.startedAt, current.createdAt.getTime()) || !validAt(conversation.createdAt, current.createdAt.getTime()) ||
      !validAt(conversation.lastActivityAt, at) || current.createdAt.getTime() < occurredAt) return fail("turn_conflict");
  if (current.processedAt !== null) return fail("already_processed");
  if (!retained(current, at)) return fail("turn_unavailable");
  if (!audio && !image && (claim ? current.sanitizedText : current.text) !== text) return fail("turn_conflict");

  // Provider event time and persistence time are different clocks. A first
  // provider message can precede creation of the conversation row.
  const connectionStart = Math.max(active[0].createdAt.getTime(), active[0].updatedAt.getTime());
  const persistenceStart = Math.max(conversation.startedAt.getTime(), conversation.createdAt.getTime());
  // The prior read and final authority comparison belong to consumption, not
  // preparation: a prepared port may wait, and link/row state may change.
  let priorRows: WhatsAppConversationMessageRecord[] | null = null;
  let checkedAt = at;
  let consumed = false, sourceAdmitted = false;
  async function unchangedAuthority() {
    if (claim) await claim.ensure();
    const checkAt = currentAt();
    const repeatedRecord = structuredClone(await findOriginal({ ownerUserId, externalMessageId: messageId,
      phoneNumber: phone, at: new Date(checkAt) }));
    if (!repeatedRecord || JSON.stringify(repeatedRecord) !== JSON.stringify(record) ||
        !retained(repeatedRecord.message, checkAt)) return false;
    const repeatedActive = structuredClone(await findConnections(phone));
    if (claim) await claim.ensure();
    return repeatedActive !== null && JSON.stringify(repeatedActive) === JSON.stringify(active);
  }
  const conversationRef = opaque("conversation", ownerUserId, channel, conversation.id),
    turnRef = opaque("turn", ownerUserId, channel, conversation.id, current.id, messageId);
  const operation = foodOperationEnvelopeSchema.omit({ contextSources: true }).safeParse({
    schemaVersion: FOOD_OPERATION_ENVELOPE_SCHEMA_VERSION, ownerUserId, traceId: opaque("trace", ownerUserId, channel, conversation.id, current.id, messageId),
    idempotencyKey: opaque("idempotency", ownerUserId, channel, messageId),
    conversationRef, turnRef, effectiveTimeZone, revisions, mealOperation: clarification?.selection.operation ?? null,
  });
  if (!operation.success) return fail("turn_unavailable");
  const original: SourceTurn = { operation: operation.data, occurredAtUtc: new Date(occurredAt).toISOString(),
    ...(audio ? { audio: { ...audio, transcript: null } } : image ? {
      image: { sourceRef: image.sourceRef, inline: image.inline }, ...(image.caption === null ? {} : { text: image.caption }),
    } : { text: text! }) };
  const digest = digestOriginalMaterialTurn(original);
  const expectedScope = Object.freeze({ ownerUserId, conversationRef, turnRef, traceId: operation.data.traceId });
  const sameScope = (scope: typeof expectedScope) => scope.ownerUserId === expectedScope.ownerUserId &&
    scope.conversationRef === expectedScope.conversationRef && scope.turnRef === expectedScope.turnRef &&
    scope.traceId === expectedScope.traceId;
  const contextReads = new Set<string>();
  const contextReader = Object.freeze<MaterialContextReader>({
    async readSource(source, scope, readAt, turnAt) {
      if (!sourceAdmitted || !sameScope(scope) || readAt.getTime() !== at || turnAt.getTime() !== occurredAt ||
          contextReads.has(source)) return { entries: null };
      contextReads.add(source);
      if (claim) await claim.ensure();
      if (source !== "previousMessage") return readContext(source, { ...scope }, readAt, turnAt);
      const previous = priorRows;
      if (!Array.isArray(previous) || previous.length > 8) return { entries: null };
      const admitted = previous.filter(row => admittedPrevious(row, current, checkedAt, connectionStart, persistenceStart, Boolean(claim)));
      if (new Set(admitted.map(row => row.id)).size !== admitted.length ||
          new Set(admitted.map(row => row.externalMessageId)).size !== admitted.length) return { entries: null };
      return { entries: admitted.map(row => ({
        ownerUserId, conversationRef, turnRef: opaque("prior-turn", ownerUserId, channel, conversation.id, row.id),
        sourceRef: opaque(claim ? "prior-sanitized-projection" : "prior-source", ownerUserId, channel, conversation.id, row.id),
        occurredAt: row.occurredAt.getTime(), expiresAt: row.retentionExpiresAt!.getTime(),
        content: claim ? "[contexto sanitizado] " + row.sanitizedText! : row.text!,
      })) };
    },
  });
  const sourceReader = Object.freeze<AdmittedMaterialTurn["sourceReader"]>({
    async readOriginalTurn(scope) {
      if (consumed) return null;
      consumed = true; // one-shot, including rejected or concurrent invocations
      if (!sameScope(scope) || scope.admissionAtUtc !== new Date(at).toISOString()) return null;
      try {
        // Recheck before reading previous context, and again after the scoped
        // read, immediately before releasing source/reader authority. This is
        // an observable change check, not atomic revocation or durable claim.
        if (!await unchangedAuthority()) return null;
        checkedAt = currentAt();
        try {
          priorRows = structuredClone(await findPrevious({ ownerUserId, conversationId: conversation.id,
            beforeOccurredAt: new Date(occurredAt), beforeId: current.id, at: new Date(checkedAt),
            afterOccurredAt: new Date(connectionStart), afterCreatedAt: new Date(persistenceStart) }));
        } catch { priorRows = null; }
        if (!await unchangedAuthority()) { priorRows = null; return null; }
        checkedAt = currentAt();
        if (!retained(current, checkedAt)) { priorRows = null; return null; }
        sourceAdmitted = true;
        return { original: structuredClone(original), sha256: digest };
      } catch { priorRows = null; return null; }
    },
  });
  if (claim && !bindVerifiedSourceReader(verified.grant, sourceReader)) return fail("claim_unavailable");
  if (clarification) {
    // Even a retained reader with equal bytes cannot authorize lexical replay
    // after this exact persisted claim/signed grant has ended.
    let lexicalReadConsumed = false;
    let owned: Readonly<{ reader: LinguisticLexiconStore; digest: string }> | null = null;
    const assertLive = async () => {
      await ensureCurrentVerifiedSourceAllowed(verified.grant);
      if (!verifiedReaderAdmitsOriginalText(sourceReader, verified.grant) || !sourceAdmitted || !admittedClarificationSelection(clarification.selection, verified, currentAt()) ||
          !await unchangedAuthority()) throw new TypeError("Native WhatsApp clarification source unavailable");
      await ensureCurrentVerifiedSourceAllowed(verified.grant);
      if (!verifiedReaderAdmitsOriginalText(sourceReader, verified.grant) ||
          !admittedClarificationSelection(clarification.selection, verified, currentAt()))
        throw new TypeError("Native WhatsApp clarification selection expired");
    };
    clarificationReaders.set(sourceReader, Object.freeze({
      contextReader, adapter: clarification.adapter,
      ...(clarification.heldSnapshotMode ? {
        heldSnapshotMode: clarification.heldSnapshotMode,
        async heldSnapshotAuthority() {
          await assertLive();
          if (!owned || original.text === undefined || !current.retentionExpiresAt)
            throw new TypeError("Native R6 held snapshot authority unavailable");
          const selection = clarification.selection;
          const checkedAt = currentAt();
          if (current.retentionExpiresAt.getTime() <= checkedAt || Date.parse(selection.expiresAtUtc) <= checkedAt)
            throw new TypeError("Native R6 held snapshot authority expired");
          const currentAtUtc = new Date(checkedAt).toISOString();
          const scope: R6HeldSnapshotScope = { ownerUserId, connectionId, conversationId: conversation.id,
            messageRowId: current.id, channelId: channel, messageId, sourceTextSha256: selection.sourceTextSha256,
            scheduleRevision: selection.scheduleRevision, selectedAtUtc: selection.selectedAtUtc,
            selectedExpiresAtUtc: selection.expiresAtUtc, sourceExpiresAtUtc: current.retentionExpiresAt.toISOString() };
          return Object.freeze({ scope: Object.freeze(scope), currentAtUtc, originalDigest: digest, lexicalDigest: owned.digest });
        },
      } : {}),
      async loadSnapshot() {
        if (lexicalReadConsumed) throw new TypeError("Native WhatsApp lexical source already consumed");
        lexicalReadConsumed = true;
        await assertLive();
        const lexicalAtUtc = new Date(at).toISOString();
        const entries = structuredClone(await clarification.load({ locale: DEFAULT_FOOD_LOCALE,
          ownerUserId, revision: operation.data.revisions.lexicon, now: new Date(at) }));
        await assertLive();
        if (entries.length > 5000) throw new TypeError("Material lexical snapshot limit");
        const reader = Object.freeze(createPinnedLinguisticReader(entries,
          { ownerUserId, revision: operation.data.revisions.lexicon, lexicalAtUtc }));
        owned = Object.freeze({ reader, digest: createHash("sha256").update(JSON.stringify(entries)).digest("hex") });
        return Object.freeze({ reader, entries: structuredClone(entries) });
      },
      async snapshotDigest(proof: ClarificationTextProof, reader: LinguisticLexiconStore) {
        const { contextSources: _context, ...offered } = proof.operation;
        if (!owned || owned.reader !== reader || !sourceAdmitted || proof.originalDigest !== digest ||
            !isDeepStrictEqual(offered, operation.data) || original.text === undefined ||
            proof.rawText !== original.text || proof.sourceRef !== materialSourceRef(original, "text") ||
            proof.lexicalAtUtc !== new Date(at).toISOString()) return null;
        try { await assertLive(); } catch { return null; }
        return owned.digest;
      },
    }));
  }
  return Object.freeze({ status: "admitted", original: structuredClone(original), authenticatedOwnerUserId: ownerUserId,
    // Return a fresh Date; mutating a previously returned instance cannot
    // change this grant. Canonical execution must submit this pinned instant.
    get now() { return new Date(at); },
    contextReader, sourceReader,
  });
}

/** Read-only lane retained: no origin creation or claim occurs here. */
export async function prepareInactiveWhatsAppText(input: Input, deps: Dependencies): Promise<Result> {
  const verified = await verifyInactiveWhatsAppIngress({ mode: "direct", input }, deps);
  if (verified.status === "blocked") return verified;
  return prepareVerifiedWhatsAppText(verified.snapshot, verified.snapshot.at);
}

/** Inactive native lifecycle composition. A signed, verified event may
 * create its source row through the existing lifecycle, acquire the existing
 * persistent ownership fence and release the dry-run claim. The caller invokes
 * the canonical acquireMaterialTurn inside that scope; this module does not
 * create an executor, mark processed, persist meals or send replies.
 */
type LifecycleDependencies = Dependencies & { messages: WhatsAppMaterialSourceRepository & WhatsAppVerifiedMaterialSourceRepository };
export async function withInactiveVerifiedWhatsAppText<T>(
  input: Input, deps: LifecycleDependencies, lifecycle: NativeLifecycle,
  consume: (source: AdmittedMaterialTurn) => Promise<T>,
): Promise<Blocked | { status: "diagnostic"; result: T }> {
  return withVerifiedNativeIngress({ mode: "direct", input }, deps, lifecycle, consume);
}

/** Real isolated POST composition reuses the exact same native lifecycle.
 * Only the request-bound parser capture can enter; no caller message id. */
export async function withInactiveVerifiedWhatsAppPost<T>(
  input: HttpInput, deps: LifecycleDependencies, lifecycle: NativeLifecycle,
  consume: (source: AdmittedMaterialTurn) => Promise<T>,
): Promise<Blocked | { status: "diagnostic"; result: T }> {
  return withVerifiedNativeIngress({ mode: "http", input }, deps, lifecycle, consume);
}

/** Separate inactive signed POST composition. The trusted server binds the
 * exact adapter/load and detached operation selection before any verified grant
 * is issued; it cannot retrofit authority onto a live reader. */
export function createInactiveVerifiedWhatsAppClarificationPost<T>(
  deps: LifecycleDependencies, lifecycle: NativeLifecycle,
  lexicon: LinguisticLexiconStore, selection: InactiveNativeWebClarificationSelection, origin: ClarificationOrigin,
  consume: (source: AdmittedMaterialTurn) => Promise<T>,
) {
  return prepareClarificationPost(deps, lifecycle, lexicon, selection, origin, consume);
}

function prepareClarificationPost<T>(
  deps: LifecycleDependencies, lifecycle: NativeLifecycle,
  lexicon: LinguisticLexiconStore, selection: InactiveNativeWebClarificationSelection, origin: ClarificationOrigin,
  consume: (source: AdmittedMaterialTurn) => Promise<T>, heldSnapshotMode?: HeldSnapshotMode,
) {
  if (isCurrentVerifiedSourceScopeActive()) throw new TypeError("Native WhatsApp lexical preparation must precede verification");
  const checked = inactiveClarificationSelectionSchema.parse(selection);
  const pinnedOrigin = structuredClone(origin);
  if (!safeId(pinnedOrigin.channelId) || !safeId(pinnedOrigin.messageId) ||
      !positive(pinnedOrigin.connectionId) || !positive(pinnedOrigin.conversationId))
    throw new TypeError("Native WhatsApp clarification origin selection");
  let remaining: ClarificationAuthority | null = Object.freeze({
    selection: structuredClone(checked), origin: Object.freeze(pinnedOrigin), adapter: lexicon, load: lexicon.load.bind(lexicon),
    ...(heldSnapshotMode ? { heldSnapshotMode } : {}),
  });
  return (input: HttpInput): Promise<Blocked | { status: "diagnostic"; result: T }> => {
    const prepared = remaining;
    remaining = null;
    if (!prepared || isCurrentVerifiedSourceScopeActive()) return Promise.resolve(fail("claim_unavailable"));
    return withVerifiedNativeIngress({ mode: "http", input }, deps, lifecycle, consume, prepared);
  };
}

/** Internal capture only. The caller uses the actual canonical acquisition
 * wrapper; neither this composition nor the codec writes a snapshot. */
export function createInactiveVerifiedWhatsAppHeldCapturePost<T>(
  deps: LifecycleDependencies, lifecycle: NativeLifecycle, lexicon: LinguisticLexiconStore,
  selection: InactiveNativeWebClarificationSelection, origin: ClarificationOrigin,
  consume: (source: AdmittedMaterialTurn) => Promise<T>,
) {
  return prepareClarificationPost(deps, lifecycle, lexicon, selection, origin, consume, NATIVE_R6_HELD_CAPTURE);
}

/** Trusted pre-grant internal read port. No production implementation, no
 * arbitrary public JSON, no writer or claim of durable record authenticity.
 * The owner of this port must return only the exact immutable captured record. */
type HeldSnapshotReadPort = Readonly<{
  read(scope: Readonly<{ ownerUserId: number; operationKey: string; traceId: string }>): Promise<R6HeldSnapshotBytes | null>;
}>;

export function createInactiveVerifiedWhatsAppHeldResumePost(
  deps: LifecycleDependencies, lifecycle: NativeLifecycle, lexicon: LinguisticLexiconStore,
  selection: InactiveNativeWebClarificationSelection, origin: ClarificationOrigin, records: HeldSnapshotReadPort,
) {
  // Bind the trusted port before the native grant; it is not caller wire data.
  if (isCurrentVerifiedSourceScopeActive()) throw new TypeError("Native WhatsApp lexical preparation must precede verification");
  const read = records.read.bind(records);
  return prepareClarificationPost(deps, lifecycle, lexicon, selection, origin, async admitted => {
    const binding = nativeWhatsAppClarificationBindingForReader(admitted.sourceReader);
    const op = admitted.original.operation;
    if (binding?.heldSnapshotMode !== NATIVE_R6_HELD_RESUME || !binding.heldSnapshotAuthority ||
        op.conversationRef === null || op.turnRef === null || op.mealOperation === null ||
        admitted.original.text === undefined) throw new TypeError("Native R6 held resume authority");
    const scope = { ownerUserId: op.ownerUserId, traceId: op.traceId,
      conversationRef: op.conversationRef, turnRef: op.turnRef };
    const original = await admitted.sourceReader.readOriginalTurn({ ...scope, admissionAtUtc: admitted.now.toISOString() });
    const originalDigest = digestOriginalMaterialTurn(admitted.original);
    if (!original || original.sha256 !== originalDigest || !isDeepStrictEqual(original.original, admitted.original))
      throw new TypeError("Native R6 held resume source");
    const context = await readMaterialContext(admitted.contextReader, scope, admitted.now, new Date(admitted.original.occurredAtUtc));
    if (context.guidance.length || !isR6HeldEmptyContext(context.contextSources))
      throw new TypeError("Native R6 held resume context");
    const envelope = foodOperationEnvelopeSchema.parse({ ...op, contextSources: context.contextSources });
    // An authorization-only load from this new reader, never LCL/producer,
    // acquisition, resolver or external dispatch. A governed store refuses
    // revoked/changed revisions; a fixture only proves its own boundary.
    const owned = await binding.loadSnapshot();
    const proof = { originalDigest, operation: envelope, sourceRef: materialSourceRef(admitted.original, "text"),
      rawText: admitted.original.text, lexicalAtUtc: admitted.now.toISOString() };
    const currentDigest = await binding.snapshotDigest(proof, owned.reader);
    const authority = await binding.heldSnapshotAuthority();
    if (!currentDigest || currentDigest !== authority.lexicalDigest || authority.originalDigest !== originalDigest)
      throw new TypeError("Native R6 held resume lexical authority");
    const offered = await read(Object.freeze({ ownerUserId: op.ownerUserId, operationKey: op.idempotencyKey, traceId: op.traceId }));
    const record = decodeR6HeldSnapshot(offered);
    const lastDigest = await binding.snapshotDigest(proof, owned.reader);
    const current = await binding.heldSnapshotAuthority();
    const { selectedAtUtc: _oldSelected, selectedExpiresAtUtc: _oldExpiry, ...originalScope } = record.scope;
    const { selectedAtUtc: _newSelected, selectedExpiresAtUtc: _newExpiry, ...currentScope } = current.scope;
    // Fresh scope grants current access, not replacement of original facts.
    // A later selection cannot prolong the original expiry.
    const clock = Date.parse(current.currentAtUtc);
    if (!isDeepStrictEqual(originalScope, currentScope) ||
        !isDeepStrictEqual(authority.scope, current.scope) ||
        !isDeepStrictEqual(record.held.envelope, envelope) ||
        record.held.clarificationProposal.originalDigest !== originalDigest ||
        record.held.clarificationProposal.scalarProof.lexiconSnapshotDigest !== currentDigest ||
        record.held.sourceContext.sources[0].rawText !== admitted.original.text ||
        record.held.sourceContext.sources[0].sourceRef !== proof.sourceRef ||
        lastDigest !== currentDigest || current.lexicalDigest !== currentDigest || current.originalDigest !== originalDigest ||
        clock < Date.parse(record.held.clarificationProposal.scalarProof.lexicalAtUtc) ||
        clock >= Math.min(Date.parse(record.expiresAtUtc), Date.parse(current.scope.selectedExpiresAtUtc),
          Date.parse(current.scope.sourceExpiresAtUtc)))
      throw new TypeError("Native R6 held resume mismatch");
    // Detached canonical facts, including the original lexicalAt. No old
    // grant is restored, no question/receipt/effect or product pending.
    return record;
  }, NATIVE_R6_HELD_RESUME);
}

async function withVerifiedNativeIngress<T>(
  incoming: NativeIngress, deps: LifecycleDependencies, lifecycle: NativeLifecycle,
  consume: (source: AdmittedMaterialTurn) => Promise<T>,
  clarification?: ClarificationAuthority,
): Promise<Blocked | { status: "diagnostic"; result: T }> {
  const begin = lifecycle.beginVerifiedInboundMessage.bind(lifecycle);
  const claim = lifecycle.claimVerifiedMessageForProcessingState.bind(lifecycle);
  const ensure = lifecycle.ensureVerifiedMessageProcessingOwnership.bind(lifecycle);
  const release = lifecycle.releaseVerifiedMessageForRetry.bind(lifecycle);
  const verifiedRead = deps.messages.findVerifiedMaterialSource.bind(deps.messages);
  const verifiedPrevious = deps.messages.findVerifiedMaterialPreviousMessages.bind(deps.messages);
  const verified = await verifyInactiveWhatsAppIngress(incoming, deps);
  if (verified.status === "blocked") return verified;
  const source = verified.snapshot;
  try {
    if (clarification && (clarification.origin.channelId !== source.channel ||
        clarification.origin.messageId !== source.messageId || clarification.origin.connectionId !== source.connectionId ||
        !admittedClarificationSelection(clarification.selection, source, source.currentAt())))
      return fail("turn_conflict");
    let handle: Awaited<ReturnType<NativeLifecycle["beginVerifiedInboundMessage"]>>;
    try { handle = await begin(source.grant); }
    catch { return fail("turn_unavailable"); }
    if (!handle || !positive(handle.messageId) || !positive(handle.conversationId) || (source.audio || source.image) && !handle.wasNewInsert) return fail("turn_unavailable");
    let decision: Awaited<ReturnType<NativeLifecycle["claimVerifiedMessageForProcessingState"]>>;
    try { decision = await claim(handle, new Date(source.currentAt())); }
    catch { return fail("claim_unavailable"); }
    if (decision === "inflight") return fail("claim_inflight");
    if (decision === "processed") return fail("already_processed");
    if (decision !== "claimed" && decision !== "recovered") return fail("claim_unavailable");

    let outcome: Blocked | { status: "diagnostic"; result: T };
    const claimed: ClaimedOrigin = Object.freeze({
      messageId: handle.messageId, conversationId: handle.conversationId, ensure: () => ensure(handle),
      findOriginal: (query: Parameters<ClaimedOrigin["findOriginal"]>[0]) =>
        verifiedRead({ ...query, messageId: handle!.messageId, connectionId: source.connectionId,
          signedText: source.text, ...(source.audio ? { audioMimeType: source.audio.inline.mimeType } : {}),
          ...(source.image ? { imageMimeType: source.image.inline.mimeType } : {}), occurredAtMs: source.occurredAt }),
      findPrevious: (query: Parameters<ClaimedOrigin["findPrevious"]>[0]) =>
        verifiedPrevious({ ...query, connectionId: source.connectionId, phoneNumber: source.phone }),
    });
    try {
      await claimed.ensure();
      if (!consumeVerifiedSourceBinding(source.grant, { messageId: handle.messageId, conversationId: handle.conversationId,
        ownerUserId: source.ownerUserId, connectionId: source.connectionId })) throw new Error("verified-source-binding-unavailable");
      // The signed event clock is unchanged. The new source row was actually
      // persisted later, so use the current monotonic operation observation.
      const admission = await prepareVerifiedWhatsAppText(source, source.currentAt(), claimed, clarification);
      if (admission.status === "blocked") outcome = admission;
      else {
        const result = await consume(admission);
        await claimed.ensure();
        outcome = { status: "diagnostic", result };
      }
    } catch { outcome = fail("claim_unavailable"); }
    try {
      if (!await release(handle, new Date(source.currentAt()))) return fail("claim_unavailable");
    } catch { return fail("claim_unavailable"); }
    return outcome;
  } finally { invalidateVerifiedInboundOrigin(source.grant); }
}
