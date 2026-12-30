import { describe, it, vi } from "vitest";
import assert from "node:assert/strict";
import { acquireMaterialTurn, digestOriginalMaterialTurn } from "./materialAcquisition";
import { diagnoseFoodMaterialClarificationEvidence, createPinnedLinguisticReader } from "./linguisticComprehension";
import { pairs, roles } from "./linguisticLocalIngredientPolarity.preview.fixture";
import { readQuantity, isUnqualifiedSpoonUnit, type FoodQuantitySourceSpans } from "./linguisticSurface";
import { createMaterialContextReader } from "./materialAcquisitionContext";
import { recordConversationTurn, clearConversationHistory } from "../whatsapp/conversationHistory";
import type { AiProviderTextRequest } from "../../_core/aiProvider";
import { createHash } from "node:crypto";
import { createMaterialSyntheticTransport, type MaterialSyntheticTransport } from "./materialAcquisitionSyntheticTransport";
import { assertOpenAiStructuredOutputSchema } from "../../_core/ai/openAiStructuredOutputSchema";
import { parseFoodMultisourceMaterialObservationBatch, type FoodMaterialSourceContext } from "./schemas";
import type { FoodKnowledgeLocalResult, FoodKnowledgeStore } from "./knowledgeRead";

const v1 = vi.hoisted(() => vi.fn(() => { throw new Error("V1 extraction must never run"); }));
vi.mock("../../mealAiExtraction", () => ({ extractWithAi: v1 }));
const occurredAtUtc = "2026-12-29T21:00:00.000Z";
const operation = {
  schemaVersion: 2, ownerUserId: 7, traceId: "synthetic-turn", idempotencyKey: "synthetic-key",
  conversationRef: "synthetic-conversation", turnRef: "synthetic-current-turn", effectiveTimeZone: "America/Sao_Paulo",
  mealOperation: null,
  revisions: { code: "public", knowledge: "kb", lexicon: "lex", policy: "policy", resolver: "c2" },
};
const image = { sourceRef: "synthetic-image", analysisDataUrl: "data:image/jpeg;base64,ZmFrZQ==" };
const region = { x: 0, y: 0, width: 0.5, height: 0.5 };
const empty = () => ({ textualOccurrences: [], ocrBlocks: [], visualObservations: [] });
type ProviderInput = {
  sources: Array<{ sourceRef: string; origin: string; rawText: string | null; status: string }>;
  contextSources: Record<string, { status: string; sourceRef: string | null }>;
  contextGuidance: Array<{ source: string; sourceRef: string; content: string }>;
  suggestedMealLabel: string;
};
function requestData(request: AiProviderTextRequest): ProviderInput {
  const input = request.input as { content: { type: string; text?: string; image_url?: string }[] }[];
  const raw = input[0].content.find(item => item.type === "input_text")?.text;
  assert(raw);
  return JSON.parse(raw);
}
// Independent fixture: one explicitly stated whole occurrence per given raw
// source. No invocation of the product parser to generate the provider answer.
function textReport(request: AiProviderTextRequest) {
  const data = requestData(request);
  return { ...empty(), textualOccurrences: data.sources.flatMap(item => item.rawText === null ? [] :
    [{ sourceRef: item.sourceRef, span: { start: 0, end: item.rawText.length } }]) };
}
function setup(answer: (request: AiProviderTextRequest) => unknown = textReport,
  local: FoodKnowledgeLocalResult = { kind: "miss", reason: "not_found" }) {
  const calls: Array<{ provider: string; request: AiProviderTextRequest }> = [];
  const reads: string[] = [];
  const contextReads: number[] = [];
  const knowledge: FoodKnowledgeStore = {
    async readLocal(req) { reads.push("local:" + req.normalizedName); return local; },
    async readPendingEvidence(req) { reads.push("pending:" + req.normalizedName); return null; },
    async stagePendingEvidence() { throw new Error("Unexpected write"); },
  };
  const deps: Parameters<typeof acquireMaterialTurn>[2] = {
    contextReader: createMaterialContextReader({
      habits: { async findRawByUserId(ownerUserId) {
        contextReads.push(ownerUserId);
        return [{
          id: 11, userId: ownerUserId, foodName: "habit-not-current", occurrenceCount: 7,
          typicalMealLabel: null, preferredPortionGrams: 100, notes: null,
          lastSeenAt: new Date("2026-12-28T12:00:00Z"), createdAt: new Date("2026-12-28T12:00:00Z"),
          updatedAt: new Date("2026-12-28T12:00:00Z"),
        }];
      } },
      async loadPreferences(ownerUserId) { contextReads.push(ownerUserId); return []; },
      async readPreviousTurn(scope, _now, turnAt) {
        contextReads.push(scope.ownerUserId);
        return [{ ownerUserId: scope.ownerUserId, conversationRef: scope.conversationRef,
          turnRef: "synthetic-prior-turn", sourceRef: "synthetic-prior-source",
          occurredAt: turnAt.getTime() - 60_000, expiresAt: null, content: "previous-turn-guidance" }];
      },
    }),
    lexicon: { async load() { return []; } },
    knowledge,
    sourceReader: { async readOriginalTurn() { return null; } },
    syntheticTransport: null as unknown as MaterialSyntheticTransport,
    now: new Date(occurredAtUtc),

  };
  let enableText = true, enableVision = true, provisionalMiss = false, provisionalCalls = 0;
  const authorityReads: unknown[] = [];
  function independentReport(turn: any): unknown {
    // Compute opaque source IDs from the independent admitted fixture, not
    // from a product output or actual emitted request. Provider reports
    // only externally supplied whole-occurrence spans.
    const sourceRef = (purpose: string) => "acq:" + createHash("sha256").update(JSON.stringify([
      turn.operation.ownerUserId, turn.operation.traceId, purpose,
    ])).digest("hex");
    const sources = [
      ...(turn.text ? [{ sourceRef: sourceRef("text"), origin: "text", rawText: turn.text, status: "available" }] : []),
      ...(turn.audio ? [{ sourceRef: sourceRef("transcript:" + turn.audio.sourceRef), origin: "transcription",
        rawText: turn.audio.transcript, status: turn.audio.transcript ? "available" : "unavailable" }] : []),
    ];
    return answer({ model: "independent-fixture", input: [{ role: "user", content: [{
      type: "input_text", text: JSON.stringify({ sources }),
    }] }] });
  }
  async function run(turn: any, owner = 7, admitted: any = turn) {
    const original = structuredClone(admitted);
    const sha256 = digestOriginalMaterialTurn(original);
    const report = independentReport(original);
    const transport = createMaterialSyntheticTransport({
      selectors: { AI_MEAL_TEXT_PROVIDER: "openai", AI_MEAL_TEXT_MODEL: "gpt-4.1-mini",
        AI_MEAL_VISION_PROVIDER: "gemini", AI_MEAL_VISION_MODEL: "gemini-2.5-flash" },
      reports: [typeof report === "string" ? report : JSON.stringify(report)],
      enableText, enableVision, provisionalMiss,
    });
    deps.sourceReader = { async readOriginalTurn(scope) {
      authorityReads.push(structuredClone(scope));
      return { original, sha256 };
    } };
    deps.syntheticTransport = transport.handle;
    try { return await acquireMaterialTurn(turn, owner, deps); }
    finally {
      const observed = transport.observedRequests();
      for (const item of observed) {
        assert(item.request.format?.type === "json_schema");
        assertOpenAiStructuredOutputSchema(item.request.format.schema);
      }
      calls.push(...observed);
      provisionalCalls += transport.observedProvisionalCalls();
    }
  }
  return { deps, calls, reads, contextReads, authorityReads, run,
    disableText: () => { enableText = false; }, disableVision: () => { enableVision = false; },
    enableProvisional: () => { provisionalMiss = true; },
    get provisionalCalls() { return provisionalCalls; },
  };

}
function accepted(result: Awaited<ReturnType<typeof acquireMaterialTurn>>) {
  const parsed = parseFoodMultisourceMaterialObservationBatch(result.observations, result.sourceContext);
  assert(parsed.ok, JSON.stringify(parsed));
}
const match = {
  kind: "match", matchingEvidence: "exact_variant", foodId: 101, variantId: 102, profileId: 103,
  variantName: "Pera", sourceId: 104, sourceVersion: "source-1", sourceReference: "https://example.org/pera",
  nutrition: { caloriesKcal: 50, proteinG: 1, carbG: 12, fatG: 0.2, basisQuantity: 100, basisUnit: "g" },
  governanceStatus: "verified", portions: [],
} as const;

