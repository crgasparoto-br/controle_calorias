/** Canonical original-source admission shape and digest, without executor,
 * nutrition lookup, context persistence or legacy resolver dependencies. */
import { createHash } from "node:crypto";
import { z } from "zod";
import { FOOD_CONTRACT_LIMITS } from "./contracts";
import { opaqueId } from "./schemaShared";
import { foodOperationEnvelopeSchema } from "./schemas";
import type { MaterialContextReader } from "./materialAcquisitionContext";

const operationSchema = foodOperationEnvelopeSchema.omit({ contextSources: true });
const textInput = z.string().min(1).max(FOOD_CONTRACT_LIMITS.rawText).refine(value => value.trim().length > 0);
const ownerSourceRef = opaqueId(160).refine(ref => !ref.includes("://"));
export const originalSourceDigestSchema = z.string().regex(/^[0-9a-f]{64}$/);
export const sourceTurnSchema = z.strictObject({
  operation: operationSchema,
  occurredAtUtc: z.iso.datetime(),
  text: textInput.optional(),
  audio: z.strictObject({
    sourceRef: ownerSourceRef,
    transcript: textInput.nullable(),
    confidence: z.number().finite().min(0).max(1).nullable().optional(),
    // Inline bytes are admitted only by a native Web or verified WhatsApp audio grant; derived
    // transcription must not be supplied by its caller.
    inline: z.strictObject({ base64: z.string().min(1), mimeType: z.string().min(1), fileName: z.string().optional() }).optional(),
  }).refine(audio => (audio.transcript !== null || audio.confidence == null) &&
      (!audio.inline || audio.transcript === null && audio.confidence === undefined)).optional(),
  image: z.strictObject({
    sourceRef: ownerSourceRef,
    // Previous authenticated media admission supplies a normalized inline image;
    // no upload, external URL retrieval, or byte-level OCR is done here.
    analysisDataUrl: z.string().max(12_000_000)
      .regex(/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/u).optional(),
    // The native image grant instead carries the exact original submission.
    // The analysis copy is derived after the independently bound readback.
    inline: z.strictObject({ base64: z.string().min(1).max(12_000_000),
      mimeType: z.string().min(1), fileName: z.string().optional() }).optional(),
  }).refine(image => (image.analysisDataUrl !== undefined) !== (image.inline !== undefined)).optional(),
});
export type SourceTurn = z.infer<typeof sourceTurnSchema>;
/** This reader is the external authenticated source boundary: it reads the
 * original turn and its already recorded digest, not caller observations or
 * declarations of authority. Until a real channel supplies this read, the
 * inactive operation has no source admission. */
export type MaterialOriginalTurnReader = Readonly<{
  readOriginalTurn(scope: { ownerUserId: number; traceId: string; conversationRef: string; turnRef: string; admissionAtUtc: string }):
    Promise<{ original: unknown; sha256: string } | null>;
}>;
export function materialSourceRef(turn: SourceTurn, purpose: string) {
  return `acq:${createHash("sha256").update(JSON.stringify([
    turn.operation.ownerUserId, turn.operation.traceId, purpose,
  ])).digest("hex")}`;
}
export function digestOriginalMaterialTurn(original: unknown): string {
  const checked = sourceTurnSchema.parse(original);
  // Shape-normalized property order only; no source-string rewrite, inferred
  // value, media re-encoding or confidence omission. Includes all turn IDs,
  // original source refs, raw text/transcript, inline audio/image and confidence.
  return createHash("sha256").update(JSON.stringify(checked)).digest("hex");
}
/** Verified channel adapters provide these existing acquisition ports; the
 * canonical acquireMaterialTurn entrypoint remains the sole execution owner. */
export type AdmittedMaterialTurn = Readonly<{
  status: "admitted";
  original: SourceTurn;
  authenticatedOwnerUserId: number;
  sourceReader: MaterialOriginalTurnReader;
  contextReader: MaterialContextReader;
  now: Date;
}>;
