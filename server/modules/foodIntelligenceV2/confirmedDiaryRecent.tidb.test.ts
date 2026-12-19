import { randomUUID } from "node:crypto";
import { createConnection, type ResultSetHeader } from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { describe, expect, it, vi } from "vitest";
import { getDb } from "../../db";
import { listGlobalRecentlyUsedFoods } from "../foods/service";
import { confirmedDiaryMysqlReader, readConfirmedDiaryRecentPreview as read } from "./confirmedDiaryRecent.preview";

vi.mock("../../db", () => ({
  createUserFood: vi.fn(),
  getDb: vi.fn(),
  listRecentFoods: vi.fn(),
  searchFoods: vi.fn(),
  updateUserFood: vi.fn(),
  upsertFavoriteFood: vi.fn(),
}));

describe.skipIf(process.env.FOOD_V2_CONFIRMED_DIARY_TIDB !== "1")("Confirmed diary read against disposable TiDB", () => {
  it("keeps confirmed empty and read failure distinct while the same user's catalog has usage", async () => {
    if (process.env.CI !== "true" || process.env.GITHUB_ACTIONS !== "true") {
      throw new Error("This fixture requires the isolated GitHub Actions runner");
    }
    const conn = await createConnection({
      host: "127.0.0.1", port: 4000, user: "root", database: "ci_foodv2_recent_lifecycle",
      timezone: "Z", dateStrings: false,
    });
    try {
      await conn.query("SET time_zone = '+00:00'");
      await conn.beginTransaction();
      const suffix = randomUUID();
      async function addUser(label: string) {
        const [row] = await conn.execute<ResultSetHeader>(
          "INSERT INTO users (openId, name) VALUES (?, ?)", [`ci-diary-${label}-${suffix}`, "Fixture"]
        );
        return row.insertId;
      }
      const owner = await addUser("owner");
      const other = await addUser("other");
      const draftOnly = await addUser("draft");
      async function addItem(user: number, status: "draft" | "confirmed", label: string, stamp: string) {
        const [meal] = await conn.execute<ResultSetHeader>(
          "INSERT INTO meals (userId, status, mealLabel, occurredAt) VALUES (?, ?, ?, ?)", [user, status, label, stamp]
        );
        const [item] = await conn.execute<ResultSetHeader>(
          `INSERT INTO mealItems
             (mealId, foodName, canonicalName, portionText, quantity, unit, servings,
              estimatedGrams, calories, protein, carbs, fat)
             VALUES (?, ?, ?, '100 g', 100, 'g', 1, 100, 125, 4, 25, 1)`,
          [meal.insertId, label, label]
        );
        return item.insertId;
      }
      const kept = await addItem(owner, "confirmed", "Fixture confirmed", "2026-01-03 10:00:00");
      await addItem(owner, "draft", "Fixture draft", "2026-01-03 12:00:00");
      await addItem(other, "confirmed", "Fixture other", "2026-01-03 14:00:00");
      await addItem(draftOnly, "draft", "Fixture draft-only", "2026-01-03 16:00:00");
      const reader = confirmedDiaryMysqlReader((sql, params) => conn.execute(sql, params));
      expect(await read(owner, reader)).toEqual({ kind: "complete", rows: [{
        diaryItemId: kept, canonicalName: "Fixture confirmed", foodName: "Fixture confirmed",
        foodCatalogId: null, occurredAt: new Date("2026-01-03T10:00:00Z"),
      }] });
      const catalogName = `Fixture Catalog-only ${suffix}`;
      const [catalogItem] = await conn.execute<ResultSetHeader>(
        `INSERT INTO foods
          (name, normalized_name, calories_kcal_per_100g, protein_grams_per_100g,
           carbs_grams_per_100g, fat_grams_per_100g)
          VALUES (?, ?, 125, 4, 25, 1)`,
        [catalogName, catalogName.toLowerCase()]
      );
      await conn.execute(
        "INSERT INTO user_food_usage_stats (user_id, food_id, usage_count, last_used_at) VALUES (?, ?, 1, ?)",
        [draftOnly, catalogItem.insertId, "2026-01-03 11:00:00"]
      );
      // Reuse the transaction so the real service reads the same fixture.
      vi.mocked(getDb).mockResolvedValue(drizzle(conn) as never);
      const catalog = async () => (await listGlobalRecentlyUsedFoods(draftOnly))
        .map(({ id, name, userSignals }) => [id, name, userSignals.usageCount]);
      const expectedCatalog = [[catalogItem.insertId, catalogName, 1]];
      expect(await catalog()).toEqual(expectedCatalog);
      expect(await read(draftOnly, reader)).toEqual({ kind: "complete", rows: [] });
      expect(await catalog()).toEqual(expectedCatalog);
      const failed = confirmedDiaryMysqlReader(() => conn.execute(
        "SELECT id FROM ci_confirmed_diary_intentionally_missing_fixture"
      ));
      expect(await read(draftOnly, failed)).toEqual({ kind: "unavailable" });
      expect(await read(draftOnly, null)).toEqual({ kind: "unavailable" });
      expect(await catalog()).toEqual(expectedCatalog);
    } finally {
      vi.mocked(getDb).mockReset();
      try { await conn.rollback(); } finally { await conn.end(); }
    }
  }, 30000);
});
