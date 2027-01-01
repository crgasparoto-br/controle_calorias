import { describe, expect, it } from "vitest";
import {
  comprehendFoodLanguage, comprehendFoodMaterialLanguage, diagnoseFoodMaterialClarificationEvidence,
  type LinguisticLexiconStore, type LinguisticRequest,
} from "./linguisticComprehension";
import { parseFoodMaterialObservationBatch, parseFoodObservation } from "./schemas";
import { readQuantity, splitFoodSurface, type FoodQuantitySourceSpans, type MaterialSegmentSyntax } from "./linguisticSurface";

import { compareC1bR3 } from "./corpus/semanticConservation1341.r3.test.support";
import type { C1bCase } from "./corpus/semanticConservation1341.test.fixture";

const lexicon: LinguisticLexiconStore = { load: async () => [] };
function input(rawText: string, modality: "text" | "audio_transcript"): LinguisticRequest {
  return {
    rawText, modality, sourceRef: "s1:food-anchors:" + modality,
    ownerUserId: null, lexiconRevision: "synthetic-anchors", now: new Date("2026-11-24T00:00:00Z"),
    ...(modality === "audio_transcript" ? { transcriptionConfidence: 0.74 } : {}),
  };
}
function range(start: number, text: string) {
  return { start, end: start + text.length };
}

describe("evidências lexicais exatas da comida em R3 inativo", () => {
  it.each([
    {
      modality: "text" as const,
      clauses: ["🥣  12 g de Açaí com 3 g de semente", "12 g de Açaí com 4 g de semente"],
      names: ["Açaí", "Açaí"], amounts: ["12 g", "12 g"], values: [12, 12], units: ["g", "g"],
      ingredients: ["semente", "semente"], ingredientAmounts: [3, 4],
    },
    {
      modality: "audio_transcript" as const,
      clauses: ["50,5 ml de Suco com 2 g de graviola", "½ fatia de Pão com 3 g de noz"],
      names: ["Suco", "Pão"], amounts: ["50,5 ml", "½ fatia"], values: [50.5, 0.5], units: ["ml", "fatia"],
      ingredients: ["graviola", "noz"], ingredientAmounts: [2, 3],
    },
  ])("usa a ocorrência individual $modality, preservando IDs e cláusula integral", async item => {
    const raw = item.clauses.join(";\n");
    const request = input(raw, item.modality);
    const legacy = await comprehendFoodLanguage(request, lexicon);
    const material = await comprehendFoodMaterialLanguage(request, lexicon);
    if (!material.ok) throw new Error("Expected independent scoped foods");
    expect(parseFoodMaterialObservationBatch(JSON.parse(JSON.stringify(material.observations))).ok).toBe(true);
    expect(material.observations).toHaveLength(2);
    expect(material.observations.map(value => value.observationId)).toEqual(legacy.map(value => value.observationId));
    let begin = 0;
    for (const [index, row] of material.observations.entries()) {
      const clause = item.clauses[index];
      const name = item.names[index];
      const amount = item.amounts[index];
      const expectedName = range(begin + clause.indexOf(name), name);
      const expectedMeasure = range(begin + clause.indexOf(amount), amount);
      const evidenceName = row.evidence.find(evidence => evidence.evidenceId === "ev-name-" + index);
      const evidenceMeasure = row.evidence.find(evidence => evidence.evidenceId === "ev-quantity-" + index);
      const origin = item.modality === "text" ? "text" : "transcription";
      expect(row.surfaceSpan.span).toEqual(range(begin, clause));
      expect(evidenceName).toMatchObject({
        field: "identity.foodName", origin, value: name, anchor: { sourceRef: request.sourceRef, span: expectedName },
      });
      expect(evidenceMeasure).toMatchObject({
        field: "quantity.value", origin, value: item.values[index], unit: item.units[index],
        anchor: { sourceRef: request.sourceRef, span: expectedMeasure },
      });
      expect(evidenceName?.confidence).toBe(request.transcriptionConfidence ?? null);
      expect(evidenceMeasure?.confidence).toBe(request.transcriptionConfidence ?? null);
      expect(raw.slice(expectedName.start, expectedName.end)).toBe(name);
      expect(raw.slice(expectedMeasure.start, expectedMeasure.end)).toBe(amount);
      expect(row.materialClaims).toMatchObject([{
        binding: { status: "bound", ownerObservationId: row.observationId },
        ingredient: { name: item.ingredients[index] }, amount: { value: item.ingredientAmounts[index], unit: "g" },
      }]);
      const previous = legacy[index];
      expect(parseFoodObservation(JSON.parse(JSON.stringify(previous))).ok).toBe(true);
      expect(previous.schemaVersion).toBe(2);
      expect(previous.evidence.find(evidence => evidence.evidenceId === "ev-name-" + index)?.anchor)
        .toEqual(previous.surfaceSpan);
      begin += clause.length + 2; // Source semicolon and newline remain outside either clause.
    }
  });

  it("não inventa medida para a comida nem confunde a medida do ingrediente", async () => {
    const raw = "Pera com 2 g de linhaça; 30 g de Kiwi";
    const material = await comprehendFoodMaterialLanguage(input(raw, "text"), lexicon);
    if (!material.ok) throw new Error("Expected supported clauses");
    const [first, next] = material.observations;
    expect(first.quantityHints.value).toBeNull();
    expect(first.evidence.some(evidence => evidence.field === "quantity.value")).toBe(false);
    expect(first.evidence.find(evidence => evidence.field === "identity.foodName")?.anchor.span).toEqual(range(0, "Pera"));
    expect(first.materialClaims).toMatchObject([{ ingredient: { name: "linhaça" }, amount: { value: 2, unit: "g" } }]);
    const independent = raw.indexOf("30 g");
    expect(next.evidence.find(evidence => evidence.field === "quantity.value")?.anchor.span).toEqual(range(independent, "30 g"));
    expect(next.evidence.find(evidence => evidence.field === "identity.foodName")?.anchor.span).toEqual(range(raw.indexOf("Kiwi"), "Kiwi"));
  });

  it("não atribui âncora estreita falsa a uma medida cuja superfície não é contígua", async () => {
    const raw = "2 fatias de pão e meia";
    const request = input(raw, "text");
    const [legacy] = await comprehendFoodLanguage(request, lexicon);
    const material = await comprehendFoodMaterialLanguage(request, lexicon);
    if (!material.ok) throw new Error("Expected historical support");
    const [row] = material.observations;
    expect(row.quantityHints).toEqual(legacy.quantityHints);
    expect(row.evidence.find(evidence => evidence.field === "quantity.value"))
      .toEqual(legacy.evidence.find(evidence => evidence.field === "quantity.value"));
  });
});

