import { randomUUID } from "node:crypto";
import { createConnection, createPool, type ResultSetHeader, type RowDataPacket } from "mysql2/promise";
import { describe, expect, it, vi } from "vitest";
import { createLeasedConfirmedDiaryRecentPreview } from "./confirmedDiaryRecentLeased.preview";

describe.skipIf(process.env.FOOD_V2_RECENT_FAILED_SAVE_TIDB !== "1")(
  "Recentes: rejected manual meal persistence",
  () => {
    it("compares catalog use with the diary after an actual database rejection", async () => {
      if (process.env.CI !== "true" || process.env.GITHUB_ACTIONS !== "true") {
        throw new Error("The failed-save fixture requires an isolated GitHub-hosted runner");
      }
      vi.stubEnv("DATABASE_URL", "mysql://root@127.0.0.1:4000/ci_foodv2_recent_lifecycle");
      vi.stubEnv("TIDB_ENABLE_SSL", "false");
      const connection = await createConnection({
        host: "127.0.0.1", port: 4000, user: "root",
        database: "ci_foodv2_recent_lifecycle",
      });
      const previewPool = createPool({
        host: "127.0.0.1", port: 4000, user: "root", database: "ci_foodv2_recent_lifecycle",
        connectionLimit: 1, waitForConnections: false,
      });
      try {
        const lease = await previewPool.getConnection();
        try { await lease.query("SET SESSION time_zone = '+00:00'"); } finally { lease.release(); }
        // This named constraint exists only in the disposable fixture schema,
        // and rejects a valid manual input at the real meal INSERT.
        await connection.query(
          "ALTER TABLE meals ADD CONSTRAINT recent_fixture_meal_reject CHECK (mealLabel <> 'ci-recent-forced-rejection')"
        );
        const { createManualMeal } = await import("../meals/service");
        const { manualMealSchema } = await import("../meals/schemas");
        const { listRecentFoods } = await import("../../db");
        const { listGlobalRecentlyUsedFoods } = await import("../foods/service");
        const suffix = randomUUID();
        const [owner] = await connection.execute<ResultSetHeader>(
          "INSERT INTO users (openId, name) VALUES (?, ?)",
          [`ci-recent-reject-${suffix}`, "Usuário sintético"]
        );
        const userId = owner.insertId;
        const diaryPreview = createLeasedConfirmedDiaryRecentPreview(previewPool, userId);
        const addFood = async (label: string) => {
          const name = `Fixture ${label} ${suffix}`;
          const [row] = await connection.execute<ResultSetHeader>(
            `INSERT INTO foods
                (name, normalized_name, calories_kcal_per_100g, protein_grams_per_100g,
                 carbs_grams_per_100g, fat_grams_per_100g)
             VALUES (?, ?, 125, 4, 25, 1)`,
            [name, name.toLowerCase()]
          );
          const [legacy] = await connection.execute<ResultSetHeader>(
            `INSERT INTO foodCatalog
                (slug, name, aliases, foodType, dataSource, servingLabel, servingUnit,
                 gramsPerServing, calories, protein, carbs, fat)
             VALUES (?, ?, '[]', 'generic', 'synthetic', '100 g', 'g', 100, 125, 4, 25, 1)`,
            [`${label}-${suffix}`, name]
          );
          return { id: row.insertId, legacyId: legacy.insertId, name };
        };
        const rejected = await addFood("rejeitado");
        const saved = await addFood("controle");
        const input = (food: typeof rejected, mealLabel: string) => manualMealSchema.parse({
          mealLabel, occurredAt: "2026-01-03T10:00:00Z",
          items: [{
            foodId: food.id, foodCatalogId: food.legacyId, canonicalName: food.name, foodName: food.name,
            portionText: "100 g", quantity: 100, unit: "g", servings: 1, estimatedGrams: 100,
            calories: 125, protein: 4, carbs: 25, fat: 1, confidence: 1, source: "catalog",
          }],
        });
        const diaryRows = async () => {
          const [rows] = await connection.execute<RowDataPacket[]>(
            "SELECT id FROM meals WHERE userId = ? ORDER BY id", [userId]
          );
          return rows.map(row => row.id);
        };
        const usage = async () => (await listGlobalRecentlyUsedFoods(userId))
          .map(({ id, userSignals }) => [id, userSignals.usageCount])
          .sort((a, b) => Number(a[0]) - Number(b[0]));

        expect(await diaryRows()).toEqual([]);
        expect(await listRecentFoods(userId)).toEqual([]);
        expect(await usage()).toEqual([]);
        let databaseError: unknown;
        try {
          await createManualMeal(userId, input(rejected, "ci-recent-forced-rejection"));
        } catch (error) {
          databaseError = error;
        }
        const cause = databaseError instanceof Error ? databaseError.cause : undefined;
        expect(cause instanceof Error ? cause.message : String(databaseError))
          .toMatch(/recent_fixture_meal_reject/i);
        expect(await diaryRows()).toEqual([]);
        expect(await listRecentFoods(userId)).toEqual([]);
        expect(await usage()).toEqual([[rejected.id, 1]]);
        expect(await diaryPreview.read()).toEqual({ kind: "complete", diaryItems: [], next: null });

        const control = await createManualMeal(userId, input(saved, "Controle de sucesso"));
        expect(await diaryRows()).toEqual([control.id]);
        expect((await listRecentFoods(userId)).map(({ name }) => name)).toEqual([saved.name]);
        expect(await usage()).toEqual([[rejected.id, 1], [saved.id, 1]]);
        const refreshed = await diaryPreview.read();
        expect(refreshed.kind).toBe("complete");
        if (refreshed.kind !== "complete") throw new Error("Expected a confirmed diary page");
        expect(refreshed.diaryItems.map(({ name }) => name)).toEqual([saved.name]);
        expect(refreshed.next).toBeNull();
      } finally {
        try { await previewPool.end(); }
        finally { try { await connection.end(); } finally { vi.unstubAllEnvs(); } }
      }
    }, 30_000);
  }
);
