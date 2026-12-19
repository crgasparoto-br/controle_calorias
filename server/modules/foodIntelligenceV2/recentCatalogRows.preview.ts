export type RecentCatalogRow = Readonly<{ id: number; name: string }>;

export type RecentCatalogRows =
  | Readonly<{ kind: "complete"; foods: readonly RecentCatalogRow[] }>
  | Readonly<{ kind: "unavailable" }>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Inactive contract for a future SELECT projecting id and name through MySQL2.
 * Only a valid row-bearing envelope can report a completed (possibly empty)
 * read. This decoder neither chooses a caller's scope nor proves cache freshness.
 */
export function decodeRecentCatalogRows(value: unknown): RecentCatalogRows {
  if (!Array.isArray(value) || value.length !== 2) return { kind: "unavailable" };
  const [rows, fields] = value;
  if (!Array.isArray(rows) || !Array.isArray(fields)) return { kind: "unavailable" };

  const names = fields.map(field => (isRecord(field) ? field.name : undefined));
  if (names.some(name => typeof name !== "string") ||
      names.filter(name => name === "id").length !== 1 ||
      names.filter(name => name === "name").length !== 1) {
    return { kind: "unavailable" };
  }

  const rowsById = new Map<number, RecentCatalogRow>();
  for (const row of rows) {
    if (!isRecord(row) || typeof row.id !== "number" ||
        !Number.isSafeInteger(row.id) || row.id <= 0 ||
        typeof row.name !== "string" || row.name.trim().length === 0 || rowsById.has(row.id)) {
      return { kind: "unavailable" };
    }
    rowsById.set(row.id, { id: row.id, name: row.name });
  }
  return { kind: "complete", foods: Array.from(rowsById.values()) };
}
