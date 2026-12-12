import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildFoodObservationFixture,
  buildFoodResolutionDecisionFixture,
  buildV1HistoricalSnapshotFixture,
} from "./fixtures";
import { buildFoodShadowEvent } from "./shadowComparison";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const command = "tools/food-v2-shadow-baseline-replay.ts";
const comparedTrace = "b4e590ab-35bd-44cd-932a-e895e51ec7a2";
const failedTrace = "c7ec7b9c-35bd-44cd-932a-e895e51ec7a2";
const marker = "synthetic-private-value-do-not-emit";
const rejected = "shadow-baseline-replay: rejected or unavailable sanitized input";

function run(contents?: string, directoryInput = false) {
  const directory = mkdtempSync(join(tmpdir(), "shadow-replay-cli-"));
  const file = join(directory, "synthetic-private-fixture.json");
  try {
    if (contents !== undefined) writeFileSync(file, contents, "utf8");
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", command, directoryInput ? directory : file],
      { cwd: root, encoding: "utf8", timeout: 8_000 },
    );
    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.stdout + result.stderr).not.toContain(directory);
    expect(result.stdout + result.stderr).not.toContain(file);
    expect(result.stdout + result.stderr).not.toContain("synthetic-private-fixture.json");
    return result;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function observedEvents() {
  const v1 = buildV1HistoricalSnapshotFixture();
  const compared = buildFoodShadowEvent({
    traceId: comparedTrace, modality: "text", entrypoint: "web", scenarioClass: "generic",
    v1, v1Failure: null,
    v2: [buildFoodResolutionDecisionFixture()], observations: [buildFoodObservationFixture()],
    failure: "none", timings: { v1Ms: 10, languageMs: 2, resolverMs: 3, totalMs: 20 },
  });
  const failed = buildFoodShadowEvent({
    traceId: failedTrace, modality: "text", entrypoint: "replay", scenarioClass: "ambiguous",
    v1, v1Failure: null, v2: null, observations: [],
    failure: "language_unavailable",
    timings: { v1Ms: 2, languageMs: 0, resolverMs: 0, totalMs: 2 },
  });
  return { schemaVersion: 1, kind: "food-v2-sanitized-shadow-events", events: [compared, failed] };
}

describe("#1311: process boundary of the offline C4 replay command", () => {
  it("emits only diagnostic aggregates and retains the failed segment alongside a comparison", () => {
    const result = run(JSON.stringify(observedEvents()));
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).not.toContain(comparedTrace);
    expect(result.stdout).not.toContain(failedTrace);
    const report = JSON.parse(result.stdout);
    expect(report).not.toHaveProperty("events");
    expect(report).toMatchObject({
      status: "diagnostic-only", gateAApproved: false, sampleProvenanceVerified: false,
      baseline: {
        totalRuns: 2, verifiedAccuracy: null, rolloutEligible: false,
        segments: [
          { entrypoint: "replay", scenarioClass: "ambiguous", runs: 1, failed: 1, compared: 0, pairedItems: 0 },
          { entrypoint: "web", scenarioClass: "generic", runs: 1, failed: 0, compared: 1 },
        ],
      },
    });
  });

  it("accepts a valid sanitized file exactly at the byte limit", () => {
    const data = JSON.stringify(observedEvents()).padEnd(8 * 1024 * 1024, " ");
    const result = run(data);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toMatchObject({ status: "diagnostic-only", gateAApproved: false });
  });

  it("rejects a directory with the same sanitized error", () => {
    const result = run(undefined, true);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr.trim()).toBe(rejected);
  });

  it.each([
    ["missing file", undefined],
    ["empty file", ""],
    ["file one byte past the limit", JSON.stringify(observedEvents()).padEnd(8 * 1024 * 1024 + 1, " ")],
    ["malformed JSON", `{"events":[${marker}`],
    ["unrecognized nested content", JSON.stringify({
      ...observedEvents(),
      events: observedEvents().events.map((event, index) => index === 0 ? {
        ...event, context: { ...event.context, rawInput: marker },
      } : event),
    })],
    ["claimed approval", JSON.stringify({ ...observedEvents(), gateAApproved: true })],
  ])("rejects %s without outputting the path or contents", (_name, contents) => {
    const result = run(contents);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr.trim()).toBe(rejected);
    expect(result.stderr).not.toContain(marker);
  });
});
