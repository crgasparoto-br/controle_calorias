import { describe, expect, it } from "vitest";
import { getWeekDateKeys } from "../../../shared/timeZone";
import { getReviewPriorityBand, projectCapacityAlertPreview, projectCapacityAlertPreviewForSnapshot, projectEstimatedReviewPrefix, projectReviewQueue } from "./reviewQueuePolicy";

type Request = Parameters<typeof projectReviewQueue>[0];
type Case = Request["cases"][number];
type Factors = NonNullable<Case["factors"]>;
const OPENED = Date.parse("2026-03-08T02:30:00.000Z"); // March 7, 23:30 in São Paulo.
const AS_OF = Date.parse("2026-03-15T02:00:00.000Z"); // Still March 14 locally.
const established: Factors = {
  affectedUsers90d: 99,
  occurrences90d: 99,
  severity: 3,
  scope: "personal",
  effort: [],
  readyEvidence: [],
};

function activeCase(id: number, changes: Partial<Case> = {}): Case {
  return {
    id,
    cycleOpenedAtMs: OPENED,
    recordedDeadlineDate: null,
    factors: established,
    ...changes,
  };
}

type CapacityKey = "spentMinutesThisWeek" | "outstandingDemandMinutes";
function project(
  cases: readonly Case[],
  changes: Partial<Omit<Request, "cases" | CapacityKey>> &
    Partial<Record<CapacityKey, number | null>> = {}
) {
  const {
    asOfMs = AS_OF, timeZone = "America/Sao_Paulo",
    spentMinutesThisWeek = null, outstandingDemandMinutes = null,
  } = changes;
  const current = (minutes: number | null) => minutes === null ? null : {
    timeZone, weekStartDate: getWeekDateKeys(asOfMs, timeZone)[0], minutes,
  };
  return projectReviewQueue({
    cases, asOfMs, timeZone,
    spentMinutesThisWeek: current(spentMinutesThisWeek),
    outstandingDemandMinutes: current(outstandingDemandMinutes),
  });
}

