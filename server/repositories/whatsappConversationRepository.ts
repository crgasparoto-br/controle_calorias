import crypto from "node:crypto";
import { and, asc, desc, eq, gt, gte, isNotNull, isNull, lt, or } from "drizzle-orm";
import {
  whatsappConversationMessages,
  whatsappConversations,
  whatsappConnections,
  whatsappConversationSummaries,
  whatsappMessageDomainLinks,
} from "../../drizzle/schema";
import { AI_LEARNING_PRIVACY_POLICY_VERSION, sanitizeSampleForLearning, buildAiLearningPrivacyRecord } from "../modules/aiLearningPrivacy";
import { isConversationActive } from "../modules/whatsapp/conversationPolicy";
import { bindVerifiedInboundOrigin, consumeVerifiedInboundOrigin, invalidateVerifiedInboundOrigin, type VerifiedInboundOriginGrant } from "../modules/whatsapp/verifiedTextIngress";

type DbProvider = () => Promise<any | null>;
type PersistenceWarningHandler = (scope: string, error: unknown) => void;

const DUPLICATE_ENTRY_ERROR_CODE = "ER_DUP_ENTRY";

export type WhatsAppConversationRecord = typeof whatsappConversations.$inferSelect;
export type WhatsAppConversationMessageRecord = typeof whatsappConversationMessages.$inferSelect;
export type WhatsAppMessageDomainLinkRecord = typeof whatsappMessageDomainLinks.$inferSelect;
export type WhatsAppConversationSummaryRecord = typeof whatsappConversationSummaries.$inferSelect;

export type InsertConversationSummaryInput = {
  userId: number;
  conversationId: number;
  summaryText: string;
  fromMessageId: number;
  toMessageId: number;
  promptVersion: string;
  algorithmVersion: string;
};

export type AppendMessageInput = {
  conversationId: number;
  userId: number;
  direction: "inbound" | "outbound";
  externalMessageId?: string | null;
  contentType: "text" | "image" | "audio" | "multimodal" | "system";
  text?: string | null;
  transcript?: string | null;
  captionText?: string | null;
  mediaStorageKey?: string | null;
  mediaMimeType?: string | null;
  respondsToMessageId?: number | null;
  occurredAt: Date;
  processedAt?: Date | null;
  /** Corresponde ao allowRawContentStorage de messageHistory.ts: permite manter texto bruto quando a política de privacidade autoriza. */
  allowRawContentStorage?: boolean;
};

export type DomainLinkInput = {
  mealId?: number;
  mealItemId?: number;
  waterLogId?: number;
  weightEntryId?: number;
  exerciseId?: number;
};

export type AppendMessageResult = {
  message: WhatsAppConversationMessageRecord;
  /** false quando a mensagem já existia (reentrega do mesmo externalMessageId) — issue #767. */
  wasNewInsert: boolean;
};

export type WhatsAppConversationRepository = {
  createOrGetActiveConversation(
    userId: number,
    whatsappConnectionId: number | null,
    phoneNumber: string,
    now?: Date,
  ): Promise<WhatsAppConversationRecord | null>;
  appendMessage(input: AppendMessageInput): Promise<AppendMessageResult | null>;
  findByIdempotencyKey(idempotencyKey: string): Promise<WhatsAppConversationMessageRecord | null>;
  linkResponse(inboundMessageId: number, outboundMessageId: number): Promise<void>;
  linkDomainRecord(messageId: number, link: DomainLinkInput): Promise<void>;
  removeDomainLinksForMessage?(messageId: number): Promise<void>;
  findRecentMessages(conversationId: number, limit?: number): Promise<WhatsAppConversationMessageRecord[]>;
  findRecentMessagesByUser(userId: number, limit?: number): Promise<WhatsAppConversationMessageRecord[]>;
  /** Paginação por cursor para histórico volumoso (issue #767) — ordem cronológica decrescente. */
  findMessagesBefore(
    conversationId: number,
    beforeOccurredAt: Date,
    beforeId: number,
    limit?: number,
  ): Promise<WhatsAppConversationMessageRecord[]>;
  findDomainLinksForMessage(messageId: number): Promise<WhatsAppMessageDomainLinkRecord[]>;
  markProcessed(messageId: number, processedAt?: Date): Promise<void>;
  insertConversationSummary(input: InsertConversationSummaryInput): Promise<void>;
  findLatestConversationSummary(conversationId: number): Promise<WhatsAppConversationSummaryRecord | null>;
  /** Retenção (issue #767): zera texto/transcript bruto cujo retentionExpiresAt já passou. Retorna quantas linhas foram afetadas. */
  purgeExpiredRawText(now?: Date): Promise<number>;
  /** Retenção: zera texto/transcript sanitizado de mensagens mais antigas que `operationalDays`. */
  purgeExpiredSanitizedText(operationalDays: number, now?: Date): Promise<number>;
  /** Retenção: apaga a linha inteira quando bruto e sanitizado já estão nulos e `auditDays` já passaram (nunca toca refeições/água/peso). */
  purgeExpiredAuditRows(auditDays: number, now?: Date): Promise<number>;
};

/** Read-only source boundary for inactive material acquisition. Exact provider
 *  message and owner are required; conversation scope is derived from the
 *  persisted row, never from a client conversation hint. */
export type WhatsAppMaterialSourceRepository = {
  findMaterialSource(input: { ownerUserId: number; externalMessageId: string; phoneNumber: string; at: Date }):
    Promise<{ message: WhatsAppConversationMessageRecord; conversation: WhatsAppConversationRecord } | null>;
  findMaterialPreviousMessages(input: { ownerUserId: number; conversationId: number; beforeOccurredAt: Date; beforeId: number; at: Date; afterOccurredAt: Date; afterCreatedAt: Date }):
    Promise<WhatsAppConversationMessageRecord[] | null>;
};

