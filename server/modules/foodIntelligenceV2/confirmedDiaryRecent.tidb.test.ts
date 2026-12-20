import { randomUUID } from "node:crypto";
import { createConnection, type ResultSetHeader, type RowDataPacket } from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { describe, expect, it, vi } from "vitest";
import { getDb } from "../../db";
import { listGlobalRecentlyUsedFoods } from "../foods/service";
import { createLeasedConfirmedDiaryRecentPreview } from "./confirmedDiaryRecentLeased.preview";
import { createConfirmedDiaryShortcutsPreview } from "./confirmedDiaryRecent.shortcuts.preview";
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
      // Use a constant page size in this fixture; the pinned prepared-statement driver rejected LIMIT ?.
      // Preserve the required number of CI fixtures and its exact-count assertion.
      {
        const suffix = randomUUID();
        const [owner] = await conn.execute<ResultSetHeader>(
          "INSERT INTO users (openId, name) VALUES (?, ?)", [`ci-diary-window-owner-${suffix}`, "Fixture"],
        );
        const [other] = await conn.execute<ResultSetHeader>(
          "INSERT INTO users (openId, name) VALUES (?, ?)", [`ci-diary-window-other-${suffix}`, "Fixture"],
        );
        const addMeal = async (uid: number, status: "confirmed" | "draft", at: string) => {
          const [meal] = await conn.execute<ResultSetHeader>(
            "INSERT INTO meals (userId, status, mealLabel, occurredAt) VALUES (?, ?, 'Fixture', ?)",
            [uid, status, at],
          );
          return meal.insertId;
        };
        const addItem = async (mealId: number, label: string) => {
          const name = `Fixture window ${suffix} ${label}`;
          const [item] = await conn.execute<ResultSetHeader>(
            `INSERT INTO mealItems
               (mealId, foodName, canonicalName, portionText, quantity, unit, servings,
                estimatedGrams, calories, protein, carbs, fat)
             VALUES (?, ?, ?, '100 g', 100, 'g', 1, 100, 125, 4, 25, 1)`,
            [mealId, name, name],
          );
          return item.insertId;
        };
        const at = "2026-01-03 10:00:00";
        const draftMeal = await addMeal(owner.insertId, "draft", at);
        const foreignMeal = await addMeal(other.insertId, "confirmed", at);
        const prevMeal = await addMeal(owner.insertId, "confirmed", at);
        const newest = await addMeal(owner.insertId, "confirmed", at);
        const olderAt = "2026-01-02 10:00:00";
        const older = await addItem(await addMeal(owner.insertId, "confirmed", olderAt), "older");
        await addMeal(owner.insertId, "confirmed", "2026-01-04 10:00:00");
        await addMeal(owner.insertId, "confirmed", "2026-01-05 10:00:00");
        const firstInNewest = await addItem(newest, "first on newest meal");
        const secondInNewest = await addItem(newest, "second on newest meal");
        const thirdInNewest = await addItem(newest, "third on newest meal");
        const prev = await addItem(prevMeal, "late insert on previous meal");
        // These both qualify for the equal-timestamp OR branch of the cursor
        // but must be excluded by the outer titular/status filters.
        await addItem(draftMeal, "draft at cursor boundary");
        await addItem(foreignMeal, "other titular at cursor boundary");
        expect([draftMeal, foreignMeal, prevMeal].every(id => id < newest)).toBe(true);
        expect(prev).toBeGreaterThan(thirdInNewest);

        const order = " ORDER BY m.occurredAt DESC, m.id DESC, i.id DESC";
        const early = `SELECT i.id AS diaryItemId FROM
          (SELECT id, occurredAt FROM meals WHERE userId = ? AND status = 'confirmed'
           ORDER BY occurredAt DESC, id DESC LIMIT 2) AS m
          JOIN mealItems AS i ON i.mealId = m.id` + order + " LIMIT 2";
        const ids = async (query: string, parameters: (number | string)[]) => {
          const [rows] = await conn.execute<(RowDataPacket & { diaryItemId: number })[]>(query, parameters);
          return rows.map(({ diaryItemId }) => diaryItemId);
        };
        expect(await ids(early, [owner.insertId])).toEqual([]);
        const first = await ids(confirmedDiaryRecentSql + order + " LIMIT 2", [owner.insertId]);
        expect(first).toEqual([thirdInNewest, secondInNewest]);
        const cursor = ` AND (m.occurredAt < ? OR (m.occurredAt = ? AND
          (m.id < ? OR (m.id = ? AND i.id < ?))))`;
        const second = await ids(confirmedDiaryRecentSql + cursor + order + " LIMIT 2",
          [owner.insertId, at, at, newest, newest, secondInNewest]);
        expect(second).toEqual([firstInNewest, prev]);
        const third = await ids(confirmedDiaryRecentSql + cursor + order + " LIMIT 2",
          [owner.insertId, at, at, prevMeal, prevMeal, prev]);
        expect(third).toEqual([older]);

        // Exercise the bounded reader itself, not only the equivalent SQL above.
        const extraMeal = await addMeal(owner.insertId, "confirmed", "2026-01-01 10:00:00");
        const extraItems: number[] = [];
        for (let index = 0; index < 16; index++) {
          extraItems.push(await addItem(extraMeal, "older paged item " + index));
        }
        // The current fixture transaction owns conn exclusively. Releasing
        // the logical lease does not commit or share the fixture transaction.
        let releaseCount = 0;
        const transactionPool = {
          async getConnection() {
            return {
              execute: (query: string, params: (string | number)[]) => conn.execute(query, params),
              release: () => { releaseCount++; },
            };
          },
        };
        const paged = createLeasedConfirmedDiaryRecentPreview(transactionPool, owner.insertId);
        const expected = [thirdInNewest, secondInNewest, firstInNewest, prev, older, ...extraItems.reverse()];
        const firstPage = await paged.read();
        if (firstPage.kind !== "complete" || !firstPage.next) throw new Error("Expected confirmed diary continuation");
        expect(firstPage.diaryItems.map(({ id }) => id)).toEqual(expected.slice(0, 20));
        const differentOwner = createLeasedConfirmedDiaryRecentPreview(transactionPool, other.insertId);
        expect(await differentOwner.read(firstPage.next)).toEqual({ kind: "unavailable" });
        expect(releaseCount).toBe(1);
        const secondPage = await paged.read(firstPage.next);
        if (secondPage.kind !== "complete") throw new Error("Expected final confirmed diary page");
        expect(secondPage.diaryItems.map(({ id }) => id)).toEqual(expected.slice(20));
        expect(secondPage.next).toBeNull();
        expect(releaseCount).toBe(2);

        const shortcutOwner = await addUser("shortcut-window");
        const shortcutOlder = await addMeal(shortcutOwner, "confirmed", "2026-01-02 10:00:00");
        const traditional = await addItem(shortcutOlder, "Refrigerante tradicional");
        const zero = await addItem(shortcutOlder, "Refrigerante zero");
        const apple = await addItem(shortcutOlder, "Maçã");
        const shortcutNew = await addMeal(shortcutOwner, "confirmed", "2026-01-03 10:00:00");
        let latest = 0;
        for (let index = 0; index < 20; index++) latest = await addItem(shortcutNew, "Iogurte");
        const projected = createConfirmedDiaryShortcutsPreview(
          createLeasedConfirmedDiaryRecentPreview(transactionPool, shortcutOwner),
        );
        expect(await projected.read()).toEqual({
          kind: "exhausted",
          shortcuts: [
            { diaryItemId: latest, query: `Fixture window ${suffix} Iogurte` },
            { diaryItemId: apple, query: `Fixture window ${suffix} Maçã` },
            { diaryItemId: zero, query: `Fixture window ${suffix} Refrigerante zero` },
            { diaryItemId: traditional, query: `Fixture window ${suffix} Refrigerante tradicional` },
          ],
        });
        expect(releaseCount).toBe(4);
      }
    } finally {
      vi.mocked(getDb).mockReset();
      try { await conn.rollback(); } finally { await conn.end(); }
    }
  }, 30000);
});
