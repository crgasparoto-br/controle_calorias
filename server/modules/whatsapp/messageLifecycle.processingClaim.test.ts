import { describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { bindVerifiedInboundOrigin, consumeVerifiedInboundOrigin, verifySignedWhatsAppText, type VerifiedInboundOriginGrant } from "./verifiedTextIngress";
import { ensureCurrentIrreversibleEffectAllowed } from "../../_core/effectFenceContext";
import {
  beginVerifiedInboundMessage, claimVerifiedMessageForProcessingState, ensureVerifiedMessageProcessingOwnership, releaseVerifiedMessageForRetry,
  claimMessageForProcessing,
  claimMessageForProcessingState,
  createMessageLifecycleService,
  ensureMessageProcessingOwnership,
  markMessageProcessed,
  withMessageLifecycleService,
} from "./messageLifecycle";
import {
  beginCurrentQuestionLatencyTrace,
  recordCurrentQuestionDeliveryOutcome,
  runWithQuestionLatencyContext,
} from "./questionLatencyContext";

function createConversationRepository() {
  return {
    createOrGetActiveConversation: vi.fn(),
    appendMessage: vi.fn(),
    findByIdempotencyKey: vi.fn(async () => null),
    linkResponse: vi.fn(),
    linkDomainRecord: vi.fn(),
    findRecentMessages: vi.fn(),
    findRecentMessagesByUser: vi.fn(),
    findMessagesBefore: vi.fn(),
    findDomainLinksForMessage: vi.fn(async () => []),
    markProcessed: vi.fn(),
    insertConversationSummary: vi.fn(),
    findLatestConversationSummary: vi.fn(),
    purgeExpiredRawText: vi.fn(),
    purgeExpiredSanitizedText: vi.fn(),
    purgeExpiredAuditRows: vi.fn(),
  };
}

describe("messageLifecycle persistent processing claim", () => {
  it("aceita inserção nova sem consultar lease legado", async () => {
    const claim = vi.fn();
    const service = createMessageLifecycleService({
      conversationRepository: createConversationRepository() as never,
      processingClaimRepository: { claimStaleUnprocessedMessage: claim },
    });

    await expect(service.claimMessageForProcessing({ conversationId: 1, messageId: 2, wasNewInsert: true })).resolves.toBe(true);
    expect(claim).not.toHaveBeenCalled();
  });

  it("delega reentrega legada ao compare-and-set persistente com prazo do lease", async () => {
    const claim = vi.fn(async () => true);
    const service = createMessageLifecycleService({
      conversationRepository: createConversationRepository() as never,
      processingClaimRepository: { claimStaleUnprocessedMessage: claim },
      processingLeaseMs: 60_000,
    });
    const now = new Date("2026-07-11T01:00:00.000Z");

    await expect(service.claimMessageForProcessing({ conversationId: 1, messageId: 2, wasNewInsert: false }, now)).resolves.toBe(true);
    expect(claim).toHaveBeenCalledWith(
      2,
      new Date("2026-07-11T00:59:00.000Z"),
      now,
    );
  });

  it("prefere owner persistente e distingue retomada órfã de inflight", async () => {
    const claimUnprocessedMessage = vi
      .fn()
      .mockResolvedValueOnce({ state: "inflight", heartbeatAt: new Date("2026-07-11T00:59:59.000Z") })
      .mockResolvedValueOnce({ state: "recovered", ownerToken: "owner-b" });
    const service = createMessageLifecycleService({
      conversationRepository: createConversationRepository() as never,
      processingClaimRepository: {
        claimStaleUnprocessedMessage: vi.fn(async () => false),
        claimUnprocessedMessage,
      },
      processingHeartbeatTimeoutMs: 30_000,
      ownerTokenFactory: () => "owner-b",
    });
    const now = new Date("2026-07-11T01:00:00.000Z");
    const handle = { conversationId: 1, messageId: 2, wasNewInsert: false };

    await expect(service.claimMessageForProcessingState(handle, now)).resolves.toEqual({ status: "inflight", ownerToken: undefined });
    await expect(service.claimMessageForProcessingState(handle, now)).resolves.toEqual({ status: "recovered", ownerToken: "owner-b" });
    expect(claimUnprocessedMessage).toHaveBeenNthCalledWith(
      1,
      2,
      "owner-b",
      new Date("2026-07-11T00:59:30.000Z"),
      now,
    );
  });

  it("renova, conclui e libera somente o owner persistente do escopo", async () => {
    const heartbeat = vi.fn(async () => true);
    const complete = vi.fn(async () => true);
    const release = vi.fn(async () => true);
    const repository = createConversationRepository();
    const service = createMessageLifecycleService({
      conversationRepository: repository as never,
      processingClaimRepository: {
        claimStaleUnprocessedMessage: vi.fn(async () => false),
        claimUnprocessedMessage: vi.fn(async () => ({ state: "claimed", ownerToken: "owner-a" as const })),
        heartbeatOwnedUnprocessedMessage: heartbeat,
        releaseOwnedUnprocessedMessage: release,
        completeOwnedMessageClaim: complete,
      },
      processingHeartbeatTimeoutMs: 100,
      processingHeartbeatIntervalMs: 25,
      ownerTokenFactory: () => "owner-a",
    });
    const handle = { conversationId: 1, messageId: 2, wasNewInsert: true };

    await withMessageLifecycleService(service, async () => {
      expect(await claimMessageForProcessing(handle)).toBe(true);
      await ensureMessageProcessingOwnership(handle);
      await markMessageProcessed(handle, new Date("2026-07-11T01:00:00.000Z"));
    });

    expect(heartbeat).toHaveBeenCalledWith(2, "owner-a", expect.any(Date));
    expect(repository.markProcessed).toHaveBeenCalledOnce();
    expect(complete).toHaveBeenCalledWith(2, "owner-a");
    expect(release).not.toHaveBeenCalled();
  });

  it("mantém claim persistido quando o runtime termina abruptamente e permite takeover após heartbeat stale", async () => {
    const persistent = {
      ownerToken: null as string | null,
      heartbeatAt: null as Date | null,
    };
    const createOwnerRepository = () => ({
      claimStaleUnprocessedMessage: vi.fn(async () => false),
      async claimUnprocessedMessage(_messageId: number, ownerToken: string, staleBefore: Date, claimedAt = new Date()) {
        if (!persistent.ownerToken) {
          persistent.ownerToken = ownerToken;
          persistent.heartbeatAt = claimedAt;
          return { state: "claimed" as const, ownerToken, heartbeatAt: claimedAt };
        }
        if (persistent.heartbeatAt && persistent.heartbeatAt < staleBefore) {
          persistent.ownerToken = ownerToken;
          persistent.heartbeatAt = claimedAt;
          return { state: "recovered" as const, ownerToken, heartbeatAt: claimedAt };
        }
        return { state: "inflight" as const, heartbeatAt: persistent.heartbeatAt };
      },
      async heartbeatOwnedUnprocessedMessage(_messageId: number, ownerToken: string, heartbeatAt = new Date()) {
        if (persistent.ownerToken !== ownerToken) return false;
        persistent.heartbeatAt = heartbeatAt;
        return true;
      },
      async releaseOwnedUnprocessedMessage(_messageId: number, ownerToken: string) {
        if (persistent.ownerToken !== ownerToken) return false;
        persistent.ownerToken = null;
        persistent.heartbeatAt = null;
        return true;
      },
      async completeOwnedMessageClaim(_messageId: number, ownerToken: string) {
        if (persistent.ownerToken !== ownerToken) return false;
        persistent.ownerToken = null;
        persistent.heartbeatAt = null;
        return true;
      },
    });
    const runtimeA = createMessageLifecycleService({
      conversationRepository: createConversationRepository() as never,
      processingClaimRepository: createOwnerRepository(),
      processingHeartbeatTimeoutMs: 30,
      processingHeartbeatIntervalMs: 10,
      ownerTokenFactory: () => "runtime-a",
    });
    const runtimeB = createMessageLifecycleService({
      conversationRepository: createConversationRepository() as never,
      processingClaimRepository: createOwnerRepository(),
      processingHeartbeatTimeoutMs: 30,
      processingHeartbeatIntervalMs: 10,
      ownerTokenFactory: () => "runtime-b",
    });
    const firstHandle = { conversationId: 1, messageId: 9, wasNewInsert: true };
    const replayHandle = { conversationId: 1, messageId: 9, wasNewInsert: false };

    await expect(withMessageLifecycleService(runtimeA, async () => {
      expect(await claimMessageForProcessing(firstHandle)).toBe(true);
      throw new Error("simulated abrupt runtime termination");
    })).rejects.toThrow("simulated abrupt runtime termination");

    await withMessageLifecycleService(runtimeB, async () => {
      await expect(claimMessageForProcessingState(replayHandle)).resolves.toBe("inflight");
    });

    await new Promise(resolve => setTimeout(resolve, 35));

    await withMessageLifecycleService(runtimeB, async () => {
      await expect(claimMessageForProcessingState(replayHandle)).resolves.toBe("recovered");
    });
    expect(persistent.ownerToken).toBe("runtime-b");
  });

  it("libera mensagem não processada para reclaim imediato após falha de entrega", async () => {
    const release = vi.fn(async () => true);
    const service = createMessageLifecycleService({
      conversationRepository: createConversationRepository() as never,
      processingClaimRepository: {
        claimStaleUnprocessedMessage: vi.fn(async () => true),
        releaseUnprocessedMessage: release,
      },
      processingLeaseMs: 60_000,
    });
    const now = new Date("2026-07-11T01:00:00.000Z");

    await expect(service.releaseMessageForRetry({ conversationId: 1, messageId: 2, wasNewInsert: false }, now)).resolves.toBe(true);
    expect(release).toHaveBeenCalledWith(2, new Date("2026-07-11T00:58:59.999Z"));
  });

  it("bloqueia reentrega quando a persistência não concede propriedade", async () => {
    const service = createMessageLifecycleService({
      conversationRepository: createConversationRepository() as never,
      processingClaimRepository: { claimStaleUnprocessedMessage: vi.fn(async () => false) },
    });

    await expect(service.claimMessageForProcessing({ conversationId: 1, messageId: 2, wasNewInsert: false })).resolves.toBe(false);
  });

  it("considera resposta funcional já gravada como conclusão idempotente", async () => {
    const repository = createConversationRepository();
    repository.findByIdempotencyKey.mockResolvedValueOnce({ id: 99 } as never);
    const service = createMessageLifecycleService({ conversationRepository: repository as never });

    await expect(service.wasMessageAlreadyProcessed({ conversationId: 7, messageId: 11, wasNewInsert: false })).resolves.toBe(true);
    expect(repository.findByIdempotencyKey).toHaveBeenCalledWith("whatsapp:outbound:7:response:11");
  });

  it("só grava processedAt quando o escopo termina com sucesso", async () => {
    const repository = createConversationRepository();
    const service = createMessageLifecycleService({ conversationRepository: repository as never });
    const handle = { conversationId: 1, messageId: 2, wasNewInsert: true };

    await withMessageLifecycleService(service, async () => {
      await markMessageProcessed(handle, new Date("2026-07-11T01:00:00.000Z"));
      expect(repository.markProcessed).not.toHaveBeenCalled();
    });

    expect(repository.markProcessed).toHaveBeenCalledOnce();
    expect(repository.markProcessed).toHaveBeenCalledWith(2, new Date("2026-07-11T01:00:00.000Z"));
  });

  it("não finaliza processedAt e libera claim quando a resposta final da pergunta falha", async () => {
    const repository = createConversationRepository();
    const release = vi.fn(async () => true);
    const service = createMessageLifecycleService({
      conversationRepository: repository as never,
      processingClaimRepository: {
        claimStaleUnprocessedMessage: vi.fn(async () => true),
        releaseUnprocessedMessage: release,
      },
      processingLeaseMs: 60_000,
    });
    const handle = { conversationId: 1, messageId: 2, wasNewInsert: true };

    await expect(runWithQuestionLatencyContext(() =>
      withMessageLifecycleService(service, async () => {
        beginCurrentQuestionLatencyTrace({ userId: 1, contentType: "text", text: "/teste" });
        recordCurrentQuestionDeliveryOutcome(false);
        await markMessageProcessed(handle, new Date("2026-07-11T01:00:00.000Z"));
      }),
    )).rejects.toThrow("inbound remains retryable");

    expect(repository.markProcessed).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledWith(2, new Date("2026-07-11T00:58:59.999Z"));
  });

  it("descarta a finalização pendente quando o escopo falha", async () => {
    const repository = createConversationRepository();
    const service = createMessageLifecycleService({ conversationRepository: repository as never });
    const handle = { conversationId: 1, messageId: 2, wasNewInsert: true };

    await expect(withMessageLifecycleService(service, async () => {
      await markMessageProcessed(handle);
      throw new Error("downstream unavailable");
    })).rejects.toThrow("downstream unavailable");

    expect(repository.markProcessed).not.toHaveBeenCalled();
  });
});
async function signedOriginGrant() {
  const key = Buffer.alloc(32, 37), sent = new Date("2026-12-29T21:00:00Z");
  const phone = "5511999990000", id = "synthetic-grant-event";
  const rawBody = Buffer.from(JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [{
    field: "messages", value: { metadata: { phone_number_id: "test-channel" },
      messages: [{ id, from: phone, timestamp: String(sent.getTime() / 1000), type: "text", text: { body: "120 g de pera" } }] },
  }] }] }));
  const verified = await verifySignedWhatsAppText({ rawBody, messageId: id,
    signature: "sha256=" + createHmac("sha256", key).update(rawBody).digest("hex") }, {
    now: new Date(sent.getTime() + 1000), expectedChannelId: "test-channel", syntheticSigningKey: key,
    maximumTextLength: 20_000, async findConnections() { return [{
      id: 3, userId: 7, phoneNumber: phone, displayName: null, status: "active",
      createdAt: new Date(sent.getTime() - 1000), updatedAt: new Date(sent.getTime() - 1000),
    }]; },
  });
  if (verified.status !== "verified") throw Error("fixture verification failed");
  return verified.snapshot.grant;
}