/** Native opt-in persistence for an already verified textual ingress.
 * Epoch values are immutable; the adapter must authenticate raw input before
 * requesting this operation. The repository independently checks its binding.
 */
export type VerifiedWhatsAppInboundOrigin = Readonly<{
  userId: number; connectionId: number; phoneNumber: string; externalMessageId: string;
  text: string | null; audioMimeType?: string; imageMimeType?: string; occurredAtMs: number; observedAtMs: number;
  connectionCreatedAtMs: number; connectionUpdatedAtMs: number;
}>;
/** Retained, policy-sanitized projection readback for the verified lifecycle
 * lane only. This is not a source of original raw bytes. */
export type WhatsAppVerifiedMaterialSourceRepository = {
  findVerifiedMaterialSource(input: { ownerUserId: number; connectionId: number; messageId: number;
    externalMessageId: string; phoneNumber: string; at: Date; signedText: string | null; audioMimeType?: string; imageMimeType?: string; occurredAtMs: number }):
      Promise<{ message: WhatsAppConversationMessageRecord; conversation: WhatsAppConversationRecord } | null>;
  findVerifiedMaterialPreviousMessages(input: { ownerUserId: number; connectionId: number; phoneNumber: string;
    conversationId: number; beforeOccurredAt: Date; beforeId: number; at: Date; afterOccurredAt: Date; afterCreatedAt: Date }):
      Promise<WhatsAppConversationMessageRecord[] | null>;
};

export type WhatsAppVerifiedOriginRepository = {
  beginVerifiedInboundMessage(grant: VerifiedInboundOriginGrant): Promise<AppendMessageResult | null>;
};

function buildIdempotencyKey(input: AppendMessageInput): string {
  const channel = "whatsapp";
  if (input.externalMessageId) {
    return `${channel}:${input.direction}:${input.externalMessageId}`;
  }
  if (input.direction === "outbound" && input.respondsToMessageId) {
    return `${channel}:outbound:${input.conversationId}:response:${input.respondsToMessageId}`;
  }
  return `${channel}:${input.direction}:${input.conversationId}:${input.respondsToMessageId ?? "root"}:${crypto.randomUUID()}`;
}

function isDuplicateEntryError(error: unknown): boolean {
  let current: unknown = error;
  const visited = new Set<unknown>();

  while (current && typeof current === "object" && !visited.has(current)) {
    visited.add(current);
    const candidate = current as { code?: unknown; errno?: unknown; cause?: unknown };
    if (candidate.code === DUPLICATE_ENTRY_ERROR_CODE || candidate.errno === 1062) {
      return true;
    }
    current = candidate.cause;
  }

  return false;
}

function getMysqlAffectedRows(result: unknown) {
  const candidate = Array.isArray(result) ? result[0] : result;
  const affectedRows = Number((candidate as { affectedRows?: number })?.affectedRows ?? 0);
  return Number.isFinite(affectedRows) ? affectedRows : 0;
}

function getMysqlInsertId(result: unknown) {
  const candidate = Array.isArray(result) ? result[0] : result;
  const insertId = Number((candidate as { insertId?: number })?.insertId ?? 0);
  return Number.isFinite(insertId) ? insertId : 0;
}

function buildTextFields(input: Pick<AppendMessageInput, "text" | "transcript" | "allowRawContentStorage">, occurredAtIso: string) {
  const rawText = input.text ?? null;
  const rawTranscript = input.transcript ?? null;

  const sanitizeField = (value: string | null, kind: "raw_message" | "transcript") => {
    if (!value) return { rawStored: false, raw: null as string | null, sanitized: null as string | null, privacyPolicyVersion: null as string | null, retentionExpiresAt: null as string | null };

    const sample = sanitizeSampleForLearning({
      kind,
      purpose: "operation",
      text: value,
      origin: "whatsapp-conversation-repository",
      createdAt: occurredAtIso,
    });
    const rawStored = Boolean(input.allowRawContentStorage && sample.metadata.rawTextAllowed && !sample.metadata.anonymizationRequired);

    return {
      rawStored,
      raw: rawStored ? value : null,
      sanitized: sample.text,
      privacyPolicyVersion: sample.metadata.policyVersion,
      retentionExpiresAt: sample.metadata.expiresAt,
    };
  };

  const textResult = sanitizeField(rawText, "raw_message");
  const transcriptResult = sanitizeField(rawTranscript, "transcript");

  return {
    rawTextStored: textResult.rawStored || transcriptResult.rawStored,
    text: textResult.raw,
    sanitizedText: textResult.sanitized,
    transcript: transcriptResult.raw,
    sanitizedTranscript: transcriptResult.sanitized,
    privacyPolicyVersion: textResult.privacyPolicyVersion ?? transcriptResult.privacyPolicyVersion,
    retentionExpiresAt: textResult.retentionExpiresAt ?? transcriptResult.retentionExpiresAt,
  };
}

async function touchConversation(db: any, existing: WhatsAppConversationRecord, now: Date): Promise<WhatsAppConversationRecord> {
  // CAS (issue #767): evita que duas requisições concorrentes do mesmo usuário
  // corrompam lastActivityAt/version com um UPDATE cego. Uma corrida perdida aqui
  // não é um erro — a outra requisição já tocou lastActivityAt, o que é suficiente.
  const result = await db
    .update(whatsappConversations)
    .set({ lastActivityAt: now, version: existing.version + 1 })
    .where(and(eq(whatsappConversations.id, existing.id), eq(whatsappConversations.version, existing.version)));
  if (getMysqlAffectedRows(result) === 0) {
    const [reread] = await db
      .select()
      .from(whatsappConversations)
      .where(eq(whatsappConversations.id, existing.id))
      .limit(1);
    return reread ?? { ...existing, lastActivityAt: now };
  }
  return { ...existing, lastActivityAt: now, version: existing.version + 1 };
}

