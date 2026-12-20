function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Decode exactly one named scalar from a MySQL2 promise SELECT result.
 * Result headers, malformed metadata and ambiguous projections yield undefined.
 */
export function readExactMySqlScalar(result: unknown, column: string): unknown {
  if (!Array.isArray(result) || result.length !== 2) return undefined;
  const [rows, fields] = result;
  if (!Array.isArray(rows) || rows.length !== 1 ||
      !Array.isArray(fields) || fields.length !== 1) return undefined;
  const row: unknown = rows[0];
  const field: unknown = fields[0];
  if (!isRecord(field) || !Object.hasOwn(field, "name") || field.name !== column ||
      !isRecord(row) || Object.keys(row).length !== 1 || !Object.hasOwn(row, column)) {
    return undefined;
  }
  return row[column];
}
