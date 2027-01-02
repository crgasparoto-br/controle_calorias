import { inspectInactiveOriginalClarificationDisposition } from "./whatsappR4OriginalClarificationDisposition.preview";
import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  diagnoseFoodMaterialClarificationEvidence,
  createPinnedLinguisticReader,
  type SyntheticR4TranscriptContext,
  diagnoseNeutralLiteralMeasure,
  NEUTRAL_LITERAL_METRIC_TEXT,
  TERMINAL_UNBOUND_METRIC,
  TERMINAL_CONSTITUENT_METRIC,
  TERMINAL_METRIC_CLAUSE_BATCH,
  TERMINAL_MATERIAL_CLAUSE_COMPOSITION,
  BOUND_UNMEASURED_AFFIRMATION,
  GOVERNED_TERMINAL_METRIC_TEXT_V2,
  diagnoseFoodMaterialUnquantifiedIncrements,
  type GovernedLexiconEntry,
  type LinguisticRequest,
} from "./linguisticComprehension";
import {
  parseFoodMaterialClarificationObservationBatch,
  type FoodMaterialClarificationObservation,
} from "./schemas";

import { parseNeutralWrittenAffectedMeasure, parseWrittenAffectedMeasure, parseTerminalUnboundMeasure } from "./materialObservationSchemas";
import { isCompleteHardSemicolonPartition } from "./linguisticSurface";

const request = (rawText: string): LinguisticRequest => ({
  rawText, sourceRef: "fixture:clarification-lcl", modality: "text",
  ownerUserId: null, lexiconRevision: "test-only:written-measure",
  now: new Date("2026-11-27T00:00:00Z"),
});
const lexicon = (entries: GovernedLexiconEntry[] = []) => ({
  load: async () => entries,
});
const tail = "com mais um pouco e mais um pouco";
const writtenTurn = (prefix: string) => "Café com 2 g de açúcar e " + prefix + " " + tail;

async function pending(raw: string, entries: GovernedLexiconEntry[] = []) {
  const input = request(raw);
  const result = await diagnoseFoodMaterialClarificationEvidence(input, lexicon(entries));
  if (result.ok || result.reason !== "unproven-material") throw new Error("expected typed pending result");
  return result.affected.flatMap(row => row.pendingObservation ? [row.pendingObservation] : []);
}

describe("literal terminal métrico sem nominal classificado, exclusivamente opt-in", () => {
  it.each([
    ["  Nabo 25,5 g  ", "25,5 g", 25.5, "g"],
    ["Manga 125 ml", "125 ml", 125, "ml"],
    ["de 125 g", "125 g", 125, "g"],
    ["Peso 125 g", "125 g", 125, "g"],
  ] as const)("retém apenas a medida escrita de %s", async (raw, literal, value, unit) => {
    const input = request(raw);
    const result = await diagnoseFoodMaterialClarificationEvidence(
      input, lexicon(), undefined, undefined, NEUTRAL_LITERAL_METRIC_TEXT);
    expect(result.ok).toBe(false);
    if (result.ok || result.reason !== "unproven-material") throw Error("affected-only literal expected");
    expect(result.observations).toEqual([]);
    expect(result.affected).toHaveLength(1);
    const affected = result.affected[0];
    const descriptor = { profile: "neutral_literal_v1", writtenNominal: null,
      measure: { literal, value, unit, anchor: { sourceRef: input.sourceRef, region: null,
        span: { start: raw.indexOf(literal), end: raw.indexOf(literal) + literal.length } } } };
    expect(affected.neutralWrittenMeasure).toEqual(descriptor);
    expect(affected.pendingObservation).toBeUndefined();
    expect(affected.writtenMeasureForClarification).toBeUndefined();
    expect(affected.surfaceSpan).toEqual({ sourceRef: input.sourceRef, region: null,
      span: { start: raw.length - raw.trimStart().length, end: raw.trimEnd().length } });
    expect(parseNeutralWrittenAffectedMeasure(descriptor, raw, affected.surfaceSpan)).toEqual(descriptor);
    expect(await diagnoseNeutralLiteralMeasure(input, lexicon(), NEUTRAL_LITERAL_METRIC_TEXT)).toEqual({
      surfaceSpan: affected.surfaceSpan, measure: descriptor,
    });
    expect(parseWrittenAffectedMeasure(descriptor, raw, affected.surfaceSpan)).toBeNull();
    for (const forged of [
      { ...descriptor, profile: "other" },
      { ...descriptor, writtenNominal: { literal: "Nabo", anchor: descriptor.measure.anchor } },
      { ...descriptor, owner: 1 },
      { ...descriptor, measure: { ...descriptor.measure, value: value + 1 } },
      { ...descriptor, measure: { ...descriptor.measure, unit: unit === "g" ? "ml" : "g" } },
      { ...descriptor, measure: { ...descriptor.measure, literal: literal + " " } },
      { ...descriptor, measure: { ...descriptor.measure, anchor: { ...descriptor.measure.anchor, sourceRef: "wrong" } } },
      { ...descriptor, measure: { ...descriptor.measure, anchor: { ...descriptor.measure.anchor,
        span: { start: descriptor.measure.anchor.span.start + 1, end: descriptor.measure.anchor.span.end } } } },
    ]) expect(parseNeutralWrittenAffectedMeasure(forged, raw, affected.surfaceSpan)).toBeNull();
    const previous = await diagnoseFoodMaterialClarificationEvidence(input, lexicon());
    expect(JSON.stringify(previous)).not.toContain("neutral_literal_v1");
    const audio = await diagnoseFoodMaterialClarificationEvidence(
      { ...input, modality: "audio_transcript" }, lexicon(), undefined, undefined, NEUTRAL_LITERAL_METRIC_TEXT);
    expect(JSON.stringify(audio)).not.toContain("neutral_literal_v1");
    expect(await diagnoseNeutralLiteralMeasure(
      { ...input, modality: "audio_transcript" }, lexicon(), NEUTRAL_LITERAL_METRIC_TEXT)).toBeNull();
    expect(await diagnoseNeutralLiteralMeasure(input, lexicon(),
      Symbol("wrong") as typeof NEUTRAL_LITERAL_METRIC_TEXT)).toBeNull();
  });

  it.each(["comi Nabo 25 g", "Light 125 g", "sem 125 g", "mais 125 g", "ou 125 g",
    "Nabo 1,234 g", "Nabo 125 g; Pera 30 g", "Nabo 2 125 g", "Nabo-2 125 g",
    "Nabo 125 gramas", "Nabo 125 g no almoço", "125 g de Nabo", "Nabo 0 g",
  ])("não cria diagnóstico terminal em sintaxe incompatível: %s", async raw => {
    const result = await diagnoseFoodMaterialClarificationEvidence(
      request(raw), lexicon(), undefined, undefined, NEUTRAL_LITERAL_METRIC_TEXT);
    expect(JSON.stringify(result)).not.toContain("neutral_literal_v1");
    expect(await diagnoseNeutralLiteralMeasure(request(raw), lexicon(), NEUTRAL_LITERAL_METRIC_TEXT)).toBeNull();
  });

  it("does not project legacy affected/pending evidence or a mixed scope", async () => {
    for (const raw of [writtenTurn("35 ml de cacau"), "Nabo 25,5 g; Pera 125 ml", "120 g de pera"]) {
      expect(await diagnoseNeutralLiteralMeasure(request(raw), lexicon(), NEUTRAL_LITERAL_METRIC_TEXT)).toBeNull();
    }
  });
});

describe("slots locais de esclarecimento sem autoridade material", () => {
  it.each([
    ["35 ml de cacau", "35 ml", 35, "ml", "cacau"],
    ["15,5 g de jaca", "15,5 g", 15.5, "g", "jaca"],
    ["0015,50 g de jaca", "0015,50 g", 15.5, "g", "jaca"],
    ["0,25 KG de açai", "0,25 KG", 0.25, "kg", "açai"],
    ["14 ml de caju", "14 ml", 14, "ml", "caju"],
    ["14 ml", "14 ml", 14, "ml", null],
  ] as const)("pina o numeral e unidade da superfície de %s, sem conversão",
    async (prefix, literal, value, unit, nominal) => {
      const raw = "🍊; " + writtenTurn(prefix);
      const rows = await pending(raw);
      expect(rows).toHaveLength(2);
      expect(rows[0].clarificationEvidence?.measure).toMatchObject({
        literal, value, unit, anchor: { span: { start: raw.indexOf(literal), end: raw.indexOf(literal) + literal.length } },
      });
      expect(rows[0].clarificationEvidence?.writtenNominal?.literal ?? null).toBe(nominal);
      expect(rows[1].clarificationEvidence).toBeNull();
      expect(rows.every(row => row.quantityHints.value === null && row.identityHints.foodName === null)).toBe(true);
      expect(parseFoodMaterialClarificationObservationBatch(rows).ok).toBe(true);
    });

  it.each(["2 g de leite quente", "0 ml de leite", "1/2 g de leite", "20 gramas de leite",
    "2 ml de", "2 ml de ml", "35ml de cacau", "35 ml cacau",
    "2 ml de integral", "2 ml de tres", "2 g de da", "9007199254740993 ml de laranja",
    "15,500000000000000001 g de jaca"])("mantém a pendência sem ampliar o dialeto de evidência: %s", async prefix => {
    const input = request(writtenTurn(prefix));
    const before = await diagnoseFoodMaterialUnquantifiedIncrements(input, lexicon());
    const rows = await pending(input.rawText);
    expect(rows.every(row => row.clarificationEvidence === null)).toBe(true);
    if (before.ok || before.reason !== "unproven-material") throw new Error("expected previous pending");
    expect(rows.map(row => row.observationId)).toEqual(
      before.affected.flatMap(row => row.pendingObservation ? [row.observationId] : []),
    );
  });

  it("exige o relógio explícito do snapshot antes de ler o léxico", async () => {
    const input = request(writtenTurn("100 ml de leite"));
    const store = { load: async () => { throw new Error("must not read without clock"); } };
    for (const now of [undefined, new Date(NaN)]) {
      expect(await diagnoseFoodMaterialClarificationEvidence({ ...input, now }, store))
        .toEqual({ ok: false, reason: "unsupported-input" });
    }
  });

  it("um homônimo vigente no léxico retém a dúvida sem simular ausência de nome", async () => {
    const raw = writtenTurn("100 ml de leite");
    const unitAlias: GovernedLexiconEntry = {
      id: 77, term: "leite", normalizedTerm: "leite", kind: "unit_term",
      targetType: "canonical_term", targetRef: "copo", locale: "pt-BR",
      scope: "global", userId: null, source: "imported", status: "verified",
      confidence: 1, requiresClarification: false, current: true,
      validFrom: null, validTo: null,
    };
    const active = await pending(raw, [unitAlias]);
    const expired = await pending(raw, [{ ...unitAlias, validTo: request(raw).now! }]);
    expect(active).toHaveLength(2);
    expect(active[0].clarificationEvidence).toBeNull();
    expect(expired[0].clarificationEvidence?.writtenNominal?.literal).toBe("leite");
    const fixed = request(raw);
    const result = await diagnoseFoodMaterialClarificationEvidence(fixed, { load: async ({ now }) => {
      // Transport receives the pinned value, not a mutable reference to
      // the Date still used locally to arbitrate applicable rows.
      expect(now.getTime()).toBe(fixed.now!.getTime());
      now.setUTCFullYear(2030);
      return [{ ...unitAlias, validTo: new Date("2026-11-28T00:00:00Z") }];
    } });
    if (result.ok || result.reason !== "unproven-material") throw new Error("expected pending");
    expect(result.affected[0].pendingObservation?.clarificationEvidence).toBeNull();

  });
});