async function createConversation(db: any, userId: number, whatsappConnectionId: number | null, phoneNumber: string, now: Date): Promise<WhatsAppConversationRecord | null> {
  const inserted = await db.insert(whatsappConversations).values({
    userId,
    whatsappConnectionId,
    phoneNumber,
    status: "active",
    startedAt: now,
    lastActivityAt: now,
    version: 0,
  });
  const insertedId = getMysqlInsertId(inserted);

  const [created] = await db
    .select()
    .from(whatsappConversations)
    .where(eq(whatsappConversations.id, insertedId))
    .limit(1);

  return created ?? null;
}

async function appendMessageToDb(db: any, input: AppendMessageInput, idempotencyKey: string, textFields: ReturnType<typeof buildTextFields>): Promise<AppendMessageResult | null> {
  const inserted = await db.insert(whatsappConversationMessages).values({
    conversationId: input.conversationId,
    userId: input.userId,
    direction: input.direction,
    channel: "whatsapp",
    externalMessageId: input.externalMessageId ?? null,
    idempotencyKey,
    contentType: input.contentType,
    rawTextStored: textFields.rawTextStored,
    text: textFields.text,
    sanitizedText: textFields.sanitizedText,
    transcript: textFields.transcript,
    sanitizedTranscript: textFields.sanitizedTranscript,
    mediaStorageKey: input.mediaStorageKey ?? null,
    mediaMimeType: input.mediaMimeType ?? null,
    captionText: input.captionText ?? null,
    privacyPolicyVersion: textFields.privacyPolicyVersion,
    retentionExpiresAt: textFields.retentionExpiresAt ? new Date(textFields.retentionExpiresAt) : null,
    respondsToMessageId: input.respondsToMessageId ?? null,
    occurredAt: input.occurredAt,
    processedAt: input.processedAt ?? null,
  });
  const insertedId = getMysqlInsertId(inserted);

  const [created] = await db
    .select()
    .from(whatsappConversationMessages)
    .where(eq(whatsappConversationMessages.id, insertedId))
    .limit(1);

  return created ? { message: created, wasNewInsert: true } : null;
}

function positive(value: number) { return Number.isSafeInteger(value) && value > 0; }
function originToken(value: string, limit: number) {
  return typeof value === "string" && value.length > 0 && value.length <= limit &&
    value.trim() === value && !/[\u0000-\u001f\u007f]/u.test(value);
}
function originValid(origin: VerifiedWhatsAppInboundOrigin) {
  return positive(origin.userId) && positive(origin.connectionId) && originToken(origin.externalMessageId, 128) &&
    typeof origin.phoneNumber === "string" && /^[1-9][0-9]{9,15}$/u.test(origin.phoneNumber) &&
    ((origin.audioMimeType || origin.imageMimeType) ? origin.text === null && !(origin.audioMimeType && origin.imageMimeType) : typeof origin.text === "string" && origin.text.trim().length > 0 &&
      Buffer.from(origin.text, "utf8").toString("utf8") === origin.text) &&
    positive(origin.occurredAtMs) && positive(origin.observedAtMs) &&
    positive(origin.connectionCreatedAtMs) && positive(origin.connectionUpdatedAtMs) &&
    origin.connectionCreatedAtMs <= origin.occurredAtMs && origin.connectionUpdatedAtMs <= origin.occurredAtMs &&
    origin.occurredAtMs <= origin.observedAtMs;
}
function verifiedConversationScope(row: WhatsAppConversationRecord, origin: VerifiedWhatsAppInboundOrigin) {
  return row.userId === origin.userId && row.whatsappConnectionId === origin.connectionId &&
    row.phoneNumber === origin.phoneNumber && row.status === "active" && row.endedAt === null;
}
/** The approved media-reference privacy policy provides expiry for the
 * metadata-only lane. Raw bytes, descriptor id/hash, transcript and storage
 * key are never durable. This is not a recoverable media projection. */
