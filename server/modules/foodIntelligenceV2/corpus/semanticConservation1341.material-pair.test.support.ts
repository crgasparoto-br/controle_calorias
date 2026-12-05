/** Test-only outcome for independently aligned, material occurrences.
 * This helper accepts projections, not a parser result or a sealed receipt.
 * The caller must match observations to their original occurrences first.
 */
export type MaterialTuple = Readonly<{
  occurrence: string;
  owner: string | null;
  ingredient: string | null;
  value: number | null;
  unit: string | null;
  state: "verified" | "pending";
  whole?: string;
}>;
const fields = ["owner", "ingredient", "value", "unit", "state", "whole"] as const;
type Field = typeof fields[number];
type PairMember = Readonly<{
  expected: readonly MaterialTuple[];
  observed: readonly MaterialTuple[];
  complete: boolean;
}>;
type Expectation =
  | { relation: "preserve" }
  | { relation: "change"; occurrence: string; field: Field };

function index(tuples: readonly MaterialTuple[]) {
  const byOccurrence = new Map(tuples.map(tuple => [tuple.occurrence, tuple]));
  return byOccurrence.size === tuples.length && tuples.length > 0 ? byOccurrence : undefined;
}

function unaligned<T>(left: ReadonlyMap<string, T>, right: ReadonlyMap<string, T>) {
  return left.size !== right.size || [...left.keys()].some(occurrence => !right.has(occurrence));
}

function differences(left: ReadonlyMap<string, MaterialTuple>, right: ReadonlyMap<string, MaterialTuple>) {
  const changed: { occurrence: string; field: Field }[] = [];
  for (const [occurrence, tuple] of left) {
    const other = right.get(occurrence)!;
    for (const field of fields) {
      if (tuple[field] !== other[field]) changed.push({ occurrence, field });
    }
  }
  return changed;
}

export function evaluateMaterialPair(
  left: PairMember | undefined,
  right: PairMember | undefined,
  expectation: Expectation,
): "pass" | "reference-invalid" | "member-unproved" | "member-mismatch" {
  if (!left || !right || !left.complete || !right.complete) return "member-unproved";
  const a = index(left.expected), b = index(right.expected);
  if (!a || !b || unaligned(a, b)) return "reference-invalid";
  const expectedDiff = differences(a, b);
  if (expectation.relation === "preserve"
    ? expectedDiff.length !== 0
    : expectedDiff.length !== 1 || expectedDiff[0].occurrence !== expectation.occurrence ||
      expectedDiff[0].field !== expectation.field) return "reference-invalid";
  const obsA = index(left.observed), obsB = index(right.observed);
  if (!obsA || !obsB || unaligned(a, obsA) || unaligned(b, obsB)) return "member-unproved";
  // Every member must match its own oracle. This checks the direction as well
  // as the relation, and stops two equally wrong outputs from proving equivalence.
  if (differences(a, obsA).length || differences(b, obsB).length) return "member-mismatch";
  return "pass";
}
