import { describe, expect, it, vi } from "vitest";
import { FOOD_OBSERVATION_SCHEMA_VERSION } from "./contracts";
import {
  createInactiveR4QuestionClaims, type R4QuestionClaimRow, type R4QuestionClaimStorage,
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
  let state = { rows: new Map<string, R4QuestionClaimRow>(), sources: new Set<string>(), messages: new Set<string>() };
  let readGate: (() => Promise<void>) | undefined;
  let failBeforeCommit = false;
  let inconsistentReadback = false;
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
      async reserveReplyObservation({ key, expectedVersion, now, sourceKey, messageKey }) {
        const row = state.rows.get(key);
        if (!row || row.state !== "available" || row.version !== expectedVersion ||
            Date.parse(row.snapshot.pending.expiresAt) <= Math.max(Date.parse(now), Date.parse(commitNow)) ||
            state.sources.has(sourceKey) || state.messages.has(messageKey)) return null;
        const staged = structuredClone(state);
        staged.sources.add(sourceKey);
        staged.messages.add(messageKey);
        if (failBeforeCommit) throw new Error("synthetic rollback before publication");
        state = staged;
        return { key, version: row.version, sourceKey, messageKey: inconsistentReadback ? "unexpected" : messageKey };
      },
    };
  }
  return {
    connection,
    setGate: (value: typeof readGate) => { readGate = value; },
    setCommitTime: (value: string) => { commitNow = value; },
    failNextCommit: (value: boolean) => { failBeforeCommit = value; },
    corruptReadback: () => { inconsistentReadback = true; },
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

  it("rejects concurrent duplicate delivery and preserves a later distinct reply after reconnect", async () => {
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
    expect(both.map(x => x.status).sort()).toEqual(["observation-recorded", "pending"]);
    db.setGate(undefined);
    const fresh = createInactiveR4QuestionClaims(db.connection());
    expect(await fresh.record(input)).toBe(false);
    expect(await fresh.observe(input)).toEqual({ status: "pending", reason: "observation-not-confirmed" });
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

  it("returns no success on inconsistent readback or duplicate retry", async () => {
    const db = fakeStorage();
    const service = createInactiveR4QuestionClaims(db.connection());
    const input = fixture();
    expect(await service.record(input)).toBe(true);
    db.corruptReadback();
    expect(await service.observe(input)).toEqual({ status: "pending", reason: "observation-not-confirmed" });
    expect(await service.observe(input)).toEqual({ status: "pending", reason: "observation-not-confirmed" });
    expect([...db.inspect().rows.values()].at(0)?.state).toBe("available");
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
