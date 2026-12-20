/** Offline measurement only. The caller must supply an independently verified
 * calibration cohort; this adapter does not confer authority on any label. */
export type Expected = { kind: "resolved"; identity: string } |
  { kind: "abstain" };
export interface TextualCase {
  caseId: string;
  text: string;
  expected: Expected;
  regressionClass: "brand" | "negation" | "variant" | "other";
}
export interface TextualCohort {
  split: "calibration";
  revision: string;
  cases: readonly TextualCase[];
}
type Observation = Expected & { returnedCandidates: readonly string[] };
export interface TextualReplay {
  id: string;
  measure(input: Readonly<{ caseId: string; text: string }>): Promise<Observation>;
}

const textClasses = new Set(["brand", "negation", "variant", "other"]);
const trim = (s: unknown): s is string => typeof s === "string" && s.trim() !== "";
const validDecision = (d: Expected | undefined): d is Expected => !!d &&
  (d.kind === "abstain" || (d.kind === "resolved" && trim(d.identity)));

export async function measurePairedTextualReplay(
  cohort: TextualCohort | null,
  baseline: TextualReplay,
  candidates: readonly TextualReplay[],
) {
  if (!cohort || cohort.split !== "calibration" || !trim(cohort.revision) ||
      !Array.isArray(cohort.cases) || !cohort.cases.length) {
    throw new Error("textual replay: missing eligible calibration cohort");
  }
  const cases = cohort.cases.map(entry => {
    if (!entry || !trim(entry.caseId) || !trim(entry.text) ||
        !validDecision(entry.expected) || !textClasses.has(entry.regressionClass)) {
      throw new Error("textual replay: invalid case label");
    }
    return { ...entry, expected: { ...entry.expected } };
  });
  if (new Set(cases.map(x => x.caseId)).size !== cases.length) {
    throw new Error("textual replay: duplicate case");
  }
  const algorithms = [baseline, ...candidates];
  if (!candidates.length || algorithms.some(x => !trim(x.id)) ||
      new Set(algorithms.map(x => x.id)).size !== algorithms.length) {
    throw new Error("textual replay: missing or repeated algorithms");
  }
  const perAlgorithm = [];
  for (const algorithm of algorithms) {
    const outcomes = [];
    for (const c of cases) {
      // Do not pass expectations or classes to the algorithm.
      const observed = await algorithm.measure(Object.freeze({ caseId: c.caseId, text: c.text }));
      if (!validDecision(observed) || !Array.isArray(observed.returnedCandidates) ||
          observed.returnedCandidates.some((id: unknown) => !trim(id)) ||
          new Set(observed.returnedCandidates).size !== observed.returnedCandidates.length ||
          (observed.kind === "resolved" && !observed.returnedCandidates.includes(observed.identity))) {
        throw new Error("textual replay: invalid observed candidates");
      }
      const correct = c.expected.kind === "abstain" ? observed.kind === "abstain" :
        observed.kind === "resolved" && observed.identity === c.expected.identity;
      outcomes.push({
        caseId: c.caseId, regressionClass: c.regressionClass, correct,
        failed: !correct, falseAcceptance: observed.kind === "resolved" && !correct,
        candidateCount: observed.returnedCandidates.length,
      });
    }
    perAlgorithm.push({ algorithmId: algorithm.id, outcomes });
  }
  const [before, ...after] = perAlgorithm;
  return {
    mode: "measurement_only" as const, cohortRevision: cohort.revision,
    cases: cases.length, baseline: before,
    candidates: after.map(trial => ({
      ...trial, regressions: trial.outcomes.filter((o, i) => o.failed && before.outcomes[i].correct)
        .map(({ caseId, regressionClass }) => ({ caseId, regressionClass })),
    })),
  };
}
