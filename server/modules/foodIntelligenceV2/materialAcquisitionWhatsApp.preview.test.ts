import { describe, expect, it, vi } from "vitest";
import { createHash, createHmac } from "node:crypto";
import { prepareInactiveWhatsAppText, withInactiveVerifiedWhatsAppText, withInactiveVerifiedWhatsAppPost, createInactiveVerifiedWhatsAppClarificationPost, createInactiveVerifiedWhatsAppHeldCapturePost,
  createInactiveVerifiedWhatsAppHeldResumePost, nativeWhatsAppClarificationBindingForReader } from "./materialAcquisitionWhatsApp";
import { createServer, request as httpRequest, type IncomingMessage } from "node:http";
import { gzipSync } from "node:zlib";
import type { AddressInfo } from "node:net";
import express from "express";
import { registerWhatsAppPublicPostRoute } from "../../whatsappPublicRoute";
import { acquireMaterialTurn, acquireInactiveR6HeldSnapshot, digestOriginalMaterialTurn } from "./materialAcquisition";
import { decodeR6HeldSnapshot, type R6HeldSnapshotBytes } from "./r6HeldSnapshot";
import { resolveFoodObservations } from "./resolver";
import { readMaterialContext } from "./materialAcquisitionContext";
import { FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION } from "./contracts";
import { NEUTRAL_LITERAL_METRIC_TEXT, type GovernedLexiconEntry } from "./linguisticComprehension";
import type { InactiveNativeWebClarificationSelection } from "./mealOperationSelection";
import { getWhatsAppPhoneNumberVariants } from "../../dbImplementation";
import { createMaterialSyntheticTransport } from "./materialAcquisitionSyntheticTransport";
import type { WhatsAppConversationMessageRecord, WhatsAppConversationRecord } from "../../repositories/whatsappConversationRepository";
import type { WhatsAppConnectionRecord } from "../../repositories/whatsappRepository";
import { createDrizzleWhatsAppRepository } from "../../repositories/whatsappRepository";
import { createDrizzleWhatsAppConversationRepository } from "../../repositories/whatsappConversationRepository";
import { whatsappConnections, whatsappConversations, whatsappConversationMessages } from "../../../drizzle/schema";
import { bindVerifiedInboundOrigin, consumeVerifiedInboundOrigin, createInactiveVerifiedHttpIngress,
  type VerifiedInboundOriginGrant } from "../whatsapp/verifiedTextIngress";
import { sanitizeSampleForLearning } from "../aiLearningPrivacy";
import { beginVerifiedInboundMessage, claimVerifiedMessageForProcessingState, ensureVerifiedMessageProcessingOwnership,
  releaseVerifiedMessageForRetry, createMessageLifecycleService, withMessageLifecycleService } from "../whatsapp/messageLifecycle";

type AdmissionDeps = Parameters<typeof prepareInactiveWhatsAppText>[1];
type ExecutionDeps = Pick<Parameters<typeof acquireMaterialTurn>[2], "lexicon" | "knowledge" | "syntheticTransport" | "skipCommercialNutritionSearch">;
type FixtureDeps = AdmissionDeps & ExecutionDeps;

// Exercise the actual source adapter and the single existing canonical
// acquisition entrypoint, not a new production execution wrapper.
async function acquireInactiveWhatsAppText(input: Parameters<typeof prepareInactiveWhatsAppText>[0], deps: FixtureDeps) {
  const pinnedExecution: ExecutionDeps = {
    lexicon: deps.lexicon, knowledge: deps.knowledge, syntheticTransport: deps.syntheticTransport,
    skipCommercialNutritionSearch: deps.skipCommercialNutritionSearch,
  };
  const admission = await prepareInactiveWhatsAppText(input, deps);
  if (admission.status === "blocked") return admission;
  try {
    const result = await acquireMaterialTurn(admission.original, admission.authenticatedOwnerUserId, {
      ...pinnedExecution, contextReader: admission.contextReader, sourceReader: admission.sourceReader, now: admission.now,
    });
    return { status: "admitted" as const, result };
  } catch { return { status: "blocked" as const, reason: "acquisition_unavailable" as const }; }
}

async function consumePrepared(admission: Extract<Awaited<ReturnType<typeof prepareInactiveWhatsAppText>>, { status: "admitted" }>,
  state: ReturnType<typeof setup>, clock = admission.now) {
  return acquireMaterialTurn(admission.original, admission.authenticatedOwnerUserId, {
    lexicon: state.deps.lexicon, knowledge: state.deps.knowledge, syntheticTransport: state.deps.syntheticTransport,
    sourceReader: admission.sourceReader, contextReader: admission.contextReader, now: clock,
    skipCommercialNutritionSearch: state.deps.skipCommercialNutritionSearch,
  });
}

