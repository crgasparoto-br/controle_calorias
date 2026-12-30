import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COOKIE_NAME } from "@shared/const";
import { createContext } from "../../_core/context";
import { sdk } from "../../_core/sdk";
import { router } from "../../_core/trpc";
import { getAiUsageGate, setAiUsageGate } from "../../_core/ai/usageGate";
import { getCurrentAiUsageScope, runWithAiUsageScope } from "../../_core/ai/usageContext";
import { createProcessDraftProcedure } from "../../nutritionRouter";
import { createMemoryLocalUser, purgeMemoryLocalUser } from "../../repositories/localAuthMemoryStore";
import { createProcessMealDraftHandler, type NativeWebDraftGrant } from "../meals/processDraftHandler";
import { acquireMaterialTurn } from "./materialAcquisition";
import { nativeWebBindingForReader, prepareInactiveNativeWebAudio, prepareInactiveNativeWebText } from "./materialAcquisitionWeb";
import { createMaterialSyntheticTransport } from "./materialAcquisitionSyntheticTransport";
import { digestOriginalMaterialTurn, type AdmittedMaterialTurn } from "./materialAcquisitionSource";
import type { FoodKnowledgeStore } from "./knowledgeRead";

const sentinels = vi.hoisted(() => {
  const denied = () => { throw Error("Inactive native Web operation must not reach effects or V1"); };
  return { legacy: vi.fn(denied), extract: vi.fn(denied), upload: vi.fn(denied),
    draft: vi.fn(denied), effects: vi.fn(denied), transcribe: vi.fn(denied) };
});
// Only DB/provider/effect boundaries are isolated. Real SDK, native auth
// context, protected procedure, R5, LCL, capability executor and C2 run.
vi.mock("../../db", async importOriginal => ({
  ...await importOriginal<typeof import("../../db")>(),
  getDb: async () => null,
  createPendingMealInference: sentinels.draft,
  confirmPendingMeal: sentinels.effects,
}));
vi.mock("../../nutritionEngine", async importOriginal => ({
  ...await importOriginal<typeof import("../../nutritionEngine")>(),
  processMealInput: sentinels.legacy,
}));
vi.mock("../../mealAiExtraction", async importOriginal => ({
  ...await importOriginal<typeof import("../../mealAiExtraction")>(),
  extractWithAi: sentinels.extract,
}));
vi.mock("../../storage", async importOriginal => ({
  ...await importOriginal<typeof import("../../storage")>(),
  storagePut: sentinels.upload,
}));
vi.mock("../../_core/voiceTranscription", async importOriginal => ({
  ...await importOriginal<typeof import("../../_core/voiceTranscription")>(),
  transcribeAudio: sentinels.transcribe,
}));

const text = "120 g de pera";
const revisions = { code: "synthetic-code", knowledge: "kb", lexicon: "lex", policy: "policy", resolver: "c2" };
const empty = { textualOccurrences: [], ocrBlocks: [], visualObservations: [] };
const match = {
  kind: "match", matchingEvidence: "exact_variant", foodId: 101, variantId: 102, profileId: 103,
  variantName: "Pera", sourceId: 104, sourceVersion: "source-1", sourceReference: "https://example.invalid/pera",
  nutrition: { caloriesKcal: 50, proteinG: 1, carbG: 12, fatG: 0.2, basisQuantity: 100, basisUnit: "g" },
  governanceStatus: "verified", portions: [],
} as const;

