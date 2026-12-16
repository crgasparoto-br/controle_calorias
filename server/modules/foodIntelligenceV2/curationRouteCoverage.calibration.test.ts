import { describe, expect, it } from "vitest";

// #1311 / ADR §§14.6, 14.8. Synthetic calibration only, not a production counter.
type Registration = { id: string; requiresRoute: boolean };
type Occurrence = { id: string; registration: string; caseId: string; cycle: number };

function summarize(
  ledger: readonly Registration[] | null,
  observed: readonly Occurrence[],
) {
  if (ledger === null || ledger.length === 0) return { kind: "no-sample" } as const;
  const eligible = new Map(ledger.map(row => [row.id, row.requiresRoute]));
  if (eligible.size !== ledger.length) return { kind: "invalid" } as const;

  const byId = new Map<string, Occurrence>();
  for (const row of observed) {
    if (eligible.get(row.registration) !== true || !Number.isSafeInteger(row.cycle) || row.cycle < 1) {
      return { kind: "invalid" } as const;
    }
    const prior = byId.get(row.id);
    if (prior && (prior.registration !== row.registration || prior.caseId !== row.caseId || prior.cycle !== row.cycle)) {
      return { kind: "invalid" } as const;
    }
    byId.set(row.id, row);
  }

  const unique = [...byId.values()];
  const routed = new Set(unique.map(row => row.registration));
  const required = ledger.filter(row => row.requiresRoute).length;
  const cases = new Set(unique.map(row => row.caseId)).size;
  const cycles = new Set(unique.map(row => JSON.stringify([row.caseId, row.cycle]))).size;
  return {
    kind: "observed",
    eligible: ledger.length,
    required,
    missingRoutes: required - routed.size,
    cases,
    cycles,
    occurrences: unique.length,
  } as const;
}

const cohort = ["r1", "r2", "r3", "r4"].map((id, index) => ({
  id,
  requiresRoute: index < 2,
}));
const first = { id: "o1", registration: "r1", caseId: "c1", cycle: 1 };
const repeatedCase = { id: "o2", registration: "r1", caseId: "c1", cycle: 1 };
const reopenedCase = { id: "o3", registration: "r2", caseId: "c1", cycle: 2 };

describe("synthetic curation reconciliation", () => {
  it("keeps case, cycle, occurrence and eligible-registration counts distinct", () => {
    expect(summarize(cohort, [first, repeatedCase, reopenedCase, { ...first }])).toEqual({
      kind: "observed", eligible: 4, required: 2, missingRoutes: 0,
      cases: 1, cycles: 2, occurrences: 3,
    });
  });

  it("exposes a missing route even when the number of cases stays the same", () => {
    expect(summarize(cohort, [first])).toEqual({
      kind: "observed", eligible: 4, required: 2, missingRoutes: 1,
      cases: 1, cycles: 1, occurrences: 1,
    });
  });

  it("does not confuse total loss, known no demand and no sample", () => {
    const noDemand = cohort.map(row => ({ ...row, requiresRoute: false }));
    const zero = { kind: "observed", eligible: 4, cases: 0, cycles: 0, occurrences: 0 };
    expect(summarize(cohort, [])).toEqual({ ...zero, required: 2, missingRoutes: 2 });
    expect(summarize(noDemand, [])).toEqual({ ...zero, required: 0, missingRoutes: 0 });
    expect(summarize(null, [])).toEqual({ kind: "no-sample" });
    expect(summarize([], [])).toEqual({ kind: "no-sample" });
  });

  it("does not credit routes for another cohort or for registrations that need none", () => {
    for (const registration of ["outside", "r3"]) {
      expect(summarize(cohort, [{ ...first, registration }])).toEqual({ kind: "invalid" });
    }
  });

  it("rejects conflicting identities and an invalid cycle", () => {
    expect(summarize(cohort, [first, { ...first, caseId: "c2" }])).toEqual({ kind: "invalid" });
    expect(summarize(cohort, [{ ...first, cycle: 0 }])).toEqual({ kind: "invalid" });
    expect(summarize([...cohort, cohort[0]], [])).toEqual({ kind: "invalid" });
  });

  it("counts cycle numbers independently in each case", () => {
    expect(summarize(cohort, [first, { ...reopenedCase, caseId: "c2", cycle: 1 }])).toEqual({
      kind: "observed", eligible: 4, required: 2, missingRoutes: 0,
      cases: 2, cycles: 2, occurrences: 2,
    });
  });
});
