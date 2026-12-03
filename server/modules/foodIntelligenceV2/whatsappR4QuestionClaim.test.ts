import { describe, expect, it, vi } from "vitest";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { FOOD_OBSERVATION_SCHEMA_VERSION } from "./contracts";
import {
  createInactiveR4QuestionClaims, type R4AuthenticatedParserInputProof,
  type R4QuestionClaimRow, type R4QuestionClaimStorage, type R4StoredClaim,
} from "./whatsappR4QuestionClaim";
import type { R4WhatsAppBindingInput, R4WhatsAppQuotedReply } from "./whatsappR4QuestionBinding";
import type { R4ClarificationTargetProof } from "./whatsappR4QuestionClaim";
import { createInactiveR4ClarificationProposals } from "./whatsappR4ClarificationProposal";
import { diagnoseFoodMaterialClarificationEvidence } from "./linguisticComprehension";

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

describe("#1392 inactive authenticated content binding (simulated storage and source)", () => {
  const pending = (reason: string) => ({ status: "pending", reason });
  const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

  for (const modality of ["text", "audio_transcript"] as const) {
    const setup = () => {
      const db = fakeStorage();
      const input = fixture("first", modality);
      const before = structuredClone(input.snapshot);
      const rawText = "Acrescentei mais 4 g de cacau naquele pudim.";
      const bytes = Buffer.from(rawText, "utf8");
      const sha256 = digest(bytes);
      const canonical = { kind: "authenticated-parser-input", encoding: "utf-8", envelope: input.reply, sha256 } as const;
      let proof: R4AuthenticatedParserInputProof | null = canonical;
      let reads = 0;
      let onRead = () => {};
      const issuer = { async readExactProof() { reads++; onRead(); return proof; } };
      const service = createInactiveR4QuestionClaims(db.connection(), issuer);
      const attempt = { request: input.request, reply: input.reply, deliveredBytes: bytes };
      const content = { sha256, rawText, sourceRef: input.reply.sourceRef, modality };
      return { db, input, before, bytes, canonical, issuer, service, attempt, content,
        reads: () => reads, setProof: (v: R4AuthenticatedParserInputProof | null) => { proof = v; }, onRead: (f: () => void) => { onRead = f; } };
    };

    it(modality + " verifies the bytes, binds the exact quote despite a newer operation, and replays identically", async () => {
      const f = setup();
      const newer = fixture("newer", modality);
      newer.snapshot.pending.createdAt = "2026-12-02T10:00:20Z";
      newer.receipt.recordedAt = "2026-12-02T10:01:20Z";
      assert.equal(await f.service.record(f.input), true);
      assert.equal(await f.service.record(newer), true);
      assert.deepEqual(await f.service.observeBoundContent({ ...f.attempt, request: newer.request }), pending("different-quote"));
      assert.equal(f.db.inspect().messages.size, 0);
      const original = f.db.inspect().rows;
      assert.deepEqual(await f.service.observeBoundContent(f.attempt), { status: "content-recorded", content: f.content });
      const next = createInactiveR4QuestionClaims(f.db.connection(), f.issuer);
      assert.deepEqual(await next.observeBoundContent({ ...f.attempt, request: { ...f.input.request, now: "2026-12-02T10:04:30Z" } }),
        { status: "content-replayed", content: f.content });
      const after = f.db.inspect();
      assert.equal(after.messages.size, 1);
      assert.equal(after.sources.size, 1);
      assert.deepEqual(after.rows, original);
      assert.deepEqual(f.input.snapshot, f.before);
      assert.ok(!JSON.stringify([...after.messages]).includes(f.content.rawText));
    });

    it(modality + " rejects substituted delivery before first write and later even when the source advertises a new digest", async () => {
      const f = setup();
      assert.equal(await f.service.record(f.input), true);
      const changed = Buffer.from("Acrescentei mais 9 g de cacau naquele pudim.");
      const evil = { ...f.attempt, deliveredBytes: changed };
      assert.deepEqual(await f.service.observeBoundContent(evil), pending("content-unverified"));
      assert.equal(f.db.inspect().messages.size, 0);
      assert.equal((await f.service.observeBoundContent(f.attempt)).status, "content-recorded");
      const markers = f.db.inspect().messages;
      f.setProof({ ...f.canonical, sha256: digest(changed) });
      assert.deepEqual(await f.service.observeBoundContent(evil), pending("observation-not-confirmed"));
      assert.deepEqual(f.db.inspect().messages, markers);
      f.setProof(f.canonical);
      assert.deepEqual(await f.service.observeBoundContent(f.attempt), { status: "content-replayed", content: f.content });
    });

    it(modality + " neither upgrades metadata receipts nor treats new content as a metadata replay", async () => {
      const f = setup();
      assert.equal(await f.service.record(f.input), true);
      assert.deepEqual(await f.service.observe(f.input), { status: "observation-recorded" });
      const first = f.db.inspect().messages;
      assert.deepEqual(await f.service.observeBoundContent(f.attempt), pending("observation-not-confirmed"));
      assert.deepEqual(await f.service.observe(f.input), { status: "observation-replayed" });
      assert.deepEqual(f.db.inspect().messages, first);
      assert.equal(f.reads(), 1);
      const other = setup();
      assert.equal(await other.service.record(other.input), true);
      assert.equal((await other.service.observeBoundContent(other.attempt)).status, "content-recorded");
      assert.deepEqual(await other.service.observe(other.input), pending("observation-not-confirmed"));
    });

    it(modality + " does not expose content while the commit acknowledgement is missing", async () => {
      const f = setup();
      assert.equal(await f.service.record(f.input), true);
      f.db.loseConfirmation(true);
      assert.deepEqual(await f.service.observeBoundContent(f.attempt), pending("storage-unavailable"));
      assert.equal(f.db.inspect().messages.size, 1);
      const next = createInactiveR4QuestionClaims(f.db.connection(), f.issuer);
      assert.deepEqual(await next.observeBoundContent(f.attempt), { status: "content-replayed", content: f.content });
      assert.equal(f.db.inspect().messages.size, 1);
      f.db.revoke();
      assert.deepEqual(await next.observeBoundContent(f.attempt), pending("no-available-receipt"));
    });

    it(modality + " snapshots caller bytes before await and refuses stale authority or inconsistent readback", async () => {
      const f = setup();
      assert.equal(await f.service.record(f.input), true);
      f.onRead(() => { f.bytes.fill(0); });
      assert.deepEqual(await f.service.observeBoundContent(f.attempt), { status: "content-recorded", content: f.content });
      const fresh = setup();
      assert.equal(await fresh.service.record(fresh.input), true);
      fresh.onRead(() => fresh.db.revoke());
      assert.deepEqual(await fresh.service.observeBoundContent(fresh.attempt), pending("observation-not-confirmed"));
      assert.equal(fresh.db.inspect().messages.size, 0);
      const mismatched = setup();
      assert.equal(await mismatched.service.record(mismatched.input), true);
      mismatched.db.corruptReadback();
      assert.deepEqual(await mismatched.service.observeBoundContent(mismatched.attempt), pending("observation-not-confirmed"));
    });

    it(modality + " rejects absent or mismatched source proof, malformed UTF-8 and wrong quote", async () => {
      const f = setup();
      assert.equal(await f.service.record(f.input), true);
      assert.deepEqual(await f.service.observeBoundContent({ ...f.attempt, reply: { ...f.input.reply, quotedProviderMessageId: "different" } }), pending("different-quote"));
      assert.equal(f.reads(), 0);
      f.setProof(null);
      assert.deepEqual(await f.service.observeBoundContent(f.attempt), pending("content-unverified"));
      f.setProof({ ...f.canonical, envelope: { ...f.canonical.envelope, sourceRef: "other-source" } });
      assert.deepEqual(await f.service.observeBoundContent(f.attempt), pending("content-unverified"));
      const invalid = Buffer.from([0xc3, 0x28]);
      f.setProof({ ...f.canonical, sha256: digest(invalid) });
      assert.deepEqual(await f.service.observeBoundContent({ ...f.attempt, deliveredBytes: invalid }), pending("content-unverified"));
      assert.equal(f.db.inspect().messages.size, 0);
    });
  }
});

