/** Inactive WhatsApp material admission. No public route, secret/config lookup,
 * V1 or media retrieval. Exact signed bytes are required before
 * repository reads, which establish current owner and persisted turn scope.
 * Supplies only the original-source and context ports; execution remains in
 * the canonical acquisition module. */
import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { bindVerifiedSourceReader, consumeVerifiedSourceBinding, invalidateVerifiedInboundOrigin,
  verifySignedWhatsAppText, verifyCapturedWhatsAppText, type SignedTextIngressInput,
  type InactiveVerifiedHttpIngress, type SyntheticAudioAsset, type SyntheticImageAsset } from "../whatsapp/verifiedTextIngress";
import type { WhatsAppMaterialConnectionRepository } from "../../repositories/whatsappRepository";
import type { WhatsAppMaterialSourceRepository, WhatsAppVerifiedMaterialSourceRepository, WhatsAppConversationMessageRecord } from "../../repositories/whatsappConversationRepository";
import { digestOriginalMaterialTurn, type AdmittedMaterialTurn } from "./materialAcquisitionSource";
import type { MaterialContextReader } from "./materialAcquisitionContext";
import { FOOD_CONTRACT_LIMITS, FOOD_OPERATION_ENVELOPE_SCHEMA_VERSION } from "./contracts";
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

async function prepareVerifiedWhatsAppText(verified: VerifiedIngress, at: number, claim?: ClaimedOrigin): Promise<Result> {
  const { currentAt, channel, messageId, phone, occurredAt, text, audio, image, active, ownerUserId, connectionId,
    effectiveTimeZone, revisions, findConnections, readContext } = verified;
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
    conversationRef, turnRef, effectiveTimeZone, revisions, mealOperation: null,
  });
  if (!operation.success) return fail("turn_unavailable");
  const original = { operation: operation.data, occurredAtUtc: new Date(occurredAt).toISOString(),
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

async function withVerifiedNativeIngress<T>(
  incoming: NativeIngress, deps: LifecycleDependencies, lifecycle: NativeLifecycle,
  consume: (source: AdmittedMaterialTurn) => Promise<T>,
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
      const admission = await prepareVerifiedWhatsAppText(source, source.currentAt(), claimed);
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
