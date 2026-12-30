/** Read-only, one-shot native Web source admission. Canonical R5
 * materialAcquisition owns all execution; no upload, draft, history inference,
 * user-supplied identity or alternate resolver. */
import { readNativeWebDraftGrant, isNativeWebDraftGrantActive,
  type NativeWebDraftGrant } from "../meals/processDraftHandler";
import { FOOD_OPERATION_ENVELOPE_SCHEMA_VERSION } from "./contracts";
import { foodOperationEnvelopeSchema, type FoodOperationEnvelope } from "./schemas";
import { digestOriginalMaterialTurn, sourceTurnSchema, type AdmittedMaterialTurn } from "./materialAcquisitionSource";
import type { MaterialContextReader, MaterialContextScope } from "./materialAcquisitionContext";

type NativeWebBinding = Readonly<{
  grant: NativeWebDraftGrant;
  contextReader: MaterialContextReader;
  /** Derived from the original admitted source, not the public marker on a grant. */
  admitsText: boolean;
  admitsInlineAudio: boolean;
  admitsInlineImage: boolean;
}>;
const nativeReaders = new WeakMap<object, NativeWebBinding>();
export function nativeWebBindingForReader(reader: object) {
  // Retain the marker on a retained reader after native lifetime ends.
  // It cannot downgrade into the general inactive path.
  return nativeReaders.get(reader) ?? null;
}

type NativeWebDependencies = {
  revisions: FoodOperationEnvelope["revisions"];
  contextReader: MaterialContextReader;
};

export function prepareInactiveNativeWebText(grant: NativeWebDraftGrant, deps: NativeWebDependencies): AdmittedMaterialTurn {
  return prepareInactiveNativeWebSource(grant, deps, "text");
}

export function prepareInactiveNativeWebAudio(grant: NativeWebDraftGrant, deps: NativeWebDependencies): AdmittedMaterialTurn {
  return prepareInactiveNativeWebSource(grant, deps, "audio");
}

export function prepareInactiveNativeWebImage(grant: NativeWebDraftGrant, deps: NativeWebDependencies): AdmittedMaterialTurn {
  return prepareInactiveNativeWebSource(grant, deps, "image");
}

export function prepareInactiveNativeWebMixed(grant: NativeWebDraftGrant, deps: NativeWebDependencies): AdmittedMaterialTurn {
  return prepareInactiveNativeWebSource(grant, deps, "mixed");
}

function prepareInactiveNativeWebSource(grant: NativeWebDraftGrant, deps: NativeWebDependencies,
  modality: "text" | "audio" | "image" | "mixed"): AdmittedMaterialTurn {
  const native = readNativeWebDraftGrant(grant);
  if (!native || (modality === "mixed" ? native.modality !== "caption" && native.modality !== "multimodal" :
      native.modality !== modality)) throw new TypeError("Native Web draft source unavailable");
  const { ownerUserId, requestRef, receivedAtMs, timeZone } = native;
  const at = new Date(receivedAtMs).toISOString();
  const traceId = `web-material:${requestRef}`;
  const scope = Object.freeze({ ownerUserId, traceId,
    conversationRef: `${traceId}:standalone`, turnRef: `${traceId}:turn` });
  const operation = foodOperationEnvelopeSchema.omit({ contextSources: true }).parse({
    ...scope, schemaVersion: FOOD_OPERATION_ENVELOPE_SCHEMA_VERSION,
    idempotencyKey: traceId, effectiveTimeZone: timeZone,
    revisions: structuredClone(deps.revisions), mealOperation: null,
  });
  const original = sourceTurnSchema.parse({ operation, occurredAtUtc: at,
    ...("text" in native ? { text: native.text } : {}),
    ...("audio" in native ? { audio: { sourceRef: `${traceId}:audio`, transcript: null, inline: native.audio } } : {}),
    ...("image" in native ? { image: { sourceRef: `${traceId}:image`, inline: native.image } } : {}),
  });
  const sha256 = digestOriginalMaterialTurn(original);
  const sameScope = (offered: MaterialContextScope) =>
    offered.ownerUserId === scope.ownerUserId && offered.traceId === scope.traceId &&
    offered.conversationRef === scope.conversationRef && offered.turnRef === scope.turnRef;
  const assertActive = () => {
    if (!isNativeWebDraftGrantActive(grant, ownerUserId)) throw new TypeError("Native Web draft authority lost");
  };
  const readContext = deps.contextReader.readSource.bind(deps.contextReader);
  let consumed = false, admitted = false;
  const contextReads = new Set<string>();
  const sourceReader = Object.freeze<AdmittedMaterialTurn["sourceReader"]>({
    async readOriginalTurn(offered) {
      if (consumed) return null;
      consumed = true;
      if (!sameScope(offered) || offered.admissionAtUtc !== at) return null;
      assertActive();
      admitted = true;
      return { original: structuredClone(original), sha256 };
    },
  });
  const contextReader = Object.freeze<MaterialContextReader>({
    async readSource(key, offered, now, turnAt) {
      assertActive();
      if (!admitted || !sameScope(offered) || now.toISOString() !== at || turnAt.toISOString() !== at ||
          contextReads.has(key)) return { entries: null };
      contextReads.add(key);
      // This is one standalone Web submission, not a durable conversation.
      // Never import WhatsApp or global previous-turn memory.
      if (key === "previousMessage") return { entries: [], nonApplicable: true };
      const result = await readContext(key, { ...scope }, new Date(receivedAtMs), new Date(receivedAtMs));
      assertActive();
      return result;
    },
  });
  assertActive();
  nativeReaders.set(sourceReader, Object.freeze({ grant, contextReader,
    admitsText: original.text !== undefined,
    admitsInlineAudio: original.audio?.inline !== undefined,
    admitsInlineImage: original.image?.inline !== undefined }));
  return Object.freeze({ status: "admitted", original: structuredClone(original),
    authenticatedOwnerUserId: ownerUserId, sourceReader, contextReader,
    get now() { return new Date(receivedAtMs); } });
}
