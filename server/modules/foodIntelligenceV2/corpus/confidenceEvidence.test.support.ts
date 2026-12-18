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

function isValidScore(score: unknown): score is number {
  return typeof score === "number" && Number.isFinite(score) && score >= 0 && score <= 1;
}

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
    else if (!isValidScore(score)) {
      status = "score_unavailable";
    } else status = verdict === "correct" ? "paired_correct" : "paired_incorrect";
    return { scope, status };
  });
}

// Test-only projection over a caller-supplied, frozen universe. It never decides eligibility.
export function diagnoseEligibleConfidenceEvidence(
  eligible: readonly ConfidenceScope[] | null,
  scores: readonly ScoreSample[],
  adjudicatedLabels: readonly FieldLabel[],
) {
  if (eligible === null) return { kind: "unavailable" as const, rows: null };
  const universe = indexByScope(eligible);
  if (universe.duplicates.size) throw new Error("confidence evidence: duplicate eligibility scope");
  const observed = new Map(diagnoseConfidenceEvidence(scores, adjudicatedLabels).map(row => [row.scope, row.status]));
  for (const [scope, status] of observed) {
    if (!universe.rows.has(scope)) throw new Error("confidence evidence: scope outside eligibility universe");
    if (status === "duplicate") throw new Error("confidence evidence: duplicate observation");
  }
  // Review state is independent of score availability and does not expose the verdict.
  const labels = indexByScope(adjudicatedLabels).rows;
  return {
    kind: "available" as const,
    rows: [...universe.rows.keys()].sort().map(scope => {
      const label = labels.get(scope);
      const labelState: "absent" | "unresolved" | "adjudicated" | "invalid" = label === undefined ? "absent"
        : label.verdict === "unresolved" ? "unresolved"
        : label.verdict === "correct" || label.verdict === "incorrect" ? "adjudicated"
        : "invalid";
      return { scope, status: observed.get(scope) ?? ("both_unavailable" as const), labelState };
    }),
  };
}

// Counts for a frozen synthetic cohort. The input is the same independently
// admitted universe as the row-level diagnostic. No case IDs, labels, scores,
// evidence payloads, rates, thresholds, or candidate decisions are emitted.
export function summarizeEligibleConfidenceEvidence(
  ...inputs: Parameters<typeof diagnoseEligibleConfidenceEvidence>
) {
  const diagnostic = diagnoseEligibleConfidenceEvidence(...inputs);
  if (diagnostic.kind === "unavailable") {
    return { kind: "unavailable" as const, eligibleCount: null, strata: null };
  }
  type Stratum = {
    field: string;
    sourceId: string;
    sourceRevision: string;
    eligibleCount: number;
    pair: { correct: number; incorrect: number; unadjudicated: number; scoreUnavailable: number; bothUnavailable: number };
    review: { absent: number; unresolved: number; adjudicated: number; invalid: number };
    scoring: { absent: number; explicitNull: number; valid: number; invalid: number };
  };
  const strata = new Map<string, Stratum>();
  const emitted = indexByScope(inputs[1]).rows;
  for (const row of diagnostic.rows) {
    // Scope keys were validated and built by keyOf; never return the case ID.
    const [, field, sourceId, sourceRevision] = JSON.parse(row.scope) as [string, string, string, string];
    const stratumKey = JSON.stringify([field, sourceId, sourceRevision]);
    let stratum = strata.get(stratumKey);
    if (!stratum) {
      stratum = {
        field, sourceId, sourceRevision, eligibleCount: 0,
        pair: { correct: 0, incorrect: 0, unadjudicated: 0, scoreUnavailable: 0, bothUnavailable: 0 },
        review: { absent: 0, unresolved: 0, adjudicated: 0, invalid: 0 },
        scoring: { absent: 0, explicitNull: 0, valid: 0, invalid: 0 },
      };
      strata.set(stratumKey, stratum);
    }
    stratum.eligibleCount++;
    stratum.review[row.labelState]++;
    // Pairing gives missing review precedence; score coverage is independent.
    const observation = emitted.get(row.scope);
    if (!observation) stratum.scoring.absent++;
    else if (observation.score === null) stratum.scoring.explicitNull++;
    else if (isValidScore(observation.score)) stratum.scoring.valid++;
    else stratum.scoring.invalid++;
    switch (row.status) {
      case "paired_correct": stratum.pair.correct++; break;
      case "paired_incorrect": stratum.pair.incorrect++; break;
      case "unadjudicated": stratum.pair.unadjudicated++; break;
      case "score_unavailable": stratum.pair.scoreUnavailable++; break;
      case "both_unavailable": stratum.pair.bothUnavailable++; break;
      // The diagnostic rejects duplicates before producing any eligible rows.
      case "duplicate": throw new Error("confidence evidence: duplicate observation in summary");
    }
  }
  return {
    kind: "available" as const,
    eligibleCount: diagnostic.rows.length,
    strata: [...strata.keys()].sort().map(key => strata.get(key)!),
  };
}
