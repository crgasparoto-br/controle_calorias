import {readThroughGovernedKnowledge,type FoodKnowledgeStore} from "../knowledgeRead";
import {normalizeFoodName} from "../../../../scripts/import-foods/normalize_food_name";
import type {TextualReplay} from "./textualReplay.test.support";

/** Composes the real read boundary. The injected store supplies synthetic
 * observations in the experiment, never production data. ReturnedCandidates
 * is the observable selected identity only; this is not retrieval recall. */
export function v2OfflineObservation(
  store: Pick<FoodKnowledgeStore, "readLocal">,
  revisions: {resolverVersion: string; policyVersion: string},
): TextualReplay {
  if (![revisions.resolverVersion, revisions.policyVersion].every(s=>typeof s === "string" && s.trim())) {
    throw new Error("v2 offline replay: missing revisions");
  }
  const cannotUse = async () => { throw new Error("v2 offline replay: forbidden pending/provider path"); };
  const {resolverVersion,policyVersion}=revisions;
  return {id:"v2-governed-local-observation", async measure({text}) {
    const result=await readThroughGovernedKnowledge({
      normalizedName: normalizeFoodName(text), userId:null, resolverVersion, policyVersion,
    }, {readLocal:request=>store.readLocal(request),readPendingEvidence:cannotUse,stagePendingEvidence:cannotUse});
    switch (result.kind) {
      case "match":
        if (result.governanceStatus!=="verified") {
          throw new Error("v2 offline replay: provisional match cannot be classified as verified");
        }
        if (!Number.isSafeInteger(result.foodId) || result.foodId<=0 ||
            !Number.isSafeInteger(result.variantId) || result.variantId<=0) {
          throw new Error("v2 offline replay: invalid governed identity");
        }
        const identity=`${result.foodId}:${result.variantId}`;
        return {kind:"resolved",identity,returnedCandidates:[identity]};
      case "conflict":
      case "miss":
        if (result.kind==="miss" && result.reason==="invalid_request") {
          throw new Error("v2 offline replay: invalid request, not an abstention");
        }
        return {kind:"abstain",returnedCandidates:[]};
      default:
        throw new Error("v2 offline replay: unavailable or nonlocal outcome, not an abstention");
    }
  }};
}