describe("política inicial da fila de curadoria V2 (§14), inativa", () => {
  it("usa impacto e custo reais, alcance global exatamente duplo e evidência sem soma", () => {
    const result = project(
      [
        activeCase(1, {
          factors: {
            ...established,
            effort: ["missing_profile", "missing_profile"],
          },
        }),
        activeCase(2, {
          factors: {
            ...established,
            effort: ["missing_profile"],
            scope: "global",
            readyEvidence: [
              "associated_useful_label_barcode_or_package",
              "unambiguous_useful_official_source",
            ],
          },
        }),
        activeCase(3, {
          factors: {
            ...established,
            effort: [
              "ambiguous_identity",
              "missing_profile",
              "missing_canonical_portion",
              "conflicting_sources",
              "materiality_judgment",
            ],
          },
        }),
      ],
      { asOfMs: OPENED }
    );
    expect(result.ranked.map(({ id }) => id)).toEqual([2, 1, 3]);
    expect(result.ranked[0].evaluation).toMatchObject({
      factors: { A: 99, F: 99, G: 3, R: 2, E: 1, Ev: 2, D: 0 },
      score: 48,
      band: "critical",
      windowDays: 90,
      asOfMs: OPENED,
      policyVersion: "adr-2026-10-05-v1",
    });
    expect(result.ranked[1].evaluation.score).toBe(6);
    expect(result.ranked[2].evaluation.score).toBeCloseTo(2.4);
  });

  it("limita o envelhecimento sem transformar data futura em idade negativa", () => {
    const along = (asOfMs: number) =>
      project([activeCase(1)], { asOfMs }).ranked[0].evaluation;
    expect(along(OPENED - 1)).toMatchObject({ score: 12, factors: { D: 0 } });
    expect(along(OPENED + 15 * 86_400_000)).toMatchObject({
      score: 18,
      factors: { D: 0.5 },
    });
    expect(along(OPENED + 50 * 86_400_000)).toMatchObject({
      score: 24,
      factors: { D: 1 },
    });
  });

  it.each([
    [0, "low", null],
    [1.999999, "low", null],
    [2, "medium", 30],
    [5.999999, "medium", 30],
    [6, "high", 14],
    [11.999999, "high", 14],
    [12, "critical", 7],
  ] as const)("atribui %s à faixa %s", (score, band, targetDays) => {
    expect(getReviewPriorityBand(score)).toEqual({ band, targetDays });
  });

  it("ordena sem arredondar; empates usam gravidade, ciclo e ID, inclusive para zero", () => {
    const a = activeCase(2, {
      factors: { ...established, severity: 1, occurrences90d: 999 },
    });
    const b = activeCase(9, {
      factors: { ...established, severity: 1, occurrences90d: 1000 },
    });
    const zero = (
      id: number,
      severity: Factors["severity"],
      cycleOpenedAtMs = OPENED
    ) =>
      activeCase(id, {
        factors: { ...established, severity, occurrences90d: 0 },
        cycleOpenedAtMs,
      });
    const cases = [
      a,
      b,
      zero(8, 5),
      zero(6, 5),
      zero(10, 5, OPENED - 1),
      zero(1, 4),
    ];
    const first = project(cases);
    expect(first.ranked[0].evaluation.score.toFixed(2)).toBe(
      first.ranked[1].evaluation.score.toFixed(2)
    );
    expect(first.ranked.map(({ id }) => id)).toEqual([9, 2, 10, 6, 8, 1]);
    expect(project([...cases].reverse())).toEqual(first);
    expect(cases.map(({ id }) => id)).toEqual([2, 9, 8, 6, 10, 1]);
  });

  it("não simula zero quando uma consulta ou outra evidência falta; mantém pendentes e prazos", () => {
    const deadline = "2026-03-13";
    const result = project([
      activeCase(4, { recordedDeadlineDate: deadline, factors: null }),
      activeCase(3, {
        factors: { ...established, affectedUsers90d: 0, readyEvidence: null },
      }),
      activeCase(2, { factors: { ...established, affectedUsers90d: null } }),
      activeCase(1, {
        recordedDeadlineDate: deadline,
        factors: { ...established, affectedUsers90d: 0 },
      }),
    ]);
    expect(result.ranked).toMatchObject([
      {
        id: 1,
        deadlineDate: deadline,
        overdue: true,
        evaluation: { band: "low", score: 0 },
      },
    ]);
    expect(result.pendingAssessment.map(item => item.id)).toEqual([2, 3, 4]);
    expect(result.pendingAssessment[2]).toMatchObject({
      deadlineDate: deadline,
      overdue: true,
    });
    expect(result.pendingAssessment[2].evaluation).not.toHaveProperty("score");
  });

  it.each([
    { effort: undefined },
    { readyEvidence: undefined },
    { effort: "missing_profile" },
    { effort: ["unknown_effort"] },
    { readyEvidence: ["unreviewed_source"] },
  ])("mantém caso pendente quando um fator desserializado é inválido: %j", invalid => {
    const unverified = JSON.parse(
      JSON.stringify({ ...established, ...invalid })
    ) as Factors;
    const result = project(
      [
        activeCase(2, { factors: unverified, recordedDeadlineDate: "2026-03-13" }),
        activeCase(1),
      ],
      { spentMinutesThisWeek: 61 }
    );
    expect(result.ranked.map(({ id }) => id)).toEqual([1]);
    expect(result.pendingAssessment).toMatchObject([
      {
        id: 2,
        deadlineDate: "2026-03-13",
        overdue: true,
        evaluation: { status: "pending_assessment" },
      },
    ]);
    expect(result.capacity.exceedsCapacity).toBe(true);
  });

  it.each([
    ["omissão", undefined],
    ["nulo explícito", null],
    ["texto", "not-assessed"],
    ["lista", []],
  ])("mantém pendência quando a estrutura de fatores não é um objeto (%s)", (_kind, factors) => {
    const decoded = JSON.parse(JSON.stringify({
      ...activeCase(2, { recordedDeadlineDate: "2026-03-13" }),
      factors,
    })) as Case;
    const result = project([decoded, activeCase(1)], {
      spentMinutesThisWeek: 61,
    });
    expect(result.ranked.map(({ id }) => id)).toEqual([1]);
    expect(result.pendingAssessment).toMatchObject([
      {
        id: 2,
        deadlineDate: "2026-03-13",
        overdue: true,
        evaluation: { status: "pending_assessment" },
      },
    ]);
    expect(result.capacity.exceedsCapacity).toBe(true);
  });

  it("usa calendário local, nunca prorroga metas, permite antecipar e preserva novo ciclo separado", () => {
    const earlier = activeCase(1, { recordedDeadlineDate: "2026-03-12" });
    const later = activeCase(2, { recordedDeadlineDate: "2026-03-25" });
    const openedAgain = activeCase(3, {
      cycleOpenedAtMs: Date.parse("2026-03-10T16:00:00.000Z"),
    });
    const result = project([earlier, later, openedAgain]);
    const byId = new Map(result.ranked.map(entry => [entry.id, entry]));
    expect(byId.get(1)).toMatchObject({
      deadlineDate: "2026-03-12",
      overdue: true,
    });
    expect(byId.get(2)).toMatchObject({
      deadlineDate: "2026-03-14",
      overdue: false,
    });
    expect(byId.get(3)).toMatchObject({
      deadlineDate: "2026-03-17",
      overdue: false,
    });
    expect(
      project([later], { asOfMs: Date.parse("2026-03-15T03:00:00.000Z") })
        .ranked[0].overdue
    ).toBe(true);
  });

  it.each([
    {
      transition: "avanço",
      opened: "2026-03-08T04:30:00.000Z", // Mar 7, 23:30 EST.
      deadline: "2026-03-14",
      lastInstant: "2026-03-15T03:59:59.999Z", // Mar 14, 23:59:59.999 EDT.
      nextMidnight: "2026-03-15T04:00:00.000Z",
    },
    {
      transition: "retorno",
      opened: "2026-11-01T04:30:00.000Z", // Nov 1, 00:30 EDT.
      deadline: "2026-11-08",
      lastInstant: "2026-11-09T04:59:59.999Z", // Nov 8, 23:59:59.999 EST.
      nextMidnight: "2026-11-09T05:00:00.000Z",
    },
  ])("mantém o prazo civil inclusivo no $transition do horário de verão", ({
    opened, deadline, lastInstant, nextMidnight,
  }) => {
    // Seven civil days are not always 168 hours. Use fixed expectations for
    // both offset changes, independent of the queue's date helpers.
    const cases = [activeCase(1, { cycleOpenedAtMs: Date.parse(opened) })];
    const at = (instant: string) => project(cases, {
      timeZone: "America/New_York",
      asOfMs: Date.parse(instant),
    }).ranked;
    expect(at(lastInstant)).toMatchObject([{ id: 1, deadlineDate: deadline, overdue: false }]);
    expect(at(nextMidnight)).toMatchObject([{ id: 1, deadlineDate: deadline, overdue: true }]);
  });

  it("preserva todo o backlog sob sobrecarga, inclusive apuração, sem confundir limite e alerta", () => {
    const cases = [
      activeCase(1),
      activeCase(2, { factors: null }),
      activeCase(3),
    ];
    const atBoundary = project(cases, {
      spentMinutesThisWeek: 20,
      outstandingDemandMinutes: 40,
    });
    const above = project(cases, {
      spentMinutesThisWeek: 20,
      outstandingDemandMinutes: 41,
    });
    expect(above.capacity).toMatchObject({
      budgetMinutes: 60,
      remainingMinutes: 40,
      exceedsCapacity: true,
    });
    expect(atBoundary.capacity.exceedsCapacity).toBe(false);
    expect(above.ranked).toEqual(atBoundary.ranked);
    expect(above.pendingAssessment).toEqual(atBoundary.pendingAssessment);
    expect(above.ranked.map(({ id }) => id)).toEqual([1, 3]);
    expect(above.pendingAssessment.map(({ id }) => id)).toEqual([2]);
    expect(
      project(cases, { spentMinutesThisWeek: 61, outstandingDemandMinutes: 1 })
        .capacity
    ).toMatchObject({ remainingMinutes: 0, exceedsCapacity: true });
    expect(project(cases, { spentMinutesThisWeek: 61 }).capacity).toMatchObject(
      { remainingMinutes: 0, exceedsCapacity: true }
    );
    expect(project(cases, { spentMinutesThisWeek: 60 }).capacity).toMatchObject(
      { remainingMinutes: 0, exceedsCapacity: null }
    );
  });

  it.each([
    { spent: null, demand: 0, remaining: null, exceeds: null },
    { spent: null, demand: 60, remaining: null, exceeds: null },
    { spent: null, demand: 61, remaining: null, exceeds: true },
    { spent: -1, demand: 61, remaining: null, exceeds: true },
    { spent: 20, demand: -1, remaining: 40, exceeds: null },
    { spent: 20, demand: Number.NaN, remaining: 40, exceeds: null },
  ])("mantém a incerteza de capacidade com gasto $spent e demanda $demand", ({
    spent, demand, remaining, exceeds,
  }) => {
    const cases = [
      activeCase(9),
      activeCase(7, { factors: null }),
      activeCase(3),
      activeCase(2, { factors: null }),
      activeCase(5, { factors: { ...established, scope: "global" } }),
    ];
    const baseline = project(cases);
    expect(baseline.ranked.map(({ id }) => id)).toEqual([5, 3, 9]);
    expect(baseline.pendingAssessment.map(({ id }) => id)).toEqual([2, 7]);
    const result = project(cases, {
      spentMinutesThisWeek: spent,
      outstandingDemandMinutes: demand,
    });
    expect(result.capacity).toMatchObject({
      remainingMinutes: remaining,
      exceedsCapacity: exceeds,
    });
    expect(result.ranked).toEqual(baseline.ranked);
    expect(result.pendingAssessment).toEqual(baseline.pendingAssessment);
  });

  it("não identifica casos afetados a partir da mesma demanda total", () => {
    const cases = [activeCase(3), activeCase(1), activeCase(2)];
    const remaining = 50;
    // Duas distribuições sintéticas no mesmo ranking e na mesma semana.
    // São contraprovas, não estimativas do esforço ou regra de execução.
    const effortA = [50, 15, 5];
    const effortB = [30, 20, 20];
    const sum = (minutes: number[]) =>
      minutes.reduce((total, value) => total + value, 0);
    const capacity = (effort: number[]) => ({
      spentMinutesThisWeek: 10,
      outstandingDemandMinutes: sum(effort),
    });
    const projectionA = project(cases, capacity(effortA));
    const projectionB = project(cases, capacity(effortB));
    expect(projectionA).toEqual(projectionB);
    expect(projectionA.capacity).toMatchObject({
      remainingMinutes: remaining,
      exceedsCapacity: true,
    });
    const ids = projectionA.ranked.map(({ id }) => id);
    expect(ids).toEqual([1, 2, 3]);
    // Sob a hipótese de prefixo estrito, as distribuições permitem
    // terminar listas diferentes, apesar de a projeção ser idêntica.
    const overflow = (effort: number[]) =>
      ids.filter((_, index) => sum(effort.slice(0, index + 1)) > remaining);
    expect(overflow(effortA)).toEqual([2, 3]);
    expect(overflow(effortB)).toEqual([3]);
  });

  it.each([
    { spent: 40, demand: 21, exceeds: true },
    { spent: 40, demand: 20, exceeds: false },
    { spent: null, demand: 20, exceeds: null },
  ])("separa atraso na data civil de capacidade semanal ($exceeds)", ({
    spent, demand, exceeds,
  }) => {
    const cases = [
      activeCase(3, { factors: null, recordedDeadlineDate: "2026-03-13" }),
      activeCase(2, { recordedDeadlineDate: "2026-03-14" }),
      activeCase(1, { recordedDeadlineDate: "2026-03-13" }),
      activeCase(4, { cycleOpenedAtMs: Date.parse("2026-03-11T16:00:00.000Z") }),
    ];
    const result = project(cases, {
      spentMinutesThisWeek: spent,
      outstandingDemandMinutes: demand,
    });
    expect(result.capacity.exceedsCapacity).toBe(exceeds);
    const select = ({ id, deadlineDate, overdue }: (typeof result.ranked)[number]) =>
      ({ id, deadlineDate, overdue });
    expect(result.ranked.map(select)).toEqual([
      { id: 1, deadlineDate: "2026-03-13", overdue: true },
      { id: 2, deadlineDate: "2026-03-14", overdue: false },
      { id: 4, deadlineDate: "2026-03-18", overdue: false },
    ]);
    expect(result.pendingAssessment).toMatchObject([
      { id: 3, deadlineDate: "2026-03-13", overdue: true },
    ]);
  });

  it("usa a semana civil configurada e não infere dados quando medições faltam", () => {
    const sundayUtc = Date.parse("2026-03-09T01:00:00.000Z");
    expect(
      project([], { asOfMs: sundayUtc, timeZone: "America/New_York" }).capacity
    ).toMatchObject({
      weekStartDate: "2026-03-02",
      weekEndDateExclusive: "2026-03-09",
      exceedsCapacity: null,
    });
    expect(
      project([], {
        asOfMs: sundayUtc,
        timeZone: "UTC",
        spentMinutesThisWeek: 0,
        outstandingDemandMinutes: 0,
      }).capacity
    ).toMatchObject({
      weekStartDate: "2026-03-09",
      weekEndDateExclusive: "2026-03-16",
      remainingMinutes: 60,
      exceedsCapacity: false,
    });
    expect(() => project([], { timeZone: "" })).toThrow(
      "operational time zone"
    );
    expect(() => project([activeCase(1), activeCase(1)])).toThrow(
      "duplicate review case"
    );
  });
});

