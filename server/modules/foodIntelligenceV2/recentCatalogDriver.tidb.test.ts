import { randomUUID } from "node:crypto";
import { eq, type SQL } from "drizzle-orm";
import { int, mysqlTable, varchar } from "drizzle-orm/mysql-core";
import { drizzle } from "drizzle-orm/mysql2";
import { createConnection, createPool, type Connection, type ResultSetHeader, type RowDataPacket } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createRecentFoodsPreviewController } from "../../../client/src/components/food-v2-preview/recentFoodsPreviewController";
import { getDb } from "../../db";
import { listGlobalRecentlyUsedFoods } from "../foods/service";
import { createLeasedRecentCatalogPreviewReader } from "./recentCatalogLeasedReader.preview";
import { createRecentCatalogPreviewReader } from "./recentCatalogRead.preview";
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
      await connection.query("SET SESSION time_zone = '+00:00'");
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

      // Extend the existing mandatory driver case; the workflow still rejects
      // fewer than five executed cases, and the preceding legacy checks remain.
      const cx = connection!;
      const [session] = await cx.query<RowDataPacket[]>("SELECT @@session.time_zone AS zone");
      expect(session[0]?.zone).toBe("+00:00");
      const eligible = [...ids];
      for (let index = 0; index < 20; index++) {
        const hiddenFromCaller = index === 19;
        const [food] = await cx.execute<ResultSetHeader>(
          `INSERT INTO foods
             (name, normalized_name, owner_user_id,
              calories_kcal_per_100g, protein_grams_per_100g,
              carbs_grams_per_100g, fat_grams_per_100g)
           VALUES (?, ?, ?, 128, 3, 25, 1)`,
          [name, name.toLowerCase(), hiddenFromCaller ? userWithoutUsage : null],
        );
        await cx.execute(
          `INSERT INTO user_food_usage_stats (user_id, food_id, usage_count, last_used_at)
           VALUES (?, ?, 4, '2026-01-02 12:00:00')`,
          [userWithUsage, food.insertId],
        );
        if (!hiddenFromCaller) eligible.push(food.insertId);
      }
      const port = { executeSelect: (query: string, params: readonly (number|string)[]) =>
        cx.execute(query, [...params]) };
      const reader = createRecentCatalogPreviewReader(port, userWithUsage);
      const pageOne = await reader.read();
      if (pageOne.kind !== "complete" || !pageOne.next) {
        throw new Error("Expected a bounded first page and a continuation from the actual driver");
      }
      expect(pageOne.foods.map(row => row.id)).toEqual(eligible.slice(0,20));
      const other = createRecentCatalogPreviewReader(port, userWithoutUsage);
      expect(await other.read(pageOne.next)).toEqual({kind:"unavailable"});
      expect(await other.read()).toEqual({kind:"complete",foods:[],next:null});
      const pageTwo = await reader.read(pageOne.next);
      expect(pageTwo).toEqual({kind:"complete",foods:[{id:eligible[20],name}],next:null});

      // Separate, genuine one-connection pool with no queue: any leaked lease
      // causes the next checkout to fail. The transaction fixture above stays private.
      const pool = createPool({
        host: "127.0.0.1", port: 4000, user: "root", database,
        timezone: "Z", dateStrings: true, connectionLimit: 1, waitForConnections: false,
      });
      try {
        async function fixtureZone(zone: "+00:00" | "-03:00") {
          const lease = await pool.getConnection();
          try {
            if (zone === "+00:00") await lease.query("SET SESSION time_zone = '+00:00'");
            else await lease.query("SET SESSION time_zone = '-03:00'");
          } finally {
            lease.release();
          }
        }
        const operations: Array<"zone" | "catalog"> = [];
        let injectUtcMetadata: (() => unknown) | undefined;
        const leased = createLeasedRecentCatalogPreviewReader({
          async getConnection() {
            const lease = await pool.getConnection();
            return {
              async execute(sql, params) {
                const isZone = sql === "SELECT @@session.time_zone AS zone";
                operations.push(isZone ? "zone" : "catalog");
                const [rows, fields] = await lease.execute(sql, params);
                return [rows, isZone && injectUtcMetadata ? injectUtcMetadata() : fields];
              },
              release() { lease.release(); },
            };
          },
        }, userWithoutUsage);

        await fixtureZone("+00:00");
        expect(await leased.read()).toEqual({kind:"complete",foods:[],next:null});
        expect(operations.splice(0)).toEqual(["zone", "catalog"]);

        await fixtureZone("-03:00");
        expect(await leased.read()).toEqual({kind:"unavailable"});
        expect(operations.splice(0)).toEqual(["zone"]);

        await fixtureZone("+00:00");
        expect(await leased.read()).toEqual({kind:"complete",foods:[],next:null});
        expect(operations.splice(0)).toEqual(["zone", "catalog"]);

        // Keep the actual UTC row; inject only malformed metadata. None of
        // these responses may authorize the catalog SELECT on the lease.
        for (const invalid of [null, [], [null], [{name:"wrong"}],
          [{name:"zone"}, {name:"zone"}]]) {
          injectUtcMetadata = () => invalid;
          expect(await leased.read()).toEqual({kind:"unavailable"});
          expect(operations.splice(0)).toEqual(["zone"]);
        }
        injectUtcMetadata = undefined;
        expect(await leased.read()).toEqual({kind:"complete",foods:[],next:null});
        expect(operations).toEqual(["zone", "catalog"]);
      } finally {
        await pool.end();
      }
    });

    it("restarts the leased catalog after a separately committed usage update", async () => {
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
  }
);
