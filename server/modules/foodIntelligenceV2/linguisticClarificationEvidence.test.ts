import { inspectInactiveOriginalClarificationDisposition } from "./whatsappR4OriginalClarificationDisposition.preview";
import { describe, expect, it } from "vitest";
import {
  diagnoseFoodMaterialClarificationEvidence,
  diagnoseNeutralLiteralMeasure,
  NEUTRAL_LITERAL_METRIC_TEXT,
  diagnoseFoodMaterialUnquantifiedIncrements,
  type GovernedLexiconEntry,
  type LinguisticRequest,
} from "./linguisticComprehension";
import {
  parseFoodMaterialClarificationObservationBatch,
  type FoodMaterialClarificationObservation,
} from "./schemas";

import { parseNeutralWrittenAffectedMeasure, parseWrittenAffectedMeasure } from "./materialObservationSchemas";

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