describe("R4 recusa evidência usada como autoridade", () => {
  it("recusa autoridade externa do operador, nome apagado e identidade sugerida no item", async () => {
    const [row] = await pending(writtenTurn("100 ml de leite"));
    expect(row.clarificationEvidence).not.toBeNull();
    const changes: ((item: FoodMaterialClarificationObservation) => void)[] = [
      item => { item.evidence[0].verified = true; },
      item => { item.evidence[0].sourceId = 50; },
      item => { item.clarificationEvidence!.writtenNominal = null; },
      item => { item.identityHints.brand = "inventada"; },
      item => { item.quantityHints.servingText = "reutilização"; },
      item => { item.clarificationEvidence!.operatorEvidenceId += ":wrong"; },
    ];
    for (const change of changes) {
      const clone = structuredClone(row);
      change(clone);
      expect(parseFoodMaterialClarificationObservationBatch([clone]).ok).toBe(false);
    }
  });

  it.each(["cada", "isso", "dele", "também", "talvez", "depois", "beber", "framboesa",
    "CÁJU", "inventadomo"])("não confunde uma palavra escrita com prova de papel nominal: %s", async token => {
    const [reference] = await pending(writtenTurn("100 ml de caju"));
    const proof = reference.clarificationEvidence;
    if (!proof?.writtenNominal?.anchor.span) throw new Error("expected positive witness");
    const rows = await pending(writtenTurn("100 ml de " + token));
    expect(rows).toHaveLength(2);
    expect(rows.every(row => row.clarificationEvidence === null)).toBe(true);
    expect(parseFoodMaterialClarificationObservationBatch(rows).ok).toBe(true);

    const [first, second] = rows;
    const start = proof.writtenNominal.anchor.span.start;
    const fabricated = {
      ...first,
      clarificationEvidence: {
        ...proof,
        operatorEvidenceId: first.evidence[0].evidenceId,
        writtenNominal: { literal: token, anchor: { ...proof.writtenNominal.anchor,
          span: { start, end: start + token.length },
        } },
      },
    };
    expect(parseFoodMaterialClarificationObservationBatch([fabricated, second]).ok).toBe(false);
    expect(parseFoodMaterialClarificationObservationBatch([
      { ...fabricated, clarificationEvidence: { ...fabricated.clarificationEvidence, writtenNominal: null } }, second,
    ]).ok).toBe(false);
  });

  it("a segunda observação não reutiliza as âncoras da primeira", async () => {
    const [first, second] = await pending(writtenTurn("100 ml de leite"));
    const transplanted = {
      ...second,
      clarificationEvidence: { ...first.clarificationEvidence!, operatorEvidenceId: second.evidence[0].evidenceId },
    };
    expect(parseFoodMaterialClarificationObservationBatch([first, transplanted]).ok).toBe(false);
  });
});

describe("N8-20: disposition of the original text, not a reply proposal", () => {
  // Public historical fixture 13edeb594131f18c231b6c8a118d1a1995386c73; not a holdout.
  const rawText = "café com uma colher de chá de açúcar e um bolo com açúcar e 2 saquinhos de açúcar";
  const input = { ...request(rawText), sourceRef: "public-fixture:N8-20", ownerUserId: 17 };

  it("preserves exact literal anchors without forwarding a material observation", async () => {
    const canonical = await diagnoseFoodMaterialClarificationEvidence(input, lexicon());
    if (canonical.ok || canonical.reason !== "unproven-material") throw new Error("expected canonical ambiguity");
    const result = await inspectInactiveOriginalClarificationDisposition(input, lexicon());
    if (result.status !== "clarification-needed") throw new Error(`expected clarification, got ${result.status}`);
    const literal = (row: typeof canonical.affected[number]) => {
      const span = row.surfaceSpan.span;
      if (!span) throw new Error("expected text span");
      return { observationId: row.observationId, start: span.start, end: span.end,
        literal: rawText.slice(span.start, span.end) };
    };
    expect(result).toStrictEqual({
      status: "clarification-needed", reason: "unproven-material",
      source: { sourceRef: input.sourceRef, ownerUserId: 17, lexiconRevision: input.lexiconRevision, modality: "text" },
      retained: canonical.observations.map(literal),
      affected: canonical.affected.map(literal),
    });
    expect(result.retained.some(row => row.start === 0 && row.literal.startsWith("café"))).toBe(true);
    const affected = result.affected.find(row => row.literal.includes("2 saquinhos de açúcar"));
    expect(affected).toBeDefined();
    expect(affected?.end).toBe(rawText.length);
    expect(result.retained.map(row => row.observationId)).not.toContain(affected?.observationId);
  });

  it("pins owner, origin, revision, clock and text across the lexicon read", async () => {
    const first = { ...input, now: new Date(input.now!.getTime()) };
    const baseline = await inspectInactiveOriginalClarificationDisposition(first, lexicon());
    expect(baseline.status).toBe("clarification-needed");
    let calls = 0;
    const actual = await inspectInactiveOriginalClarificationDisposition(first, { load: async query => {
      expect(query).toMatchObject({ ownerUserId: 17, revision: input.lexiconRevision, now: input.now });
      ++calls;
      first.ownerUserId = 18;
      first.sourceRef = "public-fixture:other";
      first.lexiconRevision = "other";
      first.rawText = "x".repeat(rawText.length);
      first.now!.setUTCFullYear(2030);
      return [];
    } });
    expect(calls).toBe(1);
    expect(actual).toStrictEqual(baseline);
  });

  it("does not turn unsupported input, a failed read or ordinary text into a question", async () => {
    expect(await inspectInactiveOriginalClarificationDisposition({ ...input, now: undefined }, lexicon()))
      .toEqual({ status: "unavailable", reason: "unsupported-input" });
    expect(await inspectInactiveOriginalClarificationDisposition(input, {
      load: async () => { throw new Error("fixture lexicon unavailable"); },
    })).toEqual({ status: "unavailable", reason: "diagnostic-failed" });
    expect(await inspectInactiveOriginalClarificationDisposition({ ...input, rawText: "café" }, lexicon()))
      .toEqual({ status: "no-material-question" });
  });
});