function verifiedProjection(text: string | null, audioMimeType: string | undefined, occurredAtMs: number, at: number) {
  const createdAt = new Date(occurredAtMs).toISOString();
  const projection = buildTextFields({ text, allowRawContentStorage: true }, createdAt);
  if (audioMimeType) {
    if (text !== null) return null;
    const policy = buildAiLearningPrivacyRecord({ kind: "media_reference", purpose: "operation",
      origin: "whatsapp-conversation-repository", createdAt });
    projection.privacyPolicyVersion = policy.policyVersion;
    projection.retentionExpiresAt = policy.expiresAt;
  }
  return !projection.rawTextStored && projection.text === null && projection.transcript === null &&
    projection.sanitizedText === text && projection.privacyPolicyVersion &&
    projection.retentionExpiresAt && Date.parse(projection.retentionExpiresAt) > at ?
    { ...projection, privacyPolicyVersion: projection.privacyPolicyVersion, retentionExpiresAt: projection.retentionExpiresAt } : null;
}
function verifiedTextReadback(row: WhatsAppConversationMessageRecord, origin: VerifiedWhatsAppInboundOrigin, conversationId: number, projection: ReturnType<typeof buildTextFields>) {
  return row.userId === origin.userId && row.conversationId === conversationId &&
    row.direction === "inbound" && row.contentType === (origin.audioMimeType ? "audio" : origin.imageMimeType ? "image" : "text") && row.channel === "whatsapp" &&
    row.externalMessageId === origin.externalMessageId &&
    row.idempotencyKey === `whatsapp:inbound:${origin.externalMessageId}` &&
    row.rawTextStored === false && row.text === null && row.sanitizedText === origin.text &&
    row.privacyPolicyVersion === projection.privacyPolicyVersion &&
    row.captionText === null && row.transcript === null && row.mediaStorageKey === null &&
    row.mediaMimeType === (origin.audioMimeType ?? origin.imageMimeType ?? null) && (!(origin.audioMimeType || origin.imageMimeType) || row.sanitizedTranscript === null) &&
    row.processedAt === null && row.occurredAt instanceof Date && row.occurredAt.getTime() === origin.occurredAtMs &&
    row.createdAt instanceof Date && row.createdAt.getTime() >= origin.occurredAtMs &&
    row.retentionExpiresAt instanceof Date && row.retentionExpiresAt.getTime() === Date.parse(projection.retentionExpiresAt!) &&
    row.retentionExpiresAt.getTime() > origin.observedAtMs;
}
function verifiedPersistenceTimes(message: WhatsAppConversationMessageRecord, conversation: WhatsAppConversationRecord) {
  return message.createdAt instanceof Date && conversation.startedAt instanceof Date && conversation.createdAt instanceof Date &&
    conversation.startedAt.getTime() <= message.createdAt.getTime() && conversation.createdAt.getTime() <= message.createdAt.getTime();
}
function requireVerified<T>(value: T | null | undefined, predicate: (item: T) => boolean): T {
  if (!value || !predicate(value)) throw new Error("verified-origin-conflict");
  return value;
}

async function lockVerifiedConnection(tx: any, origin: VerifiedWhatsAppInboundOrigin, phones: string[]) {
  const rows = await tx.select().from(whatsappConnections).where(and(
    eq(whatsappConnections.status, "active"),
    or(...phones.map(phone => eq(whatsappConnections.phoneNumber, phone))),
  )).orderBy(asc(whatsappConnections.id)).limit(2).for("update");
  if (rows.length !== 1) throw new Error("verified-origin-connection");
  const connection = rows[0];
  if (connection.id !== origin.connectionId || connection.userId !== origin.userId ||
      connection.phoneNumber !== origin.phoneNumber || connection.status !== "active" ||
      connection.createdAt?.getTime() !== origin.connectionCreatedAtMs ||
      connection.updatedAt?.getTime() !== origin.connectionUpdatedAtMs)
    throw new Error("verified-origin-connection");
}

async function readVerifiedConversation(tx: any, conversationId: number, origin: VerifiedWhatsAppInboundOrigin) {
  const [row] = await tx.select().from(whatsappConversations).where(and(
    eq(whatsappConversations.id, conversationId), eq(whatsappConversations.userId, origin.userId),
    eq(whatsappConversations.whatsappConnectionId, origin.connectionId),
    eq(whatsappConversations.phoneNumber, origin.phoneNumber),
  )).limit(1).for("update");
  return requireVerified<WhatsAppConversationRecord>(row, item => verifiedConversationScope(item, origin));
}

async function readVerifiedDuplicate(tx: any, origin: VerifiedWhatsAppInboundOrigin, key: string, projection: ReturnType<typeof buildTextFields>): Promise<AppendMessageResult | null> {
  // Read only identity metadata until ownership is checked. A foreign message
  // with this globally unique provider id must never expose its text.
  const rows = await tx.select({ id: whatsappConversationMessages.id, userId: whatsappConversationMessages.userId,
    conversationId: whatsappConversationMessages.conversationId, externalMessageId: whatsappConversationMessages.externalMessageId })
    .from(whatsappConversationMessages).where(eq(whatsappConversationMessages.idempotencyKey, key))
    .limit(2).for("update");
  if (!rows.length) return null;
  // There is no durable signed media descriptor/digest. Even a same-owner
  // duplicate cannot rebind this fresh in-memory audio authority.
  if (origin.audioMimeType || origin.imageMimeType) throw new Error("verified-origin-duplicate-conflict");
  if (rows.length !== 1 || rows[0].userId !== origin.userId || rows[0].externalMessageId !== origin.externalMessageId)
    throw new Error("verified-origin-duplicate-conflict");
  const identity = rows[0];
  const conversation = await readVerifiedConversation(tx, identity.conversationId, origin);
  if (!isConversationActive(conversation, new Date(origin.observedAtMs))) throw new Error("verified-origin-duplicate-expired");
  const links = await tx.select({ id: whatsappMessageDomainLinks.id }).from(whatsappMessageDomainLinks)
    .where(eq(whatsappMessageDomainLinks.messageId, identity.id)).limit(1).for("update");
  const responses = await tx.select({ id: whatsappConversationMessages.id }).from(whatsappConversationMessages)
    .where(and(eq(whatsappConversationMessages.conversationId, conversation.id),
      eq(whatsappConversationMessages.respondsToMessageId, identity.id),
      eq(whatsappConversationMessages.direction, "outbound"))).limit(1).for("update");
  if (links.length || responses.length) throw new Error("verified-origin-duplicate-effects");
  const [message] = await tx.select().from(whatsappConversationMessages).where(and(
    eq(whatsappConversationMessages.id, identity.id), eq(whatsappConversationMessages.userId, origin.userId),
    eq(whatsappConversationMessages.conversationId, conversation.id),
  )).limit(1).for("update");
  return { message: requireVerified<WhatsAppConversationMessageRecord>(message,
    row => verifiedTextReadback(row, origin, conversation.id, projection) && verifiedPersistenceTimes(row, conversation)), wasNewInsert: false };
}

