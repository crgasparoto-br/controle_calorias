/** Offline diagnostics only. Admission and independent review are upstream prerequisites. */
export type ConfidenceScope = Readonly<{
  caseId: string;
  field: string;
  sourceId: string;
  sourceRevision: string;
}>;

type ScoreSample = ConfidenceScope & Readonly<{ score: number | null }>;
type FieldLabel = ConfidenceScope & Readonly<{ verdict: "correct" | "incorrect" | "unresolved" }>;
type EvidenceStatus =
  | "paired_correct"
  | "paired_incorrect"
  | "unadjudicated"
  | "score_unavailable"
  | "duplicate";

function keyOf(row: ConfidenceScope): string {
  const identity = [row.caseId, row.field, row.sourceId, row.sourceRevision];
  if (identity.some(part => typeof part !== "string" || !part.trim() || part.trim() !== part)) {
    throw new Error("confidence evidence: incomplete or noncanonical identity");
  }
  return JSON.stringify(identity);
}

function indexByScope<T extends ConfidenceScope>(entries: readonly T[]) {
  const rows = new Map<string, T>();
  const duplicates = new Set<string>();
  for (const entry of entries) {
    const key = keyOf(entry);
    if (rows.has(key)) duplicates.add(key);
    else rows.set(key, entry);
  }
  return { rows, duplicates };
}

/** One resolver run, one row per unique scope across both inputs. No threshold or accuracy. */
export function diagnoseConfidenceEvidence(
  scores: readonly ScoreSample[],
  adjudicatedLabels: readonly FieldLabel[],
): { scope: string; status: EvidenceStatus }[] {
  const emitted = indexByScope(scores);
  const expected = indexByScope(adjudicatedLabels);
  const keys = [...new Set([...emitted.rows.keys(), ...expected.rows.keys()])].sort();
  return keys.map(scope => {
    const score = emitted.rows.get(scope)?.score;
    const verdict = expected.rows.get(scope)?.verdict;
    let status: EvidenceStatus;
    if (emitted.duplicates.has(scope) || expected.duplicates.has(scope)) status = "duplicate";
    else if (verdict !== "correct" && verdict !== "incorrect") status = "unadjudicated";
    else if (typeof score !== "number" || !Number.isFinite(score) || score < 0 || score > 1) {
      status = "score_unavailable";
    } else status = verdict === "correct" ? "paired_correct" : "paired_incorrect";
    return { scope, status };
  });
}
