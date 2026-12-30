/** Data-only transport seam for the INACTIVE acquisition. The capability
 * executor remains real; this adapter has no SDK, network client, effectful
 * callback, environment lookup, or credential. No caller-provided factory can
 * get through this handle. Live dispatch requires separate authorized wiring
 * to the existing usage gate, not a switch on this fixture.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import type { AiProvider, AiProviderTextRequest } from "../../_core/aiProvider";
import type { AiProviderFactoryMap } from "../../_core/ai/providerResolver";
import type { FoodExternalLookup } from "./knowledgeRead";

const fixtureSchema = z.strictObject({
  // Only capability selectors; actual environment and credentials are never
  // accepted. The real config resolver owns provider/model compatibility.
  selectors: z.strictObject({
    AI_MEAL_TEXT_PROVIDER: z.enum(["openai", "gemini"]).optional(),
    AI_MEAL_TEXT_MODEL: z.string().min(1).max(200).optional(),
    AI_MEAL_VISION_PROVIDER: z.enum(["openai", "gemini"]).optional(),
    AI_MEAL_VISION_MODEL: z.string().min(1).max(200).optional(),
    AI_TRANSCRIPTION_PROVIDER: z.enum(["openai"]).optional(),
    AI_TRANSCRIPTION_MODEL: z.string().min(1).max(200).optional(),
  }),
  reports: z.array(z.string().max(500_000)).min(1).max(8),
  transcripts: z.array(z.string().max(500_000)).min(1).max(8).optional(),
  enableTranscription: z.boolean().optional(),
  enableText: z.boolean().optional(),
  enableVision: z.boolean().optional(),
  /** The only provisional external fixture is an explicit local miss. */
  provisionalMiss: z.boolean().optional(),
});
type Fixture = z.input<typeof fixtureSchema>;
export type MaterialSyntheticTransport = Readonly<{ kind: "synthetic-material-acquisition" }>;
type Dispatch = {
  factories: AiProviderFactoryMap;
  configuration: NodeJS.ProcessEnv;
  externalLookup?: FoodExternalLookup;
};
const dispatchByHandle = new WeakMap<MaterialSyntheticTransport, Dispatch>();

export function createMaterialSyntheticTransport(input: Fixture) {
  const fixture = fixtureSchema.parse(input);
  const reports = [...fixture.reports];
  const transcripts = [...(fixture.transcripts ?? [])];
  let cursor = 0, audioCursor = 0, provisionalCalls = 0;
  const calls: Array<{ provider: string; request: AiProviderTextRequest }> = [];
  const audioCalls: Array<{ provider: string; model: string; mimeType: string; size: number; sha256: string }> = [];
  // These strings are presence-only fixture markers scoped to configResolver.
  // They never enter process.env, a network client, or a provider request.
  const configuration = {
    ...fixture.selectors,
    AI_MEAL_TEXT_MAX_ATTEMPTS: "1",
    AI_MEAL_VISION_MAX_ATTEMPTS: "1",
    AI_TRANSCRIPTION_MAX_ATTEMPTS: "1",
    AI_TRANSCRIPTION_FALLBACK_ENABLED: "false",
    ...(fixture.transcripts === undefined || fixture.enableTranscription === false ? { AI_TRANSCRIPTION_PROVIDER: "disabled" } : {}),
    ...(fixture.enableText === false ? { AI_MEAL_TEXT_PROVIDER: "disabled" } : {}),
    ...(fixture.enableVision === false ? { AI_MEAL_VISION_PROVIDER: "disabled" } : {}),
    OPENAI_API_KEY: "local-fixture-no-credential",
    GEMINI_API_KEY: "local-fixture-no-credential",
  };
  // The internal boundaries are ordinary structural providers, but only data
  // is read. No arbitrary method or injected callback can execute in dispatch.
  const provider = (name: string): AiProvider => ({
    async createTextResponse(request) {
      const outputText = reports[cursor++];
      if (outputText === undefined) throw new Error("Synthetic report exhausted");
      calls.push({ provider: name, request: structuredClone(request) });
      return { id: `local-fixture-${cursor}`, outputText, raw: null };
    },
    async createEmbeddings() { throw new Error("Synthetic fixture: unsupported operation"); },
    async createAudioTranscription(request) {
      audioCalls.push({ provider: name, model: request.model, mimeType: request.file.type, size: request.file.size,
        sha256: createHash("sha256").update(new Uint8Array(await request.file.arrayBuffer())).digest("hex") });
      const text = transcripts[audioCursor++];
      if (text === undefined) throw new Error("Synthetic transcript exhausted");
      return { task: "transcribe", text, raw: null };
    },
    async createImageGeneration() { throw new Error("Synthetic fixture: unsupported operation"); },
  });
  const handle: MaterialSyntheticTransport = Object.freeze({ kind: "synthetic-material-acquisition" });
  dispatchByHandle.set(handle, {
    factories: Object.freeze({ openai: () => provider("openai"), gemini: () => provider("gemini"),
      "openai-compatible": () => { throw new Error("Synthetic fixture: unsupported provider"); } }),
    configuration: Object.freeze(configuration),
    ...(fixture.provisionalMiss ? { externalLookup: async () => { provisionalCalls++; return null; } } : {}),
  });
  return { handle, observedRequests: () => structuredClone(calls),
    observedAudioRequests: () => structuredClone(audioCalls), observedProvisionalCalls: () => provisionalCalls };
}

/** Only this module's own data-only handle can enter the inactive executor. */
export function consumeMaterialSyntheticTransport(handle: MaterialSyntheticTransport): Dispatch | null {
  const dispatch = dispatchByHandle.get(handle);
  if (!dispatch) return null;
  dispatchByHandle.delete(handle);
  return dispatch;
}
