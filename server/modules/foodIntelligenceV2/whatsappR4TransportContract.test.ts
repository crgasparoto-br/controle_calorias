import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "vitest";
import { bindInactiveR4Transport, type R4TransportCandidate, type R4TrustedTransportRead } from "./whatsappR4TransportContract";
import type { R4ClarificationTargetProof } from "./whatsappR4QuestionClaim";

function fixture(modality: "text" | "audio_transcript" = "text") {
  const scope = { ownerUserId: 17, channelPhoneNumberId: "syn:channel", conversationRef: "syn:conv" };
  const target: R4ClarificationTargetProof = { kind: "authenticated-clarification-target", operationKey: "syn:op",
    questionRef: "syn:q", questionRevision: "syn:r1", role: "ingredient-amount", observationId: "syn:obs",
    priorSpan: { sourceRef: "syn:prior", start: 0, end: 6 }, foodSurface: "pudim", ingredientSurface: "cacau" };
  const eventRef = "syn:event";
  const mediaRef = "syn:audio";
  const dispatch = { dispatchRef: "syn:dispatch:original", scope, questionSourceRef: "syn:q-source", target };
  const content = " \nCafé e pudim com 4 g de cacau\t";
  const candidate: R4TransportCandidate = { dispatch, eventRef, deliveredBytes: Buffer.from(content),
    ...(modality === "audio_transcript" ? { transcriptRevision: "syn:transcript:r1" } : {}) };
  const ack = { ...dispatch, primary: true, authorized: true, attempt: "original", providerMessageId: "syn:out",
    recordedAt: "2026-01-01T00:00:01.578Z" } as const;
  const eventBase = { eventRef, scope, providerMessageId: "syn:in", quotedProviderMessageId: "syn:out",
    providerTimestampSeconds: "1767225602", sourceRef: "syn:answer" } as const;
  const text = { ...eventBase, modality: "text", originalDecodedText: content } as const;
  const audio = { ...eventBase, modality: "audio_transcript", mediaRef } as const;
  const transcript = { eventRef, mediaRef, scope, sourceRef: eventBase.sourceRef,
    revision: "syn:transcript:r1", acceptedText: content } as const;
  const calls: unknown[] = [];
  const source: R4TrustedTransportRead = {
    async readOriginalPrimaryDispatch(ref) { calls.push(["primary", ref]); return structuredClone(ack); },
    async readAuthenticatedEnvelope(ref) { calls.push(["envelope", ref]); return structuredClone(modality === "text" ? text : audio); },
    async readAcceptedTranscript(input) { calls.push(["transcript", input]); return structuredClone(transcript); },
  };
  return { ack, text, audio, transcript, candidate, source, calls, content };
}
const pending = (reason: string) => ({ status: "pending", reason });

