import {
  addCalendarDays,
  getDateKeyInTimeZone,
  getWeekDateKeys,
  isValidIanaTimeZone,
} from "../../../shared/timeZone";

// ADR §14/§25 item 6: initial policy, not empirical calibration or activation.
export const REVIEW_QUEUE_POLICY_VERSION = "adr-2026-10-05-v1";
const WINDOW_DAYS = 90;
const WEEKLY_MINUTES = 60;
const DAY_MS = 86_400_000;

type Severity = 1 | 2 | 3 | 4 | 5;
const EFFORT_CONDITIONS = [
  "ambiguous_identity",
  "missing_profile",
  "missing_canonical_portion",
  "conflicting_sources",
  "materiality_judgment",
] as const;
const READY_EVIDENCE = [
  "associated_useful_label_barcode_or_package",
  "unambiguous_useful_official_source",
] as const;

type EffortCondition = (typeof EFFORT_CONDITIONS)[number];
type ReadyEvidence = (typeof READY_EVIDENCE)[number];

// Null inputs mean not established, not zero (including lists: [] means checked none).
// This module never derives scope, evidence or severity from a description or a live request.
type EstablishedReviewFactors = Readonly<{
  affectedUsers90d: number | null;
  occurrences90d: number | null;
  severity: Severity | null;
  scope: "personal" | "global" | null;
  effort: readonly EffortCondition[] | null;
  readyEvidence: readonly ReadyEvidence[] | null;
}>;

type ReviewQueueCase = Readonly<{
  id: number;
  cycleOpenedAtMs: number;
  recordedDeadlineDate: string | null;
  factors: EstablishedReviewFactors | null;
}>;

function nonnegativeCount(value: number | null): value is number {
  return value !== null && Number.isSafeInteger(value) && value >= 0;
}

function nonnegativeMinutes(value: number | null) {
  return value !== null && Number.isFinite(value) && value >= 0 ? value : null;
}

// Serialized input can omit a factor or supply unknown entries despite the type.
function isEstablishedList(value: unknown, allowed: readonly string[]) {
  return (
    Array.isArray(value) &&
    Array.from(value).every(
      entry => typeof entry === "string" && allowed.includes(entry)
    )
  );
}

type WeeklyMinutesObservation = Readonly<{
  timeZone: string;
  weekStartDate: string;
  minutes: number;
}>;

function minutesForWeek(
  observation: WeeklyMinutesObservation | null,
  timeZone: string,
  weekStartDate: string
) {
  if (
    observation == null ||
    observation.timeZone !== timeZone ||
    observation.weekStartDate !== weekStartDate
  ) {
    return null;
  }
  return nonnegativeMinutes(observation.minutes);
}

export function getReviewPriorityBand(score: number) {
  if (!Number.isFinite(score) || score < 0)
    throw new RangeError("Invalid review score");
  if (score >= 12) return { band: "critical", targetDays: 7 } as const;
  if (score >= 6) return { band: "high", targetDays: 14 } as const;
  if (score >= 2) return { band: "medium", targetDays: 30 } as const;
  return { band: "low", targetDays: null } as const;
}

function evaluateReviewPriority(review: ReviewQueueCase, asOfMs: number) {
  const source = review.factors;
  const base = {
    policyVersion: REVIEW_QUEUE_POLICY_VERSION,
    windowDays: WINDOW_DAYS,
    asOfMs,
  };
  if (
    source === null ||
    typeof source !== "object" ||
    Array.isArray(source) ||
    !nonnegativeCount(source.affectedUsers90d) ||
    !nonnegativeCount(source.occurrences90d) ||
    !source.severity ||
    ![1, 2, 3, 4, 5].includes(source.severity) ||
    (source.scope !== "personal" && source.scope !== "global") ||
    source.effort === null ||
    source.readyEvidence === null ||
    !isEstablishedList(source.effort, EFFORT_CONDITIONS) ||
    !isEstablishedList(source.readyEvidence, READY_EVIDENCE)
  ) {
    return { ...base, status: "pending_assessment" } as const;
  }
  const A = source.affectedUsers90d;
  const F = source.occurrences90d;
  const G = source.severity;
  const R = source.scope === "global" ? 2 : 1;
  const E = new Set(source.effort).size;
  const Ev = source.readyEvidence.includes(
    "associated_useful_label_barcode_or_package"
  )
    ? 2
    : source.readyEvidence.includes("unambiguous_useful_official_source")
      ? 1
      : 0;
  const D = Math.min(
    1,
    Math.max(0, (asOfMs - review.cycleOpenedAtMs) / (30 * DAY_MS))
  );
  const impact = Math.log10(1 + A) * G * R * Math.log10(1 + F);
  const cost = Math.max(0.5, Math.min(5, 1 + E - Ev));
  const score = (impact / cost) * (1 + D);
  return {
    ...base,
    status: "ranked",
    factors: { A, F, G, R, E, Ev, D },
    score,
    ...getReviewPriorityBand(score),
  } as const;
}

