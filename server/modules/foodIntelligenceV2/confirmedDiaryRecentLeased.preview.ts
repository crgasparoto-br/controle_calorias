import { readExactMySqlScalar } from "../../_core/mysql2ScalarResult";
import { createConfirmedDiaryRecentPagedPreview } from "./confirmedDiaryRecentPaged.preview";

type Lease = {
  execute(sql: string, values: (string | number)[]): Promise<unknown>;
  release(): void | Promise<void>;
};

/** The caller supplies a pool with exclusive checkouts and UTC configured. */
export function createLeasedConfirmedDiaryRecentPreview(
  pool: { getConnection(): Promise<Lease> }, authenticatedUserId: number,
) {
  return createConfirmedDiaryRecentPagedPreview({
    async executeSelect(sql, values) {
      const conn = await pool.getConnection();
      try {
        if (readExactMySqlScalar(await conn.execute("SELECT @@session.time_zone AS zone", []), "zone") !== "+00:00") {
          throw new Error("confirmed diary preview requires an explicit UTC session");
        }
        return await conn.execute(sql, [...values]);
      } finally {
        await conn.release();
      }
    },
  }, authenticatedUserId);
}