describe("diagnóstico do instante de referência na ordem da fila (§14.2)", () => {
  const day = 86_400_000;
  const cycle = Date.UTC(2026, 11, 1);
  const firstAsOf = cycle + 28 * day;
  const laterAsOf = firstAsOf + 2 * day;

  // Todos os dados e fatores permanecem os mesmos; só o fator de idade muda.
  const cases = [
    activeCase(1, { cycleOpenedAtMs: firstAsOf - 31 * day }),
    activeCase(2, {
      cycleOpenedAtMs: cycle,
      factors: { ...established, occurrences90d: 109 },
    }),
    activeCase(3, {
      cycleOpenedAtMs: cycle,
      factors: { ...established, occurrences90d: 10 },
    }),
  ];
  const rankedAt = (asOfMs: number) =>
    project(cases, { asOfMs, timeZone: "UTC" }).ranked;
  type Ranked = ReturnType<typeof rankedAt>[number];

  // Comparador apenas da testemunha, não uma implementação de paginação.
  const comesAfter = (row: Ranked, first: Ranked) =>
    (first.evaluation.score - row.evaluation.score ||
      first.evaluation.factors.G - row.evaluation.factors.G ||
      row.cycleOpenedAtMs - first.cycleOpenedAtMs ||
      row.id - first.id) > 0;

  it("omite um caso ao misturar novo instante e limite antigo, sem mudar os registros", () => {
    const firstRanking = rankedAt(firstAsOf);
    const first = firstRanking[0];
    const continuingAt = (instant: number) =>
      [first.id, ...rankedAt(instant).filter(row => comesAfter(row, first)).map(row => row.id)];

    expect(firstRanking.map(row => row.id)).toEqual([1, 2, 3]);
    expect(continuingAt(firstAsOf)).toEqual([1, 2, 3]);
    expect(continuingAt(laterAsOf)).toEqual([1, 3]);
    expect(rankedAt(laterAsOf).map(row => row.id)).toEqual([2, 1, 3]);
  });

  it("muda a ordem real quando as notas exibidas continuam iguais", () => {
    const before = rankedAt(Date.parse("2026-12-29T18:48:04.642Z"));
    const after = rankedAt(Date.parse("2026-12-29T18:48:06.642Z"));
    const displayed = (ranked: Ranked[]) =>
      ranked.slice(0, 2).map(row => [row.id, row.evaluation.score.toFixed(2)]);
    expect(before[0].evaluation.score).toBeGreaterThan(before[1].evaluation.score);
    expect(after[0].evaluation.score).toBeGreaterThan(after[1].evaluation.score);
    expect(displayed(before)).toEqual([[1, "24.00"], [2, "24.00"]]);
    expect(displayed(after)).toEqual([[2, "24.00"], [1, "24.00"]]);
  });
});

