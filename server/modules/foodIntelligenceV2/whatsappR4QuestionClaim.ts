import { createHash } from "node:crypto";
import { resumePendingOperation, type PendingOperationRequest } from "./pendingOperation";
import { isValidIsoInstant } from "./schemaShared";
import {
  bindR4WhatsAppQuotedReply, type R4WhatsAppBindingResult, type R4WhatsAppQuestionReceipt,
  type R4WhatsAppQuestionSnapshot, type R4WhatsAppQuotedReply, type R4WhatsAppScope,
} from "./whatsappR4QuestionBinding";

type NotLinked = Extract<R4WhatsAppBindingResult, { status: "pending" }>;
export type R4QuestionClaimRow = Readonly<{
  version: number;
  state: "available" | "revoked";
  snapshot: R4WhatsAppQuestionSnapshot;
  receipt: R4WhatsAppQuestionReceipt;
}>;
export type R4StoredClaim = Readonly<{ key: string; version: number; sourceKey: string; messageKey: string }>;

/**
 * Inactive #1392 storage seam. No fallback through legacy WhatsApp storage.
 * Insert does not replace the original receipt. Reserve checks the exact row,
 * version, authorization state and expiry at transaction time, records both
 * unique delivery markers atomically, and returns their committed identity.
 * A reservation must NEVER change or consume the pending question.
 */
export type R4QuestionClaimStorage = Readonly<{
  insertIfAbsent(key: string, row: R4QuestionClaimRow): Promise<boolean>;
  readExact(key: string): Promise<R4QuestionClaimRow | null>;
  reserveReplyObservation(input: Readonly<{
    key: string; expectedVersion: number; now: string; sourceKey: string; messageKey: string;
  }>): Promise<R4StoredClaim | null>;
}>;

function opaque(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 512 &&
    value.trim() === value && !Array.from(value).some(ch => ch.charCodeAt(0) <= 31 || ch.charCodeAt(0) === 127);
}
function scopeTuple(scope: R4WhatsAppScope) {
  return [scope.ownerUserId, scope.channelPhoneNumberId, scope.conversationRef] as const;
}
function validScope(scope: R4WhatsAppScope | null | undefined): scope is R4WhatsAppScope {
  return !!scope && Number.isSafeInteger(scope.ownerUserId) && scope.ownerUserId > 0 &&
    opaque(scope.channelPhoneNumberId) && opaque(scope.conversationRef);
}
function key(namespace: "operation" | "source" | "message", scope: R4WhatsAppScope, ref: string) {
  const boundary = namespace === "operation" ? [scope.ownerUserId] : scopeTuple(scope);
  return createHash("sha256").update(JSON.stringify([
    "r4-whatsapp-observation-v1", namespace, ...boundary, ref,
  ])).digest("hex");
}

function canonicalRow(snapshot: R4WhatsAppQuestionSnapshot, receipt: R4WhatsAppQuestionReceipt | null,
  request: PendingOperationRequest): R4QuestionClaimRow | null {
  const pending = snapshot?.pending;
  if (!pending || !pending.question || pending.effect !== null || !request ||
      !resumePendingOperation(pending, request).resumed || !pending.versionTag ||
      receipt?.kind !== "authenticated-question-receipt" ||
      !validScope(snapshot.scope) || !validScope(receipt.scope) ||
      pending.ownerUserId !== snapshot.scope.ownerUserId ||
      JSON.stringify(scopeTuple(snapshot.scope)) !== JSON.stringify(scopeTuple(receipt.scope)) ||
      receipt.operationKey !== pending.operationKey || receipt.questionRef !== pending.question.ref ||
      !opaque(snapshot.questionRevision) || receipt.questionRevision !== snapshot.questionRevision ||
      !opaque(snapshot.questionSourceRef) || receipt.questionSourceRef !== snapshot.questionSourceRef ||
      !opaque(receipt.providerMessageId) || !isValidIsoInstant(receipt.recordedAt) ||
      Date.parse(receipt.recordedAt) < Date.parse(pending.createdAt) ||
      Date.parse(receipt.recordedAt) > Date.parse(request.now) ||
      !Array.isArray(snapshot.priorSourceRefs) || !snapshot.priorSourceRefs.length ||
      !Array.from(snapshot.priorSourceRefs).every(opaque)) return null;

  const scope = { ownerUserId: snapshot.scope.ownerUserId,
    channelPhoneNumberId: snapshot.scope.channelPhoneNumberId, conversationRef: snapshot.scope.conversationRef };
  const v = pending.versionTag;
  return {
    version: 1, state: "available",
    snapshot: {
      scope, questionRevision: snapshot.questionRevision, questionSourceRef: snapshot.questionSourceRef,
      priorSourceRefs: [...snapshot.priorSourceRefs],
      pending: {
        operationKey: pending.operationKey, ownerUserId: pending.ownerUserId,
        createdAt: pending.createdAt, expiresAt: pending.expiresAt, observationIds: [...pending.observationIds],
        target: { mealLabel: pending.target.mealLabel, date: pending.target.date },
        versionTag: { contractVersion: v.contractVersion, resolverVersion: v.resolverVersion,
          policyVersion: v.policyVersion, lexiconRevision: v.lexiconRevision, knowledgeRevision: v.knowledgeRevision },
        question: { code: pending.question.code, ref: pending.question.ref }, effect: null,
      },
    },
    receipt: {
      kind: receipt.kind, scope, operationKey: receipt.operationKey, questionRef: receipt.questionRef,
      questionRevision: receipt.questionRevision, questionSourceRef: receipt.questionSourceRef,
      providerMessageId: receipt.providerMessageId, recordedAt: receipt.recordedAt,
    },
  };
}

