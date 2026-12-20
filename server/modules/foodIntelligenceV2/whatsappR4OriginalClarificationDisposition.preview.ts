import {
  diagnoseFoodMaterialClarificationEvidence,
  type FoodMaterialClarificationLanguageResult,
  type LinguisticLexiconStore,
  type LinguisticRequest,
} from "./linguisticComprehension";

type Pending = Extract<FoodMaterialClarificationLanguageResult, { reason: "unproven-material" }>;
type Row = Pick<Pending["affected"][number], "observationId" | "surfaceSpan">;
/** A literal anchor for display only, not a material observation or quantity. */
type OriginalTextAnchor = { observationId: string; start: number; end: number; literal: string };

export type OriginalClarificationDisposition =
  | { status: "unavailable"; reason: "unsupported-input" | "invalid-material-observations" | "missing-ambiguity" | "diagnostic-failed" }
  | { status: "no-material-question" }
  | {
      status: "clarification-needed";
      reason: "unproven-material";
      source: Pick<LinguisticRequest, "sourceRef" | "ownerUserId" | "lexiconRevision" | "modality">;
      retained: OriginalTextAnchor[];
      affected: OriginalTextAnchor[];
    };

/** Inactive seam for the original turn. Only the canonical, schema-checked R4
 * diagnostic may produce rows. Never forward its material or pending objects. */
export async function inspectInactiveOriginalClarificationDisposition(
  request: LinguisticRequest, lexicon: LinguisticLexiconStore,
): Promise<OriginalClarificationDisposition> {
  try {
    const { now } = request;
    const snapshot = { ...request, now: now instanceof Date ? new Date(now.getTime()) : undefined };
    const result = await diagnoseFoodMaterialClarificationEvidence(snapshot, lexicon);
    if (result.ok) return { status: "no-material-question" };
    if (result.reason !== "unproven-material") return { status: "unavailable", reason: result.reason };
    if (!result.affected.length) return { status: "unavailable", reason: "missing-ambiguity" };

    const ids = new Set<string>();
    const spans = new Set<string>();
    const project = (rows: readonly Row[]): OriginalTextAnchor[] | null => {
      const output: OriginalTextAnchor[] = [];
      for (const { observationId, surfaceSpan } of rows) {
        const span = surfaceSpan.span;
        if (!observationId || ids.has(observationId) || surfaceSpan.sourceRef !== snapshot.sourceRef
          || surfaceSpan.region !== null || !span || !Number.isSafeInteger(span.start)
          || !Number.isSafeInteger(span.end) || span.start < 0 || span.end <= span.start
          || span.end > snapshot.rawText.length) return null;
        const key = `${span.start}:${span.end}`;
        if (spans.has(key)) return null;
        spans.add(key);
        ids.add(observationId);
        output.push({ observationId, start: span.start, end: span.end,
          literal: snapshot.rawText.slice(span.start, span.end) });
      }
      return output;
    };
    const retained = project(result.observations);
    const affected = project(result.affected);
    if (!retained || !affected) return { status: "unavailable", reason: "invalid-material-observations" };

    const { sourceRef, ownerUserId, lexiconRevision, modality } = snapshot;
    return { status: "clarification-needed", reason: "unproven-material",
      source: { sourceRef, ownerUserId, lexiconRevision, modality }, retained, affected };
  } catch {
    return { status: "unavailable", reason: "diagnostic-failed" };
  }
}