describe("terminal metric occurrence without established owner, only the new explicit LCL profile", () => {
  const select = (raw: string, modality: LinguisticRequest["modality"],
    entries: GovernedLexiconEntry[] = []) => diagnoseFoodMaterialClarificationEvidence(
      { ...request(raw), modality }, lexicon(entries), undefined, undefined, TERMINAL_UNBOUND_METRIC);

  it.each([
    ["Bolo de caneca 35,5 g; crepe com leite; banana cinco g.", [
      ["35,5 g", 35.5, "g"], ["cinco g", 5, "g"],
    ]],
    ["Pe\u0302ra 12,5 g; Pêra 12.5g", [["12,5 g", 12.5, "g"], ["12.5g", 12.5, "g"]]],
    ["Nabo 25.5 g; Manga 120 ml; Pera trinta e cinco g", [
      ["25.5 g", 25.5, "g"], ["120 ml", 120, "ml"], ["trinta e cinco g", 35, "g"],
    ]],
    ["Pera dois vírgula cinco g; Nabo meia kg; Manga 1/2 kg", [
      ["dois vírgula cinco g", 2.5, "g"], ["meia kg", 0.5, "kg"], ["1/2 kg", 0.5, "kg"],
    ]],
    ["Nabo 4503599627370495 e meio g; Pera 1/5 kg; Manga 3/6 kg; Goiaba 1/8 kg", [
      ["4503599627370495 e meio g", 4503599627370495.5, "g"],
      ["1/5 kg", 0.2, "kg"], ["3/6 kg", 0.5, "kg"], ["1/8 kg", 0.125, "kg"],
    ]],
    ["🍊; Pera 5 gramas; Nabo 5 g; Manga 1 e meio g.", [
      ["5 gramas", 5, "g"], ["5 g", 5, "g"], ["1 e meio g", 1.5, "g"],
    ]],
  ] as const)("conserves exact metric occurrences without choosing their owner: %s", async (raw, expected) => {
    for (const modality of ["text", "audio_transcript"] as const) {
      const result = await select(raw, modality);
      if (result.ok || result.reason !== "unproven-material") throw Error("expected affected result");
      const metrics = result.affected.flatMap(row => row.terminalUnboundMeasure ? [{
        scope: row.surfaceSpan, value: row.terminalUnboundMeasure,
      }] : []);
      expect(metrics).toHaveLength(expected.length);
      expect(metrics.map(({ value }) => [value.measure.literal, value.measure.value, value.measure.unit]))
        .toEqual(expected);
      for (const { value, scope } of metrics) {
        const start = raw.indexOf(value.measure.literal, scope.span!.start);
        expect(value).toEqual({
          profile: "terminal_unbound_metric_v1", writtenNominal: null,
          binding: { status: "unresolved", reason: "owner_unknown" },
          measure: { literal: value.measure.literal, value: value.measure.value, unit: value.measure.unit,
            anchor: { sourceRef: request(raw).sourceRef, region: null,
              span: { start, end: start + value.measure.literal.length } } },
        });
        expect(parseTerminalUnboundMeasure(value, raw, scope)).toEqual(value);
        expect(parseNeutralWrittenAffectedMeasure(value, raw, scope)).toBeNull();
        expect(parseWrittenAffectedMeasure(value, raw, scope)).toBeNull();
        expect(result.affected.find(row => row.terminalUnboundMeasure === value)?.pendingObservation).toBeUndefined();
        expect(result.observations.some(row => row.surfaceSpan.span!.start < scope.span!.end &&
          scope.span!.start < row.surfaceSpan.span!.end)).toBe(false);
      }
      const ordinary = await diagnoseFoodMaterialClarificationEvidence({ ...request(raw), modality }, lexicon());
      expect(JSON.stringify(ordinary)).not.toContain("terminal_unbound_metric_v1");
      if ("observations" in ordinary) expect(result.observations).toEqual(
        ordinary.observations.filter(row => !metrics.some(({ scope }) =>
          row.surfaceSpan.span!.start < scope.span!.end && scope.span!.start < row.surfaceSpan.span!.end)));
    }
  });

  it.each([
    "Pera 1,500 g", "Pera 35 g. Manga 5 ml", "Pera 35 g e Manga 5 ml",
    "Pera 35 g 5 ml", "Pera 2 5 g", "Pera dois vírgula, cinco g", "Pera vinte e vinte g",
    "Pera com leite 5 g", "Pera sem leite 5 g", "Pera de 5 g",
    "Pera não quero 5 g", "Pera ou manga 5 g", "Pera na\u0303o quero 5 g",
    "Pera OU manga 5 g", "Pera nem manga 5 g", "Pera nunca quero 5 g",
    "mais 125 g", "Light 125 g", "comi Pera 125 g", "Pera 125 g no almoço",
    "Pera 35 g de", "Pera 0 g", "Pera 9007199254740992 g",
    "Pera 1 / 2 kg", "Pera 1/0 kg", "Modelo 2 125 g",
    "Pera 15,500000000000000001 g", "(Pera 5 g; Manga 3 ml)",
    "Pera 35 g\nManga 5 ml",
  ])("refuses a fabricated owner or incomplete physical occurrence: %s", async raw => {
    for (const modality of ["text", "audio_transcript"] as const) {
      expect(JSON.stringify(await select(raw, modality))).not.toContain("terminal_unbound_metric_v1");
    }
  });

  it("holds an entire competing or inexact metric scope without a partial amount or guessed owner", async () => {
    for (const raw of [
      "Pera 35 g 5 ml", "Pera 35 g. Manga 5 ml",
      "Pera 4503599627370496 e meio g", "Pera 9007199254740993 e meio g",
      "Pera 1,000000000000000001 e meio g", "Pera 1/3 kg", "Pera 1/6 kg",
      "Pera 2/6 kg", "Pera 1/7 kg", "Pera 15,500000000000000001 g",
      "Pera 9007199254740992 g",
    ]) {
      for (const modality of ["text", "audio_transcript"] as const) {
        const result = await select(raw, modality);
        if (result.ok || result.reason !== "unproven-material") throw Error("expected affected result");
        expect(result.observations).toEqual([]);
        expect(result.affected).toHaveLength(1);
        expect(result.affected[0].surfaceSpan.span).toEqual({ start: 0, end: raw.length });
        expect(result.affected[0].terminalUnboundMeasure).toBeUndefined();
        expect(result.affected[0].pendingObservation).toBeUndefined();
      }
    }
  });

  it("does not substitute or reinterpret equal occurrences, or accept an old profile", async () => {
    const raw = "Nabo 5 g; Pera 5 g";
    const result = await select(raw, "text");
    if (result.ok || result.reason !== "unproven-material") throw Error("expected affected result");
    expect(result.affected).toHaveLength(2);
    const [first, second] = result.affected;
    const a = first.terminalUnboundMeasure!;
    const b = second.terminalUnboundMeasure!;
    expect(a.measure.anchor.span).not.toEqual(b.measure.anchor.span);
    expect(parseTerminalUnboundMeasure(a, raw, second.surfaceSpan)).toBeNull();
    for (const forged of [
      { ...a, profile: "neutral_literal_v1" },
      { ...a, writtenNominal: { literal: "Nabo", anchor: a.measure.anchor } },
      { ...a, binding: { status: "bound", ownerObservationId: first.observationId } },
      { ...a, ownerObservationId: first.observationId },
      { ...a, measure: { ...a.measure, value: 6 } },
      { ...a, measure: { ...a.measure, literal: "5 ml" } },
      { ...a, measure: { ...a.measure, unit: "ml" } },
      { ...a, measure: { ...a.measure, anchor: { ...a.measure.anchor, sourceRef: "foreign" } } },
    ]) expect(parseTerminalUnboundMeasure(forged, raw, first.surfaceSpan)).toBeNull();
    const old = await diagnoseFoodMaterialClarificationEvidence(
      request("Nabo 5 g"), lexicon(), undefined, undefined, NEUTRAL_LITERAL_METRIC_TEXT);
    expect(JSON.stringify(old)).toContain("neutral_literal_v1");
    expect(JSON.stringify(old)).not.toContain("terminal_unbound_metric_v1");
  });

  it("vetoes exact lexical claims, including unavailable matches and protected phrases", async () => {
    const entry: GovernedLexiconEntry = {
      id: 99, term: "Nabo", normalizedTerm: "nabo", kind: "alias_surface",
      targetType: "food_variant", targetRef: "fixture:variant", locale: "pt-BR",
      scope: "global", userId: null, source: "imported", status: "verified",
      confidence: 1, requiresClarification: false, current: true, validFrom: null, validTo: null,
    };
    for (const candidate of [entry, { ...entry, current: false },
      { ...entry, term: "Nabo 5 g", normalizedTerm: "nabo 5 g" },
      { ...entry, kind: "protected_token" as const, term: "Nabo", normalizedTerm: "nabo" },
      { ...entry, term: "g", normalizedTerm: "g", kind: "unit_term" as const,
        targetType: "canonical_term" as const, targetRef: "ml" },
    ]) expect(JSON.stringify(await select("Nabo 5 g.", "text", [candidate])))
      .not.toContain("terminal_unbound_metric_v1");
  });
});

describe("complete hard clauses in the inactive R4 terminal diagnostic", () => {
  it.each([
    [";", true], [" \t;\t ", true], [";\n", false], ["\r;", false],
    [";\u00a0", false], ["\u2028;", false], [";;", false], ["", false],
    [",", false], [" e ", false], [". ", false],
  ] as const)("admits precisely the single hard gap %j (%s)", (gap, expected) => {
    const left = "🍊", right = "Pera 125 g";
    const raw = " " + left + gap + right + " ";
    const end = 1 + left.length;
    const start = end + gap.length;
    const parts = [{ start: 1, end, text: left }, { start, end: start + right.length, text: right }];
    expect(isCompleteHardSemicolonPartition(raw, parts)).toBe(expected);
    if (expected) {
      expect(isCompleteHardSemicolonPartition(raw, [{ ...parts[0], start: 0 }, parts[1]])).toBe(false);
      expect(isCompleteHardSemicolonPartition(raw, [parts[0], { ...parts[1], end: raw.length }])).toBe(false);
    }
  });


  const role = (term: string, id: number, userId = 7): GovernedLexiconEntry => ({
    id, term, normalizedTerm: term.toLowerCase(), kind: "alias_surface",
    targetType: "food_variant", targetRef: "fixture:variant-" + id, locale: "pt-BR",
    scope: "user", userId, source: "user_confirmed", status: "active",
    confidence: 1, requiresClarification: false, current: true,
    validFrom: new Date("2026-11-26T00:00:00Z"), validTo: null,
  });
  const roles = [role("Pera", 71), role("Manga", 72)];
  const select = (raw: string, entries = roles, modality: LinguisticRequest["modality"] = "text") =>
    diagnoseFoodMaterialClarificationEvidence({ ...request(raw), ownerUserId: 7, modality },
      lexicon(entries), undefined, undefined, TERMINAL_METRIC_CLAUSE_BATCH);

  it.each([
    ["Pera 125 g; Manga 40 ml", [["Pera", 125, "g", 71, 0, 10, 5, 10], ["Manga", 40, "ml", 72, 12, 23, 18, 23]]],
    ["Manga 40 ml; Pera 125 g", [["Manga", 40, "ml", 72, 0, 11, 6, 11], ["Pera", 125, "g", 71, 13, 23, 18, 23]]],
    ["Pera 125 g; Pera 125 g", [["Pera", 125, "g", 71, 0, 10, 5, 10], ["Pera", 125, "g", 71, 12, 22, 17, 22]]],
  ] as const)("retains distinct governed clauses without resolving opaque variants: %s", async (raw, expected) => {
    const result = await select(raw);
    if (!result.ok) throw Error("expected complete R4 partition");
    expect(result.observations).toHaveLength(2);
    expect(new Set(result.observations.map(row => row.observationId)).size).toBe(2);
    for (const [index, [name, value, unit, id, start, end, amountStart, amountEnd]] of expected.entries()) {
      const row = result.observations[index];
      expect(row).toMatchObject({ schemaVersion: 4, rawInput: raw,
        surfaceSpan: { sourceRef: request(raw).sourceRef, region: null, span: { start, end } },
        quantityHints: { value, unit }, identityHints: { variant: null }, materialClaims: [],
        unresolvedReason: "unknown_surface", clarificationEvidence: null });
      expect(row.evidence.find(item => item.origin === "text" && item.field === "identity.foodName"))
        .toMatchObject({ value: name, verified: false, anchor: { region: null, span: { start, end: start + name.length } } });
      expect(row.evidence.find(item => item.field === "quantity.value"))
        .toMatchObject({ value, unit, verified: false, anchor: { region: null, span: { start: amountStart, end: amountEnd } } });
      expect(row.normalizationPath.filter(step => step.stage === "S2").map(step => step.lexiconEntryId)).toEqual([id]);
      expect(row.alternatives).toHaveLength(1);
      expect(row.alternatives[0]).toMatchObject({ hypothesisId: "lex-" + id,
        identityHints: { variant: "fixture:variant-" + id }, quantityHints: { value, unit } });
    }
    expect(parseFoodMaterialClarificationObservationBatch(result.observations).ok).toBe(true);
    const old = await diagnoseFoodMaterialClarificationEvidence(
      { ...request(raw), ownerUserId: 7 }, lexicon(roles), GOVERNED_TERMINAL_METRIC_TEXT_V2);
    expect(old).toEqual({ ok: false, reason: "unsupported-input" });
  });

  it("conserves a known clause and distinct unknown literal without selecting its owner", async () => {
    const raw = "Pera 125 g; Nabo 5 g.";
    const result = await select(raw);
    if (result.ok || result.reason !== "unproven-material") throw Error("expected mixed diagnostic partition");
    expect(result.observations).toHaveLength(1);
    expect(result.affected).toHaveLength(1);
    expect(result.observations[0].surfaceSpan.span).toEqual({ start: 0, end: 10 });
    expect(result.observations[0].quantityHints).toMatchObject({ value: 125, unit: "g" });
    const [unknown] = result.affected;
    expect(unknown.surfaceSpan.span).toEqual({ start: 12, end: 21 });
    expect(unknown.observationId).not.toBe(result.observations[0].observationId);
    expect(unknown.pendingObservation).toBeUndefined();
    expect(unknown.terminalUnboundMeasure).toEqual({
      profile: "terminal_unbound_metric_v1", writtenNominal: null,
      binding: { status: "unresolved", reason: "owner_unknown" },
      measure: { literal: "5 g", value: 5, unit: "g",
        anchor: { sourceRef: request(raw).sourceRef, region: null, span: { start: 17, end: 20 } } },
    });
    expect(parseTerminalUnboundMeasure(unknown.terminalUnboundMeasure, raw, unknown.surfaceSpan))
      .toEqual(unknown.terminalUnboundMeasure);
  });

  it.each([
    { entries: [role("Pera", 71, 8)] },
    { entries: [{ ...role("Pera", 71), status: "revoked" as const }] },
    { entries: [{ ...role("Pera", 71), validTo: new Date("2026-11-26T00:00:00Z") }] },
    { entries: [role("Pera", 71), role("Pera", 73)] },
    { entries: [{ ...role("Pera", 71), kind: "protected_token" as const }] },
  ])("withholds conflicting or unauthorized lexical role without a measure claim (%#)", async ({ entries }) => {
    const raw = "Pera 125 g; Nabo 5 g";
    const result = await select(raw, entries);
    if (result.ok || result.reason !== "unproven-material") throw Error("expected affected-only partition");
    expect(result.observations).toEqual([]);
    expect(result.affected).toHaveLength(2);
    expect(result.affected[0].surfaceSpan.span).toEqual({ start: 0, end: 10 });
    expect(result.affected[0].terminalUnboundMeasure).toBeUndefined();
    expect(result.affected[0].pendingObservation).toBeUndefined();
    expect(result.affected[1].terminalUnboundMeasure?.measure).toMatchObject({ literal: "5 g", value: 5, unit: "g" });
  });

  it.each(["Pera 125 g, Manga 40 ml", "Pera 125 g e Manga 40 ml",
    "Pera 125 g. Manga 40 ml", "Pera 125 g;; Manga 40 ml"])("refuses a non-complete hard partition: %s", async raw => {
    expect(await select(raw)).toEqual({ ok: false, reason: "unsupported-input" });
  });

  it.each(["alias_surface", "protected_token"] as const)(
    "does not split an applicable %s spanning adjacent complete hard clauses", async kind => {
      const spanning = { ...role("Pera 125 g; Manga 40 ml", 73), kind };
      for (const raw of ["Pera 125 g; Manga 40 ml", "Nabo 5 g; Pera 125 g; Manga 40 ml",
        "Pera 125 g; Manga 40 ml; Nabo 5 g"]) {
        expect(await select(raw, [...roles, spanning])).toEqual({ ok: false, reason: "unsupported-input" });
      }
      // A foreign lexical assertion cannot veto independently authorized
      // current-owner roles on the same text.
      const allowed = await select("Pera 125 g; Manga 40 ml", [...roles, { ...spanning, userId: 8 }]);
      if (!allowed.ok) throw Error("expected holder-scoped partition");
      expect(allowed.observations).toHaveLength(2);
    });

  it("withholds two distinct roles claiming the same applicable lexical ID", async () => {
    const raw = "Pera 125 g; Manga 40 ml; Nabo 5 g";
    const collision = [role("Pera", 71), { ...role("Manga", 71), targetRef: "fixture:other-variant" }];
    const result = await select(raw, collision);
    if (result.ok || result.reason !== "unproven-material") throw Error("expected affected-only partition");
    expect(result.observations).toEqual([]);
    expect(result.affected.map(item => item.surfaceSpan.span)).toEqual([
      { start: 0, end: 10 }, { start: 12, end: 23 }, { start: 25, end: 33 },
    ]);
    for (const item of result.affected.slice(0, 2)) {
      expect(item.pendingObservation).toBeUndefined();
      expect(item.terminalUnboundMeasure).toBeUndefined();
    }
    expect(result.affected[2].terminalUnboundMeasure?.measure).toMatchObject({
      literal: "5 g", value: 5, unit: "g", anchor: { span: { start: 30, end: 33 } },
    });
  });

  it("keeps UTF-16 offsets after an unrelated complete clause and loads one pinned snapshot", async () => {
    const raw = "🍊; Pera 125 g";
    let loads = 0;
    const result = await diagnoseFoodMaterialClarificationEvidence(
      { ...request(raw), ownerUserId: 7 }, { load: async () => { loads++; return roles; } },
      undefined, undefined, TERMINAL_METRIC_CLAUSE_BATCH);
    if (result.ok || result.reason !== "unproven-material") throw Error("expected mixed diagnostic partition");
    expect(loads).toBe(1);
    expect(result.affected).toHaveLength(1);
    expect(result.affected[0].surfaceSpan.span).toEqual({ start: 0, end: 2 });
    expect(result.affected[0].terminalUnboundMeasure).toBeUndefined();
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0].surfaceSpan.span).toEqual({ start: 4, end: 14 });
    expect(result.observations[0].evidence.find(item => item.field === "quantity.value"))
      .toMatchObject({ value: 125, unit: "g", anchor: { span: { start: 9, end: 14 } } });
  });

  it("does not extend the governed text owner proof to a transcript", async () => {
    const result = await select("Pera 125 g; Nabo 5 g", roles, "audio_transcript");
    if (result.ok || result.reason !== "unproven-material") throw Error("expected affected-only transcript");
    expect(result.observations).toEqual([]);
    expect(result.affected).toHaveLength(2);
    expect(result.affected[0].terminalUnboundMeasure).toBeUndefined();
    expect(result.affected[1].terminalUnboundMeasure?.measure).toMatchObject({ literal: "5 g", value: 5, unit: "g" });
  });
});

