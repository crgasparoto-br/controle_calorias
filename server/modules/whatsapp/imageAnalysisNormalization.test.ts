import { beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import {
  assertImageWithinAnalysisBudget,
  normalizeImageForAnalysis,
  normalizeVerifiedInlineImage,
  resolveSharpRuntimeBudget,
} from "./imageAnalysisNormalization";

describe("normalizeImageForAnalysis", () => {
  it("limita cache e concorrência do Sharp apenas em runtime com pouca memória", () => {
    expect(resolveSharpRuntimeBudget(512 * 1024 * 1024)).toEqual({
      cacheMemoryMb: 8,
      cacheFiles: 0,
      cacheItems: 16,
      concurrency: 1,
    });
    expect(resolveSharpRuntimeBudget(1024 * 1024 * 1024)).toBeNull();
    expect(resolveSharpRuntimeBudget(null)).toBeNull();
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("aplica a orientação EXIF na cópia enviada à visão e remove a orientação pendente", async () => {
    const source = await sharp({
      create: {
        width: 4,
        height: 2,
        channels: 3,
        background: { r: 220, g: 180, b: 120 },
      },
    })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const original = Buffer.from(source);

    const result = await normalizeImageForAnalysis(source, "image/jpeg");
    const metadata = await sharp(result.buffer).metadata();

    expect(result.normalized).toBe(true);
    expect(result.mimeType).toBe("image/jpeg");
    expect(metadata.width).toBe(2);
    expect(metadata.height).toBe(4);
    expect(metadata.orientation).toBeUndefined();
    expect(source.equals(original)).toBe(true);
    expect(result.buffer.equals(source)).toBe(false);
  });

  it.each(["jpeg", "png", "webp"] as const)("usa o mesmo formato do codec (%s) sem ampliar a admissão estrita", async format => {
    const source = await sharp({ create: { width: 4, height: 2, channels: 3, background: "black" } })
      .toFormat(format).toBuffer();
    const mimeType = `image/${format}`;
    const legacyMime = ` IMAGE/${format.toUpperCase()} ; charset=binary`;
    const legacy = await normalizeImageForAnalysis(source, legacyMime);
    expect(legacy).toMatchObject({ mimeType, normalized: true });
    expect(await sharp(legacy.buffer).metadata()).toMatchObject({ format, width: 4, height: 2 });
    await expect(assertImageWithinAnalysisBudget(source, legacyMime)).resolves.toBeUndefined();
    await expect(normalizeVerifiedInlineImage(source, legacyMime)).rejects.toThrow("invalid_inline_image");
    const strict = await normalizeVerifiedInlineImage(source, mimeType);
    expect(strict).toMatchObject({ mimeType, normalized: true });
    expect(await sharp(strict.buffer).metadata()).toMatchObject({ format, width: 4, height: 2 });
    const unsupportedMime = "image/jpg";
    await expect(normalizeImageForAnalysis(source, unsupportedMime)).resolves.toEqual({
      buffer: source, mimeType: unsupportedMime, normalized: false,
    });
    await expect(normalizeVerifiedInlineImage(source, unsupportedMime)).rejects.toThrow("invalid_inline_image");
  });

  it("mantém o payload original quando o tipo não é uma imagem normalizável", async () => {
    const source = Buffer.from("audio-payload");

    await expect(
      normalizeImageForAnalysis(source, "audio/ogg")
    ).resolves.toEqual({
      buffer: source,
      mimeType: "audio/ogg",
      normalized: false,
    });
  });

  it("rejeita imagem acima do orçamento no preflight antes da transformação", async () => {
    const source = await sharp({
      create: {
        width: 4_100,
        height: 4_100,
        channels: 3,
        background: { r: 1, g: 2, b: 3 },
      },
    }).jpeg({ quality: 70 }).toBuffer();

    await expect(assertImageWithinAnalysisBudget(source, "image/jpeg"))
      .rejects.toThrow("image_too_many_pixels");
  });

  it("falha de forma controlada quando a imagem excede o orçamento de pixels", async () => {
    const source = await sharp({
      create: {
        width: 4_100,
        height: 4_100,
        channels: 3,
        background: { r: 1, g: 2, b: 3 },
      },
    }).jpeg({ quality: 70 }).toBuffer();

    await expect(normalizeImageForAnalysis(source, "image/jpeg"))
      .rejects.toThrow("image_too_many_pixels");
  });
});
