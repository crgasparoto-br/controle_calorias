import {summarizePairedCalibration} from "./pairedCalibrationComparison.test.support";
import {createHash} from "node:crypto";
import {measurePairedTextualReplay, type TextualReplay} from "./textualReplay.test.support";
import {identityBridge} from "./textualCalibrationIdentityBridge.test.support";
import {
  admitPinnedTextualCalibration, type CalibrationOnlyPacket, type TrustedCalibrationPins,
} from "./textualCalibrationPinnedInput.test.support";

type Mapping = Parameters<typeof identityBridge>[0];
type ReplayPins = TrustedCalibrationPins & { identityBridgeSha256: string };

/** The expected digest must come from the same trusted calibration record
 * as the packet pins, not from the mapping being admitted. */
export function digestReplayBridge(rows: Mapping, packetSha256: string, sourceRevision: string) {
  const ordered = rows.map(({canonicalId,legacySlug,foodId,variantId}) =>
    [canonicalId,legacySlug,foodId,variantId] as const)
    .sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0);
  return createHash("sha256").update(JSON.stringify([
    "textual-identity-bridge/v1", packetSha256, sourceRevision, ordered,
  ])).digest("hex");
}

export async function replayPinnedCalibration(
  packet: CalibrationOnlyPacket, pins: ReplayPins, rows: Mapping,
  legacy: TextualReplay, governed: TextualReplay,
) {
  const cohort = admitPinnedTextualCalibration(packet, pins);
  const bridge = identityBridge(rows, cohort.revision, pins.sourceRevision);
  const bridgeSha256 = digestReplayBridge(rows, cohort.revision, pins.sourceRevision);
  if (bridgeSha256 !== pins.identityBridgeSha256) {
    throw new Error("textual replay: pinned identity bridge mismatch");
  }
  const canonical = new Set(rows.map(row => row.canonicalId));
  for (const {expected} of cohort.cases) {
    if (expected.kind === "resolved" && !canonical.has(expected.identity)) {
      throw new Error("textual replay: label identity absent from the pinned bridge");
    }
  }
  const result = await measurePairedTextualReplay(
    cohort, bridge.wrap("legacy", legacy), [bridge.wrap("governed", governed)],
  );
  const trial = (caseFacts: typeof result.baseline.outcomes) => ({
    cases: result.cases, caseFacts, costSamples: 0, totalCostUsd: null,
    latencySamples: 0, totalLatencyMs: null,
  });
  const comparison = summarizePairedCalibration(
    trial(result.baseline.outcomes), trial(result.candidates[0].outcomes),
  );
  if (!comparison) throw new Error("textual replay: invalid paired denominator");
  return { ...result, comparison, identityBridgeSha256: bridgeSha256,
    sourceRevision: pins.sourceRevision };
}