describe("postposed physical constituent occurrence, affected-only P4 diagnostic", () => {
  const select = (raw: string, modality: LinguisticRequest["modality"], entries: GovernedLexiconEntry[] = []) =>
    diagnoseFoodMaterialClarificationEvidence({ ...request(raw), modality }, lexicon(entries),
      undefined, undefined, TERMINAL_CONSTITUENT_METRIC);

  it.each([
    ["Nabo com alho 12 g; Pera com mel 3 g", [[0, 18, 14, 18, "12 g", 12], [20, 36, 33, 36, "3 g", 3]]],
    ["Pera com mel três g; Nabo com alho 12,5 g.", [[0, 19, 13, 19, "três g", 3], [21, 42, 35, 41, "12,5 g", 12.5]]],
    ["Nabo com alho 12 g; Pera com alho 12 g", [[0, 18, 14, 18, "12 g", 12], [20, 38, 34, 38, "12 g", 12]]],
  ] as const)("retains only the exact distinct physical occurrences: %s", async (raw, expected) => {
    for (const modality of ["text", "audio_transcript"] as const) {
      const result = await select(raw, modality);
      if (result.ok || result.reason !== "unproven-material") throw Error("expected affected-only P4");
      expect(result.observations).toEqual([]);
      expect(result.affected).toHaveLength(expected.length);
      expect(new Set(result.affected.map(row => row.observationId)).size).toBe(expected.length);
      for (const [index, [scopeStart, scopeEnd, start, end, literal, value]] of expected.entries()) {
        const row = result.affected[index];
        expect(row.surfaceSpan.span).toEqual({ start: scopeStart, end: scopeEnd });
        const descriptor = { profile: "terminal_unbound_metric_v1", writtenNominal: null,
          binding: { status: "unresolved", reason: "owner_unknown" },
          measure: { literal, value, unit: "g", anchor: { sourceRef: request(raw).sourceRef,
            region: null, span: { start, end } } } };
        expect(row).toEqual({ observationId: row.observationId, surfaceSpan: row.surfaceSpan,
          terminalUnboundMeasure: descriptor });
        expect(raw.slice(start, end)).toBe(literal);
        expect(parseTerminalUnboundMeasure(descriptor, raw, row.surfaceSpan, TERMINAL_CONSTITUENT_METRIC))
          .toEqual(descriptor);
        expect(parseTerminalUnboundMeasure(descriptor, raw, row.surfaceSpan)).toBeNull();
        expect(parseNeutralWrittenAffectedMeasure(descriptor, raw, row.surfaceSpan)).toBeNull();
        expect(parseWrittenAffectedMeasure(descriptor, raw, row.surfaceSpan)).toBeNull();
        expect(parseTerminalUnboundMeasure(descriptor, raw, result.affected[1 - index].surfaceSpan,
          TERMINAL_CONSTITUENT_METRIC)).toBeNull();
        for (const forged of [{ ...descriptor, writtenNominal: { literal: "alho", anchor: descriptor.measure.anchor } },
          { ...descriptor, binding: { status: "bound", ownerObservationId: row.observationId } },
          { ...descriptor, measure: { ...descriptor.measure, value: value + 1 } },
          { ...descriptor, measure: { ...descriptor.measure, unit: "ml" } },
          { ...descriptor, measure: { ...descriptor.measure, anchor: { ...descriptor.measure.anchor, sourceRef: "foreign" } } },
          { ...descriptor, measure: { ...descriptor.measure, anchor: { ...descriptor.measure.anchor, span: { start: start - 1, end } } } }])
          expect(parseTerminalUnboundMeasure(forged, raw, row.surfaceSpan, TERMINAL_CONSTITUENT_METRIC)).toBeNull();
      }
      const old = await diagnoseFoodMaterialClarificationEvidence({ ...request(raw), modality }, lexicon(),
        undefined, undefined, TERMINAL_UNBOUND_METRIC);
      expect(JSON.stringify(old)).not.toContain("terminalUnboundMeasure");
    }
  });

  it("preserves prior measured constituent and unrelated UTF-16 source without spending a new amount", async () => {
    for (const modality of ["text", "audio_transcript"] as const) {
      const raw = "🍊; Nabo com 12 g de alho; Pera com mel 3 g";
      const old = await diagnoseFoodMaterialClarificationEvidence({ ...request(raw), modality }, lexicon());
      const result = await select(raw, modality);
      if (result.ok || result.reason !== "unproven-material" || !("observations" in old))
        throw Error("expected existing material and P4 affected");
      expect(result.observations).toEqual(old.observations);
      const measured = result.observations.find(row => row.materialClaims.length === 1)!;
      expect(measured.materialClaims[0]).toMatchObject({ kind: "ingredient",
        ingredient: { name: "alho" }, amount: { value: 12, unit: "g" },
        binding: { status: "bound", ownerObservationId: measured.observationId } });
      const held = result.affected.find(row => row.terminalUnboundMeasure)!;
      expect(held.surfaceSpan.span).toEqual({ start: 27, end: 43 });
      expect(held.terminalUnboundMeasure?.measure).toEqual({ literal: "3 g", value: 3, unit: "g",
        anchor: { sourceRef: request(raw).sourceRef, region: null, span: { start: 40, end: 43 } } });
    }
  });

  it.each([
    "Nabo sem alho 12 g", "Nabo com alho 12 g, Pera com mel 3 g",
    "Nabo com alho 12 g e Pera com mel 3 g", "Nabo com alho 12 g. Pera com mel 3 g",
    "Nabo com alho 12 g\nPera com mel 3 g", "Nabo com alho e mel 12 g",
    "Nabo com alho 12 g 5 ml", "Nabo com alho 12 colher", "Nabo com alho 1/3 g",
    "Nabo com mais alho 12 g", "Nabo ou Pera com alho 12 g", "(Nabo com alho 12 g)",
  ])("does not manufacture a physical occurrence from %s", async raw => {
    for (const modality of ["text", "audio_transcript"] as const)
      expect(JSON.stringify(await select(raw, modality))).not.toContain("terminalUnboundMeasure");
  });

  it("does not spend a later independent increment as another constituent", async () => {
    const raw = "Nabo com alho 12 g; mais mel 3 g";
    for (const modality of ["text", "audio_transcript"] as const) {
      const original = await diagnoseFoodMaterialClarificationEvidence({ ...request(raw), modality }, lexicon());
      const result = await select(raw, modality);
      if (original.ok || original.reason !== "unproven-material" ||
          result.ok || result.reason !== "unproven-material") throw Error("expected explicit pending");
      expect(result.observations).toEqual(original.observations);
      expect(result.affected).toHaveLength(2);
      expect(result.affected[0].terminalUnboundMeasure?.measure).toMatchObject({ literal: "12 g", value: 12, unit: "g" });
      expect(result.affected[1]).toEqual(original.affected[1]);
    }
  });

  it.each(["alias_surface", "protected_token"] as const)(
    "vetoes a P4 literal when an applicable %s spans hard clauses", async kind => {
      const raw = "Nabo com alho 12 g; Pera com mel 3 g";
      const baseline = await select(raw, "text");
      if (baseline.ok || baseline.reason !== "unproven-material") throw Error("expected affected-only P4");
      expect(baseline.affected.map(row => row.terminalUnboundMeasure?.measure.value)).toEqual([12, 3]);
      const spanning: GovernedLexiconEntry = {
        id: 99, term: raw, normalizedTerm: raw.toLowerCase(), kind,
        targetType: "food_variant", targetRef: "fixture:variant", locale: "pt-BR",
        scope: "global", userId: null, source: "imported", status: "verified",
        confidence: 1, requiresClarification: false, current: true, validFrom: null, validTo: null,
      };
      const result = await select(raw, "text", [spanning]);
      expect(JSON.stringify(result)).not.toContain("terminalUnboundMeasure");
    });

  it("withholds an exact lexical conflict rather than inferring a constituent", async () => {
    const entry: GovernedLexiconEntry = {
      id: 99, term: "alho", normalizedTerm: "alho", kind: "alias_surface", targetType: "food_variant",
      targetRef: "fixture:variant", locale: "pt-BR", scope: "global", userId: null, source: "imported",
      status: "verified", confidence: 1, requiresClarification: false, current: true, validFrom: null, validTo: null,
    };
    for (const candidate of [entry, { ...entry, current: false },
      { ...entry, status: "revoked" as const },
      { ...entry, validTo: new Date("2026-11-26T00:00:00Z") },
      { ...entry, scope: "user" as const, userId: 8, source: "user_confirmed" as const, status: "active" as const },
      { ...entry, term: "alho 12 g", normalizedTerm: "alho 12 g" },
      { ...entry, term: "Nabo com alho", normalizedTerm: "nabo com alho", kind: "protected_token" as const }]) {
      const result = await select("Nabo com alho 12 g", "text", [candidate]);
      expect(JSON.stringify(result)).not.toContain("terminalUnboundMeasure");
    }
    const raw = "Nabo 12 g";
    const p1 = await diagnoseFoodMaterialClarificationEvidence(request(raw), lexicon(),
      undefined, undefined, TERMINAL_UNBOUND_METRIC);
    if (p1.ok || p1.reason !== "unproven-material") throw Error("expected P1");
    expect(parseTerminalUnboundMeasure(p1.affected[0].terminalUnboundMeasure, raw,
      p1.affected[0].surfaceSpan, TERMINAL_CONSTITUENT_METRIC)).toBeNull();
  });
});

