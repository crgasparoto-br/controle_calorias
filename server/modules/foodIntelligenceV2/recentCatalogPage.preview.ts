import { decodeRecentCatalogRows } from "./recentCatalogRows.preview";

export type RecentKey = Readonly<{ lastUsedAt: string; usageCount: number; id: number }>;
type Output =
  | { kind: "complete"; foods: readonly {id:number;name:string}[]; next: RecentKey | null }
  | { kind: "unavailable" };
const unavailable = { kind:"unavailable" } as const;
const positiveInt = (x:unknown): x is number =>
  typeof x === "number" && Number.isSafeInteger(x) && x > 0;
const count = (x:unknown): x is number =>
  typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
function sqlTimestamp(value:unknown):value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) return false;
  const iso = value.replace(" ","T")+"Z";
  const instant = new Date(iso);
  return Number.isFinite(instant.getTime()) && instant.toISOString() === iso.replace("Z",".000Z");
}
function validKey(v:RecentKey):boolean {
  return !!v && sqlTimestamp(v.lastUsedAt) && count(v.usageCount) && positiveInt(v.id);
}
function follows(left:RecentKey,right:RecentKey) {
  return right.lastUsedAt < left.lastUsedAt ||
    (right.lastUsedAt === left.lastUsedAt && (right.usageCount < left.usageCount ||
     (right.usageCount === left.usageCount && right.id > left.id)));
}
/** Inactive domain projection. The future query must enforce caller scope,
 * ORDER timestamp DESC, usage DESC, food id ASC, and a bounded limit+1.
 * Date checking verifies representation only; no driver/session UTC claim.
 * Cursor is internal; not a client credential or cross-refresh snapshot. */
export function projectRecentPreviewPage(
  value:unknown, limit:number, after:RecentKey|null,
):Output {
  if (!positiveInt(limit) || limit > 50 || (after !== null && !validKey(after))) return unavailable;
  const decoded=decodeRecentCatalogRows(value);
  if (decoded.kind!=="complete" || decoded.foods.length > limit+1) return unavailable;
  const [rows,fields]=value as [Array<Record<string,unknown>>,Array<{name:string}>];
  for (const name of ["lastUsedAt","usageCount"]) {
    if (fields.filter(f=>f.name===name).length!==1) return unavailable;
  }
  let previous=after;
  const keys:RecentKey[]=[];
  for (const row of rows) {
    if (!sqlTimestamp(row.lastUsedAt) || !count(row.usageCount) || !positiveInt(row.id)) return unavailable;
    const key={lastUsedAt:row.lastUsedAt,usageCount:row.usageCount,id:row.id};
    if (previous && !follows(previous,key)) return unavailable;
    keys.push(key);
    previous=key;
  }
  const hasNext=keys.length>limit;
  if (hasNext) return {kind:"complete",foods:decoded.foods.slice(0,limit),next:keys[limit-1]};
  return {kind:"complete",foods:decoded.foods,next:null};
}
