import { describe, expect, it, vi } from "vitest";
import { FOOD_OBSERVATION_SCHEMA_VERSION } from "./contracts";
import {
  createInactiveR4QuestionClaims, type R4QuestionClaimRow, type R4QuestionClaimStorage, type R4StoredClaim,
} from "./whatsappR4QuestionClaim";
import type { R4WhatsAppBindingInput, R4WhatsAppQuotedReply } from "./whatsappR4QuestionBinding";

function fixture(id = "first", modality: R4WhatsAppQuotedReply["modality"] = "text") {
  const ownerUserId = 17;
  const scope = { ownerUserId, channelPhoneNumberId: "channel:fixture", conversationRef: "chat:fixture" };
  const operationKey = "food:op:" + id;
  const questionRef = "food:question:" + id;
  const questionRevision = "revision:2";
  const questionSourceRef = "origin:question:" + id;
  const providerMessageId = "wamid.question." + id;
  const versionTag = { contractVersion: FOOD_OBSERVATION_SCHEMA_VERSION, resolverVersion: "resolver:1",
    policyVersion: "policy:1", lexiconRevision: "lexicon:1", knowledgeRevision: "knowledge:1" };
  return {
    snapshot: {
      scope, questionRevision, questionSourceRef, priorSourceRefs: ["origin:input:" + id],
      pending: { operationKey, ownerUserId, versionTag, effect: null,
        createdAt: "2026-12-02T10:00:00Z", expiresAt: "2026-12-02T11:00:00Z",
        observationIds: ["obs:" + id], target: { mealLabel: "lanche", date: "2026-12-02" },
        question: { code: "quantity_missing", ref: questionRef } },
    },
    request: { operationKey, ownerUserId, ...versionTag, now: "2026-12-02T10:03:00Z", authorization: "active" },
    receipt: { kind: "authenticated-question-receipt", scope, operationKey, questionRef, questionRevision,
      questionSourceRef, providerMessageId, recordedAt: "2026-12-02T10:01:00Z" },
    reply: { kind: "authenticated-quoted-reply", scope, providerMessageId: "wamid.reply." + id,
      quotedProviderMessageId: providerMessageId, sourceRef: "origin:reply:" + id,
      modality, receivedAt: "2026-12-02T10:02:00Z" },
  } satisfies R4WhatsAppBindingInput;
}

/** Simulator only; does not prove isolation in TiDB. */
function fakeStorage() {
  let state = { rows: new Map<string, R4QuestionClaimRow>(), sources: new Map<string, R4StoredClaim>(), messages: new Map<string, R4StoredClaim>() };
  let readGate: (() => Promise<void>) | undefined;
  let failBeforeCommit = false;
  let inconsistentReadback = false;
  let loseConfirmation = false;
  let commitNow = "2026-12-02T10:04:00Z";
  function connection(): R4QuestionClaimStorage {
    return {
      async insertIfAbsent(key, value) {
        if (state.rows.has(key)) return false;
        state.rows.set(key, structuredClone(value));
        return true;
      },
      async readExact(key) {
        const snapshot = structuredClone(state.rows.get(key) ?? null);
        await readGate?.();
        return snapshot;
      },
      async reserveReplyObservation({ key, expectedVersion, now, sourceKey, messageKey, fingerprint }) {
        const row = state.rows.get(key);
        if (!row || row.state !== "available" || row.version !== expectedVersion ||
            Date.parse(row.snapshot.pending.expiresAt) <= Math.max(Date.parse(now), Date.parse(commitNow))) return null;
        const source = state.sources.get(sourceKey);
        const message = state.messages.get(messageKey);
        if (source || message) {
          if (!source || source !== message || source.key !== key || source.version !== expectedVersion ||
              source.fingerprint !== fingerprint) return null;
          return { kind: "replayed", observation: source };
        }
        const observation = { key, version: row.version, sourceKey, messageKey, fingerprint };
        const staged = structuredClone(state);
        staged.sources.set(sourceKey, observation);
        staged.messages.set(messageKey, observation);
        if (failBeforeCommit) throw new Error("synthetic rollback before publication");
        state = staged;
        if (loseConfirmation) throw new Error("synthetic acknowledgement lost after commit");
        return { kind: "recorded", observation: {
          ...observation, fingerprint: inconsistentReadback ? "unexpected" : fingerprint,
        } };
      },
    };
  }
  return {
    connection,
    setGate: (value: typeof readGate) => { readGate = value; },
    setCommitTime: (value: string) => { commitNow = value; },
    failNextCommit: (value: boolean) => { failBeforeCommit = value; },
    corruptReadback: () => { inconsistentReadback = true; },
    loseConfirmation: (value: boolean) => { loseConfirmation = value; },
    revoke: () => {
      for (const [key, row] of state.rows) state.rows.set(key, { ...row, version: row.version + 1, state: "revoked" });
    },
    inspect: () => structuredClone(state),
  };
}

