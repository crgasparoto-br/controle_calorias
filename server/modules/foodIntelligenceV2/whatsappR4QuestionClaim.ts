import { createHash } from "node:crypto";
import { FOOD_CONTRACT_LIMITS } from "./contracts";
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
  clarificationTarget?: R4ClarificationTargetProof;
}>;
export type R4StoredClaim = Readonly<{
  key: string; version: number; sourceKey: string; messageKey: string; fingerprint: string;
}>;
export type R4ClaimReservation = Readonly<{ kind: "recorded" | "replayed"; observation: R4StoredClaim }>;

/**
 * Inactive #1392 storage seam. No fallback through legacy WhatsApp storage.
 * Insert does not replace the original receipt. Reserve checks the exact row,
 * version, authorization state and expiry at transaction time, records both
 * unique delivery markers in one committed observation. A retry may return
 * that existing observation only if both markers identify the same row with
 * the exact fingerprint. One reused marker, two different rows, a changed
 * fingerprint or stale authority must return null, not replace anything.
 * Recheck authority for replays as well as new records. An unconfirmed commit
 * must throw; a fresh attempt with the original identity can recover it.
 * A reservation must NEVER change or consume the pending question or its target.
 * clarificationTarget, like the original receipt, is immutable for this row.
 */
export type R4QuestionClaimStorage = Readonly<{
  insertIfAbsent(key: string, row: R4QuestionClaimRow): Promise<boolean>;
  readExact(key: string): Promise<R4QuestionClaimRow | null>;
  reserveReplyObservation(input: Readonly<{
    key: string; expectedVersion: number; now: string; sourceKey: string; messageKey: string; fingerprint: string;
  }>): Promise<R4ClaimReservation | null>;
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

export type R4DurableQuestionClaimResult = { status: "observation-recorded" | "observation-replayed" } | NotLinked |
  { status: "pending"; reason: "no-available-receipt" | "observation-not-confirmed" | "storage-unavailable" };

export type R4AuthenticatedParserInputProof = Readonly<{
  kind: "authenticated-parser-input";
  envelope: R4WhatsAppQuotedReply;
  encoding: "utf-8";
  sha256: string;
}>;

/**
 * Must load the original, authenticated proof independently of the delivered bytes.
 * For audio_transcript it must identify the exact accepted transcript, not merely
 * the underlying audio. A digest freshly computed from a caller's delivery is
 * not a valid implementation of this port.
 */
export type R4AuthenticatedParserInputSource = Readonly<{
  readExactProof(envelope: R4WhatsAppQuotedReply): Promise<R4AuthenticatedParserInputProof | null>;
}>;

/**
 * Inactive issuer-only proof about a single occurrence in the original question.
 * Names are selectors, not authority to infer an occurrence from the reply.
 */
export type R4ClarificationTargetProof = Readonly<{
  kind: "authenticated-clarification-target";
  operationKey: string;
  questionRef: string;
  questionRevision: string;
  role: "ingredient-amount" | "increment-amount";
  observationId: string;
  priorSpan: Readonly<{ sourceRef: string; start: number; end: number }>;
  foodSurface: string;
  ingredientSurface: string;
}>;

function canonicalClarificationTarget(
  snapshot: R4WhatsAppQuestionSnapshot, input: R4ClarificationTargetProof | null,
): R4ClarificationTargetProof | null {
  const { pending } = snapshot;
  const span = input?.priorSpan;
  if (input?.kind !== "authenticated-clarification-target" ||
      (input.role !== "ingredient-amount" && input.role !== "increment-amount") ||
      input.operationKey !== pending.operationKey || input.questionRef !== pending.question?.ref ||
      pending.question?.code !== (input.role === "ingredient-amount" ? "quantity_missing" : "quantity_conversion_unproven") ||
      input.questionRevision !== snapshot.questionRevision ||
      !opaque(input.observationId) || pending.observationIds.filter(id => id === input.observationId).length !== 1 ||
      !span || !opaque(span.sourceRef) || !snapshot.priorSourceRefs.includes(span.sourceRef) ||
      !Number.isSafeInteger(span.start) || !Number.isSafeInteger(span.end) ||
      span.start < 0 || span.end <= span.start || span.end > FOOD_CONTRACT_LIMITS.rawText ||
      !opaque(input.foodSurface) || !opaque(input.ingredientSurface)) return null;
  return Object.freeze({
    kind: input.kind, operationKey: input.operationKey, questionRef: input.questionRef,
    questionRevision: input.questionRevision, role: input.role, observationId: input.observationId,
    priorSpan: Object.freeze({ sourceRef: span.sourceRef, start: span.start, end: span.end }),
    foodSurface: input.foodSurface, ingredientSurface: input.ingredientSurface,
  });
}

type MetadataInput = Readonly<{ request: PendingOperationRequest; reply: R4WhatsAppQuotedReply | null }>;
type ContentInput = MetadataInput & Readonly<{ deliveredBytes: Uint8Array }>;
type Pending = Extract<R4DurableQuestionClaimResult, { status: "pending" }>;
export type R4BoundContentObservationResult = Pending | { status: "pending"; reason: "content-unverified" } |
  Readonly<{ status: "content-recorded" | "content-replayed"; content: Readonly<{
    sha256: string; rawText: string; sourceRef: string; modality: R4WhatsAppQuotedReply["modality"];
  }> }>;
type BoundSuccess = Extract<R4BoundContentObservationResult, { content: unknown }>;
export type R4ClarificationObservationResult =
  Extract<R4BoundContentObservationResult, { status: "pending" }> |
  { status: "pending"; reason: "target-unverified" } |
  (BoundSuccess & Readonly<{ target: R4ClarificationTargetProof; receivedAt: string }>);

function sameEnvelope(a: R4WhatsAppQuotedReply, b: R4WhatsAppQuotedReply): boolean {
  return a?.kind === b.kind && validScope(a.scope) &&
    scopeTuple(a.scope).every((value, i) => value === scopeTuple(b.scope)[i]) &&
    a.providerMessageId === b.providerMessageId && a.quotedProviderMessageId === b.quotedProviderMessageId &&
    a.receivedAt === b.receivedAt && a.sourceRef === b.sourceRef && a.modality === b.modality;
}

/** Inactive observation only: no measure, meal authority, or change to the question. */
export function createInactiveR4QuestionClaims(
  storage: R4QuestionClaimStorage, authenticatedInput?: R4AuthenticatedParserInputSource,
) {
  async function observe(input: MetadataInput): Promise<R4DurableQuestionClaimResult>;
  async function observe(input: ContentInput, mode: "content"): Promise<R4BoundContentObservationResult>;
  async function observe(input: ContentInput, mode: "clarification"): Promise<R4ClarificationObservationResult>;
  async function observe(input: MetadataInput | ContentInput, mode?: "content" | "clarification"):
  Promise<R4DurableQuestionClaimResult | R4BoundContentObservationResult | R4ClarificationObservationResult> {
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
    const quoted = Object.freeze({
      kind: reply.kind, scope: Object.freeze({ ...reply.scope }),
      providerMessageId: reply.providerMessageId, quotedProviderMessageId: reply.quotedProviderMessageId,
      receivedAt: reply.receivedAt, sourceRef: reply.sourceRef, modality: reply.modality,
    });
    // Copy before the first await so the caller cannot substitute the bytes.
    const inputBytes = mode !== undefined && "deliveredBytes" in input ? input.deliveredBytes : undefined;
    let bytes: Buffer | undefined;
    if (mode !== undefined) {
      if (!authenticatedInput || !(inputBytes instanceof Uint8Array) || !inputBytes.byteLength ||
          inputBytes.byteLength > FOOD_CONTRACT_LIMITS.rawText * 4) {
        return { status: "pending", reason: "content-unverified" };
      }
      bytes = Buffer.from(inputBytes);
    }
    try {
      const lookup = key("operation", quoted.scope, pinned.operationKey);
      const row = await storage.readExact(lookup);
      if (!row || row.state !== "available" || !row.receipt ||
          !Number.isSafeInteger(row.version) || row.version < 1) {
        return { status: "pending", reason: "no-available-receipt" };
      }
      const linked = bindR4WhatsAppQuotedReply({ snapshot: row.snapshot, request: pinned, receipt: row.receipt, reply: quoted });
      if (linked.status === "pending") return linked;
      const expectedVersion = row.version;
      const receipt = { ...row.receipt };
      const target = mode === "clarification"
        ? canonicalClarificationTarget(row.snapshot, row.clarificationTarget ?? null) : null;
      if (mode === "clarification" && !target) return { status: "pending", reason: "target-unverified" };
      let content: Extract<R4BoundContentObservationResult, { content: unknown }>["content"] | undefined;
      if (mode !== undefined) {
        if (!bytes || !authenticatedInput) return { status: "pending", reason: "content-unverified" };
        const proof = await authenticatedInput.readExactProof(quoted);
        if (proof?.kind !== "authenticated-parser-input" || proof.encoding !== "utf-8" ||
            !sameEnvelope(proof.envelope, quoted) || typeof proof.sha256 !== "string" ||
            !/^[0-9a-f]{64}$/.test(proof.sha256)) {
          return { status: "pending", reason: "content-unverified" };
        }
        const sha256 = createHash("sha256").update(bytes).digest("hex");
        if (sha256 !== proof.sha256) return { status: "pending", reason: "content-unverified" };
        let rawText: string;
        try {
          rawText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
        } catch {
          return { status: "pending", reason: "content-unverified" };
        }
        if (!rawText.length || rawText.length > FOOD_CONTRACT_LIMITS.rawText) {
          return { status: "pending", reason: "content-unverified" };
        }
        content = Object.freeze({ sha256, rawText, sourceRef: quoted.sourceRef, modality: quoted.modality });
      }
      const mutation = {
        key: lookup, expectedVersion, now: pinned.now,
        sourceKey: key("source", quoted.scope, quoted.sourceRef),
        messageKey: key("message", quoted.scope, quoted.providerMessageId),
      };
      // The retry clock is deliberately excluded; the provider's original
      // delivery instant is part of the authenticated envelope.
      const fingerprint = createHash("sha256").update(JSON.stringify([
        target ? "r4-whatsapp-reply-clarification-observation-v1" :
          content ? "r4-whatsapp-reply-content-observation-v1" : "r4-whatsapp-reply-observation-v1",
        scopeTuple(quoted.scope), mutation.key,
        mutation.expectedVersion, mutation.sourceKey, mutation.messageKey,
        receipt.questionRef, receipt.questionRevision, receipt.questionSourceRef,
        receipt.providerMessageId, Date.parse(receipt.recordedAt),
        quoted.quotedProviderMessageId, quoted.modality, Date.parse(quoted.receivedAt),
        ...(content ? [content.sha256] : []),
        ...(target ? [target.role, target.observationId, target.priorSpan.sourceRef, target.priorSpan.start,
          target.priorSpan.end, target.foodSurface, target.ingredientSurface] : []),
      ])).digest("hex");
      const outcome = await storage.reserveReplyObservation({ ...mutation, fingerprint });
      const committed = outcome?.observation;
      if (!outcome || !committed || committed.key !== lookup || committed.version !== mutation.expectedVersion ||
          committed.sourceKey !== mutation.sourceKey || committed.messageKey !== mutation.messageKey ||
          committed.fingerprint !== fingerprint ||
          (outcome.kind !== "recorded" && outcome.kind !== "replayed")) {
        return { status: "pending", reason: "observation-not-confirmed" };
      }
      if (content) {
        const success = { status: outcome.kind === "recorded" ? "content-recorded" as const : "content-replayed" as const, content };
        return target ? { ...success, target, receivedAt: quoted.receivedAt } : success;
      }
      return { status: outcome.kind === "recorded" ? "observation-recorded" : "observation-replayed" };
    } catch { return { status: "pending", reason: "storage-unavailable" }; }
  }
  return {
    async record(input: Readonly<{ snapshot: R4WhatsAppQuestionSnapshot;
      receipt: R4WhatsAppQuestionReceipt | null; request: PendingOperationRequest }>): Promise<boolean> {
      try {
        const row = canonicalRow(input.snapshot, input.receipt, input.request);
        return row ? await storage.insertIfAbsent(key("operation", row.snapshot.scope, row.snapshot.pending.operationKey), row) : false;
      } catch { return false; }
    },
    // The trusted issuer fixes the target at the same insert as the original receipt.
    async recordWithClarificationTarget(input: Readonly<{ snapshot: R4WhatsAppQuestionSnapshot;
      receipt: R4WhatsAppQuestionReceipt | null; request: PendingOperationRequest;
      target: R4ClarificationTargetProof | null }>): Promise<boolean> {
      try {
        const row = canonicalRow(input.snapshot, input.receipt, input.request);
        if (!row) return false;
        const target = canonicalClarificationTarget(row.snapshot, input.target);
        return target ? await storage.insertIfAbsent(key("operation", row.snapshot.scope, row.snapshot.pending.operationKey),
          { ...row, clarificationTarget: target }) : false;
      } catch { return false; }
    },
    observe(input: MetadataInput): Promise<R4DurableQuestionClaimResult> { return observe(input); },
    // The verified string is transient; storage receives only the fingerprint.
    observeBoundContent(input: ContentInput): Promise<R4BoundContentObservationResult> {
      return observe(input, "content");
    },
    observeForClarification(input: ContentInput): Promise<R4ClarificationObservationResult> {
      return observe(input, "clarification");
    },
  };
}