function strictRuntime(ownerToken = "owner-verified") {
  const repository = {
    ...createConversationRepository(),
    beginVerifiedInboundMessage: vi.fn(async (grant: VerifiedInboundOriginGrant) => {
      const origin = consumeVerifiedInboundOrigin(grant);
      if (!origin) return null;
      const persisted = { message: { id: 9, conversationId: 5, externalMessageId: origin.externalMessageId,
        userId: origin.userId, contentType: "text", rawTextStored: false, text: null, sanitizedText: origin.text, occurredAt: new Date(origin.occurredAtMs) }, wasNewInsert: true };
      return bindVerifiedInboundOrigin(grant, persisted as never) ? persisted : null;
    }),
  };
  // Explicit persistence boundary double. Official disposable TiDB test
  // separately verifies native repo/claim rows and real ownership SQL.
  const claimState = { token: null as string | null };
  const processingClaimRepository = {
    claimStaleUnprocessedMessage: vi.fn(async () => false),
    claimUnprocessedMessage: vi.fn(async (_id: number, token: string) => {
      if (claimState.token) return { state: "inflight" as const };
      claimState.token = token;
      return { state: "claimed" as const, ownerToken: token };
    }),
    heartbeatOwnedUnprocessedMessage: vi.fn(async (_id: number, token: string) => claimState.token === token),
    releaseOwnedUnprocessedMessage: vi.fn(async (_id: number, token: string) => {
      if (claimState.token !== token) return false;
      claimState.token = null; return true;
    }),
  };
  const service = createMessageLifecycleService({ conversationRepository: repository as never,
    processingClaimRepository, ownerTokenFactory: () => ownerToken });
  return { repository, processingClaimRepository, service, claimState };
}