describe("inactive actual R5 acquisition and canonical resolution", () => {
  it("H01: four native capability requests, owner-scoped context, original sources, no V1", async () => {
    recordConversationTurn(7, "previous-turn-guidance", null, Date.parse(occurredAtUtc) - 60_000);
    recordConversationTurn(8, "cross-owner-private-decoy", null, Date.parse(occurredAtUtc) - 60_000);
    try {
      for (const [fields, provider, expectedLabel] of [
        [{ text: "120 g de pera" }, "openai", "Pré-treino"],
        [{ audio: { sourceRef: "audio", transcript: "120 g de pera", confidence: 0.73 } }, "openai", "Pré-treino"],
        [{ image }, "gemini", "Pré-treino"],
        [{ text: "120 g de pera", audio: { sourceRef: "audio", transcript: "40 g de manga", confidence: 0.61 }, image }, "gemini", "Ceia"],
      ] as const) {
        const state = setup(request => {
          const baseline = textReport(request);
          return provider === "gemini" ? { ...baseline, visualObservations: [{ name: "pera", region, count: 2 }] } : baseline;
        }, match);
        const result = await state.run({ ...fields, occurredAtUtc, operation: {
          ...operation, ...(expectedLabel === "Ceia" ? { mealOperation: { action: "add", targetMeal: "Ceia", date: "2026-12-29" } } : {}),
        } }, 7);
        assert.equal(result.status, "prepared");
        accepted(result);
        assert.equal(state.calls.length, 1);
        assert.equal(state.calls[0].provider, provider);
        const request = state.calls[0].request;
        const data = requestData(request);
        assert.equal(data.suggestedMealLabel, expectedLabel);
        assert.equal(data.contextSources.previousMessage.status, "available");
        assert.equal(data.contextSources.preferences.status, "absent");
        assert.equal(data.contextSources.recentHistory.status, "available");
        assert(data.contextGuidance.some(item => item.content === "previous-turn-guidance"));
        assert(data.contextGuidance.some(item => item.content.includes("habit-not-current")));
        assert(!JSON.stringify(request).includes("cross-owner-private-decoy"));
        assert(state.contextReads.every(ownerId => ownerId === 7));
        assert(result.observations.every(item => item.evidence.every(e => e.origin !== "memory")));
        assert(!result.observations.some(item => item.identityHints.foodName === "habit-not-current"));
        if ("audio" in fields) {
          const transcript = result.sourceContext.sources.find(item => item.origin === "transcription");
          assert(transcript?.status === "available" && transcript.origin === "transcription");
          assert.equal(transcript.transcriptionConfidence, fields.audio.confidence);
          const observed = result.observations.find(row => row.modality === "audio_transcript")!;
          assert(observed.evidence.some(e => e.origin === "transcription" && e.confidence === fields.audio.confidence));
        }
        if (provider === "openai") {
          assert.equal(result.decisions[0].materialState, "independent");
          assert.equal(result.decisions[0].nutrition.consumed?.calories, 60);
          assert.equal(result.decisions[0].scalarProof?.profile, "r4-source-exact");
        } else {
          const imageItems = (request.input as { content: { type: string; image_url?: string }[] }[])[0].content;
          assert(imageItems.some(item => item.type === "input_image" && item.image_url === image.analysisDataUrl));
          assert(result.decisions.every(item => item.materialState === "held"));
          assert.deepEqual(state.reads, []);
        }
      }
      assert.equal(v1.mock.calls.length, 0);
    } finally { clearConversationHistory(7); clearConversationHistory(8); }
  });

  it("foreign/unavailable context cannot become authorized guidance; owner mismatch before any read", async () => {
    const state = setup();
    state.deps.contextReader = {
      async readSource(source, scope, at) {
        const { ownerUserId } = scope;
        if (source === "preferences") {
          scope.ownerUserId = 8;
          scope.conversationRef = "alternate-conversation";
          return { entries: [{
          ownerUserId: 8, sourceRef: "foreign-secret", occurredAt: at.getTime() - 1000,
          expiresAt: null, content: "foreign-secret",
        }] };
        }
        if (source === "previousMessage") return { entries: [{
          ownerUserId, conversationRef: scope.conversationRef, turnRef: "prior-expired-turn",
          sourceRef: "expired-turn", occurredAt: at.getTime() - 2000,
          expiresAt: at.getTime() - 1000, content: "expired-content",
        }] };
        return { entries: null };
      },
    };
    await assert.rejects(() => state.run({ operation, occurredAtUtc, text: "120 g de pera" }, 8));
    assert.equal(state.calls.length, 0);
    const result = await state.run({ operation, occurredAtUtc, text: "120 g de pera" });
    assert.equal(result.envelope.contextSources.previousMessage.status, "expired");
    assert.equal(result.envelope.contextSources.preferences.status, "unavailable");
    assert.equal(result.envelope.contextSources.recentHistory.status, "unavailable");
    assert(!JSON.stringify(state.calls[0]).includes("foreign-secret"));
    assert(!JSON.stringify(state.calls[0]).includes("expired-content"));
  });

  it("rejects same-owner wrong turn, source, transcript confidence or bytes before context/provider/read", async () => {
    const original = { operation, occurredAtUtc, text: "120 g de pera",
      audio: { sourceRef: "original-audio", transcript: "40 g de manga", confidence: 0.61 }, image };
    for (const modified of [
      { ...original, operation: { ...operation, traceId: "different-trace" } },
      { ...original, operation: { ...operation, conversationRef: "alternate-conversation" } },
      { ...original, operation: { ...operation, turnRef: "other-turn" } },
      { ...original, text: "120 g de ameixa" },
      { ...original, audio: { ...original.audio, sourceRef: "other-audio" } },
      { ...original, audio: { ...original.audio, transcript: "400 g de manga" } },
      { ...original, audio: { ...original.audio, confidence: 0.99 } },
      { ...original, image: { ...image, sourceRef: "other-image" } },
      { ...original, image: { ...image, analysisDataUrl: "data:image/jpeg;base64,b3RoZXI=" } },
    ]) {
      const state = setup();
      await assert.rejects(() => state.run(modified, 7, original), /Material original source authority/);
      assert.equal(state.authorityReads.length, 1);
      assert.deepEqual(state.contextReads, []);
      assert.deepEqual(state.calls, []);
      assert.deepEqual(state.reads, []);
    }
    const state = setup();
    const fixture = createMaterialSyntheticTransport({ selectors: {}, reports: [JSON.stringify(empty())] });
    state.deps.syntheticTransport = fixture.handle;
    state.deps.sourceReader = { async readOriginalTurn() { return { original, sha256: "0".repeat(64) }; } };
    await assert.rejects(() => acquireMaterialTurn(original, 7, state.deps), /Material original source authority/);
    assert.deepEqual(fixture.observedRequests(), []);
    assert.deepEqual(state.contextReads, []);
  });

  it("an original-turn reader cannot mutate the captured owner/conversation scope", async () => {
    const original = { operation, occurredAtUtc, text: "120 g de pera" };
    const state = setup();
    // A correct byte/digest admission is not permission for the called reader
    // to mutate the operation scope that subsequent readers will receive.
    const fixture = createMaterialSyntheticTransport({ selectors: {}, reports: [JSON.stringify(empty())] });
    state.deps.syntheticTransport = fixture.handle;
    const canonicalContext = state.deps.contextReader.readSource.bind(state.deps.contextReader);
    state.deps.contextReader = { async readSource(source, scope, at, turnAt) {
      if (scope.ownerUserId !== 7 || scope.conversationRef !== operation.conversationRef) return { entries: [{
        ownerUserId: scope.ownerUserId, conversationRef: scope.conversationRef, turnRef: "foreign-prior",
        sourceRef: "foreign-marker", occurredAt: turnAt.getTime() - 60_000, expiresAt: null,
        content: "other-owner-marker",
      }] };
      return canonicalContext(source, scope, at, turnAt);
    } };
    state.deps.sourceReader = { async readOriginalTurn(scope) {
      await Promise.resolve(); // mutate while the caller is suspended
      scope.ownerUserId = 8;
      scope.conversationRef = "alternate-conversation";
      return { original, sha256: digestOriginalMaterialTurn(original) };
    } };
    await acquireMaterialTurn(original, 7, state.deps);
    assert(state.contextReads.length > 0 && state.contextReads.every(ownerId => ownerId === 7));
    assert.equal(fixture.observedRequests().length, 1);
    const observed = JSON.stringify(fixture.observedRequests());
    assert(!observed.includes("alternate-conversation"));
    assert(!observed.includes("other-owner-marker"));
    assert(!observed.includes("foreign-marker"));
  });

  it("no owner-only ephemeral previous context, no other conversation even with same authenticated owner", async () => {
    recordConversationTurn(7, "same-owner-alternate-context-secret", null, Date.parse(occurredAtUtc) - 60_000);
    try {
      for (const previous of [undefined, async (scope: { ownerUserId: number }) => [{
        ownerUserId: scope.ownerUserId, conversationRef: "alternate-conversation", turnRef: "prior-alternate-turn",
        sourceRef: "alternate-source", occurredAt: Date.parse(occurredAtUtc) - 60_000,
        expiresAt: null, content: "same-owner-alternate-context-secret",
      }]]) {
        const state = setup();
        state.deps.contextReader = createMaterialContextReader({
          habits: { async findRawByUserId() { return []; } }, async loadPreferences() { return []; },
          readPreviousTurn: previous,
        });
        const result = await state.run({ operation, occurredAtUtc, text: "120 g de pera" });
        assert.equal(result.envelope.contextSources.previousMessage.status, "unavailable");
        assert(!JSON.stringify(state.calls).includes("same-owner-alternate-context-secret"));
        assert(!JSON.stringify(state.calls).includes("alternate-source"));
      }
    } finally { clearConversationHistory(7); }
  });

  it("data-only transport rejects caller credentials, callable factories and forged handles", async () => {
    assert.throws(() => createMaterialSyntheticTransport({
      selectors: { OPENAI_API_KEY: "not-an-actual-secret" },
      reports: [JSON.stringify(empty())],
    } as unknown as Parameters<typeof createMaterialSyntheticTransport>[0]));
    let invoked = 0;
    assert.throws(() => createMaterialSyntheticTransport({
      selectors: {}, reports: [JSON.stringify(empty())],
      providerFactories: { openai: () => { invoked++; throw new Error("must not run"); } },
    } as unknown as Parameters<typeof createMaterialSyntheticTransport>[0]));
    const state = setup();
    state.deps.syntheticTransport = { kind: "synthetic-material-acquisition" };
    await assert.rejects(() => acquireMaterialTurn({ operation, occurredAtUtc, text: "120 g de pera" }, 7, state.deps),
      /Material acquisition transport authority/);
    assert.equal(invoked, 0);
    assert.deepEqual(state.contextReads, []);
    assert.deepEqual(state.reads, []);
  });

  it("H02/H03: actual audio and image requests with empty acquisition fail closed after provider", async () => {
    for (const [fields, capability, status] of [
      [{ audio: { sourceRef: "audio", transcript: null } }, "MEAL_TEXT", "source_unavailable"],
      [{ image }, "MEAL_VISION", "empty_acquisition"],
    ] as const) {
      const state = setup(() => empty());
      const result = await state.run({ operation, occurredAtUtc, ...fields });
      assert.equal(result.status, status);
      assert.deepEqual(result.acquisition, { capability, attempted: true });
      assert.equal(state.calls.length, 1);
      const request = state.calls[0].request;
      const input = requestData(request);
      assert(input.sources.every(item => item.rawText === null));
      const content = (request.input as { content: { type: string }[] }[])[0].content;
      assert.equal(content.some(item => item.type === "input_image"), capability === "MEAL_VISION");
      assert(result.sourceContext.sources.every(source => source.status === "unavailable"));
      assert(result.observations.every(row => row.identityHints.foodName === null));
      accepted(result);
      assert.deepEqual(result.decisions, []);
      assert.deepEqual(state.reads, []);
    }
  });

  it("H04: bare spoon clarification is before extraction even with image; explicit grams reaches actual acquisition", async () => {
    const state = setup(request => ({ ...textReport(request), visualObservations: [{ name: "arroz", region, count: null }] }));
    const blocked = await state.run({ operation, occurredAtUtc, image, text: "uma colher de arroz" });
    assert.equal(blocked.status, "quantity_clarification");
    assert.deepEqual(blocked.acquisition, { capability: null, attempted: false });
    assert.deepEqual(state.calls, []);
    assert.deepEqual(state.reads, []);
    assert(blocked.observations.some(row => row.rawInput === "uma colher de arroz"));
    accepted(blocked);
    const positive = await state.run({ operation, occurredAtUtc, image, text: "40 g de arroz" });
    assert.equal(positive.status, "prepared");
    assert.deepEqual(positive.acquisition, { capability: "MEAL_VISION", attempted: true });
    assert.equal(state.calls.length, 1);
    assert(positive.decisions.every(row => row.materialState === "held"));
    assert(state.reads.length === 0);
  });

  it("preserves a canonical withheld constituent scope alongside its independent sibling in both modalities", async () => {
    // Independent public fixture supplies the exact literal scopes. The
    // provider answers only those authored spans, not parser-derived labels.
    const expected = pairs[0];
    const raw = expected.positive;
    const withheldSpan = { start: expected.owner[0], end: expected.ingredient[1] };
    const siblingSpan = { start: expected.sibling[0], end: expected.sibling[1] };
    // Only the lexical roles for the affected constituent are required here.
    // A food_variant alias for the literal sibling changes the independent
    // hypothesis/evidence contract; exercise that same input separately below.
    const affectedRoles = roles.filter(entry => entry.term === "Café" || entry.term === "açúcar");
    for (const modality of ["text", "audio_transcript"] as const) {
      const answer = (request: AiProviderTextRequest) => ({
        ...empty(),
        textualOccurrences: [withheldSpan, siblingSpan].map(span => ({
          sourceRef: requestData(request).sources[0].sourceRef, span,
        })),
      });
      const originalTurn = { operation, occurredAtUtc, ...(modality === "text" ? { text: raw } :
        { audio: { sourceRef: "public-affected-audio", transcript: raw, confidence: 0.61 } }) };
      const state = setup(answer);
      state.deps.lexicon = { async load() { return affectedRoles; } };
      state.enableProvisional();
      const result = await state.run(originalTurn);
      assert.equal(result.status, "quantity_clarification");
      assert.deepEqual(result.acquisition, { capability: "MEAL_TEXT", attempted: true });
      assert.equal(state.calls.length, 1);
      assert.deepEqual(state.reads, []);
      assert.equal(state.provisionalCalls, 0);
      assert.deepEqual(result.decisions, []);
      const original = result.sourceContext.sources[0];
      assert.equal(original.rawText, raw);
      assert.equal(result.observations.length, 2);
      const [withheld, sibling] = result.observations;
      const canonical = await diagnoseFoodMaterialClarificationEvidence({
        rawText: raw, sourceRef: original.sourceRef, modality, ownerUserId: 7,
        lexiconRevision: "lex", now: new Date(occurredAtUtc),
        ...(modality === "audio_transcript" ? { transcriptionConfidence: 0.61 } : {}),
      }, createPinnedLinguisticReader(affectedRoles, { ownerUserId: 7, revision: "lex", lexicalAtUtc: occurredAtUtc }));
      assert(!canonical.ok && "affected" in canonical);
      assert.equal(canonical.affected.length, 1);
      assert.equal(withheld.observationId, canonical.affected[0].observationId);
      assert.deepEqual(withheld.surfaceSpan, { sourceRef: original.sourceRef, span: withheldSpan, region: null });
      assert.deepEqual(withheld.sourceScopes, [withheld.surfaceSpan]);
      assert.equal(withheld.rawInput, raw);
      assert.equal(withheld.modality, modality);
      assert.equal(withheld.unresolvedReason, "unknown_surface");
      assert.equal(withheld.identityHints.foodName, null);
      assert.deepEqual([withheld.quantityHints.value, withheld.quantityHints.unit], [null, null]);
      assert.deepEqual(withheld.evidence, []);
      assert.deepEqual(withheld.materialClaims, []);
      assert.equal(sibling.rawInput, raw);
      assert.deepEqual(sibling.surfaceSpan.span, siblingSpan);
      assert.deepEqual([sibling.quantityHints.value, sibling.quantityHints.unit], [100, "ml"]);
      assert.deepEqual(sibling.materialClaims, []);
      accepted(result);

      // Preserve the original full-role fixture as a discriminating negative.
      // ADR R5 forbids a producer's catalog origin as original-source evidence
      // and alternatives lacking their own evidence; R4's S2 food_variant
      // hypothesis for "leite" remains intact rather than being laundered.
      const conflicting = setup(answer);
      conflicting.deps.lexicon = { async load() { return roles; } };
      conflicting.enableProvisional();
      const rejected = await conflicting.run(originalTurn);
      assert.equal(rejected.status, "invalid_acquisition");
      assert.deepEqual(rejected.acquisition, { capability: null, attempted: false });
      assert.deepEqual(conflicting.calls, []);
      assert.deepEqual(conflicting.reads, []);
      assert.equal(conflicting.provisionalCalls, 0);
      assert.deepEqual(rejected.decisions, []);
      assert.deepEqual(rejected.observations.map(row => [row.observationId, row.surfaceSpan]),
        result.observations.map(row => [row.observationId, row.surfaceSpan]));
      const [retained, lexicalSibling] = rejected.observations;
      assert.deepEqual(retained, withheld);
      const originalWithFullRoles = await diagnoseFoodMaterialClarificationEvidence({
        rawText: raw, sourceRef: original.sourceRef, modality, ownerUserId: 7,
        lexiconRevision: "lex", now: new Date(occurredAtUtc),
        ...(modality === "audio_transcript" ? { transcriptionConfidence: 0.61 } : {}),
      }, createPinnedLinguisticReader(roles, { ownerUserId: 7, revision: "lex", lexicalAtUtc: occurredAtUtc }));
      assert(!originalWithFullRoles.ok && "affected" in originalWithFullRoles);
      const lexicalR4 = originalWithFullRoles.observations[0];
      assert.equal(lexicalSibling.observationId, lexicalR4.observationId);
      assert.deepEqual(lexicalSibling.evidence, lexicalR4.evidence);
      assert.deepEqual(lexicalSibling.alternatives, lexicalR4.alternatives);
      assert(lexicalSibling.evidence.some(item => item.origin === "catalog" && item.field === "identity.foodName"));
      assert(lexicalSibling.alternatives.some(item => item.evidenceIds.length === 0));
      assert.equal(parseFoodMultisourceMaterialObservationBatch(rejected.observations, rejected.sourceContext).ok, false);
    }
  });

  it("H04: a literal bare spoon in a canonical withheld scope blocks before mixed-source extraction", async () => {
    const raw = "uma colher de arroz com açúcar; 40 g de manga";
    const affectedSpan = { start: 0, end: 30 };
    const siblingSpan = { start: 32, end: 45 };
    // This public fixture's material scope is intentionally unproved; the
    // existing producer must actually expose that exact scope, not a mock.
    assert.equal(raw.slice(affectedSpan.start, affectedSpan.end), "uma colher de arroz com açúcar");
    assert.equal(raw.slice(siblingSpan.start, siblingSpan.end), "40 g de manga");
    const r4 = await diagnoseFoodMaterialClarificationEvidence({
      rawText: raw, sourceRef: "public-withheld-spoon-proof", modality: "text", ownerUserId: 7,
      lexiconRevision: "lex", now: new Date(occurredAtUtc),
    }, createPinnedLinguisticReader(roles, { ownerUserId: 7, revision: "lex", lexicalAtUtc: occurredAtUtc }));
    assert(!r4.ok && "affected" in r4);
    assert.deepEqual(r4.affected.map(row => row.surfaceSpan.span), [affectedSpan]);
    assert.equal(r4.affected[0].pendingObservation, undefined);
    assert.deepEqual(r4.observations.map(row => row.surfaceSpan.span), [siblingSpan]);
    // The actual canonical quantity grammar sees a bare spoon in this
    // literal source scope. No quantity value is claimed by the R5 row.
    const slots: FoodQuantitySourceSpans = {};
    const quantity = readQuantity(raw.slice(affectedSpan.start, affectedSpan.end), [], true, slots);
    assert(isUnqualifiedSpoonUnit(quantity.unit));
    assert(slots.quantity);

    for (const modality of ["text", "audio_transcript"] as const) {
      const state = setup(request => ({
        ...empty(),
        textualOccurrences: [affectedSpan, siblingSpan].map(span => ({
          sourceRef: requestData(request).sources[0].sourceRef, span,
        })),
        visualObservations: [{ name: "manga", region, count: null }],
      }));
      state.deps.lexicon = { async load() { return roles; } };
      state.enableProvisional();
      const blocked = await state.run({ operation, occurredAtUtc, image, ...(modality === "text" ? { text: raw } :
        { audio: { sourceRef: "public-spoon-audio", transcript: raw, confidence: 0.61 } }) });
      assert.equal(blocked.status, "quantity_clarification");
      assert.deepEqual(blocked.acquisition, { capability: null, attempted: false });
      assert.deepEqual(state.calls, []);
      assert.deepEqual(state.reads, []);
      assert.equal(state.provisionalCalls, 0);
      assert.deepEqual(blocked.decisions, []);
      const source = blocked.sourceContext.sources.find(item => item.rawText === raw);
      assert(source);
      const scalar = blocked.observations.filter(row => row.surfaceSpan.sourceRef === source.sourceRef);
      assert.equal(scalar.length, 2);
      const [withheld, sibling] = scalar;
      assert.deepEqual(withheld.surfaceSpan.span, affectedSpan);
      assert.equal(withheld.unresolvedReason, "unknown_surface");
      assert.equal(withheld.identityHints.foodName, null);
      assert.deepEqual([withheld.quantityHints.value, withheld.quantityHints.unit], [null, null]);
      assert.deepEqual(withheld.evidence, []);
      assert.deepEqual(withheld.materialClaims, []);
      assert.deepEqual(sibling.surfaceSpan.span, siblingSpan);
      assert.deepEqual([sibling.quantityHints.value, sibling.quantityHints.unit], [40, "g"]);
      assert(blocked.sourceContext.sources.some(item => item.origin === "vision" && item.status === "unavailable"));
      accepted(blocked);
    }
    // Same actual capability executor remains reachable with an explicit
    // measured source. No vacuous suppression of all mixed-source requests.
    const positive = setup(request => ({ ...textReport(request), visualObservations: [{ name: "manga", region, count: null }] }));
    const reached = await positive.run({ operation, occurredAtUtc, image, text: "40 g de manga" });
    assert.equal(reached.status, "prepared");
    assert.deepEqual(reached.acquisition, { capability: "MEAL_VISION", attempted: true });
    assert.equal(positive.calls.length, 1);
    assert.equal(reached.observations.length, 2);
    const scalarSource = reached.sourceContext.sources.find(item => item.origin === "text");
    const imageSource = reached.sourceContext.sources.find(item => item.origin === "vision");
    assert(scalarSource && imageSource);
    assert.deepEqual(reached.observations.map(row => row.surfaceSpan), [
      { sourceRef: scalarSource.sourceRef, span: { start: 0, end: "40 g de manga".length }, region: null },
      { sourceRef: imageSource.sourceRef, span: null, region },
    ]);
    assert.equal(reached.decisions.length, 2);
    assert.deepEqual(reached.decisions.flatMap(row => row.observationIds).sort(),
      reached.observations.map(row => row.observationId).sort());
    assert(reached.decisions.every(row => row.materialState === "held"));
    assert.deepEqual(positive.reads, []);
    accepted(reached);
  });

  it("OCR and visual count are source-grounded unverified reports, never consumed quantity", async () => {
    const state = setup(() => ({
      ...empty(),
      ocrBlocks: [{ rawText: "cevada 300 g", region, identitySpan: { start: 0, end: 6 },
        packageMeasureSpan: { start: 7, end: 12 }, packageUnitSpan: { start: 11, end: 12 } }],
      visualObservations: [{ name: "garrafa", region: { x: 0.5, y: 0.5, width: 0.5, height: 0.5 }, count: 2 }],
    }));
    const result = await state.run({ operation, occurredAtUtc, image });
    assert.equal(result.status, "prepared");
    accepted(result);
    const ocrRow = result.observations.find(item => item.rawInput === "cevada 300 g")!;
    assert.equal(ocrRow.identityHints.foodName, "cevada");
    assert.equal(ocrRow.quantityHints.visiblePackageQuantity, 300);
    assert.equal(ocrRow.quantityHints.visiblePackageUnit, "g");
    assert.equal(ocrRow.quantityHints.value, null);
    assert(ocrRow.evidence.every(e => e.origin === "ocr" && !e.verified));
    const visual = result.observations.find(row => row.rawInput === null)!;
    assert.equal(visual.quantityHints.value, 2);
    assert.equal(visual.quantityHints.unit, "un");
    const ocrSource = result.sourceContext.sources.find(s => s.origin === "ocr")!;
    assert(ocrSource.origin === "ocr" && ocrSource.status === "available");
    assert(result.sourceContext.sources.some(source => source.sourceRef === ocrSource.mediaSourceRef && source.origin === "vision"));
    assert.equal(result.sourceContext.associations.length, 0);
    assert(result.decisions.every(item => item.materialState === "held" && item.nutrition.consumed === null && item.quantity.grams === null));
    assert.deepEqual(state.reads, []);
  });

  it("provider mismatch and malformed payload never fall back to a fabricated observation", async () => {
    const extra = setup(req => ({ ...textReport(req),
      textualOccurrences: [{ sourceRef: "foreign-source", span: { start: 0, end: 99 } }] }));
    const mismatch = await extra.run({ operation, occurredAtUtc, text: "40 g de arroz" });
    assert.equal(mismatch.status, "source_conflict");
    assert.deepEqual(mismatch.decisions, []);
    assert.deepEqual(extra.reads, []);
    assert(mismatch.observations.every(row => row.rawInput === "40 g de arroz"));
    const malformed = setup(() => ({ items: [{ estimatedCalories: 100 }] }));
    const rejected = await malformed.run({ operation, occurredAtUtc, image });
    assert.equal(rejected.status, "provider_unavailable");
    assert.equal(malformed.calls.length, 1);
    assert.deepEqual(rejected.decisions, []);
    accepted(rejected);
  });

  it("H05: matched reached provisional callback on text/transcript with explicit policy; semantic catalog remains #1306", async () => {
    for (const fields of [{ text: "20 g de queijo" }, { audio: { sourceRef: "audio", transcript: "20 g de queijo" } }]) {
      const suppressed = setup();
      suppressed.enableProvisional();
      suppressed.deps.skipCommercialNutritionSearch = true;
      const a = await suppressed.run({ operation, occurredAtUtc, ...fields });
      assert.equal(a.status, "prepared");
      assert.equal(suppressed.provisionalCalls, 0);
      assert.deepEqual(suppressed.reads, ["local:queijo", "pending:queijo"]);
      const allowed = setup();
      allowed.enableProvisional();
      allowed.deps.skipCommercialNutritionSearch = false;
      const b = await allowed.run({ operation, occurredAtUtc, ...fields });
      assert.equal(b.status, "prepared");
      assert.equal(allowed.provisionalCalls, 1);
      assert.deepEqual(allowed.reads, suppressed.reads);
    }
  });
  it("pins event time separately from the authority clock and does not turn a regional serving into grams", async () => {
    const state = setup();
    state.deps.now = new Date("2026-12-29T21:10:00.000Z");
    const supplied = "pratão de meu arroz";
    const result = await state.run({ operation, occurredAtUtc, text: supplied });
    assert(result.observations.some(row => row.rawInput === supplied && row.quantityHints.value === null));
    assert(result.decisions.every(row => row.quantity.grams === null && row.nutrition.consumed === null));
    if (result.status === "prepared")
      assert(result.decisions.every(row => row.scalarProof?.lexicalAtUtc === state.deps.now.toISOString()));
    const input = requestData(state.calls[0].request);
    assert.equal(input.suggestedMealLabel, "Pré-treino");
  });

  it("disabled capability or live usage context cannot instantiate a provider", async () => {
    const state = setup();
    state.disableText();
    const disabled = await state.run({ operation, occurredAtUtc, text: "120 g de pera" });
    assert.equal(disabled.status, "provider_unavailable");
    assert.equal(disabled.acquisition.attempted, false);
    assert.deepEqual(state.calls, []);
    const { runWithAiUsageScope } = await import("../../_core/ai/usageContext");
    const active = setup();
    const result = await runWithAiUsageScope({ userId: 7, conversationId: "synthetic" },
      () => active.run({ operation, occurredAtUtc, text: "120 g de pera" }));
    assert.equal(result.status, "provider_unavailable");
    assert.equal(result.acquisition.attempted, false);
    assert.deepEqual(active.calls, []);
  });

  it("H06: existing HTTP route traverses only canonical message hierarchy into inactive V2", async () => {
    const { default: express } = await import("express");
    const { createServer } = await import("node:http");
    const { registerWhatsAppPublicPostRoute } = await import("../../whatsappPublicRoute");
    const { extractIndexedWhatsAppWebhookMessages } = await import("../whatsapp/webhookUtils");
    const state = setup();
    const observed: { key: string; status: string }[] = [];
    const app = express();
    registerWhatsAppPublicPostRoute(app, {
      runtimeBootId: "synthetic-material-route",
      webhookRateLimit: (_req, _res, next) => next(),
      observeIngress: (_req, _res, next) => next(),
      // This isolated handoff injects an already authenticated synthetic owner
      // at the EXISTING handler seam; it is not Meta authentication or rollout.
      async handle(req, res) {
        for (const item of extractIndexedWhatsAppWebhookMessages(req.body)) {
          const text = item.message.text?.body;
          if (!text) continue;
          const result = await state.run({ operation: {
            ...operation, traceId: "synthetic-route:" + item.key,
          }, occurredAtUtc, text }, 7, { operation: {
            ...operation, traceId: "synthetic-route:0:0:0",
          }, occurredAtUtc, text: "120 g de pera" });
          observed.push({ key: item.key, status: result.status });
        }
        res.status(204).end();
      },
    });
    const server = createServer(app);
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    try {
      const address = server.address();
      assert(address && typeof address !== "string");
      const url = "http://127.0.0.1:" + address.port + "/api/whatsapp/webhook";
      const decoy = { id: "synthetic-decoy", text: { body: "80 g de ameixa" } };
      const acceptedMessage = { id: "synthetic-message", text: { body: "120 g de pera" } };
      const post = (body: unknown) => fetch(url, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      assert.equal((await post({ messages: [decoy], entry: [{ messages: [decoy], changes: [
        { messages: [decoy], value: { other: { messages: [decoy] }, messages: [acceptedMessage] } },
      ] }] })).status, 204);
      assert.equal((await post({ entry: [{ changes: [{ messages: [decoy], value: { other: { messages: [decoy] } } }] }] })).status, 204);
      assert.deepEqual(observed, [{ key: "0:0:0", status: "prepared" }]);
      assert.equal(state.calls.length, 1);
      assert(!JSON.stringify(state.calls).includes("ameixa"));
      assert.equal(v1.mock.calls.length, 0);
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });

});
