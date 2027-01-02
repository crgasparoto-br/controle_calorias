import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import sharp from "sharp";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { COOKIE_NAME } from "@shared/const";
import { createContext } from "../../_core/context";
import { sdk } from "../../_core/sdk";
import { router } from "../../_core/trpc";
import { getAiUsageGate, setAiUsageGate } from "../../_core/ai/usageGate";
import { getCurrentAiUsageScope, runWithAiUsageScope } from "../../_core/ai/usageContext";
import { createProcessDraftProcedure } from "../../nutritionRouter";
import { createMemoryLocalUser, purgeMemoryLocalUser } from "../../repositories/localAuthMemoryStore";
import { createProcessMealDraftHandler, type NativeWebDraftGrant } from "../meals/processDraftHandler";
import { acquireMaterialTurn, type MaterialAcquisitionResult, type LexicalMaterialAcquisitionResult,
  type NativeNeutralLiteralMetricResult } from "./materialAcquisition";
import { resolveFoodObservations } from "./resolver";
import { createInactiveNativeWebR6TextConsumer } from "./materialAcquisitionWebR6";
import { nativeWebBindingForReader, matchesNativeWebOriginalText, matchesNativeWebClarificationOperation, nativeWebTerminalMetricSnapshotDigest, createInactiveNativeWebR6TextPreparation, prepareInactiveNativeWebAudio, prepareInactiveNativeWebImage, prepareInactiveNativeWebMixed, prepareInactiveNativeWebText, type InactiveNativeWebClarificationSelection } from "./materialAcquisitionWeb";
import { createMaterialSyntheticTransport } from "./materialAcquisitionSyntheticTransport";
import { digestOriginalMaterialTurn, materialSourceRef, type AdmittedMaterialTurn } from "./materialAcquisitionSource";
import type { FoodKnowledgeStore } from "./knowledgeRead";
import { parseFoodMultisourceMaterialObservationBatch, parseFoodLexicalMaterialObservationBatch, foodOperationEnvelopeSchema,
  type FoodMaterialSourceContext,
  type FoodLexicalMaterialResolutionDecision } from "./schemas";