const legacy = vi.hoisted(() => vi.fn(() => { throw new Error("V1 forbidden"); }));
vi.mock("../../mealAiExtraction", () => ({ extractWithAi: legacy }));
const key = Buffer.alloc(32, 41); // public synthetic bytes, not a credential
const channel = "synthetic-channel", phone = "5511999990000", messageId = "synthetic-event";
const now = new Date("2026-12-29T21:01:00.000Z");
const occurredAt = new Date("2026-12-29T21:00:00.000Z");
const bodyText = "120 g de pera";
const signed = (payload: unknown) => {
  const rawBody = Buffer.from(JSON.stringify(payload));
  return { rawBody, signature: "sha256=" + createHmac("sha256", key).update(rawBody).digest("hex"), messageId };
};
const message = (patch = {}) => ({
  id: messageId, from: phone, timestamp: String(occurredAt.getTime() / 1000),
  type: "text", text: { body: bodyText }, ...patch,
});
const payload = (messages = [message()], phoneNumberId: string | undefined = channel) => ({
  object: "whatsapp_business_account",
  entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: phoneNumberId }, messages } }] }],
  decoy: { messages: [message({ from: "5511999990001" })] },
});
function row(patch: Partial<WhatsAppConversationMessageRecord> = {}): WhatsAppConversationMessageRecord {
  return {
    id: 10, conversationId: 5, userId: 7, direction: "inbound", channel: "whatsapp",
    externalMessageId: messageId, idempotencyKey: `whatsapp:inbound:${messageId}`, contentType: "text",
    rawTextStored: true, text: bodyText, sanitizedText: null, transcript: null, sanitizedTranscript: null,
    captionText: null, mediaStorageKey: null, mediaMimeType: null, privacyPolicyVersion: "test",
    retentionExpiresAt: new Date("2026-12-30T00:00:00Z"), respondsToMessageId: null,
    occurredAt, processedAt: null, createdAt: occurredAt, updatedAt: occurredAt, ...patch,
  };
}
const conversation: WhatsAppConversationRecord = {
  id: 5, userId: 7, whatsappConnectionId: 2, phoneNumber: phone, status: "active",
  startedAt: new Date("2026-12-29T20:30:00Z"), lastActivityAt: occurredAt, endedAt: null,
  version: 1, createdAt: new Date("2026-12-29T20:30:00Z"), updatedAt: occurredAt,
};
const connection: WhatsAppConnectionRecord = {
  id: 2, userId: 7, phoneNumber: phone, displayName: null, status: "active", createdAt: new Date("2026-12-29T20:30:00Z"), updatedAt: new Date("2026-12-29T20:30:00Z"),
};
const match = {
  kind: "match", matchingEvidence: "exact_variant", foodId: 101, variantId: 102, profileId: 103,
  variantName: "Pera", sourceId: 104, sourceVersion: "source-1", sourceReference: "https://example.org/pera",
  nutrition: { caloriesKcal: 50, proteinG: 1, carbG: 12, fatG: 0.2, basisQuantity: 100, basisUnit: "g" },
  governanceStatus: "verified", portions: [],
} as const;
function setup(text = bodyText, provisionalMiss = false) {
  // External provider fixture from original independent source/operation IDs;
  // no resolver calls to establish expected amount or source span.
  const traceId = "wa-material:" + createHash("sha256")
    .update(JSON.stringify(["trace", 7, channel, 5, 10, messageId])).digest("hex");
  const sourceRef = "acq:" + createHash("sha256").update(JSON.stringify([7, traceId, "text"])).digest("hex");
  const transport = createMaterialSyntheticTransport({
    provisionalMiss,
    selectors: { AI_MEAL_TEXT_PROVIDER: "openai", AI_MEAL_TEXT_MODEL: "gpt-4.1-mini" },
    reports: [JSON.stringify({ textualOccurrences: [{ sourceRef, span: { start: 0, end: text.length } }],
      ocrBlocks: [], visualObservations: [] })],
  });
  const priorTime = new Date(occurredAt.getTime() - 60_000);
  const prior = row({ id: 9, externalMessageId: "synthetic-prior", idempotencyKey: "whatsapp:inbound:synthetic-prior",
    occurredAt: priorTime, text: "earlier-valid-guidance" });
  const deps: FixtureDeps = {
    expectedChannelId: channel, syntheticSigningKey: key, now,
    policy: { effectiveTimeZone: "America/Sao_Paulo",
      revisions: { code: "public", knowledge: "kb", lexicon: "lex", policy: "policy", resolver: "c2" } },
    connections: { findMaterialActiveConnections: vi.fn(async () => [connection]) },
    messages: {
      findMaterialSource: vi.fn(async () => ({ conversation, message: row({ text }) })),
      // Repository boundary fixture includes impossible foreign rows deliberately.
      findMaterialPreviousMessages: vi.fn(async () => [
        prior, { ...prior, id: 8, conversationId: 6, text: "foreign-conversation" },
        { ...prior, id: 7, userId: 8, text: "foreign-owner" },
        { ...prior, id: 10, text: "current-turn" },
        { ...prior, id: 6, occurredAt: now, text: "future-turn" },
        { ...prior, id: 5, retentionExpiresAt: now, text: "expired-prior" },
        { ...prior, id: 4, occurredAt: new Date("2026-12-29T20:29:00Z"), text: "before-scope-origin" },
        { ...prior, id: 3, createdAt: new Date("2026-12-29T20:29:00Z"), text: "before-persistence-origin" },
      ]),
    },
    contextReader: { readSource: vi.fn(async () => ({ entries: [] })) },
    lexicon: { load: vi.fn(async () => []) },
    knowledge: { readLocal: vi.fn(async () => match), readPendingEvidence: vi.fn(async () => null),
      stagePendingEvidence: vi.fn(async () => { throw new Error("Unexpected write"); }) },
    syntheticTransport: transport.handle,
  };
  const noAcquisition = () => {
    expect(transport.observedRequests()).toHaveLength(0);
    expect(deps.contextReader.readSource).not.toHaveBeenCalled();
    expect(deps.messages.findMaterialPreviousMessages).not.toHaveBeenCalled();
    expect(deps.lexicon.load).not.toHaveBeenCalled();
    expect(deps.knowledge.readLocal).not.toHaveBeenCalled();
    expect(deps.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
    expect(legacy).not.toHaveBeenCalled();
  };
  return { deps, transport, noAcquisition };
}

describe("inactive signed WhatsApp textual acquisition", () => {
  it("exact signed ingress + linked owner + persisted turn supports actual R5/C2; prior scope guarded", async () => {
    const state = setup();
    const result = await acquireInactiveWhatsAppText(signed(payload()), state.deps);
    expect(result.status).toBe("admitted");
    if (result.status !== "admitted") throw Error("not admitted");
    expect(result.result.status).toBe("prepared");
    expect(result.result.envelope.ownerUserId).toBe(7);
    expect(result.result.sourceContext.sources[0].rawText).toBe(bodyText);
    expect(result.result.decisions[0].nutrition.consumed?.calories).toBe(60);
    expect(result.result.decisions[0].scalarProof?.profile).toBe("r4-source-exact");
    expect(state.deps.connections.findMaterialActiveConnections).toHaveBeenCalledWith(phone);
    expect(state.deps.messages.findMaterialSource).toHaveBeenCalledWith({ ownerUserId: 7, externalMessageId: messageId, phoneNumber: phone, at: now });
    expect(state.deps.messages.findMaterialPreviousMessages).toHaveBeenCalledWith({
      ownerUserId: 7, conversationId: 5, beforeOccurredAt: occurredAt, beforeId: 10, at: expect.any(Date),
      afterOccurredAt: connection.createdAt, afterCreatedAt: conversation.startedAt,
    });
    const requests = state.transport.observedRequests();
    expect(requests).toHaveLength(1);
    const encoded = JSON.stringify(requests[0]);
    expect(encoded).toContain("earlier-valid-guidance");
    for (const marker of ["foreign-conversation", "foreign-owner", "current-turn", "future-turn", "expired-prior", "before-scope-origin", "before-persistence-origin"])
      expect(encoded).not.toContain(marker);
    expect(state.deps.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
    expect(legacy).not.toHaveBeenCalled();
    // Already consumed synthetic handle cannot dispatch again, no persistent
    // replay/effects claim for a new handle (read-only preparation).
    const repeat = await acquireInactiveWhatsAppText(signed(payload()), state.deps);
    expect(repeat).toEqual({ status: "blocked", reason: "acquisition_unavailable" });
    expect(state.transport.observedRequests()).toHaveLength(1);
  });

  it("composes actual Drizzle repository methods with signed admission and C2 (synthetic DB boundary)", async () => {
    const state = setup();
    const calls: unknown[] = [];
    let messageReads = 0;
    const db = {
      select: () => ({ from(table: unknown) {
        calls.push(table);
        const values = table === whatsappConnections ? [connection] :
          table === whatsappConversations ? [conversation] :
          table === whatsappConversationMessages ? (++messageReads !== 3 ? [row()] :
          [row({ id: 9, externalMessageId: "repo-prior", idempotencyKey: "whatsapp:inbound:repo-prior", text: "repository-prior-guidance", occurredAt: new Date(occurredAt.getTime() - 60_000) })]) : [];
        const chain = { where: () => chain, orderBy: () => chain, limit: async () => values };
        return chain;
      } }),
    };
    const repositoryDeps = { getDb: async () => db, onWarning: vi.fn(), phoneVariants: getWhatsAppPhoneNumberVariants };
    state.deps.connections = createDrizzleWhatsAppRepository(repositoryDeps);
    state.deps.messages = createDrizzleWhatsAppConversationRepository(repositoryDeps);
    const result = await acquireInactiveWhatsAppText(signed(payload()), state.deps);
    expect(result.status).toBe("admitted");
    if (result.status !== "admitted") throw Error("not admitted");
    expect(result.result.decisions[0].nutrition.consumed?.calories).toBe(60);
    expect(calls).toEqual([whatsappConnections, whatsappConversationMessages, whatsappConversations,
      whatsappConversationMessages, whatsappConversations, whatsappConnections, whatsappConversationMessages,
      whatsappConversationMessages, whatsappConversations, whatsappConnections]);
    expect(JSON.stringify(state.transport.observedRequests())).toContain("repository-prior-guidance");
    expect(legacy).not.toHaveBeenCalled();
  });

  it("does not forward duplicate prior identifiers or a current event as historical context", async () => {
    const state = setup();
    const prior = row({ id: 9, externalMessageId: "duplicate-prior", idempotencyKey: "whatsapp:inbound:duplicate-prior",
      text: "duplicated-guide", occurredAt: new Date(occurredAt.getTime() - 60_000) });
    state.deps.messages.findMaterialPreviousMessages = vi.fn(async () => [
      prior, { ...prior, id: 8 }, { ...prior, id: 7, externalMessageId: messageId,
        idempotencyKey: `whatsapp:inbound:${messageId}`, text: "current-event-decoy" },
    ]);
    const result = await acquireInactiveWhatsAppText(signed(payload()), state.deps);
    expect(result.status).toBe("admitted");
    if (result.status !== "admitted") throw Error("not admitted");
    expect(result.result.envelope.contextSources.previousMessage.status).toBe("unavailable");
    expect(JSON.stringify(state.transport.observedRequests())).not.toContain("duplicated-guide");
    expect(JSON.stringify(state.transport.observedRequests())).not.toContain("current-event-decoy");
  });

  it("allows legitimate first event before conversation persistence, but never prior rows before persistence", async () => {
    const state = setup();
    const persistedAt = new Date(occurredAt.getTime() + 10_000);
    state.deps.messages.findMaterialSource = vi.fn(async () => ({
      message: row({ createdAt: persistedAt, updatedAt: persistedAt }),
      conversation: { ...conversation, startedAt: persistedAt, createdAt: persistedAt, lastActivityAt: persistedAt },
    }));
    const result = await acquireInactiveWhatsAppText(signed(payload()), state.deps);
    expect(result.status).toBe("admitted");
    if (result.status !== "admitted") throw Error("not admitted");
    expect(result.result.decisions[0].nutrition.consumed?.calories).toBe(60);
    expect(JSON.stringify(state.transport.observedRequests())).not.toContain("earlier-valid-guidance");
  });

  it("snapshots verified raw input, operation policy and bound reads across async authority lookup", async () => {
    const state = setup();
    state.deps.now = new Date(now);
    const input = signed(payload());
    const expectedRead = state.deps.messages.findMaterialSource;
    state.deps.connections.findMaterialActiveConnections = vi.fn(async () => {
      await Promise.resolve();
      input.rawBody.fill(0);
      state.deps.now.setTime(0);
      state.deps.policy.revisions.lexicon = "mutated-after-await";
      state.deps.messages.findMaterialSource = vi.fn(async () => null);
      state.deps.skipCommercialNutritionSearch = false;
      return [connection];
    });
    const result = await acquireInactiveWhatsAppText(input, state.deps);
    expect(result.status).toBe("admitted");
    if (result.status !== "admitted") throw Error("not admitted");
    expect(result.result.envelope.revisions.lexicon).toBe("lex");
    expect(result.result.sourceContext.sources[0].rawText).toBe(bodyText);
    expect(result.result.decisions[0].nutrition.consumed?.calories).toBe(60);
    expect(expectedRead).toHaveBeenCalled();
    expect(state.deps.messages.findMaterialSource).not.toHaveBeenCalled();
    expect(state.transport.observedRequests()).toHaveLength(1);
    expect(state.transport.observedProvisionalCalls()).toBe(0);
  });

  it("rejects correctly signed invalid UTF-8 and BOM before any authority read", async () => {
    for (const rawBody of [Buffer.from([0xff, 0xfe]), Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]), signed(payload()).rawBody,
    ])]) {
      const state = setup();
      const input = { messageId, rawBody,
        signature: "sha256=" + createHmac("sha256", key).update(rawBody).digest("hex") };
      expect(await acquireInactiveWhatsAppText(input, state.deps)).toEqual({ status: "blocked", reason: "invalid_ingress" });
      expect(state.deps.connections.findMaterialActiveConnections).not.toHaveBeenCalled();
      state.noAcquisition();
    }
  });

  it.each([
    ["missing signature", () => ({ ...signed(payload()), signature: null })],
    ["altered signature", () => ({ ...signed(payload()), signature: "sha256=" + "0".repeat(64) })],
    ["altered bytes", () => ({ ...signed(payload()), rawBody: Buffer.from(JSON.stringify(payload([message({ text: { body: "300 g de pera" } })]))) })],
    ["foreign channel", () => signed(payload([message()], "other"))],
    ["missing channel", () => signed(payload([message()], ""))],
    ["duplicate id", () => signed(payload([message(), message()]))],
    ["nested decoy only", () => signed(payload([]))],
    ["invalid timestamp", () => signed(payload([message({ timestamp: "0" })]))],
    ["media unverified", () => signed(payload([message({ type: "audio", audio: { id: "unverified" } })]))],
    ["hidden extra media", () => signed(payload([message({ video: { id: "unverified" } })]))],
    ["quoted context not admitted", () => signed(payload([message({ context: { id: "quoted" } })]))],
  ] as const)("rejects %s before connection/context/provider", async (_name, input) => {
    const state = setup();
    const result = await acquireInactiveWhatsAppText(input(), state.deps);
    expect(result.status).toBe("blocked");
    expect(state.deps.connections.findMaterialActiveConnections).not.toHaveBeenCalled();
    expect(state.deps.messages.findMaterialSource).not.toHaveBeenCalled();
    state.noAcquisition();
  });

  it.each([
    ["unknown", []],
    ["ambiguous aliases", [connection, { ...connection, id: 3, userId: 8, phoneNumber: phone.slice(2) }]],
    ["nonexact linked alias", [{ ...connection, phoneNumber: phone.slice(2) }]],
    ["inactive", [{ ...connection, status: "disabled" as const }]],
    ["link changed after event", [{ ...connection, updatedAt: now }]],
  ] as const)("rejects %s connection", async (_name, connections) => {
    const state = setup();
    state.deps.connections.findMaterialActiveConnections = vi.fn(async () => [...connections]);
    expect(await acquireInactiveWhatsAppText(signed(payload()), state.deps)).toEqual({ status: "blocked", reason: "connection_unavailable" });
    expect(state.deps.messages.findMaterialSource).not.toHaveBeenCalled();
    state.noAcquisition();
  });

  it.each([
    ["wrong owner", row({ userId: 8 })],
    ["wrong conversation", row({ conversationId: 6 })],
    ["wrong event", row({ externalMessageId: "different-event" })],
    ["altered raw", row({ text: "120 g de pera " })],
    ["unexpected media association", row({ mediaStorageKey: "opaque-media" })],
    ["expired", row({ retentionExpiresAt: now })],
    ["purged", row({ rawTextStored: false, text: null })],
    ["unknown privacy policy", row({ privacyPolicyVersion: null })],
    ["future persistence", row({ createdAt: new Date(now.getTime() + 1000) })],
    ["timestamp mismatch", row({ occurredAt: now })],
    ["already processed", row({ processedAt: now })],
  ] as const)("rejects %s persisted current turn without extraction", async (_name, current) => {
    const state = setup();
    state.deps.messages.findMaterialSource = vi.fn(async () => ({ message: current, conversation }));
    expect((await acquireInactiveWhatsAppText(signed(payload()), state.deps)).status).toBe("blocked");
    state.noAcquisition();
  });

  it.each([
    ["closed conversation", { ...conversation, status: "closed" as const, endedAt: now }],
    ["other phone", { ...conversation, phoneNumber: "5511999999999" }],
    ["other connection", { ...conversation, whatsappConnectionId: 3 }],
    ["lost connection", { ...conversation, whatsappConnectionId: null }],
    ["conversation started after persisted current row", { ...conversation, startedAt: now }],
    ["conversation created after persisted current row", { ...conversation, createdAt: now }],
    ["foreign conversation owner", { ...conversation, userId: 8 }],
  ] as const)("rejects %s even with current row and valid signature", async (_name, candidate) => {
    const state = setup();
    state.deps.messages.findMaterialSource = vi.fn(async () => ({ message: row(), conversation: candidate }));
    expect(await acquireInactiveWhatsAppText(signed(payload()), state.deps)).toEqual({ status: "blocked", reason: "turn_conflict" });
    state.noAcquisition();
  });
  it("fails closed if connection is revoked while prior/current reads were in progress", async () => {
    const state = setup();
    state.deps.connections.findMaterialActiveConnections = vi.fn()
      .mockResolvedValueOnce([connection]).mockResolvedValueOnce([connection]).mockResolvedValueOnce([]);
    const result = await acquireInactiveWhatsAppText(signed(payload()), state.deps);
    expect(result).toEqual({ status: "blocked", reason: "acquisition_unavailable" });
    expect(state.deps.messages.findMaterialPreviousMessages).toHaveBeenCalledTimes(1);
    expect(state.deps.contextReader.readSource).not.toHaveBeenCalled();
    expect(state.deps.lexicon.load).not.toHaveBeenCalled();
    expect(state.transport.observedRequests()).toHaveLength(0);
    expect(state.deps.knowledge.readLocal).not.toHaveBeenCalled();
  });

  it("fails closed if current row changes during prior read", async () => {
    const state = setup();
    state.deps.messages.findMaterialSource = vi.fn()
      .mockResolvedValueOnce({ message: row(), conversation })
      .mockResolvedValueOnce({ message: row(), conversation })
      .mockResolvedValueOnce({ message: row({ processedAt: now }), conversation });
    expect(await acquireInactiveWhatsAppText(signed(payload()), state.deps)).toEqual({ status: "blocked", reason: "acquisition_unavailable" });
    expect(state.deps.messages.findMaterialPreviousMessages).toHaveBeenCalledTimes(1);
    expect(state.deps.contextReader.readSource).not.toHaveBeenCalled();
    expect(state.transport.observedRequests()).toHaveLength(0);
    expect(state.deps.knowledge.readLocal).not.toHaveBeenCalled();
  });

  it.each(["revoked", "processed"] as const)("prepared port revalidates %s authority before any context or execution", async mode => {
    const state = setup();
    const originalConnectionRead = state.deps.connections.findMaterialActiveConnections;
    const originalSourceRead = state.deps.messages.findMaterialSource;
    let stale = false;
    state.deps.connections.findMaterialActiveConnections = vi.fn(async value =>
      stale && mode === "revoked" ? [] : originalConnectionRead(value));
    state.deps.messages.findMaterialSource = vi.fn(async value =>
      stale && mode === "processed" ? { message: row({ processedAt: now }), conversation } : originalSourceRead(value));
    const admission = await prepareInactiveWhatsAppText(signed(payload()), state.deps);
    expect(admission.status).toBe("admitted");
    if (admission.status !== "admitted") throw Error("not admitted");
    expect(state.deps.messages.findMaterialPreviousMessages).not.toHaveBeenCalled();
    const scope = { ownerUserId: 7, traceId: admission.original.operation.traceId,
      conversationRef: admission.original.operation.conversationRef!, turnRef: admission.original.operation.turnRef! };
    expect(await admission.contextReader.readSource("previousMessage", scope, admission.now, occurredAt)).toEqual({ entries: null });
    stale = true;
    await expect(consumePrepared(admission, state)).rejects.toThrow("Material original source");
    state.noAcquisition();
  });

  it("prepared port permits only one scoped consumption, even with a fresh fixture", async () => {
    const state = setup();
    const admission = await prepareInactiveWhatsAppText(signed(payload()), state.deps);
    if (admission.status !== "admitted") throw Error("not admitted");
    expect((await consumePrepared(admission, state)).decisions[0].nutrition.consumed?.calories).toBe(60);
    const second = setup();
    await expect(consumePrepared(admission, second)).rejects.toThrow("Material original source");
    second.noAcquisition();
    const fresh = setup();
    const freshAdmission = await prepareInactiveWhatsAppText(signed(payload()), fresh.deps);
    if (freshAdmission.status !== "admitted") throw Error("not admitted");
    expect((await consumePrepared(freshAdmission, fresh)).decisions[0].nutrition.consumed?.calories).toBe(60);
  });

  it("does not accept a caller-mutated clock and returns a fresh Date per access", async () => {
    const state = setup();
    const admission = await prepareInactiveWhatsAppText(signed(payload()), state.deps);
    if (admission.status !== "admitted") throw Error("not admitted");
    const changedClock = admission.now;
    changedClock.setTime(now.getTime() + 60_000);
    expect(admission.now.getTime()).toBe(now.getTime());
    await expect(consumePrepared(admission, state, changedClock)).rejects.toThrow("Material original source");
    state.noAcquisition();
  });

  it("advances retention with elapsed monotonic time between preparation and consumption", async () => {
    const state = setup();
    state.deps.messages.findMaterialSource = vi.fn(async () => ({
      conversation, message: row({ retentionExpiresAt: new Date(now.getTime() + 2) }),
    }));
    const admission = await prepareInactiveWhatsAppText(signed(payload()), state.deps);
    if (admission.status !== "admitted") throw Error("not admitted");
    await new Promise(resolve => setTimeout(resolve, 20));
    await expect(consumePrepared(admission, state)).rejects.toThrow("Material original source");
    state.noAcquisition();
  });

  it("does not use trimmed or rewritten source to establish original authority", async () => {
    const state = setup();
    expect(await acquireInactiveWhatsAppText(signed(payload([message({ text: { body: " " + bodyText } })])), state.deps))
      .toEqual({ status: "blocked", reason: "turn_conflict" });
    state.noAcquisition();
  });
});