function assertValidInstant(ms: number) {
  if (!Number.isSafeInteger(ms) || !Number.isFinite(new Date(ms).getTime())) {
    throw new RangeError("Invalid review instant");
  }
}

/**
 * Projects active case cycles from caller-supplied evidence, exclusively as data.
 * Local calendar target dates are inclusive, not promised SLAs or storage timestamps.
 * Capacity observations must identify the current civil week and configured zone.
 * Unmatched observations stay unknown; this neither measures nor completes work.
 */
export function projectReviewQueue(
  input: Readonly<{
    cases: readonly ReviewQueueCase[];
    asOfMs: number;
    timeZone: string;
    spentMinutesThisWeek: WeeklyMinutesObservation | null;
    outstandingDemandMinutes: WeeklyMinutesObservation | null;
  }>
) {
  const { asOfMs, timeZone, spentMinutesThisWeek, outstandingDemandMinutes } =
    input;
  if (!isValidIanaTimeZone(timeZone))
    throw new RangeError("Missing or invalid operational time zone");
  assertValidInstant(asOfMs);
  const asOfDate = getDateKeyInTimeZone(asOfMs, timeZone);
  const weekStartDate = getWeekDateKeys(asOfMs, timeZone)[0];
  const seenIds = new Set<number>();

  const entries = input.cases.map(review => {
    if (
      !Number.isSafeInteger(review.id) ||
      review.id <= 0 ||
      seenIds.has(review.id)
    ) {
      throw new RangeError("Invalid or duplicate review case ID");
    }
    seenIds.add(review.id);
    assertValidInstant(review.cycleOpenedAtMs);
    const evaluation = evaluateReviewPriority(review, asOfMs);
    const deadline =
      review.recordedDeadlineDate === null
        ? null
        : addCalendarDays(review.recordedDeadlineDate, 0);
    const proposed =
      evaluation.status === "ranked" && evaluation.targetDays !== null
        ? addCalendarDays(
            getDateKeyInTimeZone(review.cycleOpenedAtMs, timeZone),
            evaluation.targetDays
          )
        : null;
    const deadlineDate =
      proposed !== null && (deadline === null || proposed < deadline)
        ? proposed
        : deadline;
    return {
      id: review.id,
      cycleOpenedAtMs: review.cycleOpenedAtMs,
      deadlineDate,
      overdue: deadlineDate !== null && asOfDate > deadlineDate,
      evaluation,
    };
  });
  const ranked = entries
    .flatMap(entry =>
      entry.evaluation.status === "ranked"
        ? [{ ...entry, evaluation: entry.evaluation }]
        : []
    )
    .sort(
      (a, b) =>
        b.evaluation.score - a.evaluation.score ||
        b.evaluation.factors.G - a.evaluation.factors.G ||
        a.cycleOpenedAtMs - b.cycleOpenedAtMs ||
        a.id - b.id
    );
  const pendingAssessment = entries
    .flatMap(entry =>
      entry.evaluation.status === "pending_assessment"
        ? [{ ...entry, evaluation: entry.evaluation }]
        : []
    )
    .sort((a, b) => a.id - b.id);

  const spent = minutesForWeek(spentMinutesThisWeek, timeZone, weekStartDate);
  const outstanding = minutesForWeek(outstandingDemandMinutes, timeZone, weekStartDate);
  const remainingMinutes =
    spent === null ? null : Math.max(0, WEEKLY_MINUTES - spent);
  // Either known component alone can establish overload; lack of evidence cannot clear it.
  const exceedsCapacity =
    (spent !== null && spent > WEEKLY_MINUTES) ||
    (outstanding !== null && outstanding > WEEKLY_MINUTES)
      ? true
      : remainingMinutes !== null && outstanding !== null
        ? outstanding > remainingMinutes
        : null;
  return {
    ranked,
    pendingAssessment,
    capacity: {
      timeZone,
      weekStartDate,
      weekEndDateExclusive: addCalendarDays(weekStartDate, 7),
      budgetMinutes: WEEKLY_MINUTES,
      remainingMinutes,
      exceedsCapacity,
    },
  };
}

