import { randomUUID } from "node:crypto";
import { createConnection, createPool, type ResultSetHeader } from "mysql2/promise";
import { describe, expect, it } from "vitest";
import { createRecentFoodsPreviewController } from "../../client/src/components/food-v2-preview/recentFoodsPreviewController";
import { createLeasedRecentCatalogPreviewReader } from "../../server/modules/foodIntelligenceV2/recentCatalogLeasedReader.preview";

describe.skipIf(process.env.FOOD_V2_RECENT_CATALOG_TIDB !== "1")("Recentes cross-layer disposable TiDB", () => {
  const database = "ci_foodv2_recent_contract";
  it("restarts the leased catalog after a separately committed usage update", async () => {
    if (process.env.CI !== "true" || process.env.GITHUB_ACTIONS !== "true") throw new Error("Requires isolated GitHub Actions runner");
    const settings = { host: "127.0.0.1", port: 4000, user: "root", database, timezone: "Z", dateStrings: true } as const;
    const writer = await createConnection(settings);
    const pool = createPool({ ...settings, connectionLimit: 1, waitForConnections: false });
    let holder: number | undefined;
    const committed: number[] = [];
    let fixtureCommitted = false;
    try {
      await writer.query("SET SESSION time_zone = '+00:00'");
      await writer.beginTransaction();
      const [created] = await writer.execute<ResultSetHeader>(
        "INSERT INTO users (openId, name) VALUES (?, ?)",
        ["ci-recent-refresh-" + randomUUID(), "Fixture Recentes Refresh"],
      );
      holder = created.insertId;
      for (let i = 0; i < 21; i++) {
        const title = "Fixture Refresh " + i;
        const [item] = await writer.execute<ResultSetHeader>(
          "INSERT INTO foods (name, normalized_name, calories_kcal_per_100g, protein_grams_per_100g, carbs_grams_per_100g, fat_grams_per_100g) VALUES (?, ?, 128, 3, 25, 1)",
          [title, title.toLowerCase()],
        );
        committed.push(item.insertId);
        await writer.execute(
          "INSERT INTO user_food_usage_stats (user_id, food_id, usage_count, last_used_at) VALUES (?, ?, 4, '2026-01-02 12:00:00')",
          [holder, item.insertId],
        );
      }
      await writer.commit();
      fixtureCommitted = true;
      const lease = await pool.getConnection();
      try {
        await lease.query("SET SESSION time_zone = '+00:00'");
      } finally {
        lease.release();
      }

      const controller = createRecentFoodsPreviewController();
      const reader = createLeasedRecentCatalogPreviewReader(pool, holder);
      const readIds = () => {
        const {state} = controller.read();
        if (state.kind !== "ready") throw new Error("Expected a ready catalog snapshot");
        return state.foods.map(({id}) => Number(id));
      };
      expect(await controller.activate("synthetic-reader", reader)).toBe(true);
      const capability = controller.captureScope();
      if (capability === null) throw new Error("Expected current scope");
      expect(readIds()).toEqual(committed.slice(0, 20));
      expect(controller.read().canLoadMore).toBe(true);
      expect(await controller.loadMore()).toBe(true);
      expect(readIds()).toEqual(committed);
      expect(controller.read().canLoadMore).toBe(false);

      await writer.beginTransaction();
      const moved = committed[20]!;
      const [change] = await writer.execute<ResultSetHeader>(
        "UPDATE user_food_usage_stats SET last_used_at = '2026-01-03 12:00:00' WHERE user_id = ? AND food_id = ?",
        [holder, moved],
      );
      expect(change.affectedRows).toBe(1);
      await writer.commit();

      const reordered = [moved, ...committed.slice(0, 20)];
      expect(await controller.afterConfirmedSave(capability)).toBe(true);
      expect(readIds()).toEqual(reordered.slice(0, 20));
      expect(controller.read().canLoadMore).toBe(true);
      expect(await controller.loadMore()).toBe(true);
      expect(readIds()).toEqual(reordered);
      expect(controller.read().canLoadMore).toBe(false);
    } finally {
      try {
        await writer.rollback();
        if (fixtureCommitted && holder !== undefined) {
          await writer.beginTransaction();
          await writer.execute("DELETE FROM user_food_usage_stats WHERE user_id = ?", [holder]);
          await writer.execute("DELETE FROM users WHERE id = ?", [holder]);
          for (const id of committed) await writer.execute("DELETE FROM foods WHERE id = ?", [id]);
          await writer.commit();
        }
      } finally {
        try { await pool.end(); } finally { await writer.end(); }
      }
    }
  });

});