const nativeLifecycle = { beginVerifiedInboundMessage, claimVerifiedMessageForProcessingState,
  ensureVerifiedMessageProcessingOwnership, releaseVerifiedMessageForRetry };
type NativeLoss = "none" | "context-once" | "lexical" | "after-dispatch" | "local-lookup" | "pending-lookup";
function nativeFixture(loss: NativeLoss = "none", text = bodyText) {
  const state = setup(text, loss === "pending-lookup");
  let lost = false, heartbeat = 0;
  let persisted: WhatsAppConversationMessageRecord | null = null;
  const repository = {
    // Only the DB boundary is doubled here; grant consumption/binding and
    // actual canonical/native ALS claim/fence are exercised.
    beginVerifiedInboundMessage: vi.fn(async (grant: VerifiedInboundOriginGrant) => {
      const origin = consumeVerifiedInboundOrigin(grant);
      if (!origin) return null;
      const projection = sanitizeSampleForLearning({ kind: "raw_message", purpose: "operation",
        text: origin.text, origin: "whatsapp-conversation-repository", createdAt: new Date(origin.occurredAtMs).toISOString() });
      if (projection.text !== origin.text) return null;
      persisted = row({ rawTextStored: false, text: null, sanitizedText: projection.text,
        privacyPolicyVersion: projection.metadata.policyVersion, retentionExpiresAt: new Date(projection.metadata.expiresAt!) });
      const result = { message: persisted, wasNewInsert: true };
      return bindVerifiedInboundOrigin(grant, result) ? result : null;
    }),
    markProcessed: vi.fn(), appendMessage: vi.fn(), linkDomainRecord: vi.fn(), linkResponse: vi.fn(),
  };
  const claimState = { token: null as string | null };
  const claims = {
    claimStaleUnprocessedMessage: vi.fn(async () => false),
    claimUnprocessedMessage: vi.fn(async (_id: number, token: string) => {
      claimState.token = token;
      return { state: "claimed" as const, ownerToken: token };
    }),
    heartbeatOwnedUnprocessedMessage: vi.fn(async (_id: number, token: string) => {
      heartbeat++;
      // A single observed loss during the context phase must latch even if
      // subsequent DB heartbeat calls would again report success.
      if (loss === "context-once" && heartbeat === 8) return false;
      if (loss === "after-dispatch" && state.transport.observedRequests().length) lost = true;
      return !lost && claimState.token === token;
    }),
    releaseOwnedUnprocessedMessage: vi.fn(async (_id: number, token: string) => {
      if (claimState.token !== token) return false;
      claimState.token = null; return true;
    }),
  };
  const service = createMessageLifecycleService({ conversationRepository: repository as never,
    processingClaimRepository: claims, ownerTokenFactory: () => "native-dry-run" });
  const prior = row({ id: 9, externalMessageId: "native-prior", idempotencyKey: "whatsapp:inbound:native-prior",
    rawTextStored: false, text: null, sanitizedText: "prior-projection-only",
    occurredAt: new Date(occurredAt.getTime() - 60_000) });
  const verifiedDeps = { ...state.deps, messages: { ...state.deps.messages,
    findVerifiedMaterialSource: vi.fn(async () => persisted ? { message: persisted, conversation } : null),
    findVerifiedMaterialPreviousMessages: vi.fn(async () => [prior]),
  } };
  if (loss === "lexical") state.deps.lexicon.load = vi.fn(async () => { lost = true; return []; });
  if (loss === "local-lookup") state.deps.knowledge.readLocal = vi.fn(async () => { lost = true; return match; });
  if (loss === "pending-lookup") {
    state.deps.knowledge.readLocal = vi.fn(async () => ({ kind: "miss" as const, reason: "not_found" as const }));
    state.deps.knowledge.readPendingEvidence = vi.fn(async () => { lost = true; return null; });
    state.deps.syntheticTransport = state.transport.handle;
    state.deps.skipCommercialNutritionSearch = false;
  }
  async function run() {
    return withMessageLifecycleService(service, () => withInactiveVerifiedWhatsAppText(
      signed(payload()), verifiedDeps, nativeLifecycle, admission => consumePrepared(admission, state),
    ));
  }
  return { state, repository, claims, service, verifiedDeps, run, get heartbeat() { return heartbeat; } };
}