type RankedCaseEstimate = Readonly<{
  id: number;
  cycleOpenedAtMs: number;
  minutes: number;
}>;

type RankedEstimateSnapshot = Readonly<{
  timeZone: string;
  weekStartDate: string;
  asOfMs: number;
  cases: readonly RankedCaseEstimate[];
}>;

/**
 * Inactive diagnostic for an estimated, contiguous prefix of ranked cases.
 * It does not select work, estimate missing minutes, or emit alerts.
 */
export function projectEstimatedReviewPrefix(
  input: Parameters<typeof projectReviewQueue>[0],
  estimates: RankedEstimateSnapshot | null
) {
  const { ranked, pendingAssessment, capacity } = projectReviewQueue(input);
  const caseRows = ranked.map(({ id, cycleOpenedAtMs, deadlineDate, overdue }) => ({
    id, cycleOpenedAtMs, deadlineDate, overdue,
  }));
  const fitting: typeof caseRows = [];
  const outside: typeof caseRows = [];
  const unknown = () => ({
    fitting, outside, unknown: caseRows.slice(fitting.length),
    pendingAssessment, capacity,
  });
  if (
    capacity.remainingMinutes === null ||
    estimates?.timeZone !== capacity.timeZone ||
    estimates.weekStartDate !== capacity.weekStartDate ||
    estimates.asOfMs !== input.asOfMs ||
    !Array.isArray(estimates.cases)
  ) return unknown();

  const byId = new Map<number, RankedCaseEstimate>();
  for (const row of estimates.cases) {
    if (
      !row ||
      !Number.isSafeInteger(row.id) ||
      row.id <= 0 ||
      byId.has(row.id)
    ) return unknown();
    byId.set(row.id, row);
  }
  let remaining = capacity.remainingMinutes;
  for (const [index, row] of caseRows.entries()) {
    const estimate = byId.get(row.id);
    if (!estimate || estimate.cycleOpenedAtMs !== row.cycleOpenedAtMs)
      return unknown();

    const minutes = nonnegativeMinutes(estimate.minutes);
    if (minutes === null) return unknown();
    if (minutes > remaining) {
      return {
        fitting, outside: caseRows.slice(index), unknown: [], pendingAssessment, capacity,
      };
    }
    remaining -= minutes;
    fitting.push(row);
  }
  return { fitting, outside, unknown: [], pendingAssessment, capacity };
}

/**
 * Inactive diagnostic preview, not a notification or an operational decision.
 * An aggregate alone establishes no case attribution. Disagreeing observations
 * are exposed rather than converted into a report or silently reconciled.
 */
