import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/mysql2";
import { createConnection, type ResultSetHeader, type RowDataPacket } from "mysql2/promise";
import { describe, expect, it, vi } from "vitest";

import { getDb } from "../../db";
import { createDrizzleFoodCatalogRepository } from "../../repositories/foodCatalogRepository";
import { createDrizzleMealsRepository } from "../../repositories/mealsRepository";
import { createFoodsService } from "../foods/catalog";
import { listGlobalRecentlyUsedFoods } from "../foods/service";
import { enrichMealItemsWithNutritionSnapshots } from "../meals/nutritionSnapshot";

vi.mock("../../db", () => ({
  createUserFood: vi.fn(),
  getDb: vi.fn(),
  listRecentFoods: vi.fn(),
  searchFoods: vi.fn(),
  updateUserFood: vi.fn(),
  upsertFavoriteFood: vi.fn(),
}));

describe.skipIf(process.env.FOOD_V2_RECENT_LIFECYCLE_TIDB !== "1")(
  "Recentes: diary occurrence and catalog usage are separate persistent signals",
  () => {
    it("contrasts backdated save and deletion of the only contributing meal", async () => {
      if (process.env.CI !== "true" || process.env.GITHUB_ACTIONS !== "true") {
        throw new Error("This test requires an isolated GitHub-hosted runner");
      }
      const connection = await createConnection({
        host: "127.0.0.1", port: 4000, user: "root",
        database: "ci_foodv2_recent_lifecycle", timezone: "Z", dateStrings: true,
      });
      try {
        await connection.query("SET SESSION time_zone = '+00:00'");
        const db = drizzle(connection);
        vi.mocked(getDb).mockResolvedValue(db as never);
        const providers = {
          getDb: async () => db,
          onWarning: (_scope: string, error: unknown): never => { throw error; },
        };
        const diary = createDrizzleMealsRepository(providers);
        const legacy = createFoodsService({
          ...providers,
          foodCatalogRepository: createDrizzleFoodCatalogRepository(providers),
          findMealItemsWithDates: userId => diary.findItemsWithMealDates(userId),
          getUserMealsMemory: () => { throw new Error("Persistent fixture cannot use memory"); },
        });
        const suffix = randomUUID();
        const addUser = async (role: string) => {
          const [insert] = await connection.execute<ResultSetHeader>(
            "INSERT INTO users (openId, name) VALUES (?, ?)",
            [`ci-r-${role}-${suffix}`, "Usuário sintético"]
          );
          return insert.insertId;
        };
        const user = await addUser("owner");
        const other = await addUser("other");
        const addFood = async (fixture: string) => {
          const [catalog] = await connection.execute<ResultSetHeader>(
            `INSERT INTO foods
                (name, normalized_name, calories_kcal_per_100g, protein_grams_per_100g,
                 carbs_grams_per_100g, fat_grams_per_100g)
              VALUES (?, ?, 125, 4, 25, 1)`,
            [fixture, fixture.toLowerCase()]
          );
          const [prior] = await connection.execute<ResultSetHeader>(
            `INSERT INTO foodCatalog
                (slug, name, aliases, foodType, dataSource, servingLabel, servingUnit,
                 gramsPerServing, calories, protein, carbs, fat)
              VALUES (?, ?, '[]', 'generic', 'synthetic', '100 g', 'g', 100, 125, 4, 25, 1)`,
            [`${fixture.endsWith("A") ? "a" : "b"}-${suffix}`, fixture]
          );
          return { name: fixture, foodId: catalog.insertId, legacyId: prior.insertId };
        };
        const a = await addFood("Fixture relógio A");
        const b = await addFood("Fixture relógio B");
        const setClock = async (hour: "09" | "10" | "11") => {
          const utc = `2026-01-03 ${hour}:00:00`;
          const epoch = Date.parse(utc.replace(" ", "T") + "Z") / 1000;
          await connection.query(`SET SESSION timestamp = ${epoch}`);
          const [rows] = await connection.query<RowDataPacket[]>("SELECT CURRENT_TIMESTAMP AS at");
          expect(rows[0]?.at).toBe(utc);
        };
        const save = async (userId: number, food: typeof a, occurredAt: number) => {
          const items = await enrichMealItemsWithNutritionSnapshots(userId, [{
            foodId: food.foodId, foodCatalogId: food.legacyId,
            canonicalName: food.name, foodName: food.name, portionText: "100 g",
            quantity: 100, unit: "g", servings: 1, estimatedGrams: 100,
            calories: 125, protein: 4, carbs: 25, fat: 1, confidence: 1, source: "catalog",
          }]);
          return diary.persistMeal({
            meal: { userId, source: "web", mealLabel: "Fixture", sourceText: "Sintético", confidence: 1, occurredAt },
            media: [], items, resolvedCatalogIds: new Map(),
          });
        };

        await setClock("09");
        const newer = await save(user, b, Date.UTC(2026, 0, 2, 10));
        await setClock("10");
        const backdated = await save(user, a, Date.UTC(2026, 0, 1, 10));
        await setClock("11");
        const control = await save(other, a, Date.UTC(2026, 0, 2, 11));
        expect(new Set([newer, backdated, control]).size).toBe(3);
        expect([newer, backdated, control].every(id => id > 0)).toBe(true);

        const original = await listGlobalRecentlyUsedFoods(user);
        expect(original.map(({ id, userSignals }) => [id, userSignals.lastUsedAt])).toEqual([
          [a.foodId, "2026-01-03 10:00:00"], [b.foodId, "2026-01-03 09:00:00"],
        ]);
        expect((await legacy.listRecentFoods(user)).map(({ name }) => name)).toEqual([b.name, a.name]);

        await diary.deleteMeal(user, backdated);
        expect((await diary.findItemsWithMealDates(user)).map(({ foodName }) => foodName)).toEqual([b.name]);
        expect((await legacy.listRecentFoods(user)).map(({ name }) => name)).toEqual([b.name]);
        expect(await listGlobalRecentlyUsedFoods(user)).toEqual(original);
        expect((await legacy.listRecentFoods(other)).map(({ name }) => name)).toEqual([a.name]);
        expect((await listGlobalRecentlyUsedFoods(other)).map(({ id }) => id)).toEqual([a.foodId]);
      } finally {
        vi.mocked(getDb).mockReset();
        await connection.end();
      }
    });
  }
);