async function sharedQuantityWitness(owners: [string, string] = ["Nabo", "Couve"]) {
  const [left, right] = owners.map(name => "30 g de " + name);
  const text = left + "; " + right;
  const sample: C1bCase = {
    id: "author-shared-quantity-anchors", semanticGroup: "new-author-controls",
    split: "calibration", modality: "audio_transcript", text,
    facts: [left, right].map((phrase, index) => ({
      kind: "food-quantity", owner: owners[index],
      scope: phrase, surface: phrase, scopeStart: index ? left.length + 2 : 0,
      surfaceStart: index ? left.length + 2 : 0, ingredient: null, quantity: 30, unit: "g",
    })),
  };
  const produced = await comprehendFoodMaterialLanguage({
    ...input(text, "audio_transcript"), sourceRef: "c1b:" + sample.id, lexiconRevision: "c1b-empty-s2",
  }, lexicon);
  if (!produced.ok) throw new Error("Expected scoped fixture");
  return { sample, produced };
}

describe("prova composta R3 não reinterpreta o oráculo histórico", () => {
  it.each([["Nabo", "Couve"], ["Nabo", "Nabo"]] as [string, string][])(
    "comprova dois fatos com quantidades iguais, distintos por posição: %s / %s", async (a, b) => {
      const { sample, produced } = await sharedQuantityWitness([a, b]);
      const before = structuredClone(produced);
      const report = compareC1bR3(sample, produced);
      expect(report.diagnosticBatchComplete).toBe(true);
      expect(report.findings.map(item => item.proof)).toEqual(["existing-observation-field", "existing-observation-field"]);
      expect(produced).toEqual(before);
      // Sinal legado amplo continua sendo analisado pelo mesmo caminho prévio.
      for (const row of before.observations) {
        row.evidence.find(evidence => evidence.field === "quantity.value")!.anchor = row.surfaceSpan;
      }
      expect(compareC1bR3(sample, before).diagnosticBatchComplete).toBe(true);
    }
  );

  it.each([
    "amount", "unit", "swapped_equal_amount", "swapped_equal_owner", "swapped_owner",
    "wrong_source", "wrong_origin", "shifted", "truncated", "missing_measure",
    "missing_name", "extra_context", "extra_serving_context", "invalid_claim",
  ] as const)("não aceita evidência composta com %s, mesmo que o irmão esteja íntegro", async violation => {
    const { sample, produced } = await sharedQuantityWitness(violation === "swapped_equal_owner" ? ["Nabo", "Nabo"] : undefined);
    const [first, second] = produced.observations;
    const firstMeasure = first.evidence.find(item => item.field === "quantity.value")!;
    const firstName = first.evidence.find(item => item.field === "identity.foodName")!;
    const secondMeasure = second.evidence.find(item => item.field === "quantity.value")!;
    const secondName = second.evidence.find(item => item.field === "identity.foodName")!;
    if (violation === "amount") first.quantityHints.value = firstMeasure.value = 31;
    if (violation === "unit") first.quantityHints.unit = firstMeasure.unit = "ml";
    if (violation === "swapped_equal_amount") firstMeasure.anchor = structuredClone(secondMeasure.anchor);
    if (violation === "swapped_equal_owner") firstName.anchor = structuredClone(secondName.anchor);
    if (violation === "swapped_owner") first.identityHints.foodName = "couve";
    if (violation === "wrong_source") firstMeasure.anchor.sourceRef = "c1b:other-source";
    if (violation === "wrong_origin") firstName.origin = "text";
    if (violation === "shifted") firstMeasure.anchor.span!.start++;
    if (violation === "truncated") firstMeasure.anchor.span!.end--;
    if (violation === "missing_measure") first.evidence = first.evidence.filter(item => item !== firstMeasure);
    if (violation === "missing_name") first.evidence = first.evidence.filter(item => item !== firstName);
    if (violation === "extra_context") firstName.anchor.span!.start -= 3; // includes the connector.
    if (violation === "extra_serving_context") first.quantityHints.servingText = "30 g de Nabo";
    if (violation === "invalid_claim") {
      first.identityHints.brand = "não rotulada";
      first.evidence.push({
        ...firstName, evidenceId: "other-author-field", field: "identity.brand", value: "não rotulada",
      });
    }
    if (violation === "shifted" || violation === "truncated") {
      expect(parseFoodMaterialObservationBatch(produced.observations).ok).toBe(true);
    }
    const report = compareC1bR3(sample, produced);
    expect(report.diagnosticBatchComplete).toBe(false);
    expect(report.findings[0].status).not.toBe("verified");
  });
});