describe("identidade da semana de capacidade (§14.5)", () => {
  const timeZone = "America/Sao_Paulo";
  const boundary = Date.parse("2026-03-09T03:00:00.000Z");
  const old = (minutes: number) => ({ timeZone, weekStartDate: "2026-03-02", minutes });
  const current = (minutes: number) => ({ ...old(minutes), weekStartDate: "2026-03-09" });
  const assess = (
    spentMinutesThisWeek: Request["spentMinutesThisWeek"],
    outstandingDemandMinutes: Request["outstandingDemandMinutes"],
    asOfMs = boundary,
  ) => projectReviewQueue({
    cases: [], asOfMs, timeZone, spentMinutesThisWeek, outstandingDemandMinutes,
  }).capacity;

  it("recusa reutilizar minutos anteriores no instante exato da virada", () => {
    expect(assess(old(58), old(3), boundary - 1)).toMatchObject({
      weekStartDate: "2026-03-02", remainingMinutes: 2, exceedsCapacity: true,
    });
    expect(assess(old(58), old(3))).toMatchObject({
      weekStartDate: "2026-03-09", remainingMinutes: null, exceedsCapacity: null,
    });
    expect(assess(current(58), current(3))).toMatchObject({
      weekStartDate: "2026-03-09", remainingMinutes: 2, exceedsCapacity: true,
    });
  });

  it("não aceita outra zona mesmo quando o rótulo da semana coincide", () => {
    const foreign = { ...current(0), timeZone: "UTC" };
    expect(assess(foreign, foreign)).toMatchObject({
      remainingMinutes: null, exceedsCapacity: null,
    });
    expect(assess(current(0), current(0))).toMatchObject({
      remainingMinutes: 60, exceedsCapacity: false,
    });
  });

  it("preserva evidência válida de cada componente sem herdar a outra", () => {
    expect(assess(old(0), current(61))).toMatchObject({
      remainingMinutes: null, exceedsCapacity: true,
    });
    expect(assess(current(12), old(0))).toMatchObject({
      remainingMinutes: 48, exceedsCapacity: null,
    });
  });

  it("não confunde observação futura com ausência ou zero apurado", () => {
    const future = { ...current(0), weekStartDate: "2026-03-16" };
    expect(assess(future, current(5))).toMatchObject({
      remainingMinutes: null, exceedsCapacity: null,
    });
  });
});