describe("#1392 inactive exact-quote proposal with real R4 parser", () => {
  const prior = "Pudim com cacau";
  const body = "Pudim com 4 g de cacau";
  const sha = (raw: string) => createHash("sha256").update(raw, "utf8").digest("hex");
  for (const modality of ["text", "audio_transcript"] as const) {
    const setup = async () => {
      const db = fakeStorage();
      const first = fixture("first", modality);
      const newer = fixture("newer", modality);
      newer.snapshot.pending.createdAt = "2026-12-02T10:00:20Z";
      newer.receipt.recordedAt = "2026-12-02T10:01:20Z";
      const lexicon = { async load() { return []; } };
      const makeTarget = (row: typeof first): R4ClarificationTargetProof => {
        const sourceRef = row.snapshot.priorSourceRefs[0];
        const observationId = sourceRef + ":obs:0";
        row.snapshot.pending.observationIds = [observationId];
        return {
          kind: "authenticated-clarification-target", role: "ingredient-amount",
          operationKey: row.request.operationKey, questionRef: row.snapshot.pending.question.ref,
          questionRevision: row.snapshot.questionRevision,
          observationId, priorSpan: { sourceRef, start: 0, end: 15 },
          foodSurface: "pudim", ingredientSurface: "cacau",
        };
      };
      const oldTarget = makeTarget(first);
      const newerTarget = makeTarget(newer);
      // Reference offsets and role were specified independently, not copied from parser output.
      const original = await diagnoseFoodMaterialClarificationEvidence({
        rawText: prior, sourceRef: oldTarget.priorSpan.sourceRef, ownerUserId: 17, modality, locale: "pt-BR",
        lexiconRevision: first.request.lexiconRevision, now: new Date(first.snapshot.pending.createdAt),
      }, lexicon);
      assert.equal(original.ok, false);
      if (original.ok || original.reason !== "unproven-material") throw Error("Original measure must be pending");
      assert.equal(original.affected.length, 1);
      assert.equal(original.affected[0].observationId, oldTarget.observationId);
      assert.deepEqual(original.affected[0].surfaceSpan.span, { start: 0, end: 15 });
      const authenticatedBodies = new Map<string,string>([[first.reply.providerMessageId, body]]);
      const originalProof = { ...first.reply, scope: { ...first.reply.scope } };
      let permitAlternateBody = false;
      const issuer = { async readExactProof(envelope: R4WhatsAppQuotedReply) {
        const pinned = authenticatedBodies.get(envelope.providerMessageId);
        const authEnvelope = permitAlternateBody ? envelope : originalProof;
        return pinned === undefined ? null : {
          kind: "authenticated-parser-input" as const, envelope: authEnvelope, encoding: "utf-8" as const, sha256: sha(pinned),
        };
      } };
      const service = createInactiveR4ClarificationProposals(db.connection(), issuer, lexicon);
      const attempt = { request: first.request, reply: first.reply, deliveredBytes: Buffer.from(body) };
      const replaceAuthorizedBytes = (raw: string) => {
        authenticatedBodies.set(first.reply.providerMessageId, raw);
        permitAlternateBody = true;
        return { ...attempt, deliveredBytes: Buffer.from(raw) };
      };
      return { db, first, newer, oldTarget, newerTarget, issuer, lexicon, service, attempt, replaceAuthorizedBytes };
    };

    it(modality + " produces a 4 g ingredient-amount proposal only for the older explicitly quoted occurrence", async () => {
      const f = await setup();
      assert.equal(await f.service.record({ ...f.first, target: f.oldTarget }), true);
      assert.equal(await f.service.record({ ...f.newer, target: f.newerTarget }), true);
      const before = f.db.inspect().rows;
      assert.deepEqual(await f.service.propose({ ...f.attempt, request: f.newer.request }), {
        status: "pending", reason: "different-quote",
      });
      const answer = await f.service.propose(f.attempt);
      assert.deepEqual(answer, { status: "proposal", proposal: {
        target: f.oldTarget, ownerUserId: 17, amount: { value: 4, unit: "g", evidenceId: f.first.reply.sourceRef + ":obs:0:material:amount",
          anchor: { sourceRef: f.first.reply.sourceRef, start: 10, end: 13 } }, replySha256: sha(body),
      } });
      const next = createInactiveR4ClarificationProposals(f.db.connection(), f.issuer, f.lexicon);
      assert.deepEqual(await next.propose({ ...f.attempt, request: { ...f.first.request, now: "2026-12-02T10:05:00Z" } }), answer);
      assert.equal(f.db.inspect().messages.size, 1);
      assert.equal(f.db.inspect().sources.size, 1);
      assert.deepEqual(f.db.inspect().rows, before);
    });

    it(modality + " does not reinterpret an increment question as an ingredient amount", async () => {
      const f = await setup();
      const increment = "Acrescentei mais 4 g de cacau naquele pudim.";
      const real = await diagnoseFoodMaterialClarificationEvidence({
        rawText: increment, sourceRef: f.first.reply.sourceRef, modality, locale: "pt-BR", ownerUserId: 17,
        lexiconRevision: f.first.request.lexiconRevision, now: new Date(f.first.reply.receivedAt),
      }, f.lexicon);
      assert.equal(real.ok, false);
      if (real.ok || real.reason !== "unproven-material") throw Error("R4 must keep this increment pending");
      assert.equal(real.observations.length, 0);
      const priorIncrement = await diagnoseFoodMaterialClarificationEvidence({
        rawText: "Pudim com mais um pouco de cacau.", sourceRef: f.oldTarget.priorSpan.sourceRef,
        modality, locale: "pt-BR", ownerUserId: 17, lexiconRevision: f.first.request.lexiconRevision,
        now: new Date(f.first.snapshot.pending.createdAt),
      }, f.lexicon);
      if (priorIncrement.ok || priorIncrement.reason !== "unproven-material") throw Error("Original increment must be pending");
      assert.equal(priorIncrement.affected.length, 1);
      assert.equal(priorIncrement.affected[0].observationId, f.oldTarget.observationId);
      assert.deepEqual(priorIncrement.affected[0].surfaceSpan.span, { start: 0, end: 33 });
      const incrementQuestion = {
        ...f.first.snapshot,
        pending: { ...f.first.snapshot.pending,
          question: { code: "quantity_conversion_unproven" as const, ref: f.first.snapshot.pending.question.ref } },
      };
      const target = { ...f.oldTarget, role: "increment-amount" as const, priorSpan: { ...f.oldTarget.priorSpan, end: 33 } };
      assert.equal(await f.service.record({ ...f.first, snapshot: incrementQuestion, target: f.oldTarget }), false);
      assert.equal(await f.service.record({ ...f.first, snapshot: incrementQuestion, target }), true);
      assert.deepEqual(await f.service.propose(f.attempt), { status: "pending", reason: "unsupported-target-role" });
      assert.equal(f.db.inspect().messages.size, 1);
    });

    it(modality + " refuses other foods, competing occurrences, no measure and unresolved increment for ingredient role", async () => {
      for (const raw of [
        "Café com 2 g de cacau; mingau com 3 g de cacau",
        "Pudim com 4 g de cacau; pudim com 9 g de cacau",
        "Sim", "Acrescentei mais 4 g de cacau naquele pudim.",
      ]) {
        const f = await setup();
        assert.equal(await f.service.record({ ...f.first, target: f.oldTarget }), true);
        const snapshot = f.db.inspect().rows;
        assert.deepEqual(await f.service.propose(f.replaceAuthorizedBytes(raw)), { status: "pending", reason: "answer-not-proven" });
        assert.deepEqual(f.db.inspect().rows, snapshot);
      }
    });

    it(modality + " fails closed on an unbound span, mismatched question revision and metadata-only receipt", async () => {
      const f = await setup();
      assert.equal(await f.service.record({ ...f.first, target: { ...f.oldTarget, questionRevision: "revision:stale" } }), false);
      assert.equal(await f.service.record({ ...f.first, target: { ...f.oldTarget, observationId: "other:obs" } }), false);
      assert.equal(await f.service.record({ ...f.first, target: { ...f.oldTarget,
        priorSpan: { ...f.oldTarget.priorSpan, sourceRef: "other:source" } } }), false);
      const claims = createInactiveR4QuestionClaims(f.db.connection(), f.issuer);
      assert.equal(await claims.record(f.first), true);
      assert.equal(await f.service.record({ ...f.first, target: f.oldTarget }), false);
      assert.deepEqual(await f.service.propose(f.attempt), { status: "pending", reason: "target-unverified" });
      assert.equal(f.db.inspect().messages.size, 0);
    });

    it(modality + " recovers identical content after lost acknowledgement, never a replacement on the same envelope", async () => {
      const f = await setup();
      assert.equal(await f.service.record({ ...f.first, target: f.oldTarget }), true);
      f.db.loseConfirmation(true);
      assert.deepEqual(await f.service.propose(f.attempt), { status: "pending", reason: "storage-unavailable" });
      const markers = f.db.inspect().messages;
      const next = createInactiveR4ClarificationProposals(f.db.connection(), f.issuer, f.lexicon);
      const changed = "Pudim com 9 g de cacau";
      assert.deepEqual(await next.propose({ ...f.attempt, deliveredBytes: Buffer.from(changed) }), {
        status: "pending", reason: "content-unverified",
      });
      assert.deepEqual(await next.propose(f.replaceAuthorizedBytes(changed)), {
        status: "pending", reason: "observation-not-confirmed",
      });
      const after = await next.propose(f.replaceAuthorizedBytes(body));
      assert.equal(after.status, "proposal");
      if (after.status === "proposal") assert.equal(after.proposal.amount.value, 4);
      assert.deepEqual(f.db.inspect().messages, markers);
    });
  }
});