export function projectCapacityAlertPreview(
  input: Parameters<typeof projectEstimatedReviewPrefix>[0],
  estimates: Parameters<typeof projectEstimatedReviewPrefix>[1]
) {
  const { capacity, fitting, outside, unknown, pendingAssessment } =
    projectEstimatedReviewPrefix(input, estimates);
  const { exceedsCapacity } = capacity;
  // Pending assessment is separate from the numerical demand observation.
  const pendingAssessmentCount = pendingAssessment.length;
  // A partial prefix can prove overload but cannot disprove an aggregate.
  // Require actual estimates for every ranked case and no unassessed cases.
  const allFit = fitting.length > 0 && outside.length === 0 &&
    unknown.length === 0 && pendingAssessment.length === 0;
  // Spending already over budget establishes overload, independently of the
  // work still outstanding. A fully fitting queue cannot contradict that
  // historical observation; only excess outstanding demand conflicts here.
  const outstanding = minutesForWeek(
    input.outstandingDemandMinutes, capacity.timeZone, capacity.weekStartDate
  );
  const demandExceedsRemaining = capacity.remainingMinutes !== null &&
    outstanding !== null && outstanding > capacity.remainingMinutes;
  if ((exceedsCapacity === false && outside.length > 0) ||
      (demandExceedsRemaining && allFit)) {
    return {
      status: "inconsistent",
      capacity,
      pendingAssessmentCount,
      evidence: {
        aggregate: exceedsCapacity ? "overloaded" : "fits",
        ordered: exceedsCapacity ? "fits" : "overloaded",
        caseIds: (exceedsCapacity ? fitting : outside).map(row => row.id),
      },
    } as const;
  }
  if (exceedsCapacity !== true && outside.length === 0) {
    return {
      status: exceedsCapacity === false && unknown.length === 0
        ? "not_overloaded" : "unknown",
      capacity,
      pendingAssessmentCount,
    } as const;
  }
  const cases = outside.map(row => ({
    ...row,
    deadlineSignal: row.overdue ? "already_overdue"
      : row.deadlineDate === null ? "no_target"
      : row.deadlineDate < capacity.weekEndDateExclusive ? "at_risk_this_week"
      : "outside_current_week",
  } as const));
  return {
    status: "overload_preview",
    basis: outside.length > 0 ? "ordered_estimates" : "aggregate_only",
    capacity,
    pendingAssessmentCount,
    cases,
    unattributedRankedIds: unknown.map(row => row.id),
    pendingAssessmentIds: pendingAssessment.map(row => row.id),
  } as const;
}

type CapacitySnapshotIdentity = Readonly<{
  snapshotId: string;
  asOfMs: number;
}>;

type SnapshotCapacityPreviewInput = Omit<
  Parameters<typeof projectCapacityAlertPreview>[0],
  "cases" | "spentMinutesThisWeek" | "outstandingDemandMinutes"
> & Readonly<{
  snapshotId: string;
  caseSnapshot: (CapacitySnapshotIdentity & Readonly<{ cases: readonly ReviewQueueCase[] }>) | null;
  spentMinutesThisWeek: (WeeklyMinutesObservation & CapacitySnapshotIdentity) | null;
  outstandingDemandMinutes: (WeeklyMinutesObservation & CapacitySnapshotIdentity) | null;
}>;

/**
 * Opt-in diagnostic for one explicitly identified snapshot. The caller must
 * get the identity from its trusted read boundary; equality does not prove
 * source authenticity, live freshness or a policy for accepting old data.
 */
export function projectCapacityAlertPreviewForSnapshot(
  input: SnapshotCapacityPreviewInput,
  estimates: (RankedEstimateSnapshot & CapacitySnapshotIdentity) | null
) {
  const hasIdentity = typeof input.snapshotId === "string" &&
    input.snapshotId.trim() !== "" && Number.isSafeInteger(input.asOfMs);
  const sameSnapshot = <T extends CapacitySnapshotIdentity>(source: T | null): T | null =>
    hasIdentity && source != null && source.snapshotId === input.snapshotId &&
      source.asOfMs === input.asOfMs ? source : null;
  const boundCases = sameSnapshot(input.caseSnapshot);
  const cases = boundCases !== null && Array.isArray(boundCases.cases) ? boundCases.cases : null;
  const preview = projectCapacityAlertPreview({
    asOfMs: input.asOfMs,
    timeZone: input.timeZone,
    cases: cases ?? [],
    spentMinutesThisWeek: sameSnapshot(input.spentMinutesThisWeek),
    outstandingDemandMinutes: sameSnapshot(input.outstandingDemandMinutes),
  }, cases === null ? null : sameSnapshot(estimates));
  if (cases === null) {
    if (preview.status === "not_overloaded") {
      return { status: "unknown", capacity: preview.capacity, pendingAssessmentCount: null } as const;
    }
    return { ...preview, pendingAssessmentCount: null };
  }
  return preview;
}
