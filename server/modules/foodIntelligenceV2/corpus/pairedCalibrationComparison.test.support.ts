export interface PairTrial {
  cases: number;
  caseFacts: readonly { caseId: string; failed: boolean }[];
  costSamples: number;
  totalCostUsd: number | null;
  latencySamples: number;
  totalLatencyMs: number | null;
}

function observedDelta(
  baseline: number | null, candidate: number | null,
  baselineSamples: number, candidateSamples: number, cases: number,
): number | null {
  if (baselineSamples !== cases || candidateSamples !== cases ||
      baseline === null || candidate === null ||
      !Number.isFinite(baseline) || !Number.isFinite(candidate) ||
      baseline < 0 || candidate < 0) return null;
  return candidate - baseline;
}

/** Descriptive, paired calibration evidence only, never used to rank candidates. */
export function summarizePairedCalibration(baseline: PairTrial, candidate: PairTrial) {
  if (!Number.isSafeInteger(baseline.cases) || baseline.cases <= 0 ||
      baseline.cases !== candidate.cases || baseline.caseFacts.length !== baseline.cases ||
      candidate.caseFacts.length !== candidate.cases) return null;
  const before = new Map(baseline.caseFacts.map(f => [f.caseId, f.failed] as const));
  const after = new Map(candidate.caseFacts.map(f => [f.caseId, f.failed] as const));
  if (before.size !== baseline.cases || after.size !== candidate.cases ||
      [...before.keys()].some(id => !after.has(id))) return null;

  let improved = 0, regressed = 0, unchangedPass = 0, unchangedFail = 0;
  for (const [id, wasFailure] of before) {
    const nowFailure = after.get(id);
    if (nowFailure === undefined) return null;
    if (wasFailure) nowFailure ? unchangedFail++ : improved++;
    else nowFailure ? regressed++ : unchangedPass++;
  }
  return {
    pairedCases: baseline.cases, improved, regressed, unchangedPass, unchangedFail,
    costDeltaUsd: observedDelta(baseline.totalCostUsd, candidate.totalCostUsd,
      baseline.costSamples, candidate.costSamples, baseline.cases),
    latencyDeltaMs: observedDelta(baseline.totalLatencyMs, candidate.totalLatencyMs,
      baseline.latencySamples, candidate.latencySamples, baseline.cases),
  };
}