function fixture() {
  const context = { readSource: vi.fn(async (..._args: Parameters<Parameters<typeof prepareInactiveNativeWebText>[1]["contextReader"]["readSource"]>) => ({ entries: [] })) };
  const lexical = { load: vi.fn(async () => []) };
  const knowledge: FoodKnowledgeStore = {
    readLocal: vi.fn(async () => match),
    readPendingEvidence: vi.fn(async () => null),
    stagePendingEvidence: vi.fn(async () => { throw Error("No stage"); }),
  };
  const transports: ReturnType<typeof createMaterialSyntheticTransport>[] = [];
  function prepare(grant: NativeWebDraftGrant) {
    return prepareInactiveNativeWebText(grant, { revisions, contextReader: context });
  }
  function prepareAudio(grant: NativeWebDraftGrant) {
    return prepareInactiveNativeWebAudio(grant, { revisions, contextReader: context });
  }
  function dependencies(admission: AdmittedMaterialTurn, report: "exact" | "empty" = "exact",
    transcript?: string, enableTranscription = true, provisionalMiss = false) {
    // Independent test input: the current utterance's single declared whole
    // occurrence, not a parser-derived expected answer. The source ID is
    // determined by the canonical server-owned trace of this actual request.
    const sourceRef = "acq:" + createHash("sha256").update(JSON.stringify([
      admission.authenticatedOwnerUserId, admission.original.operation.traceId,
      admission.original.audio ? `transcript:${admission.original.audio.sourceRef}` : "text",
    ])).digest("hex");
    const transport = createMaterialSyntheticTransport({
      selectors: { AI_MEAL_TEXT_PROVIDER: "openai", AI_MEAL_TEXT_MODEL: "gpt-4.1-mini",
        AI_TRANSCRIPTION_PROVIDER: "openai", AI_TRANSCRIPTION_MODEL: "whisper-1" },
      ...(transcript !== undefined ? { transcripts: [transcript], enableTranscription } : {}),
      ...(provisionalMiss ? { provisionalMiss: true } : {}),
      reports: [JSON.stringify(report === "exact" ? {
        ...empty, textualOccurrences: [{ sourceRef, span: { start: 0, end: text.length } }],
      } : empty)],
    });
    transports.push(transport);
    return {
      sourceReader: admission.sourceReader, contextReader: admission.contextReader,
      now: admission.now, lexicon: lexical, knowledge, syntheticTransport: transport.handle,
    };
  }
  function noAcquisition() {
    expect(context.readSource).not.toHaveBeenCalled();
    expect(lexical.load).not.toHaveBeenCalled();
    expect(knowledge.readLocal).not.toHaveBeenCalled();
    expect(knowledge.readPendingEvidence).not.toHaveBeenCalled();
    expect(transports.flatMap(value => value.observedRequests())).toHaveLength(0);
    expect(transports.flatMap(value => value.observedAudioRequests())).toHaveLength(0);
  }
  return { context, lexical, knowledge, prepare, prepareAudio, dependencies, transports, noAcquisition };
}

