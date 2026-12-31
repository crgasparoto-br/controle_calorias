/** Internal inactive native Web text composition. No registered route,
 * production switch, external provider, persistence or V1 operation. */
import type { NativeWebDraftGrant } from "../meals/processDraftHandler";
import { FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION } from "./contracts";
import type { FoodOperationEnvelope } from "./schemas";
import type { LinguisticLexiconStore } from "./linguisticComprehension";
import type { FoodKnowledgeStore } from "./knowledgeRead";
import type { MaterialContextReader } from "./materialAcquisitionContext";
import { createInactiveNativeWebR6TextPreparation, type InactiveNativeWebClarificationSelection } from "./materialAcquisitionWeb";
import { materialSourceRef } from "./materialAcquisitionSource";
import type { MaterialSyntheticTransport } from "./materialAcquisitionSyntheticTransport";
import { acquireMaterialTurn } from "./materialAcquisition";

/** Trusted server construction fixes the actual governed lexical adapter
 * before the handler receives its native grant. The only transport admitted
 * remains the existing module-owned synthetic handle. */
export function createInactiveNativeWebR6TextConsumer(deps: {
  revisions: FoodOperationEnvelope["revisions"]; contextReader: MaterialContextReader;
  lexicon: LinguisticLexiconStore; knowledge: FoodKnowledgeStore;
  clarificationSelection?: InactiveNativeWebClarificationSelection;
  syntheticTransportForSource: (source: Readonly<{ sourceRef: string; rawText: string }>) => MaterialSyntheticTransport;
}) {
  const lexicon = deps.lexicon;
  const knowledge = deps.knowledge;
  const prepare = createInactiveNativeWebR6TextPreparation({
    revisions: deps.revisions, contextReader: deps.contextReader, lexicon,
    clarificationSelection: deps.clarificationSelection,
  });
  const transport = deps.syntheticTransportForSource.bind(deps);
  return async (grant: NativeWebDraftGrant) => {
    const admitted = prepare(grant);
    const rawText = admitted.original.text;
    if (rawText === undefined) throw new TypeError("Native Web text source required");
    return acquireMaterialTurn(admitted.original, admitted.authenticatedOwnerUserId, {
      sourceReader: admitted.sourceReader, contextReader: admitted.contextReader, now: admitted.now,
      lexicon, knowledge, materialContractVersion: FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION,
      skipCommercialNutritionSearch: true,
      syntheticTransport: transport(Object.freeze({ sourceRef: materialSourceRef(admitted.original, "text"), rawText })),
    });
  };
}
