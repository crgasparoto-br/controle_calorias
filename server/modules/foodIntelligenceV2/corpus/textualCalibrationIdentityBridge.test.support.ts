import type {TextualReplay} from "./textualReplay.test.support";
type BridgeRow = {canonicalId:string; legacySlug:string; foodId:number; variantId:number};
type Source = "legacy"|"governed";

/** An immutable identity bridge for one replay. Not a label/authority verifier.
 * No fuzzy or name-based fallbacks are allowed in this measurement path. */
export function identityBridge(rows: readonly BridgeRow[], revision: string, sourceRevision: string) {
  if (!rows.length || !revision.trim() || !/^[0-9a-f]{40}$/.test(sourceRevision)) {
    throw new Error("identity bridge: mandatory pinned revisions and mapping");
  }
  const legacy=new Map<string,string>();
  const governed=new Map<string,string>();
  const ids=new Set<string>();
  for (const row of rows) {
    const {canonicalId,legacySlug,foodId,variantId}=row;
    if (!canonicalId.trim() || !legacySlug.trim() || !Number.isSafeInteger(foodId) ||
        !Number.isSafeInteger(variantId) || foodId<=0 || variantId<=0) {
      throw new Error("identity bridge: malformed entry");
    }
    const pair=`${foodId}:${variantId}`;
    if (ids.has(canonicalId) || legacy.has(legacySlug) || governed.has(pair)) {
      throw new Error("identity bridge: ambiguous or duplicate entry");
    }
    ids.add(canonicalId);
    legacy.set(legacySlug,canonicalId);
    governed.set(pair,canonicalId);
  }
  const map = (side: Source, value: string) => {
    const item=(side==="legacy"?legacy:governed).get(value);
    if (item===undefined) throw new Error("identity bridge: unbound observed identity");
    return item;
  };
  return Object.freeze({
    revision,sourceRevision,
    wrap(side:Source, algorithm:TextualReplay):TextualReplay {
      return {id:algorithm.id,async measure(input) {
        const o=await algorithm.measure(input);
        const returnedCandidates=o.returnedCandidates.map(id=>map(side,id));
        if (o.kind==="abstain") return {kind:"abstain",returnedCandidates};
        return {kind:"resolved",identity:map(side,o.identity),returnedCandidates};
      }};
    },
  });
}
