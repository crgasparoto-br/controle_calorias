import {
  resumePendingOperation,
  type PendingOperation,
  type PendingOperationRequest,
} from "./pendingOperation";
import { isValidIsoInstant } from "./schemaShared";

/** Inactive #1392 boundary. Inputs must come from trusted adapters, not raw webhook or user text. */
export type R4WhatsAppScope = Readonly<{
  ownerUserId: number;
  channelPhoneNumberId: string;
  conversationRef: string;
}>;

export type R4WhatsAppQuestionSnapshot = Readonly<{
  pending: PendingOperation;
  scope: R4WhatsAppScope;
  questionRevision: string;
  questionSourceRef: string;
  priorSourceRefs: readonly string[];
}>;

/** A replay may supply an original receipt, never just a success flag. */
export type R4WhatsAppQuestionReceipt = Readonly<{
  kind: "authenticated-question-receipt";
  scope: R4WhatsAppScope;
  operationKey: string;
  questionRef: string;
  questionRevision: string;
  questionSourceRef: string;
  providerMessageId: string;
  recordedAt: string;
}>;

/** Authenticated transport metadata only; not proof of a measured quantity. */
export type R4WhatsAppQuotedReply = Readonly<{
  kind: "authenticated-quoted-reply";
  scope: R4WhatsAppScope;
  providerMessageId: string;
  quotedProviderMessageId: string;
  receivedAt: string;
  sourceRef: string;
  modality: "text" | "audio_transcript";
}>;

export type R4WhatsAppBindingInput = Readonly<{
  snapshot: R4WhatsAppQuestionSnapshot;
  request: PendingOperationRequest;
  receipt: R4WhatsAppQuestionReceipt | null;
  reply: R4WhatsAppQuotedReply | null;
}>;

export type R4WhatsAppBindingResult =
  | { status: "pending"; reason: "pending-not-resumable" | "invalid-snapshot" |
      "receipt-unverified" | "reply-unverified" | "different-scope" |
      "different-question" | "different-quote" | "invalid-time-order" | "reused-origin" }
  | Readonly<{
      status: "linked-for-clarification";
      operationKey: string;
      questionRef: string;
      questionRevision: string;
      questionSourceRef: string;
      priorSourceRefs: readonly string[];
      questionProviderMessageId: string;
      reply: R4WhatsAppQuotedReply;
    }>;

function opaque(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 512 &&
    value === value.trim() && !Array.from(value).some((ch) => ch.charCodeAt(0) <= 31 || ch.charCodeAt(0) === 127);
}

function validScope(scope: R4WhatsAppScope | null | undefined): scope is R4WhatsAppScope {
  return !!scope && Number.isSafeInteger(scope.ownerUserId) && scope.ownerUserId > 0 &&
    opaque(scope.channelPhoneNumberId) && opaque(scope.conversationRef);
}

function sameScope(a: R4WhatsAppScope, b: R4WhatsAppScope): boolean {
  return a.ownerUserId === b.ownerUserId && a.channelPhoneNumberId === b.channelPhoneNumberId &&
    a.conversationRef === b.conversationRef;
}

/** Linkage only: no parsing, permissions, mutation, durable claim or fallback. */
export function bindR4WhatsAppQuotedReply(input: R4WhatsAppBindingInput): R4WhatsAppBindingResult {
  const { snapshot, request, receipt, reply } = input;
  const pending = snapshot?.pending;
  if (!pending || !request || pending.effect !== null || !pending.question ||
      !resumePendingOperation(pending, request).resumed) {
    return { status: "pending", reason: "pending-not-resumable" };
  }
  if (!validScope(snapshot.scope) || snapshot.scope.ownerUserId !== pending.ownerUserId ||
      !opaque(snapshot.questionRevision) || !opaque(snapshot.questionSourceRef) ||
      !Array.isArray(snapshot.priorSourceRefs) || snapshot.priorSourceRefs.length === 0 ||
      !Array.from(snapshot.priorSourceRefs).every(opaque)) {
    return { status: "pending", reason: "invalid-snapshot" };
  }
  if (receipt?.kind !== "authenticated-question-receipt" || !validScope(receipt.scope) ||
      !opaque(receipt.providerMessageId) || !isValidIsoInstant(receipt.recordedAt)) {
    return { status: "pending", reason: "receipt-unverified" };
  }
  if (reply?.kind !== "authenticated-quoted-reply" || !validScope(reply.scope) ||
      !opaque(reply.providerMessageId) || !opaque(reply.quotedProviderMessageId) ||
      !isValidIsoInstant(reply.receivedAt) || !opaque(reply.sourceRef) ||
      (reply.modality !== "text" && reply.modality !== "audio_transcript")) {
    return { status: "pending", reason: "reply-unverified" };
  }
  if (!sameScope(snapshot.scope, receipt.scope) || !sameScope(snapshot.scope, reply.scope)) {
    return { status: "pending", reason: "different-scope" };
  }
  if (receipt.operationKey !== pending.operationKey || receipt.questionRef !== pending.question.ref ||
      receipt.questionRevision !== snapshot.questionRevision || receipt.questionSourceRef !== snapshot.questionSourceRef) {
    return { status: "pending", reason: "different-question" };
  }
  if (reply.quotedProviderMessageId !== receipt.providerMessageId) {
    return { status: "pending", reason: "different-quote" };
  }
  const sent = Date.parse(receipt.recordedAt);
  const received = Date.parse(reply.receivedAt);
  if (sent < Date.parse(pending.createdAt) || received < sent || received > Date.parse(request.now)) {
    return { status: "pending", reason: "invalid-time-order" };
  }
  if (reply.providerMessageId === receipt.providerMessageId || reply.sourceRef === snapshot.questionSourceRef ||
      snapshot.priorSourceRefs.includes(reply.sourceRef)) {
    return { status: "pending", reason: "reused-origin" };
  }
  return {
    status: "linked-for-clarification",
    operationKey: pending.operationKey,
    questionRef: pending.question.ref,
    questionRevision: snapshot.questionRevision,
    questionSourceRef: snapshot.questionSourceRef,
    priorSourceRefs: [...snapshot.priorSourceRefs],
    questionProviderMessageId: receipt.providerMessageId,
    reply: { ...reply, scope: { ...reply.scope } },
  };
}