async function verifiedActiveConversation(tx: any, origin: VerifiedWhatsAppInboundOrigin) {
  const now = new Date(origin.observedAtMs);
  // The existing conversation columns are TIMESTAMP(0). Drizzle sends
  // fractional seconds and TiDB may round explicit values into the future,
  // while DB-generated createdAt uses whole seconds. Quantize only these
  // persistence writes downward; retain the authoritative millisecond clock
  // for every validity/TTL check. The legacy writer is unchanged.
  const storedAt = new Date(Math.floor(origin.observedAtMs / 1000) * 1000);
  const rows = await tx.select().from(whatsappConversations).where(and(
    eq(whatsappConversations.userId, origin.userId),
    eq(whatsappConversations.whatsappConnectionId, origin.connectionId),
    eq(whatsappConversations.phoneNumber, origin.phoneNumber),
    eq(whatsappConversations.status, "active"),
  )).orderBy(desc(whatsappConversations.id)).limit(2).for("update");
  if (rows.length > 1) throw new Error("verified-origin-ambiguous-conversation");
  const existing = rows[0] as WhatsAppConversationRecord | undefined;
  if (existing && isConversationActive(existing, now)) {
    if (!verifiedConversationScope(existing, origin) || existing.lastActivityAt.getTime() > now.getTime())
      throw new Error("verified-origin-conversation");
    await touchConversation(tx, existing, storedAt);
    return readVerifiedConversation(tx, existing.id, origin);
  }
  if (existing) {
    const result = await tx.update(whatsappConversations).set({ status: "expired", endedAt: storedAt, version: existing.version + 1 })
      .where(and(eq(whatsappConversations.id, existing.id), eq(whatsappConversations.version, existing.version)));
    if (getMysqlAffectedRows(result) !== 1) throw new Error("verified-origin-conversation");
  }
  const created = requireVerified(await createConversation(tx, origin.userId, origin.connectionId, origin.phoneNumber, storedAt),
    item => verifiedConversationScope(item, origin));
  return readVerifiedConversation(tx, created.id, origin);
}

async function persistVerifiedOrigin(tx: any, origin: VerifiedWhatsAppInboundOrigin, phones: string[], projection: ReturnType<typeof buildTextFields>): Promise<AppendMessageResult> {
  await lockVerifiedConnection(tx, origin, phones);
  const key = `whatsapp:inbound:${origin.externalMessageId}`;
  const duplicate = await readVerifiedDuplicate(tx, origin, key, projection);
  if (duplicate) return duplicate;
  const conversation = await verifiedActiveConversation(tx, origin);
  const input: AppendMessageInput = {
    conversationId: conversation.id, userId: origin.userId, direction: "inbound", externalMessageId: origin.externalMessageId,
    contentType: origin.audioMimeType ? "audio" : origin.imageMimeType ? "image" : "text", text: origin.text,
    mediaMimeType: origin.audioMimeType ?? origin.imageMimeType ?? null, occurredAt: new Date(origin.occurredAtMs), allowRawContentStorage: true,
  };
  // Native append shares the existing insert and readback. A duplicate-key
  // conflict here throws and rolls back this transaction, no legacy fallback.
  return requireVerified(await appendMessageToDb(tx, input, buildIdempotencyKey(input), projection),
    result => result.wasNewInsert && verifiedTextReadback(result.message, origin, conversation.id, projection) &&
      verifiedPersistenceTimes(result.message, conversation));
}

