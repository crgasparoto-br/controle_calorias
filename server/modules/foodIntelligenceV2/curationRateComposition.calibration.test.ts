import { describe, expect, it } from "vitest";

type Stratum = { name: string; cases: number; eligible: number };

const base: readonly Stratum[] = [
  { name: "A", cases: 1, eligible: 100 },
  { name: "B", cases: 90, eligible: 900 },
];
const changedMix: readonly Stratum[] = [
  { name: "A", cases: 18, eligible: 900 },
  { name: "B", cases: 11, eligible: 100 },
];

// §14.6 offline synthetic negative control. Cases/eligible records are
// fixture counts, not inferred from traces, decisions or reopened cycles.
function counts(rows: readonly Stratum[]) {
  return rows.reduce(
    (total, row) => ({
      cases: total.cases + row.cases,
      eligible: total.eligible + row.eligible,
    }),
    { cases: 0, eligible: 0 }
  );
}
function rate({ cases, eligible }: Omit<Stratum, "name">) {
  return eligible === 0 ? null : (1000 * cases) / eligible;
}
function compareFixture(before: readonly Stratum[], after: readonly Stratum[]) {
  const valid = (rows: readonly Stratum[]) =>
    new Set(rows.map(({ name }) => name)).size === rows.length &&
    rows.every(
      ({ cases, eligible }) =>
        Number.isSafeInteger(cases) &&
        cases >= 0 &&
        Number.isSafeInteger(eligible) &&
        eligible >= 0
    );
  if (!valid(before) || !valid(after)) return "invalid-fixture";
  const beforeCounts = counts(before);
  const afterCounts = counts(after);
  const beforeTotal = beforeCounts.eligible;
  const afterTotal = afterCounts.eligible;
  if (
    !Number.isSafeInteger(beforeTotal) ||
    !Number.isSafeInteger(afterTotal) ||
    !Number.isSafeInteger(beforeCounts.cases) ||
    !Number.isSafeInteger(afterCounts.cases)
  ) {
    return "invalid-fixture";
  }
  if (!beforeTotal || !afterTotal) return "no-sample";
  const byName = new Map(after.map(row => [row.name, row]));
  if (before.length !== byName.size) return "incomplete-strata";
  let sameMix = true;
  for (const row of before) {
    const current = byName.get(row.name);
    if (!row.eligible || !current?.eligible) return "incomplete-strata";
    if (
      BigInt(row.eligible) * BigInt(afterTotal) !==
      BigInt(current.eligible) * BigInt(beforeTotal)
    ) {
      sameMix = false;
    }
  }
  if (!sameMix) return "non-comparable-mix";
  return "comparable-fixture-only";
}

describe("#1311: composição de coorte da métrica sintética de curadoria", () => {
  it("não confunde queda agregada com melhora dentro dos estratos", () => {
    expect(base.map(rate)).toEqual([10, 100]);
    expect(changedMix.map(rate)).toEqual([20, 110]);
    expect([rate(counts(base)), rate(counts(changedMix))]).toEqual([91, 29]);
    expect(compareFixture(base, changedMix)).toBe("non-comparable-mix");
  });

  it("permite comparar somente a composição declarada da fixture", () => {
    const doubleSize = [...base].reverse().map(row => ({
      ...row, eligible: row.eligible * 2,
    }));
    expect(compareFixture(base, doubleSize)).toBe("comparable-fixture-only");
  });

  it("não trata perda de um estrato como melhora", () => {
    expect(compareFixture(base, [changedMix[0]])).toBe("incomplete-strata");
    expect(
      compareFixture(base, [
        changedMix[0],
        { ...changedMix[1], cases: 0, eligible: 0 },
      ])
    ).toBe("incomplete-strata");
  });

  it("expõe ausência de amostra em vez de taxa zero", () => {
    expect(compareFixture(base, [])).toBe("no-sample");
    expect(rate({ cases: 0, eligible: 0 })).toBeNull();
    expect(rate({ cases: 0, eligible: 100 })).toBe(0);
  });

  it("recusa total não representável sem arredondar proporções", () => {
    expect(
      compareFixture(
        [{ ...base[0], eligible: Number.MAX_SAFE_INTEGER }, base[1]],
        changedMix
      )
    ).toBe("invalid-fixture");
  });

  it("recusa numerador agregado inseguro em qualquer lado da comparação", () => {
    const safeEdge = [
      { name: "A", cases: Number.MAX_SAFE_INTEGER - 1, eligible: 1 },
      { name: "B", cases: 1, eligible: 1 },
    ];
    const unsafe = [
      { ...safeEdge[0], cases: Number.MAX_SAFE_INTEGER },
      safeEdge[1],
    ];
    expect(compareFixture(safeEdge, safeEdge)).toBe("comparable-fixture-only");
    expect(compareFixture(unsafe, safeEdge)).toBe("invalid-fixture");
    expect(compareFixture(safeEdge, unsafe)).toBe("invalid-fixture");
  });

  it("recusa duplicação de estrato na entrada sintética", () => {
    expect(compareFixture(base, [changedMix[0], changedMix[0]])).toBe("invalid-fixture");
  });
});