describe("vírgulas decimais não são delimitadores de quantidade (#1341)", () => {
  it.each(["Nabo 35,5 g", "Nabo 1,500 g", "Nabo 125 ml", "Nabo 45 g"])(
    "conserva a superfície ainda não interpretada de %s sem inventar medida", raw => {
      const [segment] = splitFoodSurface(raw);
      expect(splitFoodSurface(raw)).toEqual([{ text: raw, start: 0, end: raw.length }]);
      const slots: FoodQuantitySourceSpans = {};
      expect(readQuantity(segment.text, [], false, slots)).toMatchObject({
        value: null, unit: null, name: raw,
      });
      expect(slots.quantity).toBeUndefined();
    },
  );

  it.each([
    { raw: "Nabo,35,5 g", amount: "35,5 g", value: 35.5, unit: "g" },
    { raw: "Nabo, 35,5 g", amount: "35,5 g", value: 35.5, unit: "g" },
    { raw: "35,5 g de Nabo", amount: "35,5 g", value: 35.5, unit: "g" },
    { raw: "Nabo, uma fatia e meia", amount: "uma fatia e meia", value: 1.5, unit: "fatia" },
    { raw: "Nabo,50 g", amount: "50 g", value: 50, unit: "g" },
  ])("preserva quantidade e âncoras em $raw", ({ raw, amount, value, unit }) => {
    const segments = splitFoodSurface(raw);
    expect(segments).toHaveLength(1);
    const slots: FoodQuantitySourceSpans = {};
    expect(readQuantity(segments[0].text, [], false, slots)).toMatchObject({ name: "Nabo", value, unit });
    expect(slots.name).toEqual(range(raw.indexOf("Nabo"), "Nabo"));
    expect(slots.quantity).toEqual(range(raw.indexOf(amount), amount));
  });

  it("mantém ambiguidades numéricas e irmãos independentes", () => {
    const slots: FoodQuantitySourceSpans = {};
    expect(readQuantity("1,500 g de Nabo", [], false, slots)).toMatchObject({
      value: null, unit: null, uncertain: true,
    });
    expect(slots.quantity).toBeUndefined();
    const segments = splitFoodSurface("Nabo 35,5 g; 12 g de Pera");
    expect(segments.map(segment => segment.text)).toEqual(["Nabo 35,5 g", "12 g de Pera"]);
    expect(segments.map(segment => readQuantity(segment.text).value)).toEqual([null, 12]);
    expect(splitFoodSurface("Nabo, 2 bananas").map(segment => segment.text)).toEqual(["Nabo", "2 bananas"]);
  });

  it.each(["text", "audio_transcript"] as const)(
    "não emite evidência quantitativa falsa nem estreita a superfície no R4 %s", async modality => {
      const raw = "Nabo 35,5 g";
      const result = await diagnoseFoodMaterialClarificationEvidence(input(raw, modality), lexicon);
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error("Expected retained unsupported surface");
      expect(result.observations).toHaveLength(1);
      const [row] = result.observations;
      expect(row.schemaVersion).toBe(4);
      expect(row.surfaceSpan.span).toEqual(range(0, raw));
      expect(row.quantityHints).toMatchObject({ value: null, unit: null });
      expect(row.evidence.some(evidence => evidence.field === "quantity.value")).toBe(false);
      expect(row.evidence.find(evidence => evidence.field === "identity.foodName")?.anchor.span).toEqual(range(0, raw));
    },
  );
});