export function createDrizzleWhatsAppConversationRepository(deps: {
  getDb: DbProvider;
  onWarning: PersistenceWarningHandler;
  /** Canonical phone lookup policy provided only by the trusted composition. */
  phoneVariants?: (phone: string) => string[];
}): WhatsAppConversationRepository & WhatsAppMaterialSourceRepository & WhatsAppVerifiedOriginRepository & WhatsAppVerifiedMaterialSourceRepository {
  const phoneVariants = deps.phoneVariants;
  return {
    async beginVerifiedInboundMessage(grant) {
      // Consumption belongs at the write boundary: neither a shaped
      // plaintext object nor a previously consumed grant can reach SQL.
      const origin = consumeVerifiedInboundOrigin(grant);
      if (!origin) return null;
      let bound = false;
      try {
        if (!phoneVariants || !originValid(origin)) return null;
        const phones = [...phoneVariants(origin.phoneNumber)];
        if (!phones.length || phones.length > 2 || !phones.includes(origin.phoneNumber)) return null;
        // The existing operational privacy policy must NOT be bypassed.
        // Only a signed text whose official sanitized projection is
        // byte-identical is eligible. Equality is not proof of anonymization.
        // Raw text/transcript stay null on disk.
        const projection = verifiedProjection(origin.text, origin.audioMimeType ?? origin.imageMimeType, origin.occurredAtMs, origin.observedAtMs);
        if (!projection) return null;
        const db = await deps.getDb();
        if (!db || typeof db.transaction !== "function") return null;
        const persisted = await db.transaction((tx: any) => persistVerifiedOrigin(tx, origin, phones, projection));
        bound = bindVerifiedInboundOrigin(grant, persisted);
        return bound ? persisted : null;
      } catch {
        // Never log source text, sender or SQL parameters.
        return null;
      } finally {
        if (!bound) invalidateVerifiedInboundOrigin(grant);
      }
    },

    async findVerifiedMaterialSource({ ownerUserId, connectionId, messageId, externalMessageId, phoneNumber, at, signedText, audioMimeType, imageMimeType, occurredAtMs }) {
      const db = await deps.getDb();
      if (!db) return null;
      try {
        const projection = verifiedProjection(signedText, audioMimeType ?? imageMimeType, occurredAtMs, at.getTime());
        if (!projection) return null;
        const rows = await db.select().from(whatsappConversationMessages).where(and(
          eq(whatsappConversationMessages.id, messageId),
          eq(whatsappConversationMessages.userId, ownerUserId),
          eq(whatsappConversationMessages.direction, "inbound"),
          eq(whatsappConversationMessages.contentType, audioMimeType ? "audio" : imageMimeType ? "image" : "text"),
          eq(whatsappConversationMessages.externalMessageId, externalMessageId),
          eq(whatsappConversationMessages.idempotencyKey, `whatsapp:inbound:${externalMessageId}`),
          eq(whatsappConversationMessages.rawTextStored, false),
          isNull(whatsappConversationMessages.text), (audioMimeType || imageMimeType) ? isNull(whatsappConversationMessages.sanitizedText) :
            isNotNull(whatsappConversationMessages.sanitizedText),
          gt(whatsappConversationMessages.retentionExpiresAt, at),
        )).limit(2);
        if (rows.length !== 1) return null;
        const message = rows[0] as WhatsAppConversationMessageRecord;
        if (message.sanitizedText !== signedText || message.mediaMimeType !== (audioMimeType ?? imageMimeType ?? null) ||
            (audioMimeType || imageMimeType) && (message.captionText !== null || message.transcript !== null ||
              message.sanitizedTranscript !== null || message.mediaStorageKey !== null) ||
            message.privacyPolicyVersion !== projection.privacyPolicyVersion ||
            message.retentionExpiresAt?.getTime() !== Date.parse(projection.retentionExpiresAt) ||
            message.occurredAt?.getTime() !== occurredAtMs) return null;
        const conversations = await db.select().from(whatsappConversations).where(and(
          eq(whatsappConversations.id, message.conversationId),
          eq(whatsappConversations.userId, ownerUserId),
          eq(whatsappConversations.whatsappConnectionId, connectionId),
          eq(whatsappConversations.phoneNumber, phoneNumber),
        )).limit(2);
        return conversations.length === 1 ? { message, conversation: conversations[0] } : null;
      } catch { return null; }
    },

    async findVerifiedMaterialPreviousMessages({ ownerUserId, connectionId, phoneNumber, conversationId, beforeOccurredAt, beforeId, at, afterOccurredAt, afterCreatedAt }) {
      const db = await deps.getDb();
      if (!db) return null;
      try {
        const conversations = await db.select({ id: whatsappConversations.id }).from(whatsappConversations).where(and(
          eq(whatsappConversations.id, conversationId), eq(whatsappConversations.userId, ownerUserId),
          eq(whatsappConversations.whatsappConnectionId, connectionId), eq(whatsappConversations.phoneNumber, phoneNumber),
        )).limit(2);
        if (conversations.length !== 1) return null;
        return await db.select().from(whatsappConversationMessages).where(and(
          eq(whatsappConversationMessages.userId, ownerUserId),
          eq(whatsappConversationMessages.conversationId, conversationId),
          eq(whatsappConversationMessages.direction, "inbound"), eq(whatsappConversationMessages.contentType, "text"),
          eq(whatsappConversationMessages.rawTextStored, false),
          isNull(whatsappConversationMessages.text), isNotNull(whatsappConversationMessages.sanitizedText),
          eq(whatsappConversationMessages.privacyPolicyVersion, AI_LEARNING_PRIVACY_POLICY_VERSION),
          gt(whatsappConversationMessages.retentionExpiresAt, at),
          lt(whatsappConversationMessages.occurredAt, beforeOccurredAt), lt(whatsappConversationMessages.id, beforeId),
          gte(whatsappConversationMessages.occurredAt, afterOccurredAt), gte(whatsappConversationMessages.createdAt, afterCreatedAt),
        )).orderBy(desc(whatsappConversationMessages.occurredAt), desc(whatsappConversationMessages.id)).limit(8);
      } catch { return null; }
    },

    async findMaterialSource({ ownerUserId, externalMessageId, phoneNumber, at }) {
      const db = await deps.getDb();
      if (!db) return null;
      try {
        const rows = await db.select().from(whatsappConversationMessages).where(and(
          eq(whatsappConversationMessages.userId, ownerUserId),
          eq(whatsappConversationMessages.direction, "inbound"),
          eq(whatsappConversationMessages.contentType, "text"),
          eq(whatsappConversationMessages.externalMessageId, externalMessageId),
          eq(whatsappConversationMessages.idempotencyKey, `whatsapp:inbound:${externalMessageId}`),
          eq(whatsappConversationMessages.rawTextStored, true),
          isNotNull(whatsappConversationMessages.text),
          gt(whatsappConversationMessages.retentionExpiresAt, at),
        )).limit(2);
        if (rows.length !== 1) return null;
        const message = rows[0];
        const conversations = await db.select().from(whatsappConversations).where(and(
          eq(whatsappConversations.id, message.conversationId),
          eq(whatsappConversations.userId, ownerUserId),
          eq(whatsappConversations.phoneNumber, phoneNumber),
        )).limit(2);
        return conversations.length === 1 ? { message, conversation: conversations[0] } : null;
      } catch {
        // Do not log source, telephone, or SQL parameters from this read.
        return null;
      }
    },

    async findMaterialPreviousMessages({ ownerUserId, conversationId, beforeOccurredAt, beforeId, at, afterOccurredAt, afterCreatedAt }) {
      const db = await deps.getDb();
      if (!db) return null;
      try {
        return await db.select().from(whatsappConversationMessages).where(and(
          eq(whatsappConversationMessages.userId, ownerUserId),
          eq(whatsappConversationMessages.conversationId, conversationId),
          eq(whatsappConversationMessages.direction, "inbound"),
          eq(whatsappConversationMessages.contentType, "text"),
          eq(whatsappConversationMessages.rawTextStored, true),
          isNotNull(whatsappConversationMessages.text),
          gt(whatsappConversationMessages.retentionExpiresAt, at),
          lt(whatsappConversationMessages.occurredAt, beforeOccurredAt),
          lt(whatsappConversationMessages.id, beforeId),
          gte(whatsappConversationMessages.occurredAt, afterOccurredAt),
          gte(whatsappConversationMessages.createdAt, afterCreatedAt),
        )).orderBy(desc(whatsappConversationMessages.occurredAt), desc(whatsappConversationMessages.id)).limit(8);
      } catch { return null; }
    },

    async createOrGetActiveConversation(userId, whatsappConnectionId, phoneNumber, now = new Date()) {
      const db = await deps.getDb();
      if (!db) return null;

      try {
        const [existing] = await db
          .select()
          .from(whatsappConversations)
          .where(eq(whatsappConversations.userId, userId))
          .orderBy(desc(whatsappConversations.id))
          .limit(1);

        if (existing && isConversationActive(existing, now)) {
          return await touchConversation(db, existing, now);
        }

        if (existing && existing.status === "active") {
          await db
            .update(whatsappConversations)
            .set({ status: "expired", endedAt: now, version: existing.version + 1 })
            .where(and(eq(whatsappConversations.id, existing.id), eq(whatsappConversations.version, existing.version)));
        }

        return await createConversation(db, userId, whatsappConnectionId, phoneNumber, now);
      } catch (error) {
        deps.onWarning("WhatsApp conversation create/get skipped", error);
        return null;
      }
    },

    async appendMessage(input) {
      const db = await deps.getDb();
      if (!db) return null;

      const occurredAtIso = input.occurredAt.toISOString();
      const idempotencyKey = buildIdempotencyKey(input);
      const textFields = buildTextFields(input, occurredAtIso);

      try {
        return await appendMessageToDb(db, input, idempotencyKey, textFields);
      } catch (error) {
        if (isDuplicateEntryError(error)) {
          const existing = await this.findByIdempotencyKey(idempotencyKey);
          if (existing) return { message: existing, wasNewInsert: false };
        }
        deps.onWarning("WhatsApp conversation message append skipped", error);
        return null;
      }
    },

    async findByIdempotencyKey(idempotencyKey) {
      const db = await deps.getDb();
      if (!db) return null;

      try {
        const [row] = await db
          .select()
          .from(whatsappConversationMessages)
          .where(eq(whatsappConversationMessages.idempotencyKey, idempotencyKey))
          .limit(1);
        return row ?? null;
      } catch (error) {
        deps.onWarning("WhatsApp conversation message lookup by idempotency key skipped", error);
        return null;
      }
    },

    async linkResponse(inboundMessageId, outboundMessageId) {
      const db = await deps.getDb();
      if (!db) return;

      try {
        await db
          .update(whatsappConversationMessages)
          .set({ respondsToMessageId: inboundMessageId })
          .where(eq(whatsappConversationMessages.id, outboundMessageId));
      } catch (error) {
        deps.onWarning("WhatsApp conversation message response link skipped", error);
      }
    },

    async linkDomainRecord(messageId, link) {
      const db = await deps.getDb();
      if (!db) return;

      try {
        await db.insert(whatsappMessageDomainLinks).values({
          messageId,
          mealId: link.mealId ?? null,
          mealItemId: link.mealItemId ?? null,
          waterLogId: link.waterLogId ?? null,
          weightEntryId: link.weightEntryId ?? null,
          exerciseId: link.exerciseId ?? null,
        });
      } catch (error) {
        deps.onWarning("WhatsApp conversation domain link skipped", error);
      }
    },

    async removeDomainLinksForMessage(messageId) {
      const db = await deps.getDb();
      if (!db) return;

      try {
        await db
          .delete(whatsappMessageDomainLinks)
          .where(eq(whatsappMessageDomainLinks.messageId, messageId));
      } catch (error) {
        deps.onWarning("WhatsApp conversation domain link cleanup skipped", error);
      }
    },

    async findRecentMessages(conversationId, limit = 20) {
      const db = await deps.getDb();
      if (!db) return [];

      try {
        const rows = await db
          .select()
          .from(whatsappConversationMessages)
          .where(eq(whatsappConversationMessages.conversationId, conversationId))
          .orderBy(desc(whatsappConversationMessages.occurredAt), desc(whatsappConversationMessages.id))
          .limit(limit);
        return [...rows].reverse();
      } catch (error) {
        deps.onWarning("WhatsApp conversation recent messages read skipped", error);
        return [];
      }
    },

    async findRecentMessagesByUser(userId, limit = 20) {
      const db = await deps.getDb();
      if (!db) return [];

      try {
        const rows = await db
          .select()
          .from(whatsappConversationMessages)
          .where(eq(whatsappConversationMessages.userId, userId))
          .orderBy(desc(whatsappConversationMessages.occurredAt), desc(whatsappConversationMessages.id))
          .limit(limit);
        return [...rows].reverse();
      } catch (error) {
        deps.onWarning("WhatsApp conversation recent messages by user read skipped", error);
        return [];
      }
    },

    async findMessagesBefore(conversationId, beforeOccurredAt, beforeId, limit = 20) {
      const db = await deps.getDb();
      if (!db) return [];

      try {
        const rows = await db
          .select()
          .from(whatsappConversationMessages)
          .where(and(
            eq(whatsappConversationMessages.conversationId, conversationId),
            or(
              lt(whatsappConversationMessages.occurredAt, beforeOccurredAt),
              and(eq(whatsappConversationMessages.occurredAt, beforeOccurredAt), lt(whatsappConversationMessages.id, beforeId)),
            ),
          ))
          .orderBy(desc(whatsappConversationMessages.occurredAt), desc(whatsappConversationMessages.id))
          .limit(limit);
        return [...rows].reverse();
      } catch (error) {
        deps.onWarning("WhatsApp conversation cursor page read skipped", error);
        return [];
      }
    },

    async findDomainLinksForMessage(messageId) {
      const db = await deps.getDb();
      if (!db) return [];

      try {
        return await db
          .select()
          .from(whatsappMessageDomainLinks)
          .where(eq(whatsappMessageDomainLinks.messageId, messageId))
          .orderBy(asc(whatsappMessageDomainLinks.id));
      } catch (error) {
        deps.onWarning("WhatsApp conversation domain link read skipped", error);
        return [];
      }
    },

    async markProcessed(messageId, processedAt = new Date()) {
      const db = await deps.getDb();
      if (!db) return;

      try {
        await db
          .update(whatsappConversationMessages)
          .set({ processedAt })
          .where(eq(whatsappConversationMessages.id, messageId));
      } catch (error) {
        deps.onWarning("WhatsApp conversation message mark-processed skipped", error);
      }
    },

    async insertConversationSummary(input) {
      const db = await deps.getDb();
      if (!db) return;

      try {
        // Fast-path (issue #767): se outra chamada já resumiu uma faixa mais avançada desta
        // conversa, esta é redundante — evita trabalho, mas não é a garantia de correção
        // (essa vem da restrição de unicidade abaixo, não deste check-then-act).
        const [latest] = await db
          .select()
          .from(whatsappConversationSummaries)
          .where(eq(whatsappConversationSummaries.conversationId, input.conversationId))
          .orderBy(desc(whatsappConversationSummaries.id))
          .limit(1);
        if (latest && latest.toMessageId !== null && latest.toMessageId >= input.toMessageId) {
          return;
        }

        try {
          await db.insert(whatsappConversationSummaries).values({
            userId: input.userId,
            conversationId: input.conversationId,
            summaryText: input.summaryText,
            fromMessageId: input.fromMessageId,
            toMessageId: input.toMessageId,
            promptVersion: input.promptVersion,
            algorithmVersion: input.algorithmVersion,
          });
        } catch (insertError) {
          if (isDuplicateEntryError(insertError)) {
            // Corrida de regeneração concorrente (issue #767): outra chamada já inseriu um
            // resumo para exatamente esta faixa (conversationId+toMessageId) — restrição de
            // banco, não lock em memória. Perdedor não escreve, não é um erro.
            return;
          }
          throw insertError;
        }

        // Retenção (issue #767): mantém só o resumo mais recente por conversa — o anterior
        // é imediatamente superado, não expira por tempo.
        if (latest) {
          await db.delete(whatsappConversationSummaries).where(eq(whatsappConversationSummaries.id, latest.id));
        }
      } catch (error) {
        deps.onWarning("WhatsApp conversation summary insert skipped", error);
      }
    },

    async findLatestConversationSummary(conversationId) {
      const db = await deps.getDb();
      if (!db) return null;

      try {
        const [row] = await db
          .select()
          .from(whatsappConversationSummaries)
          .where(eq(whatsappConversationSummaries.conversationId, conversationId))
          .orderBy(desc(whatsappConversationSummaries.id))
          .limit(1);
        return row ?? null;
      } catch (error) {
        deps.onWarning("WhatsApp conversation summary read skipped", error);
        return null;
      }
    },

    async purgeExpiredRawText(now = new Date()) {
      const db = await deps.getDb();
      if (!db) return 0;

      try {
        const result = await db
          .update(whatsappConversationMessages)
          .set({ text: null, transcript: null })
          .where(and(
            lt(whatsappConversationMessages.retentionExpiresAt, now),
            or(isNotNull(whatsappConversationMessages.text), isNotNull(whatsappConversationMessages.transcript)),
          ));
        return getMysqlAffectedRows(result);
      } catch (error) {
        deps.onWarning("WhatsApp conversation raw text purge skipped", error);
        return 0;
      }
    },

    async purgeExpiredSanitizedText(operationalDays, now = new Date()) {
      const db = await deps.getDb();
      if (!db) return 0;

      const cutoff = new Date(now.getTime() - operationalDays * 24 * 60 * 60 * 1000);
      try {
        const result = await db
          .update(whatsappConversationMessages)
          .set({ sanitizedText: null, sanitizedTranscript: null })
          .where(and(
            lt(whatsappConversationMessages.occurredAt, cutoff),
            or(isNotNull(whatsappConversationMessages.sanitizedText), isNotNull(whatsappConversationMessages.sanitizedTranscript)),
          ));
        return getMysqlAffectedRows(result);
      } catch (error) {
        deps.onWarning("WhatsApp conversation sanitized text purge skipped", error);
        return 0;
      }
    },

    async purgeExpiredAuditRows(auditDays, now = new Date()) {
      const db = await deps.getDb();
      if (!db) return 0;

      const cutoff = new Date(now.getTime() - auditDays * 24 * 60 * 60 * 1000);
      try {
        const result = await db
          .delete(whatsappConversationMessages)
          .where(and(
            lt(whatsappConversationMessages.occurredAt, cutoff),
            isNull(whatsappConversationMessages.text),
            isNull(whatsappConversationMessages.transcript),
            isNull(whatsappConversationMessages.sanitizedText),
            isNull(whatsappConversationMessages.sanitizedTranscript),
          ));
        return getMysqlAffectedRows(result);
      } catch (error) {
        deps.onWarning("WhatsApp conversation audit row purge skipped", error);
        return 0;
      }
    },
  };
}
