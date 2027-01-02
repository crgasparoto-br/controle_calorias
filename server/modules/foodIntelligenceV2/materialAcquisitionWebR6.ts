/** Internal inactive native Web text composition. No registered route,
 * production switch, external provider, persistence or V1 operation. */
import type { NativeWebDraftGrant } from "../meals/processDraftHandler";
import { FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION } from "./contracts";
import type { FoodOperationEnvelope } from "./schemas";
import { type LinguisticLexiconStore, NEUTRAL_LITERAL_METRIC_TEXT, GOVERNED_TERMINAL_METRIC_TEXT_V2 } from "./linguisticComprehension";
import type { FoodKnowledgeStore } from "./knowledgeRead";
import type { MaterialContextReader } from "./materialAcquisitionContext";
import { createInactiveNativeWebR6TextPreparation, type InactiveNativeWebClarificationSelection } from "./materialAcquisitionWeb";
import { materialSourceRef } from "./materialAcquisitionSource";
import type { MaterialSyntheticTransport } from "./materialAcquisitionSyntheticTransport";
import { acquireMaterialTurn, type MaterialAcquisitionResult, type LexicalMaterialAcquisitionResult,
  type NativeNeutralLiteralMetricResult } from "./materialAcquisition";

type OrdinaryNativeWebR6Consumer = {
  revisions: FoodOperationEnvelope["revisions"]; contextReader: MaterialContextReader;
  lexicon: LinguisticLexiconStore; knowledge: FoodKnowledgeStore;
  clarificationSelection?: InactiveNativeWebClarificationSelection;
  neutralLiteralMetric?: never;
  governedTerminalMetricTextV2?: never;
  syntheticTransportForSource: (source: Readonly<{ sourceRef: string; rawText: string }>) => MaterialSyntheticTransport;
};
type NeutralNativeWebR6Consumer = Omit<OrdinaryNativeWebR6Consumer, "clarificationSelection" | "neutralLiteralMetric"> & {
  neutralLiteralMetric: typeof NEUTRAL_LITERAL_METRIC_TEXT;
  clarificationSelection?: never;
};
type GovernedTerminalV2NativeWebR6Consumer = Omit<OrdinaryNativeWebR6Consumer, "clarificationSelection" | "governedTerminalMetricTextV2"> & {
  governedTerminalMetricTextV2: typeof GOVERNED_TERMINAL_METRIC_TEXT_V2;
  clarificationSelection?: never;
};

/** Trusted server construction fixes the actual governed lexical adapter
 * before the handler receives its native grant. The only transport admitted
 * remains the existing module-owned synthetic handle. */
export function createInactiveNativeWebR6TextConsumer(deps: NeutralNativeWebR6Consumer):
  (grant: NativeWebDraftGrant) => Promise<MaterialAcquisitionResult | NativeNeutralLiteralMetricResult>;
export function createInactiveNativeWebR6TextConsumer(deps: OrdinaryNativeWebR6Consumer | GovernedTerminalV2NativeWebR6Consumer):
  (grant: NativeWebDraftGrant) => Promise<MaterialAcquisitionResult | LexicalMaterialAcquisitionResult>;
export function createInactiveNativeWebR6TextConsumer(deps: OrdinaryNativeWebR6Consumer | NeutralNativeWebR6Consumer | GovernedTerminalV2NativeWebR6Consumer) {
  const lexicon = deps.lexicon;
  const knowledge = deps.knowledge;
  const selector = deps.neutralLiteralMetric;
  if (selector !== undefined && (selector !== NEUTRAL_LITERAL_METRIC_TEXT || deps.clarificationSelection !== undefined))
    throw new TypeError("Native Web neutral literal composition conflict");
  const governedSelector = deps.governedTerminalMetricTextV2;
  if (governedSelector !== undefined && (governedSelector !== GOVERNED_TERMINAL_METRIC_TEXT_V2 ||
      selector !== undefined || deps.clarificationSelection !== undefined))
    throw new TypeError("Native Web governed terminal v2 composition conflict");
  const common = { revisions: deps.revisions, contextReader: deps.contextReader, lexicon };
  const prepare = createInactiveNativeWebR6TextPreparation(selector === NEUTRAL_LITERAL_METRIC_TEXT
    ? { ...common, neutralLiteralMetric: selector }
    : governedSelector === GOVERNED_TERMINAL_METRIC_TEXT_V2
      ? { ...common, governedTerminalMetricTextV2: governedSelector }
      : { ...common, clarificationSelection: deps.clarificationSelection });
  const transport = deps.syntheticTransportForSource.bind(deps);
  return async (grant: NativeWebDraftGrant) => {
    const admitted = prepare(grant);
    const rawText = admitted.original.text;
    if (rawText === undefined) throw new TypeError("Native Web text source required");
    const bound = {
      sourceReader: admitted.sourceReader, contextReader: admitted.contextReader, now: admitted.now,
      lexicon, knowledge, materialContractVersion: FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION,
      skipCommercialNutritionSearch: true as const,
      syntheticTransport: transport(Object.freeze({ sourceRef: materialSourceRef(admitted.original, "text"), rawText })),
    } as const;
    return selector === NEUTRAL_LITERAL_METRIC_TEXT
      ? acquireMaterialTurn(admitted.original, admitted.authenticatedOwnerUserId, { ...bound, neutralLiteralMetric: selector })
      : governedSelector === GOVERNED_TERMINAL_METRIC_TEXT_V2
        ? acquireMaterialTurn(admitted.original, admitted.authenticatedOwnerUserId, { ...bound,
          governedTerminalMetricTextV2: governedSelector })
        : acquireMaterialTurn(admitted.original, admitted.authenticatedOwnerUserId, bound);
  };
}