describe("período entre medidas explícitas não funde duas superfícies (#1341)", () => {
  it.each([
    "125 g de Nabo. 45 g de Pera",
    "125.5 g de Nabo. 45 g de Pera.",
    "125,5 g de Nabo. 45 g de Pera",
    "125 g de Dr. 45 g de Pera",
  ])("retém %s sem atribuir a primeira medida ao nome composto", raw => {
    const segments = splitFoodSurface(raw);
    expect(segments).toEqual([{ text: raw, start: 0, end: raw.length }]);
    const slots: FoodQuantitySourceSpans = {};
    expect(readQuantity(segments[0].text, [], false, slots)).toMatchObject({
      value: null, unit: null, name: raw, uncertain: true,
    });
    expect(slots.quantity).toBeUndefined();
    expect(slots.name).toBeUndefined();
  });

  it.each([
    "125 g de sem. 45 g de Pera",
    "125 g de Nabo. 45 g de mais",
    "125 g de zero. 45 g de Nabo",
    "125 g de Nabo. 45 g de de",
  ])("abstém por conflito sintático sem presumir papel nominal em %s", raw => {
    const slots: FoodQuantitySourceSpans = {};
    expect(readQuantity(raw, [], false, slots)).toMatchObject({
      value: null, unit: null, name: raw, uncertain: true,
    });
    expect(slots.quantity).toBeUndefined();
    expect(slots.name).toBeUndefined();
  });

  it.each([
    { raw: "125.5 g de Nabo", name: "Nabo", amount: "125.5 g", value: 125.5 },
    { raw: "125 g de Dr. Oetker", name: "Dr. Oetker", amount: "125 g", value: 125 },
    { raw: "Nabo,35,5 g", name: "Nabo", amount: "35,5 g", value: 35.5 },
  ])("não perde medida única em $raw", ({ raw, name, amount, value }) => {
    const slots: FoodQuantitySourceSpans = {};
    expect(readQuantity(raw, [], false, slots)).toMatchObject({ name, value, unit: "g" });
    expect(slots.name).toEqual(range(raw.indexOf(name), name));
    expect(slots.quantity).toEqual(range(raw.indexOf(amount), amount));
  });

  it("não redefine os delimitadores já suportados nem amplia dois-pontos", () => {
    for (const separator of ["; ", ", ", " e ", "\n"]) {
      const raw = "125 g de Nabo" + separator + "45 g de Pera";
      const segments = splitFoodSurface(raw);
      expect(segments.map(segment => segment.text)).toEqual(["125 g de Nabo", "45 g de Pera"]);
      expect(segments.map(segment => readQuantity(segment.text).value)).toEqual([125, 45]);
      expect(segments.map(segment => raw.slice(segment.start, segment.end))).toEqual(segments.map(segment => segment.text));
    }
    expect(splitFoodSurface("125 g de Nabo: 45 g de Pera")).toHaveLength(1);
    expect(readQuantity("1.500 g de Nabo")).toMatchObject({ value: null, unit: null, uncertain: true });
  });

  it.each(["text", "audio_transcript"] as const)(
    "mantém a observação R4 %s sem evidência falsa de quantidade vinculada", async modality => {
      const raw = "125 g de Nabo. 45 g de Pera";
      const result = await diagnoseFoodMaterialClarificationEvidence(input(raw, modality), lexicon);
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error("Expected retained unresolved scope");
      expect(result.observations).toHaveLength(1);
      const [row] = result.observations;
      expect(row.rawInput).toBe(raw);
      expect(row.surfaceSpan.span).toEqual(range(0, raw));
      expect(row.quantityHints).toMatchObject({ value: null, unit: null });
      expect(row.evidence.some(evidence => evidence.field === "quantity.value")).toBe(false);
      expect(row.materialClaims).toEqual([]);
    },
  );

  it("preserva a proteção S2 da superfície integral sem inventar medida", async () => {
    const raw = "125 g de Nabo. 45 g de Pera";
    const protectedLexicon: LinguisticLexiconStore = {
      load: async () => [{
        id: 91234, term: raw, normalizedTerm: raw.toLowerCase(), kind: "protected_token",
        targetType: "none", targetRef: null, locale: "pt-BR", scope: "global",
        userId: null, source: null, status: "verified", confidence: 1,
        requiresClarification: false, current: true, validFrom: null, validTo: null,
      }],
    };
    const result = await diagnoseFoodMaterialClarificationEvidence(input(raw, "text"), protectedLexicon);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("Expected retained protected scope");
    expect(result.observations).toHaveLength(1);
    const [row] = result.observations;
    expect(row.surfaceSpan.span).toEqual(range(0, raw));
    expect(row.normalizationPath.some(step => step.stage === "S2" && step.lexiconEntryId === 91234)).toBe(true);
    expect(row.quantityHints.value).toBeNull();
    expect(row.evidence.some(evidence => evidence.field === "quantity.value")).toBe(false);
  });
});