describe("native verified lifecycle to canonical C2 (synthetic persistence boundary)", () => {
  it("uses one signed grant, native persistent owner and actual C2, no legacy/processed/domain/outbound effects", async () => {
    const fixture = nativeFixture();
    const result = await fixture.run();
    expect(result.status).toBe("diagnostic");
    if (result.status !== "diagnostic") throw Error("not diagnostic");
    expect(result.result.decisions[0].nutrition.consumed?.calories).toBe(60);
    expect(result.result.sourceContext.sources[0].rawText).toBe(bodyText);
    expect(JSON.stringify(fixture.state.transport.observedRequests())).toContain("[contexto sanitizado] prior-projection-only");
    expect(fixture.state.transport.observedRequests()).toHaveLength(1);
    expect(fixture.claims.releaseOwnedUnprocessedMessage).toHaveBeenCalledWith(10, "native-dry-run");
    expect(fixture.repository.markProcessed).not.toHaveBeenCalled();
    expect(fixture.repository.linkDomainRecord).not.toHaveBeenCalled();
    expect(fixture.repository.appendMessage).not.toHaveBeenCalled();
    expect(fixture.repository.linkResponse).not.toHaveBeenCalled();
    expect(legacy).not.toHaveBeenCalled();
  });

  it.each(["context-once", "lexical", "after-dispatch", "local-lookup", "pending-lookup"] as const)(
    "fails closed on ownership loss in %s, never continues downstream", async mode => {
      const fixture = nativeFixture(mode);
      const result = await fixture.run();
      expect(result.status).toBe("blocked");
      const requests = fixture.state.transport.observedRequests();
      if (mode === "context-once" || mode === "lexical") expect(requests).toHaveLength(0);
      if (mode === "context-once") expect(fixture.state.deps.lexicon.load).not.toHaveBeenCalled();
      if (mode === "context-once" || mode === "lexical" || mode === "after-dispatch")
        expect(fixture.state.deps.knowledge.readLocal).not.toHaveBeenCalled();
      if (mode === "local-lookup") {
        expect(fixture.state.deps.knowledge.readLocal).toHaveBeenCalledTimes(1);
        expect(fixture.state.deps.knowledge.readPendingEvidence).not.toHaveBeenCalled();
      }
      if (mode === "pending-lookup") expect(fixture.state.deps.knowledge.readPendingEvidence).toHaveBeenCalledTimes(1);
      if (mode === "after-dispatch") expect(requests).toHaveLength(1);
      expect(fixture.state.transport.observedProvisionalCalls()).toBe(0);
      expect(fixture.repository.markProcessed).not.toHaveBeenCalled();
      expect(fixture.repository.linkDomainRecord).not.toHaveBeenCalled();
      expect(legacy).not.toHaveBeenCalled();
    });

  it.each(["wrapper", "foreign"] as const)("rejects %s reader in the native scope before origin or context", async mode => {
    const fixture = nativeFixture();
    const foreign = setup();
    const other = await prepareInactiveWhatsAppText(signed(payload()), foreign.deps);
    if (other.status !== "admitted") throw Error("read-only preparation failed");
    const readerCall = vi.fn(other.sourceReader.readOriginalTurn.bind(other.sourceReader));
    const result = await withMessageLifecycleService(fixture.service, () => withInactiveVerifiedWhatsAppText(
      signed(payload()), fixture.verifiedDeps, nativeLifecycle, async admission => {
        const reader = mode === "wrapper"
          ? { readOriginalTurn: vi.fn(admission.sourceReader.readOriginalTurn.bind(admission.sourceReader)) }
          : { readOriginalTurn: readerCall };
        try {
          return await consumePrepared({ ...admission, sourceReader: reader }, fixture.state);
        } finally { expect(reader.readOriginalTurn).not.toHaveBeenCalled(); }
      },
    ));
    expect(result.status).toBe("blocked");
    expect(fixture.state.deps.contextReader.readSource).not.toHaveBeenCalled();
    expect(fixture.state.deps.lexicon.load).not.toHaveBeenCalled();
    expect(fixture.state.transport.observedRequests()).toHaveLength(0);
    expect(fixture.state.deps.knowledge.readLocal).not.toHaveBeenCalled();
  });

  it("rejects a verified reader saved after claim release even with a fresh synthetic transport", async () => {
    const fixture = nativeFixture();
    let retained: Extract<Awaited<ReturnType<typeof prepareInactiveWhatsAppText>>, { status: "admitted" }> | undefined;
    const result = await withMessageLifecycleService(fixture.service, () => withInactiveVerifiedWhatsAppText(
      signed(payload()), fixture.verifiedDeps, nativeLifecycle, async admission => { retained = admission; return "not executed"; },
    ));
    expect(result.status).toBe("diagnostic");
    expect(retained).toBeDefined();
    const fresh = setup();
    await expect(consumePrepared(retained!, fresh)).rejects.toThrow();
    fresh.noAcquisition();
    expect(fixture.state.transport.observedRequests()).toHaveLength(0);
    const previousReads = fixture.verifiedDeps.messages.findVerifiedMaterialSource.mock.calls.length;
    const next = nativeFixture();
    const rejected = await withMessageLifecycleService(next.service, () => withInactiveVerifiedWhatsAppText(
      signed(payload()), next.verifiedDeps, nativeLifecycle, admission =>
        consumePrepared({ ...admission, sourceReader: retained!.sourceReader }, next.state),
    ));
    expect(rejected.status).toBe("blocked");
    expect(fixture.verifiedDeps.messages.findVerifiedMaterialSource).toHaveBeenCalledTimes(previousReads);
    expect(next.state.deps.contextReader.readSource).not.toHaveBeenCalled();
    expect(next.state.deps.lexicon.load).not.toHaveBeenCalled();
    expect(next.state.transport.observedRequests()).toHaveLength(0);
  });
});


