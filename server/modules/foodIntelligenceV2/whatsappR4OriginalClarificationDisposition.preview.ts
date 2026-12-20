import type {
  FoodMaterialClarificationLanguageResult,
  LinguisticLexiconStore,
  LinguisticRequest,
} from "./linguisticComprehension";

type Diagnostic = (request: LinguisticRequest, lexicon: LinguisticLexiconStore) =>
  Promise<FoodMaterialClarificationLanguageResult>;
type Pending = Extract<FoodMaterialClarificationLanguageResult, { reason: "unproven-material" }>;

export type OriginalClarificationDisposition =
  | { status: "unavailable"; reason: "unsupported-input" | "invalid-material-observations" | "missing-ambiguity" | "diagnostic-failed" }
  | { status: "no-material-question" }
  | { status: "clarification-needed"; reason: "unproven-material"; retained: Pending["observations"]; affected: Pending["affected"] };

/** Inactive observation-to-disposition seam. No resolver, model, provider or write port. */
export function createInactiveOriginalClarificationDisposition(diagnose: Diagnostic) {
  return async function inspect(request: LinguisticRequest, lexicon: LinguisticLexiconStore): Promise<OriginalClarificationDisposition> {
    const seen = new Set<string>();
    function valid(row: Pick<Pending["affected"][number], "observationId" | "surfaceSpan">) {
      const { observationId, surfaceSpan } = row;
      const span = surfaceSpan.span;
      if (!observationId || seen.has(observationId) || surfaceSpan.sourceRef !== request.sourceRef
          || surfaceSpan.region !== null || !span || !Number.isSafeInteger(span.start)
          || !Number.isSafeInteger(span.end) || span.start < 0 || span.end <= span.start
          || span.end > request.rawText.length) return false;
      seen.add(observationId);
      return true;
    }
    try {
      const result = await diagnose(request, lexicon);
      if (result.ok) return { status: "no-material-question" };
      if (result.reason !== "unproven-material") return { status: "unavailable", reason: result.reason };
      if (!result.affected.length || !result.observations.every(valid) || !result.affected.every(valid)) {
        return { status: "unavailable", reason: "missing-ambiguity" };
      }
      return { status: "clarification-needed", reason: "unproven-material",
        retained: structuredClone(result.observations), affected: structuredClone(result.affected) };
    } catch {
      return { status: "unavailable", reason: "diagnostic-failed" };
    }
  };
}