describe("decimal verbal usa o mesmo leitor canônico sem inventar contagem (#1341 P0)", () => {
  const cases = [
    { raw: "trinta e cinco vírgula cinco gramas de Maçã", amount: "trinta e cinco vírgula cinco gramas", name: "Maçã", value: 35.5, unit: "g" },
    { raw: "35,5 g de Maçã", amount: "35,5 g", name: "Maçã", value: 35.5, unit: "g" },
    { raw: "35.5 g de Maçã", amount: "35.5 g", name: "Maçã", value: 35.5, unit: "g" },
    { raw: "dois ponto cinco mililitros de Água", amount: "dois ponto cinco mililitros", name: "Água", value: 2.5, unit: "ml" },
    { raw: "zero virgula cinco kg de Nabo", amount: "zero virgula cinco kg", name: "Nabo", value: 0.5, unit: "kg" },
    { raw: "zero vírgula zero cinco litro de leite", amount: "zero vírgula zero cinco litro", name: "leite", value: 0.05, unit: "l" },
    { raw: "2 vírgula 05 g de Pera", amount: "2 vírgula 05 g", name: "Pera", value: 2.05, unit: "g" },
    { raw: "cento e vinte e duas vírgula cinco gramas de Pera", amount: "cento e vinte e duas vírgula cinco gramas", name: "Pera", value: 122.5, unit: "g" },
    { raw: "vinte e duas fatias de pão", amount: "vinte e duas fatias", name: "pão", value: 22, unit: "fatia" },
    { raw: "1/2 copo de leite", amount: "1/2 copo", name: "leite", value: 0.5, unit: "copo" },
    { raw: "2 Ponto Azul", amount: "2", name: "Ponto Azul", value: 2, unit: "un" },
    { raw: "dois vírgula cinco g de Ponto Azul", amount: "dois vírgula cinco g", name: "Ponto Azul", value: 2.5, unit: "g" },
  ];
  it.each(cases)("preserva o numeral completo, a unidade e os offsets de $raw", ({ raw, amount, name, value, unit }) => {
    const slots: FoodQuantitySourceSpans = {};
    expect(readQuantity(raw, [], false, slots)).toMatchObject({ value, unit, name, uncertain: false });
    expect(slots.quantity).toEqual(range(0, amount));
    expect(slots.name).toEqual(range(raw.length - name.length, name));
    expect(splitFoodSurface(raw)).toEqual([{ text: raw, start: 0, end: raw.length }]);
  });

  it.each(["text", "audio_transcript"] as const)(
    "conserva fatos e âncoras no produtor material R3/R4 %s", async modality => {
      for (const { raw, amount, name, value, unit } of cases) {
        const request = input(raw, modality);
        const ordinary = await comprehendFoodLanguage(request, lexicon);
        expect(ordinary).toHaveLength(1);
        expect(ordinary[0].quantityHints).toMatchObject({ value, unit });
        const r3 = await comprehendFoodMaterialLanguage(request, lexicon);
        const r4 = await diagnoseFoodMaterialClarificationEvidence(request, lexicon);
        for (const result of [r3, r4]) {
          expect(result.ok).toBe(true);
          if (!result.ok) throw new Error("Expected independent scoped quantity: " + raw);
          expect(result.observations).toHaveLength(1);
          const row = result.observations[0];
          const origin = modality === "text" ? "text" : "transcription";
          expect(row.rawInput).toBe(raw);
          expect(row.surfaceSpan.span).toEqual(range(0, raw));
          expect(row.quantityHints).toMatchObject({ value, unit });
          expect(row.evidence.filter(e => e.field === "quantity.value")).toEqual([
            expect.objectContaining({ value, unit, origin, anchor: expect.objectContaining({
              sourceRef: request.sourceRef, span: range(0, amount),
            }) }),
          ]);
          expect(row.evidence.filter(e => e.field === "identity.foodName")).toEqual([
            expect.objectContaining({ value: name, anchor: expect.objectContaining({
              sourceRef: request.sourceRef, span: range(raw.length - name.length, name),
            }) }),
          ]);
        }
      }
    },
  );

  const incomplete = [
    "dois vírgula cinco", "dois vírgula g de Pera", "dois vírgula cinco g",
    "dois vírgula cinco ponto seis g de Pera", "dois vírgula cinco e seis g de Pera",
    "dois vírgula cinco ſeis gramas de Pera",
    "dois vírgula cinco, 5 g de Pera", "dois vírgula cinco copos de leite",
    "dois vírgula, cinco g de Pera", "dois ponto, cinco g de Pera",
    "dois vírgula/ cinco g de Pera", "dois vírgula+ cinco g de Pera",
    "dois ponto/ cinco g de Pera", "dois ponto+ cinco g de Pera",
    "dois\u00a0vírgula cinco g de Pera", "dois vírgula\u00a0cinco g de Pera",
    "dois vírgula\r cinco g de Pera",
    "dois vírgula e cinco g de Pera",
    "2,5 vírgula cinco g de Pera", "dois vírgula cinco g a 6 g de Pera",
    "dois vírgula cinco g de Pera vinte g de Nabo",
    "1.500 g de Nabo", "1,500 g de Nabo",
    "35 g de Nabo. dois vírgula cinco g de Pera",
    "35 g de Nabo. dois vírgula cinco g de Pera madura",
    "35 g de Nabo cozido. dois vírgula cinco g de Pera madura",
    "35 g de Nabo. dois vírgula g de Pera",
    "dois vírgula cinco g de Nabo. 30 g de Pera. 20 g de Couve",
  ];
  it.each(incomplete)("retém a superfície %s sem falso inteiro nem irmão de pontuação", raw => {
    const slots: FoodQuantitySourceSpans = {};
    expect(readQuantity(raw, [], false, slots)).toMatchObject({
      value: null, unit: null, name: raw, uncertain: true,
    });
    expect(slots.quantity).toBeUndefined();
    expect(splitFoodSurface(raw)).toEqual([{ text: raw, start: 0, end: raw.length }]);
  });

  it.each(["text", "audio_transcript"] as const)(
    "não produz quantidade falsa no material %s", async modality => {
      for (const raw of incomplete) {
        const result = await diagnoseFoodMaterialClarificationEvidence(input(raw, modality), lexicon);
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error("Expected retained non-assigned scope: " + raw);
        expect(result.observations).toHaveLength(1);
        const row = result.observations[0];
        expect(row.surfaceSpan.span).toEqual(range(0, raw));
        expect(row.rawInput).toBe(raw);
        expect(row.quantityHints).toMatchObject({ value: null, unit: null });
        expect(row.evidence.some(e => e.field === "quantity.value")).toBe(false);
      }
    },
  );

  it.each(["text", "audio_transcript"] as const)(
    "separa irmãos realmente independentes sem cortar o numeral verbal ou perder o ingrediente %s", async modality => {
      for (const separator of ["; ", ", ", " e ", "\n"]) {
        const left = "dois vírgula cinco g de Nabo";
        const right = "30 g de Pera";
        const raw = left + separator + right;
        const result = await diagnoseFoodMaterialClarificationEvidence(input(raw, modality), lexicon);
        if (!result.ok) throw new Error("Expected independent siblings: " + raw);
        expect(result.observations.map(row => [row.quantityHints.value, row.quantityHints.unit,
          row.surfaceSpan.span])).toEqual([[2.5, "g", range(0, left)], [30, "g", range(left.length + separator.length, right)]]);
      }
      const raw = "Pera com dois vírgula cinco gramas de linhaça; 20 g de Kiwi";
      const result = await comprehendFoodMaterialLanguage(input(raw, modality), lexicon);
      if (!result.ok) throw new Error("Expected scoped ingredient");
      expect(result.observations).toHaveLength(2);
      const [first, second] = result.observations;
      expect(first.quantityHints.value).toBeNull();
      expect(first.materialClaims).toMatchObject([{ ingredient: { name: "linhaça" },
        binding: { status: "bound", ownerObservationId: first.observationId }, amount: { value: 2.5, unit: "g" } }]);
      expect(first.evidence.find(e => e.field === "material.amount")?.anchor.span)
        .toEqual(range(raw.indexOf("dois"), "dois vírgula cinco gramas"));
      expect(second.quantityHints).toMatchObject({ value: 20, unit: "g" });
    },
  );

  it.each(["text", "audio_transcript"] as const)(
    "não transforma uma cauda malformada em irmão após enquadramento ou operador material %s", async modality => {
      const framed = "Comi dois vírgula cinco e seis g de Pera";
      const first = await diagnoseFoodMaterialClarificationEvidence(input(framed, modality), lexicon);
      if (!first.ok) throw new Error("Expected retained framed scope");
      expect(first.observations).toHaveLength(1);
      expect(first.observations[0].surfaceSpan.span).toEqual(range(5, framed.slice(5)));
      expect(first.observations[0].quantityHints.value).toBeNull();
      expect(first.observations[0].evidence.some(e => e.field === "quantity.value")).toBe(false);

      for (const material of [
        "Pera com dois vírgula cinco e seis g de linhaça",
        "Pera com dois vírgula/ cinco g de linhaça",
        "Pera com dois ponto+ cinco g de linhaça",
      ]) {
        const second = await diagnoseFoodMaterialClarificationEvidence(input(material, modality), lexicon);
        expect(second.ok).toBe(false);
        if (second.ok || !("affected" in second)) throw new Error("Expected explicit affected material");
        expect(second.reason).toBe("unproven-material");
        expect(second.observations).toEqual([]);
        expect(second.affected).toHaveLength(1);
        expect(second.affected[0].surfaceSpan.span).toEqual(range(0, material));
      }
      // Hard boundaries retain independent siblings. The incomplete marker
      // does not grant a quantity, but neither does it erase a later clause.
      for (const delimiter of ["; ", "\n"]) {
        const hard = "dois vírgula" + delimiter + "5 g de Pera";
        const split = splitFoodSurface(hard);
        expect(split.map(segment => segment.text)).toEqual(["dois vírgula", "5 g de Pera"]);
        expect(split.map(segment => readQuantity(segment.text).value)).toEqual([null, 5]);
      }
    },
  );

  it.each(["text", "audio_transcript"] as const)(
    "protege a expressão nominal governada sem reclassificar parte como decimal %s", async modality => {
      const raw = "2 Ponto Cinco g de Nabo";
      const roles = [
        { kind: "protected_token", term: "Ponto Cinco", targetType: "none", targetRef: null },
        { kind: "alias_surface", term: raw, targetType: "food_variant", targetRef: "synthetic-variant" },
      ] as const;
      for (const role of roles) {
        const store: LinguisticLexiconStore = { load: async () => [{
          ...role, id: 901, normalizedTerm: role.term.toLocaleLowerCase("pt-BR"), locale: "pt-BR",
          scope: "global", userId: null, source: null, status: "verified", confidence: 1,
          requiresClarification: false, current: true, validFrom: null, validTo: null,
        }] };
        const result = await diagnoseFoodMaterialClarificationEvidence(input(raw, modality), store);
        if (!result.ok) throw new Error("Expected retained governed surface");
        expect(result.observations).toHaveLength(1);
        const row = result.observations[0];
        expect(row.rawInput).toBe(raw);
        expect(row.surfaceSpan.span).toEqual(range(0, raw));
        expect(row.quantityHints).toMatchObject({ value: null, unit: null });
        expect(row.evidence.some(e => e.field === "quantity.value")).toBe(false);
      }
    },
  );
});