for (const modality of ["text", "audio_transcript"] as const) {
  it("exact proof for " + modality + " preserves original bytes, target, timestamps and stage identity", async () => {
    const f = fixture(modality);
    const r = await bindInactiveR4Transport(f.source, f.candidate);
    assert.equal(r.status, "bound"); if (r.status !== "bound") throw Error("expected admitted result");
    assert.equal(r.receipt.recordedAt, f.ack.recordedAt);
    assert.equal(r.reply.receivedAt, "2026-01-01T00:00:02.000Z");
    assert.equal(r.originalProviderTimestampSeconds, "1767225602");
    assert.deepEqual(r.target, f.candidate.dispatch.target);
    assert.equal(r.reply.modality, modality);
    const expected = createHash("sha256").update(f.content).digest("hex");
    assert.equal((await r.authenticatedInput.readExactProof(r.reply))?.sha256, expected);
    assert.equal(await r.authenticatedInput.readExactProof({ ...r.reply, receivedAt: "2026-01-01T00:00:02.001Z" }), null);
    assert.deepEqual(f.calls, [["primary", f.ack.dispatchRef], ["envelope", f.candidate.eventRef],
      ...(modality === "audio_transcript" ? [["transcript", { eventRef: f.audio.eventRef, mediaRef: f.audio.mediaRef }]] : [])]);
  });
}
it("no primary authorization, auxiliary ack, retry or missing receipt is not substituted or retried", async () => {
  for (const mutation of [null, { authorized: false }, { primary: false }, { attempt: "fallback" },
    { dispatchRef: "syn:dispatch:retry" }, { recordedAt: "" }]) {
    const f = fixture();
    const returned = mutation === null ? null : { ...f.ack, ...mutation };
    const source = { ...f.source,
      readOriginalPrimaryDispatch: async (ref: string) => { f.calls.push(ref); return returned; },
    } as R4TrustedTransportRead; // The harness simulates a malformed source response.
    assert.deepEqual(await bindInactiveR4Transport(source, f.candidate), pending("primary-unverified"));
    assert.deepEqual(f.calls, [f.ack.dispatchRef]);
  }
});
it("outbound occurrence, revision, prior span, scope and question source are independently fixed", async () => {
  const f = fixture();
  for (const changed of [
    { target: { ...f.ack.target, questionRevision: "syn:r2" } },
    { target: { ...f.ack.target, operationKey: "syn:op:other" } },
    { target: { ...f.ack.target, questionRef: "syn:q:other" } },
    { target: { ...f.ack.target, observationId: "syn:obs:other" } },
    { target: { ...f.ack.target, priorSpan: { ...f.ack.target.priorSpan, end: 5 } } },
    { target: { ...f.ack.target, role: "increment-amount" as const } },
    { scope: { ...f.ack.scope, channelPhoneNumberId: "syn:channel:other" } },
    { questionSourceRef: "syn:question:other" },
  ]) assert.deepEqual(await bindInactiveR4Transport({ ...f.source, async readOriginalPrimaryDispatch() { return { ...f.ack, ...changed }; } },
    f.candidate), pending("primary-unverified"));
  assert.deepEqual(f.calls, []);
});
it("missing inbound authority, changed quote/scope/source or noncanonical/missing time stays pending", async () => {
  const f = fixture();
  for (const changed of [
    null, { eventRef: "syn:other" }, { quotedProviderMessageId: "syn:other-out" },
    { sourceRef: f.ack.questionSourceRef }, { providerMessageId: f.ack.providerMessageId },
    { scope: { ...f.text.scope, ownerUserId: 18 } },
    { scope: { ...f.text.scope, conversationRef: "syn:other-conversation" } },
    { providerTimestampSeconds: "" }, { providerTimestampSeconds: "1767225602000" },
    { providerTimestampSeconds: "1767225600" },
  ]) assert.deepEqual(await bindInactiveR4Transport({ ...f.source, async readAuthenticatedEnvelope() {
    return changed === null ? null : { ...f.text, ...changed };
  } }, f.candidate), pending("envelope-unverified"));
});
it("keeps the reply pending when provider seconds cannot establish order after ACK milliseconds in the same second", async () => {
  const f = fixture();
  assert.equal(f.ack.recordedAt, "2026-01-01T00:00:01.578Z");
  const sameSecond = { ...f.source, async readAuthenticatedEnvelope() {
    return { ...f.text, providerTimestampSeconds: "1767225601" };
  } };
  assert.deepEqual(await bindInactiveR4Transport(sameSecond, f.candidate), pending("envelope-unverified"));

  // The next second is the first available provider timestamp whose lower
  // bound follows this ACK. Never round the ACK down to permit the quote.
  const later = await bindInactiveR4Transport(f.source, f.candidate);
  assert.equal(later.status, "bound");
  if (later.status !== "bound") throw Error("the next second should be admissible");
  assert.equal(later.reply.receivedAt, "2026-01-01T00:00:02.000Z");
  assert.equal(later.receipt.recordedAt, f.ack.recordedAt);
});
it("text is compared as original UTF-8 bytes, not folded, trimmed, normalized, or substituted", async () => {
  const f = fixture();
  for (const text of [f.content.trim(), f.content.normalize("NFD"), f.content + " ", "Pudim com 9 g de cacau"]) {
    assert.deepEqual(await bindInactiveR4Transport(f.source, { ...f.candidate, deliveredBytes: Buffer.from(text) }),
      pending("content-divergent"));
  }
  assert.deepEqual(await bindInactiveR4Transport({ ...f.source, async readAuthenticatedEnvelope() {
    return { ...f.text, originalDecodedText: "\ud800" };
  } }, { ...f.candidate, deliveredBytes: Buffer.from("\ud800") }), pending("content-divergent"));
});
it("audio requires independent accepted transcript for the same event/media/scope/source and exact revision", async () => {
  const f = fixture("audio_transcript");
  for (const changed of [null, { revision: "syn:transcript:current-elsewhere" }, { mediaRef: "syn:other-audio" },
    { eventRef: "syn:other-event" }, { sourceRef: "syn:other-origin" }, { scope: { ...f.audio.scope, ownerUserId: 19 } }]) {
    assert.deepEqual(await bindInactiveR4Transport({ ...f.source, async readAcceptedTranscript() {
      return changed === null ? null : { ...f.transcript, ...changed };
    } }, f.candidate), pending("transcript-unverified"));
  }
  assert.deepEqual(await bindInactiveR4Transport(f.source, { ...f.candidate, transcriptRevision: undefined }),
    pending("transcript-unverified"));
  assert.deepEqual(await bindInactiveR4Transport(f.source, { ...f.candidate, deliveredBytes: Buffer.from("new transcript") }),
    pending("content-divergent"));
});
it("authority outage refuses, and the caller cannot substitute bytes while a trusted read is pending", async () => {
  const f = fixture();
  assert.deepEqual(await bindInactiveR4Transport({ ...f.source, async readAuthenticatedEnvelope() { throw Error("fixture unavailable"); } },
    f.candidate), pending("authority-unavailable"));

  let release!: () => void;
  const locked = new Promise<void>(r => { release = r; });
  const mutated = Buffer.from(" ".repeat(Buffer.byteLength(f.content)));
  let readCount = 0;
  const promise = bindInactiveR4Transport({ ...f.source, async readOriginalPrimaryDispatch(ref) {
    readCount++; await locked; return f.source.readOriginalPrimaryDispatch(ref);
  } }, { ...f.candidate, deliveredBytes: mutated });
  assert.equal(readCount, 1);
  mutated.write(f.content);
  release();
  assert.deepEqual(await promise, pending("content-divergent"));
});
