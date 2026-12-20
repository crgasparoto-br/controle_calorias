import { readExactMySqlScalar } from "../../_core/mysql2ScalarResult";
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
        if (readExactMySqlScalar(await connection.execute(readSessionZone, []), "zone") !== "+00:00") {
          throw new Error("recent catalog preview session requires explicit UTC");
        }
        return await connection.execute(sql, [...values]);
      } finally {
        await connection.release();
      }
    },
  }, authenticatedUserId);
}
