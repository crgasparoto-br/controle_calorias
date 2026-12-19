import { randomUUID } from "node:crypto";
import { eq, type SQL } from "drizzle-orm";
import { int, mysqlTable, varchar } from "drizzle-orm/mysql-core";
import { drizzle } from "drizzle-orm/mysql2";
import { createConnection, type Connection, type ResultSetHeader } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { getDb } from "../../db";
import { listGlobalRecentlyUsedFoods } from "../foods/service";
import { decodeRecentCatalogRows } from "./recentCatalogRows.preview";

vi.mock("../../db", () => ({
  createUserFood: vi.fn(),
  getDb: vi.fn(),
  listRecentFoods: vi.fn(),
  searchFoods: vi.fn(),
  updateUserFood: vi.fn(),
  upsertFavoriteFood: vi.fn(),
}));

const fixtureRows = mysqlTable("foods", {
  id: int("id").primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
});

describe.skipIf(process.env.FOOD_V2_RECENT_CATALOG_TIDB !== "1")(
  "Recentes: MySQL2/Drizzle against disposable TiDB",
  () => {
    let connection: Connection | undefined;
    let db: ReturnType<typeof drizzle>;
    let observed: unknown;
    let userWithUsage: number;
    let userWithoutUsage: number;
    let sourceId: number;
    const ids: number[] = [];
    const name = "Fixture Recentes";
    const database = "ci_foodv2_recent_contract";

    beforeAll(async () => {
      if (process.env.CI !== "true" || process.env.GITHUB_ACTIONS !== "true") {
        throw new Error("This test requires the isolated GitHub Actions runner");
      }
      connection = await createConnection({
        host: "127.0.0.1", port: 4000, user: "root", database,
        timezone: "Z", dateStrings: true,
      });
      db = drizzle(connection);
      await connection.beginTransaction();
      const suffix = randomUUID();
      const addUser = async (role: string) => {
        const [result] = await connection!.execute<ResultSetHeader>(
          "INSERT INTO users (openId, name) VALUES (?, ?)",
          [`ci-recent-${role}-${suffix}`, "Fixture Recentes"]
        );
        return result.insertId;
      };
      userWithUsage = await addUser("used");
      userWithoutUsage = await addUser("empty");
      const [source] = await connection.execute<ResultSetHeader>(
        "INSERT INTO food_sources (slug, name, version) VALUES (?, ?, ?)",
        ["ci-recent-source", "Fonte sintética", "fixture-v1"]
      );
      sourceId = source.insertId;
      for (let index = 0; index < 2; index++) {
        const [result] = await connection.execute<ResultSetHeader>(
          `INSERT INTO foods
            (name, normalized_name, calories_kcal_per_100g, protein_grams_per_100g,
             carbs_grams_per_100g, fat_grams_per_100g)
            VALUES (?, ?, 128, 3, 25, 1)`,
          [name, name.toLowerCase()]
        );
        ids.push(result.insertId);
        if (index === 0) {
          await connection.execute(
            `UPDATE foods SET source_id = ?, source_food_code = 'SYN-01',
                   brand_name = 'Marca sintética', category = 'Categoria sintética',
                   description = 'Descrição sintética', fiber_grams_per_100g = 2,
                   sugar_grams_per_100g = 5, sodium_mg_per_100g = 13,
                   nutrients_json = ?
             WHERE id = ?`,
            [sourceId, '{"iron_mg":0.1}', result.insertId]
          );
        } else {
          await connection.execute(
            "UPDATE foods SET owner_user_id = ? WHERE id = ?",
            [userWithUsage, result.insertId]
          );
        }
        await connection.execute(
          "INSERT INTO user_food_usage_stats (user_id, food_id, usage_count, last_used_at) VALUES (?, ?, 4, '2026-01-02 12:00:00')",
          [userWithUsage, result.insertId]
        );
      }
      await connection.execute(
        "INSERT INTO user_food_favorites (user_id, food_id) VALUES (?, ?)",
        [userWithUsage, ids[0]]
      );

      vi.mocked(getDb).mockResolvedValue({
        execute: async (query: SQL) => {
          observed = await db.execute(query);
          return observed;
        },
      } as never);
    });

    afterAll(async () => {
      if (!connection) return;
      try {
        await connection.rollback();
      } finally {
        await connection.end();
      }
    });

    it("accepts a genuinely empty raw SELECT envelope", async () => {
      expect(await listGlobalRecentlyUsedFoods(userWithoutUsage)).toEqual([]);
      expect(decodeRecentCatalogRows(observed)).toEqual({ kind: "complete", foods: [] });
    });

    it("projects the raw rows without shrinking the existing service DTO", async () => {
      const result = await listGlobalRecentlyUsedFoods(userWithUsage, { limit: 2 });
      expect(result).toHaveLength(2);
      expect(decodeRecentCatalogRows(observed)).toEqual({
        kind: "complete",
        foods: result.map(({ id, name }) => ({ id, name })),
      });
      const byId = new Map(result.map((row) => [row.id, row] as const));
      expect(byId.size).toBe(2);
      expect(byId.get(ids[0]!)).toStrictEqual({
        id: ids[0],
        scope: "global",
        ownerUserId: null,
        source: { id: sourceId, slug: "ci-recent-source", name: "Fonte sintética", version: "fixture-v1", foodCode: "SYN-01" },
        name: "Fixture Recentes",
        normalizedName: "fixture recentes",
        brandName: "Marca sintética",
        category: "Categoria sintética",
        description: "Descrição sintética",
        status: "active",
        mergedIntoFoodId: null,
        userSignals: { favorite: true, usageCount: 4, lastUsedAt: "2026-01-02 12:00:00" },
        nutrientsPer100g: {
          caloriesKcal: 128, proteinGrams: 3, carbsGrams: 25, fatGrams: 1,
          fiberGrams: 2, sugarGrams: 5, sodiumMg: 13, extra: { iron_mg: 0.1 },
        },
        portions: [],
      });
      expect(byId.get(ids[1]!)).toStrictEqual({
        id: ids[1],
        scope: "user",
        ownerUserId: userWithUsage,
        source: null,
        name: "Fixture Recentes",
        normalizedName: "fixture recentes",
        brandName: null,
        category: null,
        description: null,
        status: "active",
        mergedIntoFoodId: null,
        userSignals: { favorite: false, usageCount: 4, lastUsedAt: "2026-01-02 12:00:00" },
        nutrientsPer100g: {
          caloriesKcal: 128, proteinGrams: 3, carbsGrams: 25, fatGrams: 1,
          fiberGrams: null, sugarGrams: null, sodiumMg: null, extra: null,
        },
        portions: [],
      });
    });

    it("rejects a typed SELECT that returns a bare empty array", async () => {
      const typed = await db.select().from(fixtureRows).where(eq(fixtureRows.id, -1));
      expect(typed).toEqual([]);
      expect(decodeRecentCatalogRows(typed)).toEqual({ kind: "unavailable" });
    });

    it("rejects a typed SELECT that returns a bare populated array", async () => {
      const typed = await db.select().from(fixtureRows).where(eq(fixtureRows.id, ids[0]!));
      expect(typed).toEqual([{ id: ids[0], name }]);
      expect(decodeRecentCatalogRows(typed)).toEqual({ kind: "unavailable" });
    });

    it("preserves distinct tied IDs and asserts membership at the cutoff", async () => {
      const pair = await listGlobalRecentlyUsedFoods(userWithUsage, { limit: 2 });
      expect(pair).toHaveLength(2);
      expect(new Set(pair.map(({ id }) => id))).toEqual(new Set(ids));
      const first = await listGlobalRecentlyUsedFoods(userWithUsage, { limit: 1 });
      expect(first).toHaveLength(1);
      expect(ids).toContain(first[0]?.id);
    });
  }
);
