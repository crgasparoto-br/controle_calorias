import { randomUUID } from "node:crypto";
import { createConnection, type ResultSetHeader, type RowDataPacket } from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { describe, expect, it, vi } from "vitest";
import { getDb } from "../../db";
import { listGlobalRecentlyUsedFoods } from "../foods/service";
import { confirmedDiaryRecentSql, confirmedDiaryMysqlReader, readConfirmedDiaryRecentPreview as read } from "./confirmedDiaryRecent.preview";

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

  it("does not lose confirmed items by limiting meals before the join", async () => {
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
      const [owner] = await conn.execute<ResultSetHeader>(
        "INSERT INTO users (openId, name) VALUES (?, ?)", [`ci-diary-window-owner-${suffix}`, "Fixture"],
      );
      const [other] = await conn.execute<ResultSetHeader>(
        "INSERT INTO users (openId, name) VALUES (?, ?)", [`ci-diary-window-other-${suffix}`, "Fixture"],
      );
      const add = async (uid: number, status: "confirmed" | "draft", at: string, count: number) => {
        const [meal] = await conn.execute<ResultSetHeader>(
          "INSERT INTO meals (userId, status, mealLabel, occurredAt) VALUES (?, ?, 'Fixture', ?)",
          [uid, status, at],
        );
        const ids: number[] = [];
        for (let index = 0; index < count; index++) {
          const name = `Fixture window ${suffix} ${index}`;
          const [item] = await conn.execute<ResultSetHeader>(
            `INSERT INTO mealItems
               (mealId, foodName, canonicalName, portionText, quantity, unit, servings,
                estimatedGrams, calories, protein, carbs, fat)
             VALUES (?, ?, ?, '100 g', 100, 'g', 1, 100, 125, 4, 25, 1)`,
            [meal.insertId, name, name],
          );
          ids.push(item.insertId);
        }
        return { meal: meal.insertId, ids };
      };
      const at = "2026-01-03 10:00:00";
      const prev = await add(owner.insertId, "confirmed", at, 1);
      const newest = await add(owner.insertId, "confirmed", at, 3);
      await add(owner.insertId, "confirmed", "2026-01-04 10:00:00", 0);
      await add(owner.insertId, "confirmed", "2026-01-05 10:00:00", 0);
      await add(owner.insertId, "draft", "2026-01-06 10:00:00", 1);
      await add(other.insertId, "confirmed", "2026-01-07 10:00:00", 1);

      const order = " ORDER BY m.occurredAt DESC, m.id DESC, i.id DESC";
      const early = `SELECT i.id AS diaryItemId FROM
        (SELECT id, occurredAt FROM meals WHERE userId = ? AND status = 'confirmed'
         ORDER BY occurredAt DESC, id DESC LIMIT ?) AS m
        JOIN mealItems AS i ON i.mealId = m.id` + order + " LIMIT ?";
      const ids = async (query: string, parameters: (number | string)[]) => {
        const [rows] = await conn.execute<(RowDataPacket & { diaryItemId: number })[]>(query, parameters);
        return rows.map(({ diaryItemId }) => diaryItemId);
      };
      expect(await ids(early, [owner.insertId, 2, 2])).toEqual([]);
      const first = await ids(confirmedDiaryRecentSql + order + " LIMIT ?", [owner.insertId, 2]);
      expect(first).toEqual([newest.ids[2], newest.ids[1]]);
      const cursor = ` AND (m.occurredAt < ? OR (m.occurredAt = ? AND
        (m.id < ? OR (m.id = ? AND i.id < ?))))`;
      const second = await ids(confirmedDiaryRecentSql + cursor + order + " LIMIT ?",
        [owner.insertId, at, at, newest.meal, newest.meal, newest.ids[1]!, 2]);
      expect(second).toEqual([newest.ids[0], prev.ids[0]]);
    } finally {
      try { await conn.rollback(); } finally { await conn.end(); }
    }
  }, 30000);
});