describe("prefixo estimado da fila, exclusivamente diagnóstico", () => {
  const timeZone = "America/Sao_Paulo";
  const weekStartDate = "2026-03-09";
  const asOfMs = Date.parse("2026-03-12T12:00:00.000Z");
  const caseRows = [
    activeCase(3), activeCase(2), activeCase(1, {recordedDeadlineDate:"2026-03-11"}),
    activeCase(4, {factors: null}),
  ];
  const input = {
    cases: caseRows, asOfMs, timeZone,
    spentMinutesThisWeek: {timeZone, weekStartDate, minutes: 50},
    outstandingDemandMinutes: null,
  };
  const estimates = (minutes: readonly number[]) => ({
    timeZone, weekStartDate, asOfMs,
    cases: minutes.map((m, index) => ({id:index+1, cycleOpenedAtMs:OPENED, minutes:m})),
  });
  const ids = (cases: readonly {id:number}[]) => cases.map(c => c.id);

  it("não pula um caso anterior para encaixar o seguinte e conserva a data", () => {
    const result = projectEstimatedReviewPrefix(input, estimates([11, 1, 0]));
    expect(ids(result.fitting)).toEqual([]);
    expect(ids(result.outside)).toEqual([1,2,3]);
    expect(result.outside[0]).toMatchObject({deadlineDate:"2026-03-11",overdue:true});
    expect(ids(result.pendingAssessment)).toEqual([4]);
  });

  it("inclui a igualdade ao limite e discrimina distribuições do mesmo total", () => {
    const a = projectEstimatedReviewPrefix(input, estimates([10, 1, 1]));
    const b = projectEstimatedReviewPrefix(input, estimates([4, 4, 4]));
    expect(ids(a.fitting)).toEqual([1]);
    expect(ids(a.outside)).toEqual([2,3]);
    expect(ids(b.fitting)).toEqual([1,2]);
    expect(ids(b.outside)).toEqual([3]);
  });

  it("não converte falta de estimativa nem mudança de ciclo em zero", () => {
    const partial = estimates([4]);
    const changedCycle = estimates([4, 0, 0]);
    changedCycle.cases[1].cycleOpenedAtMs += 1;
    for (const batch of [partial, changedCycle, estimates([4, Number.NaN, 0])]) {
      const result = projectEstimatedReviewPrefix(input, batch);
      expect(ids(result.fitting)).toEqual([1]);
      expect(ids(result.unknown)).toEqual([2,3]);
      expect(result.outside).toEqual([]);
    }
  });

  it("não atribui capacidade se fuso, semana, instante ou gasto divergem", () => {
    const valid = estimates([3,3,3]);
    for (const batch of [
      {...valid, timeZone:"UTC"}, {...valid, weekStartDate:"2026-03-02"},
      {...valid, asOfMs:asOfMs-1},
    ]) {
      expect(ids(projectEstimatedReviewPrefix(input, batch).unknown)).toEqual([1,2,3]);
    }
    expect(ids(projectEstimatedReviewPrefix({...input,spentMinutesThisWeek:null}, valid).unknown))
      .toEqual([1,2,3]);
  });

  it("não resolve observações duplicadas pela ordem de entrega", () => {
    const original = estimates([1,1,1]);
    const duplicate = {...original, cases:[...original.cases, {...original.cases[0],minutes:22}]};
    expect(ids(projectEstimatedReviewPrefix(input, duplicate).unknown)).toEqual([1,2,3]);
  });
});