export type R4DurableQuestionClaimResult = { status: "observation-recorded" } | NotLinked |
  { status: "pending"; reason: "no-available-receipt" | "observation-not-confirmed" | "storage-unavailable" };

/** Observes delivery metadata only. It exposes no measure and confers no authority to write a meal. */
export function createInactiveR4QuestionClaims(storage: R4QuestionClaimStorage) {
  return {
    async record(input: Readonly<{ snapshot: R4WhatsAppQuestionSnapshot;
      receipt: R4WhatsAppQuestionReceipt | null; request: PendingOperationRequest }>): Promise<boolean> {
      try {
        const row = canonicalRow(input.snapshot, input.receipt, input.request);
        return row ? await storage.insertIfAbsent(key("operation", row.snapshot.scope, row.snapshot.pending.operationKey), row) : false;
      } catch { return false; }
    },
    async observe(input: Readonly<{ request: PendingOperationRequest;
      reply: R4WhatsAppQuotedReply | null }>): Promise<R4DurableQuestionClaimResult> {
      const { reply, request } = input;
      if (reply?.kind !== "authenticated-quoted-reply" || !validScope(reply.scope) ||
          !request || request.ownerUserId !== reply.scope.ownerUserId || !opaque(request.operationKey) ||
          !opaque(reply.providerMessageId) || !opaque(reply.quotedProviderMessageId) ||
          !opaque(reply.sourceRef) || !isValidIsoInstant(reply.receivedAt) ||
          (reply.modality !== "text" && reply.modality !== "audio_transcript")) {
        return { status: "pending", reason: "reply-unverified" };
      }
      if (request.authorization !== "active" || !isValidIsoInstant(request.now)) {
        return { status: "pending", reason: "pending-not-resumable" };
      }
      const pinned = { ...request };
      const quoted = { ...reply, scope: { ...reply.scope } };
      try {
        const lookup = key("operation", quoted.scope, pinned.operationKey);
        const row = await storage.readExact(lookup);
        if (!row || row.state !== "available" || !row.receipt ||
            !Number.isSafeInteger(row.version) || row.version < 1) {
          return { status: "pending", reason: "no-available-receipt" };
        }
        const linked = bindR4WhatsAppQuotedReply({ snapshot: row.snapshot, request: pinned, receipt: row.receipt, reply: quoted });
        if (linked.status === "pending") return linked;
        const mutation = {
          key: lookup, expectedVersion: row.version, now: pinned.now,
          sourceKey: key("source", quoted.scope, quoted.sourceRef),
          messageKey: key("message", quoted.scope, quoted.providerMessageId),
        };
        const committed = await storage.reserveReplyObservation(mutation);
        return committed && committed.key === lookup && committed.version === mutation.expectedVersion &&
          committed.sourceKey === mutation.sourceKey && committed.messageKey === mutation.messageKey
          ? { status: "observation-recorded" } : { status: "pending", reason: "observation-not-confirmed" };
      } catch { return { status: "pending", reason: "storage-unavailable" }; }
    },
  };
}