describe("one inactive R4 composition of complete independently hard clauses", () => {
  const role: GovernedLexiconEntry = {
    id: 71, term: "Pera", normalizedTerm: "pera", kind: "alias_surface", targetType: "food_variant",
    targetRef: "fixture:pera", locale: "pt-BR", scope: "user", userId: 7, source: "user_confirmed",
    status: "active", confidence: 1, requiresClarification: false, current: true,
    validFrom: new Date("2026-11-26T00:00:00Z"), validTo: null,
  };
  const select = (raw: string, modality: LinguisticRequest["modality"] = "text", entries = [role]) =>
    diagnoseFoodMaterialClarificationEvidence({ ...request(raw), modality, ownerUserId: 7 }, lexicon(entries),
      undefined, undefined, TERMINAL_MATERIAL_CLAUSE_COMPOSITION);
  const forward = "Nabo com 12 g de alho; Pera 5 g; Manga com mel 3 g; 🍊; Goiaba 4 ml";
  const reverse = "🍊; Goiaba 4 ml; Manga com mel 3 g; Pera 5 g; Nabo com 12 g de alho";

  it.each([
    [forward, [0, 21, 9, 13], [23, 31, 28, 31], [33, 50, 47, 50], [52, 54], [56, 67, 63, 67]],
    [reverse, [46, 67, 55, 59], [36, 44, 41, 44], [17, 34, 31, 34], [0, 2], [4, 15, 11, 15]],
  ] as const)("conserves prior binding, governed text and both unbound measures: %s",
    async (raw, prefix, governed, constituent, emoji, unbound) => {
      for (const modality of ["text", "audio_transcript"] as const) {
        let loads = 0;
        const input = { ...request(raw), modality, ownerUserId: 7 };
        const result = await diagnoseFoodMaterialClarificationEvidence(input,
          { load: async () => { loads++; return [role]; } },
          undefined, undefined, TERMINAL_MATERIAL_CLAUSE_COMPOSITION);
        if (result.ok || result.reason !== "unproven-material") throw Error("expected complete mixed R4");
        expect(loads).toBe(1);
        const [prefixStart, prefixEnd, prefixAmountStart, prefixAmountEnd] = prefix;
        const old = await diagnoseFoodMaterialClarificationEvidence(input, lexicon([role]));
        if (!("observations" in old)) throw Error("existing canonical prefix required");
        const canonicalPrefix = old.observations.find(row => row.surfaceSpan.span?.start === prefixStart)!;
        const measured = result.observations.find(row => row.surfaceSpan.span?.start === prefixStart)!;
        expect(measured).toEqual(canonicalPrefix);
        expect(measured.surfaceSpan.span).toEqual({ start: prefixStart, end: prefixEnd });
        expect(measured.materialClaims).toHaveLength(1);
        expect(measured.materialClaims[0]).toMatchObject({ kind: "ingredient", ingredient: { name: "alho" },
          amount: { value: 12, unit: "g" }, binding: { status: "bound", ownerObservationId: measured.observationId } });
        expect(measured.evidence.find(item => item.field === "material.amount")).toMatchObject({
          value: 12, unit: "g", anchor: { span: { start: prefixAmountStart, end: prefixAmountEnd } } });
        const [governedStart, governedEnd, governedAmountStart, governedAmountEnd] = governed;
        if (modality === "text") {
          expect(result.observations).toHaveLength(2);
          const known = result.observations.find(row => row.surfaceSpan.span?.start === governedStart)!;
          expect(known).toMatchObject({ rawInput: raw, surfaceSpan: { span: { start: governedStart, end: governedEnd } },
            identityHints: { variant: null }, quantityHints: { value: 5, unit: "g" }, materialClaims: [],
            unresolvedReason: "unknown_surface" });
          expect(known.evidence.find(item => item.field === "quantity.value")).toMatchObject({
            value: 5, unit: "g", anchor: { span: { start: governedAmountStart, end: governedAmountEnd } } });
          expect(known.alternatives).toHaveLength(1);
          expect(known.alternatives[0]).toMatchObject({ hypothesisId: "lex-71", identityHints: { variant: "fixture:pera" } });
        } else {
          expect(result.observations).toEqual([measured]);
          const held = result.affected.find(row => row.surfaceSpan.span?.start === governedStart)!;
          expect(held.surfaceSpan.span).toEqual({ start: governedStart, end: governedEnd });
          expect(held.terminalUnboundMeasure).toBeUndefined();
          expect(held.pendingObservation).toBeUndefined();
        }
        for (const [scope, literal, value, unit, selector] of [
          [constituent, "3 g", 3, "g", TERMINAL_CONSTITUENT_METRIC],
          [unbound, "4 ml", 4, "ml", undefined],
        ] as const) {
          const [scopeStart, scopeEnd, amountStart, amountEnd] = scope;
          const held = result.affected.find(row => row.surfaceSpan.span?.start === scopeStart)!;
          const expected = { profile: "terminal_unbound_metric_v1", writtenNominal: null,
            binding: { status: "unresolved", reason: "owner_unknown" },
            measure: { literal, value, unit, anchor: { sourceRef: input.sourceRef,
              region: null, span: { start: amountStart, end: amountEnd } } } };
          expect(held).toEqual({ observationId: held.observationId,
            surfaceSpan: { sourceRef: input.sourceRef, region: null, span: { start: scopeStart, end: scopeEnd } },
            terminalUnboundMeasure: expected });
          expect(raw.slice(amountStart, amountEnd)).toBe(literal);
          expect(parseTerminalUnboundMeasure(expected, raw, held.surfaceSpan, selector)).toEqual(expected);
          expect(parseTerminalUnboundMeasure(expected, raw, held.surfaceSpan,
            selector === undefined ? TERMINAL_CONSTITUENT_METRIC : undefined)).toBeNull();
        }
        const pictograph = result.affected.find(row => row.surfaceSpan.span?.start === emoji[0])!;
        expect(pictograph).toEqual({ observationId: pictograph.observationId,
          surfaceSpan: { sourceRef: input.sourceRef, region: null, span: { start: emoji[0], end: emoji[1] } } });
        const partition = [...result.observations, ...result.affected].sort((a, b) =>
          a.surfaceSpan.span!.start - b.surfaceSpan.span!.start);
        expect(partition).toHaveLength(5);
        expect(new Set(partition.map(row => row.observationId)).size).toBe(5);
        expect(partition.map(row => row.surfaceSpan.span)).toEqual(
          [prefix, governed, constituent, emoji, unbound].map(scope => ({ start: scope[0], end: scope[1] }))
            .sort((a, b) => a.start - b.start));
        expect(parseFoodMaterialClarificationObservationBatch(result.observations).ok).toBe(true);
      }
    });

  it("keeps equal unbound amounts in different scopes without inventing either owner", async () => {
    const raw = "Manga com mel 3 g; Goiaba 3 g";
    const result = await select(raw, "text", []);
    if (result.ok || result.reason !== "unproven-material") throw Error("expected affected-only composite");
    expect(result.observations).toEqual([]);
    expect(result.affected).toHaveLength(2);
    expect(result.affected.map(row => row.terminalUnboundMeasure?.measure)).toEqual([
      { literal: "3 g", value: 3, unit: "g", anchor: { sourceRef: request(raw).sourceRef, region: null, span: { start: 14, end: 17 } } },
      { literal: "3 g", value: 3, unit: "g", anchor: { sourceRef: request(raw).sourceRef, region: null, span: { start: 26, end: 29 } } },
    ]);
    expect(result.affected.every(row => row.terminalUnboundMeasure?.writtenNominal === null &&
      row.terminalUnboundMeasure.binding.reason === "owner_unknown" && row.pendingObservation === undefined)).toBe(true);
    expect(parseTerminalUnboundMeasure(result.affected[0].terminalUnboundMeasure, raw,
      result.affected[1].surfaceSpan)).toBeNull();
    expect(parseTerminalUnboundMeasure(result.affected[1].terminalUnboundMeasure, raw,
      result.affected[0].surfaceSpan, TERMINAL_CONSTITUENT_METRIC)).toBeNull();
  });

  it.each([
    [ { ...role, userId: 8 } ], [ { ...role, current: false } ],
    [ { ...role, status: "revoked" as const } ],
    [ { ...role, validTo: new Date("2026-11-26T00:00:00Z") } ],
    [role, { ...role, id: 72, targetRef: "fixture:other" }],
  ].map(entries => ({ entries })))("retains other facts but does not substitute ineligible or competing role (%#)", async ({ entries }) => {
    const result = await select(forward, "text", entries);
    if (result.ok || result.reason !== "unproven-material") throw Error("expected affected disposition");
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0].materialClaims).toHaveLength(1);
    const held = result.affected.find(row => row.surfaceSpan.span?.start === 23)!;
    expect(held.surfaceSpan.span).toEqual({ start: 23, end: 31 });
    expect(held.pendingObservation).toBeUndefined();
    expect(held.terminalUnboundMeasure).toBeUndefined();
    expect(result.affected.flatMap(row => row.terminalUnboundMeasure ? [row.terminalUnboundMeasure.measure.value] : []))
      .toEqual([3, 4]);
  });

  it("preserves an ordinary prior ambiguous lexical observation", async () => {
    const raw = "Pera; Manga com mel 3 g";
    const entries = [role, { ...role, id: 72, targetRef: "fixture:other" }];
    const prior = await diagnoseFoodMaterialClarificationEvidence(
      { ...request(raw), ownerUserId: 7 }, lexicon(entries));
    if (!("observations" in prior)) throw Error("expected ordinary competing S2 observation");
    const competing = prior.observations.find(row => row.surfaceSpan.span?.start === 0)!;
    expect(competing.surfaceSpan.span).toEqual({ start: 0, end: 4 });
    expect(competing.alternatives.map(item => item.hypothesisId)).toEqual(["lex-71", "lex-72"]);
    expect(competing.normalizationPath.filter(item => item.stage === "S2").map(item => item.lexiconEntryId))
      .toEqual([71, 72]);
    const result = await select(raw, "text", entries);
    if (result.ok || result.reason !== "unproven-material") throw Error("expected retained ambiguity");
    expect(result.observations).toEqual([competing]);
    expect(result.affected).toHaveLength(1);
    expect(result.affected[0].terminalUnboundMeasure?.measure.value).toBe(3);
  });

  it("refuses a soft partition containing an actual previously typed pending increment", async () => {
    const raw = "🍊; " + writtenTurn("35 ml de cacau");
    const prior = await diagnoseFoodMaterialClarificationEvidence(request(raw), lexicon());
    if (prior.ok || prior.reason !== "unproven-material") throw Error("expected old typed pending");
    const rows = prior.affected.flatMap(row => row.pendingObservation ? [row.pendingObservation] : []);
    expect(rows).toHaveLength(2);
    expect(rows[0].clarificationEvidence?.measure).toMatchObject({ literal: "35 ml", value: 35, unit: "ml" });
    expect(rows.every(row => row.materialClaims[0]?.kind === "increment")).toBe(true);
    expect(await select(raw, "text", [])).toEqual({ ok: false, reason: "unsupported-input" });
  });

  it.each(["alias_surface", "protected_token"] as const)("refuses applicable %s spanning hard clauses", async kind => {
    const spanning = "Pera 5 g; Manga com mel 3 g";
    expect(await select(forward, "text", [role, { ...role, id: 73, kind, term: spanning,
      normalizedTerm: spanning.toLowerCase() }])).toEqual({ ok: false, reason: "unsupported-input" });
  });

  it.each(["Pera 5 g, Manga com mel 3 g; Goiaba 4 ml", "Pera 5 g;; Manga com mel 3 g",
  ])("refuses unsupported partition: %s", async raw => {
    expect(await select(raw)).toEqual({ ok: false, reason: "unsupported-input" });
  });
  it("retains the prior rejected natural source as one affected scope when its roles are incomplete", async () => {
    const raw = "Pera 5 g. Manga com mel 3 g";
    const result = await select(raw);
    if (result.ok || result.reason !== "unproven-material") throw Error("expected affected source");
    expect(result.observations).toEqual([]);
    expect(result.affected).toEqual([{ observationId: request(raw).sourceRef + ":obs:0",
      surfaceSpan: { sourceRef: request(raw).sourceRef, region: null, span: { start: 0, end: raw.length } } }]);
  });
  // References fixed from the public literals, not from the producer. The
  // synthetic roles prove only the two nominal surface slots, never nutrition.
  const roles = ["Crepe", "Café", "açúcar", "leite"].map((term, i): GovernedLexiconEntry => ({
    ...role, id: 80 + i, term, normalizedTerm: term.toLowerCase().normalize("NFD").replace(/\p{M}/gu, ""),
    targetRef: "fixture:role-" + i,
  }));

  it.each([
    ["Crepe com açúcar 5 g; Café com açúcar 2,5 g", [[0, 5, 10, 16, 17, 20, 5], [22, 26, 31, 37, 38, 43, 2.5]]],
    ["Café com açúcar dois e meio g; Crepe com açúcar 5 g", [[0, 4, 9, 15, 16, 29, 2.5], [31, 36, 41, 47, 48, 51, 5]]],
    ["Crepe com açúcar 6 g; Café com açúcar 2,5 g.", [[0, 5, 10, 16, 17, 20, 6], [22, 26, 31, 37, 38, 43, 2.5]]],
  ] as const)("binds separate postposed amounts to exact governed local occurrences: %s", async (raw, expected) => {
    const result = await select(raw, "text", roles);
    if (!result.ok) throw Error("expected two bound ingredient observations");
    expect(result.observations).toHaveLength(2);
    for (const [i, [ownerStart, ownerEnd, ingredientStart, ingredientEnd, amountStart, amountEnd, value]] of expected.entries()) {
      const row = result.observations[i];
      expect(row.materialClaims).toHaveLength(1);
      expect(row.materialClaims[0]).toMatchObject({ kind: "ingredient",
        binding: { status: "bound", ownerObservationId: row.observationId },
        ingredient: { name: raw.slice(ingredientStart, ingredientEnd) }, amount: { value, unit: "g" } });
      expect(row.quantityHints.value).toBeNull();
      expect(row.identityHints.qualifiers).toEqual([]);
      expect(row.evidence.find(e => e.origin === "text" && e.field === "identity.foodName")).toMatchObject({
        value: raw.slice(ownerStart, ownerEnd), anchor: { span: { start: ownerStart, end: ownerEnd } }, verified: false });
      expect(row.evidence.find(e => e.field === "material.ingredient")).toMatchObject({
        value: "açúcar", anchor: { span: { start: ingredientStart, end: ingredientEnd } }, verified: false });
      expect(row.evidence.find(e => e.field === "material.amount")).toMatchObject({
        value, unit: "g", anchor: { span: { start: amountStart, end: amountEnd } }, verified: false });
    }
    expect(new Set(result.observations.map(row => row.observationId)).size).toBe(2);
    expect(parseFoodMaterialClarificationObservationBatch(result.observations).ok).toBe(true);
  });

  it("keeps existing whole, affirmation, negation and pending rows alongside the new literal proof", async () => {
    const raw = "Crepe com açúcar 5 g; Café com leite; Crepe sem leite; 15 g de Nabo; mais 1 g; 12 g de Pequi";
    for (const modality of ["text", "audio_transcript"] as const) {
      const input = { ...request(raw), modality, ownerUserId: 7 };
      const prior = await diagnoseFoodMaterialClarificationEvidence(input, lexicon(roles),
        undefined, BOUND_UNMEASURED_AFFIRMATION);
      if (prior.ok || prior.reason !== "unproven-material") throw Error("expected prior pending");
      const result = await select(raw, modality, roles);
      if (result.ok || result.reason !== "unproven-material") throw Error("expected composite pending");
      const startOf = (literal: string) => raw.indexOf(literal);
      for (const literal of ["Café com leite", "Crepe sem leite", "15 g de Nabo", "12 g de Pequi"]) {
        const before = prior.observations.find(row => row.surfaceSpan.span?.start === startOf(literal))!;
        const after = result.observations.find(row => row.surfaceSpan.span?.start === startOf(literal))!;
        expect(after).toEqual(before);
        expect(after.surfaceSpan.span).toEqual({ start: startOf(literal), end: startOf(literal) + literal.length });
      }
      expect(result.observations.find(row => row.surfaceSpan.span?.start === startOf("Café com leite"))?.materialClaims)
        .toMatchObject([{ kind: "ingredient", amount: null, ingredient: { name: "leite" } }]);
      expect(result.observations.find(row => row.surfaceSpan.span?.start === startOf("Crepe sem leite"))?.materialClaims)
        .toMatchObject([{ kind: "negation", ingredient: { name: "leite" } }]);
      const held = result.affected.find(row => row.surfaceSpan.span?.start === startOf("mais 1 g"))!;
      const old = prior.affected.find(row => row.surfaceSpan.span?.start === startOf("mais 1 g"))!;
      expect(held).toEqual(old);
      expect(held.pendingObservation?.materialClaims).toMatchObject([{ kind: "increment",
        binding: { status: "unresolved", reason: "owner_unknown", candidateObservationIds: [] },
        unresolvedAmount: { value: 1, unit: "g" }, target: null }]);
      if (modality === "text") expect(result.observations[0].materialClaims)
        .toMatchObject([{ kind: "ingredient", amount: { value: 5, unit: "g" } }]);
      else expect(result.affected.find(row => row.surfaceSpan.span?.start === 0)?.pendingObservation).toBeUndefined();
      expect(result.observations.length + result.affected.length).toBe(6);
    }
  });

  it.each(["text", "audio_transcript"] as const)("preserves an actual owner-alternative pending increment (%s)", async modality => {
    const raw = "2 g de milho; 3 g de abóbora; mais 1 g para milho ou para abóbora; 4 g de aveia";
    const input = { ...request(raw), modality, ownerUserId: 7 };
    const prior = await diagnoseFoodMaterialClarificationEvidence(input, lexicon());
    if (prior.ok || prior.reason !== "unproven-material") throw Error("expected prior pending");
    const result = await select(raw, modality, []);
    expect(result).toEqual(prior);
    if (result.ok || result.reason !== "unproven-material") throw Error("expected held alternatives");
    expect(result.observations).toHaveLength(3);
    expect(result.affected[0].pendingObservation?.materialClaims).toMatchObject([{ kind: "increment",
      binding: { status: "unresolved", reason: "owner_ambiguous",
        candidateObservationIds: result.observations.slice(0, 2).map(row => row.observationId) },
      unresolvedAmount: { value: 1, unit: "g" }, target: null }]);
  });

  it("requires both unambiguous current exact roles and text authority, never a qualifier or whole quantity", async () => {
    const raw = "Crepe com açúcar 5 g; 15 g de Nabo";
    for (const entries of [
      [], [roles[0]], [roles[2]], [roles[0], { ...roles[2], userId: 8 }],
      [roles[0], { ...roles[2], current: false }],
      [roles[0], { ...roles[2], status: "revoked" as const }],
      [roles[0], { ...roles[2], validTo: new Date("2026-11-26T00:00:00Z") }],
      [roles[0], roles[2], { ...roles[2], id: 97, targetRef: "fixture:other" }],
      [roles[0], { ...roles[2], id: roles[0].id }],
    ]) {
      const result = await select(raw, "text", entries);
      if (result.ok || result.reason !== "unproven-material") throw Error("expected held role");
      expect(result.observations).toHaveLength(1);
      expect(result.observations[0].quantityHints.value).toBe(15);
      expect(result.affected[0].surfaceSpan.span).toEqual({ start: 0, end: 20 });
      expect(result.affected[0].pendingObservation).toBeUndefined();
    }
    const audio = await select(raw, "audio_transcript", roles);
    if (audio.ok || audio.reason !== "unproven-material") throw Error("expected held transcript");
    expect(audio.observations).toHaveLength(1);
    expect(audio.observations[0].quantityHints.value).toBe(15);
    expect(audio.affected[0].surfaceSpan.span).toEqual({ start: 0, end: 20 });
    for (const clause of ["Crepe integral com açúcar 5 g", "Crepe sem açúcar 5 g", "Crepe com açúcar ou mel 5 g"]) {
      const result = await select(clause + "; 15 g de Nabo", "text", roles);
      expect("observations" in result && result.observations.some(row => row.materialClaims.some(claim =>
        claim.kind === "ingredient" && claim.amount?.value === 5))).toBe(false);
    }
  });

  it("requires an exact independent synthetic transcript context on the same canonical composition", async () => {
    const raw = "Crepe com açúcar 5 g; Café com açúcar 2,5 g";
    const input = { ...request(raw), sourceRef: "fixture:authored-transcript-r4", modality: "audio_transcript" as const,
      ownerUserId: 7, transcriptionConfidence: 0.61 };
    const makeReader = (entries: GovernedLexiconEntry[] = roles) => createPinnedLinguisticReader(entries,
      { ownerUserId: input.ownerUserId, revision: input.lexiconRevision, lexicalAtUtc: input.now!.toISOString() });
    const reader = makeReader();
    const snapshotDigest = (entries: GovernedLexiconEntry[]) => createHash("sha256").update(JSON.stringify(entries)).digest("hex");
    const context: SyntheticR4TranscriptContext = Object.freeze({
      sourceRef: "fixture:authored-transcript-r4", rawText: raw, modality: "audio_transcript",
      ownerUserId: 7, lexiconRevision: "test-only:written-measure", lexicalAtUtc: "2026-11-27T00:00:00.000Z",
      transcriptionConfidence: 0.61, reader, lexiconSnapshotDigest: snapshotDigest(roles),
    });
    const old = await diagnoseFoodMaterialClarificationEvidence(input, reader,
      undefined, undefined, TERMINAL_MATERIAL_CLAUSE_COMPOSITION);
    if (old.ok || old.reason !== "unproven-material") throw Error("old text-only selector must withhold");
    expect(old.observations).toEqual([]);
    expect(old.affected).toHaveLength(2);
    const run = (candidate = context, selectedReader = reader, source = input) =>
      diagnoseFoodMaterialClarificationEvidence(source, selectedReader,
        undefined, undefined, TERMINAL_MATERIAL_CLAUSE_COMPOSITION, candidate);
    const result = await run();
    if (!result.ok) throw Error("expected exact synthetic transcript association");
    expect(result.observations).toHaveLength(2);
    const sourceSpans = [[0, 5, 10, 16, 17, 20, 5], [22, 26, 31, 37, 38, 43, 2.5]] as const;
    for (const [i, [ownerStart, ownerEnd, ingredientStart, ingredientEnd, amountStart, amountEnd, value]] of sourceSpans.entries()) {
      const row = result.observations[i];
      expect(row.rawInput).toBe(raw);
      expect(row.modality).toBe("audio_transcript");
      expect(row.materialClaims).toMatchObject([{ kind: "ingredient",
        binding: { status: "bound", ownerObservationId: row.observationId }, ingredient: { name: "açúcar" },
        amount: { value, unit: "g" } }]);
      expect(row.quantityHints.value).toBeNull();
      for (const [field, start, end, literal] of [
        ["identity.foodName", ownerStart, ownerEnd, raw.slice(ownerStart, ownerEnd)],
        ["material.ingredient", ingredientStart, ingredientEnd, "açúcar"],
        ["material.amount", amountStart, amountEnd, value],
      ] as const) expect(row.evidence.find(e => e.field === field && e.origin === "transcription")).toMatchObject({
        value: literal, origin: "transcription", confidence: 0.61, verified: false,
        anchor: { sourceRef: input.sourceRef, span: { start, end }, region: null },
      });
    }
    expect(parseFoodMaterialClarificationObservationBatch(result.observations).ok).toBe(true);
    const text = await select(raw, "text", roles);
    if (!text.ok) throw Error("expected prior explicit text role");
    const tuple = (row: FoodMaterialClarificationObservation) => {
      const claim = row.materialClaims[0];if (claim.kind !== "ingredient" || !claim.amount) throw Error("bound measure");
      return [row.identityHints.foodName, claim.ingredient.name, claim.amount.value, claim.amount.unit];
    };
    expect(result.observations.map(tuple)).toEqual(text.observations.map(tuple));
    for (const wrong of [
      { ...context, sourceRef: "fixture:other-source" }, { ...context, rawText: raw.replace("5 g", "6 g") },
      { ...context, ownerUserId: 8 }, { ...context, lexiconRevision: "foreign" },
      { ...context, lexicalAtUtc: "2026-11-28T00:00:00.000Z" }, { ...context, transcriptionConfidence: null },
      { ...context, modality: "text" }, { ...context, extra: true }, { ...context, lexiconSnapshotDigest: "0".repeat(64) }, null, {},
    ]) expect(await run(wrong as SyntheticR4TranscriptContext)).toEqual({ ok: false, reason: "unsupported-input" });
    expect(await run(context, makeReader())).toEqual({ ok: false, reason: "unsupported-input" });
    const counterfeit = { load: reader.load };
    for (const symbol of Object.getOwnPropertySymbols(reader))
      Object.defineProperty(counterfeit, symbol, Object.getOwnPropertyDescriptor(reader, symbol)!);
    expect(await run({ ...context, reader: counterfeit }, counterfeit)).toEqual({ ok: false, reason: "unsupported-input" });
    // A reflected verifier property would permit replacement, not just
    // copying the genuine closure. None is exposed by the actual reader.
    const reflectedForgery = { load: async () => roles.filter(row => row.term !== "açúcar") };
    for (const symbol of Object.getOwnPropertySymbols(reader))
      Object.defineProperty(reflectedForgery, symbol, { value: () => true });
    Object.defineProperty(reflectedForgery, Symbol("pinned-linguistic-snapshot-matches"), { value: () => true });
    expect(await run({ ...context, reader: reflectedForgery }, reflectedForgery))
      .toEqual({ ok: false, reason: "unsupported-input" });
    expect(Object.getOwnPropertySymbols(reader)).toEqual([]);
    expect(Object.keys(reader)).toEqual(["load"]);
    const originalLoad = reader.load;
    let contextGetterCalls = 0;
    const accessor = { ...context };
    Object.defineProperty(accessor, "lexiconSnapshotDigest", { enumerable: true, get() {
      contextGetterCalls++;
      reader.load = async () => roles.filter(row => row.term !== "açúcar");
      return context.lexiconSnapshotDigest;
    } });
    expect(await run(accessor)).toEqual({ ok: false, reason: "unsupported-input" });
    expect(contextGetterCalls).toBe(0);
    expect(reader.load).toBe(originalLoad);
    const accessorReader = makeReader(), accessorLoad = accessorReader.load;
    let readerGetterCalls = 0;
    Object.defineProperty(accessorReader, "load", { enumerable: true, get() {
      readerGetterCalls++;
      return accessorLoad;
    } });
    expect(await run({ ...context, reader: accessorReader }, accessorReader))
      .toEqual({ ok: false, reason: "unsupported-input" });
    expect(readerGetterCalls).toBe(0);
    let proxyTraps = 0;
    const proxyContext = new Proxy(context, { ownKeys(target) {
      proxyTraps++;
      return Reflect.ownKeys(target);
    } });
    expect(await run(proxyContext)).toEqual({ ok: false, reason: "unsupported-input" });
    expect(proxyTraps).toBe(0);
    const changedReader = makeReader();
    changedReader.load = async () => { throw Error("changed pinned reader must not run"); };
    expect(await run({ ...context, reader: changedReader }, changedReader)).toEqual({ ok: false, reason: "unsupported-input" });
    const { transcriptionConfidence: _missing, ...incomplete } = context;
    expect(await run(incomplete as SyntheticR4TranscriptContext)).toEqual({ ok: false, reason: "unsupported-input" });
    expect(await diagnoseFoodMaterialClarificationEvidence({ ...input, modality: "text" }, reader,
      undefined, undefined, TERMINAL_MATERIAL_CLAUSE_COMPOSITION, context)).toEqual({ ok: false, reason: "unsupported-input" });
    const foreign = { load: async () => { throw Error("unbound reader must not run"); } };
    expect(await run({ ...context, reader: foreign }, foreign)).toEqual({ ok: false, reason: "unsupported-input" });
    const stale = createPinnedLinguisticReader(roles,{ownerUserId:7,revision:input.lexiconRevision,lexicalAtUtc:"2026-11-26T00:00:00.000Z"});
    expect(await run({ ...context, reader: stale }, stale)).toEqual({ ok: false, reason: "unsupported-input" });
    for (const source of [
      { ...input, sourceRef: "fixture:other-source" }, { ...input, rawText: raw.replace("5 g", "6 g") },
      { ...input, rawText: raw.normalize("NFD") },
      { ...input, ownerUserId: 8 }, { ...input, lexiconRevision: "foreign" },
      { ...input, now: new Date("2026-11-28T00:00:00.000Z") }, { ...input, transcriptionConfidence: 0.5 },
    ]) expect(await run(context, reader, source)).toEqual({ ok: false, reason: "unsupported-input" });
    const broken = raw + "\uD800";
    expect(await run({ ...context, rawText: broken }, reader, { ...input, rawText: broken }))
      .toEqual({ ok: false, reason: "unsupported-input" });
    for (const entries of [
      roles.filter(row => row.term !== "açúcar"),
      roles.map(row => row.term === "açúcar" ? { ...row, current: false } : row),
      roles.map(row => row.term === "açúcar" ? { ...row, userId: 8 } : row),
      roles.map(row => row.term === "açúcar" ? { ...row, validTo: new Date("2026-11-26T00:00:00.000Z") } : row),
      [...roles, { ...roles[2], id: 97, targetRef: "fixture:competing" }],
    ]) {
      const pinned = makeReader(entries);
      expect(await run({ ...context, reader: pinned }, pinned)).toEqual({ ok: false, reason: "unsupported-input" });
      const held = await run({ ...context, reader: pinned, lexiconSnapshotDigest: snapshotDigest(entries) }, pinned);
      if (held.ok || held.reason !== "unproven-material") throw Error("unproved ingredient role");
      expect(held.observations).toEqual([]);
      expect(held.affected).toHaveLength(2);
    }
  });

});


