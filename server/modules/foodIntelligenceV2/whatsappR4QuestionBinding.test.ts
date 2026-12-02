import { describe, expect, it } from "vitest";
import { FOOD_OBSERVATION_SCHEMA_VERSION } from "./contracts";
import {
  bindR4WhatsAppQuotedReply,
  type R4WhatsAppBindingInput,
  type R4WhatsAppBindingResult,
} from "./whatsappR4QuestionBinding";

function fixture(): R4WhatsAppBindingInput {
  const versionTag = {
    contractVersion: FOOD_OBSERVATION_SCHEMA_VERSION,
    resolverVersion: "resolver:1",
    policyVersion: "policy:1",
    lexiconRevision: "lexicon:1",
    knowledgeRevision: "knowledge:1",
  };
  const operationKey = "food:op:1";
  const ownerUserId = 17;
  const scope = { ownerUserId, channelPhoneNumberId: "channel:1", conversationRef: "conversation:1" };
  const questionRef = "food:question:1";
  const questionRevision = "revision:2";
  const questionSourceRef = "fixture:question";
  return {
    snapshot: {
      pending: {
        operationKey, ownerUserId, versionTag,
        createdAt: "2026-12-02T10:00:00Z", expiresAt: "2026-12-02T11:00:00Z",
        observationIds: ["food:obs:1"], target: { mealLabel: "lanche", date: "2026-12-02" },
        question: { code: "quantity_missing", ref: questionRef }, effect: null,
      },
      scope, questionRevision, questionSourceRef, priorSourceRefs: ["fixture:original"],
    },
    request: { ...versionTag, operationKey, ownerUserId, authorization: "active", now: "2026-12-02T10:03:00Z" },
    receipt: {
      kind: "authenticated-question-receipt", scope, operationKey, questionRef, questionRevision,
      questionSourceRef, providerMessageId: "fixture:question-id", recordedAt: "2026-12-02T10:01:00Z",
    },
    reply: {
      kind: "authenticated-quoted-reply", scope, providerMessageId: "fixture:reply-id",
      quotedProviderMessageId: "fixture:question-id", receivedAt: "2026-12-02T10:02:00Z",
      sourceRef: "fixture:reply", modality: "text",
    },
  };
}

type Reason = Extract<R4WhatsAppBindingResult, { status: "pending" }>["reason"];
const rejections: [string, (input: R4WhatsAppBindingInput) => R4WhatsAppBindingInput, Reason][] = [
  ["reply without the original send receipt after replay", x => ({ ...x, receipt: null }), "receipt-unverified"],
  ["an unquoted reply", x => ({ ...x, reply: { ...x.reply!, quotedProviderMessageId: "" } }), "reply-unverified"],
  ["a quote from a different provider message", x => ({ ...x, reply: { ...x.reply!, quotedProviderMessageId: "other" } }), "different-quote"],
  ["a receipt for another operation", x => ({ ...x, receipt: { ...x.receipt!, operationKey: "other" } }), "different-question"],
  ["a receipt for another question", x => ({ ...x, receipt: { ...x.receipt!, questionRef: "other" } }), "different-question"],
  ["an old question revision", x => ({ ...x, receipt: { ...x.receipt!, questionRevision: "revision:1" } }), "different-question"],
  ["a different question origin", x => ({ ...x, receipt: { ...x.receipt!, questionSourceRef: "other" } }), "different-question"],
  ["another owner", x => ({ ...x, reply: { ...x.reply!, scope: { ...x.reply!.scope, ownerUserId: 21 } } }), "different-scope"],
  ["another channel", x => ({ ...x, receipt: { ...x.receipt!, scope: { ...x.receipt!.scope, channelPhoneNumberId: "other" } } }), "different-scope"],
  ["another conversation", x => ({ ...x, reply: { ...x.reply!, scope: { ...x.reply!.scope, conversationRef: "other" } } }), "different-scope"],
  ["expired pending operation", x => ({ ...x, request: { ...x.request, now: "2026-12-02T11:00:00Z" } }), "pending-not-resumable"],
  ["revoked access", x => ({ ...x, request: { ...x.request, authorization: "revoked" } }), "pending-not-resumable"],
  ["changed policy revision", x => ({ ...x, request: { ...x.request, policyVersion: "other" } }), "pending-not-resumable"],
  ["a reply observed before the question", x => ({ ...x, reply: { ...x.reply!, receivedAt: "2026-12-02T10:00:59Z" } }), "invalid-time-order"],
  ["same inbound and outbound provider ID", x => ({ ...x, reply: { ...x.reply!, providerMessageId: x.receipt!.providerMessageId } }), "reused-origin"],
  ["reuse of a prior evidence source", x => ({ ...x, reply: { ...x.reply!, sourceRef: x.snapshot.priorSourceRefs[0] } }), "reused-origin"],
];

describe("inactive #1392 WhatsApp question link", () => {
  it.each(["text", "audio_transcript"] as const)("links %s to just the pinned question without side effects", modality => {
    const input = fixture();
    const reply = { ...input.reply!, modality };
    const before = JSON.stringify(input);
    const result = bindR4WhatsAppQuotedReply({ ...input, reply });
    expect(result).toEqual({
      status: "linked-for-clarification",
      operationKey: input.snapshot.pending.operationKey,
      questionRef: input.snapshot.pending.question!.ref,
      questionRevision: input.snapshot.questionRevision,
      questionSourceRef: input.snapshot.questionSourceRef,
      priorSourceRefs: ["fixture:original"],
      questionProviderMessageId: input.receipt!.providerMessageId,
      reply,
    });
    expect(JSON.stringify(input)).toBe(before);
  });

  it.each(rejections)("keeps pending: %s", (_name, mutate, reason) => {
    const input = mutate(fixture());
    const before = JSON.stringify(input);
    expect(bindR4WhatsAppQuotedReply(input)).toEqual({ status: "pending", reason });
    expect(JSON.stringify(input)).toBe(before);
  });
});
