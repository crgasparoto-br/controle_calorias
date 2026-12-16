/**
 * Manual read-only C4 diagnostic. No production sink, credential, network
 * request, Gate A approval, CI upload or activation is performed here.
 */
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { replaySanitizedFoodShadowEvents } from "../server/modules/foodIntelligenceV2/shadowBaselineReplay";

const MAX_INPUT_BYTES = 8 * 1024 * 1024;

async function main() {
  if (process.argv.length !== 3 || !process.argv[2] || process.argv[2].startsWith("-")) {
    throw new Error("usage: pnpm exec tsx tools/food-v2-shadow-baseline-replay.ts <sanitized-events.json>");
  }
  const path = process.argv[2];
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  let contents: string;
  try {
    const metadata = await file.stat();
    if (!metadata.isFile() || metadata.size < 1 || metadata.size > MAX_INPUT_BYTES) {
      throw new Error("shadow replay input exceeds size/safety limits");
    }
    // Use the same handle and read at most the accepted bytes plus one.
    // This keeps the limit even if the file grows after the metadata check.
    const bytes = Buffer.alloc(MAX_INPUT_BYTES + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, null);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length < 1 || length > MAX_INPUT_BYTES) {
      throw new Error("shadow replay input exceeds size/safety limits");
    }
    contents = bytes.toString("utf8", 0, length);
  } finally {
    await file.close();
  }
  const data: unknown = JSON.parse(contents);
  const report = replaySanitizedFoodShadowEvents(data);
  // Aggregates only; never log raw data, the source path or per-request trace IDs.
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
}

main().catch(() => {
  // Avoid leaking sensitive input or filesystem paths through parse errors.
  process.stderr.write("shadow-baseline-replay: rejected or unavailable sanitized input\n");
  process.exitCode = 2;
});
