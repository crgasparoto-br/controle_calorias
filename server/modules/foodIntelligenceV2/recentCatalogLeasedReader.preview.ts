import { createRecentCatalogPreviewReader } from "./recentCatalogRead.preview";

type SessionLease = {
  execute(sql: string, parameters: (string | number)[]): Promise<unknown>;
  release(): void | Promise<void>;
};

type PreviewPool = {
  /** Checkout gives the reader exclusive use until release. */
  getConnection(): Promise<SessionLease>;
};

const readSessionZone = "SELECT @@session.time_zone AS zone";

function hasExplicitUtc(result: unknown): boolean {
  if (!Array.isArray(result) || result.length !== 2) return false;
  const [rows] = result;
  if (!Array.isArray(rows) || rows.length !== 1) return false;
  const row: unknown = rows[0];
  return typeof row === "object" && row !== null && Object.hasOwn(row, "zone") &&
    (row as { zone: unknown }).zone === "+00:00";
}

/**
 * Inactive composition: the host supplies the authenticated owner and a pool
 * preconfigured for UTC and date strings. Every page verifies its exclusive
 * session before using it. The reader still rejects non-string date values.
 * No session writes, fallback, or browser cursor serialization.
 */
export function createLeasedRecentCatalogPreviewReader(pool: PreviewPool, authenticatedUserId: number) {
  return createRecentCatalogPreviewReader({
    async executeSelect(sql, values) {
      const connection = await pool.getConnection();
      try {
        if (!hasExplicitUtc(await connection.execute(readSessionZone, []))) {
          throw new Error("recent catalog preview session requires explicit UTC");
        }
        return await connection.execute(sql, [...values]);
      } finally {
        await connection.release();
      }
    },
  }, authenticatedUserId);
}