import { diagnoseFoodMaterialClarificationEvidence, GOVERNED_TERMINAL_METRIC_TEXT, GOVERNED_TERMINAL_METRIC_TEXT_V2, BOUND_UNMEASURED_AFFIRMATION, NEUTRAL_LITERAL_METRIC_TEXT, projectFoodLexicalMaterialObservation, type GovernedLexiconEntry, type LinguisticLexiconStore } from "./linguisticComprehension";
import { createMaterialContextReader, readMaterialContext, type MaterialContextReader } from "./materialAcquisitionContext";
import { isUnqualifiedSpoonUnit, readTerminalMetricSlots, readNeutralTerminalMetricSlots } from "./linguisticSurface";
import { pairs, roles } from "./linguisticLocalIngredientPolarity.preview.fixture";
import { normalizeImageForAnalysis } from "../whatsapp/imageAnalysisNormalization";
import type { WhatsappContextMemoryEntry } from "../whatsapp/contextMemory";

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
  const context = { readSource: vi.fn(async (..._args: Parameters<MaterialContextReader["readSource"]>):
    ReturnType<MaterialContextReader["readSource"]> => ({ entries: [] })) };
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
  function prepareImage(grant: NativeWebDraftGrant) {
    return prepareInactiveNativeWebImage(grant, { revisions, contextReader: context });
  }
  function prepareMixed(grant: NativeWebDraftGrant) {
    return prepareInactiveNativeWebMixed(grant, { revisions, contextReader: context });
  }
  function mixedDependencies(admission: AdmittedMaterialTurn, report: unknown, transcript?: string) {
    const transport = createMaterialSyntheticTransport({
      selectors: { AI_MEAL_VISION_PROVIDER: "gemini", AI_MEAL_VISION_MODEL: "gemini-2.5-flash",
        AI_TRANSCRIPTION_PROVIDER: "openai", AI_TRANSCRIPTION_MODEL: "whisper-1" },
      ...(transcript !== undefined ? { transcripts: [transcript] } : {}),
      provisionalMiss: true, reports: [JSON.stringify(report)],
    });
    transports.push(transport);
    return { sourceReader: admission.sourceReader, contextReader: admission.contextReader,
      now: admission.now, lexicon: lexical, knowledge, syntheticTransport: transport.handle };
  }
  function imageDependencies(admission: AdmittedMaterialTurn, report: unknown = empty) {
    const transport = createMaterialSyntheticTransport({
      selectors: { AI_MEAL_VISION_PROVIDER: "gemini", AI_MEAL_VISION_MODEL: "gemini-2.5-flash" },
      provisionalMiss: true, reports: [JSON.stringify(report)],
    });
    transports.push(transport);
    return { sourceReader: admission.sourceReader, contextReader: admission.contextReader,
      now: admission.now, lexicon: lexical, knowledge, syntheticTransport: transport.handle };
  }
  function dependencies(admission: AdmittedMaterialTurn, report: "exact" | "empty" = "exact",
    transcript?: string, enableTranscription = true, provisionalMiss = false, occurrenceText = text) {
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
        ...empty, textualOccurrences: [{ sourceRef, span: { start: 0, end: occurrenceText.length } }],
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
  return { context, lexical, knowledge, prepare, prepareAudio, prepareImage, prepareMixed, mixedDependencies, imageDependencies,
    dependencies, transports, noAcquisition };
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

describe("inactive native Web preference disposition follows the read result", () => {
  it.each([
    "valid", "filtered", "empty", "expired", "bad-updated", "bad-expiry-with-valid",
    "explicit-expired-future", "explicit-expired-null", "foreign-with-valid", "unavailable",
    "contradictory-not-applicable", "malformed-pass-with-valid",
  ] as const)("preserves context disposition and literal measured source: %s", async scenario => {
    const account = await syntheticUser("context-" + scenario), state = fixture();
    const past = new Date(Date.now() - 120_000).toISOString();
    const expired = new Date(Date.now() - 60_000).toISOString();
    const future = new Date(Date.now() + 120_000).toISOString();
    const preference = (id: number, changes: Partial<WhatsappContextMemoryEntry> = {}): WhatsappContextMemoryEntry => ({
      id, createdAt: past, updatedAt: past, userId: account.user.id,
      scope: "individual", kind: "individual_preference", status: "active",
      key: "synthetic-preference", keyHash: "synthetic-key-hash", value: `synthetic-value-${id}`,
      valueHash: "synthetic-value-hash", confidence: 1, priority: 1,
      appliesToIntents: ["add_foods_to_meal"], source: { sourceType: "manual" },
      replacesMemoryId: null, replacedByMemoryId: null, expiresAt: null, disabledReason: null,
      privacy: {
        kind: "structured_decision", purpose: "individual_learning", retentionClass: "learning_candidate",
        retentionDays: 180, rawTextAllowed: false, anonymizationRequired: true, globalPromotionAllowed: false,
        origin: "synthetic-preference-fixture", scope: "user", anonymizationApplied: [], expiresAt: null,
        policyVersion: "ai-learning-privacy-v1",
      }, ...changes,
    });
    // Irrelevant same-owner records are excluded before timestamp checks.
    // Their invalid dates cannot poison an otherwise applicable source.
    const excluded = [
      preference(2, { status: "inactive", updatedAt: "invalid" }),
      preference(3, { scope: "global", updatedAt: "invalid" }),
      preference(4, { source: { sourceType: "validated_source" }, updatedAt: "invalid" }),
      preference(5, { appliesToIntents: ["unknown"], updatedAt: "invalid" }),
      preference(6, { replacedByMemoryId: 42, updatedAt: "invalid" }),
    ];
    const valid = preference(1);
    let rows: WhatsappContextMemoryEntry[] | null = [];
    let forcedPass: Awaited<ReturnType<MaterialContextReader["readSource"]>> | undefined;
    let expected: {
      status: "available" | "absent" | "expired" | "unavailable";
      reason: string | null; sourceRef: string | null;
    } = { status: "unavailable", reason: "context_read_failed", sourceRef: null };
    switch (scenario) {
      case "valid":
        rows = [valid, ...excluded];
        expected = { status: "available", reason: null, sourceRef: "preference:1" };
        break;
      case "filtered":
        rows = excluded;
        expected = { status: "absent", reason: "context_empty", sourceRef: null };
        break;
      case "empty":
        rows = [];
        expected = { status: "absent", reason: "context_empty", sourceRef: null };
        break;
      case "expired":
        rows = [preference(7, { status: "expired", expiresAt: expired }), preference(8, { expiresAt: expired })];
        expected = { status: "expired", reason: "context_expired", sourceRef: null };
        break;
      case "bad-updated":
        rows = [preference(9, { updatedAt: "invalid" })];
        break;
      case "bad-expiry-with-valid":
        // Date.parse normalizes this impossible day; it is not a valid
        // persisted UTC instant. A good sibling must not be used partially.
        rows = [valid, preference(9, { expiresAt: "2026-02-30T00:00:00.000Z" })];
        break;
      case "explicit-expired-future":
        rows = [preference(9, { status: "expired", expiresAt: future })];
        break;
      case "explicit-expired-null":
        rows = [preference(9, { status: "expired" })];
        break;
      case "foreign-with-valid":
        rows = [valid, preference(9, { userId: account.user.id + 1 })];
        break;
      case "unavailable":
        rows = null;
        expected = { status: "unavailable", reason: "context_read_unavailable", sourceRef: null };
        break;
      case "contradictory-not-applicable":
        rows = [];
        forcedPass = { nonApplicable: true, entries: null };
        expected = { status: "unavailable", reason: "context_scope_invalid", sourceRef: null };
        break;
      case "malformed-pass-with-valid":
        rows = [];
        forcedPass = { entries: [
          { ownerUserId: account.user.id, sourceRef: "preference:1", occurredAt: Date.parse(past),
            expiresAt: null, content: "synthetic-preference: synthetic-value-1" },
          { ownerUserId: account.user.id, sourceRef: "preference:9", occurredAt: Date.parse(past),
            expiresAt: null, content: 17 as unknown as string },
        ] };
        expected = { status: "unavailable", reason: "context_scope_invalid", sourceRef: null };
        break;
    }
    const loadPreferences = vi.fn(async (_ownerUserId: number) => rows);
    const readHistory = vi.fn(async (_ownerUserId: number) => []);
    const prior = vi.fn(async () => { throw Error("Standalone Web must not read a prior turn"); });
    const reader = createMaterialContextReader({
      habits: { findRawByUserId: readHistory }, loadPreferences, readPreviousTurn: prior,
    });
    state.context.readSource.mockImplementation(async (source, scope, at, turnAt) =>
      source === "preferences" && forcedPass ? forcedPass : reader.readSource(source, scope, at, turnAt));
    await withNativeRoute(async grant => {
      const admitted = state.prepare(grant);
      const result = await acquireMaterialTurn(admitted.original, admitted.authenticatedOwnerUserId,
        state.dependencies(admitted));
      expect(result.status).toBe("prepared");
      expect(result.envelope.ownerUserId).toBe(account.user.id);
      expect(result.envelope.contextSources.preferences).toEqual(expected);
      expect(result.envelope.contextSources.previousMessage).toMatchObject({
        status: "not_applicable", reason: "context_not_applicable", sourceRef: null });
      expect(result.envelope.contextSources.recentHistory).toMatchObject({ status: "absent", sourceRef: null });
      const source = result.sourceContext.sources[0];
      expect(result.sourceContext.sources).toHaveLength(1);
      expect(source).toMatchObject({ origin: "text", status: "available", rawText: text });
      expect(result.observations).toHaveLength(1);
      expect(result.observations[0]).toMatchObject({ rawInput: text,
        surfaceSpan: { sourceRef: source.sourceRef, span: { start: 0, end: text.length }, region: null },
        quantityHints: { value: 120, unit: "g" } });
      expect(result.decisions).toHaveLength(1);
      expect(result.decisions[0]).toMatchObject({ materialState: "independent",
        observationIds: [result.observations[0].observationId], nutrition: { consumed: { calories: 60 } } });
      const reports = state.transports[0].observedRequests();
      expect(reports).toHaveLength(1);
      const input = reports[0].request.input as { content: { type: string; text?: string }[] }[];
      const raw = input[0].content[0].text;
      if (typeof raw !== "string") throw Error("Literal context request unavailable");
      const provided = JSON.parse(raw);
      expect(provided.contextSources.preferences).toEqual(expected);
      expect(provided.contextGuidance).toEqual(scenario === "valid" ? [{
        source: "preferences", sourceRef: "preference:1", content: "synthetic-preference: synthetic-value-1",
      }] : []);
      expect(provided.sources).toEqual([{ sourceRef: source.sourceRef, origin: "text", status: "available", rawText: text }]);
      expect(JSON.stringify(result.observations)).not.toContain("synthetic-preference");
      expect(JSON.stringify(result.observations)).not.toContain("synthetic-value-");
      expect(JSON.stringify(result.decisions)).not.toContain("synthetic-value-");
      return { status: result.status };
    }, async request => {
      const response = await request({ source: "web", text }, account.token);
      expect(response.status).toBe(200);
      expect(response.body.result.data.json).toEqual({ status: "prepared" });
    });
    expect(readHistory).toHaveBeenCalledTimes(1);
    expect(readHistory).toHaveBeenCalledWith(account.user.id);
    expect(prior).not.toHaveBeenCalled();
    if (forcedPass) expect(loadPreferences).not.toHaveBeenCalled();
    else {
      expect(loadPreferences).toHaveBeenCalledTimes(1);
      expect(loadPreferences).toHaveBeenCalledWith(account.user.id);
    }
    expect(state.context.readSource).toHaveBeenCalledTimes(2);
    expect(state.knowledge.readLocal).toHaveBeenCalledTimes(1);
    expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
  });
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
        { text: " ", image: { base64: "ZmFrZQ==", mimeType: "image/png" } },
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

const lexicalText = "5 g de meu arroz";
const riceMatch = {
  ...match, foodId: 201, variantId: 202, profileId: 203, sourceId: 204,
  variantName: "Arroz", sourceReference: "https://example.invalid/arroz",
  nutrition: { ...match.nutrition, caloriesKcal: 100, proteinG: 2, carbG: 20, fatG: 1 },
};
function nativeLexicalEntry(admitted: AdmittedMaterialTurn,
  overrides: Partial<GovernedLexiconEntry> = {}): GovernedLexiconEntry {
  return {
    id: 301, term: "meu arroz", normalizedTerm: "meu arroz", kind: "alias_surface",
    targetType: "canonical_term", targetRef: "arroz", locale: "pt-BR", scope: "user",
    userId: admitted.authenticatedOwnerUserId, source: "user_confirmed", status: "active",
    confidence: 1, requiresClarification: false, current: true,
    validFrom: new Date(admitted.now.getTime() - 60_000), validTo: null, ...overrides,
  };
}
function lexicalDependencies(admitted: AdmittedMaterialTurn, state: ReturnType<typeof fixture>,
  entries: readonly GovernedLexiconEntry[], report: "exact" | "empty" | "wrong" | "malformed" = "exact", provisionalMiss = false,
  transcript?: string, enableTranscription = true) {
  const sourceRef = "acq:" + createHash("sha256").update(JSON.stringify([
    admitted.authenticatedOwnerUserId, admitted.original.operation.traceId,
    admitted.original.audio ? `transcript:${admitted.original.audio.sourceRef}` : "text",
  ])).digest("hex");
  const raw = admitted.original.text ?? transcript ?? lexicalText;
  const transport = createMaterialSyntheticTransport({
    selectors: { AI_MEAL_TEXT_PROVIDER: "openai", AI_MEAL_TEXT_MODEL: "gpt-4.1-mini",
      AI_TRANSCRIPTION_PROVIDER: "openai", AI_TRANSCRIPTION_MODEL: "whisper-1" },
    ...(transcript !== undefined ? { transcripts: [transcript], enableTranscription } : {}),
    provisionalMiss,
    reports: [JSON.stringify(report === "malformed" ? {} : report === "empty" ? empty : {
      ...empty, textualOccurrences: [{ sourceRef, span: { start: 0,
        end: raw.length - (report === "wrong" ? 1 : 0) } }],
    })],
  });
  const lexicon = { load: vi.fn(async (_request: Parameters<LinguisticLexiconStore["load"]>[0]) => structuredClone(entries)) };
  return { transport, lexicon, deps: {
    sourceReader: admitted.sourceReader, contextReader: admitted.contextReader,
    now: admitted.now, lexicon, knowledge: state.knowledge, syntheticTransport: transport.handle,
    materialContractVersion: 6 as const, skipCommercialNutritionSearch: true as const,
  } };
}
function expectLexicalHeld(decision: FoodLexicalMaterialResolutionDecision) {
  expect(decision.materialState).toBe("held");
  expect(decision.status).toBe("unknown");
  expect(decision.nextAction).toBe("clarify");
  expect(decision.quantity.grams).toBeNull();
  expect(decision.quantity.value).toBeNull();
  expect(decision.nutrition.consumed).toBeNull();
  expect(decision.identity.variantId).toBeNull();
}

describe("inactive R6 opt-in through the existing authenticated native Web text procedure", () => {
  it.each([
    "A2 125 g", "Modelo X125 g", "Marca 2 125 g", "Marca-X 125 g", "Pera integral 125 g",
    "Pera sem açúcar 125 g", "Pera e Nabo 125 g", "Pera 125 g 50 g", "Pera 1.500 g",
    "Pera 125 g de Nabo", "Pera: 125 g", "Pera 125g", "cem 125 g", "g 125 g", "Pera 0 g",
    "Pera 1/2 g", "Pera 125 g.",
  ])("does not manufacture terminal metric slots for %s", raw => {
    expect(readTerminalMetricSlots(raw, [])).toBeNull();
  });

  it("leaves ordinary R4 text and audio even with the lexical selector unchanged", async () => {
    const raw = "Pera 125 g", now = new Date("2026-01-01T12:00:00Z");
    const role: GovernedLexiconEntry = {
      id: 301, term: "Pera", normalizedTerm: "pera", kind: "alias_surface", targetType: "food_variant",
      targetRef: "202", locale: "pt-BR", scope: "global", userId: null, source: "imported",
      status: "verified", confidence: 1, requiresClarification: false, current: true, validFrom: null, validTo: null,
    };
    const lexicon = { load: async () => [role] };
    for (const modality of ["text", "audio_transcript"] as const) {
      const result = await diagnoseFoodMaterialClarificationEvidence({
        rawText: raw, modality, sourceRef: "terminal-no-admission", ownerUserId: 1, lexiconRevision: revisions.lexicon, now,
      }, lexicon, modality === "audio_transcript" ? GOVERNED_TERMINAL_METRIC_TEXT : undefined);
      expect(result.ok).toBe(true);
      if (!result.ok) throw Error("R4 observation required");
      expect(result.observations[0].quantityHints).toMatchObject({ value: null, unit: null });
    }
  });

  function terminalRole(owner: number, nominal = "Pera"): GovernedLexiconEntry {
    return {
      id: 301, term: nominal, normalizedTerm: nominal.toLowerCase(), kind: "alias_surface",
      targetType: "food_variant", targetRef: "202", locale: "pt-BR", scope: "user", userId: owner,
      source: "user_confirmed", status: "active", confidence: 1, requiresClarification: false,
      current: true, validFrom: null, validTo: null,
    };
  }
  function terminalTransport(source: Readonly<{ sourceRef: string; rawText: string }>) {
    return createMaterialSyntheticTransport({
      selectors: { AI_MEAL_TEXT_PROVIDER: "openai", AI_MEAL_TEXT_MODEL: "gpt-4.1-mini" },
      reports: [JSON.stringify({ ...empty,
        textualOccurrences: [{ sourceRef: source.sourceRef, span: { start: 0, end: source.rawText.length } }] })],
    });
  }

  it.each([
    { raw: "Pera 125 g", nominal: "Pera", metric: "125 g", value: 125, unit: "g" },
    { raw: "Nabo 35,5 g", nominal: "Nabo", metric: "35,5 g", value: 35.5, unit: "g" },
  ])("conserves governed terminal measure through the real inactive composition: $raw", async ({ raw, nominal, metric, value, unit }) => {
    const account = await syntheticUser("terminal-metric"), state = fixture();
    const entries = [terminalRole(account.user.id, nominal)];
    const lexicon = { load: vi.fn(async () => structuredClone(entries)) };
    // Trusted server construction precedes the native handler/grant; this is
    // the actual inactive composition, not a caller-supplied proof or route.
    const consume = createInactiveNativeWebR6TextConsumer({
      revisions, contextReader: state.context, lexicon, knowledge: state.knowledge,
      syntheticTransportForSource: source => terminalTransport(source).handle,
    });
    await withNativeRoute(async grant => {
      const result = await consume(grant);
      expect(result.status).toBe("prepared");
      expect(result.observations).toHaveLength(1);
      expect(result.decisions).toHaveLength(1);
      const row = result.observations[0], decision = result.decisions[0];
      if (row.schemaVersion !== 6 || decision.schemaVersion !== 4) throw Error("R6/d4 required");
      expect(row.rawInput).toBe(raw);
      expect(row.identityHints).toMatchObject({ foodName: nominal.toLowerCase(), variant: null, brand: null });
      expect(row.alternatives).toHaveLength(1);
      expect(row.alternatives[0].identityHints.variant).toBe("202");
      expect(row.quantityHints).toMatchObject({ value, unit });
      expect(row.evidence.find(item => item.field === "identity.foodName")).toMatchObject({
        value: nominal, verified: false, anchor: { span: { start: 0, end: nominal.length } },
      });
      expect(row.evidence.find(item => item.field === "quantity.value")).toMatchObject({
        value, unit, verified: false, anchor: { span: { start: raw.indexOf(metric), end: raw.length } },
      });
      expect(decision.scalarProof).toMatchObject({ profile: "r6-lexical-source-exact",
        lexiconSnapshotDigest: createHash("sha256").update(JSON.stringify(entries)).digest("hex") });
      expect(decision.materialObservation).toEqual(row);
      expectLexicalHeld(decision);
      expect(lexicon.load).toHaveBeenCalledTimes(1);
      expect(state.knowledge.readLocal).not.toHaveBeenCalled();
      expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
      return { status: result.status };
    }, async request => {
      expect((await request({ text: raw }, account.token)).body.result.data.json.status).toBe("prepared");
    });
  });


  describe("explicit governed terminal v2 native Web text only", () => {
    it.each([
      { raw: "  Bolo de caneca trinta e cinco g  ", nominal: "Bolo de caneca", metric: "trinta e cinco g",
        value: 35, unit: "g", nameSpan: { start: 2, end: 16 }, metricSpan: { start: 17, end: 33 } },
      { raw: "Pera dois vírgula cinco g", nominal: "Pera", metric: "dois vírgula cinco g",
        value: 2.5, unit: "g", nameSpan: { start: 0, end: 4 }, metricSpan: { start: 5, end: 25 } },
      { raw: "Pera 3/6 kg", nominal: "Pera", metric: "3/6 kg",
        value: 0.5, unit: "kg", nameSpan: { start: 0, end: 4 }, metricSpan: { start: 5, end: 11 } },
    ])("binds an independently governed terminal occurrence without C2: $raw", async fact => {
      const account = await syntheticUser("terminal-v2"), state = fixture();
      const entries = [terminalRole(account.user.id, fact.nominal)];
      const lexicon = { load: vi.fn(async () => structuredClone(entries)) };
      const transports: ReturnType<typeof terminalTransport>[] = [];
      const consume = createInactiveNativeWebR6TextConsumer({
        revisions, contextReader: state.context, lexicon, knowledge: state.knowledge,
        governedTerminalMetricTextV2: GOVERNED_TERMINAL_METRIC_TEXT_V2,
        syntheticTransportForSource(source) {
          const transport = createMaterialSyntheticTransport({
            selectors: { AI_MEAL_TEXT_PROVIDER: "openai", AI_MEAL_TEXT_MODEL: "gpt-4.1-mini" },
            reports: [JSON.stringify({ ...empty, textualOccurrences: [{ sourceRef: source.sourceRef,
              span: { start: fact.nameSpan.start, end: fact.metricSpan.end } }] })],
          });
          transports.push(transport);
          return transport.handle;
        },
      });
      await withNativeRoute(async grant => {
        const result = await consume(grant);
        expect(result.status).toBe("prepared");
        expect(result.envelope.mealOperation).toBeNull();
        expect(result.sourceContext.sources[0].rawText).toBe(fact.raw);
        expect(result.observations).toHaveLength(1);
        expect(result.decisions).toHaveLength(1);
        const [row] = result.observations, [decision] = result.decisions;
        if (row.schemaVersion !== 6 || decision.schemaVersion !== 4) throw Error("R6/d4 required");
        expect(row.rawInput).toBe(fact.raw);
        expect(row.surfaceSpan.span).toEqual({ start: fact.nameSpan.start, end: fact.metricSpan.end });
        expect(row.identityHints.foodName).toBe(fact.nominal.toLowerCase());
        expect(row.identityHints.variant).toBeNull();
        expect(row.alternatives).toHaveLength(1);
        expect(row.alternatives[0].identityHints.variant).toBe("202");
        expect(row.quantityHints).toMatchObject({ value: fact.value, unit: fact.unit });
        expect(row.materialClaims).toEqual([]);
        expect(row.evidence.find(item => item.field === "identity.foodName")).toMatchObject({
          value: fact.nominal, verified: false, anchor: { span: fact.nameSpan },
        });
        expect(row.evidence.find(item => item.field === "quantity.value")).toMatchObject({
          value: fact.value, unit: fact.unit, verified: false, anchor: { span: fact.metricSpan },
        });
        expect(fact.raw.slice(fact.metricSpan.start, fact.metricSpan.end)).toBe(fact.metric);
        expect(decision.materialObservation).toEqual(row);
        expect(decision.scalarProof).toMatchObject({ profile: "r6-lexical-source-exact",
          lexiconSnapshotDigest: createHash("sha256").update(JSON.stringify(entries)).digest("hex") });
        expectLexicalHeld(decision);
        expect(result).not.toHaveProperty("clarificationProposal");
        expect(transports[0].observedRequests()).toHaveLength(1);
        expect(transports[0].observedProvisionalCalls()).toBe(0);
        return { sentinel: "inactive-checked" };
      }, async send => {
        expect((await send({ text: fact.raw }, account.token)).body.result.data.json).toEqual({ sentinel: "inactive-checked" });
      });
      expect(lexicon.load).toHaveBeenCalledTimes(1);
      expect(state.knowledge.readLocal).not.toHaveBeenCalled();
      expect(state.knowledge.readPendingEvidence).not.toHaveBeenCalled();
      expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
    });

    it.each([
      { mode: "missing-role", raw: "Bolo de caneca trinta e cinco g" },
      { mode: "isolated-terms", raw: "Bolo de caneca trinta e cinco g" },
      { mode: "foreign", raw: "Bolo de caneca trinta e cinco g" },
      { mode: "expired", raw: "Bolo de caneca trinta e cinco g" },
      { mode: "revoked", raw: "Bolo de caneca trinta e cinco g" },
      { mode: "competing", raw: "Bolo de caneca trinta e cinco g" },
      { mode: "protected", raw: "Bolo de caneca trinta e cinco g" },
      { mode: "unit-conflict", raw: "Bolo de caneca trinta e cinco g" },
      { mode: "requires", raw: "Bolo de caneca trinta e cinco g" },
      { mode: "canonical", raw: "Bolo de caneca trinta e cinco g" },
      { mode: "empty-target", raw: "Bolo de caneca trinta e cinco g" },
      { mode: "qualifier", raw: "Pera integral 125 g", nominal: "Pera integral" },
      { mode: "protected-label", raw: "Marca-X 125 g", nominal: "Marca-X" },
      { mode: "partial", raw: "adicionar Bolo de caneca trinta e cinco g" },
      { mode: "multiple", raw: "Bolo de caneca trinta e cinco g; Pera 5 g" },
      { mode: "period", raw: "Bolo de caneca trinta e cinco g. Pera 5 g" },
      { mode: "terminal-period", raw: "Bolo de caneca trinta e cinco g." },
      { mode: "nonrepresentable", raw: "Bolo de caneca 1/3 kg" },
      { mode: "malformed", raw: "Bolo de caneca 1 / 2 kg" },
    ] as const)("holds unsupported or unproven selected scope before extraction: $mode", async fact => {
      const account = await syntheticUser("terminal-v2-negative-" + fact.mode), state = fixture();
      const nominal = "nominal" in fact ? fact.nominal : "Bolo de caneca";
      const role = terminalRole(account.user.id, nominal);
      const entries: GovernedLexiconEntry[] =
        fact.mode === "missing-role" ? [] :
        fact.mode === "isolated-terms" ? [terminalRole(account.user.id, "Bolo"),
          { ...terminalRole(account.user.id, "caneca"), id: role.id + 1 }] :
        fact.mode === "foreign" ? [{ ...role, userId: account.user.id + 1000 }] :
        fact.mode === "expired" ? [{ ...role, validTo: new Date(0) }] :
        fact.mode === "revoked" ? [{ ...role, status: "revoked" }] :
        fact.mode === "competing" ? [role, { ...role, id: role.id + 1, targetRef: "203" }] :
        fact.mode === "protected" || fact.mode === "protected-label" ? [role, { ...role, id: role.id + 1,
          kind: "protected_token", targetType: "none", targetRef: null }] :
        fact.mode === "unit-conflict" ? [role, { ...role, id: role.id + 1, term: "g", normalizedTerm: "g",
          kind: "unit_term", targetType: "canonical_term", targetRef: "ml" }] :
        fact.mode === "requires" ? [{ ...role, requiresClarification: true }] :
        fact.mode === "canonical" ? [{ ...role, targetType: "canonical_term", targetRef: nominal }] :
        fact.mode === "empty-target" ? [{ ...role, targetRef: " " }] : [role];
      const transports: ReturnType<typeof terminalTransport>[] = [];
      const consume = createInactiveNativeWebR6TextConsumer({
        revisions, contextReader: state.context, knowledge: state.knowledge,
        lexicon: { load: async () => structuredClone(entries) },
        governedTerminalMetricTextV2: GOVERNED_TERMINAL_METRIC_TEXT_V2,
        syntheticTransportForSource(source) {
          const transport = terminalTransport(source); transports.push(transport); return transport.handle;
        },
      });
      await withNativeRoute(async grant => {
        const result = await consume(grant);
        expect(result.status).toBe("source_conflict");
        expect(result.observations).toEqual([]);
        expect(result.decisions).toEqual([]);
        expect(result.acquisition).toEqual({ capability: null, attempted: false });
        expect(transports[0].observedRequests()).toHaveLength(0);
        return { sentinel: "inactive-checked" };
      }, async send => {
        expect((await send({ text: fact.raw }, account.token)).body.result.data.json).toEqual({ sentinel: "inactive-checked" });
      });
      expect(state.knowledge.readLocal).not.toHaveBeenCalled();
      expect(state.knowledge.readPendingEvidence).not.toHaveBeenCalled();
      expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
    });


    it("refuses an invalid R6 projection without disclosing the intermediate R5 row", async () => {
      const raw = "Bolo de caneca trinta e cinco g", account = await syntheticUser("terminal-v2-invalid-projection"), state = fixture();
      const selected = terminalRole(account.user.id, "Bolo de caneca");
      // A malformed captured adapter repeats the same entry ID for a
      // different, applicable term. Only one matches this source role,
      // but the later R6 catalog backlink cannot identify that ID uniquely.
      const entries = [selected, terminalRole(account.user.id, "Manga")];
      expect(entries[0].id).toBe(entries[1].id);
      const adapter = { load: vi.fn(async () => structuredClone(entries)) };
      const transports: ReturnType<typeof terminalTransport>[] = [];
      const consume = createInactiveNativeWebR6TextConsumer({
        revisions, contextReader: state.context, knowledge: state.knowledge, lexicon: adapter,
        governedTerminalMetricTextV2: GOVERNED_TERMINAL_METRIC_TEXT_V2,
        syntheticTransportForSource(source) {
          const transport = terminalTransport(source); transports.push(transport); return transport.handle;
        },
      });
      await withNativeRoute(async grant => {
        const result = await consume(grant);
        expect(result.status).toBe("invalid_acquisition");
        expect(result.observations).toEqual([]);
        expect(result.decisions).toEqual([]);
        expect(result.acquisition).toEqual({ capability: null, attempted: false });
        expect(result).not.toHaveProperty("writtenAffectedClarifications");
        expect(transports[0].observedRequests()).toHaveLength(0);
        return { sentinel: "inactive-checked" };
      }, async send => {
        expect((await send({ text: raw }, account.token)).body.result.data.json).toEqual({ sentinel: "inactive-checked" });
      });
      expect(adapter.load).toHaveBeenCalledTimes(1);
      expect(state.knowledge.readLocal).not.toHaveBeenCalled();
      expect(state.knowledge.readPendingEvidence).not.toHaveBeenCalled();
      expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
    });

    it("does not disclose an R6 row before successful occurrence coverage and replay", async () => {
      const raw = "Bolo de caneca trinta e cinco g", account = await syntheticUser("terminal-v2-report-conflict"), state = fixture();
      const entries = [terminalRole(account.user.id, "Bolo de caneca")];
      const transports: ReturnType<typeof terminalTransport>[] = [];
      const consume = createInactiveNativeWebR6TextConsumer({
        revisions, contextReader: state.context, knowledge: state.knowledge,
        lexicon: { load: async () => structuredClone(entries) },
        governedTerminalMetricTextV2: GOVERNED_TERMINAL_METRIC_TEXT_V2,
        syntheticTransportForSource(source) {
          // The test-only occurrence report intentionally erases one UTF-16
          // character. This is not a failed lexical role or real provider.
          const transport = createMaterialSyntheticTransport({
            selectors: { AI_MEAL_TEXT_PROVIDER: "openai", AI_MEAL_TEXT_MODEL: "gpt-4.1-mini" },
            reports: [JSON.stringify({ ...empty, textualOccurrences: [
              { sourceRef: source.sourceRef, span: { start: 0, end: source.rawText.length - 1 } },
            ] })],
          });
          transports.push(transport); return transport.handle;
        },
      });
      await withNativeRoute(async grant => {
        const result = await consume(grant);
        expect(result.status).toBe("source_conflict");
        expect(result.observations).toEqual([]);
        expect(result.decisions).toEqual([]);
        expect(result.acquisition).toEqual({ capability: "MEAL_TEXT", attempted: true });
        expect(transports[0].observedRequests()).toHaveLength(1);
        return { sentinel: "inactive-checked" };
      }, async send => {
        expect((await send({ text: raw }, account.token)).body.result.data.json).toEqual({ sentinel: "inactive-checked" });
      });
      expect(state.knowledge.readLocal).not.toHaveBeenCalled();
      expect(state.knowledge.readPendingEvidence).not.toHaveBeenCalled();
      expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
    });

    it("preserves old pure readers, default text/transcript and old selected syntax", async () => {
      const raw = "Bolo de caneca trinta e cinco g", request = {
        rawText: raw, modality: "text" as const, sourceRef: "fixture:p2-old-reader", ownerUserId: 1,
        lexiconRevision: revisions.lexicon, now: new Date("2026-01-01T12:00:00Z"),
      };
      const lexicon = { load: async () => [terminalRole(1, "Bolo de caneca")] };
      for (const surface of [raw, "Pera integral 125 g", "Marca-X 125 g", "Pera 1/2 g", "Pera 125 g."]) {
        expect(readTerminalMetricSlots(surface, [])).toBeNull();
        expect(readNeutralTerminalMetricSlots(surface)).toBeNull();
      }
      const old = await diagnoseFoodMaterialClarificationEvidence(request, lexicon, GOVERNED_TERMINAL_METRIC_TEXT);
      expect(old.ok).toBe(true);
      if (!old.ok) throw Error("old diagnostic expected");
      expect(old.observations[0].quantityHints.value).toBeNull();
      const transcript = await diagnoseFoodMaterialClarificationEvidence(
        { ...request, modality: "audio_transcript" }, lexicon, GOVERNED_TERMINAL_METRIC_TEXT_V2);
      expect(transcript.ok).toBe(false);
    });

    it.each(["old-as-v2", "v2-as-old", "v2-as-unknown"] as const)(
      "refuses mismatched offered profile before native source or snapshot consumption: %s", async scenario => {
        const raw = "Pera 125 g", account = await syntheticUser("terminal-v2-mode-" + scenario), state = fixture();
        const adapter = { load: vi.fn(async () => [terminalRole(account.user.id)]) };
        expect(() => createInactiveNativeWebR6TextPreparation({ revisions, contextReader: state.context,
          lexicon: adapter, governedTerminalMetricTextV2: GOVERNED_TERMINAL_METRIC_TEXT as unknown as typeof GOVERNED_TERMINAL_METRIC_TEXT_V2 }))
          .toThrow("Native Web governed terminal v2 composition conflict");
        const prepare = createInactiveNativeWebR6TextPreparation(scenario === "old-as-v2"
          ? { revisions, contextReader: state.context, lexicon: adapter }
          : { revisions, contextReader: state.context, lexicon: adapter,
            governedTerminalMetricTextV2: GOVERNED_TERMINAL_METRIC_TEXT_V2 });
        await withNativeRoute(async grant => {
          const admitted = prepare(grant);
          const prepared = lexicalDependencies(admitted, state, []);
          const marker = scenario === "v2-as-old" ? undefined : scenario === "old-as-v2"
            ? GOVERNED_TERMINAL_METRIC_TEXT_V2 : Symbol("unknown") as typeof GOVERNED_TERMINAL_METRIC_TEXT_V2;
          await expect(acquireMaterialTurn(admitted.original, account.user.id, { ...prepared.deps, lexicon: adapter,
            governedTerminalMetricTextV2: marker })).rejects.toThrow("Native governed terminal v2 mode mismatch");
          expect(adapter.load).not.toHaveBeenCalled();
          expect(prepared.transport.observedRequests()).toHaveLength(0);
          return { sentinel: "inactive-checked" };
        }, async send => {
          expect((await send({ text: raw }, account.token)).body.result.data.json).toEqual({ sentinel: "inactive-checked" });
        });
      });


    it.each(["raw", "owner", "clock", "reader", "adapter", "revision"] as const)(
      "refuses mismatched v2 source authority before snapshot/extraction: %s", async mode => {
        const raw = "Bolo de caneca trinta e cinco g", account = await syntheticUser("terminal-v2-forged-" + mode), state = fixture();
        const adapter = { load: vi.fn(async () => [terminalRole(account.user.id, "Bolo de caneca")]) };
        const prepare = createInactiveNativeWebR6TextPreparation({ revisions, contextReader: state.context, lexicon: adapter,
          governedTerminalMetricTextV2: GOVERNED_TERMINAL_METRIC_TEXT_V2 });
        await withNativeRoute(async grant => {
          const admitted = prepare(grant), prepared = lexicalDependencies(admitted, state, []);
          const target = mode === "raw" ? { ...admitted.original, text: raw + " " } :
            mode === "revision" ? { ...admitted.original, operation: { ...admitted.original.operation,
              revisions: { ...admitted.original.operation.revisions, lexicon: "foreign-revision" } } } : admitted.original;
          await expect(acquireMaterialTurn(target, account.user.id + (mode === "owner" ? 1 : 0), {
            ...prepared.deps, governedTerminalMetricTextV2: GOVERNED_TERMINAL_METRIC_TEXT_V2,
            lexicon: mode === "adapter" ? prepared.lexicon : adapter,
            sourceReader: mode === "reader" ? { readOriginalTurn: async () => ({
              original: target, sha256: digestOriginalMaterialTurn(target),
            }) } : admitted.sourceReader,
            now: mode === "clock" ? new Date(admitted.now.getTime() + 1) : admitted.now,
          })).rejects.toThrow();
          expect(adapter.load).not.toHaveBeenCalled();
          expect(prepared.lexicon.load).not.toHaveBeenCalled();
          expect(prepared.transport.observedRequests()).toHaveLength(0);
          return { sentinel: "inactive-checked" };
        }, async send => {
          expect((await send({ text: raw }, account.token)).body.result.data.json).toEqual({ sentinel: "inactive-checked" });
        });
      });

    it.each([false, true])("binds exact replay to the original pre-grant profile: v2=%s", async v2 => {
      // Same raw text and same kind of lexical snapshot are valid for both
      // versions. Only the actual native reader's pre-grant selection differs.
      const raw = "Pera 125 g", account = await syntheticUser("terminal-v2-replay-" + v2), state = fixture();
      const entries = [terminalRole(account.user.id)];
      const adapter = { load: vi.fn(async () => structuredClone(entries)) };
      const prepare = createInactiveNativeWebR6TextPreparation(v2
        ? { revisions, contextReader: state.context, lexicon: adapter,
          governedTerminalMetricTextV2: GOVERNED_TERMINAL_METRIC_TEXT_V2 }
        : { revisions, contextReader: state.context, lexicon: adapter });
      let after: (() => Promise<unknown>) | undefined;
      await withNativeRoute(async grant => {
        const admitted = prepare(grant), originalDigest = digestOriginalMaterialTurn(admitted.original);
        const op = admitted.original.operation;
        const scope = { ownerUserId: op.ownerUserId, traceId: op.traceId, conversationRef: op.conversationRef!, turnRef: op.turnRef! };
        await admitted.sourceReader.readOriginalTurn({ ...scope, admissionAtUtc: admitted.now.toISOString() });
        const context = await readMaterialContext(admitted.contextReader, scope, admitted.now, admitted.now);
        const envelope = foodOperationEnvelopeSchema.parse({ ...op, contextSources: context.contextSources });
        const binding = nativeWebBindingForReader(admitted.sourceReader);
        if (!binding?.loadTerminalMetricSnapshot) throw Error("actual owned snapshot required");
        const owned = await binding.loadTerminalMetricSnapshot();
        const sourceRef = materialSourceRef(admitted.original, "text");
        const sourceContext: FoodMaterialSourceContext = { ownerUserId: op.ownerUserId, traceId: op.traceId,
          sources: [{ sourceRef, rawText: raw, origin: "text", status: "available" }], associations: [], independence: [] };
        const request = { rawText: raw, modality: "text" as const, sourceRef, ownerUserId: op.ownerUserId,
          lexiconRevision: revisions.lexicon, now: admitted.now };
        const produced = await diagnoseFoodMaterialClarificationEvidence(request, owned.reader,
          v2 ? GOVERNED_TERMINAL_METRIC_TEXT_V2 : GOVERNED_TERMINAL_METRIC_TEXT);
        expect(produced.ok).toBe(true);
        const sameRowsOtherPureSelector = await diagnoseFoodMaterialClarificationEvidence(request, owned.reader,
          v2 ? GOVERNED_TERMINAL_METRIC_TEXT : GOVERNED_TERMINAL_METRIC_TEXT_V2);
        expect(sameRowsOtherPureSelector).toEqual(produced);
        if (!produced.ok) throw Error("actual canonical row required");
        const checked = parseFoodLexicalMaterialObservationBatch(produced.observations.map(row =>
          projectFoodLexicalMaterialObservation(row, owned.entries, op.ownerUserId, admitted.now)), sourceContext);
        expect(checked.ok).toBe(true);
        if (!checked.ok) throw Error("actual R6 row required");
        const authority = { reader: admitted.sourceReader, originalDigest,
          ...(v2 ? { governedTerminalMetricTextV2: GOVERNED_TERMINAL_METRIC_TEXT_V2 } as const : {}) };
        const replay = (nativeOriginalText = authority, now = admitted.now,
          lexicalReader: LinguisticLexiconStore = owned.reader, offeredRows: unknown = checked.value) =>
          resolveFoodObservations(offeredRows, { sourceContext, envelope, authenticatedOwnerUserId: op.ownerUserId },
            state.knowledge, { materialContractVersion: 6, skipCommercialNutritionSearch: true,
              scalarAuthority: { now, lexicon: lexicalReader, nativeOriginalText } });
        const genuine = await replay();
        expect(genuine[0]).toMatchObject({ scalarProof: { profile: "r6-lexical-source-exact" }, materialState: "held" });
        await expect(replay({ ...authority, governedTerminalMetricTextV2: v2 ? undefined : GOVERNED_TERMINAL_METRIC_TEXT_V2 }))
          .rejects.toThrow("Native governed terminal v2 replay mode mismatch");
        await expect(replay(authority, new Date(admitted.now.getTime() + 1))).rejects.toThrow();
        await expect(replay(authority, admitted.now, { load: async () => structuredClone(entries) })).rejects.toThrow();
        await expect(replay({ ...authority, originalDigest: "0".repeat(64) })).rejects.toThrow();
        const changed = structuredClone(checked.value);
        changed[0].rawInput = raw + " ";
        const altered = await replay(authority, admitted.now, owned.reader, changed).catch(() => null);
        expect(altered === null || altered[0].scalarProof === null).toBe(true);
        after = () => replay();
        return { sentinel: "inactive-checked" };
      }, async send => {
        expect((await send({ text: raw }, account.token)).body.result.data.json).toEqual({ sentinel: "inactive-checked" });
      });
      await expect(after!()).rejects.toThrow();
      expect(adapter.load).toHaveBeenCalledTimes(1);
      expect(state.knowledge.readLocal).not.toHaveBeenCalled();
      expect(state.knowledge.readPendingEvidence).not.toHaveBeenCalled();
      expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
    });
  });

  it("conserves a neutral literal metric only inside the pre-grant Web composition", async () => {
    const raw = "Nabo 25,5 g", account = await syntheticUser("neutral-metric"), state = fixture();
    const lexicon = { load: vi.fn(async () => []) };
    const transports: ReturnType<typeof terminalTransport>[] = [];
    const consume = createInactiveNativeWebR6TextConsumer({
      revisions, contextReader: state.context, lexicon, knowledge: state.knowledge,
      neutralLiteralMetric: NEUTRAL_LITERAL_METRIC_TEXT,
      syntheticTransportForSource: source => {
        const transport = terminalTransport(source); transports.push(transport); return transport.handle;
      },
    });
    const ordinary = createInactiveNativeWebR6TextConsumer({
      revisions, contextReader: state.context, lexicon, knowledge: state.knowledge,
      syntheticTransportForSource: source => terminalTransport(source).handle,
    });
    expectTypeOf(ordinary).returns.resolves.toEqualTypeOf<MaterialAcquisitionResult | LexicalMaterialAcquisitionResult>();
    expectTypeOf(consume).returns.resolves.toEqualTypeOf<MaterialAcquisitionResult | NativeNeutralLiteralMetricResult>();
    let calls = 0;
    await withNativeRoute(async grant => {
      const result = await (++calls === 1 ? consume : ordinary)(grant);
      if (calls === 1) {
        expect(result.status).toBe("neutral_literal_v1");
        if (result.status !== "neutral_literal_v1") throw Error("neutral diagnostic expected");
        expect(result.observations).toEqual([]);
        expect(result.decisions).toEqual([]);
        expect(result.envelope.mealOperation).toBeNull();
        expect(result.sourceContext).toMatchObject({ ownerUserId: account.user.id, associations: [], independence: [] });
        const source = result.sourceContext.sources[0];
        expect(result.sourceContext.sources).toHaveLength(1);
        expect(source).toMatchObject({ origin: "text", rawText: raw, status: "available" });
        expect(result.neutralAffectedMeasure).toEqual({
          surfaceSpan: { sourceRef: source.sourceRef, region: null, span: { start: 0, end: raw.trimEnd().length } },
          measure: { profile: "neutral_literal_v1", writtenNominal: null,
            measure: { literal: "25,5 g", value: 25.5, unit: "g",
              anchor: { sourceRef: source.sourceRef, region: null,
                span: { start: raw.indexOf("25,5 g"), end: raw.trimEnd().length } } } },
        });
        expect(result.acquisition).toEqual({ capability: null, attempted: false });
        expect(result).not.toHaveProperty("clarificationProposal");
        expect(result).not.toHaveProperty("writtenAffectedClarifications");
        expect(lexicon.load).toHaveBeenCalledTimes(1);
        expect(transports[0].observedRequests()).toHaveLength(0);
      } else {
        expect(result.status).not.toBe("neutral_literal_v1");
        expect(result).not.toHaveProperty("neutralAffectedMeasure");
      }
      // The result stays inside the test callback, never a native HTTP payload.
      return { sentinel: "inactive-checked" };
    }, async send => {
      for (let i = 0; i < 2; i++) {
        const response = await send({ text: raw }, account.token);
        expect(response.body.result.data.json).toEqual({ sentinel: "inactive-checked" });
      }
    });
    expect(state.knowledge.readLocal).not.toHaveBeenCalled();
    expect(state.knowledge.readPendingEvidence).not.toHaveBeenCalled();
    expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
  });

  it.each(["foreign", "expired", "revoked", "competing", "whole", "canonical", "requires", "unit"] as const)(
    "vetoes neutral diagnostic on any matched lexical assertion: %s", async mode => {
      const raw = "Pera 125 g", account = await syntheticUser("neutral-veto-" + mode), state = fixture();
      const role = terminalRole(account.user.id);
      const entries: GovernedLexiconEntry[] = mode === "foreign" ? [{ ...role, userId: account.user.id + 1000 }] :
        mode === "expired" ? [{ ...role, validTo: new Date(0) }] :
        mode === "revoked" ? [{ ...role, status: "revoked" }] :
        mode === "competing" ? [role, { ...role, id: role.id + 1, targetRef: "203" }] :
        mode === "canonical" ? [{ ...role, targetType: "canonical_term", targetRef: "pera" }] :
        mode === "requires" ? [{ ...role, requiresClarification: true }] :
        mode === "unit" ? [{ ...role, term: "g", normalizedTerm: "g", kind: "unit_term", targetType: "canonical_term", targetRef: "g" }] :
        [{ ...role, term: raw, normalizedTerm: raw.toLowerCase(), kind: "protected_token", targetType: "none", targetRef: null }];
      const transports: ReturnType<typeof terminalTransport>[] = [];
      const consume = createInactiveNativeWebR6TextConsumer({
        revisions, contextReader: state.context, knowledge: state.knowledge,
        lexicon: { load: async () => structuredClone(entries) }, neutralLiteralMetric: NEUTRAL_LITERAL_METRIC_TEXT,
        syntheticTransportForSource: source => {
          const transport = terminalTransport(source); transports.push(transport); return transport.handle;
        },
      });
      await withNativeRoute(async grant => {
        const result = await consume(grant);
        expect(result.status).toBe("source_conflict");
        expect(result).not.toHaveProperty("neutralAffectedMeasure");
        expect(result.observations).toEqual([]);
        expect(result.decisions).toEqual([]);
        expect(result.acquisition).toEqual({ capability: null, attempted: false });
        expect(transports[0].observedRequests()).toHaveLength(0);
        return { sentinel: "inactive-checked" };
      }, async send => {
        expect((await send({ text: raw }, account.token)).body.result.data.json).toEqual({ sentinel: "inactive-checked" });
      });
      expect(state.knowledge.readLocal).not.toHaveBeenCalled();
      expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
    });

  it.each(["raw", "owner", "clock", "reader", "adapter"] as const)(
    "refuses forged native neutral %s before diagnostic or extraction", async mode => {
      const raw = "Nabo 25 g", account = await syntheticUser("neutral-forged-" + mode), state = fixture();
      const owned = { load: vi.fn(async () => [] as GovernedLexiconEntry[]) };
      const prepare = createInactiveNativeWebR6TextPreparation({
        revisions, contextReader: state.context, lexicon: owned, neutralLiteralMetric: NEUTRAL_LITERAL_METRIC_TEXT,
      });
      await withNativeRoute(async grant => {
        expect(() => createInactiveNativeWebR6TextPreparation({
          revisions, contextReader: state.context, lexicon: owned, neutralLiteralMetric: NEUTRAL_LITERAL_METRIC_TEXT,
        })).toThrow();
        const admitted = prepare(grant);
        const prepared = lexicalDependencies(admitted, state, []);
        const target = mode === "raw" ? { ...admitted.original, text: raw + " " } : admitted.original;
        await expect(acquireMaterialTurn(target, account.user.id + (mode === "owner" ? 1 : 0), {
          ...prepared.deps, neutralLiteralMetric: NEUTRAL_LITERAL_METRIC_TEXT,
          lexicon: mode === "adapter" ? prepared.lexicon : owned,
          sourceReader: mode === "reader" ? { readOriginalTurn: async () => ({
            original: target, sha256: digestOriginalMaterialTurn(target),
          }) } : admitted.sourceReader,
          now: mode === "clock" ? new Date(admitted.now.getTime() + 1) : admitted.now,
        })).rejects.toThrow();
        expect(owned.load).not.toHaveBeenCalled();
        expect(prepared.lexicon.load).not.toHaveBeenCalled();
        expect(prepared.transport.observedRequests()).toHaveLength(0);
        return { sentinel: "inactive-checked" };
      }, async send => {
        expect((await send({ text: raw }, account.token)).body.result.data.json).toEqual({ sentinel: "inactive-checked" });
      });
    });

  it("refuses lost native neutral authority and a retained reader after its scope ends", async () => {
    const raw = "Nabo 25 g", account = await syntheticUser("neutral-retained"), state = fixture();
    const owned = { load: vi.fn(async () => [] as GovernedLexiconEntry[]) };
    const prepare = createInactiveNativeWebR6TextPreparation({
      revisions, contextReader: state.context, lexicon: owned, neutralLiteralMetric: NEUTRAL_LITERAL_METRIC_TEXT,
    });
    let before: (() => Promise<unknown>) | undefined;
    let proofCheck: (() => boolean) | undefined;
    await withNativeRoute(async grant => {
      const admitted = prepare(grant);
      const prepared = lexicalDependencies(admitted, state, []);
      const result = await acquireMaterialTurn(admitted.original, account.user.id, { ...prepared.deps, lexicon: owned, neutralLiteralMetric: NEUTRAL_LITERAL_METRIC_TEXT });
      expect(result.status).toBe("neutral_literal_v1");
      if (result.status !== "neutral_literal_v1") throw Error("expected literal");
      const proof = { originalDigest: digestOriginalMaterialTurn(admitted.original), operation: result.envelope,
        rawText: raw, sourceRef: result.sourceContext.sources[0].sourceRef, lexicalAtUtc: admitted.now.toISOString() };
      expect(matchesNativeWebOriginalText(admitted.sourceReader, proof)).toBe(true);
      expect(matchesNativeWebOriginalText(admitted.sourceReader, { ...proof, originalDigest: "0".repeat(64) })).toBe(false);
      expect(matchesNativeWebOriginalText(admitted.sourceReader, { ...proof, sourceRef: "wrong" })).toBe(false);
      expect(matchesNativeWebOriginalText(admitted.sourceReader, { ...proof, lexicalAtUtc: new Date(admitted.now.getTime() + 1).toISOString() })).toBe(false);
      expect(nativeWebTerminalMetricSnapshotDigest(admitted.sourceReader, proof, prepared.lexicon)).toBeNull();
      expect(prepared.transport.observedRequests()).toHaveLength(0);
      proofCheck = () => matchesNativeWebOriginalText(admitted.sourceReader, proof);
      before = () => acquireMaterialTurn(admitted.original, account.user.id, {
        ...lexicalDependencies(admitted, state, []).deps, lexicon: owned, neutralLiteralMetric: NEUTRAL_LITERAL_METRIC_TEXT,
      });
      return { sentinel: "inactive-checked" };
    }, async send => {
      expect((await send({ text: raw }, account.token)).body.result.data.json).toEqual({ sentinel: "inactive-checked" });
    });
    expect(proofCheck!()).toBe(false);
    await expect(before!()).rejects.toThrow();
    expect(owned.load).toHaveBeenCalledTimes(1);
    expect(state.knowledge.readLocal).not.toHaveBeenCalled();
    expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
  });

  it("rejects expired sessions and authority revoked during the native lexical load", async () => {
    const raw = "Nabo 25 g", account = await syntheticUser("neutral-lost"), state = fixture();
    const expired = await sdk.signSession({ userId: account.user.id, email: account.user.email!,
      name: account.user.name!, role: "user" }, { expiresInMs: -1_000 });
    const gate = vi.fn(async () => { throw Error("unexpected usage invocation"); });
    const owned = { load: vi.fn(async () => { setAiUsageGate(gate); return [] as GovernedLexiconEntry[]; }) };
    const consume = vi.fn(createInactiveNativeWebR6TextConsumer({
      revisions, contextReader: state.context, lexicon: owned, knowledge: state.knowledge,
      neutralLiteralMetric: NEUTRAL_LITERAL_METRIC_TEXT,
      syntheticTransportForSource: source => terminalTransport(source).handle,
    }));
    try {
      await withNativeRoute(async grant => {
        await expect(consume(grant)).rejects.toThrow();
        return { sentinel: "inactive-checked" };
      }, async send => {
        expect((await send({ text: raw }, expired)).status).toBeGreaterThanOrEqual(400);
        expect(consume).not.toHaveBeenCalled();
        expect((await send({ text: raw }, account.token)).status).toBeGreaterThanOrEqual(400);
      });
    } finally {
      if (getAiUsageGate() === gate) setAiUsageGate(null);
    }
    expect(consume).toHaveBeenCalledTimes(1);
    expect(owned.load).toHaveBeenCalledTimes(1);
    expect(gate).not.toHaveBeenCalled();
    expect(state.knowledge.readLocal).not.toHaveBeenCalled();
    expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
  });

  it.each(["missing-marker", "ordinary-forged-marker", "r5-forged-marker", "wrong-marker"] as const)(
    "requires the explicit neutral marker and the same native binding (%s)", async mode => {
      const raw = "Nabo 25 g", account = await syntheticUser("neutral-mode-" + mode), state = fixture();
      const owned = { load: vi.fn(async () => [] as GovernedLexiconEntry[]) };
      const common = { revisions, contextReader: state.context, lexicon: owned };
      const prepare = createInactiveNativeWebR6TextPreparation(mode === "missing-marker" || mode === "wrong-marker"
        ? { ...common, neutralLiteralMetric: NEUTRAL_LITERAL_METRIC_TEXT } : common);
      await withNativeRoute(async grant => {
        const admitted = prepare(grant);
        const prepared = lexicalDependencies(admitted, state, []);
        const deps = { ...prepared.deps, lexicon: owned };
        const execute = mode === "missing-marker" ? () => acquireMaterialTurn(admitted.original, account.user.id, deps) :
          mode === "r5-forged-marker" ? () => acquireMaterialTurn(admitted.original, account.user.id,
            { ...deps, materialContractVersion: 5, neutralLiteralMetric: NEUTRAL_LITERAL_METRIC_TEXT } as never) :
          () => acquireMaterialTurn(admitted.original, account.user.id, {
            ...deps, neutralLiteralMetric: mode === "wrong-marker"
              ? Symbol("forged") as typeof NEUTRAL_LITERAL_METRIC_TEXT : NEUTRAL_LITERAL_METRIC_TEXT,
          });
        await expect(execute()).rejects.toThrow("Native neutral literal mode mismatch");
        expect(owned.load).not.toHaveBeenCalled();
        expect(prepared.transport.observedRequests()).toHaveLength(0);
        expect(state.knowledge.readLocal).not.toHaveBeenCalled();
        return { sentinel: "inactive-checked" };
      }, async send => {
        expect((await send({ text: raw }, account.token)).body.result.data.json).toEqual({ sentinel: "inactive-checked" });
      });
    });

  // Independently explicit synthetic selection, never a field of the native
  // draft input. This proves the isolated construction contract, not live
  // owner selection or the issue of a clarification question.
  function clarificationSelection(owner: number, raw: string): InactiveNativeWebClarificationSelection {
    const now = Date.now();
    return {
      mode: "bound-unmeasured-affirmation", ownerUserId: owner,
      sourceTextSha256: createHash("sha256").update(raw, "utf8").digest("hex"),
      timeZone: "America/Sao_Paulo",
      selectedAtUtc: new Date(now - 2000).toISOString(), expiresAtUtc: new Date(now + 600_000).toISOString(),
      operation: { action: "add_items_to_meal", targetMeal: "Almoço", date: "2026-01-01" },
      scheduleRevision: "fixture-schedule-v1",
      schedule: { ownerUserId: owner, revision: "fixture-schedule-v1", entries: [
        { mealLabel: "Almoço", enabled: true }, { mealLabel: "Jantar", enabled: false },
      ] },
    };
  }

  it("binds explicit structured operation before the genuine native R6 digest and burns the selection", async () => {
    const raw = "125 g de Pera", account = await syntheticUser("h06-explicit-operation"), state = fixture();
    const entries = [terminalRole(account.user.id)];
    const lexicon = { load: vi.fn(async () => structuredClone(entries)) };
    const selection = clarificationSelection(account.user.id, raw);
    const expected = structuredClone(selection.operation);
    const transports: ReturnType<typeof terminalTransport>[] = [];
    const consume = createInactiveNativeWebR6TextConsumer({
      revisions, contextReader: state.context, lexicon, knowledge: state.knowledge,
      clarificationSelection: selection,
      syntheticTransportForSource(source) {
        const transport = terminalTransport(source);
        transports.push(transport);
        return transport.handle;
      },
    });
    // Trusted construction detached the selection before either grant.
    selection.operation.targetMeal = "Alterada";
    selection.schedule.entries[0].mealLabel = "Alterada";
    selection.sourceTextSha256 = "0".repeat(64);
    let calls = 0;
    await withNativeRoute(async grant => {
      const result = await consume(grant);
      const turn = calls++;
      expect(result.status).toBe("prepared");
      expect(result.envelope.mealOperation).toEqual(turn === 0 ? expected : null);
      expect(result.envelope.ownerUserId).toBe(account.user.id);
      expect(result.envelope.idempotencyKey).toBe(result.envelope.traceId);
      expect(result.sourceContext.traceId).toBe(result.envelope.traceId);
      expect(result.sourceContext.sources).toHaveLength(1);
      expect(result.sourceContext.sources[0].rawText).toBe(raw);
      expect(result.observations).toHaveLength(1);
      expect(result.decisions).toHaveLength(1);
      const row = result.observations[0], decision = result.decisions[0];
      if (row.schemaVersion !== 6 || decision.schemaVersion !== 4) throw Error("R6/d4 required");
      expect(row.rawInput).toBe(raw);
      expect(row.identityHints.foodName).toBe("pera");
      expect(row.quantityHints).toMatchObject({ value: 125, unit: "g" });
      expect(row.materialClaims).toEqual([]);
      expect(decision.materialObservation).toEqual(row);
      expect(decision.operationContextDigest).toBe(createHash("sha256").update(JSON.stringify(result.envelope)).digest("hex"));
      expect(decision.scalarProof).toMatchObject({ profile: "r6-lexical-source-exact" });
      expectLexicalHeld(decision);
      const requests = transports[turn].observedRequests();
      expect(requests).toHaveLength(1);
      const content = (requests[0].request.input as { content: { text: string }[] }[])[0].content;
      expect(JSON.parse(content[0].text).mealOperation).toEqual(turn === 0 ? expected : null);
      return { status: result.status };
    }, async request => {
      // A caller cannot supply an operation; this rejected HTTP request
      // does not get a native grant and cannot consume the selection.
      expect((await request({ text: raw, mealOperation: expected }, account.token)).status).toBe(400);
      for (let i = 0; i < 2; i++) {
        expect((await request({ text: raw }, account.token)).body.result.data.json.status).toBe("prepared");
      }
    });
    expect(calls).toBe(2);
    expect(lexicon.load).toHaveBeenCalledTimes(2);
    expect(state.knowledge.readLocal).not.toHaveBeenCalled();
    expect(state.knowledge.readPendingEvidence).not.toHaveBeenCalled();
    expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
    expect(transports.map(transport => transport.observedProvisionalCalls())).toEqual([0, 0]);
  });

  it.each([
    "absent", "owner", "schedule-owner", "revision", "unknown-label", "disabled", "duplicate",
    "expired", "future", "timezone", "invalid-date", "padded-label", "padded-date", "action", "mode",
  ] as const)("independent native R6 meal remains prepared without an admitted operation: %s", async scenario => {
    const raw = "125 g de Pera", account = await syntheticUser("h06-operation-" + scenario), state = fixture();
    const selection = clarificationSelection(account.user.id, raw);
    if (scenario === "owner") selection.ownerUserId++;
    if (scenario === "schedule-owner") selection.schedule.ownerUserId++;
    if (scenario === "revision") selection.schedule.revision = "fixture-other-revision";
    if (scenario === "unknown-label") selection.operation.targetMeal = "Não configurada";
    if (scenario === "disabled") selection.schedule.entries[0].enabled = false;
    if (scenario === "duplicate") selection.schedule.entries.push({ mealLabel: "Almoço", enabled: true });
    if (scenario === "expired") selection.expiresAtUtc = new Date(Date.now() - 1000).toISOString();
    if (scenario === "future") selection.selectedAtUtc = new Date(Date.now() + 60_000).toISOString();
    if (scenario === "timezone") selection.timeZone = "UTC";
    if (scenario === "invalid-date") selection.operation.date = "2026-02-30";
    if (scenario === "padded-label") {
      selection.operation.targetMeal = " Almoço ";
      selection.schedule.entries[0].mealLabel = " Almoço ";
    }
    if (scenario === "padded-date") selection.operation.date = "2026-01-01 ";
    if (scenario === "action") (selection.operation as { action: string }).action = "update_brand";
    if (scenario === "mode") (selection as { mode: string }).mode = "suffix-only";
    const lexicon = { load: vi.fn(async () => [terminalRole(account.user.id)]) };
    const consume = createInactiveNativeWebR6TextConsumer({
      revisions, contextReader: state.context, lexicon, knowledge: state.knowledge,
      clarificationSelection: scenario === "absent" ? undefined : selection,
      syntheticTransportForSource: source => terminalTransport(source).handle,
    });
    await withNativeRoute(async grant => {
      const result = await consume(grant);
      expect(result.status).toBe("prepared");
      expect(result.envelope.mealOperation).toBeNull();
      expect(result.observations).toHaveLength(1);
      expect(result.observations[0].quantityHints).toMatchObject({ value: 125, unit: "g" });
      expect(result.decisions).toHaveLength(1);
      expect(result.decisions[0]).toMatchObject({ materialState: "held", scalarProof: { profile: "r6-lexical-source-exact" } });
      expect(state.knowledge.readLocal).not.toHaveBeenCalled();
      expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
      return { status: result.status };
    }, async request => {
      expect((await request({ text: raw }, account.token)).body.result.data.json.status).toBe("prepared");
    });
    expect(lexicon.load).toHaveBeenCalledTimes(1);
  });

  it("burns a selection on mismatched original bytes before later valid text", async () => {
    const raw = "125 g de Pera", other = "120 g de Pera";
    const account = await syntheticUser("h06-operation-source-mismatch"), state = fixture();
    const lexicon = { load: vi.fn(async () => [terminalRole(account.user.id)]) };
    const consume = createInactiveNativeWebR6TextConsumer({
      revisions, contextReader: state.context, lexicon, knowledge: state.knowledge,
      clarificationSelection: clarificationSelection(account.user.id, raw),
      syntheticTransportForSource: source => terminalTransport(source).handle,
    });
    let calls = 0;
    await withNativeRoute(async grant => {
      const result = await consume(grant);
      expect(result.status).toBe("prepared");
      expect(result.envelope.mealOperation).toBeNull();
      expect(result.observations[0].rawInput).toBe(calls++ === 0 ? other : raw);
      expect(result.decisions[0]).toMatchObject({ scalarProof: { profile: "r6-lexical-source-exact" } });
      return { status: result.status };
    }, async request => {
      for (const value of [other, raw]) {
        expect((await request({ text: value }, account.token)).body.result.data.json.status).toBe("prepared");
      }
    });
    expect(calls).toBe(2);
    expect(state.knowledge.readLocal).not.toHaveBeenCalled();
    expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
  });

  it("the exact live operation verifier rejects altered operation, suffix-only reader and stale grant", async () => {
    const raw = "125 g de Pera", account = await syntheticUser("h06-operation-proof"), state = fixture();
    const entries = [terminalRole(account.user.id)], lexicon = { load: vi.fn(async () => structuredClone(entries)) };
    const selection = clarificationSelection(account.user.id, raw);
    const prepared = createInactiveNativeWebR6TextPreparation({
      revisions, contextReader: state.context, lexicon, clarificationSelection: selection,
    });
    const suffixOnly = createInactiveNativeWebR6TextPreparation({ revisions, contextReader: state.context, lexicon });
    let calls = 0, after: (() => boolean) | undefined;
    await withNativeRoute(async grant => {
      const selected = calls++ === 0;
      const admitted = (selected ? prepared : suffixOnly)(grant);
      const transport = terminalTransport({
        sourceRef: "acq:" + createHash("sha256").update(JSON.stringify([
          account.user.id, admitted.original.operation.traceId, "text",
        ])).digest("hex"), rawText: raw,
      });
      const result = await acquireMaterialTurn(admitted.original, account.user.id, {
        sourceReader: admitted.sourceReader, contextReader: admitted.contextReader,
        now: admitted.now, lexicon, knowledge: state.knowledge, materialContractVersion: 6,
        skipCommercialNutritionSearch: true, syntheticTransport: transport.handle,
      });
      expect(result.status).toBe("prepared");
      const proof = { originalDigest: digestOriginalMaterialTurn(admitted.original),
        operation: result.envelope, sourceRef: result.sourceContext.sources[0].sourceRef,
        rawText: raw, lexicalAtUtc: admitted.now.toISOString() };
      expect(matchesNativeWebOriginalText(admitted.sourceReader, proof)).toBe(true);
      expect(matchesNativeWebClarificationOperation(admitted.sourceReader, proof)).toBe(selected);
      if (selected) {
        expect(proof.operation.mealOperation).toEqual(selection.operation);
        expect(matchesNativeWebClarificationOperation(admitted.sourceReader, {
          ...proof, operation: { ...proof.operation, mealOperation: { ...selection.operation, targetMeal: "Jantar" } },
        })).toBe(false);
        expect(matchesNativeWebClarificationOperation(admitted.sourceReader, {
          ...proof, operation: { ...proof.operation, mealOperation: { ...selection.operation, date: "2026-01-02" } },
        })).toBe(false);
        // Structurally parseable but nonliteral values are not exact evidence.
        const padded = {
          ...proof, operation: { ...proof.operation, mealOperation: { ...selection.operation, targetMeal: " Almoço " } },
        };
        expect(matchesNativeWebOriginalText(admitted.sourceReader, padded)).toBe(false);
        expect(matchesNativeWebClarificationOperation(admitted.sourceReader, padded)).toBe(false);
        expect(matchesNativeWebOriginalText(admitted.sourceReader, {
          ...proof, operation: { ...proof.operation, revisions: { ...proof.operation.revisions, lexicon: " " + revisions.lexicon } },
        })).toBe(false);
        const extraEnvelopeField = { ...proof, operation: { ...proof.operation, unrelated: "unexpected" } };
        const extraOperationField = {
          ...proof, operation: { ...proof.operation, mealOperation: { ...selection.operation, unrelated: "unexpected" } },
        };
        expect(matchesNativeWebOriginalText(admitted.sourceReader, extraEnvelopeField)).toBe(false);
        expect(matchesNativeWebOriginalText(admitted.sourceReader, extraOperationField)).toBe(false);
        expect(matchesNativeWebClarificationOperation(admitted.sourceReader, extraOperationField)).toBe(false);
        // Alternate ISO spelling of the identical instant is not the pinned
        // evidence clock; a failed comparison never changes the true proof.
        expect(matchesNativeWebOriginalText(admitted.sourceReader, {
          ...proof, lexicalAtUtc: proof.lexicalAtUtc.replace(/Z$/u, "+00:00"),
        })).toBe(false);
        expect(matchesNativeWebOriginalText(admitted.sourceReader, proof)).toBe(true);
        expect(matchesNativeWebClarificationOperation(admitted.sourceReader, proof)).toBe(true);
        expect(matchesNativeWebClarificationOperation(admitted.sourceReader, {
          ...proof, originalDigest: "0".repeat(64),
        })).toBe(false);
        after = () => matchesNativeWebClarificationOperation(admitted.sourceReader, proof);
      } else expect(proof.operation.mealOperation).toBeNull();
      return { status: result.status };
    }, async request => {
      for (let i = 0; i < 2; i++) {
        expect((await request({ text: raw }, account.token)).body.result.data.json.status).toBe("prepared");
      }
    });
    expect(calls).toBe(2);
    expect(after).toBeDefined();
    expect(after?.()).toBe(false);
  });

  // Independent material occurrence and amount labels, with an explicit
  // pregrant operation unrelated to the food text. No expected parser output
  // is used to choose the target meal or the lexical roles.
  function h06IngredientRoles(owner: number): GovernedLexiconEntry[] {
    return [
      terminalRole(owner, "Nabo"),
      { ...terminalRole(owner, "Pera"), id: 302, targetRef: "203" },
      { ...terminalRole(owner, "Manga"), id: 303, targetRef: "204" },
      { ...terminalRole(owner, "Aveia"), id: 304, targetRef: "205" },
    ];
  }

  it("H06 proposes only the genuinely bound unmeasured ingredient from native R6 held decision", async () => {
    const raw = "80 g de Nabo com Pera", account = await syntheticUser("h06-ingredient-proposal"), state = fixture();
    const entries = h06IngredientRoles(account.user.id), lexicon = { load: vi.fn(async () => structuredClone(entries)) };
    const selection = clarificationSelection(account.user.id, raw);
    const consume = createInactiveNativeWebR6TextConsumer({
      revisions, contextReader: state.context, lexicon, knowledge: state.knowledge,
      clarificationSelection: selection, syntheticTransportForSource: source => terminalTransport(source).handle,
    });
    await withNativeRoute(async grant => {
      const result = await consume(grant);
      expect(result.status).toBe("prepared");
      expect(result.observations).toHaveLength(1);
      expect(result.decisions).toHaveLength(1);
      const row = result.observations[0], decision = result.decisions[0];
      if (row.schemaVersion !== 6 || decision.schemaVersion !== 4 || !("clarificationProposal" in result))
        throw Error("H06 native R6 proposal required");
      expect(result.envelope.mealOperation).toEqual(selection.operation);
      expect(row.rawInput).toBe(raw);
      expect(row.surfaceSpan.span).toEqual({ start: 0, end: 21 });
      expect(row.quantityHints).toMatchObject({ value: 80, unit: "g" });
      expect(row.materialClaims).toHaveLength(1);
      const [claim] = row.materialClaims;
      if (claim.kind !== "ingredient" || claim.binding.status !== "bound") throw Error("canonical bound ingredient required");
      expect(claim.binding.ownerObservationId).toBe(row.observationId);
      expect(claim.amount).toBeNull();
      expect(claim.ingredient.name).toBe("Pera");
      const owner = row.evidence.find(item => item.field === "identity.foodName" && item.origin === "text")!;
      const ingredient = row.evidence.find(item => item.evidenceId === claim.ingredient.evidenceId)!;
      expect(owner).toMatchObject({ value: "Nabo", verified: false, anchor: { span: { start: 8, end: 12 } } });
      expect(ingredient).toMatchObject({ value: "Pera", field: "material.ingredient", verified: false,
        anchor: { span: { start: 17, end: 21 } } });
      expect(row.evidence.some(item => item.field === "material.amount")).toBe(false);
      expect(decision.materialObservation).toEqual(row);
      expect(decision.scalarProof).toMatchObject({ profile: "r6-lexical-source-exact",
        lexiconSnapshotDigest: createHash("sha256").update(JSON.stringify(entries)).digest("hex") });
      expectLexicalHeld(decision);
      expect(decision.reasonCodes).toEqual(["policy_not_calibrated"]);
      expect(result.clarificationProposal).toMatchObject({
        reason: "quantity_missing", operationKey: result.envelope.idempotencyKey, ownerUserId: account.user.id,
        traceId: result.envelope.traceId, operation: selection.operation, observationId: row.observationId,
        claimId: claim.claimId, owner: { evidenceId: owner.evidenceId, literal: "Nabo", anchor: owner.anchor },
        ingredient: { evidenceId: ingredient.evidenceId, literal: "Pera", anchor: ingredient.anchor },
        sourceContextDigest: decision.sourceContextDigest, operationContextDigest: decision.operationContextDigest,
        scalarProof: decision.scalarProof, revisions,
      });
      expect(result.clarificationProposal).not.toHaveProperty("questionRef");
      expect(result.clarificationProposal).not.toHaveProperty("effect");
      expect(lexicon.load).toHaveBeenCalledTimes(1);
      expect(state.knowledge.readLocal).not.toHaveBeenCalled();
      expect(state.knowledge.readPendingEvidence).not.toHaveBeenCalled();
      expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
      return { status: result.status };
    }, async request => {
      expect((await request({ text: raw }, account.token)).body.result.data.json.status).toBe("prepared");
    });
  });

  it.each([
    { mode: "measured", raw: "80 g de Nabo com 5 g de Pera" },
    { mode: "negation", raw: "80 g de Nabo sem Pera" },
    { mode: "ambiguous", raw: "80 g de Nabo com Pera" },
    { mode: "missing-role", raw: "80 g de Nabo com Pera" },
    { mode: "wrong-mode", raw: "80 g de Nabo com Pera" },
    { mode: "wrong-source", raw: "80 g de Nabo com Pera" },
    { mode: "no-operation", raw: "80 g de Nabo com Pera" },
    { mode: "multiple", raw: "80 g de Nabo com Pera; 70 g de Manga com Aveia" },
    { mode: "malformed", raw: "80 g de Nabo com Pera" },
    { mode: "residual", raw: "80 g de Nabo com Pera e Manga" },
    { mode: "owner-unmeasured", raw: "Nabo com Pera" },
    { mode: "independent", raw: "80 g de Nabo" },
  ])("H06 does not issue a proposal for $mode", async ({ mode, raw }) => {
    const account = await syntheticUser("h06-no-proposal-" + mode), state = fixture();
    const roles = h06IngredientRoles(account.user.id);
    const entries = mode === "missing-role" ? roles.filter(item => item.term !== "Pera") :
      mode === "ambiguous" ? [...roles, { ...roles[1], id: 305, targetRef: "206" }] : roles;
    const selection = clarificationSelection(account.user.id, raw);
    if (mode === "wrong-mode") Object.assign(selection, { mode: "not-authorized" });
    if (mode === "wrong-source") selection.sourceTextSha256 = "0".repeat(64);
    const consume = createInactiveNativeWebR6TextConsumer({
      revisions, contextReader: state.context, knowledge: state.knowledge, lexicon: { load: async () => entries },
      clarificationSelection: mode === "no-operation" ? undefined : selection,
      syntheticTransportForSource(source) {
        if (mode !== "multiple" && mode !== "malformed") return terminalTransport(source).handle;
        return createMaterialSyntheticTransport({
          selectors: { AI_MEAL_TEXT_PROVIDER: "openai", AI_MEAL_TEXT_MODEL: "gpt-4.1-mini" },
          reports: [JSON.stringify(mode === "malformed" ? {} : { ...empty, textualOccurrences: [
            { sourceRef: source.sourceRef, span: { start: 0, end: 21 } },
            { sourceRef: source.sourceRef, span: { start: 23, end: raw.length } },
          ] })],
        }).handle;
      },
    });
    await withNativeRoute(async grant => {
      const result = await consume(grant);
      expect(result).not.toHaveProperty("clarificationProposal");
      if (["wrong-mode", "wrong-source", "no-operation"].includes(mode))
        expect(result.envelope.mealOperation).toBeNull();
      if (mode === "measured" || mode === "negation" || mode === "owner-unmeasured" || mode === "independent" || mode === "multiple") {
        expect(result.status).toBe("prepared");
        const claims = result.observations.flatMap(row => row.materialClaims);
        if (mode === "measured") expect(claims[0]).toMatchObject({ kind: "ingredient", amount: { value: 5, unit: "g" } });
        if (mode === "negation") expect(claims[0]).toMatchObject({ kind: "negation", binding: { status: "bound" } });
        if (mode === "owner-unmeasured") {
          expect(claims[0]).toMatchObject({ kind: "ingredient", amount: null, binding: { status: "bound" } });
          expect(result.observations[0].quantityHints.value).toBeNull();
        }
        if (mode === "multiple") {
          expect(result.observations).toHaveLength(2);
          expect(claims).toHaveLength(2);
        }
        if (mode === "independent") expect(claims).toEqual([]);
      }
      if (mode === "malformed") expect(result.status).toBe("provider_unavailable");
      expect(state.knowledge.readLocal).not.toHaveBeenCalled();
      expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
      return { status: result.status };
    }, async request => {
      const received = await request({ text: raw }, account.token);
      expect(received.status).toBe(200);
    });
  });

  it("H06 exact canonical live replay refuses mutated original, operation, rows, clock and snapshot", async () => {
    const raw = "80 g de Nabo com Pera", account = await syntheticUser("h06-replay-proof"), state = fixture();
    const entries = h06IngredientRoles(account.user.id);
    const adapter = { load: vi.fn(async () => structuredClone(entries)) };
    const prepare = createInactiveNativeWebR6TextPreparation({
      revisions, contextReader: state.context, lexicon: adapter, clarificationSelection: clarificationSelection(account.user.id, raw),
    });
    let after: (() => Promise<unknown>) | undefined;
    await withNativeRoute(async grant => {
      const admitted = prepare(grant), originalDigest = digestOriginalMaterialTurn(admitted.original);
      const op = admitted.original.operation;
      const scope = { ownerUserId: op.ownerUserId, traceId: op.traceId, conversationRef: op.conversationRef!, turnRef: op.turnRef! };
      expect(await admitted.sourceReader.readOriginalTurn({ ...scope, admissionAtUtc: admitted.now.toISOString() })).toMatchObject({ sha256: originalDigest });
      const context = await readMaterialContext(admitted.contextReader, scope, admitted.now, admitted.now);
      const envelope = foodOperationEnvelopeSchema.parse({ ...op, contextSources: context.contextSources });
      const binding = nativeWebBindingForReader(admitted.sourceReader);
      if (!binding?.loadTerminalMetricSnapshot) throw Error("actual owned snapshot required");
      const owned = await binding.loadTerminalMetricSnapshot();
      const sourceRef = materialSourceRef(admitted.original, "text");
      const sourceContext: FoodMaterialSourceContext = { ownerUserId: op.ownerUserId, traceId: op.traceId,
        sources: [{ sourceRef, rawText: raw, origin: "text", status: "available" }], associations: [], independence: [] };
      const produced = await diagnoseFoodMaterialClarificationEvidence({
        rawText: raw, modality: "text", sourceRef, ownerUserId: op.ownerUserId, lexiconRevision: revisions.lexicon, now: admitted.now,
      }, owned.reader, GOVERNED_TERMINAL_METRIC_TEXT, BOUND_UNMEASURED_AFFIRMATION);
      expect(produced.ok).toBe(true);
      if (!produced.ok) throw Error("actual canonical R4 row required");
      const checked = parseFoodLexicalMaterialObservationBatch(produced.observations.map(row =>
        projectFoodLexicalMaterialObservation(row, owned.entries, op.ownerUserId, admitted.now)), sourceContext);
      expect(checked.ok).toBe(true);
      if (!checked.ok) throw Error("actual R6 row required");
      const rows = checked.value, authority = { reader: admitted.sourceReader, originalDigest };
      const replay = (offeredRows: unknown = rows, offeredContext: unknown = sourceContext,
        offeredEnvelope: unknown = envelope, offeredLexicon: LinguisticLexiconStore = owned.reader,
        offeredNow = admitted.now, nativeOriginalText: { reader: object; originalDigest: string } | undefined = authority) =>
        resolveFoodObservations(offeredRows, { sourceContext: offeredContext, envelope: offeredEnvelope, authenticatedOwnerUserId: op.ownerUserId },
          state.knowledge, { materialContractVersion: 6, skipCommercialNutritionSearch: true,
            scalarAuthority: { now: offeredNow, lexicon: offeredLexicon, nativeOriginalText } });
      const genuine = await replay();
      expect(genuine[0]).toMatchObject({ scalarProof: { profile: "r6-lexical-source-exact" }, materialState: "held" });
      expect(genuine[0]).not.toHaveProperty("clarificationProposal");
      await expect(replay(rows, sourceContext, { ...envelope, mealOperation: { ...envelope.mealOperation!, targetMeal: " Almoço " } })).rejects.toThrow();
      await expect(replay(rows, sourceContext, { ...envelope, mealOperation: { ...envelope.mealOperation!, targetMeal: "Jantar" } })).rejects.toThrow();
      await expect(replay(rows, sourceContext, { ...envelope, extra: "unexpected" })).rejects.toThrow();
      await expect(replay(rows, { ...sourceContext, sources: [{ ...sourceContext.sources[0], rawText: raw + " " }] })).rejects.toThrow();
      const changed = structuredClone(rows);
      changed[0].rawInput = raw + " ";
      await expect(replay(changed)).rejects.toThrow();
      await expect(replay(rows, sourceContext, envelope, { load: async () => structuredClone(entries) })).rejects.toThrow();
      await expect(replay(rows, sourceContext, envelope, owned.reader, new Date(admitted.now.getTime() + 1))).rejects.toThrow();
      await expect(replay(rows, sourceContext, envelope, owned.reader, admitted.now, { ...authority, originalDigest: "0".repeat(64) })).rejects.toThrow();
      await expect(replay(rows, sourceContext, envelope, owned.reader, admitted.now, { ...authority, reader: {} })).rejects.toThrow();
      after = () => replay();
      expect(adapter.load).toHaveBeenCalledTimes(1);
      expect(state.knowledge.readLocal).not.toHaveBeenCalled();
      expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
      return { status: "prepared" };
    }, async request => {
      expect((await request({ text: raw }, account.token)).body.result.data.json.status).toBe("prepared");
    });
    expect(after).toBeDefined();
    await expect(after!()).rejects.toThrow();
  });

  it("denies substituted equal or changed lexical adapters before original consumption and during live replay", async () => {
    const raw = "Pera 125 g", account = await syntheticUser("terminal-substitute"), state = fixture();
    const entries = [terminalRole(account.user.id)];
    const owned = { load: vi.fn(async () => structuredClone(entries)) };
    const equal = { load: vi.fn(async () => structuredClone(entries)) };
    const alteredEntries = [{ ...entries[0], targetRef: "999" }];
    const altered = { load: vi.fn(async () => structuredClone(alteredEntries)) };
    const prepare = createInactiveNativeWebR6TextPreparation({ revisions, contextReader: state.context, lexicon: owned });
    // Even modifying the original adapter's method after construction cannot
    // swap its captured governed read function.
    const capturedRead = owned.load;
    owned.load = altered.load;
    let stale: (() => boolean) | undefined;
    await withNativeRoute(async grant => {
      // A live grant holder cannot construct a new composition.
      expect(() => createInactiveNativeWebR6TextPreparation({
        revisions, contextReader: state.context, lexicon: equal,
      })).toThrow();
      const admitted = prepare(grant);
      for (const substitute of [equal, altered]) {
        const wrong = lexicalDependencies(admitted, state, entries);
        await expect(acquireMaterialTurn(admitted.original, account.user.id, { ...wrong.deps, lexicon: substitute })).rejects.toThrow();
        expect(wrong.transport.observedRequests()).toHaveLength(0);
        expect(substitute.load).not.toHaveBeenCalled();
      }
      const prepared = lexicalDependencies(admitted, state, entries);
      let sourceReaderReads = 0;
      const actualDeps = { ...prepared.deps, lexicon: owned,
        get sourceReader() {
          if (++sourceReaderReads !== 1) throw Error("native reader accessor accessed again");
          return admitted.sourceReader;
        },
      };
      const result = await acquireMaterialTurn(admitted.original, account.user.id, actualDeps);
      expect(sourceReaderReads).toBe(1);
      expect(result.status).toBe("prepared");
      expect(result.observations).toHaveLength(1);
      expect(result.observations[0].quantityHints).toMatchObject({ value: 125, unit: "g" });
      expect(result.decisions[0]).toMatchObject({ materialState: "held", scalarProof: { profile: "r6-lexical-source-exact" } });
      expect(capturedRead).toHaveBeenCalledTimes(1);
      const originalDigest = digestOriginalMaterialTurn(admitted.original);
      const proof = { originalDigest, operation: result.envelope, rawText: raw,
        sourceRef: result.sourceContext.sources[0].sourceRef, lexicalAtUtc: admitted.now.toISOString() };
      expect(matchesNativeWebOriginalText(admitted.sourceReader, proof)).toBe(true);
      expect(matchesNativeWebOriginalText(admitted.sourceReader, { ...proof, rawText: raw + " " })).toBe(false);
      expect(matchesNativeWebOriginalText(admitted.sourceReader, { ...proof, sourceRef: "other" })).toBe(false);
      expect(matchesNativeWebOriginalText(admitted.sourceReader, {
        ...proof, operation: { ...proof.operation, traceId: "other" },
      })).toBe(false);
      expect(matchesNativeWebOriginalText(admitted.sourceReader, {
        ...proof, operation: { ...proof.operation, revisions: { ...proof.operation.revisions, lexicon: "other" } },
      })).toBe(false);
      const replay = (rows: unknown, lexicon: LinguisticLexiconStore, nativeOriginalText?: { reader: object; originalDigest: string },
        now = admitted.now) => resolveFoodObservations(rows, {
          sourceContext: result.sourceContext, envelope: result.envelope, authenticatedOwnerUserId: account.user.id,
        }, state.knowledge, { materialContractVersion: 6, skipCommercialNutritionSearch: true,
          scalarAuthority: { now, lexicon, nativeOriginalText } });
      const genuineReader = { reader: admitted.sourceReader, originalDigest };
      const noAdmission = await replay(result.observations, equal);
      expect(noAdmission[0]).toMatchObject({ scalarProof: null, materialState: "held" });
      equal.load.mockClear();
      for (const substitute of [owned, equal, altered]) {
        expect(nativeWebTerminalMetricSnapshotDigest(admitted.sourceReader, proof, substitute)).toBeNull();
        await expect(replay(result.observations, substitute, genuineReader)).rejects.toThrow();
      }
      expect(equal.load).not.toHaveBeenCalled();
      expect(altered.load).not.toHaveBeenCalled();
      expect(capturedRead).toHaveBeenCalledTimes(1);
      // A direct caller can make a structurally valid diagnostic with a
      // substituted role, but cannot attest it as actual acquisition.
      const fake = await diagnoseFoodMaterialClarificationEvidence({
        rawText: raw, modality: "text", sourceRef: proof.sourceRef, ownerUserId: account.user.id,
        lexiconRevision: revisions.lexicon, now: admitted.now,
      }, altered, GOVERNED_TERMINAL_METRIC_TEXT);
      expect(fake.ok).toBe(true);
      if (!fake.ok) throw Error("expected pure diagnostic");
      const forged = fake.observations.map(row =>
        projectFoodLexicalMaterialObservation(row, alteredEntries, account.user.id, admitted.now));
      expect(parseFoodLexicalMaterialObservationBatch(forged, result.sourceContext).ok).toBe(true);
      altered.load.mockClear();
      await expect(replay(forged, altered, genuineReader)).rejects.toThrow();
      expect(altered.load).not.toHaveBeenCalled();
      await expect(replay(result.observations, equal, { reader: {}, originalDigest })).rejects.toThrow();
      await expect(replay(result.observations, equal, { reader: admitted.sourceReader, originalDigest: "0".repeat(64) })).rejects.toThrow();
      await expect(replay(result.observations, equal, genuineReader,
        new Date(admitted.now.getTime() + 1))).rejects.toThrow();
      stale = () => matchesNativeWebOriginalText(admitted.sourceReader, proof);
      expect(state.knowledge.readLocal).not.toHaveBeenCalled();
      expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
      return { status: result.status };
    }, async request => {
      expect((await request({ text: raw }, account.token)).body.result.data.json.status).toBe("prepared");
    });
    expect(stale).toBeDefined();
    expect(stale!()).toBe(false);
    expect(state.knowledge.readLocal).not.toHaveBeenCalled();
  });

  it.each(["missing", "foreign", "expired", "revoked", "competing", "whole", "canonical"] as const)(
    "does not bind terminal amount with %s nominal authority", async mode => {
      const raw = "Pera 125 g", account = await syntheticUser("terminal-" + mode), state = fixture();
      const role = terminalRole(account.user.id);
      const entries: GovernedLexiconEntry[] = mode === "missing" ? [] :
        mode === "foreign" ? [{ ...role, userId: account.user.id + 1000 }] :
        mode === "expired" ? [{ ...role, validTo: new Date(0) }] :
        mode === "revoked" ? [{ ...role, status: "revoked" }] :
        mode === "competing" ? [role, { ...role, id: role.id + 1, targetRef: "203" }] :
        mode === "canonical" ? [{ ...role, targetType: "canonical_term", targetRef: "pera" }] :
        [role, { ...role, id: role.id + 1, term: raw, normalizedTerm: raw.toLowerCase(),
          kind: "protected_token", targetType: "none", targetRef: null }];
      const consume = createInactiveNativeWebR6TextConsumer({
        revisions, contextReader: state.context, knowledge: state.knowledge,
        lexicon: { load: async () => structuredClone(entries) },
        syntheticTransportForSource: source => terminalTransport(source).handle,
      });
      await withNativeRoute(async grant => {
        const result = await consume(grant);
        expect(result.status).toBe("prepared");
        expect(result.observations).toHaveLength(1);
        expect(result.observations[0].rawInput).toBe(raw);
        expect(result.observations[0].quantityHints).toMatchObject({ value: null, unit: null });
        expect(result.observations[0].evidence.some(item => item.field === "quantity.value")).toBe(false);
        expect(state.knowledge.readLocal).not.toHaveBeenCalled();
        return { status: result.status };
      }, async request => {
        expect((await request({ text: raw }, account.token)).body.result.data.json.status).toBe("prepared");
      });
    });

  it("unbound historical R6 composition has no terminal lexical authority", async () => {
    const raw = "Pera 125 g", account = await syntheticUser("terminal-unbound"), state = fixture();
    await withNativeRoute(async grant => {
      const admitted = state.prepare(grant);
      const prepared = lexicalDependencies(admitted, state, [terminalRole(account.user.id)]);
      const result = await acquireMaterialTurn(admitted.original, account.user.id, prepared.deps);
      expect(result.status).toBe("prepared");
      expect(result.observations[0].quantityHints).toMatchObject({ value: null, unit: null });
      expect(state.knowledge.readLocal).not.toHaveBeenCalled();
      return { status: result.status };
    }, async request => {
      expect((await request({ text: raw }, account.token)).body.result.data.json.status).toBe("prepared");
    });
  });

  it("carries exact personal S2 source proof through real MEAL_TEXT and C2; default R5 and one-shot admission remain strict", async () => {
    const account = await syntheticUser("lexical-positive"), state = fixture(), legacy = fixture();
    vi.mocked(state.knowledge.readLocal).mockResolvedValue(riceMatch);
    let sequence = 0;
    let retained: AdmittedMaterialTurn | undefined;
    await withNativeRoute(async grant => {
      const currentState = sequence++ === 0 ? state : legacy;
      const admitted = currentState.prepare(grant);
      const entries = [nativeLexicalEntry(admitted)];
      const prepared = lexicalDependencies(admitted, currentState, entries);
      const { materialContractVersion: _profile, ...r5Deps } = prepared.deps;
      if (currentState === legacy) {
        const result = await acquireMaterialTurn(admitted.original, account.user.id, r5Deps);
        expect(result.status).toBe("invalid_acquisition");
        expect(result.observations).toHaveLength(1);
        expect(result.observations[0].schemaVersion).toBe(5);
        expect(result.observations[0].rawInput).toBe(lexicalText);
        expect(result.observations[0].evidence.some(item => item.origin === "catalog")).toBe(true);
        expect(result.decisions).toEqual([]);
        expect(legacy.knowledge.readLocal).not.toHaveBeenCalled();
        expect(prepared.transport.observedRequests()).toHaveLength(1);
        return { status: result.status };
      }
      retained = admitted;
      const result = await acquireMaterialTurn(admitted.original, account.user.id, prepared.deps);
      expect(result.status).toBe("prepared");
      expect(result.acquisition).toEqual({ capability: "MEAL_TEXT", attempted: true });
      expect(result.envelope.ownerUserId).toBe(account.user.id);
      expect(result.envelope.traceId).toBe(admitted.original.operation.traceId);
      expect(result.envelope.contextSources.previousMessage.status).toBe("not_applicable");
      expect(result.sourceContext.sources).toHaveLength(1);
      expect(result.sourceContext.sources[0].rawText).toBe(lexicalText);
      expect(result.observations).toHaveLength(1);
      expect(result.decisions).toHaveLength(1);
      const row = result.observations[0], decision = result.decisions[0];
      if (row.schemaVersion !== 6 || decision.schemaVersion !== 4) throw Error("R6/d4 required");
      expect(parseFoodLexicalMaterialObservationBatch(result.observations, result.sourceContext).ok).toBe(true);
      expect(parseFoodMultisourceMaterialObservationBatch(result.observations, result.sourceContext).ok).toBe(false);
      expect(row.identityHints.foodName).toBe("arroz");
      expect(row.lexicalLinks).toHaveLength(1);
      expect(row.lexicalLinks[0].lexiconEntryId).toBe(entries[0].id);
      const literal = row.evidence.find(item => item.evidenceId === row.lexicalLinks[0].sourceEvidenceId)!;
      const catalogue = row.evidence.find(item => item.evidenceId === row.lexicalLinks[0].catalogEvidenceId)!;
      expect(literal).toMatchObject({ origin: "text", value: "meu arroz",
        anchor: { sourceRef: result.sourceContext.sources[0].sourceRef, span: { start: 7, end: 16 } } });
      expect(row.evidence.find(item => item.field === "quantity.value")).toMatchObject({
        origin: "text", value: 5, unit: "g", anchor: { span: { start: 0, end: 3 } },
      });
      expect(catalogue).toMatchObject({ origin: "catalog", verified: false, sourceId: null });
      expect(decision.materialObservation).toEqual(row);
      expect(decision.scalarProof).toEqual({
        profile: "r6-lexical-source-exact", lexicalAtUtc: admitted.now.toISOString(),
        lexiconSnapshotDigest: createHash("sha256").update(JSON.stringify(entries)).digest("hex"),
      });
      expect(decision.materialState).toBe("independent");
      expect(decision.status).toBe("resolved");
      expect(decision.identity.variantId).toBe(riceMatch.variantId);
      expect(decision.quantity.grams).toBe(5);
      expect(decision.nutrition.consumed?.calories).toBe(5);
      expect(prepared.lexicon.load).toHaveBeenCalledTimes(1);
      expect(prepared.lexicon.load).toHaveBeenCalledWith({
        locale: "pt-BR", ownerUserId: account.user.id, revision: revisions.lexicon, now: admitted.now,
      });
      expect(state.knowledge.readLocal).toHaveBeenCalledTimes(1);
      expect(state.knowledge.readLocal).toHaveBeenCalledWith(expect.objectContaining({
        userId: account.user.id, normalizedName: "arroz", now: admitted.now,
      }));
      expect(state.knowledge.readPendingEvidence).not.toHaveBeenCalled();
      expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
      expect(prepared.transport.observedRequests()).toHaveLength(1);
      expect(prepared.transport.observedProvisionalCalls()).toBe(0);
      // A second transport does not re-admit the same consumed original.
      const replay = lexicalDependencies(admitted, state, entries);
      await expect(acquireMaterialTurn(admitted.original, account.user.id, replay.deps)).rejects.toThrow();
      expect(replay.lexicon.load).not.toHaveBeenCalled();
      expect(replay.transport.observedRequests()).toHaveLength(0);
      expect(state.context.readSource).toHaveBeenCalledTimes(2);
      expect(state.knowledge.readLocal).toHaveBeenCalledTimes(1);
      return { status: result.status };
    }, async request => {
      expect((await request({ text: lexicalText }, account.token)).body.result.data.json.status).toBe("prepared");
      expect((await request({ text: lexicalText }, account.token)).body.result.data.json.status).toBe("invalid_acquisition");
    });
    expect(retained).toBeDefined();
    const expiredGrant = retained!;
    const expired = lexicalDependencies(expiredGrant, state, [nativeLexicalEntry(expiredGrant)]);
    await expect(acquireMaterialTurn(expiredGrant.original, account.user.id, expired.deps)).rejects.toThrow();
    expect(expired.lexicon.load).not.toHaveBeenCalled();
    expect(expired.transport.observedRequests()).toHaveLength(0);
    expect(state.knowledge.readLocal).toHaveBeenCalledTimes(1);
  });

  it.each(["missing", "foreign", "expired", "revoked", "competing", "opaque_variant"] as const)(
    "retains %s lexical source without governed quantity or external lookup", async mode => {
      const account = await syntheticUser("lexical-" + mode), state = fixture();
      await withNativeRoute(async grant => {
        const admitted = state.prepare(grant);
        const personal = nativeLexicalEntry(admitted);
        const entries: GovernedLexiconEntry[] = mode === "missing" ? [] :
          mode === "foreign" ? [{ ...personal, userId: account.user.id + 1000 }] :
          mode === "expired" ? [{ ...personal, validTo: new Date(admitted.now.getTime() - 1) }] :
          mode === "revoked" ? [{ ...personal, status: "revoked" }] :
          mode === "competing" ? [personal, { ...personal, id: personal.id + 1, targetRef: "feijão" }] :
          [{ ...personal, targetType: "food_variant", targetRef: String(riceMatch.variantId) }];
        const prepared = lexicalDependencies(admitted, state, entries);
        const result = await acquireMaterialTurn(admitted.original, account.user.id, prepared.deps);
        expect(result.status).toBe("prepared");
        expect(result.observations).toHaveLength(1);
        expect(result.decisions).toHaveLength(1);
        const row = result.observations[0], decision = result.decisions[0];
        if (row.schemaVersion !== 6 || decision.schemaVersion !== 4) throw Error("R6/d4 required");
        expect(row.rawInput).toBe(lexicalText);
        expect(decision.materialObservation).toEqual(row);
        expectLexicalHeld(decision);
        if (mode === "competing" || mode === "opaque_variant") {
          expect(row.alternatives).toHaveLength(mode === "competing" ? 2 : 1);
          expect(row.alternatives.every(item => item.evidenceIds.length > 0)).toBe(true);
          if (mode === "opaque_variant") expect(row.alternatives[0].identityHints.variant).toBe(String(riceMatch.variantId));
        } else {
          expect(row.lexicalLinks).toEqual([]);
        }
        expect(prepared.transport.observedRequests()).toHaveLength(1);
        expect(prepared.transport.observedProvisionalCalls()).toBe(0);
        expect(state.knowledge.readLocal).not.toHaveBeenCalled();
        expect(state.knowledge.readPendingEvidence).not.toHaveBeenCalled();
        expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
        return { status: result.status };
      }, async request => {
        expect((await request({ text: lexicalText }, account.token)).body.result.data.json.status).toBe("prepared");
      });
    }
  );

  it.each(["owned", "missing", "foreign", "revoked", "expired", "competing"] as const)(
    "retains an unmeasured literal alias as a hypothesis only when governed (%s)", async mode => {
      const raw = "meu arroz";
      const account = await syntheticUser("lexical-unmeasured-" + mode), state = fixture();
      await withNativeRoute(async grant => {
        const admitted = state.prepare(grant);
        const personal = nativeLexicalEntry(admitted, { targetType: "food_variant", targetRef: "202" });
        const entries: GovernedLexiconEntry[] = mode === "missing" ? [] :
          mode === "foreign" ? [{ ...personal, userId: account.user.id + 1000 }] :
          mode === "revoked" ? [{ ...personal, status: "revoked" }] :
          mode === "expired" ? [{ ...personal, validTo: new Date(admitted.now.getTime() - 1) }] :
          mode === "competing" ? [personal, { ...personal, id: personal.id + 1, targetRef: "999" }] :
          [personal];
        const expectedIds = mode === "owned" ? [301] : mode === "competing" ? [301, 302] : [];
        const prepared = lexicalDependencies(admitted, state, entries);
        const result = await acquireMaterialTurn(admitted.original, account.user.id, prepared.deps);
        expect(result.status).toBe("prepared");
        expect(result.acquisition).toEqual({ capability: "MEAL_TEXT", attempted: true });
        expect(result.envelope.ownerUserId).toBe(account.user.id);
        expect(result.envelope.traceId).toBe(admitted.original.operation.traceId);
        expect(result.sourceContext.sources).toHaveLength(1);
        const [source] = result.sourceContext.sources;
        expect(source).toMatchObject({ origin: "text", rawText: raw, status: "available" });
        expect(result.observations).toHaveLength(1);
        expect(result.decisions).toHaveLength(1);
        const [row] = result.observations, [decision] = result.decisions;
        if (row.schemaVersion !== 6 || decision.schemaVersion !== 4) throw Error("R6/d4 required");
        expect(parseFoodLexicalMaterialObservationBatch(result.observations, result.sourceContext).ok).toBe(true);
        const anchor = { sourceRef: source.sourceRef, span: { start: 0, end: 9 }, region: null };
        expect(row).toMatchObject({ rawInput: raw, modality: "text", surfaceSpan: anchor,
          identityHints: { foodName: raw, variant: null }, quantityHints: {
            value: null, unit: null, servingText: null, visiblePackageQuantity: null, visiblePackageUnit: null,
          } });
        const literals = row.evidence.filter(item => item.origin === "text" && item.field === "identity.foodName");
        expect(literals).toHaveLength(1);
        const [literal] = literals;
        expect(literal).toMatchObject({ value: raw, anchor, verified: false, unit: null, sourceId: null, confidence: null });
        expect(row.evidence.some(item => item.field === "quantity.value")).toBe(false);
        expect(row.normalizationPath.filter(step => step.stage === "S2").map(step => step.lexiconEntryId)).toEqual(expectedIds);
        expect(row.lexicalLinks.map(link => link.lexiconEntryId)).toEqual(expectedIds);
        expect(row.alternatives.map(item => item.hypothesisId)).toEqual(expectedIds.map(id => "lex-" + id));
        const catalog = row.evidence.filter(item => item.origin === "catalog");
        expect(catalog).toHaveLength(mode === "owned" ? 1 : 0);
        for (const link of row.lexicalLinks) {
          expect(link.sourceEvidenceId).toBe(literal.evidenceId);
          expect(link.catalogEvidenceId).toBe(mode === "owned" ? catalog[0].evidenceId : null);
          const hypothesis = row.alternatives.find(item => item.hypothesisId === "lex-" + link.lexiconEntryId)!;
          expect(hypothesis.evidenceIds).toEqual(mode === "owned"
            ? [literal.evidenceId, catalog[0].evidenceId] : [literal.evidenceId]);
          expect(hypothesis.quantityHints).toEqual(row.quantityHints);
        }
        if (mode === "owned") {
          expect(catalog[0]).toMatchObject({ value: raw, anchor, verified: false, unit: null, sourceId: null });
          expect(row.alternatives[0].identityHints.variant).toBe("202");
        } else if (mode === "competing") {
          expect(row.alternatives.map(item => item.identityHints.variant)).toEqual([null, null]);
        }
        expect(row.unresolvedReason).toBe("unknown_surface");
        expect(decision.materialObservation).toEqual(row);
        expect(decision.observationIds).toEqual([row.observationId]);
        expect(decision.scalarProof).toEqual({
          profile: "r6-lexical-source-exact", lexicalAtUtc: admitted.now.toISOString(),
          lexiconSnapshotDigest: createHash("sha256").update(JSON.stringify(entries)).digest("hex"),
        });
        expect(prepared.lexicon.load).toHaveBeenCalledTimes(1);
        expect(prepared.lexicon.load).toHaveBeenCalledWith({
          locale: "pt-BR", ownerUserId: account.user.id, revision: revisions.lexicon, now: admitted.now,
        });
        expectLexicalHeld(decision);
        expect(prepared.transport.observedRequests()).toHaveLength(1);
        expect(prepared.transport.observedProvisionalCalls()).toBe(0);
        expect(state.knowledge.readLocal).not.toHaveBeenCalled();
        expect(state.knowledge.readPendingEvidence).not.toHaveBeenCalled();
        expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
        return { status: result.status };
      }, async request => {
        expect((await request({ text: raw }, account.token)).body.result.data.json.status).toBe("prepared");
      });
    }
  );

  it.each(["empty", "wrong", "malformed", "wrong_target", "unavailable", "bare_spoon"] as const)(
    "keeps %s failure distinct and never fabricates a lexical proposal", async mode => {
      const account = await syntheticUser("lexical-" + mode), state = fixture();
      if (mode === "wrong_target") vi.mocked(state.knowledge.readLocal).mockResolvedValue({
        ...riceMatch, variantId: 999, variantName: "Arroz (integral)",
      });
      const raw = mode === "bare_spoon" ? "uma colher de arroz" : lexicalText;
      await withNativeRoute(async grant => {
        const admitted = state.prepare(grant);
        const prepared = lexicalDependencies(admitted, state, [nativeLexicalEntry(admitted)],
          mode === "empty" || mode === "wrong" || mode === "malformed" ? mode : "exact");
        if (mode === "unavailable") prepared.lexicon.load.mockRejectedValue(new Error("synthetic unavailable"));
        const result = await acquireMaterialTurn(admitted.original, account.user.id, prepared.deps);
        expect(result.sourceContext.sources[0].rawText).toBe(raw);
        if (mode === "wrong_target") {
          expect(result.status).toBe("prepared");
          expect(result.decisions).toHaveLength(1);
          const decision = result.decisions[0];
          if (decision.schemaVersion !== 4) throw Error("R6/d4 required");
          expectLexicalHeld(decision);
          expect(state.knowledge.readLocal).toHaveBeenCalledTimes(1);
        } else {
          expect(result.status).toBe(mode === "empty" ? "empty_acquisition" : mode === "wrong" ? "source_conflict" :
            mode === "malformed" ? "provider_unavailable" : mode === "unavailable" ? "source_unavailable" : "quantity_clarification");
          expect(result.decisions).toEqual([]);
          expect(state.knowledge.readLocal).not.toHaveBeenCalled();
        }
        const reached = mode === "empty" || mode === "wrong" || mode === "malformed" || mode === "wrong_target";
        expect(result.observations).toHaveLength(1);
        expect(result.observations[0].schemaVersion).toBe(reached ? 6 : 5);
        if (reached) expect(parseFoodLexicalMaterialObservationBatch(result.observations, result.sourceContext).ok).toBe(true);
        expect(prepared.transport.observedRequests()).toHaveLength(reached ? 1 : 0);
        expect(prepared.transport.observedProvisionalCalls()).toBe(0);
        expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
        return { status: result.status };
      }, async request => {
        expect((await request({ text: raw }, account.token)).status).toBe(200);
      });
    }
  );

  it("rejects foreign or unmarked original authority, a provisional callback and mixed media before downstream access", async () => {
    const account = await syntheticUser("lexical-scope"), state = fixture(), audioState = fixture(), mixedState = fixture();
    const { input: image } = await imageFixture();
    let sequence = 0;
    await withNativeRoute(async grant => {
      const index = sequence++;
      if (index > 0) {
        const target = index === 1 ? audioState : mixedState;
        const admitted = index === 1 ? target.prepareAudio(grant) : target.prepareMixed(grant);
        const prepared = lexicalDependencies(admitted, target, [], "exact", false, lexicalText);
        // Standalone audio is now enabled only with its exact native binding;
        // an unmarked reader cannot gain authority from the same bytes.
        const deps = index === 1 ? {
          ...prepared.deps, sourceReader: { readOriginalTurn: admitted.sourceReader.readOriginalTurn },
        } : prepared.deps;
        await expect(acquireMaterialTurn(admitted.original, account.user.id, deps)).rejects.toThrow();
        expect(prepared.lexicon.load).not.toHaveBeenCalled();
        expect(prepared.transport.observedRequests()).toHaveLength(0);
        expect(prepared.transport.observedAudioRequests()).toHaveLength(0);
        target.noAcquisition();
        return { status: "refused" };
      }
      const admitted = state.prepare(grant);
      const entries = [nativeLexicalEntry(admitted)];
      const foreign = lexicalDependencies(admitted, state, entries);
      await expect(acquireMaterialTurn(admitted.original, account.user.id + 1000, foreign.deps)).rejects.toThrow();
      const wrapped = lexicalDependencies(admitted, state, entries);
      await expect(acquireMaterialTurn(admitted.original, account.user.id, {
        ...wrapped.deps, sourceReader: { readOriginalTurn: (scope: Parameters<AdmittedMaterialTurn["sourceReader"]["readOriginalTurn"]>[0]) => admitted.sourceReader.readOriginalTurn(scope) },
      })).rejects.toThrow();
      const invalidPolicy = lexicalDependencies(admitted, state, entries);
      await expect(Reflect.apply(acquireMaterialTurn, null, [admitted.original, account.user.id,
        { ...invalidPolicy.deps, skipCommercialNutritionSearch: false }])).rejects.toThrow();
      await expect(Reflect.apply(acquireMaterialTurn, null, [admitted.original, account.user.id,
        { ...invalidPolicy.deps, materialContractVersion: null }])).rejects.toThrow();
      const provisional = lexicalDependencies(admitted, state, entries, "exact", true);
      await expect(acquireMaterialTurn(admitted.original, account.user.id, provisional.deps)).rejects.toThrow();
      for (const value of [foreign, wrapped, invalidPolicy, provisional]) {
        expect(value.lexicon.load).not.toHaveBeenCalled();
        expect(value.transport.observedRequests()).toHaveLength(0);
        expect(value.transport.observedProvisionalCalls()).toBe(0);
      }
      state.noAcquisition();
      return { status: "refused" };
    }, async request => {
      expect((await request({ text: lexicalText }, account.token)).body.result.data.json.status).toBe("refused");
      expect((await request({ audio }, account.token)).body.result.data.json.status).toBe("refused");
      expect((await request({ text: lexicalText, image }, account.token)).body.result.data.json.status).toBe("refused");
    });
  });
});

describe("inactive native Web affected-only written clarification evidence", () => {
  // Existing public A-133915 fixture family, not a new reference/cohort.
  const coffee = "Café com 1 colher de chá de açúcar", rice = "150 g de arroz";
  const raw = coffee + ", 100 ml de leite; " + rice;
  const literalAnchor = (sourceRef: string, input: string, literal: string) => {
    const start = input.indexOf(literal);
    if (start < 0) throw Error("missing independent literal");
    return { sourceRef, span: { start, end: start + literal.length }, region: null };
  };

  it.each([
    ["text", 5], ["audio_transcript", 5], ["text", 6], ["audio_transcript", 6],
  ] as const)("retains the R4 affected descriptor through native %s R%s without giving it a material owner", async (modality, version) => {
    const account = await syntheticUser("written-affected-" + modality + "-" + version), state = fixture();
    await withNativeRoute(async grant => {
      const admitted = modality === "text" ? state.prepare(grant) : state.prepareAudio(grant);
      const sourceRef = "acq:" + createHash("sha256").update(JSON.stringify([
        admitted.authenticatedOwnerUserId, admitted.original.operation.traceId,
        admitted.original.audio ? `transcript:${admitted.original.audio.sourceRef}` : "text",
      ])).digest("hex");
      const anchors = [coffee, "100 ml de leite", rice].map(literal => literalAnchor(sourceRef, raw, literal));
      const transport = createMaterialSyntheticTransport({
        selectors: { AI_MEAL_TEXT_PROVIDER: "openai", AI_MEAL_TEXT_MODEL: "gpt-4.1-mini",
          AI_TRANSCRIPTION_PROVIDER: "openai", AI_TRANSCRIPTION_MODEL: "whisper-1" },
        ...(modality === "audio_transcript" ? { transcripts: [raw] } : {}),
        reports: [JSON.stringify({ ...empty, textualOccurrences: anchors.map(({ sourceRef, span }) => ({ sourceRef, span })) })],
      });
      const deps = { sourceReader: admitted.sourceReader, contextReader: admitted.contextReader,
        now: admitted.now, lexicon: state.lexical, knowledge: state.knowledge, syntheticTransport: transport.handle,
        skipCommercialNutritionSearch: true as const };
      const result = version === 6
        ? await acquireMaterialTurn(admitted.original, account.user.id, { ...deps, materialContractVersion: 6 })
        : await acquireMaterialTurn(admitted.original, account.user.id, deps);
      expect(result.envelope.traceId).toBe(admitted.original.operation.traceId);
      expect(result.envelope.ownerUserId).toBe(account.user.id);
      expect(result.sourceContext.sources).toHaveLength(1);
      expect(result.sourceContext.sources[0]).toMatchObject({ sourceRef, rawText: raw, status: "available",
        origin: modality === "text" ? "text" : "transcription" });
      expect(result.status).toBe("quantity_clarification");
      expect(result.acquisition).toEqual(version === 6 ? { capability: null, attempted: false } :
        { capability: "MEAL_TEXT", attempted: true });
      expect(result.observations).toHaveLength(3);
      expect(result.observations.map(row => row.surfaceSpan)).toEqual(anchors);
      expect(result.observations.every(row => row.schemaVersion === 5)).toBe(true);
      const [coffeeRow, affected, sibling] = result.observations;
      expect(coffeeRow.identityHints.foodName).toBe("cafe");
      expect(coffeeRow.materialClaims).toHaveLength(1);
      expect(coffeeRow.materialClaims[0]).toMatchObject({
        kind: "ingredient", binding: { status: "bound", ownerObservationId: coffeeRow.observationId },
        ingredient: { name: "açúcar" }, amount: { value: 1, unit: "colher de chá" },
      });
      expect(affected).toMatchObject({ rawInput: raw, unresolvedReason: "unknown_surface",
        identityHints: { foodName: null }, quantityHints: { value: null, unit: null },
        materialClaims: [], evidence: [], clarificationEvidence: null, sourceScopes: [anchors[1]] });
      expect(sibling).toMatchObject({ identityHints: { foodName: "arroz" }, quantityHints: { value: 150, unit: "g" },
        materialClaims: [] });
      expect(new Set(result.observations.map(row => row.observationId))).toHaveProperty("size", 3);
      expect(result.writtenAffectedClarifications).toEqual([{
        observationId: affected.observationId, surfaceSpan: anchors[1],
        writtenMeasureForClarification: {
          measure: { literal: "100 ml", value: 100, unit: "ml", anchor: literalAnchor(sourceRef, raw, "100 ml") },
          writtenNominal: { literal: "leite", anchor: literalAnchor(sourceRef, raw, "leite") },
        },
      }]);
      // Additional lineage check against the actual R4 producer using this
      // exact source, user, revision and clock. The literals above are the oracle.
      const original = await diagnoseFoodMaterialClarificationEvidence({ rawText: raw, sourceRef, modality,
        ownerUserId: account.user.id, lexiconRevision: revisions.lexicon, now: admitted.now }, { load: async () => [] });
      if (original.ok || original.reason !== "unproven-material") throw Error("expected canonical affected descriptor");
      const originalAffected = original.affected.find(item => item.observationId === affected.observationId);
      expect(originalAffected).toEqual(result.writtenAffectedClarifications![0]);
      expect(originalAffected?.pendingObservation).toBeUndefined();
      expect(original.observations.map(row => row.observationId)).toEqual([coffeeRow.observationId, sibling.observationId]);
      expect(parseFoodMultisourceMaterialObservationBatch(result.observations, result.sourceContext).ok).toBe(true);
      expect(result.decisions).toEqual([]);
      expect(state.lexical.load).toHaveBeenCalledTimes(1);
      expect(state.knowledge.readLocal).not.toHaveBeenCalled();
      expect(state.knowledge.readPendingEvidence).not.toHaveBeenCalled();
      expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
      expect(transport.observedRequests()).toHaveLength(version === 6 ? 0 : 1);
      expect(transport.observedAudioRequests()).toHaveLength(modality === "text" ? 0 : 1);
      expect(transport.observedProvisionalCalls()).toBe(0);
      // No raw diagnostic object is returned by even the test's HTTP handler.
      return { status: result.status };
    }, async request => {
      const response = await request(modality === "text" ? { text: raw } : { audio }, account.token);
      expect(response.status).toBe(200);
      expect(response.body.result.data.json).toEqual({ status: "quantity_clarification" });
    });
  });

  it.each(["unsupported-nominal", "imprecise", "unit-conflict", "increment"] as const)(
    "does not manufacture the affected-only descriptor for %s", async mode => {
      const account = await syntheticUser("written-affected-" + mode), state = fixture();
      const input = mode === "unsupported-nominal" ? coffee + ", 100 ml de inventadomo; " + rice :
        mode === "imprecise" ? coffee + ", 15,500000000000000001 g de jaca; " + rice :
        mode === "increment" ? coffee + " e 100 ml de leite com mais um pouco" : raw;
      await withNativeRoute(async grant => {
        const admitted = state.prepare(grant);
        const entries = mode === "unit-conflict" ? [nativeLexicalEntry(admitted, {
          term: "ml", normalizedTerm: "ml", kind: "unit_term", targetRef: "g",
        })] : [];
        const prepared = lexicalDependencies(admitted, state, entries, "empty");
        const result = await acquireMaterialTurn(admitted.original, account.user.id, prepared.deps);
        expect(result.sourceContext.sources[0].rawText).toBe(input);
        expect(result).not.toHaveProperty("writtenAffectedClarifications");
        expect(result.decisions).toEqual([]);
        expect(state.knowledge.readLocal).not.toHaveBeenCalled();
        expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
        expect(prepared.transport.observedProvisionalCalls()).toBe(0);
        if (mode === "increment") {
          // An existing fully typed pending increment is a different R4
          // representation. Retain that row, never duplicate it as an affected-only descriptor.
          const pending = result.observations.find(row => row.clarificationEvidence !== null);
          expect(pending?.clarificationEvidence).toMatchObject({
            measure: { literal: "100 ml", value: 100, unit: "ml" },
            writtenNominal: { literal: "leite" },
          });
          expect(pending?.identityHints.foodName).toBeNull();
          expect(pending?.quantityHints.value).toBeNull();
          expect(pending?.materialClaims[0]).toMatchObject({ kind: "increment",
            binding: { status: "unresolved", reason: "owner_unknown" }, unresolvedAmount: null });
        }
        return { status: result.status };
      }, async request => {
        const response = await request({ text: input }, account.token);
        expect(response.status).toBe(200);
      });
    }
  );
});

describe("inactive native Web inline audio through authenticated boundary and R6", () => {
  it("proves the same lexical term and physical measure through native transcription and written text", async () => {
    const account = await syntheticUser("lexical-audio-positive"), state = fixture(), textState = fixture(), legacy = fixture();
    for (const current of [state, textState, legacy]) vi.mocked(current.knowledge.readLocal).mockResolvedValue(riceMatch);
    let sequence = 0;
    const outcomes: { variantId: number | null; grams: number | null; calories: number | undefined }[] = [];
    await withNativeRoute(async grant => {
      const index = sequence++;
      const current = index === 0 ? state : index === 1 ? textState : legacy;
      const admitted = index === 1 ? current.prepare(grant) : current.prepareAudio(grant);
      const entries = [nativeLexicalEntry(admitted)];
      const prepared = lexicalDependencies(admitted, current, entries, "exact", false, index === 1 ? undefined : lexicalText);
      const originalSha256 = digestOriginalMaterialTurn(admitted.original);
      if (current === legacy) {
        const { materialContractVersion: _profile, ...r5Deps } = prepared.deps;
        const result = await acquireMaterialTurn(admitted.original, account.user.id, r5Deps);
        expect(result.status).toBe("invalid_acquisition");
        expect(result.observations).toHaveLength(1);
        expect(result.observations[0].schemaVersion).toBe(5);
        expect(result.observations[0].evidence.some(item => item.origin === "catalog")).toBe(true);
        expect(result.decisions).toEqual([]);
        expect(prepared.transport.observedAudioRequests()).toHaveLength(1);
        expect(prepared.transport.observedRequests()).toHaveLength(1);
        expect(current.knowledge.readLocal).not.toHaveBeenCalled();
        return { status: result.status };
      }
      const result = await acquireMaterialTurn(admitted.original, account.user.id, prepared.deps);
      const origin = index === 1 ? "text" : "transcription";
      expect(result.status).toBe("prepared");
      expect(result.acquisition).toEqual({ capability: "MEAL_TEXT", attempted: true });
      expect(result.envelope.ownerUserId).toBe(account.user.id);
      expect(result.envelope.traceId).toBe(admitted.original.operation.traceId);
      expect(result.sourceContext.sources).toHaveLength(1);
      const source = result.sourceContext.sources[0];
      expect(source).toMatchObject({ origin, rawText: lexicalText, status: "available" });
      expect(source).not.toHaveProperty("transcriptionConfidence");
      expect(result.observations).toHaveLength(1);
      expect(result.decisions).toHaveLength(1);
      const row = result.observations[0], decision = result.decisions[0];
      if (row.schemaVersion !== 6 || decision.schemaVersion !== 4) throw Error("R6/d4 required");
      expect(parseFoodLexicalMaterialObservationBatch(result.observations, result.sourceContext).ok).toBe(true);
      expect(row).toMatchObject({ rawInput: lexicalText, modality: index === 1 ? "text" : "audio_transcript",
        identityHints: { foodName: "arroz" }, quantityHints: { value: 5, unit: "g" } });
      expect(row.lexicalLinks).toHaveLength(1);
      expect(row.lexicalLinks[0].lexiconEntryId).toBe(entries[0].id);
      expect(row.evidence.find(item => item.evidenceId === row.lexicalLinks[0].sourceEvidenceId)).toMatchObject({
        origin, value: "meu arroz", confidence: null,
        anchor: { sourceRef: source.sourceRef, span: { start: 7, end: 16 } },
      });
      expect(row.evidence.find(item => item.field === "quantity.value")).toMatchObject({
        origin, value: 5, unit: "g", confidence: null,
        anchor: { sourceRef: source.sourceRef, span: { start: 0, end: 3 } },
      });
      expect(row.evidence.find(item => item.evidenceId === row.lexicalLinks[0].catalogEvidenceId)).toMatchObject({
        origin: "catalog", verified: false, sourceId: null,
      });
      expect(decision.materialObservation).toEqual(row);
      expect(decision.scalarProof).toEqual({ profile: "r6-lexical-source-exact", lexicalAtUtc: admitted.now.toISOString(),
        lexiconSnapshotDigest: createHash("sha256").update(JSON.stringify(entries)).digest("hex") });
      expect(decision).toMatchObject({ materialState: "independent", status: "resolved",
        identity: { variantId: riceMatch.variantId }, quantity: { grams: 5 }, nutrition: { consumed: { calories: 5 } } });
      outcomes.push({ variantId: decision.identity.variantId, grams: decision.quantity.grams,
        calories: decision.nutrition.consumed?.calories });
      expect(prepared.lexicon.load).toHaveBeenCalledTimes(1);
      expect(prepared.lexicon.load).toHaveBeenCalledWith({
        locale: "pt-BR", ownerUserId: account.user.id, revision: revisions.lexicon, now: admitted.now,
      });
      expect(current.knowledge.readLocal).toHaveBeenCalledTimes(1);
      expect(current.knowledge.readLocal).toHaveBeenCalledWith(expect.objectContaining({
        userId: account.user.id, normalizedName: "arroz", now: admitted.now,
      }));
      expect(current.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
      expect(current.knowledge.readPendingEvidence).not.toHaveBeenCalled();
      expect(prepared.transport.observedProvisionalCalls()).toBe(0);
      expect(prepared.transport.observedRequests()).toHaveLength(1);
      if (index === 0) {
        expect(result.transcription).toEqual({ originalSha256, bytesSha256: audioDigest, mimeType: audio.mimeType,
          sourceRef: source.sourceRef, attempted: true, status: "transcribed",
          transcriptSha256: createHash("sha256").update(lexicalText).digest("hex") });
        expect(prepared.transport.observedAudioRequests()).toEqual([{ provider: "openai", model: "whisper-1",
          mimeType: audio.mimeType, size: wav.length, sha256: audioDigest }]);
        const request = prepared.transport.observedRequests()[0].request;
        const content = (request.input as { content: { type: string; text: string }[] }[])[0].content;
        expect(JSON.parse(content[0].text).sources).toEqual([{ sourceRef: source.sourceRef, origin,
          status: "available", rawText: lexicalText }]);
        expect(content[0].text).not.toContain(audio.base64);
        const replay = lexicalDependencies(admitted, current, entries, "exact", false, lexicalText);
        await expect(acquireMaterialTurn(admitted.original, account.user.id, replay.deps)).rejects.toThrow();
        expect(replay.lexicon.load).not.toHaveBeenCalled();
        expect(replay.transport.observedAudioRequests()).toHaveLength(0);
        expect(replay.transport.observedRequests()).toHaveLength(0);
        expect(current.knowledge.readLocal).toHaveBeenCalledTimes(1);
      } else {
        expect(result).not.toHaveProperty("transcription");
        expect(prepared.transport.observedAudioRequests()).toHaveLength(0);
      }
      return { status: result.status };
    }, async request => {
      for (const [input, expected] of [[{ audio }, "prepared"], [{ text: lexicalText }, "prepared"],
        [{ audio }, "invalid_acquisition"]] as const) {
        const response = await request(input, account.token);
        expect(response.status).toBe(200);
        expect(response.body.result.data.json.status).toBe(expected);
      }
    });
    // Independent reference for this synthetic literal; no recognition claim.
    expect(outcomes).toEqual([{ variantId: 202, grams: 5, calories: 5 }, { variantId: 202, grams: 5, calories: 5 }]);
  });

  it.each(["empty", "disabled", "foreign", "expired", "revoked", "competing"] as const)(
    "conserves %s audio disposition without an unsupported lexical proposal", async mode => {
      const account = await syntheticUser("lexical-audio-" + mode), state = fixture();
      await withNativeRoute(async grant => {
        const admitted = state.prepareAudio(grant);
        const own = nativeLexicalEntry(admitted);
        const entries: GovernedLexiconEntry[] = mode === "foreign" ? [{ ...own, userId: account.user.id + 1000 }] :
          mode === "expired" ? [{ ...own, validTo: new Date(admitted.now.getTime() - 1) }] :
          mode === "revoked" ? [{ ...own, status: "revoked" }] :
          mode === "competing" ? [own, { ...own, id: own.id + 1, targetRef: "feijão" }] : [own];
        const prepared = lexicalDependencies(admitted, state, entries, "exact", false,
          mode === "empty" ? "" : lexicalText, mode !== "disabled");
        const result = await acquireMaterialTurn(admitted.original, account.user.id, prepared.deps);
        expect(result.sourceContext.sources).toHaveLength(1);
        expect(result.observations).toHaveLength(1);
        if (mode === "empty" || mode === "disabled") {
          expect(result.status).toBe("source_unavailable");
          expect(result.transcription).toMatchObject({ status: "unavailable", attempted: mode === "empty", transcriptSha256: null });
          expect(result.sourceContext.sources[0]).toMatchObject({ origin: "transcription", status: "unavailable", rawText: null });
          expect(result.observations[0].schemaVersion).toBe(5);
          expect(result.observations[0].identityHints.foodName).toBeNull();
          expect(result.decisions).toEqual([]);
          expect(result.acquisition).toEqual({ capability: null, attempted: false });
          expect(prepared.lexicon.load).not.toHaveBeenCalled();
          expect(prepared.transport.observedRequests()).toHaveLength(0);
        } else {
          expect(result.status).toBe("prepared");
          expect(result.transcription?.status).toBe("transcribed");
          expect(result.sourceContext.sources[0]).toMatchObject({ origin: "transcription", status: "available", rawText: lexicalText });
          expect(result.observations[0].rawInput).toBe(lexicalText);
          expect(result.decisions).toHaveLength(1);
          const row = result.observations[0], decision = result.decisions[0];
          if (row.schemaVersion !== 6 || decision.schemaVersion !== 4) throw Error("R6/d4 required");
          expect(parseFoodLexicalMaterialObservationBatch(result.observations, result.sourceContext).ok).toBe(true);
          expect(decision.materialObservation).toEqual(row);
          expectLexicalHeld(decision);
          if (mode === "competing") {
            expect(row.alternatives).toHaveLength(2);
            expect(row.alternatives.every(item => item.evidenceIds.length > 0)).toBe(true);
          } else expect(row.lexicalLinks).toEqual([]);
          expect(prepared.transport.observedRequests()).toHaveLength(1);
        }
        expect(prepared.transport.observedAudioRequests()).toHaveLength(mode === "disabled" ? 0 : 1);
        expect(prepared.transport.observedProvisionalCalls()).toBe(0);
        expect(state.knowledge.readLocal).not.toHaveBeenCalled();
        expect(state.knowledge.readPendingEvidence).not.toHaveBeenCalled();
        expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
        return { status: result.status };
      }, async request => {
        const response = await request({ audio }, account.token);
        expect(response.status).toBe(200);
        expect(response.body.result.data.json.status).toBe(mode === "empty" || mode === "disabled" ? "source_unavailable" : "prepared");
      });
    }
  );

  it.each(["bytes", "caller-transcript", "other-owner", "callback"] as const)(
    "rejects %s audio authority before any downstream access", async mode => {
      const account = await syntheticUser("lexical-audio-bind-" + mode), state = fixture();
      await withNativeRoute(async grant => {
        const admitted = state.prepareAudio(grant);
        const original = structuredClone(admitted.original);
        if (!original.audio?.inline) throw Error("missing original audio");
        if (mode === "bytes") original.audio.inline.base64 = Buffer.from("other bytes").toString("base64");
        if (mode === "caller-transcript") original.audio.transcript = lexicalText;
        const prepared = lexicalDependencies(admitted, state, [nativeLexicalEntry(admitted)],
          "exact", mode === "callback", lexicalText);
        await expect(acquireMaterialTurn(original, mode === "other-owner" ? account.user.id + 1000 : account.user.id,
          prepared.deps)).rejects.toThrow();
        expect(prepared.lexicon.load).not.toHaveBeenCalled();
        expect(prepared.transport.observedAudioRequests()).toHaveLength(0);
        expect(prepared.transport.observedRequests()).toHaveLength(0);
        expect(prepared.transport.observedProvisionalCalls()).toBe(0);
        state.noAcquisition();
        return { status: "refused" };
      }, async request => {
        const response = await request({ audio }, account.token);
        expect(response.status).toBe(200);
        expect(response.body.result.data.json.status).toBe("refused");
      });
    }
  );
});

describe("H05: causal commercial lookup suppression through native Web R5", () => {
  it.each(["text", "audio_transcript"] as const)("preserves the historical literal and controls the governed lookup in %s", async modality => {
    // H05-PUBLICA-INDEPENDENTE-01: independent public historical input and
    // UTF-16 half-open spans fixed before execution, without candidate results.
    const historical = "20 g queijo MarcaF34 Natural";
    const expectedSpans = [[5, 11], [12, 20], [21, 28]] as const;
    expect([historical.slice(0, 2), historical.slice(3, 4),
      ...expectedSpans.map(([start, end]) => historical.slice(start, end))])
      .toEqual(["20", "g", "queijo", "MarcaF34", "Natural"]);
    const account = await syntheticUser("h05-" + modality);
    const cases = [true, false].map(skip => ({ skip, state: fixture() }));
    const lookupRequests: Array<Parameters<FoodKnowledgeStore["readLocal"]>[0]> = [];
    let turnIndex = 0;
    await withNativeRoute(async grant => {
      const selected = cases[turnIndex++];
      expect(selected).toBeDefined();
      const { skip, state } = selected;
      const scope = getCurrentAiUsageScope();
      expect(scope?.userId).toBe(account.user.id);
      vi.mocked(state.knowledge.readLocal).mockResolvedValue({ kind: "miss", reason: "not_found" });
      vi.mocked(state.knowledge.readPendingEvidence).mockResolvedValue(null);
      const fromAudio = modality === "audio_transcript";
      const admitted = fromAudio ? state.prepareAudio(grant) : state.prepare(grant);
      expect(admitted.authenticatedOwnerUserId).toBe(account.user.id);
      if (fromAudio) {
        expect(admitted.original.audio).toMatchObject({ transcript: null, inline: audio });
        expect(admitted.original.text).toBeUndefined();
      } else {
        expect(admitted.original.text).toBe(historical);
        expect(admitted.original.audio).toBeUndefined();
      }
      const originalSha256 = digestOriginalMaterialTurn(admitted.original);
      const dependencies = state.dependencies(admitted, "exact", fromAudio ? historical : undefined,
        true, true, historical);
      const result = await acquireMaterialTurn(admitted.original, account.user.id,
        { ...dependencies, skipCommercialNutritionSearch: skip });
      expect(getCurrentAiUsageScope()).toBe(scope);
      expect(result.status).toBe("prepared");
      expect(result.acquisition).toEqual({ capability: "MEAL_TEXT", attempted: true });
      expect(result.sourceContext.sources).toHaveLength(1);
      const source = result.sourceContext.sources[0];
      expect(source).toMatchObject({ origin: fromAudio ? "transcription" : "text",
        rawText: historical, status: "available" });
      if (fromAudio) expect(result.transcription).toEqual({
        originalSha256, bytesSha256: audioDigest, mimeType: "audio/wav", sourceRef: source.sourceRef,
        attempted: true, status: "transcribed",
        transcriptSha256: createHash("sha256").update(historical).digest("hex"),
      });
      else expect(result.transcription).toBeUndefined();
      expect(result.observations).toHaveLength(1);
      const row = result.observations[0];
      expect(row).toMatchObject({ modality, rawInput: historical,
        quantityHints: { value: 20, unit: "g" },
        surfaceSpan: { sourceRef: source.sourceRef, span: { start: 0, end: 28 }, region: null } });
      expect(row.evidence.filter(e => e.field === "quantity.value")).toEqual([
        expect.objectContaining({ value: 20, unit: "g", anchor: { sourceRef: source.sourceRef,
          span: { start: 0, end: 4 }, region: null } }),
      ]);
      // The literal may remain one nominal designation. Do not require the
      // invented assignment of brand/variant or a governed identity.
      // Independent designation is not a canonical identity: bind the value
      // as well as the anchor, so retaining a span while truncating its
      // qualifiers cannot satisfy this oracle.
      expect(row.identityHints.foodName).toBe("queijo marcaf34 natural");
      expect(row.evidence.filter(e => e.field === "identity.foodName")).toEqual([
        expect.objectContaining({ value: "queijo MarcaF34 Natural", unit: null,
          anchor: { sourceRef: source.sourceRef, span: { start: 5, end: 28 }, region: null } }),
      ]);
      const identitySpans = row.evidence.filter(e => e.field.startsWith("identity.") &&
        e.anchor.sourceRef === source.sourceRef && e.anchor.span !== null).map(e => e.anchor.span!);
      for (const [start, end] of expectedSpans) {
        expect(identitySpans.some(span => span.start <= start && span.end >= end)).toBe(true);
      }
      expect(result.decisions).toHaveLength(1);
      expect(result.decisions[0]).toMatchObject({
        materialState: "independent", scalarProof: { profile: "r4-source-exact" },
        identity: { foodEntityId: null, variantId: null, canonicalName: null },
        quantity: { grams: 20 }, nutrition: { consumed: null },
      });
      expect(state.knowledge.readLocal).toHaveBeenCalledTimes(1);
      expect(state.knowledge.readPendingEvidence).toHaveBeenCalledTimes(1);
      const lookup = vi.mocked(state.knowledge.readLocal).mock.calls[0][0];
      // normalizeFoodName's public contract lowercases this literal, retaining
      // all three tokens. Do not derive the reference from the observed row.
      expect(lookup).toMatchObject({ userId: account.user.id,
        normalizedName: "queijo marcaf34 natural" });
      expect(vi.mocked(state.knowledge.readPendingEvidence).mock.calls[0][0]).toEqual(lookup);
      lookupRequests.push(lookup);
      expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
      const transport = state.transports[0];
      expect(transport.observedRequests()).toHaveLength(1);
      expect(transport.observedAudioRequests()).toHaveLength(fromAudio ? 1 : 0);
      expect(transport.observedProvisionalCalls()).toBe(skip ? 0 : 1);
      return { status: result.status };
    }, async request => {
      for (const _selected of cases) {
        const response = await request(modality === "audio_transcript" ?
          { source: "web", audio } : { source: "web", text: historical }, account.token);
        expect(response.status).toBe(200);
        expect(response.body.result.data.json.status).toBe("prepared");
      }
    });
    expect(turnIndex).toBe(2);
    expect(lookupRequests).toHaveLength(2);
    // Both control turns are genuine fresh grants. Their clock may advance,
    // but the factual lookup scope/inputs must not change with suppression.
    const { now: _firstClock, ...suppressed } = lookupRequests[0];
    const { now: _secondClock, ...enabled } = lookupRequests[1];
    expect(enabled).toEqual(suppressed);
  });
});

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


// A small, locally drawn public icon, decoded through the real image
// codec. The external visual report is a fixture, not recognition accuracy.
async function syntheticPng() {
  const icon = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="white"/><path d="M32 14 C18 14 23 28 13 38 C3 59 61 59 51 38 C41 28 46 14 32 14" fill="green"/><path d="M32 15 L38 6" stroke="brown" stroke-width="3"/></svg>');
  return sharp(icon).png().toBuffer();
}
// Construct actual two-frame public image containers, with independently
// authored pixel frames and valid chunk CRCs; the real codec reads them.
function fixturePngChunk(type: string, data: Buffer) {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  let crc = 0xffffffff;
  for (const byte of body) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  const length = Buffer.alloc(4), checksum = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([length, body, checksum]);
}
function fixturePngChunks(png: Buffer) {
  const chunks: Array<{ type: string; data: Buffer }> = [];
  for (let offset = 8; offset < png.length;) {
    const n = png.readUInt32BE(offset);
    chunks.push({ type: png.toString("ascii", offset + 4, offset + 8), data: png.subarray(offset + 8, offset + 8 + n) });
    offset += 12 + n;
  }
  return chunks;
}
async function syntheticApng() {
  const makeFrame = (background: string) => sharp({ create: { width: 2, height: 2, channels: 3, background } }).png().toBuffer();
  const a = await makeFrame("black"), b = await makeFrame("white");
  const first = fixturePngChunks(a), second = fixturePngChunks(b);
  const control = Buffer.alloc(8); control.writeUInt32BE(2);
  const frameControl = (sequence: number) => {
    const bytes = Buffer.alloc(26);
    bytes.writeUInt32BE(sequence); bytes.writeUInt32BE(2, 4); bytes.writeUInt32BE(2, 8);
    bytes.writeUInt16BE(1, 20); bytes.writeUInt16BE(10, 22);
    return fixturePngChunk("fcTL", bytes);
  };
  const seq = Buffer.alloc(4); seq.writeUInt32BE(2);
  return Buffer.concat([a.subarray(0, 8),
    fixturePngChunk("IHDR", first[0].data), fixturePngChunk("acTL", control), frameControl(0),
    ...first.filter(item => item.type === "IDAT").map(item => fixturePngChunk("IDAT", item.data)),
    frameControl(1), fixturePngChunk("fdAT", Buffer.concat([seq, ...second.filter(item => item.type === "IDAT").map(item => item.data)])),
    fixturePngChunk("IEND", Buffer.alloc(0))]);
}
async function syntheticAnimatedWebp() {
  // GIF89a, 1x1 global black/white palette, two distinct one-pixel frames.
  const gif = Buffer.from([71,73,70,56,57,97,1,0,1,0,128,0,0,0,0,0,255,255,255,
    33,249,4,0,10,0,0,0,44,0,0,0,0,1,0,1,0,0,2,2,68,1,0,
    33,249,4,0,10,0,0,0,44,0,0,0,0,1,0,1,0,0,2,2,76,1,0,59]);
  expect((await sharp(gif, { animated: true }).metadata()).pages).toBe(2);
  const webp = await sharp(gif, { animated: true }).webp({ lossless: true }).toBuffer();
  expect((await sharp(webp, { animated: true }).metadata()).pages).toBe(2);
  return webp;
}
async function syntheticCorruptPixelPng() {
  const valid = await syntheticPng(), chunks = fixturePngChunks(valid);
  // Structurally valid PNG envelope/CRC, invalid compressed pixel stream.
  const corrupted = Buffer.concat([valid.subarray(0, 8),
    fixturePngChunk("IHDR", chunks[0].data),
    fixturePngChunk("IDAT", Buffer.from([0])),
    fixturePngChunk("IEND", Buffer.alloc(0))]);
  expect(await sharp(corrupted).metadata()).toMatchObject({ format: "png" });
  expect((await normalizeImageForAnalysis(corrupted, "image/png")).normalized).toBe(false);
  return corrupted;
}
const imageRegion = { x: 0.1, y: 0.1, width: 0.8, height: 0.8 };
async function imageFixture() {
  const bytes = await syntheticPng();
  return { bytes, input: { base64: bytes.toString("base64"), mimeType: "image/png", fileName: "synthetic.png" } };
}
describe("inactive native Web image-only acquisition, actual H03 extraction boundary", () => {
  it.each([false, true])("valid authenticated PNG reaches MEAL_VISION once; report visual=%s", async visual => {
    const account = await syntheticUser("image-report-" + visual), state = fixture();
    const { bytes, input } = await imageFixture();
    if (visual) input.base64 = "data:image/png;base64," + input.base64;
    const report = visual ? { ...empty, visualObservations: [{ name: "pera", region: imageRegion, count: null }] } : empty;
    await withNativeRoute(async grant => {
      const admitted = state.prepareImage(grant);
      expect(admitted.original.image?.inline).toEqual(input);
      expect(admitted.original.image?.analysisDataUrl).toBeUndefined();
      const result = await acquireMaterialTurn(admitted.original, account.user.id, state.imageDependencies(admitted, report));
      expect(result.acquisition).toEqual({ capability: "MEAL_VISION", attempted: true });
      expect(result.imagePreparation).toMatchObject({ status: "normalized",
        originalSha256: digestOriginalMaterialTurn(admitted.original),
        bytesSha256: createHash("sha256").update(bytes).digest("hex"), mimeType: input.mimeType });
      expect(result.transcription).toBeUndefined();
      const source = result.sourceContext.sources[0];
      expect(result.sourceContext.sources).toHaveLength(1);
      expect(source).toMatchObject({ origin: "vision", rawText: null, status: visual ? "available" : "unavailable" });
      expect(result.imagePreparation?.sourceRef).toBe(source.sourceRef);
      expect(result.observations).toHaveLength(1);
      const row = result.observations[0];
      expect(row.surfaceSpan).toEqual({ sourceRef: source.sourceRef, span: null, region: visual ? imageRegion : null });
      expect(row.quantityHints.value).toBeNull();
      expect(row.materialClaims).toEqual([]);
      expect(parseFoodMultisourceMaterialObservationBatch(result.observations, result.sourceContext).ok).toBe(true);
      if (visual) {
        expect(result.status).toBe("prepared");
        expect(row.identityHints.foodName).toBe("pera");
        expect(row.evidence).toHaveLength(1);
        expect(row.evidence[0]).toMatchObject({ field: "identity.foodName", value: "pera",
          origin: "vision", verified: false, sourceId: null, anchor: row.surfaceSpan });
        expect(result.decisions).toHaveLength(1);
        expect(result.decisions[0]).toMatchObject({ materialState: "held", observationIds: [row.observationId],
          nutrition: { consumed: null }, quantity: { grams: null } });
      } else {
        expect(result.status).toBe("empty_acquisition");
        expect(row.identityHints.foodName).toBeNull();
        expect(result.decisions).toEqual([]);
      }
      const calls = state.transports[0].observedRequests();
      expect(calls).toHaveLength(1);
      const content = (calls[0].request.input as { content: { type: string; image_url?: string; text?: string }[] }[])[0].content;
      const images = content.filter(part => part.type === "input_image");
      expect(images).toHaveLength(1);
      const url = images[0].image_url;
      expect(url?.startsWith("data:image/png;base64,")).toBe(true);
      const normalized = Buffer.from(url!.slice("data:image/png;base64,".length), "base64");
      expect(result.imagePreparation?.normalizedSha256).toBe(createHash("sha256").update(normalized).digest("hex"));
      expect(await sharp(normalized).metadata()).toMatchObject({ width: 64, height: 64, format: "png" });
      expect(content[0].text).not.toContain(input.base64);
      await expect(acquireMaterialTurn(admitted.original, account.user.id, state.imageDependencies(admitted, report))).rejects.toThrow();
      return { status: result.status };
    }, async request => {
      const response = await request({ image: input }, account.token);
      expect(response.status).toBe(200);
      expect(response.body.result.data.json.status).toBe(visual ? "prepared" : "empty_acquisition");
    });
    expect(state.transports.flatMap(value => value.observedRequests())).toHaveLength(1);
    expect(state.transports.flatMap(value => value.observedAudioRequests())).toHaveLength(0);
    expect(state.transports[0].observedProvisionalCalls()).toBe(0);
    expect(state.knowledge.readLocal).not.toHaveBeenCalled();
    expect(state.knowledge.readPendingEvidence).not.toHaveBeenCalled();
    expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
  });

  it.each([
    { mode: "lower", metric: "0,25 kg", unit: "kg", value: 0.25, accepted: true },
    { mode: "upper", metric: "0,25 KG", unit: "kg", value: 0.25, accepted: true },
    { mode: "mixed", metric: "125 mL", unit: "ml", value: 125, accepted: true },
    { mode: "truncated-unit", metric: "0,25 KG", unit: "kg", value: 0.25, accepted: false },
    { mode: "extended-unit", metric: "0,25 KG", unit: "kg", value: 0.25, accepted: false },
    { mode: "other-suffix", metric: "0,25 KG", unit: "kg", value: 0.25, accepted: false },
    { mode: "truncated-measure", metric: "0,25 KG", unit: "kg", value: 0.25, accepted: false },
    { mode: "missing-measure", metric: "0,25 KG", unit: "kg", value: 0.25, accepted: false },
    { mode: "missing-unit", metric: "0,25 KG", unit: "kg", value: 0.25, accepted: false },
    { mode: "ambiguous-decimal", metric: "1,234 KG", unit: "kg", value: 0, accepted: false },
    { mode: "outside-block", metric: "0,25 KG", unit: "kg", value: 0.25, accepted: false },
    { mode: "foreign-text", metric: "0,25 KG", unit: "kg", value: 0.25, accepted: false },
  ])("preserves the exact OCR package metric without consumption: $mode", async ({ mode, metric, unit, value, accepted }) => {
    const account = await syntheticUser("ocr-package-" + mode), state = fixture();
    const { input, bytes } = await imageFixture();
    // Actual authenticated image normalization and MEAL_VISION executor,
    // with synthetic reported OCR at the existing external boundary. This
    // is not an assertion that the fixture pixels contain this text.
    const prefix = mode === "other-suffix" ? "cevada KG " : "cevada ";
    const rawText = prefix + metric;
    const measureSpan = { start: prefix.length, end: rawText.length };
    const unitSpan = { start: rawText.length - unit.length, end: rawText.length };
    const reportedMeasureSpan = mode === "missing-measure" ? null :
      mode === "truncated-measure" ? { ...measureSpan, end: measureSpan.end - 1 } : measureSpan;
    const reportedUnitSpan = mode === "missing-unit" ? null :
      mode === "truncated-unit" ? { ...unitSpan, start: unitSpan.start + 1 } :
      mode === "extended-unit" ? { ...unitSpan, start: unitSpan.start - 1 } :
      mode === "other-suffix" ? { start: prefix.indexOf("KG"), end: prefix.indexOf("KG") + 2 } :
      mode === "outside-block" ? { start: rawText.length, end: rawText.length + unit.length } : unitSpan;
    const report = { ...empty,
      textualOccurrences: mode === "foreign-text" ? [{ sourceRef: "foreign-source", span: { start: 0, end: 1 } }] : [],
      ocrBlocks: [{ rawText, region: imageRegion, identitySpan: { start: 0, end: 6 },
        packageMeasureSpan: reportedMeasureSpan, packageUnitSpan: reportedUnitSpan }],
    };
    const expectedStatus = accepted ? "prepared" : mode === "foreign-text" ? "source_conflict" : "invalid_acquisition";
    await withNativeRoute(async grant => {
      const admitted = state.prepareImage(grant);
      const result = await acquireMaterialTurn(admitted.original, account.user.id, state.imageDependencies(admitted, report));
      expect(result.status).toBe(expectedStatus);
      expect(result.acquisition).toEqual({ capability: "MEAL_VISION", attempted: true });
      expect(result.imagePreparation).toMatchObject({
        status: "normalized", originalSha256: digestOriginalMaterialTurn(admitted.original),
        bytesSha256: createHash("sha256").update(bytes).digest("hex"),
      });
      expect(result.observations).toHaveLength(1);
      expect(parseFoodMultisourceMaterialObservationBatch(result.observations, result.sourceContext).ok).toBe(true);
      const row = result.observations[0];
      expect(row.materialClaims).toEqual([]);
      expect(row.quantityHints.value).toBeNull();
      expect(row.quantityHints.unit).toBeNull();
      if (accepted) {
        const ocr = result.sourceContext.sources.find(source => source.origin === "ocr");
        const vision = result.sourceContext.sources.find(source => source.origin === "vision");
        expect(result.sourceContext.sources).toHaveLength(2);
        expect(ocr).toMatchObject({ origin: "ocr", status: "available", rawText, region: imageRegion,
          mediaSourceRef: vision?.sourceRef });
        expect(row.rawInput).toBe(rawText);
        expect(row.surfaceSpan).toEqual({ sourceRef: ocr?.sourceRef, region: imageRegion,
          span: { start: 0, end: rawText.length } });
        expect(row.identityHints.foodName).toBe("cevada");
        expect(row.quantityHints).toMatchObject({ visiblePackageQuantity: value, visiblePackageUnit: unit });
        const quantityEvidence = row.evidence.filter(item => item.field === "quantity.visiblePackageQuantity");
        const unitEvidence = row.evidence.filter(item => item.field === "quantity.visiblePackageUnit");
        expect(quantityEvidence).toHaveLength(1);
        expect(unitEvidence).toHaveLength(1);
        expect(quantityEvidence[0]).toMatchObject({ value, unit, origin: "ocr", verified: false, sourceId: null,
          anchor: { sourceRef: ocr?.sourceRef, span: measureSpan, region: imageRegion } });
        expect(unitEvidence[0]).toMatchObject({ value: unit, unit: null, origin: "ocr", verified: false, sourceId: null,
          anchor: { sourceRef: ocr?.sourceRef, span: unitSpan, region: imageRegion } });
        expect(row.rawInput?.slice(unitSpan.start, unitSpan.end)).toBe(metric.slice(-unit.length));
        expect(row.rawInput?.slice(measureSpan.start, measureSpan.end)).toBe(metric);
        expect(result.decisions).toHaveLength(1);
        expect(result.decisions[0]).toMatchObject({ materialState: "held",
          quantity: { grams: null }, nutrition: { consumed: null } });
      } else {
        expect(result.sourceContext.sources).toHaveLength(1);
        expect(result.sourceContext.sources[0]).toMatchObject({ origin: "vision", status: "unavailable", rawText: null });
        expect(row.rawInput).toBeNull();
        expect(row.identityHints.foodName).toBeNull();
        expect(row.quantityHints).toMatchObject({ visiblePackageQuantity: null, visiblePackageUnit: null });
        expect(row.evidence).toEqual([]);
        expect(result.decisions).toEqual([]);
      }
      const calls = state.transports[0].observedRequests();
      expect(calls).toHaveLength(1);
      const content = (calls[0].request.input as { content: { type: string }[] }[])[0].content;
      expect(content.filter(part => part.type === "input_image")).toHaveLength(1);
      expect(state.transports[0].observedProvisionalCalls()).toBe(0);
      expect(state.knowledge.readLocal).not.toHaveBeenCalled();
      expect(state.knowledge.readPendingEvidence).not.toHaveBeenCalled();
      expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
      return { status: result.status };
    }, async request => {
      expect((await request({ image: input }, account.token)).body.result.data.json.status).toBe(expectedStatus);
    });
  });

  it.each([
    { mode: "decomposed", label: "cafe\u0301", valid: true },
    { mode: "astral", label: "caju \u{1F34A}", valid: true },
    { mode: "literal-replacement", label: "açaí\uFFFD", valid: true },
    { mode: "ocr-high", label: "\uD800", valid: false },
    { mode: "ocr-low", label: "\uDFFF", valid: false },
    { mode: "visual-high", label: "\uD800", valid: false },
    { mode: "visual-low", label: "\uDFFF", valid: false },
    { mode: "late-ocr", label: "\uD800", valid: false },
    { mode: "late-visual", label: "\uDFFF", valid: false },
  ])("admits only losslessly UTF-8 representable image report text: $mode", async ({ mode, label, valid }) => {
    const account = await syntheticUser("image-unicode-" + mode), state = fixture();
    const { input, bytes } = await imageFixture();
    const mixed = mode === "late-ocr" || mode === "late-visual";
    const caption = "120 g de pera";
    const validLabel = valid ? label : "cevada";
    const block = (name: string, intervening = "") => {
      const prefix = name + intervening + " ";
      return { rawText: prefix + "300 g", region: imageRegion,
        identitySpan: { start: 0, end: name.length },
        packageMeasureSpan: { start: prefix.length, end: prefix.length + 5 },
        packageUnitSpan: { start: prefix.length + 4, end: prefix.length + 5 } };
    };
    const visual = (name: string) => ({ name, region: imageRegion, count: null });
    const validBlock = block(validLabel);
    const ocrBlocks = mode === "ocr-high" || mode === "ocr-low" ? [block(validLabel, label)] :
      mode === "late-ocr" ? [validBlock, block("trigo", label)] : [validBlock];
    const visualObservations = mode === "visual-high" || mode === "visual-low" ? [visual(validLabel + label)] :
      mode === "late-visual" ? [visual(validLabel), visual("trigo" + label)] : [visual(validLabel)];
    // The isolated code units are transported as valid JSON escapes, not
    // replacement characters. The same code-unit sequence cannot roundtrip
    // through UTF-8. Literal U+FFFD and genuine astral pairs remain valid.
    expect(Buffer.from(label, "utf8").toString("utf8") === label).toBe(valid);
    const imageReports = { ocrBlocks, visualObservations };
    expect(JSON.parse(JSON.stringify(imageReports))).toEqual(imageReports);
    await withNativeRoute(async grant => {
      const admitted = mixed ? state.prepareMixed(grant) : state.prepareImage(grant);
      const report = { ...(mixed ? mixedReport(admitted, caption) : empty), ...imageReports };
      const deps = mixed ? state.mixedDependencies(admitted, report) : state.imageDependencies(admitted, report);
      const result = await acquireMaterialTurn(admitted.original, account.user.id, deps);
      expect(result.status).toBe(valid ? "prepared" : "invalid_acquisition");
      expect(result.acquisition).toEqual({ capability: "MEAL_VISION", attempted: true });
      expect(result.imagePreparation).toMatchObject({
        status: "normalized", originalSha256: digestOriginalMaterialTurn(admitted.original),
        bytesSha256: createHash("sha256").update(bytes).digest("hex"),
      });
      expect(parseFoodMultisourceMaterialObservationBatch(result.observations, result.sourceContext).ok).toBe(true);
      if (valid) {
        const [visionSource, ocrSource] = result.sourceContext.sources;
        expect(result.sourceContext.sources).toHaveLength(2);
        expect(visionSource).toMatchObject({ origin: "vision", rawText: null, status: "available" });
        expect(ocrSource).toMatchObject({ origin: "ocr", status: "available", rawText: validBlock.rawText,
          region: imageRegion, mediaSourceRef: visionSource.sourceRef });
        expect(result.observations).toHaveLength(2);
        const [ocrRow, visualRow] = result.observations;
        expect(ocrRow.rawInput).toBe(validBlock.rawText);
        expect(ocrRow.surfaceSpan).toEqual({ sourceRef: ocrSource.sourceRef, region: imageRegion,
          span: { start: 0, end: validBlock.rawText.length } });
        expect(ocrRow.identityHints.foodName).toBe(validLabel);
        expect(ocrRow.evidence).toContainEqual(expect.objectContaining({
          field: "identity.foodName", value: validLabel, origin: "ocr", verified: false,
          anchor: { sourceRef: ocrSource.sourceRef, region: imageRegion, span: validBlock.identitySpan },
        }));
        expect(ocrRow.evidence).toContainEqual(expect.objectContaining({
          field: "quantity.visiblePackageQuantity", value: 300, unit: "g", origin: "ocr", verified: false,
          anchor: { sourceRef: ocrSource.sourceRef, region: imageRegion, span: validBlock.packageMeasureSpan },
        }));
        expect(ocrRow.evidence).toContainEqual(expect.objectContaining({
          field: "quantity.visiblePackageUnit", value: "g", origin: "ocr", verified: false,
          anchor: { sourceRef: ocrSource.sourceRef, region: imageRegion, span: validBlock.packageUnitSpan },
        }));
        expect(ocrRow.quantityHints).toMatchObject({ value: null, unit: null, visiblePackageQuantity: 300, visiblePackageUnit: "g" });
        expect(visualRow.identityHints.foodName).toBe(validLabel);
        expect(visualRow.rawInput).toBeNull();
        expect(visualRow.evidence).toContainEqual(expect.objectContaining({
          field: "identity.foodName", value: validLabel, origin: "vision", verified: false,
          anchor: { sourceRef: visionSource.sourceRef, region: imageRegion, span: null },
        }));
        expect(result.decisions).toHaveLength(2);
        expect(result.decisions.every(decision => decision.materialState === "held" &&
          decision.quantity.grams === null && decision.nutrition.consumed === null)).toBe(true);
      } else {
        // The report's image projection is atomic; no previously valid OCR
        // or visual sibling survives a malformed image report. An original
        // unrelated caption remains as authenticated literal evidence.
        expect(result.sourceContext.sources.map(source => [source.origin, source.status, source.rawText])).toEqual(mixed ?
          [["text", "available", caption], ["vision", "unavailable", null]] : [["vision", "unavailable", null]]);
        expect(result.observations).toHaveLength(mixed ? 2 : 1);
        if (mixed) {
          const captionRow = result.observations[0];
          expect(captionRow.rawInput).toBe(caption);
          expect(captionRow.surfaceSpan).toEqual({ sourceRef: result.sourceContext.sources[0].sourceRef, region: null,
            span: { start: 0, end: caption.length } });
          expect(captionRow.quantityHints).toMatchObject({ value: 120, unit: "g" });
          expect(captionRow.evidence).toContainEqual(expect.objectContaining({ field: "identity.foodName", value: "pera", origin: "text" }));
        }
        const unavailable = result.observations.at(-1)!;
        expect(unavailable.surfaceSpan).toEqual({ sourceRef: result.sourceContext.sources.at(-1)!.sourceRef, span: null, region: null });
        expect(unavailable.rawInput).toBeNull();
        expect(unavailable.identityHints.foodName).toBeNull();
        expect(unavailable.quantityHints).toMatchObject({ value: null, unit: null, visiblePackageQuantity: null, visiblePackageUnit: null });
        expect(unavailable.evidence).toEqual([]);
        expect(result.decisions).toEqual([]);
      }
      expect(state.transports[0].observedRequests()).toHaveLength(1);
      expect(state.transports[0].observedProvisionalCalls()).toBe(0);
      expect(state.knowledge.readLocal).not.toHaveBeenCalled();
      expect(state.knowledge.readPendingEvidence).not.toHaveBeenCalled();
      expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
      return { status: result.status };
    }, async request => {
      const response = await request(mixed ? { text: caption, image: input } : { image: input }, account.token);
      expect(response.body.result.data.json.status).toBe(valid ? "prepared" : "invalid_acquisition");
    });
  });

  it.each(["invalid-base64", "mime-mismatch", "unsupported-mime", "malformed-image", "pixel-limit",
    "animated-png", "animated-webp", "png-trailing", "normalization-fallback"] as const)(
    "rejects %s before MEAL_VISION without fallback", async mode => {
      const account = await syntheticUser("image-invalid-" + mode), state = fixture();
      const { input } = await imageFixture();
      const invalid = { ...input };
      if (mode === "invalid-base64") invalid.base64 = "%%";
      if (mode === "mime-mismatch") invalid.mimeType = "image/jpeg";
      if (mode === "unsupported-mime") invalid.mimeType = "image/gif";
      if (mode === "malformed-image") invalid.base64 = Buffer.from("not an image").toString("base64");
      if (mode === "pixel-limit") invalid.base64 = (await sharp({ create: { width: 4001, height: 4000,
        channels: 3, background: "black" } }).png({ compressionLevel: 9 }).toBuffer()).toString("base64");
      if (mode === "animated-png") {
        const apng = await syntheticApng();
        // A real image decoder can still treat the APNG as an ordinary PNG.
        expect(await sharp(apng).metadata()).toMatchObject({ format: "png", width: 2, height: 2 });
        invalid.base64 = apng.toString("base64");
      }
      if (mode === "animated-webp") {
        invalid.mimeType = "image/webp";
        invalid.base64 = (await syntheticAnimatedWebp()).toString("base64");
      }
      if (mode === "png-trailing") invalid.base64 = Buffer.concat([Buffer.from(input.base64, "base64"),
        Buffer.from([0])]).toString("base64");
      if (mode === "normalization-fallback") invalid.base64 = (await syntheticCorruptPixelPng()).toString("base64");
      // The real fixture crosses the protected HTTP/JSON boundary before
      // the pixel-limit check; avoid a false-positive body-size rejection.
      expect(invalid.base64.length).toBeLessThan(95_000);
      await withNativeRoute(async grant => {
        const admission = state.prepareImage(grant);
        const result = await acquireMaterialTurn(admission.original, account.user.id, state.imageDependencies(admission));
        expect(result.status).toBe("invalid_acquisition");
        expect(result.imagePreparation).toMatchObject({ status: "invalid_input", normalizedSha256: null });
        expect(result.acquisition).toEqual({ capability: null, attempted: false });
        expect(result.sourceContext.sources[0]).toMatchObject({ origin: "vision", status: "unavailable", rawText: null });
        expect(result.decisions).toEqual([]);
        return { status: result.status };
      }, async request => {
        const response = await request({ image: invalid }, account.token);
        expect(response.status).toBe(200);
        expect(response.body.result.data.json.status).toBe("invalid_acquisition");
      });
      expect(state.transports[0].observedRequests()).toHaveLength(0);
      expect(state.lexical.load).not.toHaveBeenCalled();
      expect(state.knowledge.readLocal).not.toHaveBeenCalled();
      expect(state.knowledge.readPendingEvidence).not.toHaveBeenCalled();
    },
  );

  it.each(["bytes", "mime", "filename", "event-time", "caller-normalization", "wrapped-reader", "other-owner", "scope"] as const)(
    "rejects changed %s before context and extraction", async mode => {
      const account = await syntheticUser("image-bind-" + mode), state = fixture();
      const { input } = await imageFixture();
      await withNativeRoute(async grant => {
        const admission = state.prepareImage(grant);
        const deps = state.imageDependencies(admission);
        const original = structuredClone(admission.original);
        if (!original.image?.inline) throw Error("missing original image");
        if (mode === "bytes") original.image.inline.base64 = Buffer.from("other bytes").toString("base64");
        if (mode === "mime") original.image.inline.mimeType = "image/jpeg";
        if (mode === "filename") original.image.inline.fileName = "changed.png";
        if (mode === "event-time") original.occurredAtUtc = new Date(Date.parse(original.occurredAtUtc) - 1000).toISOString();
        if (mode === "caller-normalization") original.image.analysisDataUrl = "data:image/png;base64," + input.base64;
        if (mode === "wrapped-reader") deps.sourceReader = { readOriginalTurn: admission.sourceReader.readOriginalTurn };
        if (mode === "scope") original.operation.turnRef = "other-turn";
        const owner = mode === "other-owner" ? account.user.id + 1000 : account.user.id;
        await expect(acquireMaterialTurn(original, owner, deps)).rejects.toThrow();
        return { status: "blocked" };
      }, async request => {
        expect((await request({ image: input }, account.token)).body.result.data.json.status).toBe("blocked");
      });
      state.noAcquisition();
    },
  );

  it("refuses unsigned/unsupported image combinations and post-scope or forged original authority", async () => {
    const account = await syntheticUser("image-scope"), state = fixture();
    const { input } = await imageFixture();
    const retained: AdmittedMaterialTurn[] = [];
    await withNativeRoute(async grant => {
      retained.push(state.prepareImage(grant));
      return { status: "admitted" };
    }, async request => {
      expect((await request({ image: input })).status).toBeGreaterThanOrEqual(400);
      expect((await request({ image: input, text: " " }, account.token)).status).toBeGreaterThanOrEqual(400);
      expect((await request({ image: input, audio }, account.token)).status).toBeGreaterThanOrEqual(400);
      expect((await request({ image: input }, account.token)).status).toBe(200);
    });
    expect(retained).toHaveLength(1);
    const admission = retained[0];
    const original = admission.original;
    const forged = { ...state.imageDependencies(admission), sourceReader: { readOriginalTurn: vi.fn(async () =>
      ({ original, sha256: digestOriginalMaterialTurn(original) })) } };
    await expect(acquireMaterialTurn(original, account.user.id, forged)).rejects.toThrow();
    expect(forged.sourceReader.readOriginalTurn).not.toHaveBeenCalled();
    await expect(acquireMaterialTurn(original, account.user.id, state.imageDependencies(admission))).rejects.toThrow();
    state.noAcquisition();
  });
});

// H01 requires three simultaneous original channels in the mixed mode.
// Caption+image is also the native historical H04 pre-extraction boundary.
const narrated = "40 g de manga";
function mixedReport(admitted: AdmittedMaterialTurn, rawText: string, transcript?: string) {
  const sourceRef = (purpose: string) => "acq:" + createHash("sha256").update(JSON.stringify([
    admitted.authenticatedOwnerUserId, admitted.original.operation.traceId, purpose,
  ])).digest("hex");
  const transcription = admitted.original.audio;
  return { ...empty, textualOccurrences: [
    { sourceRef: sourceRef("text"), span: { start: 0, end: rawText.length } },
    ...(transcription && transcript !== undefined ? [{
      sourceRef: sourceRef("transcript:" + transcription.sourceRef), span: { start: 0, end: transcript.length },
    }] : []),
  ], visualObservations: [{ name: "pera", region: imageRegion, count: null }] };
}

describe("inactive native Web caption and full multisource turns", () => {
  it.each([false, true])("authenticated caption/image, audio present=%s: separate origins and one actual vision extraction", async full => {
    const account = await syntheticUser("mixed-positive-" + full), state = fixture();
    const { input } = await imageFixture();
    const habit = "synthetic-context-habit";
    const history = vi.fn(async (ownerUserId: number) => [{
      id: 701, userId: ownerUserId, foodName: habit, occurrenceCount: 7,
      typicalMealLabel: null, preferredPortionGrams: null, notes: null,
      lastSeenAt: new Date("2026-01-01T00:00:00Z"), createdAt: new Date("2026-01-01T00:00:00Z"),
      updatedAt: new Date("2026-01-01T00:00:00Z"),
    }]);
    const prior = vi.fn(async () => { throw Error("Standalone native Web must not read a prior turn"); });
    const reader = createMaterialContextReader({ habits: { findRawByUserId: history },
      async loadPreferences() { return []; }, readPreviousTurn: prior });
    state.context.readSource.mockImplementation(reader.readSource);
    await withNativeRoute(async grant => {
      const admitted = state.prepareMixed(grant);
      expect(admitted.original.text).toBe(text);
      expect(admitted.original.audio?.inline).toEqual(full ? audio : undefined);
      expect(admitted.original.image?.inline).toEqual(input);
      expect(admitted.original.operation.mealOperation).toBeNull();
      const result = await acquireMaterialTurn(admitted.original, account.user.id,
        state.mixedDependencies(admitted, mixedReport(admitted, text, full ? narrated : undefined), full ? narrated : undefined));
      expect(result.status).toBe("prepared");
      expect(result.acquisition).toEqual({ capability: "MEAL_VISION", attempted: true });
      expect(result.imagePreparation).toMatchObject({ status: "normalized",
        originalSha256: digestOriginalMaterialTurn(admitted.original) });
      if (full) {
        expect(result.transcription).toMatchObject({ status: "transcribed", attempted: true,
          originalSha256: digestOriginalMaterialTurn(admitted.original), transcriptSha256: createHash("sha256").update(narrated).digest("hex") });
      } else expect(result.transcription).toBeUndefined();
      const sources = result.sourceContext.sources;
      expect(sources.map(source => [source.origin, source.rawText])).toEqual(full ?
        [["text", text], ["transcription", narrated], ["vision", null]] :
        [["text", text], ["vision", null]]);
      expect(new Set(sources.map(source => source.sourceRef)).size).toBe(sources.length);
      expect(result.sourceContext.associations).toEqual([]);
      expect(result.sourceContext.independence).toEqual([]);
      expect(result.observations).toHaveLength(sources.length);
      expect(result.observations.map(row => row.surfaceSpan)).toEqual([
        { sourceRef: sources[0].sourceRef, span: { start: 0, end: text.length }, region: null },
        ...(full ? [{ sourceRef: sources[1].sourceRef, span: { start: 0, end: narrated.length }, region: null }] : []),
        { sourceRef: sources.at(-1)!.sourceRef, span: null, region: imageRegion },
      ]);
      expect(result.observations[0].quantityHints).toMatchObject({ value: 120, unit: "g" });
      expect(result.observations[0].evidence).toContainEqual(expect.objectContaining({
        field: "quantity.value", origin: "text", value: 120, verified: false }));
      if (full) {
        expect(result.observations[1].quantityHints).toMatchObject({ value: 40, unit: "g" });
        expect(result.observations[1].evidence).toContainEqual(expect.objectContaining({
          field: "quantity.value", origin: "transcription", value: 40, verified: false, confidence: null }));
      }
      expect(result.observations.at(-1)!.evidence[0]).toMatchObject({ origin: "vision", verified: false });
      expect(parseFoodMultisourceMaterialObservationBatch(result.observations, result.sourceContext).ok).toBe(true);
      expect(result.decisions).toHaveLength(sources.length);
      expect(result.decisions.flatMap(item => item.observationIds).sort()).toEqual(result.observations.map(item => item.observationId).sort());
      for (const decision of result.decisions) expect(decision).toMatchObject({ materialState: "held",
        nutrition: { consumed: null }, quantity: { grams: null } });
      const request = state.transports[0].observedRequests();
      expect(request).toHaveLength(1);
      const content = (request[0].request.input as { content: { type: string; text?: string; image_url?: string }[] }[])[0].content;
      const provided = JSON.parse(content[0].text!);
      expect(provided.sources.map((row: { sourceRef: string; origin: string; rawText: string }) => [row.sourceRef, row.origin, row.rawText]))
        .toEqual(sources.filter(source => source.origin !== "vision").map(source => [source.sourceRef, source.origin, source.rawText]));
      expect(provided.mealOperation).toBeNull();
      expect(provided.contextSources.recentHistory).toMatchObject({ status: "available", sourceRef: "habit:701" });
      expect(provided.contextSources.previousMessage).toMatchObject({ status: "not_applicable", sourceRef: null });
      expect(provided.contextGuidance).toContainEqual({ source: "recentHistory", sourceRef: "habit:701",
        content: habit + " | frequência: 7" });
      expect(result.observations.flatMap(row => row.evidence).some(item => item.value === habit)).toBe(false);
      expect(history).toHaveBeenCalledTimes(1);
      expect(history).toHaveBeenCalledWith(account.user.id);
      expect(prior).not.toHaveBeenCalled();
      expect(content.filter(part => part.type === "input_image")).toHaveLength(1);
      expect(provided.occurredAtUtc).toBe(admitted.original.occurredAtUtc);
      expect(provided.timeZone).toBe(admitted.original.operation.effectiveTimeZone);
      expect(state.context.readSource.mock.calls.every(([, scope]) =>
        scope.ownerUserId === account.user.id && scope.turnRef === admitted.original.operation.turnRef)).toBe(true);
      expect(state.context.readSource.mock.calls.length).toBeGreaterThan(0);
      await expect(acquireMaterialTurn(admitted.original, account.user.id,
        state.mixedDependencies(admitted, empty, full ? narrated : undefined))).rejects.toThrow();
      return { status: result.status };
    }, async request => {
      const response = await request({ text, image: input, ...(full ? { audio } : {}) }, account.token);
      expect(response.status).toBe(200);
      expect(response.body.result.data.json.status).toBe("prepared");
    });
    expect(state.transports.flatMap(value => value.observedRequests())).toHaveLength(1);
    expect(state.transports.flatMap(value => value.observedAudioRequests())).toHaveLength(full ? 1 : 0);
    expect(state.transports[0].observedProvisionalCalls()).toBe(0);
    expect(state.knowledge.readLocal).not.toHaveBeenCalled();
    expect(state.knowledge.readPendingEvidence).not.toHaveBeenCalled();
    expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
  });

  it.each(["invalid-audio", "empty-transcript", "invalid-image", "empty-vision"] as const)(
    "%s preserves all admitted origins and stops without a decision or fallback", async mode => {
      const account = await syntheticUser("mixed-failure-" + mode), state = fixture();
      const { input } = await imageFixture();
      const submittedAudio = mode === "invalid-audio" ? { ...audio, base64: "%%" } : audio;
      const submittedImage = mode === "invalid-image" ? { ...input, base64: "%%" } : input;
      await withNativeRoute(async grant => {
        const admitted = state.prepareMixed(grant);
        const result = await acquireMaterialTurn(admitted.original, account.user.id,
          state.mixedDependencies(admitted, empty, mode === "empty-transcript" ? "" : narrated));
        expect(result.status).toBe(mode === "empty-transcript" ? "source_unavailable" :
          mode === "empty-vision" ? "empty_acquisition" : "invalid_acquisition");
        expect(result.acquisition).toEqual(mode === "empty-vision" ?
          { capability: "MEAL_VISION", attempted: true } : { capability: null, attempted: false });
        const sources = result.sourceContext.sources;
        expect(sources.map(source => source.origin)).toEqual(["text", "transcription", "vision"]);
        expect(sources[0]).toMatchObject({ rawText: text, status: "available" });
        expect(sources[1]).toMatchObject(mode === "invalid-audio" || mode === "empty-transcript" ?
          { rawText: null, status: "unavailable" } : { rawText: narrated, status: "available" });
        expect(sources[2]).toMatchObject({ rawText: null, status: "unavailable" });
        expect(result.observations.map(row => row.surfaceSpan.sourceRef)).toEqual(sources.map(source => source.sourceRef));
        expect(result.observations).toHaveLength(3);
        if (mode !== "empty-vision") for (const row of result.observations)
          expect(row).toMatchObject({ identityHints: { foodName: null }, quantityHints: { value: null, unit: null },
            unresolvedReason: "unknown_surface", materialClaims: [], evidence: [] });
        expect(parseFoodMultisourceMaterialObservationBatch(result.observations, result.sourceContext).ok).toBe(true);
        expect(result.decisions).toEqual([]);
        return { status: result.status };
      }, async request => {
        expect((await request({ text, audio: submittedAudio, image: submittedImage }, account.token)).status).toBe(200);
      });
      expect(state.transports[0].observedAudioRequests()).toHaveLength(mode === "invalid-audio" ? 0 : 1);
      expect(state.transports[0].observedRequests()).toHaveLength(mode === "empty-vision" ? 1 : 0);
      expect(state.knowledge.readLocal).not.toHaveBeenCalled();
      expect(state.knowledge.readPendingEvidence).not.toHaveBeenCalled();
      expect(state.transports[0].observedProvisionalCalls()).toBe(0);
    },
  );

  it("native caption with a bare spoon stops before MEAL_VISION even with authenticated valid image", async () => {
    const account = await syntheticUser("caption-spoon"), state = fixture();
    const { input } = await imageFixture(), raw = "uma colher de arroz";
    await withNativeRoute(async grant => {
      const admitted = state.prepareMixed(grant);
      const result = await acquireMaterialTurn(admitted.original, account.user.id, state.mixedDependencies(admitted, mixedReport(admitted, raw)));
      expect(result.status).toBe("quantity_clarification");
      expect(result.acquisition).toEqual({ capability: null, attempted: false });
      expect(result.imagePreparation?.status).toBe("normalized");
      expect(result.sourceContext.sources.map(source => [source.origin, source.rawText])).toEqual([["text", raw], ["vision", null]]);
      expect(result.observations).toHaveLength(2);
      expect(isUnqualifiedSpoonUnit(result.observations[0].quantityHints.unit)).toBe(true);
      expect(result.decisions).toEqual([]);
      expect(parseFoodMultisourceMaterialObservationBatch(result.observations, result.sourceContext).ok).toBe(true);
      return { status: result.status };
    }, async request => {
      expect((await request({ text: raw, image: input }, account.token)).status).toBe(200);
    });
    expect(state.transports[0].observedRequests()).toHaveLength(0);
    expect(state.transports[0].observedAudioRequests()).toHaveLength(0);
    expect(state.knowledge.readLocal).not.toHaveBeenCalled();
    expect(state.transports[0].observedProvisionalCalls()).toBe(0);
  });

  // H04 independently authored contrast: identical admitted caption/image/audio
  // and synthetic vision report policy; only derived transcript meaning changes.
  it.each([
    { transcript: "uma colher de aveia", ambiguous: true },
    { transcript: "25 g de aveia", ambiguous: false },
  ])("native full mixed turn: spoon ambiguity controls vision admission ($transcript)", async ({ transcript, ambiguous }) => {
    const account = await syntheticUser("mixed-spoon-" + ambiguous), state = fixture();
    const { input } = await imageFixture();
    const caption = "100 g de manga";
    expect(caption.slice(0, 5)).toBe("100 g");
    expect(caption.slice(9, 14)).toBe("manga");
    expect(transcript.slice(0, ambiguous ? 10 : 4)).toBe(ambiguous ? "uma colher" : "25 g");
    expect(transcript.slice(ambiguous ? 14 : 8, ambiguous ? 19 : 13)).toBe("aveia");
    await withNativeRoute(async grant => {
      const admitted = state.prepareMixed(grant);
      expect(admitted.original.text).toBe(caption);
      expect(admitted.original.audio?.inline).toEqual(audio);
      expect(admitted.original.image?.inline).toEqual(input);
      expect(admitted.original.operation.mealOperation).toBeNull();
      const result = await acquireMaterialTurn(admitted.original, account.user.id,
        state.mixedDependencies(admitted, mixedReport(admitted, caption, transcript), transcript));
      expect(result.transcription).toMatchObject({ status: "transcribed", attempted: true,
        originalSha256: digestOriginalMaterialTurn(admitted.original),
        transcriptSha256: createHash("sha256").update(transcript).digest("hex") });
      expect(result.imagePreparation).toMatchObject({ status: "normalized",
        originalSha256: digestOriginalMaterialTurn(admitted.original) });
      expect(result.status).toBe(ambiguous ? "quantity_clarification" : "prepared");
      expect(result.acquisition).toEqual(ambiguous ? { capability: null, attempted: false } :
        { capability: "MEAL_VISION", attempted: true });
      const sources = result.sourceContext.sources;
      expect(sources.map(s => [s.origin, s.rawText, s.status])).toEqual([
        ["text", caption, "available"], ["transcription", transcript, "available"],
        ["vision", null, ambiguous ? "unavailable" : "available"],
      ]);
      expect(new Set(sources.map(s => s.sourceRef)).size).toBe(3);
      expect(result.sourceContext.associations).toEqual([]);
      expect(result.sourceContext.independence).toEqual([]);
      expect(result.observations).toHaveLength(3);
      const [captionRow, audioRow, imageRow] = result.observations;
      const anchor = (index: number, start: number, end: number) =>
        ({ sourceRef: sources[index].sourceRef, span: { start, end }, region: null });
      expect(captionRow.surfaceSpan).toEqual(anchor(0, 0, 14));
      expect(captionRow.quantityHints).toMatchObject({ value: 100, unit: "g" });
      expect(captionRow.evidence).toContainEqual(expect.objectContaining({
        field: "quantity.value", origin: "text", value: 100, unit: "g", verified: false,
        anchor: anchor(0, 0, 5) }));
      expect(captionRow.evidence).toContainEqual(expect.objectContaining({
        field: "identity.foodName", origin: "text", value: "manga", verified: false,
        anchor: anchor(0, 9, 14) }));
      expect(audioRow.rawInput).toBe(transcript);
      expect(audioRow.surfaceSpan).toEqual(anchor(1, 0, ambiguous ? 19 : 13));
      expect(audioRow.associationId).toBeNull();
      if (ambiguous) {
        // Canonical R4 may retain the bare spoon or an explicitly withheld row.
        // Neither case licenses a physical measure, sibling scope or nutrition.
        const q = audioRow.quantityHints;
        if (q.value === null) {
          expect(q.unit).toBeNull();
          expect(audioRow.unresolvedReason).toBe("unknown_surface");
        } else {
          expect(q.value).toBe(1);
          expect(isUnqualifiedSpoonUnit(q.unit)).toBe(true);
        }
        expect(result.decisions).toEqual([]);
        expect(imageRow.surfaceSpan).toEqual({ sourceRef: sources[2].sourceRef, span: null, region: null });
        expect(imageRow).toMatchObject({ identityHints: { foodName: null },
          quantityHints: { value: null, unit: null }, materialClaims: [], evidence: [] });
      } else {
        expect(audioRow.quantityHints).toMatchObject({ value: 25, unit: "g" });
        expect(audioRow.evidence).toContainEqual(expect.objectContaining({
          field: "quantity.value", origin: "transcription", value: 25, unit: "g", verified: false,
          anchor: anchor(1, 0, 4) }));
        expect(audioRow.evidence).toContainEqual(expect.objectContaining({
          field: "identity.foodName", origin: "transcription", value: "aveia", verified: false,
          anchor: anchor(1, 8, 13) }));
        expect(imageRow.surfaceSpan).toEqual({ sourceRef: sources[2].sourceRef, span: null, region: imageRegion });
        expect(imageRow.quantityHints).toMatchObject({ value: null, unit: null });
        expect(result.decisions).toHaveLength(3);
        expect(result.decisions.flatMap(d => d.observationIds).sort())
          .toEqual(result.observations.map(row => row.observationId).sort());
        for (const decision of result.decisions) expect(decision).toMatchObject({
          materialState: "held", nutrition: { consumed: null }, quantity: { grams: null } });
      }
      expect(parseFoodMultisourceMaterialObservationBatch(result.observations, result.sourceContext).ok).toBe(true);
      return { status: result.status };
    }, async request => {
      const response = await request({ text: caption, image: input, audio }, account.token);
      expect(response.status).toBe(200);
      expect(response.body.result.data.json).toEqual({ status: ambiguous ? "quantity_clarification" : "prepared" });
    });
    expect(state.transports).toHaveLength(1);
    expect(state.transports[0].observedAudioRequests()).toHaveLength(1);
    expect(state.transports[0].observedRequests()).toHaveLength(ambiguous ? 0 : 1);
    expect(state.transports[0].observedProvisionalCalls()).toBe(0);
    expect(state.knowledge.readLocal).not.toHaveBeenCalled();
    expect(state.knowledge.readPendingEvidence).not.toHaveBeenCalled();
    expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
  });

  it("native caption preserves the incompatible S2 sibling and withheld constituent without validating the R5 batch", async () => {
    const account = await syntheticUser("caption-s2-hold"), state = fixture();
    const { input } = await imageFixture(), expected = pairs[0], raw = expected.positive;
    await withNativeRoute(async grant => {
      const admitted = state.prepareMixed(grant);
      const result = await acquireMaterialTurn(admitted.original, account.user.id, {
        ...state.mixedDependencies(admitted, empty), lexicon: { async load() { return roles; } },
      });
      expect(result.status).toBe("invalid_acquisition");
      expect(result.acquisition).toEqual({ capability: null, attempted: false });
      expect(result.sourceContext.sources.map(source => [source.origin, source.rawText])).toEqual([["text", raw], ["vision", null]]);
      const [withheld, sibling, imagePending] = result.observations;
      expect(result.observations).toHaveLength(3);
      expect(withheld.surfaceSpan.span).toEqual({ start: expected.owner[0], end: expected.ingredient[1] });
      expect(withheld).toMatchObject({ unresolvedReason: "unknown_surface", identityHints: { foodName: null },
        materialClaims: [], evidence: [] });
      expect(sibling.surfaceSpan.span).toEqual({ start: expected.sibling[0], end: expected.sibling[1] });
      expect(sibling.evidence.some(item => item.origin === "catalog" && item.field === "identity.foodName")).toBe(true);
      expect(sibling.alternatives.some(item => item.evidenceIds.length === 0)).toBe(true);
      expect(imagePending.surfaceSpan).toMatchObject({ sourceRef: result.sourceContext.sources[1].sourceRef, span: null, region: null });
      expect(parseFoodMultisourceMaterialObservationBatch(result.observations, result.sourceContext).ok).toBe(false);
      expect(result.decisions).toEqual([]);
      return { status: result.status };
    }, async request => {
      expect((await request({ text: raw, image: input }, account.token)).status).toBe(200);
    });
    expect(state.transports[0].observedRequests()).toHaveLength(0);
    expect(state.knowledge.readLocal).not.toHaveBeenCalled();
    expect(state.knowledge.readPendingEvidence).not.toHaveBeenCalled();
    expect(state.knowledge.stagePendingEvidence).not.toHaveBeenCalled();
    expect(state.transports[0].observedProvisionalCalls()).toBe(0);
  });

  it.each(["text", "audio", "image", "drop-source", "caller-transcript", "caller-normalization", "owner", "scope", "reader"] as const)(
    "denies changed mixed %s before any context or provider", async mode => {
      const account = await syntheticUser("mixed-tamper-" + mode), state = fixture();
      const { input } = await imageFixture();
      await withNativeRoute(async grant => {
        const admitted = state.prepareMixed(grant);
        const original = structuredClone(admitted.original);
        const originalAudio = original.audio, originalImage = original.image;
        if (!originalAudio?.inline || !originalImage?.inline) throw Error("missing admitted sources");
        const deps = state.mixedDependencies(admitted, empty, narrated);
        if (mode === "text") original.text = narrated;
        if (mode === "audio") originalAudio.inline.base64 = "ZmFrZQ==";
        if (mode === "image") originalImage.inline.base64 = "ZmFrZQ==";
        if (mode === "drop-source") delete original.image;
        if (mode === "caller-transcript") originalAudio.transcript = narrated;
        if (mode === "caller-normalization") originalImage.analysisDataUrl = "data:image/png;base64," + input.base64;
        if (mode === "scope") original.operation.turnRef = "forged-turn";
        if (mode === "reader") deps.sourceReader = { readOriginalTurn: admitted.sourceReader.readOriginalTurn };
        await expect(acquireMaterialTurn(original, mode === "owner" ? account.user.id + 1 : account.user.id, deps)).rejects.toThrow();
        return { status: "blocked" };
      }, async request => {
        expect((await request({ text, audio, image: input }, account.token)).body.result.data.json.status).toBe("blocked");
      });
      state.noAcquisition();
    },
  );

  it("a mixed grant cannot be consumed via a singular adapter; unsupported combinations stay refused", async () => {
    const account = await syntheticUser("mixed-modality"), state = fixture();
    const { input } = await imageFixture();
    await withNativeRoute(async grant => {
      expect(() => state.prepareImage(grant)).toThrow();
      expect(() => state.prepareMixed(grant)).toThrow();
      return { status: "blocked" };
    }, async request => {
      expect((await request({ audio, image: input }, account.token)).status).toBeGreaterThanOrEqual(400);
      expect((await request({ text, audio }, account.token)).status).toBeGreaterThanOrEqual(400);
      expect((await request({ text, audio, image: input })).status).toBeGreaterThanOrEqual(400);
      expect((await request({ text, audio, image: input }, account.token)).body.result.data.json.status).toBe("blocked");
    });
    state.noAcquisition();
  });
});
