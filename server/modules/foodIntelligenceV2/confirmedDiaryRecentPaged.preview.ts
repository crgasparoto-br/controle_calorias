import { confirmedDiaryScopeSql } from "./confirmedDiaryRecent.preview";

const pageSize = 20;
const rowFields = ["diaryItemId", "canonicalName", "foodName", "foodCatalogId", "occurredAt", "mealId"];
const select = `\nSELECT i.id AS diaryItemId, i.canonicalName, i.foodName, i.foodCatalogId, DATE_FORMAT(m.occurredAt, '%Y-%m-%d %H:%i:%s') AS occurredAt, m.id AS mealId\n${confirmedDiaryScopeSql}`;
const continuation = " AND (m.occurredAt < ? OR (m.occurredAt = ? AND (m.id < ? OR (m.id = ? AND i.id < ?))))";
const order = " ORDER BY m.occurredAt DESC, m.id DESC, i.id DESC LIMIT 21";

type Key = Readonly<{ at: string; meal: number; item: number }>;
type Cursor = Readonly<{ diaryRecentPage: symbol }>;
type Port = { executeSelect(sql: string, values: readonly (string | number)[]): Promise<unknown> };
type Result = { kind: "unavailable" } |
  { kind: "complete"; diaryItems: readonly { id: number; name: string }[]; next: Cursor | null };
const unavailable = { kind: "unavailable" } as const;

function id(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function timestamp(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) return false;
  const iso = value.replace(" ", "T") + ".000Z";
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) && date.toISOString() === iso;
}

function follows(prev: Key, row: Key) {
  return row.at < prev.at || (row.at === prev.at &&
    (row.meal < prev.meal || (row.meal === prev.meal && row.item < prev.item)));
}

// Inactive, identity-scoped reader; the caller must supply an exclusive UTC
// session. SQL formats the timestamp before it leaves that session. Cursors are local, not a snapshot or authentication.
export function createConfirmedDiaryRecentPagedPreview(port: Port, authenticatedUserId: number) {
  if (!id(authenticatedUserId)) throw new Error("confirmed diary preview requires an authenticated owner");
  const cursors = new WeakMap<Cursor, Key>();
  return {
    async read(cursor: Cursor | null = null): Promise<Result> {
      const key = cursor === null ? undefined : cursors.get(cursor);
      if (cursor !== null && key === undefined) return unavailable;
      const args = key ? [authenticatedUserId, key.at, key.at, key.meal, key.meal, key.item] : [authenticatedUserId];
      try {
        const result = await port.executeSelect(select + (key ? continuation : "") + order, args);
        if (!Array.isArray(result) || result.length !== 2) return unavailable;
        const [rows, fields] = result;
        if (!Array.isArray(rows) || rows.length > pageSize + 1 || !Array.isArray(fields) ||
            fields.length !== rowFields.length || !rowFields.every((name, n) => fields[n]?.name === name)) return unavailable;
        const seen = new Set<number>();
        const diaryItems: { id: number; name: string }[] = [];
        let previous = key;
        let boundary: Key | undefined;
        for (const row of rows) {
          if (!row || typeof row !== "object" || Array.isArray(row)) return unavailable;
          const {diaryItemId, mealId, canonicalName, foodName, foodCatalogId, occurredAt} = row;
          if (!id(diaryItemId) || !id(mealId) || !timestamp(occurredAt) || seen.has(diaryItemId) ||
              !(foodCatalogId === null || id(foodCatalogId)) || typeof canonicalName !== "string" ||
              typeof foodName !== "string" || !(canonicalName.trim() || foodName.trim())) return unavailable;
          const current = { at: occurredAt, meal: mealId, item: diaryItemId };
          if (previous && !follows(previous, current)) return unavailable;
          seen.add(diaryItemId);
          previous = current;
          if (diaryItems.length < pageSize) {
            diaryItems.push({ id: diaryItemId, name: canonicalName.trim() || foodName.trim() });
            boundary = current;
          }
        }
        if (rows.length <= pageSize || !boundary) return { kind: "complete", diaryItems, next: null };
        const next = Object.freeze({ diaryRecentPage: Symbol() });
        cursors.set(next, boundary);
        return { kind: "complete", diaryItems, next };
      } catch {
        return unavailable;
      }
    },
  };
}
