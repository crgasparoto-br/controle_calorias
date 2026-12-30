/** Inactive WhatsApp textual admission. No public route, secret/config lookup,
 * V1, media retrieval or mutation. Exact signed bytes are required before
 * repository reads, which establish current owner and persisted turn scope.
 * Supplies only the original-source and context ports; execution remains in
 * the canonical acquisition module. */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { TextDecoder } from "node:util";
import { z } from "zod";
import { extractIndexedWhatsAppWebhookMessages } from "../whatsapp/webhookEnvelope";
import type { WhatsAppMaterialConnectionRepository } from "../../repositories/whatsappRepository";
import type { WhatsAppMaterialSourceRepository, WhatsAppConversationMessageRecord } from "../../repositories/whatsappConversationRepository";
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
type Input = { rawBody: Uint8Array; signature: string | null; messageId: string };
type Result = AdmittedMaterialTurn |
  { status: "blocked"; reason: "invalid_ingress" | "media_authority_unavailable" | "connection_unavailable" |
    "turn_unavailable" | "turn_conflict" | "already_processed" };
// Deliberately narrow text-only wire shape: undeclared media, quote/context,
// interactive operations or format changes may not be silently dropped.
const plainTextMessage = z.strictObject({
  id: z.string(), from: z.string(), timestamp: z.string(), type: z.literal("text"),
  text: z.strictObject({ body: z.string() }),
});
const fail = (reason: Extract<Result, { status: "blocked" }>["reason"]): Result => ({ status: "blocked", reason });
function safeId(value: unknown, limit = 128): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= limit &&
    value.trim() === value && !/[\x00-\x1f\x7f]/u.test(value);
}
function positive(value: number) { return Number.isSafeInteger(value) && value > 0; }
function opaque(purpose: string, ...parts: unknown[]) {
  return "wa-material:" + createHash("sha256").update(JSON.stringify([purpose, ...parts])).digest("hex");
}
function verifiedPayload(raw: Uint8Array, signature: string | null, key: Uint8Array) {
  if (!(raw instanceof Uint8Array) || raw.byteLength < 1 || raw.byteLength > 1_000_000 ||
    !(key instanceof Uint8Array) || key.byteLength < 32 || key.byteLength > 128 ||
    typeof signature !== "string" || !/^sha256=[a-f0-9]{64}$/u.test(signature)) return null;
  const bytes = Buffer.from(raw), signingKey = Buffer.from(key);
  const digest = createHmac("sha256", signingKey).update(bytes).digest();
  if (!timingSafeEqual(digest, Buffer.from(signature.slice(7), "hex"))) return null;
  try {
    // Snapshot verified bytes; reject invalid UTF-8 (including a BOM).
    const decoded = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return JSON.parse(decoded) as unknown;
  } catch { return null; }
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
function validAt(value: Date, at: number) {
  return value instanceof Date && value.getTime() <= at;
}
function exactTime(row: WhatsAppConversationMessageRecord, occurredAt: number) {
  return row.occurredAt instanceof Date && row.occurredAt.getTime() === occurredAt;
}
function admittedPrevious(row: WhatsAppConversationMessageRecord, current: WhatsAppConversationMessageRecord, now: number, connectionStart: number, persistenceStart: number) {
  return row.userId === current.userId && row.conversationId === current.conversationId &&
    positive(row.id) && row.id < current.id && safeId(row.externalMessageId) && row.externalMessageId !== current.externalMessageId &&
    row.idempotencyKey === `whatsapp:inbound:${row.externalMessageId}` && textOnlyRow(row) && row.occurredAt instanceof Date &&
    row.occurredAt.getTime() >= connectionStart && row.occurredAt.getTime() < current.occurredAt.getTime() &&
    row.createdAt instanceof Date && row.createdAt.getTime() >= row.occurredAt.getTime() && row.createdAt.getTime() >= persistenceStart && row.createdAt.getTime() <= current.createdAt.getTime() && retainedText(row, now);
}

export async function prepareInactiveWhatsAppText(input: Input, deps: Dependencies): Promise<Result> {
  const at = deps.now.getTime();
  const monotonicNow = performance.now.bind(performance);
  const preparedAt = monotonicNow();
  const currentAt = () => at + Math.max(0, Math.floor(monotonicNow() - preparedAt));
  const channel = deps.expectedChannelId, messageId = input.messageId;
  const payload = verifiedPayload(input.rawBody, input.signature, deps.syntheticSigningKey);
  if (!payload || !safeId(channel) || !safeId(messageId) || !Number.isFinite(at)) return fail("invalid_ingress");
  const envelope = payload as { object?: unknown; entry?: Array<{ changes?: Array<{ field?: unknown; value?: { messages?: unknown[] } }> }> };
  if (envelope.object !== "whatsapp_business_account" || !Array.isArray(envelope.entry)) return fail("invalid_ingress");
  const indexed = extractIndexedWhatsAppWebhookMessages(payload);
  const selected = indexed.filter(item => item.message.id === messageId);
  // Duplicate provider ids anywhere in the actual hierarchy are ambiguous.
  if (selected.length !== 1) return fail("invalid_ingress");
  const message = selected[0].message;
  const change = envelope.entry[message.entryIndex]?.changes?.[message.changeIndex];
  if (change?.field !== "messages")
    return fail("invalid_ingress");
  if (message.channelPhoneNumberId !== channel || typeof message.from !== "string" ||
      !/^[1-9][0-9]{9,15}$/u.test(message.from) ||
      typeof message.timestamp !== "string" || !/^[1-9][0-9]{9}$/u.test(message.timestamp))
    return fail("invalid_ingress");
  const phone = message.from, occurredAt = Number(message.timestamp) * 1000;
  if (occurredAt > at) return fail("invalid_ingress");
  const rawMessage = change.value?.messages?.[message.messageIndex];
  const parsed = plainTextMessage.safeParse(rawMessage);
  if (!parsed.success) return fail("media_authority_unavailable");
  const text = parsed.data.text.body;
  if (typeof text !== "string" || !text.trim() || text.length > FOOD_CONTRACT_LIMITS.rawText ||
      Buffer.from(text, "utf8").toString("utf8") !== text)
    return fail("invalid_ingress");

  // Pin all operation policy and read functions before crossing awaits.
  const { effectiveTimeZone, revisions } = structuredClone(deps.policy);
  const findConnections = deps.connections.findMaterialActiveConnections.bind(deps.connections);
  const findOriginal = deps.messages.findMaterialSource.bind(deps.messages);
  const findPrevious = deps.messages.findMaterialPreviousMessages.bind(deps.messages);
  const readContext = deps.contextReader.readSource.bind(deps.contextReader);
  let active: Awaited<ReturnType<WhatsAppMaterialConnectionRepository["findMaterialActiveConnections"]>>;
  try { active = structuredClone(await findConnections(phone)); }
  catch { return fail("connection_unavailable"); }
  // Legacy phone normalization may produce aliases but cannot establish
  // independent ownership. Require one active, exact registered number.
  if (!active || active.length !== 1 || !active[0] || active[0].phoneNumber !== phone ||
      active[0].status !== "active" || !positive(active[0].userId) || !positive(active[0].id) ||
      !validAt(active[0].createdAt, occurredAt) || !validAt(active[0].updatedAt, occurredAt))
    return fail("connection_unavailable");
  const ownerUserId = active[0].userId, connectionId = active[0].id;
  let record: Awaited<ReturnType<WhatsAppMaterialSourceRepository["findMaterialSource"]>>;
  try { record = structuredClone(await findOriginal({ ownerUserId, externalMessageId: messageId, phoneNumber: phone, at: new Date(at) })); }
  catch { return fail("turn_unavailable"); }
  if (!record || !record.message || !record.conversation) return fail("turn_unavailable");
  const { message: current, conversation } = record;
  if (conversation.userId !== ownerUserId || conversation.phoneNumber !== phone ||
      conversation.status !== "active" || conversation.endedAt !== null ||
      conversation.whatsappConnectionId !== connectionId ||
      current.userId !== ownerUserId || !positive(conversation.id) || !positive(current.id) ||
      current.conversationId !== conversation.id || current.externalMessageId !== messageId ||
      current.idempotencyKey !== `whatsapp:inbound:${messageId}` ||
      !textOnlyRow(current) || !exactTime(current, occurredAt) || !validAt(current.createdAt, at) ||
      !validAt(conversation.startedAt, current.createdAt.getTime()) || !validAt(conversation.createdAt, current.createdAt.getTime()) ||
      !validAt(conversation.lastActivityAt, at) || current.createdAt.getTime() < occurredAt) return fail("turn_conflict");
  if (current.processedAt !== null) return fail("already_processed");
  if (!retainedText(current, at)) return fail("turn_unavailable");
  if (current.text !== text) return fail("turn_conflict");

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
    const checkAt = currentAt();
    const repeatedRecord = structuredClone(await findOriginal({ ownerUserId, externalMessageId: messageId,
      phoneNumber: phone, at: new Date(checkAt) }));
    if (!repeatedRecord || JSON.stringify(repeatedRecord) !== JSON.stringify(record) ||
        !retainedText(repeatedRecord.message, checkAt)) return false;
    const repeatedActive = structuredClone(await findConnections(phone));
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
  const original = { operation: operation.data, occurredAtUtc: new Date(occurredAt).toISOString(), text };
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
      if (source !== "previousMessage") return readContext(source, { ...scope }, readAt, turnAt);
      const previous = priorRows;
      if (!Array.isArray(previous) || previous.length > 8) return { entries: null };
      const admitted = previous.filter(row => admittedPrevious(row, current, checkedAt, connectionStart, persistenceStart));
      if (new Set(admitted.map(row => row.id)).size !== admitted.length ||
          new Set(admitted.map(row => row.externalMessageId)).size !== admitted.length) return { entries: null };
      return { entries: admitted.map(row => ({
        ownerUserId, conversationRef, turnRef: opaque("prior-turn", ownerUserId, channel, conversation.id, row.id),
        sourceRef: opaque("prior-source", ownerUserId, channel, conversation.id, row.id),
        occurredAt: row.occurredAt.getTime(), expiresAt: row.retentionExpiresAt!.getTime(),
        content: row.text!,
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
        if (!retainedText(current, checkedAt)) { priorRows = null; return null; }
        sourceAdmitted = true;
        return { original: structuredClone(original), sha256: digest };
      } catch { priorRows = null; return null; }
    },
  });
  return Object.freeze({ status: "admitted", original: structuredClone(original), authenticatedOwnerUserId: ownerUserId,
    // Return a fresh Date; mutating a previously returned instance cannot
    // change this grant. Canonical execution must submit this pinned instant.
    get now() { return new Date(at); },
    contextReader, sourceReader,
  });
}