describe("H06: isolated real POST to native verified source", () => {
  it("uses exact signed JSON bytes and canonical channel hierarchy before native lifecycle, never body reconstruction", async () => {
    const fixture = nativeFixture(), ingress = createInactiveVerifiedHttpIngress();
    const observed: Array<{ status: string; reason?: string }> = [];
    const accepted: Array<Awaited<ReturnType<typeof consumePrepared>>> = [];
    const app = express();
    registerWhatsAppPublicPostRoute(app, {
      runtimeBootId: "synthetic-r5-native-post",
      observeIngress: (_req, _res, next) => next(),
      webhookRateLimit: (_req, _res, next) => next(),
      inactiveVerifiedIngress: ingress,
      async handle(req, res) {
        const run = () => withMessageLifecycleService(fixture.service, () =>
          withInactiveVerifiedWhatsAppPost({ ingress, request: req }, fixture.verifiedDeps, nativeLifecycle,
            async admission => {
              await expect(acquireMaterialTurn(admission.original, admission.authenticatedOwnerUserId, {
                sourceReader: admission.sourceReader, contextReader: admission.contextReader, now: admission.now,
                lexicon: fixture.state.deps.lexicon, knowledge: fixture.state.deps.knowledge,
                materialContractVersion: FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION,
                skipCommercialNutritionSearch: true, syntheticTransport: fixture.state.deps.syntheticTransport,
                neutralLiteralMetric: NEUTRAL_LITERAL_METRIC_TEXT,
              })).rejects.toThrow("Native neutral literal mode mismatch");
              expect(fixture.state.deps.lexicon.load).not.toHaveBeenCalled();
              expect(fixture.state.transport.observedRequests()).toHaveLength(0);
              return consumePrepared(admission, fixture.state);
            }));
        const result = await run();
        observed.push(result.status === "blocked" ? result : { status: result.status });
        if (result.status === "diagnostic") {
          accepted.push(result.result);
          // The same physical parser capture cannot be consumed twice.
          const replay = await run();
          expect(replay).toEqual({ status: "blocked", reason: "invalid_ingress" });
        }
        res.status(204).end();
      },
    });
    const server = createServer(app);
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    try {
      const address = server.address() as AddressInfo;
      const url = `http://127.0.0.1:${address.port}/api/whatsapp/webhook`;
      const canonical = payload(), base = Buffer.from(JSON.stringify(canonical));
      const signature = (raw: Buffer) => "sha256=" + createHmac("sha256", key).update(raw).digest("hex");
      const post = (raw: Buffer, signatures: string[] = [signature(raw)], extra: string[] = []) => new Promise<number>((resolve, reject) => {
        // Raw header arrays preserve physical duplicate signature lines.
        // Node does not synthesize Host for this form; HTTP/1.1 needs it.
        const headers = ["Host", `127.0.0.1:${address.port}`, "Content-Type", "application/json",
          "Content-Length", String(raw.length),
          ...signatures.flatMap(value => ["X-Hub-Signature-256", value]), ...extra];
        const req = httpRequest(url, { method: "POST", headers }, res => {
          res.resume(); res.once("end", () => resolve(res.statusCode!));
        });
        req.once("error", reject); req.end(raw);
      });
      const validChange = canonical.entry[0].changes[0];
      const other = { ...validChange, value: { metadata: { phone_number_id: "foreign-synthetic-channel" },
        messages: [message({ id: "foreign-event", from: "5511999990001", text: { body: "80 g de ameixa" } })] } };
      const neg = [
        // Historical indexing is distinct from native signed authority.
        { entry: canonical.entry },
        { ...canonical, entry: [], messages: [message()] },
        { ...canonical, entry: [{ payload: { changes: [validChange] } }] },
        { ...canonical, entry: "not-an-entry-array" },
        { ...canonical, entry: [{ changes: [{ ...validChange, value: { ...validChange.value, messages: "not-an-array" } }] }] },
        { ...canonical, entry: [], debug: JSON.stringify(canonical) },
        { ...canonical, metadata: { phone_number_id: channel }, entry: [{ changes: [other] }] },
        payload([message(), message()]),
        payload([message(), message({ id: "other-same-channel" })]),
        { ...canonical, entry: [{ changes: [{ ...other, value: { ...other.value, messages: [message()] } }, validChange] }] },
      ];
      for (const body of neg) {
        expect(await post(Buffer.from(JSON.stringify(body)))).toBe(204);
        expect(observed.at(-1)).toEqual({ status: "blocked", reason: "invalid_ingress" });
      }
      const pretty = Buffer.from(JSON.stringify(canonical, null, 2) + "\n");
      expect(await post(pretty, [signature(base)])).toBe(204);
      expect(observed.at(-1)?.status).toBe("blocked");
      expect(await post(base, [])).toBe(204);
      expect(observed.at(-1)?.status).toBe("blocked");
      expect(await post(base, [signature(base), signature(base)])).toBe(204);
      expect(observed.at(-1)?.status).toBe("blocked");
      const compressed = gzipSync(base), beforeCompressed = observed.length;
      expect(await post(compressed, [signature(compressed)], ["Content-Encoding", "gzip"])).toBe(415);
      expect(observed).toHaveLength(beforeCompressed);
      fixture.state.noAcquisition();
      expect(fixture.verifiedDeps.connections.findMaterialActiveConnections).not.toHaveBeenCalled();
      expect(fixture.repository.beginVerifiedInboundMessage).not.toHaveBeenCalled();
      expect(fixture.claims.claimUnprocessedMessage).not.toHaveBeenCalled();
      expect(fixture.verifiedDeps.messages.findVerifiedMaterialSource).not.toHaveBeenCalled();

      // Same canonical message in a later entry/change, with distinct
      // foreign channel and nested decoys. Exact whitespace is HMAC-bound;
      // reserializing req.body would fail this positive.
      const anotherForeign = { ...other, value: { ...other.value,
        messages: [message({ id: "another-foreign", from: "5511999990001" })] } };
      const reordered = { ...canonical, entry: [
        { changes: [other] },
        { metadata: { phone_number_id: "decoy-root" }, changes: [anotherForeign, validChange] },
      ], debug: { messages: [message({ from: "5511999990001" })] } };
      const raw = Buffer.from(JSON.stringify(reordered, null, 2) + "\n");
      expect(await post(raw)).toBe(204);
      expect(observed.at(-1)).toEqual({ status: "diagnostic" });
      expect(accepted).toHaveLength(1);
      const material = accepted[0];
      expect(material.sourceContext.sources[0].rawText).toBe(bodyText);
      expect(material.decisions).toHaveLength(1);
      expect(material.decisions[0].nutrition.consumed?.calories).toBe(60);
      expect(material.decisions[0].scalarProof?.profile).toBe("r4-source-exact");
      expect(fixture.repository.beginVerifiedInboundMessage).toHaveBeenCalledTimes(1);
      expect(fixture.claims.claimUnprocessedMessage).toHaveBeenCalledTimes(1);
      expect(fixture.claims.releaseOwnedUnprocessedMessage).toHaveBeenCalledTimes(1);
      expect(fixture.state.transport.observedRequests()).toHaveLength(1);
      expect(JSON.stringify(fixture.state.transport.observedRequests())).not.toContain("ameixa");
      expect(fixture.repository.markProcessed).not.toHaveBeenCalled();
      expect(fixture.repository.linkDomainRecord).not.toHaveBeenCalled();
      expect(fixture.repository.linkResponse).not.toHaveBeenCalled();
      expect(legacy).not.toHaveBeenCalled();
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });
});

describe("H06: inactive selected WhatsApp clarification over actual signed POST", () => {
  it.each(["positive", "alternate-adapter", "wrong-source", "foreign-turn", "foreign-connection", "foreign-conversation", "foreign-owner", "expired", "independent", "measured", "missing-role", "lost-claim", "released-reader"] as const)(
    "uses the actual selected source and owned snapshot: %s", async mode => {
      const raw = mode === "independent" ? "80 g de Nabo" :
        mode === "measured" ? "80 g de Nabo com 5 g de Pera" : "80 g de Nabo com Pera";
      const fixture = nativeFixture(mode === "lost-claim" ? "after-dispatch" : "none", raw), ingress = createInactiveVerifiedHttpIngress();
      const role = (term: string, id: number): GovernedLexiconEntry => ({
        id, term, normalizedTerm: term.toLowerCase(), kind: "alias_surface", targetType: "food_variant", targetRef: String(id + 100),
        locale: "pt-BR", scope: "user", userId: 7, source: "user_confirmed", status: "active",
        confidence: 1, requiresClarification: false, current: true, validFrom: null, validTo: null,
      });
      const entries = [role("Nabo", 301), ...(mode === "missing-role" ? [] : [role("Pera", 302)])];
      const lexicon = { load: vi.fn(async () => structuredClone(entries)) };
      const alternate = { load: vi.fn(async () => structuredClone(entries)) };
      const selection: InactiveNativeWebClarificationSelection = {
        mode: "bound-unmeasured-affirmation", ownerUserId: mode === "foreign-owner" ? 8 : 7,
        sourceTextSha256: createHash("sha256").update(mode === "wrong-source" ? "unrelated" : raw).digest("hex"),
        timeZone: "America/Sao_Paulo", selectedAtUtc: new Date(now.getTime() - 2000).toISOString(),
        expiresAtUtc: new Date(now.getTime() + (mode === "expired" ? -1 : 600000)).toISOString(),
        operation: { action: "add_items_to_meal", targetMeal: "Almoço", date: "2026-12-29" },
        scheduleRevision: "fixture-schedule-v1",
        schedule: { ownerUserId: mode === "foreign-owner" ? 8 : 7, revision: "fixture-schedule-v1", entries: [{ mealLabel: "Almoço", enabled: true }] },
      };
      const origin = { channelId: channel, messageId: mode === "foreign-turn" ? "different-event" : messageId,
        connectionId: mode === "foreign-connection" ? 3 : 2,
        conversationId: mode === "foreign-conversation" ? 6 : 5 };
      const retainedVerifier: Array<() => Promise<string | null>> = [];
      const consume = vi.fn(async (admission: Extract<Awaited<ReturnType<typeof prepareInactiveWhatsAppText>>, { status: "admitted" }>) => {
        // A composition created while this actual signed grant is live cannot
        // replace the pre-verified lexical adapter or selected operation.
        expect(() => createInactiveVerifiedWhatsAppClarificationPost(
          fixture.verifiedDeps, nativeLifecycle, alternate, selection, origin, async () => null)).toThrow();
        if (mode === "released-reader") {
          const op = admission.original.operation;
          const originalDigest = digestOriginalMaterialTurn(admission.original);
          const scope = { ownerUserId: op.ownerUserId, traceId: op.traceId,
            conversationRef: op.conversationRef!, turnRef: op.turnRef! };
          expect(await admission.sourceReader.readOriginalTurn({ ...scope, admissionAtUtc: admission.now.toISOString() }))
            .toMatchObject({ sha256: originalDigest });
          const context = await readMaterialContext(admission.contextReader, scope, admission.now, new Date(admission.original.occurredAtUtc));
          const bound = nativeWhatsAppClarificationBindingForReader(admission.sourceReader);
          if (!bound) throw Error("actual native WA binding required");
          const owned = await bound.loadSnapshot();
          const proof = { originalDigest, operation: { ...op, contextSources: context.contextSources },
            sourceRef: "acq:" + createHash("sha256").update(JSON.stringify([7, op.traceId, "text"])).digest("hex"),
            rawText: raw, lexicalAtUtc: admission.now.toISOString() };
          expect(await bound.snapshotDigest(proof, owned.reader)).toBe(createHash("sha256").update(JSON.stringify(entries)).digest("hex"));
          retainedVerifier.push(() => bound.snapshotDigest(proof, owned.reader));
          return { proposal: undefined };
        }
        if (mode === "positive") {
          await expect(acquireInactiveR6HeldSnapshot(admission, {
            sourceReader: admission.sourceReader, contextReader: admission.contextReader, now: admission.now,
            lexicon, knowledge: fixture.state.deps.knowledge,
            materialContractVersion: FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION,
            skipCommercialNutritionSearch: true, syntheticTransport: fixture.state.deps.syntheticTransport,
          })).rejects.toThrow("Native R6 held capture authority");
          await expect(acquireMaterialTurn(admission.original, admission.authenticatedOwnerUserId, {
            sourceReader: admission.sourceReader, contextReader: admission.contextReader, now: admission.now,
            lexicon, knowledge: fixture.state.deps.knowledge,
            materialContractVersion: FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION,
            skipCommercialNutritionSearch: true, syntheticTransport: fixture.state.deps.syntheticTransport,
            neutralLiteralMetric: NEUTRAL_LITERAL_METRIC_TEXT,
          })).rejects.toThrow("Native neutral literal mode mismatch");
          expect(lexicon.load).not.toHaveBeenCalled();
          expect(fixture.state.transport.observedRequests()).toHaveLength(0);
        }
        const result = await acquireMaterialTurn(admission.original, admission.authenticatedOwnerUserId, {
          sourceReader: admission.sourceReader, contextReader: admission.contextReader, now: admission.now,
          lexicon: mode === "alternate-adapter" ? alternate : lexicon,
          knowledge: fixture.state.deps.knowledge,
          materialContractVersion: FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION,
          skipCommercialNutritionSearch: true, syntheticTransport: fixture.state.deps.syntheticTransport,
        });
        const proposal = "clarificationProposal" in result ? result.clarificationProposal : undefined;
        if (mode === "positive") {
          expect(result.status).toBe("prepared");
          expect(result.observations).toHaveLength(1);
          expect(result.decisions).toHaveLength(1);
          expect(proposal).toMatchObject({
            operationKey: result.envelope.idempotencyKey, ownerUserId: 7, traceId: result.envelope.traceId,
            operation: selection.operation, reason: "quantity_missing",
            owner: { literal: "Nabo", anchor: { span: { start: 8, end: 12 } } },
            ingredient: { literal: "Pera", anchor: { span: { start: 17, end: 21 } } },
          });
          expect(result.envelope.idempotencyKey).toBe("wa-material:" + createHash("sha256")
            .update(JSON.stringify(["idempotency", 7, channel, messageId])).digest("hex"));
          expect(proposal).not.toHaveProperty("questionRef");
          expect(proposal).not.toHaveProperty("receipt");
          expect(result.observations[0].quantityHints).toMatchObject({ value: 80, unit: "g" });
          expect(result.observations[0].materialClaims).toHaveLength(1);
          expect(result.observations[0].materialClaims[0]).toMatchObject({ kind: "ingredient", binding: { status: "bound" }, amount: null });
          expect(result.decisions[0]).toMatchObject({
            materialState: "held", scalarProof: { profile: "r6-lexical-source-exact",
              lexiconSnapshotDigest: createHash("sha256").update(JSON.stringify(entries)).digest("hex") },
          });
          expect(result.decisions[0].status).toBe("unknown");
          expect(result.decisions[0].nextAction).toBe("clarify");
          expect(result.decisions[0].quantity.grams).toBeNull();
          expect(result.decisions[0].quantity.value).toBeNull();
          expect(result.decisions[0].identity.variantId).toBeNull();
          expect(result.decisions[0].nutrition.consumed).toBeNull();
          const replay = () => resolveFoodObservations(result.observations,
            { sourceContext: result.sourceContext, envelope: result.envelope, authenticatedOwnerUserId: 7 },
            fixture.state.deps.knowledge, {
              materialContractVersion: FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION, skipCommercialNutritionSearch: true,
              scalarAuthority: { now: admission.now, lexicon: alternate,
                nativeOriginalText: { reader: admission.sourceReader, originalDigest: digestOriginalMaterialTurn(admission.original) } },
            });
          await expect(replay()).rejects.toThrow("Native lexical snapshot authority");
        } else expect(proposal).toBeUndefined();
        return { result, proposal };
      });
      const handlePost = createInactiveVerifiedWhatsAppClarificationPost(fixture.verifiedDeps,
        nativeLifecycle, lexicon, selection, origin, consume);
      const observed: Array<Awaited<ReturnType<typeof handlePost>>> = [];
      const app = express();
      registerWhatsAppPublicPostRoute(app, {
        runtimeBootId: "synthetic-r6-native-clarification-post",
        observeIngress: (_req, _res, next) => next(), webhookRateLimit: (_req, _res, next) => next(),
        inactiveVerifiedIngress: ingress,
        async handle(req, res) {
          observed.push(await withMessageLifecycleService(fixture.service,
            () => handlePost({ ingress, request: req })));
          // The preparation itself is single-use, even if the first input
          // failed. No new verified grant can inherit this selection.
          observed.push(await withMessageLifecycleService(fixture.service,
            () => handlePost({ ingress, request: req })));
          res.status(204).end();
        },
      });
      const server = createServer(app);
      await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
      try {
        const address = server.address() as AddressInfo;
        const body = Buffer.from(JSON.stringify(payload([message({ text: { body: raw } })]), null, 2));
        const httpStatus = await new Promise<number>((resolve, reject) => {
          const req = httpRequest(`http://127.0.0.1:${address.port}/api/whatsapp/webhook`, {
            method: "POST", headers: { "Content-Type": "application/json", "Content-Length": body.length,
              "X-Hub-Signature-256": "sha256=" + createHmac("sha256", key).update(body).digest("hex") },
          }, res => { res.resume(); res.once("end", () => resolve(res.statusCode!)); });
          req.once("error", reject); req.end(body);
        });
        expect(httpStatus).toBe(204);
        const [diagnostic, replay] = observed;
        expect(observed).toHaveLength(2);
        expect(replay).toEqual({ status: "blocked", reason: "claim_unavailable" });
        if (mode === "released-reader") {
          expect(diagnostic?.status).toBe("diagnostic");
          expect(retainedVerifier).toHaveLength(1);
          expect(await retainedVerifier[0]()).toBeNull();
        }
        if (mode === "positive") {
          expect(diagnostic?.status).toBe("diagnostic");
          expect(diagnostic?.status === "diagnostic" && diagnostic.result.proposal).toBeDefined();
          expect(lexicon.load).toHaveBeenCalledTimes(1);
        } else {
          expect(diagnostic?.status === "blocked" ||
            diagnostic?.status === "diagnostic" && !diagnostic.result.proposal).toBe(true);
        }
        const beforeClaimRejected = mode === "wrong-source" || mode === "foreign-turn" || mode === "expired" ||
          mode === "foreign-owner" || mode === "foreign-connection";
        if (beforeClaimRejected) {
          expect(diagnostic).toEqual({ status: "blocked", reason: "turn_conflict" });
          expect(consume).not.toHaveBeenCalled();
          expect(fixture.repository.beginVerifiedInboundMessage).not.toHaveBeenCalled();
          expect(fixture.claims.claimUnprocessedMessage).not.toHaveBeenCalled();
        }
        if (mode === "foreign-conversation") {
          expect(diagnostic).toEqual({ status: "blocked", reason: "turn_conflict" });
          expect(consume).not.toHaveBeenCalled();
          expect(fixture.repository.beginVerifiedInboundMessage).toHaveBeenCalledTimes(1);
          expect(fixture.claims.claimUnprocessedMessage).toHaveBeenCalledTimes(1);
        }
        if (mode === "alternate-adapter" || beforeClaimRejected || mode === "foreign-conversation")
          expect(lexicon.load).not.toHaveBeenCalled();
        if (mode === "lost-claim") {
          expect(diagnostic?.status).toBe("blocked");
          expect(fixture.state.transport.observedRequests()).toHaveLength(1);
        }
        expect(alternate.load).not.toHaveBeenCalled();
        expect(fixture.state.deps.knowledge.readLocal).not.toHaveBeenCalled();
        expect(fixture.state.deps.knowledge.readPendingEvidence).not.toHaveBeenCalled();
        expect(fixture.state.deps.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
        expect(fixture.repository.markProcessed).not.toHaveBeenCalled();
        expect(fixture.repository.linkDomainRecord).not.toHaveBeenCalled();
        expect(fixture.repository.appendMessage).not.toHaveBeenCalled();
        expect(fixture.repository.linkResponse).not.toHaveBeenCalled();
        expect(fixture.claims.releaseOwnedUnprocessedMessage).toHaveBeenCalledTimes(
          beforeClaimRejected ? 0 : 1);
        expect(legacy).not.toHaveBeenCalled();
      } finally {
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      }
    });
});

describe("internal canonical R6 held snapshot, native authorization only", () => {
  const raw = "80 g de Nabo com Pera";
  const role = (term: string, id: number): GovernedLexiconEntry => ({
    id, term, normalizedTerm: term.toLowerCase(), kind: "alias_surface", targetType: "food_variant", targetRef: String(id + 100),
    locale: "pt-BR", scope: "user", userId: 7, source: "user_confirmed", status: "active",
    confidence: 1, requiresClarification: false, current: true, validFrom: null, validTo: null,
  });
  const entries = [role("Nabo", 301), role("Pera", 302)];
  const hash = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
  const selection: InactiveNativeWebClarificationSelection = {
    mode: "bound-unmeasured-affirmation", ownerUserId: 7, sourceTextSha256: hash(raw),
    timeZone: "America/Sao_Paulo", selectedAtUtc: new Date(now.getTime() - 2000).toISOString(),
    expiresAtUtc: new Date(now.getTime() + 10_000).toISOString(),
    operation: { action: "add_items_to_meal", targetMeal: "Almoço", date: "2026-12-29" },
    scheduleRevision: "fixture-schedule-v1",
    schedule: { ownerUserId: 7, revision: "fixture-schedule-v1", entries: [{ mealLabel: "Almoço", enabled: true }] },
  };
  const origin = { channelId: channel, messageId, connectionId: 2, conversationId: 5 };
  const make = (at: Date) => {
    const f = nativeFixture("none", raw);
    f.verifiedDeps.now = at;
    f.verifiedDeps.messages.findVerifiedMaterialPreviousMessages.mockResolvedValue([]);
    return f;
  };
  async function post<T>(fixture: ReturnType<typeof nativeFixture>,
    handle: (input: { ingress: ReturnType<typeof createInactiveVerifiedHttpIngress>; request: IncomingMessage }) => Promise<T>) {
    const ingress = createInactiveVerifiedHttpIngress(), observed: T[] = [], app = express();
    registerWhatsAppPublicPostRoute(app, {
      runtimeBootId: "synthetic-r6-held-snapshot", observeIngress: (_req, _res, next) => next(),
      webhookRateLimit: (_req, _res, next) => next(), inactiveVerifiedIngress: ingress,
      async handle(req, res) {
        observed.push(await withMessageLifecycleService(fixture.service, () => handle({ ingress, request: req })));
        // The internal snapshot never enters the public response.
        res.status(204).end();
      },
    });
    const server = createServer(app);
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    try {
      const address = server.address() as AddressInfo;
      const body = Buffer.from(JSON.stringify(payload([message({ text: { body: raw } })]), null, 2));
      expect(await new Promise<number>((resolve, reject) => {
        const req = httpRequest(`http://127.0.0.1:${address.port}/api/whatsapp/webhook`, {
          method: "POST", headers: { "Content-Type": "application/json", "Content-Length": body.length,
            "X-Hub-Signature-256": "sha256=" + createHmac("sha256", key).update(body).digest("hex") },
        }, res => { res.resume(); res.once("end", () => resolve(res.statusCode!)); });
        req.once("error", reject); req.end(body);
      })).toBe(204);
      expect(observed).toHaveLength(1);
      return observed[0];
    } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  }

  it.each(["positive", "wrong-digest", "unknown-profile", "unknown-version", "noncanonical-bytes", "foreign-record", "foreign-selection",
    "expired-original", "changed-operation", "lexicon-revoked", "lexicon-unavailable", "source-revoked", "read-unavailable", "changed-context"] as const)(
    "captures once, reauthorizes without a producer rerun: %s", async mode => {
      const first = make(now), firstLexicon = { load: vi.fn(async () => structuredClone(entries)) };
      const captured = await post(first, createInactiveVerifiedWhatsAppHeldCapturePost(first.verifiedDeps,
        nativeLifecycle, firstLexicon, selection, origin, async admitted => {
          const result = await acquireInactiveR6HeldSnapshot(admitted, {
            sourceReader: admitted.sourceReader, contextReader: admitted.contextReader, now: admitted.now,
            materialContractVersion: FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION,
            skipCommercialNutritionSearch: true, lexicon: firstLexicon, syntheticTransport: first.state.deps.syntheticTransport,
            knowledge: first.state.deps.knowledge,
          });
          return result;
        }));
      if (captured.status !== "diagnostic") throw Error("actual native R6 capture unavailable");
      expect(firstLexicon.load).toHaveBeenCalledTimes(1);
      expect(first.state.transport.observedRequests()).toHaveLength(1);
      const original = captured.result, originalRecord = decodeR6HeldSnapshot(original);
      expect(originalRecord.held.clarificationProposal).toMatchObject({
        reason: "quantity_missing", ownerUserId: 7, owner: { literal: "Nabo" }, ingredient: { literal: "Pera" },
      });
      expect(originalRecord.held.decisions[0]).toMatchObject({ materialState: "held", nutrition: { consumed: null },
        quantity: { grams: null, value: null }, scalarProof: { lexiconSnapshotDigest: hash(JSON.stringify(entries)) } });
      expect(originalRecord.expiresAtUtc).toBe(selection.expiresAtUtc);
      expect(originalRecord).not.toHaveProperty("entries");
      const newAt = new Date(now.getTime() + (mode === "expired-original" ? 11_000 : 1000));
      const fresh = mode === "changed-context" ? nativeFixture("none", raw) : make(newAt);
      fresh.verifiedDeps.now = newAt;
      if (mode === "source-revoked") vi.mocked(fresh.verifiedDeps.connections.findMaterialActiveConnections).mockResolvedValue([]);
      const freshLexicon = { load: vi.fn(async () => {
        if (mode === "lexicon-unavailable") throw Error("fixture current lexical authority unavailable");
        return structuredClone(mode === "lexicon-revoked" ? [entries[0]] : entries);
      }) };
      const chosen = structuredClone(selection);
      chosen.selectedAtUtc = new Date(newAt.getTime() - 1000).toISOString();
      chosen.expiresAtUtc = new Date(newAt.getTime() + 60_000).toISOString();
      if (mode === "foreign-selection") { chosen.ownerUserId = 8; chosen.schedule.ownerUserId = 8; }
      if (mode === "changed-operation") {
        chosen.operation.targetMeal = "Jantar"; chosen.schedule.entries = [{ mealLabel: "Jantar", enabled: true }];
      }
      const read = vi.fn(async () => {
        if (mode === "read-unavailable") return null;
        if (mode === "wrong-digest") return { ...original, sha256: "0".repeat(64) };
        if (mode === "noncanonical-bytes") { const bytes = original.bytes + " "; return { bytes, sha256: hash(bytes) }; }
        if (mode === "unknown-profile" || mode === "unknown-version" || mode === "foreign-record") {
          const changed = JSON.parse(original.bytes);
          if (mode === "unknown-profile") changed.profile = "food-v2-r6-held-unknown";
          else if (mode === "unknown-version") changed.materialVersion = 5;
          else changed.scope.ownerUserId = 8;
          const bytes = JSON.stringify(changed); return { bytes, sha256: hash(bytes) };
        }
        // Trusted fixture reads the immutable actual capture, never a
        // fabricated producer output or old grant. No product store exists.
        return structuredClone(original);
      });
      const port: { read(scope: Readonly<{ ownerUserId: number; operationKey: string; traceId: string }>): Promise<R6HeldSnapshotBytes | null> } = { read };
      const resume = createInactiveVerifiedWhatsAppHeldResumePost(fresh.verifiedDeps,
        nativeLifecycle, freshLexicon, chosen, origin, port);
      const substituted = vi.fn(async () => { throw Error("late replacement must not be used"); });
      port.read = substituted;
      const restored = await post(fresh, resume);
      expect(substituted).not.toHaveBeenCalled();
      if (mode === "positive") {
        expect(restored.status).toBe("diagnostic");
        if (restored.status !== "diagnostic") throw Error("R6 held resume unavailable");
        expect(restored.result).toEqual(originalRecord);
        expect(restored.result.held.clarificationProposal.scalarProof.lexicalAtUtc).toBe(originalRecord.held.clarificationProposal.scalarProof.lexicalAtUtc);
        expect(restored.result.expiresAtUtc).toBe(selection.expiresAtUtc);
        expect(read).toHaveBeenCalledWith({ ownerUserId: 7, operationKey: originalRecord.held.envelope.idempotencyKey,
          traceId: originalRecord.held.envelope.traceId });
      } else expect(restored.status).toBe("blocked");
      const beforeLoad = mode === "foreign-selection" || mode === "changed-context" || mode === "source-revoked";
      expect(freshLexicon.load).toHaveBeenCalledTimes(beforeLoad ? 0 : 1);
      expect(read).toHaveBeenCalledTimes(beforeLoad || mode === "lexicon-unavailable" ? 0 : 1);
      expect(fresh.state.transport.observedRequests()).toHaveLength(0);
      for (const fixture of [first, fresh]) {
        expect(fixture.state.deps.knowledge.readLocal).not.toHaveBeenCalled();
        expect(fixture.state.deps.knowledge.readPendingEvidence).not.toHaveBeenCalled();
        expect(fixture.state.deps.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
        expect(fixture.repository.markProcessed).not.toHaveBeenCalled();
        expect(fixture.repository.linkDomainRecord).not.toHaveBeenCalled();
        expect(fixture.repository.appendMessage).not.toHaveBeenCalled();
        expect(fixture.repository.linkResponse).not.toHaveBeenCalled();
      }
      expect(legacy).not.toHaveBeenCalled();
    });
});
