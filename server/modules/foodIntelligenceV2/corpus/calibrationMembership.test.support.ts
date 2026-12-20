/** Exact calibration membership, with no dependency on corpus data. */
export type CalibrationSplit = "calibration" | "holdout";
export type CalibrationPartitionMember = Readonly<{
  caseId: string;
  semanticGroups: readonly string[];
}>;

export type CalibrationPartitionManifest = Readonly<
  {
    schemaVersion: 1;
    corpusVersion: string;
  } & Record<CalibrationSplit, readonly CalibrationPartitionMember[]>
>;

export function ordered(rows: readonly CalibrationPartitionMember[]) {
  return rows
    .map(({ caseId, semanticGroups }) => ({
      caseId,
      semanticGroups: [...semanticGroups].sort(),
    }))
    .sort((a, b) => a.caseId.localeCompare(b.caseId));
}

export function assertExactCalibrationMembers(
  expected: readonly CalibrationPartitionMember[],
  facts: readonly CalibrationPartitionMember[],
): void {
  if (JSON.stringify(ordered(expected)) !== JSON.stringify(ordered(facts))) {
    throw new Error("calibration: split membership mismatch (case or semantic group)");
  }
}

export function assertCalibrationMembership(
  manifest: CalibrationPartitionManifest,
  split: CalibrationSplit,
  facts: readonly CalibrationPartitionMember[],
): void {
  assertExactCalibrationMembers(manifest[split], facts);
}