describe("períodos múltiplos com medidas escritas concorrentes no material inativo (#1341)", () => {
  const literalClauses = [
    "12 g de Kiwi. 25 g de Melão. 40 g de Pera",
    "12,5 g de Kiwi. 25 g de Melão. 40 g de Pera.",
    "12 g de Kiwi. 25 g de Melão. 40 g de Pera. 15 g de Uva",
  ];
  const materialContext = { protectedTerms: [], materialMetricPeriodGuard: true } as const;

  it.each(literalClauses)("limita o conflito de %s à projeção material", raw => {
    const historical = readQuantity(raw);
    expect(historical.value).not.toBeNull();
    expect(historical.name).not.toBe(raw);
    const slots: FoodQuantitySourceSpans = {};
    expect(readQuantity(raw, [], false, slots, materialContext)).toMatchObject({
      value: null, unit: null, name: raw, uncertain: true,
    });
    expect(slots).toEqual({ materialMetricPeriodConflict: true });
    expect(splitFoodSurface(raw)).toEqual([{ text: raw, start: 0, end: raw.length }]);
  });

  it.each([
    { raw: "125 g de Dr. Oetker", value: 125, name: "Dr. Oetker" },
    { raw: "12,5 g de Kiwi", value: 12.5, name: "Kiwi" },
    { raw: "12 g de Kiwi. 25 g de Melão", value: null, name: "12 g de Kiwi. 25 g de Melão" },
    { raw: "2 vírgula cinco g de Kiwi. 25 g de Melão. 40 g de Pera", value: null,
      name: "2 vírgula cinco g de Kiwi. 25 g de Melão. 40 g de Pera" },
  ])("não amplia a gramática nem altera a leitura anterior de $raw", ({ raw, value, name }) => {
    expect(readQuantity(raw)).toMatchObject({ value, name });
    expect(readQuantity(raw, [], false, {}, materialContext)).toEqual(readQuantity(raw));
  });

  it.each([
    "12 g de Kiwi. 25 g de Melão cozido. 40 g de Pera",
    "12 g de Kiwi. 25 g de Melão. Pera",
  ])("não atribui à nova guarda uma prova nominal ou de cláusula incompleta: %s", raw => {
    // Acknowledged unchanged grammar outside this correction, not semantic approval.
    expect(readQuantity(raw, [], false, {}, materialContext)).toEqual(readQuantity(raw));
  });

  it.each(["text", "audio_transcript"] as const)(
    "preserva o escopo em R3/R4 %s sem publicar a primeira quantidade para o nome fundido", async modality => {
      for (const clause of literalClauses) {
        // Semicolon is an already supported hard boundary. Neither this
        // positive sibling nor its raw anchor may inherit the held scope.
        const sibling = "15 g de Uva";
        const raw = clause + "; " + sibling;
        const request = input(raw, modality);
        const ordinary = await comprehendFoodLanguage(request, lexicon);
        expect(ordinary).toHaveLength(2);
        expect(ordinary[0].quantityHints.value).toBe(readQuantity(clause).value);
        const r3 = await comprehendFoodMaterialLanguage(request, lexicon);
        const r4 = await diagnoseFoodMaterialClarificationEvidence(request, lexicon);
        for (const result of [r3, r4]) {
          expect(result.ok).toBe(true);
          if (!result.ok) throw new Error("Expected retained material scope");
          expect(result.observations).toHaveLength(2);
          const [held, independent] = result.observations;
          expect(held.rawInput).toBe(raw);
          expect(held.surfaceSpan.span).toEqual(range(0, clause));
          expect(held.unresolvedReason).toBe("unknown_surface");
          expect(held.quantityHints).toMatchObject({ value: null, unit: null });
          expect(held.evidence.some(evidence => evidence.field === "quantity.value")).toBe(false);
          expect(held.materialClaims).toEqual([]);
          const begin = clause.length + 2;
          expect(independent.rawInput).toBe(raw);
          expect(independent.surfaceSpan.span).toEqual(range(begin, sibling));
          expect(independent.quantityHints).toMatchObject({ value: 15, unit: "g" });
          expect(independent.evidence.filter(evidence => evidence.field === "quantity.value")).toEqual([
            expect.objectContaining({ value: 15, unit: "g",
              anchor: expect.objectContaining({ sourceRef: request.sourceRef, span: range(begin, "15 g") }) }),
          ]);
          expect(independent.evidence.find(evidence => evidence.field === "identity.foodName")?.anchor.span)
            .toEqual(range(begin + sibling.indexOf("Uva"), "Uva"));
          expect(independent.materialClaims).toEqual([]);
        }
      }
    },
  );

  it.each([", ", " e ", ", e ", ",E ", ", e\t"])("não converte uma medida órfã depois de %s em novo dono", gap => {
    const prefix = literalClauses[0];
    const bare = "5 g";
    const sibling = "15 g de Uva";
    const raw = prefix + gap + bare + "; " + sibling;
    // Same wider context object carried by the real comprehension caller.
    // Only its historical fields may reach the route predicates.
    const callerContext = { protectedTerms: [], materialMetricPeriodGuard: true as const,
      boundarySurface: (surface: string) => surface };
    for (const context of [undefined, callerContext]) {
      const syntax: MaterialSegmentSyntax[] = [];
      expect(splitFoodSurface(raw, [], [], syntax, undefined, false, context).map(part => part.text))
        .toEqual([prefix, bare, sibling]);
      const scope = range(0, prefix + gap + bare);
      expect(syntax.map(item => item.withheldScope)).toEqual([scope, scope, undefined]);
      for (const hardGap of ["; ", "; e ", "\n e ", ",\n e "]) {
        const hard: MaterialSegmentSyntax[] = [];
        splitFoodSurface(prefix + hardGap + bare, [], [], hard, undefined, false, context);
        expect(hard).toHaveLength(2);
        expect(hard.every(item => item.withheldScope === undefined)).toBe(true);
      }
      const named: MaterialSegmentSyntax[] = [];
      expect(splitFoodSurface(prefix + gap + "5 g de Uva", [], [], named, undefined, false, context)
        .map(part => part.text)).toEqual([prefix, "5 g de Uva"]);
      expect(named.every(item => item.withheldScope === undefined)).toBe(true);
    }
  });

  it.each(["text", "audio_transcript"] as const)(
    "mantém somente pendência quando a medida órfã termina o turno %s", async modality => {
      const raw = literalClauses[0] + ", 5 g";
      const request = input(raw, modality);
      for (const result of [await comprehendFoodMaterialLanguage(request, lexicon),
        await diagnoseFoodMaterialClarificationEvidence(request, lexicon)]) {
        expect(result.ok).toBe(false);
        if (result.ok || !("affected" in result)) throw new Error("Expected withheld material scope");
        expect(result.reason).toBe("unproven-material");
        expect(result.observations).toEqual([]);
        expect(result.affected).toHaveLength(1);
        expect(result.affected[0].surfaceSpan).toMatchObject({ sourceRef: request.sourceRef,
          region: null, span: range(0, raw) });
        expect(result.affected[0]).not.toHaveProperty("pendingObservation");
      }
    },
  );

  it.each(["text", "audio_transcript"] as const)(
    "preserva o escopo afetado e irmão explícito sem dono sintético em R3/R4 %s", async modality => {
      for (const [framing, gap, bare] of [["", ", ", "10 g"], ["", " e ", "10 g"],
        ["Comi ", " e ", "10 g"], ["", ", e ", "5 g"]]) {
        const prefix = framing + literalClauses[0];
        const held = prefix + gap + bare;
        const sibling = "15 g de Uva";
        const raw = held + "; " + sibling;
        const request = input(raw, modality);
        const r3 = await comprehendFoodMaterialLanguage(request, lexicon);
        const r4 = await diagnoseFoodMaterialClarificationEvidence(request, lexicon);
        for (const result of [r3, r4]) {
          expect(result.ok).toBe(false);
          if (result.ok || !("affected" in result)) throw new Error("Expected withheld material scope");
          expect(result.reason).toBe("unproven-material");
          expect(result.affected).toHaveLength(1);
          expect(result.affected[0].surfaceSpan).toMatchObject({ sourceRef: request.sourceRef,
            region: null, span: range(0, held) });
          expect(result.affected[0]).not.toHaveProperty("pendingObservation");
          expect(result.observations).toHaveLength(1);
          const [independent] = result.observations;
          expect(independent.rawInput).toBe(raw);
          expect(independent.surfaceSpan.span).toEqual(range(held.length + 2, sibling));
          expect(independent.quantityHints).toMatchObject({ value: 15, unit: "g" });
          expect(independent.evidence.filter(e => e.field === "quantity.value")).toEqual([
            expect.objectContaining({ value: 15, unit: "g", anchor: expect.objectContaining({
              sourceRef: request.sourceRef, span: range(held.length + 2, "15 g"),
            }) }),
          ]);
          expect(independent.materialClaims).toEqual([]);
        }
      }
    },
  );

  it.each(["text", "audio_transcript"] as const)(
    "mantém o enquadramento existente sem criar observação do destino %s", async modality => {
      const clause = literalClauses[0];
      const raw = clause + ", no jantar";
      expect(splitFoodSurface(raw)).toEqual([{ text: raw, start: 0, end: raw.length }]);
      const syntax: MaterialSegmentSyntax[] = [];
      const callerContext = { protectedTerms: [], materialMetricPeriodGuard: true as const,
        boundarySurface: (surface: string) => surface };
      expect(splitFoodSurface(raw, [], [], syntax, undefined, false, callerContext))
        .toEqual([{ text: raw, start: 0, end: raw.length }]);
      const request = input(raw, modality);
      for (const result of [await comprehendFoodMaterialLanguage(request, lexicon),
        await diagnoseFoodMaterialClarificationEvidence(request, lexicon)]) {
        if (!result.ok) throw new Error("Expected retained scope without meal framing");
        expect(result.observations).toHaveLength(1);
        const [row] = result.observations;
        expect(row.rawInput).toBe(raw);
        expect(row.surfaceSpan.span).toEqual(range(0, clause));
        expect(row.quantityHints).toMatchObject({ value: null, unit: null });
        expect(row.evidence.some(e => e.field === "quantity.value")).toBe(false);
      }
    },
  );

  it.each(["text", "audio_transcript"] as const)(
    "não usa a guarda para reescrever a superfície protegida S2 %s", async modality => {
      const raw = literalClauses[0];
      const protectedLexicon: LinguisticLexiconStore = { load: async () => [{
        id: 91235, term: raw, normalizedTerm: raw.toLowerCase(), kind: "protected_token",
        targetType: "none", targetRef: null, locale: "pt-BR", scope: "global",
        userId: null, source: null, status: "verified", confidence: 1,
        requiresClarification: false, current: true, validFrom: null, validTo: null,
      }] };
      const result = await diagnoseFoodMaterialClarificationEvidence(input(raw, modality), protectedLexicon);
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error("Expected protected scope");
      expect(result.observations).toHaveLength(1);
      const [row] = result.observations;
      expect(row.rawInput).toBe(raw);
      expect(row.surfaceSpan.span).toEqual(range(0, raw));
      expect(row.normalizationPath.some(step => step.stage === "S2" && step.lexiconEntryId === 91235)).toBe(true);
      expect(row.quantityHints).toMatchObject({ value: null, unit: null });
      expect(row.evidence.some(evidence => evidence.field === "quantity.value")).toBe(false);
    },
  );
});