describe("prévia inativa de alerta consolidado de capacidade", () => {
  const timeZone = "America/Sao_Paulo";
  const weekStartDate = "2026-03-09";
  const asOfMs = Date.parse("2026-03-12T12:00:00.000Z");
  const minute = (minutes: number) => ({timeZone, weekStartDate, minutes});
  const cases = [
    activeCase(1, {recordedDeadlineDate:"2026-03-11"}),
    activeCase(2, {recordedDeadlineDate:"2026-03-12"}),
    activeCase(3, {
      recordedDeadlineDate:"2026-03-16", factors:{...established,affectedUsers90d:0},
    }),
    activeCase(4, {factors:{...established,affectedUsers90d:0}}),
    activeCase(5, {factors:null}),
  ];
  const input = {
    cases, asOfMs, timeZone, spentMinutesThisWeek:minute(59),
    outstandingDemandMinutes:null,
  };
  const estimates = {
    asOfMs, timeZone, weekStartDate,
    cases: [{id:1, cycleOpenedAtMs:OPENED, minutes:2}],
  };

  it("separa atraso, risco na semana, prazo posterior e ausência de meta", () => {
    expect(projectCapacityAlertPreview(input,estimates)).toMatchObject({
      status:"overload_preview",basis:"ordered_estimates",
      capacity:{remainingMinutes:1},pendingAssessmentIds:[5],
      cases:[
        {id:1, deadlineSignal:"already_overdue", deadlineDate:"2026-03-11"},
        {id:2, deadlineSignal:"at_risk_this_week", deadlineDate:"2026-03-12"},
        {id:3, deadlineSignal:"outside_current_week", deadlineDate:"2026-03-16"},
        {id:4, deadlineSignal:"no_target", deadlineDate:null},
      ],
    });
  });

  it("uma sobrecarga agregada não inventa casos afetados", () => {
    expect(projectCapacityAlertPreview({...input,outstandingDemandMinutes:minute(2)},null))
      .toMatchObject({status:"overload_preview",basis:"aggregate_only",cases:[],
        unattributedRankedIds:[1,2,3,4],pendingAssessmentIds:[5]});
  });

  it("a ausência de prova de sobrecarga não equivale a folga", () => {
    expect(projectCapacityAlertPreview(input,null).status).toBe("unknown");
  });

  it("não mascara conflito entre folga agregada e fila estimada", () => {
    expect(projectCapacityAlertPreview({...input,outstandingDemandMinutes:minute(0)},estimates))
      .toMatchObject({status:"inconsistent",
        evidence:{aggregate:"fits",ordered:"overloaded",caseIds:[1,2,3,4]}});
  });

  const rankedOnly = cases.slice(0, 4);
  const fullSnapshot = {
    ...estimates,
    cases: rankedOnly.map(row => ({
      id: row.id, cycleOpenedAtMs: row.cycleOpenedAtMs, minutes: 0.25,
    })),
  };

  it("expõe sobrecarga agregada em conflito com fila completamente estimada que cabe", () => {
    expect(projectCapacityAlertPreview({
      ...input, cases: rankedOnly, outstandingDemandMinutes: minute(2),
    }, fullSnapshot)).toMatchObject({
      status: "inconsistent",
      evidence: { aggregate: "overloaded", ordered: "fits", caseIds: [1, 2, 3, 4] },
    });
  });

  const zeroSnapshot = {
    ...fullSnapshot,
    cases: fullSnapshot.cases.map(row => ({ ...row, minutes: 0 })),
  };
  const spentOverBudget = {
    ...input, cases: rankedOnly, spentMinutesThisWeek: minute(61),
  };

  it.each([null, 0])("gasto já excedido e demanda %s não contradizem uma fila que cabe", demand => {
    const request = {
      ...spentOverBudget, outstandingDemandMinutes: demand === null ? null : minute(demand),
    };
    const before = JSON.stringify(request);
    const estimated = projectEstimatedReviewPrefix(request, zeroSnapshot);
    expect(estimated.fitting.map(({id, deadlineDate}) => ({id, deadlineDate}))).toEqual([
      {id:1, deadlineDate:"2026-03-11"}, {id:2, deadlineDate:"2026-03-12"},
      {id:3, deadlineDate:"2026-03-16"}, {id:4, deadlineDate:null},
    ]);
    expect(estimated.outside).toEqual([]);
    expect(estimated.unknown).toEqual([]);
    expect(projectCapacityAlertPreview(request, zeroSnapshot)).toMatchObject({
      status:"overload_preview", basis:"aggregate_only",
      capacity:{remainingMinutes:0, exceedsCapacity:true},
      cases:[], unattributedRankedIds:[], pendingAssessmentIds:[], pendingAssessmentCount:0,
    });
    expect(JSON.stringify(request)).toBe(before);
  });

  it("distingue demanda incompatível e igualdade ao orçamento com a mesma fila", () => {
    const demand = { ...spentOverBudget, outstandingDemandMinutes: minute(1) };
    expect(projectCapacityAlertPreview(demand, zeroSnapshot)).toMatchObject({
      status:"inconsistent", capacity:{remainingMinutes:0, exceedsCapacity:true},
      evidence:{aggregate:"overloaded", ordered:"fits", caseIds:[1,2,3,4]},
    });
    // With genuinely outstanding work, preserve ordered attribution even
    // when the entire weekly allowance has already been consumed.
    const positiveSnapshot = {...zeroSnapshot, cases:zeroSnapshot.cases.map(row =>
      row.id === 1 ? {...row, minutes:1} : row)};
    expect(projectCapacityAlertPreview(demand, positiveSnapshot)).toMatchObject({
      status:"overload_preview", basis:"ordered_estimates", cases:[
        {id:1,deadlineDate:"2026-03-11"},{id:2,deadlineDate:"2026-03-12"},
        {id:3,deadlineDate:"2026-03-16"},{id:4,deadlineDate:null},
      ],
    });
    expect(projectCapacityAlertPreview({
      ...spentOverBudget, spentMinutesThisWeek: minute(60), outstandingDemandMinutes:minute(0),
    },zeroSnapshot)).toMatchObject({
      status:"not_overloaded", capacity:{remainingMinutes:0, exceedsCapacity:false},
    });
  });

  it("não infere conflito inverso se a fila, a estimativa ou o vínculo ainda são incompletos", () => {
    const aggregate = { ...input, outstandingDemandMinutes: minute(2) };
    for (const [queue, snapshot] of [
      [cases, fullSnapshot],
      [rankedOnly, { ...fullSnapshot, cases: fullSnapshot.cases.slice(0, 3) }],
      [rankedOnly, { ...fullSnapshot, asOfMs: asOfMs - 1 }],
      [[], null],
    ] as const) {
      expect(projectCapacityAlertPreview({ ...aggregate, cases: queue }, snapshot))
        .toMatchObject({ status: "overload_preview", basis: "aggregate_only", cases: [] });
    }
  });

  it("não gera prévia de alerta quando demanda e saldo apurados são iguais", () => {
    const complete = {...estimates,cases:cases.slice(0,4).map(row=>({
      id:row.id,cycleOpenedAtMs:row.cycleOpenedAtMs,minutes:row.id===1?1:0,
    }))};
    expect(projectCapacityAlertPreview({...input,outstandingDemandMinutes:minute(1)},complete).status)
      .toBe("not_overloaded");
  });

  describe("projeção vinculada a um snapshot, sem política de validade temporal", () => {
    const snapshotId = "synthetic-revision-001";
    const bind = (minutes: number) => ({...minute(minutes), snapshotId, asOfMs});
    const caseSnapshot = { cases, snapshotId, asOfMs };
    const snapshot = {
      asOfMs, timeZone, snapshotId, caseSnapshot,
      spentMinutesThisWeek: bind(59), outstandingDemandMinutes: bind(2),
    };
    const byCase = {...estimates, snapshotId};

    it("combina agregado e estimativas apenas sob a mesma identidade explícita", () => {
      expect(projectCapacityAlertPreviewForSnapshot(snapshot, byCase))
        .toMatchObject({status: "overload_preview", basis: "ordered_estimates", capacity: {remainingMinutes: 1}});
    });

    it.each([-1, 1])("não reutiliza gasto de outro instante da mesma semana (%d)", offset => {
      expect(projectCapacityAlertPreviewForSnapshot({
        ...snapshot, spentMinutesThisWeek: {...bind(59), asOfMs: asOfMs + offset},
      }, byCase)).toMatchObject({
        status: "unknown", capacity: {remainingMinutes: null, exceedsCapacity: null},
      });
    });

    it("mantém excedente do gasto sem inventar conflito com a fila vinculada", () => {
      const spent = {...snapshot, caseSnapshot:{...caseSnapshot, cases:rankedOnly},
        spentMinutesThisWeek:bind(61)};
      const zero = {...zeroSnapshot, snapshotId};
      // Unbound demand is unknown, not evidence of a conflict.
      for (const demand of [null, bind(0), {...bind(1),snapshotId:"different-revision"}]) {
        expect(projectCapacityAlertPreviewForSnapshot({
          ...spent, outstandingDemandMinutes:demand,
        },zero)).toMatchObject({
          status:"overload_preview", basis:"aggregate_only", capacity:{remainingMinutes:0,exceedsCapacity:true},
          cases:[], unattributedRankedIds:[], pendingAssessmentIds:[], pendingAssessmentCount:0,
        });
      }
      expect(projectCapacityAlertPreviewForSnapshot({
        ...spent, outstandingDemandMinutes:bind(1),
      },zero)).toMatchObject({
        status:"inconsistent", evidence:{aggregate:"overloaded",ordered:"fits",caseIds:[1,2,3,4]},
      });
      expect(projectCapacityAlertPreviewForSnapshot({
        ...spent, spentMinutesThisWeek:bind(60), outstandingDemandMinutes:bind(0),
      },zero)).toMatchObject({
        status:"not_overloaded", capacity:{remainingMinutes:0,exceedsCapacity:false},
      });
    });

    it("não mistura demanda de outro snapshot com o gasto no mesmo instante", () => {
      expect(projectCapacityAlertPreviewForSnapshot({
        ...snapshot, outstandingDemandMinutes: {...bind(2), snapshotId: "different-revision"},
      }, null)).toMatchObject({status: "unknown", capacity: {remainingMinutes: 1, exceedsCapacity: null}});
    });

    it("não atribui casos a uma sobrecarga agregada usando estimativas de outro snapshot", () => {
      expect(projectCapacityAlertPreviewForSnapshot(snapshot, {...byCase, snapshotId: "different-revision"}))
        .toMatchObject({status: "overload_preview", basis: "aggregate_only", cases: []});
    });

    it("não atribui casos nem prazos com fila ausente ou de outra versão", () => {
      for (const unboundCases of [
        null,
        { ...caseSnapshot, snapshotId: "different-revision" },
        { ...caseSnapshot, asOfMs: asOfMs - 1 },
      ]) {
        expect(projectCapacityAlertPreviewForSnapshot({
          ...snapshot, caseSnapshot: unboundCases,
        }, byCase)).toMatchObject({
          status: "overload_preview", basis: "aggregate_only", cases: [],
          unattributedRankedIds: [], pendingAssessmentIds: [],
        });
      }
    });

    it("distingue casos não verificados de uma fila vazia na versão certa", () => {
      const withSpareCapacity = { ...snapshot, outstandingDemandMinutes: bind(0) };
      expect(projectCapacityAlertPreviewForSnapshot({
        ...withSpareCapacity, caseSnapshot: null,
      }, null)).toMatchObject({ status: "unknown", capacity: { exceedsCapacity: false } });
      expect(projectCapacityAlertPreviewForSnapshot({
        ...withSpareCapacity, caseSnapshot: { ...caseSnapshot, cases: [] },
      }, null)).toMatchObject({ status: "not_overloaded", capacity: { exceedsCapacity: false } });
    });

    it("separa a contagem de avaliação pendente da folga agregada e da fila indisponível", () => {
      const inputWithSpareCapacity = { ...snapshot, outstandingDemandMinutes: bind(0) };
      const unassessedOnly = { ...caseSnapshot, cases: [activeCase(5, { factors: null })] };
      const casesWithNoPending = { ...caseSnapshot, cases: [] };
      expect(projectCapacityAlertPreviewForSnapshot({
        ...inputWithSpareCapacity, caseSnapshot: unassessedOnly,
      }, null)).toMatchObject({ status: "not_overloaded", pendingAssessmentCount: 1 });
      expect(projectCapacityAlertPreviewForSnapshot({
        ...inputWithSpareCapacity, caseSnapshot: casesWithNoPending,
      }, null)).toMatchObject({ status: "not_overloaded", pendingAssessmentCount: 0 });
      for (const unavailable of [null, { ...unassessedOnly, snapshotId: "old" }]) {
        expect(projectCapacityAlertPreviewForSnapshot({
          ...inputWithSpareCapacity, caseSnapshot: unavailable,
        }, null)).toMatchObject({ status: "unknown", pendingAssessmentCount: null });
        expect(projectCapacityAlertPreviewForSnapshot({
          ...snapshot, caseSnapshot: unavailable,
        }, null)).toMatchObject({
          status: "overload_preview", basis: "aggregate_only", pendingAssessmentCount: null,
        });
      }
    });

    it("muda o caso excedente ao mudar a ordem, mas só atribui com versões coerentes", () => {
      const order = (weights: number[]) => weights.map((affectedUsers90d, i) => ({
        id: i + 1, cycleOpenedAtMs: asOfMs - 3 * 86_400_000, recordedDeadlineDate: null,
        factors: {
          scope: "global" as const, severity: 3 as const, affectedUsers90d,
          occurrences90d: 20, effort: [], readyEvidence: [],
        },
      }));
      const before = { ...caseSnapshot, cases: order([100, 20]) };
      const afterId = "synthetic-revision-002";
      const after = { ...caseSnapshot, snapshotId: afterId, cases: order([20, 100]) };
      const scenario = (revision: string, observedCases: typeof before) => {
        const aggregate = (minutes: number) => ({ ...bind(minutes), snapshotId: revision });
        return projectCapacityAlertPreviewForSnapshot({
          ...snapshot, snapshotId: revision, caseSnapshot: observedCases,
          spentMinutesThisWeek: aggregate(30), outstandingDemandMinutes: aggregate(36),
        }, {
          ...byCase, snapshotId: revision,
          cases: after.cases.map(({ id, cycleOpenedAtMs }, i) => ({
            id, cycleOpenedAtMs, minutes: i === 0 ? 28 : 8,
          })),
        });
      };
      expect(scenario(snapshotId, before)).toMatchObject({
        status: "overload_preview", basis: "ordered_estimates", cases: [{ id: 2 }],
        capacity: { remainingMinutes: 30 },
      });
      expect(scenario(afterId, after)).toMatchObject({
        status: "overload_preview", basis: "ordered_estimates", cases: [{ id: 1 }],
        capacity: { remainingMinutes: 30 },
      });
      expect(scenario(afterId, before)).toMatchObject({
        status: "overload_preview", basis: "aggregate_only", cases: [],
        capacity: { remainingMinutes: 30 },
      });
    });

    it("não transforma uma identidade vazia em observação válida", () => {
      expect(projectCapacityAlertPreviewForSnapshot({
        ...snapshot, snapshotId: " ",
        spentMinutesThisWeek: {...bind(59), snapshotId: " "},
        outstandingDemandMinutes: {...bind(2), snapshotId: " "},
      }, null)).toMatchObject({status: "unknown", capacity: {remainingMinutes: null}});
    });

    it("preserva zero atual e não transforma ausência de gasto em zero", () => {
      const current = {...snapshot, spentMinutesThisWeek: bind(0)};
      expect(projectCapacityAlertPreviewForSnapshot(current, null).capacity.remainingMinutes).toBe(60);
      expect(projectCapacityAlertPreviewForSnapshot({...current, spentMinutesThisWeek: null}, null))
        .toMatchObject({status: "unknown", capacity: {remainingMinutes: null}});
    });

    it("preserva sobrecarga sustentada pela fila quando só a demanda agregada diverge", () => {
      expect(projectCapacityAlertPreviewForSnapshot({
        ...snapshot, outstandingDemandMinutes: {...bind(0), asOfMs: asOfMs - 1},
      }, byCase)).toMatchObject({
        status: "overload_preview", basis: "ordered_estimates", capacity: {exceedsCapacity: null},
      });
    });

    it("mantém a validação independente de fuso, semana e valores", () => {
      const mismatches = [{timeZone: "UTC"}, {weekStartDate: "2026-03-02"}, {minutes: Number.NaN}];
      for (const field of mismatches) {
        expect(projectCapacityAlertPreviewForSnapshot({
          ...snapshot, outstandingDemandMinutes: {...bind(2), ...field},
        }, null)).toMatchObject({status: "unknown", capacity: {remainingMinutes: 1, exceedsCapacity: null}});
      }
    });
  });
});
