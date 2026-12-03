import { createHash } from "node:crypto";
import { FOOD_CONTRACT_LIMITS } from "./contracts";
import type { R4AuthenticatedParserInputSource, R4ClarificationTargetProof } from "./whatsappR4QuestionClaim";
import type { R4WhatsAppQuestionReceipt, R4WhatsAppQuotedReply, R4WhatsAppScope } from "./whatsappR4QuestionBinding";

type Scope = R4WhatsAppScope;
type Target = R4ClarificationTargetProof;
export type R4ExpectedPrimaryDispatch = Readonly<{
  dispatchRef: string; scope: Scope; questionSourceRef: string; target: Target;
}>;
type PrimaryAck = R4ExpectedPrimaryDispatch & Readonly<{
  primary: true; attempt: "original"; authorized: true; providerMessageId: string; recordedAt: string;
}>;
type Envelope = Readonly<{
  eventRef: string; scope: Scope; providerMessageId: string; quotedProviderMessageId: string;
  providerTimestampSeconds: string; sourceRef: string;
}> & (
  | Readonly<{ modality: "text"; originalDecodedText: string }>
  | Readonly<{ modality: "audio_transcript"; mediaRef: string }>
);
type AcceptedTranscript = Readonly<{
  eventRef: string; scope: Scope; mediaRef: string; sourceRef: string;
  revision: string; acceptedText: string;
}>;

/**
 * Inactive only. These dependencies are AUTHORITY BOUNDARIES, not parsers of
 * webhook requests or provider status. An implementation must independently
 * authenticate and authorize each exact record, returning null on ambiguity.
 * The audio port must resolve one immutable accepted revision for the event
 * and media, never choose the latest transcript or re-run transcription.
 * This repository does not connect these ports to an active route/sender.
 */
export type R4TrustedTransportRead = Readonly<{
  readOriginalPrimaryDispatch(ref: string): Promise<PrimaryAck | null>;
  readAuthenticatedEnvelope(ref: string): Promise<Envelope | null>;
  readAcceptedTranscript(input: Readonly<{ eventRef: string; mediaRef: string }>): Promise<AcceptedTranscript | null>;
}>;
export type R4TransportCandidate = Readonly<{
  dispatch: R4ExpectedPrimaryDispatch; eventRef: string;
  deliveredBytes: Uint8Array; transcriptRevision?: string;
}>;
type PrimaryPendingReason = "invalid-candidate" | "primary-unverified" | "authority-unavailable";
type PendingReason = PrimaryPendingReason | "envelope-unverified" |
  "transcript-unverified" | "content-divergent";
export type R4OriginalQuestionReceiptResult = Readonly<{ status: "pending"; reason: PrimaryPendingReason }> |
  Readonly<{ status: "receipt-confirmed"; receipt: R4WhatsAppQuestionReceipt; target: Target }>;
export type R4TransportContractResult = Readonly<{ status: "pending"; reason: PendingReason }> |
  Readonly<{ status: "bound"; receipt: R4WhatsAppQuestionReceipt; target: Target;
    reply: R4WhatsAppQuotedReply; originalProviderTimestampSeconds: string;
    authenticatedInput: R4AuthenticatedParserInputSource }>;

