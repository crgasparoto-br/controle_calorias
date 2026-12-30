import sharp from "sharp";
import { z } from "zod";
import { detectCgroupMemoryLimitBytes } from "../../_core/runtimeResourceDiagnostics";

const MIB = 1024 * 1024;
const CONSTRAINED_RUNTIME_LIMIT_BYTES = 768 * MIB;

export function resolveSharpRuntimeBudget(memoryLimitBytes: number | null) {
  if (!memoryLimitBytes || memoryLimitBytes > CONSTRAINED_RUNTIME_LIMIT_BYTES) {
    return null;
  }
  return { cacheMemoryMb: 8, cacheFiles: 0, cacheItems: 16, concurrency: 1 };
}

const sharpRuntimeBudget = resolveSharpRuntimeBudget(detectCgroupMemoryLimitBytes());
if (sharpRuntimeBudget) {
  sharp.cache({
    memory: sharpRuntimeBudget.cacheMemoryMb,
    files: sharpRuntimeBudget.cacheFiles,
    items: sharpRuntimeBudget.cacheItems,
  });
  sharp.concurrency(sharpRuntimeBudget.concurrency);
}

// Keep the decoded working copy bounded for the 512 MiB production runtime.
// Typical WhatsApp phone photos (including 12 MP captures) remain supported;
// oversized uploads fail closed and are answered by the webhook fallback.
const MAX_INPUT_PIXELS = 16_000_000;
// Media-format authority is the technical codec's actual output format,
// not a separate membership list and encoding decision.
const imageAnalysisFormatSchema = z.enum(["jpeg", "png", "webp"]);
function imageAnalysisFormat(mimeType: string) {
  const parsed = imageAnalysisFormatSchema.safeParse(
    mimeType.startsWith("image/") ? mimeType.slice("image/".length) : null);
  return parsed.success ? parsed.data : null;
}

type NormalizedImageForAnalysis = {
  buffer: Buffer;
  mimeType: string;
  normalized: boolean;
};

function normalizeMimeType(mimeType: string) {
  return (
    mimeType.split(";", 1)[0]?.trim().toLowerCase() ||
    "application/octet-stream"
  );
}

export async function assertImageWithinAnalysisBudget(
  buffer: Buffer,
  mimeType: string
): Promise<void> {
  const normalizedMimeType = normalizeMimeType(mimeType);
  if (!imageAnalysisFormat(normalizedMimeType)) return;

  try {
    await sharp(buffer, {
      failOn: "error",
      limitInputPixels: MAX_INPUT_PIXELS,
    }).metadata();
  } catch (error) {
    if (error instanceof Error && /pixel limit/i.test(error.message)) {
      throw new Error("image_too_many_pixels");
    }
  }
}

/**
 * Re-encodes only the analysis copy so EXIF orientation is applied before the
 * vision provider receives the image. The original bytes remain untouched for
 * auditability and media persistence.
 */
export async function normalizeImageForAnalysis(
  buffer: Buffer,
  mimeType: string
): Promise<NormalizedImageForAnalysis> {
  const normalizedMimeType = normalizeMimeType(mimeType);
  const format = imageAnalysisFormat(normalizedMimeType);
  if (format === null) {
    return { buffer, mimeType, normalized: false };
  }

  try {
    const result = await sharp(buffer, {
      failOn: "error",
      limitInputPixels: MAX_INPUT_PIXELS,
    })
      .rotate()
      .toFormat(format)
      .toBuffer({ resolveWithObject: true });

    return {
      buffer: result.data,
      mimeType: normalizedMimeType,
      normalized: true,
    };
  } catch (error) {
    if (error instanceof Error && /pixel limit/i.test(error.message)) {
      throw new Error("image_too_many_pixels");
    }
    // Keep the existing inline path available when a provider returns an
    // unusual but still downloadable image payload. The vision layer remains
    // responsible for rejecting content it cannot parse safely.
    return { buffer, mimeType, normalized: false };
  }
}

export type { NormalizedImageForAnalysis };

/** APNG animation is not reliably exposed as pages by sharp's PNG
 * metadata. Walk the bounded PNG container before decoding; the actual
 * pixel/CRC/codec validation still belongs to sharp. */
function isStaticPngContainer(buffer: Buffer): boolean {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (buffer.length < signature.length || !buffer.subarray(0, 8).equals(signature)) return false;
  let offset = 8, chunks = 0, seenHeader = false, seenPalette = false, seenData = false, dataEnded = false;
  while (offset < buffer.length) {
    // Each chunk has length, four-byte type, data and CRC. Bound the work
    // even for an input with thousands of zero-length auxiliary chunks.
    if (++chunks > 10_000 || buffer.length - offset < 12) return false;
    const length = buffer.readUInt32BE(offset);
    if (length > buffer.length - offset - 12) return false;
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    if (!/^[A-Za-z]{4}$/u.test(type) ||
        buffer.subarray(offset + 4, offset + 8).some(byte => byte > 127)) return false;
    const next = offset + 12 + length;
    if (!seenHeader) {
      if (type !== "IHDR" || length !== 13) return false;
      seenHeader = true;
    } else if (type === "IHDR" || type === "acTL" || type === "fcTL" || type === "fdAT") {
      return false;
    } else if (type === "PLTE") {
      if (seenPalette || seenData) return false;
      seenPalette = true;
    } else if (type === "IDAT") {
      if (dataEnded) return false;
      seenData = true;
    } else if (type === "IEND") {
      return seenData && length === 0 && next === buffer.length;
    } else if (seenData) {
      dataEnded = true;
    }
    offset = next;
  }
  return false;
}

/** Strict, inactive native admission: a decoded image must actually match
 * the declared MIME and fit the same bounded analysis codec. The existing
 * lenient WhatsApp fallback is not admissible in this lane. */
export async function normalizeVerifiedInlineImage(buffer: Buffer, mimeType: string): Promise<NormalizedImageForAnalysis> {
  const format = imageAnalysisFormat(mimeType);
  if (format === null || buffer.length === 0 ||
      format === "png" && !isStaticPngContainer(buffer))
    throw new Error("invalid_inline_image");
  const metadata = await sharp(buffer, { failOn: "error", limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  if (metadata.format !== format ||
      !metadata.width || !metadata.height || (metadata.pages ?? 1) !== 1)
    throw new Error("invalid_inline_image");
  const normalized = await normalizeImageForAnalysis(buffer, mimeType);
  if (!normalized.normalized || normalized.mimeType !== mimeType)
    throw new Error("invalid_inline_image");
  return normalized;
}
