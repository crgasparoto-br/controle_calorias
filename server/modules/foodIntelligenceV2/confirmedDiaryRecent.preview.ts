export const confirmedDiaryScopeSql = `FROM mealItems AS i
JOIN meals AS m ON i.mealId = m.id
WHERE m.userId = ? AND m.status = 'confirmed'`;

/**
 * Inactive read contract. The caller supplies an authenticated user identity
 * and a database reader, not a cache or a catalog fallback.
 */
export const confirmedDiaryRecentSql = `
SELECT i.id AS diaryItemId, i.canonicalName, i.foodName, i.foodCatalogId, m.occurredAt
${confirmedDiaryScopeSql}`;

type DiaryRow = Readonly<{ diaryItemId: number; canonicalName: string; foodName: string;
  foodCatalogId: number | null; occurredAt: Date }>;
type DiaryRead = Readonly<{ kind: "complete"; rows: readonly DiaryRow[] }>
  | Readonly<{ kind: "unavailable" }>;
type ReadRows = (sql: string, parameters: readonly [number]) => Promise<unknown>;

function positiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export async function readConfirmedDiaryRecentPreview(
  userId: number, readRows: ReadRows | null,
): Promise<DiaryRead> {
  if (!positiveInt(userId) || !readRows) return { kind: "unavailable" };
  try {
    const result = await readRows(confirmedDiaryRecentSql, [userId]);
    if (!Array.isArray(result)) return { kind: "unavailable" };
    const rows: DiaryRow[] = [];
    const seen = new Set<number>();
    for (const value of result) {
      if (!value || typeof value !== "object" || Array.isArray(value)) return { kind: "unavailable" };
      const { diaryItemId, canonicalName, foodName, foodCatalogId, occurredAt } = value;
      if (!positiveInt(diaryItemId) || seen.has(diaryItemId) ||
          typeof canonicalName !== "string" || typeof foodName !== "string" ||
          !(canonicalName.trim() || foodName.trim()) ||
          !(foodCatalogId === null || positiveInt(foodCatalogId)) ||
          !(occurredAt instanceof Date) || !Number.isFinite(occurredAt.getTime())) {
        return { kind: "unavailable" };
      }
      seen.add(diaryItemId);
      rows.push({ diaryItemId, canonicalName, foodName, foodCatalogId,
        occurredAt: new Date(occurredAt.getTime()) });
    }
    return { kind: "complete", rows };
  } catch {
    return { kind: "unavailable" };
  }
}

/** Use only the row-bearing MySQL2 execute response for the exact SELECT. */
export function confirmedDiaryMysqlReader(
  execute: (sql: string, parameters: [number]) => Promise<unknown>,
): ReadRows {
  return async (sql, [userId]) => {
    const result = await execute(sql, [userId]);
    if (!Array.isArray(result) || result.length !== 2) return null;
    const [rows, fields] = result;
    const expected = ["diaryItemId", "canonicalName", "foodName", "foodCatalogId", "occurredAt"];
    if (!Array.isArray(rows) || !Array.isArray(fields) || fields.length !== expected.length ||
        !expected.every((name, index) => fields[index]?.name === name)) return null;
    return rows;
  };
}