describe("#1392 inactive delivery observations (synthetic)", () => {
  it.each(["text", "audio_transcript"] as const)("observes %s while keeping the question available", async modality => {
    const db = fakeStorage();
    const input = fixture("first", modality);
    const before = structuredClone(input);
    const service = createInactiveR4QuestionClaims(db.connection());
    expect(await service.record(input)).toBe(true);
    expect(await service.observe(input)).toEqual({ status: "observation-recorded" });
    expect(input).toEqual(before);
    const record = [...db.inspect().rows.values()].at(0);
    expect(record?.snapshot.pending).toEqual(input.snapshot.pending);
    expect(record?.state).toBe("available");
    expect(record?.version).toBe(1);
  });

  it("never overwrites the original receipt or accepts a different quote", async () => {
    const db = fakeStorage();
    const service = createInactiveR4QuestionClaims(db.connection());
    const input = fixture();
    expect(await service.record({ ...input, receipt: null })).toBe(false);
    expect(await service.observe(input)).toEqual({ status: "pending", reason: "no-available-receipt" });
    expect(await service.record(input)).toBe(true);
    expect(await service.record({ ...input, receipt: { ...input.receipt, providerMessageId: "changed" } })).toBe(false);
    expect(await service.observe({ ...input, reply: { ...input.reply, quotedProviderMessageId: "changed" } }))
      .toEqual({ status: "pending", reason: "different-quote" });
    expect([...db.inspect().rows.values()].at(0)?.receipt).toEqual(input.receipt);
    expect(db.inspect().messages.size).toBe(0);
  });

  it("reconciles concurrent duplicate delivery and preserves a later distinct reply after reconnect", async () => {
    const db = fakeStorage();
    const a = createInactiveR4QuestionClaims(db.connection());
    const b = createInactiveR4QuestionClaims(db.connection());
    const input = fixture();
    expect(await a.record(input)).toBe(true);
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    let readers = 0;
    db.setGate(async () => { if (++readers === 2) release(); await barrier; });
    const both = await Promise.all([a.observe(input), b.observe(input)]);
    expect(readers).toBe(2);
    expect(both.map(x => x.status).sort()).toEqual(["observation-recorded", "observation-replayed"]);
    db.setGate(undefined);
    const fresh = createInactiveR4QuestionClaims(db.connection());
    expect(await fresh.record(input)).toBe(false);
    expect(await fresh.observe(input)).toEqual({ status: "observation-replayed" });
    expect(db.inspect().sources.size).toBe(1);
    expect(db.inspect().messages.size).toBe(1);
    expect(await fresh.observe({ ...input, reply: { ...input.reply,
      providerMessageId: "wamid.reply.distinct", sourceRef: "origin:reply:distinct" } }))
      .toEqual({ status: "observation-recorded" });
    expect([...db.inspect().rows.values()].at(0)?.state).toBe("available");
  });

  it.each(["providerMessageId", "sourceRef"] as const)("rejects reuse of %s on another question", async replayKey => {
    const db = fakeStorage();
    const service = createInactiveR4QuestionClaims(db.connection());
    const first = fixture();
    const second = fixture("second");
    expect(await service.record(first)).toBe(true);
    expect(await service.record(second)).toBe(true);
    expect(await service.observe(first)).toEqual({ status: "observation-recorded" });
    expect(await service.observe({ ...second, reply: { ...second.reply, [replayKey]: first.reply[replayKey] } }))
      .toEqual({ status: "pending", reason: "observation-not-confirmed" });
    expect(await service.observe(second)).toEqual({ status: "observation-recorded" });
  });

  it.each(["expiry", "revocation"])("blocks %s arising after the read", async condition => {
    const db = fakeStorage();
    const service = createInactiveR4QuestionClaims(db.connection());
    const input = fixture();
    expect(await service.record(input)).toBe(true);
    db.setGate(async () => {
      if (condition === "revocation") db.revoke();
      else db.setCommitTime("2026-12-02T11:00:00Z");
    });
    expect(await service.observe(input)).toEqual({ status: "pending", reason: "observation-not-confirmed" });
    expect(db.inspect().sources.size).toBe(0);
    expect(db.inspect().messages.size).toBe(0);
  });

  it("rolls back both staged markers and leaves the question untouched", async () => {
    const db = fakeStorage();
    const service = createInactiveR4QuestionClaims(db.connection());
    const input = fixture();
    expect(await service.record(input)).toBe(true);
    const before = db.inspect();
    db.failNextCommit(true);
    expect(await service.observe(input)).toEqual({ status: "pending", reason: "storage-unavailable" });
    expect(db.inspect()).toEqual(before);
    db.failNextCommit(false);
    expect(await service.observe(input)).toEqual({ status: "observation-recorded" });
  });

  it("returns no success on inconsistent readback and reconciles the original on retry", async () => {
    const db = fakeStorage();
    const service = createInactiveR4QuestionClaims(db.connection());
    const input = fixture();
    expect(await service.record(input)).toBe(true);
    db.corruptReadback();
    expect(await service.observe(input)).toEqual({ status: "pending", reason: "observation-not-confirmed" });
    expect(await service.observe(input)).toEqual({ status: "observation-replayed" });
    expect([...db.inspect().rows.values()].at(0)?.state).toBe("available");
  });

  it("recovers a committed observation after losing acknowledgement, using a new connection", async () => {
    const db = fakeStorage();
    const input = fixture();
    const first = createInactiveR4QuestionClaims(db.connection());
    expect(await first.record(input)).toBe(true);
    db.loseConfirmation(true);
    expect(await first.observe(input)).toEqual({ status: "pending", reason: "storage-unavailable" });
    expect(db.inspect().sources.size).toBe(1);
    expect(db.inspect().messages.size).toBe(1);
    db.loseConfirmation(false);
    const fresh = createInactiveR4QuestionClaims(db.connection());
    const before = db.inspect();
    expect(await fresh.observe({ ...input, request: { ...input.request, now: "2026-12-02T10:05:00Z" } }))
      .toEqual({ status: "observation-replayed" });
    expect(db.inspect()).toEqual(before);
  });

  it.each(["different-modality", "mixed-markers", "revoked"] as const)("rejects an inexact recovery: %s", async scenario => {
    const db = fakeStorage();
    const service = createInactiveR4QuestionClaims(db.connection());
    const input = fixture();
    expect(await service.record(input)).toBe(true);
    const distinct = { ...input.reply, providerMessageId: "wamid.reply.distinct", sourceRef: "origin:reply:distinct" };
    expect(await service.observe(input)).toEqual({ status: "observation-recorded" });
    expect(await service.observe({ ...input, reply: distinct })).toEqual({ status: "observation-recorded" });
    if (scenario === "revoked") db.revoke();
    const retry = scenario === "different-modality" ? { ...input.reply, modality: "audio_transcript" as const }
      : scenario === "mixed-markers" ? { ...input.reply, providerMessageId: distinct.providerMessageId } : input.reply;
    expect(await service.observe({ ...input, reply: retry })).toMatchObject({ status: "pending" });
    expect(db.inspect().sources.size).toBe(2);
    expect(db.inspect().messages.size).toBe(2);
  });

  it("does not access storage with a missing reply or revoked request", async () => {
    const readExact = vi.fn(async () => null);
    const service = createInactiveR4QuestionClaims({ ...fakeStorage().connection(), readExact });
    const input = fixture();
    expect(await service.observe({ ...input, reply: null })).toMatchObject({ status: "pending" });
    expect(await service.observe({ ...input, request: { ...input.request, authorization: "revoked" } }))
      .toEqual({ status: "pending", reason: "pending-not-resumable" });
    expect(readExact).not.toHaveBeenCalled();
  });
});