function pending<T extends PendingReason>(reason: T): Readonly<{ status: "pending"; reason: T }> { return { status: "pending", reason }; }
function token(s: unknown): s is string {
  return typeof s === "string" && s.length > 0 && s.length <= 512 &&
    s === s.trim() && !/[\u0000-\u001f\u007f]/.test(s);
}
function scopeIsValid(s?: Scope | null): s is Scope {
  return !!s && Number.isSafeInteger(s.ownerUserId) && s.ownerUserId > 0 &&
    token(s.channelPhoneNumberId) && token(s.conversationRef);
}
function sameScope(a: Scope | null | undefined, b: Scope): boolean {
  return scopeIsValid(a) && a.ownerUserId === b.ownerUserId &&
    a.channelPhoneNumberId === b.channelPhoneNumberId && a.conversationRef === b.conversationRef;
}
function validTarget(t?: Target | null): t is Target {
  const s = t?.priorSpan;
  return !!t && t.kind === "authenticated-clarification-target" &&
    (t.role === "ingredient-amount" || t.role === "increment-amount") &&
    token(t.operationKey) && token(t.questionRef) && token(t.questionRevision) && token(t.observationId) &&
    token(t.foodSurface) && token(t.ingredientSurface) && !!s && token(s.sourceRef) &&
    Number.isSafeInteger(s.start) && Number.isSafeInteger(s.end) && s.start >= 0 && s.end > s.start &&
    s.end <= FOOD_CONTRACT_LIMITS.rawText;
}
function sameTarget(a: Target | null | undefined, b: Target) {
  return validTarget(a) && a.operationKey === b.operationKey && a.questionRef === b.questionRef &&
    a.questionRevision === b.questionRevision && a.observationId === b.observationId &&
    a.role === b.role && a.foodSurface === b.foodSurface && a.ingredientSurface === b.ingredientSurface &&
    a.priorSpan.sourceRef === b.priorSpan.sourceRef && a.priorSpan.start === b.priorSpan.start && a.priorSpan.end === b.priorSpan.end;
}
function isCanonicalTime(s: unknown): s is string {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(s)) return false;
  const time = Date.parse(s);
  return Number.isSafeInteger(time) && new Date(time).toISOString() === s;
}
function providerTime(seconds: unknown) {
  if (typeof seconds !== "string" || !/^[1-9]\d{0,9}$/.test(seconds)) return null;
  const asISOString = new Date(Number(seconds) * 1000).toISOString();
  return isCanonicalTime(asISOString) ? asISOString : null;
}
function sameReply(a: R4WhatsAppQuotedReply, b: R4WhatsAppQuotedReply) {
  return !!a && a.kind === b.kind && sameScope(a.scope, b.scope) && a.modality === b.modality &&
    a.providerMessageId === b.providerMessageId && a.quotedProviderMessageId === b.quotedProviderMessageId &&
    a.sourceRef === b.sourceRef && a.receivedAt === b.receivedAt;
}
/**
 * Inactive receipt stage, before any reply is available. The issuer provides an
 * already selected dispatch and a trusted read; this only validates the ACK.
 * Callers still need the existing snapshot and its insert-if-absent checks.
 */
