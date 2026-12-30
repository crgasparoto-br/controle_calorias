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
import { prepareInactiveNativeWebText } from "./materialAcquisitionWeb";
import { createMaterialSyntheticTransport } from "./materialAcquisitionSyntheticTransport";
import type { AdmittedMaterialTurn } from "./materialAcquisitionSource";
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
  function dependencies(admission: AdmittedMaterialTurn, report: "exact" | "empty" = "exact") {
    // Independent test input: the current utterance's single declared whole
    // occurrence, not a parser-derived expected answer. The source ID is
    // determined by the canonical server-owned trace of this actual request.
    const sourceRef = "acq:" + createHash("sha256").update(JSON.stringify([
      admission.authenticatedOwnerUserId, admission.original.operation.traceId, "text",
    ])).digest("hex");
    const transport = createMaterialSyntheticTransport({
      selectors: { AI_MEAL_TEXT_PROVIDER: "openai", AI_MEAL_TEXT_MODEL: "gpt-4.1-mini" },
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
  }
  return { context, lexical, knowledge, prepare, dependencies, transports, noAcquisition };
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