describe("native verified-origin scoped grants and owner fence", () => {
  it("rejects plaintext, fabricated grant, no scope, and replay without native writes", async () => {
    const state = strictRuntime(), grant = await signedOriginGrant();
    expect(await beginVerifiedInboundMessage(grant)).toBeNull();
    expect(await state.service.beginVerifiedInboundMessage(grant)).toBeNull();
    expect(state.repository.beginVerifiedInboundMessage).not.toHaveBeenCalled();
    await withMessageLifecycleService(state.service, async () => {
      const fabricated: VerifiedInboundOriginGrant = { kind: "verified-wa-inbound-origin" };
      expect(await beginVerifiedInboundMessage(fabricated)).toBeNull();
      expect(await beginVerifiedInboundMessage({ userId: 7, text: "120 g de pera" } as never)).toBeNull();
      expect(await beginVerifiedInboundMessage(null as never)).toBeNull();
      expect(state.repository.beginVerifiedInboundMessage).toHaveBeenCalledTimes(3);
      expect(state.repository.beginVerifiedInboundMessage.mock.results.every(result => result.type === "return")).toBe(true);
      const handle = await beginVerifiedInboundMessage(grant);
      expect(handle).not.toBeNull();
      expect(state.repository.beginVerifiedInboundMessage).toHaveBeenCalledTimes(4);
      expect(await beginVerifiedInboundMessage(grant)).toBeNull();
      expect(state.repository.beginVerifiedInboundMessage).toHaveBeenCalledTimes(5);
      expect(await claimVerifiedMessageForProcessingState(null)).toBe("unavailable");
      expect(await claimVerifiedMessageForProcessingState({ ...handle! })).toBe("unavailable");
      expect(state.processingClaimRepository.claimUnprocessedMessage).not.toHaveBeenCalled();
    });
  });

  it("requires durable token and rejects legacy claim fallback", async () => {
    const old = createConversationRepository();
    const legacy = createMessageLifecycleService({ conversationRepository: {
      ...old, beginVerifiedInboundMessage: vi.fn(),
    } as never, processingClaimRepository: { claimStaleUnprocessedMessage: vi.fn(async () => true) } });
    // Legacy compatibility still returns claimed for a null handle; the
    // verified lane must never use that compatibility result.
    await withMessageLifecycleService(legacy, async () => {
      expect(await claimMessageForProcessingState(null)).toBe("claimed");
      expect(await claimVerifiedMessageForProcessingState(null)).toBe("unavailable");
      expect(await beginVerifiedInboundMessage(await signedOriginGrant())).toBeNull();
    });
    const state = strictRuntime();
    state.processingClaimRepository.claimUnprocessedMessage.mockResolvedValueOnce({ state: "claimed" } as never);
    await withMessageLifecycleService(state.service, async () => {
      const handle = await beginVerifiedInboundMessage(await signedOriginGrant());
      expect(await claimVerifiedMessageForProcessingState(handle)).toBe("unavailable");
      await expect(ensureVerifiedMessageProcessingOwnership(handle)).rejects.toThrow("processing ownership");
      expect(await releaseVerifiedMessageForRetry(handle)).toBe(false);
    });
    expect(state.processingClaimRepository.claimStaleUnprocessedMessage).not.toHaveBeenCalled();
    expect(state.repository.markProcessed).not.toHaveBeenCalled();
  });

  it("holds native scoped owner, uses same effect fence, and releases dry-run without processing", async () => {
    const state = strictRuntime();
    await withMessageLifecycleService(state.service, async () => {
      const handle = await beginVerifiedInboundMessage(await signedOriginGrant());
      expect(await claimVerifiedMessageForProcessingState(handle)).toBe("claimed");
      expect(await claimVerifiedMessageForProcessingState(handle)).toBe("inflight");
      expect(await ensureVerifiedMessageProcessingOwnership(handle)).toBe(true);
      await ensureCurrentIrreversibleEffectAllowed();
      expect(await releaseVerifiedMessageForRetry(handle)).toBe(true);
      expect(await claimVerifiedMessageForProcessingState(handle)).toBe("unavailable");
      await expect(ensureVerifiedMessageProcessingOwnership(handle)).rejects.toThrow("processing ownership");
    });
    expect(state.processingClaimRepository.releaseOwnedUnprocessedMessage).toHaveBeenCalledWith(9, "owner-verified");
    expect(state.repository.markProcessed).not.toHaveBeenCalled();
    expect(state.repository.linkDomainRecord).not.toHaveBeenCalled();
    expect(state.repository.appendMessage).not.toHaveBeenCalled();
  });

  it("old native token cannot pass existing effect fence after observed takeover", async () => {
    const state = strictRuntime();
    await withMessageLifecycleService(state.service, async () => {
      const handle = await beginVerifiedInboundMessage(await signedOriginGrant());
      expect(await claimVerifiedMessageForProcessingState(handle)).toBe("claimed");
      state.claimState.token = "other-runtime";
      await expect(ensureVerifiedMessageProcessingOwnership(handle)).rejects.toThrow("processing ownership");
      await expect(ensureCurrentIrreversibleEffectAllowed()).rejects.toThrow("processing ownership");
      expect(await releaseVerifiedMessageForRetry(handle)).toBe(false);
    });
    expect(state.repository.markProcessed).not.toHaveBeenCalled();
  });
});