describe("composição R4 de fronteira natural com prova nominal independente", () => {
  const terms = ["Couve", "Cenoura", "Nabo", "alho", "coentro", "Bolo de três leites"];
  const roles = terms.map((term, i): GovernedLexiconEntry => ({
    id: 400 + i, term, normalizedTerm: term.toLowerCase().normalize("NFD").replace(/\p{M}/gu, ""),
    kind: "alias_surface", targetType: "food_variant", targetRef: "fixture:natural-role-" + i,
    locale: "pt-BR", scope: "global", userId: null, source: "imported", status: "verified",
    confidence: 1, requiresClarification: false, current: true, validFrom: null, validTo: null,
  }));
  async function compose(raw: string, modality: "text" | "audio_transcript" = "text",
    entries: GovernedLexiconEntry[] = roles, authorizeTranscript = true) {
    const input = { ...request(raw), modality, locale: "pt-BR" as const };
    const clock = input.now!.toISOString();
    const reader = createPinnedLinguisticReader(entries, { ownerUserId: null, revision: input.lexiconRevision, lexicalAtUtc: clock });
    if (modality === "audio_transcript" && authorizeTranscript) {
      const context: SyntheticR4TranscriptContext = Object.freeze({ sourceRef: input.sourceRef, rawText: raw,
        modality, ownerUserId: null, lexiconRevision: input.lexiconRevision, lexicalAtUtc: clock,
        transcriptionConfidence: undefined, reader,
        lexiconSnapshotDigest: createHash("sha256").update(JSON.stringify(entries)).digest("hex") });
      return diagnoseFoodMaterialClarificationEvidence(input, reader, undefined, undefined,
        TERMINAL_MATERIAL_CLAUSE_COMPOSITION, context);
    }
    return diagnoseFoodMaterialClarificationEvidence(input, reader, undefined, undefined, TERMINAL_MATERIAL_CLAUSE_COMPOSITION);
  }
  function literalAnchor(row: FoodMaterialClarificationObservation, raw: string, field: string, literal: string) {
    const evidence = row.evidence.filter(item => item.field === field &&
      item.origin === (row.modality === "text" ? "text" : "transcription"));
    expect(evidence).toHaveLength(1);
    expect(evidence[0].anchor).toEqual({ sourceRef: request(raw).sourceRef, region: null,
      span: { start: raw.indexOf(literal), end: raw.indexOf(literal) + literal.length } });
    expect(evidence[0].verified).toBe(false);
  }

  it.each([
    ["Couve — 12,5 g / Cenoura — 18 g", "text", "12,5 g", 12.5, "18 g", 18],
    ["Couve, doze vírgula cinco gramas, Cenoura, dezoito gramas.", "audio_transcript",
      "doze vírgula cinco gramas", 12.5, "dezoito gramas", 18],
    ["Couve — 1/5 g / Cenoura — 18 g", "text", "1/5 g", 0.2, "18 g", 18],
  ] as const)("conserva métrica e nome em fronteira natural %s", async (raw, modality, first, value, second, next) => {
    const result = await compose(raw, modality);
    if (!result.ok) throw Error("expected exact natural partition");
    expect(result.observations.map(row => [row.identityHints.foodName, row.quantityHints.value, row.quantityHints.unit]))
      .toEqual([["couve", value, "g"], ["cenoura", next, "g"]]);
    for (const [row, name, measure] of [[result.observations[0], "Couve", first],
      [result.observations[1], "Cenoura", second]] as const) {
      literalAnchor(row, raw, "identity.foodName", name);
      literalAnchor(row, raw, "quantity.value", measure);
      expect(row.materialClaims).toEqual([]);
    }
    expect(parseFoodMaterialClarificationObservationBatch(result.observations).ok).toBe(true);
  });

  it.each([
    ["Couve — 12 g com alho e coentro / Nabo — 12 g.", "text"],
    ["Couve, doze gramas com alho e coentro, Nabo, doze gramas.", "audio_transcript"],
  ] as const)("conserva dois ingredientes distintos do mesmo dono, sem copiar a medida %s", async (raw, modality) => {
    const result = await compose(raw, modality);
    if (!result.ok) throw Error("expected bound coordinated ingredients");
    const [owner, sibling] = result.observations;
    expect(owner.identityHints.foodName).toBe("couve");expect(owner.quantityHints.value).toBe(12);
    expect(sibling.identityHints.foodName).toBe("nabo");expect(sibling.quantityHints.value).toBe(12);
    expect(sibling.materialClaims).toEqual([]);
    literalAnchor(owner, raw, "identity.foodName", "Couve");
    literalAnchor(sibling, raw, "identity.foodName", "Nabo");
    const measure = modality === "text" ? "12 g" : "doze gramas";
    for (const [row, start] of [[owner, raw.indexOf(measure)], [sibling, raw.lastIndexOf(measure)]] as const) {
      expect(row.evidence.find(e => e.field === "quantity.value")?.anchor.span)
        .toEqual({ start, end: start + measure.length });
    }
    expect(owner.materialClaims.map(c => c.kind === "ingredient" ? [c.ingredient.name, c.amount, c.binding] : null))
      .toEqual(["alho", "coentro"].map(name => [name, null,
        { status: "bound", ownerObservationId: owner.observationId }]));
    const ingredientEvidence = owner.evidence.filter(e => e.field === "material.ingredient");
    expect(ingredientEvidence.map(e => [e.value, e.anchor.span])).toEqual(["alho", "coentro"].map(name =>
      [name, { start: raw.indexOf(name), end: raw.indexOf(name) + name.length }]));
    expect(new Set(owner.materialClaims.map(c => c.claimId)).size).toBe(2);
    expect(parseFoodMaterialClarificationObservationBatch(result.observations).ok).toBe(true);
  });

  it.each([
    ["Nabo / Couve. mais coentro. Cenoura — 8 g sem alho.", "text"],
    ["Nabo / Couve. mais coentro. Cenoura, oito gramas sem alho.", "audio_transcript"],
  ] as const)("preserva literal de incremento pendente sem alvo e irmão negado %s", async (raw, modality) => {
    const result = await compose(raw, modality);
    if (result.ok || result.reason !== "unproven-material") throw Error("expected typed pending increment");
    expect(result.observations.map(row => row.identityHints.foodName)).toEqual(["nabo", "couve", "cenoura"]);
    const last = result.observations[2];
    expect(last.quantityHints.value).toBe(8);
    expect(last.materialClaims).toMatchObject([{ kind: "negation", ingredient: { name: "alho" },
      binding: { status: "bound", ownerObservationId: last.observationId } }]);
    expect(result.affected).toHaveLength(1);
    const pending = result.affected[0].pendingObservation!;
    expect(pending.materialClaims).toMatchObject([{ kind: "increment", ingredient: { name: "coentro" },
      target: null, unresolvedAmount: null, binding: { status: "unresolved", reason: "owner_unknown", candidateObservationIds: [] } }]);
    expect(pending.identityHints.foodName).toBeNull();expect(pending.quantityHints.value).toBeNull();
    literalAnchor(pending, raw, "material.increment", "mais");
    literalAnchor(pending, raw, "material.ingredient", "coentro");
    expect(parseFoodMaterialClarificationObservationBatch([...result.observations, pending]).ok).toBe(true);
  });

  it("não corta numeral/lexema interno, nem usa transcrição sem a autoridade explícita", async () => {
    const raw = "Bolo de três leites — 12 g / Cenoura — 18 g";
    const text = await compose(raw);
    if (!text.ok) throw Error("expected complete governed nominal");
    literalAnchor(text.observations[0], raw, "identity.foodName", "Bolo de três leites");
    expect(await compose(raw, "audio_transcript", roles, false)).toEqual({ ok: false, reason: "unsupported-input" });
  });

  it.each([
    roles.filter(row => row.term !== "coentro"),
    roles.map(row => row.term === "coentro" ? { ...row, current: false } : row),
    roles.map(row => row.term === "coentro" ? { ...row, scope: "user" as const, userId: 8 } : row),
    [...roles, { ...roles[4], id: 900, targetRef: "fixture:conflict" }],
  ].map(entries => ({ entries })))("retém fonte integral quando papéis de constituinte não são provados (%#)", async ({ entries }) => {
    const raw = "Couve — 12 g com alho e coentro / Nabo — 15 g.";
    const result = await compose(raw, "text", entries);
    if (result.ok || result.reason !== "unproven-material") throw Error("expected held original");
    expect(result.observations).toEqual([]);
    expect(result.affected).toHaveLength(1);
    expect(result.affected[0].surfaceSpan.span).toEqual({ start: 0, end: raw.length });
    expect(result.affected[0].pendingObservation).toBeUndefined();
  });

  it("retém candidatos de locução inteira, proteção e conflito cruzado em vez de escolher por pontuação", async () => {
    const raw = "Couve — 12 g com alho e coentro / Nabo — 15 g.";
    for (const [term, kind] of [["alho e coentro", "alias_surface"],
      ["alho e coentro", "protected_token"],
      ["Couve — 12 g com alho e coentro / Nabo — 15 g", "alias_surface"]] as const) {
      const entries = [...roles, { ...roles[0], id: 901, term, normalizedTerm: term.toLowerCase(),
        kind, targetRef: "fixture:whole-role" }];
      const result = await compose(raw, "text", entries);
      if (result.ok || result.reason !== "unproven-material") throw Error("expected held original");
      expect(result.observations).toEqual([]);
      expect(result.affected).toHaveLength(1);
      expect(result.affected[0].surfaceSpan.span).toEqual({ start: 0, end: raw.length });
      expect(result.affected[0].pendingObservation).toBeUndefined();
    }
  });

  it("não transforma ponto de abreviação em autoridade, nem aceita fração prefixa inexata", async () => {
    const entries = [...roles, ...["Dr", "Oetker"].map((term, i) => ({ ...roles[0], id: 920 + i,
      term, normalizedTerm: term.toLowerCase(), targetRef: "fixture:abbr-"+i }))];
    for (const raw of ["Dr. Oetker", "1/3 g de Couve / 18 g de Nabo"]) {
      const result = await compose(raw, "text", entries);
      if (result.ok || result.reason !== "unproven-material") throw Error("expected held original");
      expect(result.observations).toEqual([]);
      expect(result.affected[0].surfaceSpan.span).toEqual({ start: 0, end: raw.length });
    }
  });

  it.each(["Couve, Cenoura", "Couve — 1/3 g / Nabo — 18 g", "Couve — 12 g / (Nabo — 18 g)",
    "Couve — 12 g com alho e Nabo — 18 g", "Couve — 12 g / mais coentro ou alho"])
    ("não converte lacuna ou coordenação ambígua em dois donos %s", async raw => {
      const result = await compose(raw);
      expect(result.ok).toBe(false);
      if (!result.ok && result.reason === "unproven-material") expect(result.observations).toEqual([]);
    });
});
