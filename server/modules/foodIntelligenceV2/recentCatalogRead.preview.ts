import {projectRecentPreviewPage, type RecentKey} from "./recentCatalogPage.preview";

const pageSize = 20;
const selectRecent = `
SELECT f.id AS id, f.name AS name, ufus.last_used_at AS lastUsedAt,
       ufus.usage_count AS usageCount
FROM user_food_usage_stats AS ufus
JOIN foods AS f ON f.id = ufus.food_id
WHERE ufus.user_id = ?
  AND f.status = 'active'
  AND (f.owner_user_id IS NULL OR f.owner_user_id = ?)`;
const afterRecent = `
  AND (ufus.last_used_at < ?
    OR (ufus.last_used_at = ? AND ufus.usage_count < ?)
    OR (ufus.last_used_at = ? AND ufus.usage_count = ? AND f.id > ?))`;
// Constant limit avoids relying on LIMIT placeholders in the TiDB prepared driver.
const orderAndLimit = `
ORDER BY ufus.last_used_at DESC, ufus.usage_count DESC, f.id ASC
LIMIT 21`;
type Cursor = Readonly<{ recentPage: symbol }>;
type ReadPort = {
  // Supplied by the authenticated service on a connection configured for UTC
  // and date strings. This inactive adapter does not set or prove either.
  executeSelect(sql: string, boundValues: readonly (string|number)[]): Promise<unknown>;
};
type Result = {kind:"unavailable"} |
  {kind:"complete";foods:readonly {id:number;name:string}[];next:Cursor|null};
const unavailable = {kind:"unavailable"} as const;

export function createRecentCatalogPreviewReader(port:ReadPort, authenticatedUserId:number) {
  if (!Number.isSafeInteger(authenticatedUserId) || authenticatedUserId <= 0) {
    throw new Error("inactive recent catalog requires an authenticated owner");
  }
  // Prototype scope is one reader. Never take a cursor structure from a request
  // or share this object across identities. Distributed cursor transport is separate.
  const keys = new WeakMap<Cursor,RecentKey>();
  return {
    async read(cursor:Cursor|null = null):Promise<Result> {
      const key=cursor===null?null:keys.get(cursor);
      if (cursor!==null && !key) return unavailable;
      const bind:(number|string)[]=[authenticatedUserId,authenticatedUserId];
      if(key) bind.push(key.lastUsedAt,key.lastUsedAt,key.usageCount,key.lastUsedAt,key.usageCount,key.id);
      try {
        const result=projectRecentPreviewPage(
          await port.executeSelect(selectRecent+(key?afterRecent:"")+orderAndLimit,bind),
          pageSize,key??null,
        );
        if(result.kind!=="complete") return result;
        if(!result.next) return {kind:"complete",foods:result.foods,next:null};
        const next=Object.freeze({recentPage:Symbol()});
        keys.set(next,result.next);
        return {kind:"complete",foods:result.foods,next};
      } catch {
        return unavailable;
      }
    },
  };
}
