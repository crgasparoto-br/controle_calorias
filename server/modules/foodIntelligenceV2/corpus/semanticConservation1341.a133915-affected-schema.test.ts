import { describe, expect, it } from "vitest";
import { parseWrittenAffectedMeasure } from "../materialObservationSchemas";

const sourceRef = "fixture:cal1341:affected-written-schema";
const raw = "Café com 1 colher de chá de açúcar, 100 ml de leite; 150 g de arroz";
const anchor = (start: number, end: number) => ({ sourceRef, region: null, span: { start, end } });
const affected = anchor(36, 51);
const valid = {
  measure: { literal: "100 ml", value: 100, unit: "ml", anchor: anchor(36, 42) },
  writtenNominal: { literal: "leite", anchor: anchor(46, 51) },
};

describe("affected-only schema bound to original bytes", () => {
  it("accepts both original slots with no assigned authority", () => {
    expect(parseWrittenAffectedMeasure(valid, raw, affected)).toEqual(valid);
  });

  it.each([
    { ...valid, ownerObservationId: "fabricated" },
    { ...valid, operatorEvidenceId: "fabricated" },
    { ...valid, materialClaims: [] },
    { ...valid, measure: { ...valid.measure, value: 150 } },
    { ...valid, measure: { ...valid.measure, unit: "g" } },
    { ...valid, measure: { ...valid.measure, literal: "200 ml" } },
    { ...valid, writtenNominal: null },
    { ...valid, writtenNominal: { ...valid.writtenNominal, literal: "arroz" } },
    { ...valid, writtenNominal: { ...valid.writtenNominal, anchor: anchor(46, 52) } },
    { ...valid, writtenNominal: { ...valid.writtenNominal, anchor: { ...anchor(46, 51), sourceRef: "other" } } },
  ])("rejects inconsistent slots or additional authority", input => {
    expect(parseWrittenAffectedMeasure(input, raw, affected)).toBeNull();
  });

  it.each([anchor(35, 51), anchor(36, 50), anchor(36, raw.length + 1)])(
    "rejects a surface that does not exactly contain the two literal slots", span => {
      expect(parseWrittenAffectedMeasure(valid, raw, span)).toBeNull();
    },
  );
});