export async function readInactiveR4OriginalQuestionReceipt(
  source: Pick<R4TrustedTransportRead, "readOriginalPrimaryDispatch">,
  dispatch: R4ExpectedPrimaryDispatch,
): Promise<R4OriginalQuestionReceiptResult> {
  if (!dispatch || !token(dispatch.dispatchRef) || !scopeIsValid(dispatch.scope) ||
      !token(dispatch.questionSourceRef) || !validTarget(dispatch.target)) return pending("invalid-candidate");
  const scope = Object.freeze({ ...dispatch.scope });
  const { dispatchRef, questionSourceRef } = dispatch;
  const target = Object.freeze({ ...dispatch.target, priorSpan: Object.freeze({ ...dispatch.target.priorSpan }) });
  const { operationKey, questionRef, questionRevision } = target;
  try {
    const ack = await source.readOriginalPrimaryDispatch(dispatchRef);
    if (!ack || ack.primary !== true || ack.attempt !== "original" || ack.authorized !== true ||
        ack.dispatchRef !== dispatchRef || !sameScope(ack.scope, scope) ||
        ack.questionSourceRef !== questionSourceRef || !sameTarget(ack.target, target) ||
        !token(ack.providerMessageId) || !isCanonicalTime(ack.recordedAt)) return pending("primary-unverified");
    const receipt: R4WhatsAppQuestionReceipt = Object.freeze({ kind: "authenticated-question-receipt",
      scope, operationKey, questionRef, questionRevision, questionSourceRef,
      providerMessageId: ack.providerMessageId, recordedAt: ack.recordedAt });
    return { status: "receipt-confirmed", receipt, target };
  } catch { return pending("authority-unavailable"); }
}
export async function bindInactiveR4Transport(
  source: R4TrustedTransportRead, input: R4TransportCandidate,
): Promise<R4TransportContractResult> {
  const dispatch = input?.dispatch;
  if (!input || !token(input.eventRef) ||
      !(input.deliveredBytes instanceof Uint8Array) || input.deliveredBytes.byteLength < 1 ||
      input.deliveredBytes.byteLength > FOOD_CONTRACT_LIMITS.rawText * 4 ||
      (input.transcriptRevision !== undefined && !token(input.transcriptRevision))) return pending("invalid-candidate");
  const { eventRef, transcriptRevision } = input;
  const candidate = Buffer.from(input.deliveredBytes);
  try {
    const original = await readInactiveR4OriginalQuestionReceipt(source, dispatch);
    if (original.status === "pending") return original;
    const { receipt, target } = original;
    const { scope, questionSourceRef, providerMessageId, recordedAt } = receipt;

    const event = await source.readAuthenticatedEnvelope(eventRef);
    const receivedAt = providerTime(event?.providerTimestampSeconds);
    if (!event || event.eventRef !== eventRef || !sameScope(event.scope, scope) ||
        !token(event.providerMessageId) || event.providerMessageId === providerMessageId ||
        event.quotedProviderMessageId !== providerMessageId || !receivedAt ||
        Date.parse(receivedAt) < Date.parse(recordedAt) || !token(event.sourceRef) ||
        event.sourceRef === questionSourceRef || event.sourceRef === target.priorSpan.sourceRef ||
        (event.modality !== "text" && event.modality !== "audio_transcript")) return pending("envelope-unverified");
    const { modality, sourceRef, providerTimestampSeconds, providerMessageId: incoming, quotedProviderMessageId } = event;
    let trustedText: string;
    if (event.modality === "text") {
      if (transcriptRevision !== undefined) return pending("transcript-unverified");
      trustedText = event.originalDecodedText;
    } else {
      const mediaRef = event.mediaRef;
      if (!token(mediaRef) || !token(transcriptRevision)) return pending("transcript-unverified");
      const derived = await source.readAcceptedTranscript({ eventRef, mediaRef });
      if (!derived || derived.eventRef !== eventRef || !sameScope(derived.scope, scope) ||
          derived.mediaRef !== mediaRef || derived.sourceRef !== sourceRef ||
          derived.revision !== transcriptRevision) return pending("transcript-unverified");
      trustedText = derived.acceptedText;
    }
    if (typeof trustedText !== "string" || !trustedText.length || trustedText.length > FOOD_CONTRACT_LIMITS.rawText) {
      return pending("content-divergent");
    }
    const trusted = Buffer.from(trustedText, "utf8");
    if (trusted.toString("utf8") !== trustedText || !candidate.equals(trusted)) return pending("content-divergent");
    // Interop field for R4, never an authentication mechanism.
    const sha256 = createHash("sha256").update(trusted).digest("hex");
    const reply: R4WhatsAppQuotedReply = Object.freeze({ kind: "authenticated-quoted-reply",
      scope, modality, providerMessageId: incoming, quotedProviderMessageId, receivedAt, sourceRef });
    const authenticatedInput: R4AuthenticatedParserInputSource = {
      async readExactProof(requested) {
        return sameReply(requested, reply) ? { kind: "authenticated-parser-input", envelope: reply, encoding: "utf-8", sha256 } : null;
      },
    };
    return { status: "bound", receipt, target, reply, originalProviderTimestampSeconds: providerTimestampSeconds, authenticatedInput };
  } catch { return pending("authority-unavailable"); }
}