async function withNativeRoute<T, R>(consume: (grant: NativeWebDraftGrant) => Promise<T>, run: (
  request: (input: unknown, cookie?: string) => Promise<{ status: number; body: any }>,
) => Promise<R>) {
  const app = express();
  app.use(express.json());
  const actualRouter = router({ nutrition: router({ meals: router({ processDraft: createProcessDraftProcedure(consume) }) }) });
  app.use("/api/trpc", createExpressMiddleware({ router: actualRouter, createContext }));
  const server = createServer(app);
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const address = server.address() as AddressInfo;
  try {
    return await run(async (input, cookie) => {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/trpc/nutrition.meals.processDraft`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(cookie ? { cookie: `${COOKIE_NAME}=${cookie}` } : {}) },
        body: JSON.stringify({ json: input }),
      });
      return { status: response.status, body: await response.json() };
    });
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

const createdUsers: number[] = [];
async function syntheticUser(suffix: string) {
  const user = createMemoryLocalUser({
    name: "Synthetic native Web", email: `native-web-${suffix}@example.invalid`, passwordHash: "synthetic-only",
  }, () => `native-web-${suffix}`);
  createdUsers.push(user.id);
  const token = await sdk.signSession({ userId: user.id, email: user.email!, name: user.name!, role: "user" });
  const { passwordHash: _ignored, ...publicUser } = user;
  return { user: publicUser, token };
}
beforeEach(() => {
  vi.clearAllMocks();
  // Never read a real secret, or enable a live gate, in this fixture.
  vi.stubEnv("JWT_SECRET", "native-web-signed-fixture-only-not-a-credential");
  vi.stubEnv("DEV_AUTH_BYPASS", "false");
  expect(getAiUsageGate()).toBeNull();
});
afterEach(() => {
  for (const id of createdUsers.splice(0)) purgeMemoryLocalUser(id);
  vi.unstubAllEnvs();
  expect(sentinels.legacy).not.toHaveBeenCalled();
  expect(sentinels.extract).not.toHaveBeenCalled();
  expect(sentinels.upload).not.toHaveBeenCalled();
  expect(sentinels.transcribe).not.toHaveBeenCalled();
  expect(sentinels.draft).not.toHaveBeenCalled();
  expect(sentinels.effects).not.toHaveBeenCalled();
});

describe("inactive native authenticated Web text, actual processDraft protected boundary", () => {
  it("default native handler preserves exactly the old dispatch arguments, no inactive authority read", async () => {
    const account = await syntheticUser("default-dispatch");
    const input = { source: "web" as const, text };
    const legacy = vi.fn(async () => ({ sentinel: "existing-handler" }));
    const readTimeZone = vi.fn(async () => "America/Sao_Paulo");
    const hasNativeContext = vi.fn(() => { throw Error("default must not read inactive proof"); });
    const handler = createProcessMealDraftHandler({ legacy, readTimeZone, hasNativeContext });
    expect(await handler({ ctx: { user: account.user } as never, input })).toEqual({ sentinel: "existing-handler" });
    expect(readTimeZone).toHaveBeenCalledTimes(1);
    expect(readTimeZone).toHaveBeenCalledWith(account.user.id);
    expect(legacy).toHaveBeenCalledTimes(1);
    expect(legacy).toHaveBeenCalledWith(account.user.id, input, "America/Sao_Paulo");
    expect(hasNativeContext).not.toHaveBeenCalled();
  });

  it("H01 text subset: genuine SDK cookie and native owner scope through canonical acquisition/C2", async () => {
    const account = await syntheticUser("positive"), state = fixture();
    const outcomes: Awaited<ReturnType<typeof acquireMaterialTurn>>[] = [];
    await withNativeRoute(async grant => {
      const nativeScope = getCurrentAiUsageScope();
      expect(nativeScope?.userId).toBe(account.user.id);
      const admitted = state.prepare(grant);
      expect(admitted.authenticatedOwnerUserId).toBe(account.user.id);
      expect(admitted.original.text).toBe(text);
      expect(admitted.original.operation.ownerUserId).toBe(account.user.id);
      const observed = await acquireMaterialTurn(admitted.original, admitted.authenticatedOwnerUserId, state.dependencies(admitted));
      outcomes.push(observed);
      expect(getCurrentAiUsageScope()).toBe(nativeScope); // never clear/rebind native attribution
      // A fresh transport cannot replay the same admitted source in its
      // original scope; the source-reader's one-shot authority was consumed.
      await expect(acquireMaterialTurn(admitted.original, admitted.authenticatedOwnerUserId, state.dependencies(admitted))).rejects.toThrow();
      // This isolated handoff exposes only a diagnostic status, not raw source
      // or a new production draft/route response.
      return { status: observed.status };
    }, async request => {
      const response = await request({ source: "web", text }, account.token);
      expect(response.status).toBe(200);
      expect(response.body.result.data.json).toEqual({ status: "prepared" });
    });
    const observed = outcomes[0];
    expect(observed?.sourceContext.sources[0].rawText).toBe(text);
    expect(observed?.envelope.contextSources.previousMessage.status).toBe("not_applicable");
    expect(observed?.acquisition).toEqual({ capability: "MEAL_TEXT", attempted: true });
    expect(observed?.decisions[0].nutrition.consumed?.calories).toBe(60);
    expect(state.transports[0].observedRequests()).toHaveLength(1);
    expect(state.transports[1].observedRequests()).toHaveLength(0);
    expect(state.context.readSource).toHaveBeenCalledTimes(2);
    for (const [key, scope] of state.context.readSource.mock.calls) {
      expect(key).not.toBe("previousMessage");
      expect(scope.ownerUserId).toBe(account.user.id);
      expect(scope.traceId).toBe(observed?.envelope.traceId);
    }
    expect(state.knowledge.readLocal).toHaveBeenCalledTimes(1);
  });

  it("H04 text subset: unqualified spoon holds before MEAL_TEXT, and empty report gives no nutrition", async () => {
    const account = await syntheticUser("clarification");
    const blocked = fixture(), siblingState = fixture(), emptyState = fixture();
    const outcomes: Awaited<ReturnType<typeof acquireMaterialTurn>>[] = [];
    await withNativeRoute(async grant => {
      // No expectations inferred by calling the parser in the test.
      const state = [blocked, siblingState, emptyState][outcomes.length];
      const admitted = state.prepare(grant);
      const result = await acquireMaterialTurn(admitted.original, account.user.id, state.dependencies(admitted, "empty"));
      outcomes.push(result);
      return { status: result.status };
    }, async request => {
      expect((await request({ text: "uma colher de arroz" }, account.token)).body.result.data.json.status).toBe("quantity_clarification");
      expect((await request({ text: "uma colher de arroz e uma banana" }, account.token)).body.result.data.json.status).toBe("quantity_clarification");
      expect((await request({ text }, account.token)).body.result.data.json.status).toBe("empty_acquisition");
    });
    expect(outcomes[0].acquisition).toEqual({ capability: null, attempted: false });
    expect(outcomes[0].observations.some(row => row.rawInput === "uma colher de arroz")).toBe(true);
    expect(outcomes[0].decisions).toEqual([]);
    expect(blocked.transports[0].observedRequests()).toHaveLength(0);
    expect(blocked.knowledge.readLocal).not.toHaveBeenCalled();
    expect(outcomes[1].acquisition).toEqual({ capability: null, attempted: false });
    expect(outcomes[1].sourceContext.sources[0].rawText).toBe("uma colher de arroz e uma banana");
    expect(outcomes[1].observations.some(row => row.identityHints.foodName === "banana" && row.quantityHints.value === 1)).toBe(true);
    expect(outcomes[1].decisions).toEqual([]);
    expect(siblingState.transports[0].observedRequests()).toHaveLength(0);
    expect(siblingState.knowledge.readLocal).not.toHaveBeenCalled();
    expect(outcomes[2].acquisition).toEqual({ capability: "MEAL_TEXT", attempted: true });
    expect(outcomes[2].decisions).toEqual([]);
    expect(emptyState.knowledge.readLocal).not.toHaveBeenCalled();
  });

  it("refuses unsigned/forged/expired/deleted account sessions and caller authority/media", async () => {
    const account = await syntheticUser("negative"), deleted = await syntheticUser("deleted");
    purgeMemoryLocalUser(deleted.user.id);
    const expired = await sdk.signSession({ userId: account.user.id, email: account.user.email!,
      name: account.user.name!, role: "user" }, { expiresInMs: -1_000 });
    const state = fixture();
    const consume = vi.fn(async (_grant: NativeWebDraftGrant) => { throw Error("unexpected admission"); });
    await withNativeRoute(consume, async request => {
      for (const token of [undefined, account.token.split(".").slice(0, 2).join(".") + ".invalid", expired, deleted.token])
        expect((await request({ text }, token)).status).toBeGreaterThanOrEqual(400);
      for (const input of [
        { text, source: "whatsapp" }, { text: "   " }, { text: "\ud800" },
        { text, ownerUserId: deleted.user.id }, { text, turnRef: "forged" },
        { text, image: { base64: "ZmFrZQ==", mimeType: "image/png" } },
        { text, audio: { base64: "ZmFrZQ==", mimeType: "audio/webm" } },
      ]) expect((await request(input, account.token)).status).toBeGreaterThanOrEqual(400);
    });
    expect(consume).not.toHaveBeenCalled();
    state.noAcquisition();
  });

  it("fabricated createCaller context, arbitrary scope, malicious construction verifier without matching signed cookie cannot mint", async () => {
    const account = await syntheticUser("fabricated"), foreign = await syntheticUser("foreign");
    const consume = vi.fn(async (_grant: NativeWebDraftGrant) => { throw Error("unexpected admission"); });
    const actual = router({ meals: router({ processDraft: createProcessDraftProcedure(consume) }) });
    const fabricated = { req: { headers: { cookie: `${COOKIE_NAME}=${account.token}` }, aborted: false },
      res: {}, user: account.user } as never;
    await expect(actual.createCaller(fabricated).meals.processDraft({ text })).rejects.toThrow();
    // Even a trusted-code construction verifier that lies cannot mint an
    // unsigned/foreign source: the real canonical session check is separate.
    const malicious = createProcessMealDraftHandler({
      hasNativeContext: () => true, readTimeZone: async () => "America/Sao_Paulo",
      legacy: async () => { throw Error("unexpected default"); },
    }, consume);
    for (const cookie of [undefined, `${COOKIE_NAME}=${foreign.token}`]) {
      const ctx = { req: { headers: { cookie } }, res: {}, user: account.user } as never;
      await expect(runWithAiUsageScope({ userId: account.user.id }, () => malicious({
        ctx, input: { source: "web", text },
      }))).rejects.toThrow();
    }
    expect(() => prepareInactiveNativeWebText({ kind: "native-web-draft-text" }, {
      revisions, contextReader: fixture().context,
    })).toThrow();
    expect(consume).not.toHaveBeenCalled();
  });

  it.each(["wrapped", "foreign", "changed", "swapped-context", "nested-scope", "gate-before", "gate-after-lexicon"] as const)(
    "refuses %s before downstream dispatch or lookup", async mode => {
      const account = await syntheticUser(mode), state = fixture();
      const gate = vi.fn(async () => { throw Error("real usage gate must not run in inactive path"); });
      const raw = mode === "changed" ? " 120 g de pe\u0301ra \n" : text;
      await withNativeRoute(async grant => {
        const admitted = state.prepare(grant);
        expect(admitted.original.text).toBe(raw);
        const deps = state.dependencies(admitted);
        const wrapped = { readOriginalTurn: vi.fn(admitted.sourceReader.readOriginalTurn.bind(admitted.sourceReader)) };
        const owner = mode === "foreign" ? account.user.id + 1000 : account.user.id;
        const original = mode === "changed" ? { ...admitted.original, text: "240 g de pera" } : admitted.original;
        if (mode === "wrapped") deps.sourceReader = wrapped;
        if (mode === "swapped-context") deps.contextReader = state.context;
        try {
          if (mode === "gate-before") setAiUsageGate(gate);
          if (mode === "gate-after-lexicon") state.lexical.load.mockImplementation(async () => { setAiUsageGate(gate); return []; });
          const execute = () => acquireMaterialTurn(original, owner, deps);
          await expect(mode === "nested-scope"
            ? runWithAiUsageScope({ userId: owner }, execute) : execute()).rejects.toThrow();
          expect(wrapped.readOriginalTurn).not.toHaveBeenCalled();
          return { status: "blocked" };
        } finally {
          if (getAiUsageGate() === gate) setAiUsageGate(null);
        }
      }, async request => {
        const response = await request({ text: raw }, account.token);
        if (mode === "gate-before" || mode === "gate-after-lexicon" || mode === "nested-scope") expect(response.status).toBeGreaterThanOrEqual(400);
        else expect(response.body.result.data.json.status).toBe("blocked");
      });
      if (mode !== "gate-after-lexicon") state.noAcquisition();
      expect(state.transports.flatMap(value => value.observedRequests())).toHaveLength(0);
      expect(state.knowledge.readLocal).not.toHaveBeenCalled();
      expect(gate).not.toHaveBeenCalled();
    },
  );

  it("active gate stops native admission itself and stale/replayed source never executes", async () => {
    const account = await syntheticUser("replay"), state = fixture();
    const gate = vi.fn(async () => { throw Error("unexpected gate"); });
    const refused = vi.fn(async (_grant: NativeWebDraftGrant) => { throw Error("unexpected admission"); });
    try {
      setAiUsageGate(gate);
      await withNativeRoute(refused, async request => expect((await request({ text }, account.token)).status).toBeGreaterThanOrEqual(400));
    } finally { if (getAiUsageGate() === gate) setAiUsageGate(null); }
    expect(refused).not.toHaveBeenCalled();
    expect(gate).not.toHaveBeenCalled();
    let retained: AdmittedMaterialTurn | undefined;
    await withNativeRoute(async grant => {
      const admitted = state.prepare(grant);
      expect(() => state.prepare(grant)).toThrow(); // native grant consumed once
      retained = admitted;
      return { status: "prepared-source-only" };
    }, async request => {
      expect((await request({ text }, account.token)).status).toBe(200);
    });
    expect(retained).toBeDefined();
    await expect(acquireMaterialTurn(retained!.original, account.user.id, state.dependencies(retained!))).rejects.toThrow();
    await expect(runWithAiUsageScope({ userId: account.user.id },
      () => acquireMaterialTurn(retained!.original, account.user.id, state.dependencies(retained!)))).rejects.toThrow();
    const foreign = await syntheticUser("old-reader-foreign");
    const fresh = fixture();
    await withNativeRoute(async grant => {
      const current = fresh.prepare(grant);
      await expect(acquireMaterialTurn(current.original, foreign.user.id, state.dependencies(retained!))).rejects.toThrow();
      return { status: "blocked" };
    }, async request => {
      expect((await request({ text }, foreign.token)).body.result.data.json.status).toBe("blocked");
    });
    state.noAcquisition();
    fresh.noAcquisition();
  });
});

// A tiny locally authored PCM WAV (two zero samples). The provider response
// is a synthetic transport fixture, not an assertion of real ASR accuracy.
const wav = Buffer.alloc(48);
wav.write("RIFF", 0); wav.writeUInt32LE(40, 4); wav.write("WAVEfmt ", 8);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28);
wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(4, 40);
const audio = { base64: wav.toString("base64"), mimeType: "audio/wav", fileName: "synthetic.wav" };
const audioDigest = createHash("sha256").update(wav).digest("hex");

describe("inactive native Web inline audio through authenticated boundary and R5", () => {
  it("binds admitted exact bytes to real transcription capability and the same material result as text", async () => {
    const account = await syntheticUser("audio-positive"), state = fixture(), textState = fixture();
    const outcomes: Awaited<ReturnType<typeof acquireMaterialTurn>>[] = [];
    await withNativeRoute(async grant => {
      const scope = getCurrentAiUsageScope();
      expect(scope?.userId).toBe(account.user.id);
      if (grant.kind === "native-web-draft-text") {
        const admitted = textState.prepare(grant);
        const binding = nativeWebBindingForReader(admitted.sourceReader);
        expect(binding?.grant).toBe(grant);
        expect(binding?.contextReader).toBe(admitted.contextReader);
        expect(binding?.admitsInlineAudio).toBe(false);
        expect(Object.isFrozen(binding)).toBe(true);
        const result = await acquireMaterialTurn(admitted.original, account.user.id,
          textState.dependencies(admitted, "exact", undefined, true, true));
        outcomes.push(result);
        expect(getCurrentAiUsageScope()).toBe(scope);
        return { status: result.status };
      }
      const admitted = state.prepareAudio(grant);
      const binding = nativeWebBindingForReader(admitted.sourceReader);
      expect(binding?.grant).toBe(grant);
      expect(binding?.contextReader).toBe(admitted.contextReader);
      expect(binding?.admitsInlineAudio).toBe(true);
      expect(Object.isFrozen(binding)).toBe(true);
      expect(admitted.original.audio).toMatchObject({ transcript: null, inline: audio });
      const originalSha256 = digestOriginalMaterialTurn(admitted.original);
      const dependencies = state.dependencies(admitted, "exact", text, true, true);
      const result = await acquireMaterialTurn(admitted.original, account.user.id, dependencies);
      outcomes.push(result);
      expect(result.transcription).toEqual({
        originalSha256, bytesSha256: audioDigest, mimeType: "audio/wav",
        sourceRef: result.sourceContext.sources[0].sourceRef, attempted: true, status: "transcribed",
        transcriptSha256: createHash("sha256").update(text).digest("hex"),
      });
      expect(getCurrentAiUsageScope()).toBe(scope);
      // A new synthetic transport does not revive a consumed source grant.
      await expect(acquireMaterialTurn(admitted.original, account.user.id,
        state.dependencies(admitted, "exact", text))).rejects.toThrow();
      return { status: result.status };
    }, async request => {
      for (const input of [{ source: "web", audio }, { source: "web", text }]) {
        const response = await request(input, account.token);
        expect(response.status).toBe(200);
        expect(response.body.result.data.json.status).toBe("prepared");
      }
    });
    expect(outcomes).toHaveLength(2);
    const [result, direct] = outcomes;
    // Independent material oracle: exact written quantity, lexical literal
    // and UTF-16 spans from the public utterance, not outputs of the producer.
    // The synthetic governed match is 50 kcal/100 g; 120 g is exactly 60 kcal.
    for (const [observed, modality, origin] of [
      [result, "audio_transcript", "transcription"], [direct, "text", "text"],
    ] as const) {
      expect(observed.sourceContext.sources).toHaveLength(1);
      const source = observed.sourceContext.sources[0];
      expect(source).toMatchObject({ origin, rawText: text, status: "available" });
      expect(source).not.toHaveProperty("transcriptionConfidence");
      expect(observed.observations).toHaveLength(1);
      const row = observed.observations[0];
      expect(row).toMatchObject({ modality, rawInput: text,
        identityHints: { foodName: "pera" }, quantityHints: { value: 120, unit: "g" },
        surfaceSpan: { sourceRef: source.sourceRef, span: { start: 0, end: 13 }, region: null } });
      const names = row.evidence.filter(e => e.field === "identity.foodName");
      const quantities = row.evidence.filter(e => e.field === "quantity.value");
      expect(names).toEqual([expect.objectContaining({ value: "pera", unit: null, origin,
        confidence: null, anchor: { sourceRef: source.sourceRef, span: { start: 9, end: 13 }, region: null } })]);
      expect(quantities).toEqual([expect.objectContaining({ value: 120, unit: "g", origin,
        confidence: null, anchor: { sourceRef: source.sourceRef, span: { start: 0, end: 5 }, region: null } })]);
      const raw = row.rawInput, nameSpan = names[0].anchor.span, quantitySpan = quantities[0].anchor.span;
      if (typeof raw !== "string" || !nameSpan || !quantitySpan) throw Error("missing material anchors");
      expect(raw.slice(nameSpan.start, nameSpan.end)).toBe("pera");
      expect(raw.slice(quantitySpan.start, quantitySpan.end)).toBe("120 g");
      expect(observed.acquisition).toEqual({ capability: "MEAL_TEXT", attempted: true });
      expect(observed.decisions).toHaveLength(1);
      expect(observed.decisions[0]).toMatchObject({ materialState: "independent",
        identity: { variantId: 102 }, quantity: { grams: 120 },
        nutrition: { consumed: { calories: 60 } }, scalarProof: { profile: "r4-source-exact" } });
    }
    expect(result.transcription?.sourceRef).toBe(result.sourceContext.sources[0].sourceRef);
    expect(direct).not.toHaveProperty("transcription");
    // Both local reads actually reached the same governed fixture; no
    // persistence or provisional lookup despite a configured miss callback.
    for (const fixtureState of [state, textState]) {
      expect(fixtureState.knowledge.readLocal).toHaveBeenCalledTimes(1);
      expect(fixtureState.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
      expect(fixtureState.transports[0].observedProvisionalCalls()).toBe(0);
      expect(fixtureState.transports[0].observedRequests()).toHaveLength(1);
    }
    expect(state.transports[0].observedAudioRequests()).toEqual([{ provider: "openai", model: "whisper-1",
      mimeType: audio.mimeType, size: wav.length, sha256: audioDigest }]);
    expect(textState.transports[0].observedAudioRequests()).toHaveLength(0);
    const request = state.transports[0].observedRequests()[0].request;
    const content = (request.input as { content: { type: string; text: string }[] }[])[0].content;
    const offered = JSON.parse(content[0].text);
    expect(offered.sources).toEqual([{ sourceRef: result.transcription?.sourceRef, origin: "transcription",
      status: "available", rawText: text }]);
    expect(content[0].text).not.toContain(audio.base64);
    expect(state.transports[1].observedAudioRequests()).toHaveLength(0);
    expect(state.transports[1].observedRequests()).toHaveLength(0);
  });

  it.each([
    { label: "invalid-base64", submitted: { ...audio, base64: "%%" }, response: text, enabled: true, attempted: false, status: "invalid_acquisition" },
    { label: "unsupported-mime", submitted: { ...audio, mimeType: "image/png" }, response: text, enabled: true, attempted: false, status: "invalid_acquisition" },
    { label: "url-only", submitted: { ...audio, base64: "https://example.invalid/audio.wav" }, response: text, enabled: true, attempted: false, status: "invalid_acquisition" },
    { label: "disabled", submitted: audio, response: text, enabled: false, attempted: false, status: "source_unavailable" },
    { label: "empty-transcript", submitted: audio, response: "", enabled: true, attempted: true, status: "source_unavailable" },
    { label: "non-speech", submitted: audio, response: "silêncio", enabled: true, attempted: true, status: "source_unavailable" },
    { label: "isolated-surrogate", submitted: audio, response: text + "\ud800", enabled: true, attempted: true, status: "source_unavailable" },
  ])("H02 preparation: $label stops before meal extraction, no invented text", async scenario => {
    const account = await syntheticUser("audio-" + scenario.label), state = fixture();
    await withNativeRoute(async grant => {
      const admitted = state.prepareAudio(grant);
      const result = await acquireMaterialTurn(admitted.original, account.user.id,
        state.dependencies(admitted, "empty", scenario.response, scenario.enabled));
      expect(result.status).toBe(scenario.status);
      expect(result.transcription?.status).toBe(scenario.status === "invalid_acquisition" ? "invalid_input" : "unavailable");
      expect(result.transcription?.attempted).toBe(scenario.attempted);
      expect(result.transcription?.transcriptSha256).toBeNull();
      expect(result.sourceContext.sources[0]).toMatchObject({ origin: "transcription", rawText: null, status: "unavailable" });
      expect(result.observations[0].identityHints.foodName).toBeNull();
      expect(result.decisions).toEqual([]);
      expect(result.acquisition).toEqual({ capability: null, attempted: false });
      return { status: result.status };
    }, async request => {
      const response = await request({ audio: scenario.submitted }, account.token);
      expect(response.status).toBe(200);
      expect(response.body.result.data.json.status).toBe(scenario.status);
    });
    expect(state.transports[0].observedAudioRequests()).toHaveLength(scenario.attempted ? 1 : 0);
    expect(state.transports[0].observedRequests()).toHaveLength(0);
    expect(state.lexical.load).not.toHaveBeenCalled();
    expect(state.knowledge.readLocal).not.toHaveBeenCalled();
    expect(state.knowledge.readPendingEvidence).not.toHaveBeenCalled();
  });

  it("distinguishes a valid literal U+FFFD from a rejected isolated surrogate", async () => {
    const account = await syntheticUser("audio-valid-replacement"), state = fixture();
    const literal = text + "\ufffd";
    await withNativeRoute(async grant => {
      const admitted = state.prepareAudio(grant);
      const result = await acquireMaterialTurn(admitted.original, account.user.id,
        state.dependencies(admitted, "empty", literal));
      expect(result.transcription).toMatchObject({ status: "transcribed", attempted: true,
        transcriptSha256: createHash("sha256").update(literal).digest("hex") });
      expect(result.sourceContext.sources[0].rawText).toBe(literal);
      expect(result.decisions).toEqual([]);
      return { status: result.status };
    }, async request => {
      expect((await request({ audio }, account.token)).status).toBe(200);
    });
    expect(state.transports[0].observedAudioRequests()).toHaveLength(1);
    expect(state.knowledge.readLocal).not.toHaveBeenCalled();
  });

  it("does not invent meal evidence when a derived transcript reaches an empty R5 report", async () => {
    const account = await syntheticUser("audio-empty-r5"), state = fixture();
    await withNativeRoute(async grant => {
      const admitted = state.prepareAudio(grant);
      const result = await acquireMaterialTurn(admitted.original, account.user.id,
        state.dependencies(admitted, "empty", text));
      expect(result.transcription?.status).toBe("transcribed");
      expect(result.acquisition).toEqual({ capability: "MEAL_TEXT", attempted: true });
      expect(result.status).toBe("empty_acquisition");
      expect(result.decisions).toEqual([]);
      return { status: result.status };
    }, async request => {
      const response = await request({ audio }, account.token);
      expect(response.status).toBe(200);
      expect(response.body.result.data.json.status).toBe("empty_acquisition");
    });
    expect(state.transports[0].observedAudioRequests()).toHaveLength(1);
    expect(state.transports[0].observedRequests()).toHaveLength(1);
    expect(state.knowledge.readLocal).not.toHaveBeenCalled();
    expect(state.knowledge.readPendingEvidence).not.toHaveBeenCalled();
  });

  it("denies a usage gate introduced during native context read without executing that gate", async () => {
    const account = await syntheticUser("audio-gate"), state = fixture();
    const gate = vi.fn(async () => { throw Error("live gate may not run"); });
    state.context.readSource.mockImplementation(async () => { setAiUsageGate(gate); return { entries: [] }; });
    await withNativeRoute(async grant => {
      const admitted = state.prepareAudio(grant);
      try {
        await expect(acquireMaterialTurn(admitted.original, account.user.id,
          state.dependencies(admitted, "exact", text))).rejects.toThrow();
        return { status: "blocked" };
      } finally { if (getAiUsageGate() === gate) setAiUsageGate(null); }
    }, async request => {
      expect((await request({ audio }, account.token)).status).toBeGreaterThanOrEqual(400);
    });
    expect(gate).not.toHaveBeenCalled();
    expect(state.transports[0].observedAudioRequests()).toHaveLength(0);
    expect(state.transports[0].observedRequests()).toHaveLength(0);
  });

  it.each(["bytes", "mime", "filename", "event-time", "caller-transcript", "wrapped-reader", "other-owner"] as const)(
    "refuses changed %s before context, transcription or R5", async mode => {
      const account = await syntheticUser("audio-bind-" + mode), state = fixture();
      await withNativeRoute(async grant => {
        const admitted = state.prepareAudio(grant);
        const deps = state.dependencies(admitted, "exact", text);
        const original = structuredClone(admitted.original);
        if (!original.audio?.inline) throw Error("missing original audio");
        if (mode === "bytes") original.audio.inline.base64 = Buffer.from("other bytes").toString("base64");
        if (mode === "mime") original.audio.inline.mimeType = "audio/mpeg";
        if (mode === "filename") original.audio.inline.fileName = "different.wav";
        if (mode === "event-time") original.occurredAtUtc = new Date(Date.parse(original.occurredAtUtc) - 1000).toISOString();
        if (mode === "caller-transcript") original.audio.transcript = text;
        if (mode === "wrapped-reader") deps.sourceReader = { readOriginalTurn: admitted.sourceReader.readOriginalTurn };
        const owner = mode === "other-owner" ? account.user.id + 1000 : account.user.id;
        await expect(acquireMaterialTurn(original, owner, deps)).rejects.toThrow();
        return { status: "blocked" };
      }, async request => {
        expect((await request({ audio }, account.token)).body.result.data.json.status).toBe("blocked");
      });
      state.noAcquisition();
    },
  );

  it("refuses unsigned audio and a forged inline reader outside native grant", async () => {
    const account = await syntheticUser("audio-forged"), state = fixture();
    const retainedSources: AdmittedMaterialTurn[] = [];
    await withNativeRoute(async grant => {
      retainedSources.push(state.prepareAudio(grant));
      return { status: "admitted" };
    }, async request => {
      expect((await request({ audio })).status).toBeGreaterThanOrEqual(400);
      expect((await request({ audio, image: { base64: "ZmFrZQ==", mimeType: "image/png" } }, account.token)).status).toBeGreaterThanOrEqual(400);
      expect((await request({ audio, text }, account.token)).status).toBeGreaterThanOrEqual(400);
      expect((await request({ audio }, account.token)).status).toBe(200);
    });
    expect(retainedSources).toHaveLength(1);
    const retained = retainedSources[0];
    if (!retained) throw Error("expected native source");
    const deps = state.dependencies(retained, "exact", text);
    const original = retained.original;
    const forged = { ...deps, sourceReader: { readOriginalTurn: vi.fn(async () =>
      ({ original, sha256: digestOriginalMaterialTurn(original) })) } };
    expect(nativeWebBindingForReader(forged.sourceReader)).toBeNull();
    await expect(acquireMaterialTurn(original, account.user.id, forged)).rejects.toThrow();
    expect(forged.sourceReader.readOriginalTurn).not.toHaveBeenCalled();
    await expect(acquireMaterialTurn(original, account.user.id, state.dependencies(retained, "exact", text))).rejects.toThrow();
    state.noAcquisition();
  });
});

