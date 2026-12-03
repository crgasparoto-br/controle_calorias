import { DEFAULT_FOOD_LOCALE } from "./contracts";
import { diagnoseFoodMaterialClarificationEvidence, type LinguisticLexiconStore } from "./linguisticComprehension";
import { foldFoodSurface } from "./linguisticSurface";
import {
  createInactiveR4QuestionClaims, type R4AuthenticatedParserInputSource, type R4QuestionClaimStorage,
  type R4ClarificationObservationResult, type R4ClarificationTargetProof,
} from "./whatsappR4QuestionClaim";

type Answer = Readonly<{
  target: R4ClarificationTargetProof;
  ownerUserId: number;
  amount: Readonly<{ value: number; unit: string; evidenceId: string;
    anchor: Readonly<{ sourceRef: string; start: number; end: number }> }>;
  replySha256: string;
}>;
export type R4ClarificationProposalResult =
  Extract<R4ClarificationObservationResult, { status: "pending" }> |
  { status: "pending"; reason: "unsupported-target-role" | "answer-not-proven" } |
  Readonly<{ status: "proposal"; proposal: Answer }>;

/**
 * Inactive diagnostic only: never consumes a question, grants meal authority
 * or mutates an original span. Exact occurrence authority comes from the
 * trusted issuer record, not from matching a food name in the latest message.
 */
export function createInactiveR4ClarificationProposals(
  storage: R4QuestionClaimStorage, authenticatedInput: R4AuthenticatedParserInputSource,
  lexicon: LinguisticLexiconStore,
) {
  const claims = createInactiveR4QuestionClaims(storage, authenticatedInput);
  return {
    record: claims.recordWithClarificationTarget,
    async propose(input: Parameters<typeof claims.observeForClarification>[0]): Promise<R4ClarificationProposalResult> {
      const request = { ...input.request };
      const result = await claims.observeForClarification({ ...input, request });
      if (result.status === "pending") return result;
      const { target, content } = result;
      // An ingredient total can never stand in for an incremental quantity.
      if (target.role !== "ingredient-amount") return { status: "pending", reason: "unsupported-target-role" };
      try {
        const diagnostic = await diagnoseFoodMaterialClarificationEvidence({
          rawText: content.rawText, sourceRef: content.sourceRef, modality: content.modality,
          locale: DEFAULT_FOOD_LOCALE, ownerUserId: request.ownerUserId, lexiconRevision: request.lexiconRevision,
          now: new Date(result.receivedAt),
        }, lexicon);
        if (!diagnostic.ok || diagnostic.observations.length !== 1) return { status: "pending", reason: "answer-not-proven" };
        const [observation] = diagnostic.observations;
        const food = foldFoodSurface(target.foodSurface, true);
        const ingredient = foldFoodSurface(target.ingredientSurface);
        if (!food || !ingredient || observation.surfaceSpan.sourceRef !== content.sourceRef ||
            observation.modality !== content.modality || !observation.identityHints.foodName ||
            foldFoodSurface(observation.identityHints.foodName, true) !== food ||
            observation.materialClaims.length !== 1) return { status: "pending", reason: "answer-not-proven" };
        const [claim] = observation.materialClaims;
        if (claim.kind !== "ingredient" || claim.binding.status !== "bound" ||
            claim.binding.ownerObservationId !== observation.observationId || !claim.amount ||
            foldFoodSurface(claim.ingredient.name) !== ingredient) return { status: "pending", reason: "answer-not-proven" };
        const evidence = observation.evidence.find(item =>
          item.evidenceId === claim.amount?.evidenceId && item.field === "material.amount" &&
          item.anchor.sourceRef === content.sourceRef && item.ingredientEvidenceId === claim.ingredient.evidenceId);
        const span = evidence?.anchor.span;
        if (!span || span.start < 0 || span.end <= span.start || span.end > content.rawText.length) {
          return { status: "pending", reason: "answer-not-proven" };
        }
        return { status: "proposal", proposal: {
          target, ownerUserId: request.ownerUserId,
          amount: { value: claim.amount.value, unit: claim.amount.unit, evidenceId: claim.amount.evidenceId,
            anchor: { sourceRef: content.sourceRef, start: span.start, end: span.end } },
          replySha256: content.sha256,
        } };
      } catch {
        return { status: "pending", reason: "answer-not-proven" };
      }
    },
  };
}
