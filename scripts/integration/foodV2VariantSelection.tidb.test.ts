import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { drizzle } from "drizzle-orm/mysql2";
import { createPool, type ResultSetHeader, type RowDataPacket } from "mysql2/promise";
import { it, vi } from "vitest";
import { getDb } from "../../server/db";
import { createFoodV2KnowledgeRepository } from "../../server/modules/foodIntelligenceV2/repository";
import { readThroughGovernedKnowledge } from "../../server/modules/foodIntelligenceV2/knowledgeRead";

vi.mock("../../server/db", () => ({ getDb: vi.fn() }));

// Candidate placement: next to repository.ts; frozen cases.json colocated.
// Standalone suite invoked explicitly by the isolated Food V2 migration lane.
it("does not guess a named variant, preserves governed generic and rejects a conflict", async () => {
  const url = process.env.FOOD_V2_VARIANT_TEST_DB;
  assert.equal(process.env.GITHUB_ACTIONS, "true");
  assert.equal(process.env.FOOD_V2_TEST_DB_ISOLATED, "1");
  assert.equal(process.env.FOOD_V2_TEST_MODE, "upgrade");
  assert.equal(process.env.DATABASE_URL, undefined);
  assert.equal(url, "mysql://root@127.0.0.1:4000/ci_foodv2_upgrade");
  const pool = createPool({ uri: url, connectionLimit: 1, timezone: "Z" });
  try {
    const connection = await pool.getConnection();
    const suffix = randomBytes(6).toString("hex");
    const prefix = `ci:1306:variant:${suffix}`;
    const familyName = `bebida teste cola ${suffix}`;
    let foodId: number | undefined, sourceId: number | undefined;
    const variants = new Map<string, number>();
    const frozenMatrix = readFileSync(new URL("./foodV2VariantSelection.cases.json", import.meta.url));
    assert.equal(createHash("sha256").update(frozenMatrix).digest("hex"),
      "a9743734a0e1cf8374fde257eaa43c62686b7f901d047357b373e50673ce705d");
    const matrix = JSON.parse(frozenMatrix.toString("utf8"));
    assert.equal(matrix.cases.length, 6);
    const insert = async (sql: string, args: Array<string|number>) => {
      const [r] = await connection.execute<ResultSetHeader>(sql, args);
      assert.ok(Number.isSafeInteger(r.insertId) && r.insertId > 0);
      return r.insertId;
    };
    try {
      const [[server]] = await connection.query<RowDataPacket[]>(
        "SELECT DATABASE() AS db, VERSION() AS version, CONNECTION_ID() AS sessionId",
      );
      assert.equal(server.db, "ci_foodv2_upgrade");
      assert.match(server.version, /TiDB/i);
      await connection.beginTransaction();
      try {
        foodId = await insert(`INSERT INTO foods
          (name, normalized_name, canonical_key, canonical_name, scope, owner_user_id,
           calories_kcal_per_100g, protein_grams_per_100g, carbs_grams_per_100g, fat_grams_per_100g)
          VALUES (?, ?, ?, ?, 'global', NULL, 52, 1, 12, 0)`, [familyName, familyName, prefix, familyName]);
        sourceId = await insert(`INSERT INTO food_sources (slug,name,version,source_url)
          VALUES (?,?,'v1','https://calibration-fixture.example.invalid/source')`, [`ci-1306-${suffix}`, familyName]);
        await insert(`INSERT INTO food_source_read_grants
          (source_id, source_version, status, allow_read, allow_global_publication, license_reference, approval_reference, approved_at)
          VALUES (?, 'v1', 'approved', 1, 1, 'https://calibration-fixture.example.invalid/license', 'ci-fixture', NOW())`, [sourceId]);
        const seed = async (slot: string, type: "custom"|"generic", name: string) => {
          assert.ok(foodId && sourceId);
          const id = await insert(`INSERT INTO food_variants
            (food_id, variant_type, display_name, normalized_name, identity_key, status, governance_status)
            VALUES (?, ?, ?, ?, ?, 'active', 'verified')`, [foodId, type, name, name, `${prefix}:${slot}`]);
          await insert(`INSERT INTO food_nutrition_profiles
            (food_variant_id, source_id, source_version, profile_key, version, status, basis_quantity, basis_unit,
             calories_kcal, protein_g, carb_g, fat_g, content_hash, current_slot)
            VALUES (?, ?, 'v1', ?, 1, 'verified', 100, 'ml', 52, 1, 12, 0, ?, 1)`,
          [id, sourceId, `${prefix}:${slot}`, createHash("sha256").update(`${prefix}:${slot}`).digest("hex")]);
          variants.set(slot, id);
        };
        // These explicit IDs model unbranded named formulations, not a barcode/brand evidence test.
        await seed("sku-zero", "custom", familyName + " zero");
        await seed("sku-trad", "custom", familyName + " tradicional");
        vi.mocked(getDb).mockResolvedValue(drizzle(connection) as unknown as Awaited<ReturnType<typeof getDb>>);
        for (const row of matrix.cases) {
          if (row.fixture !== "explicit-only" && !variants.has("generic-a"))
            await seed("generic-a", "generic", familyName + " gen a");
          if (row.fixture === "two-authorized-generics" && !variants.has("generic-b"))
            await seed("generic-b", "generic", familyName + " gen b");
          const observed = await readThroughGovernedKnowledge({
            normalizedName: row.input.replace("bebida teste cola", familyName),
            userId: null, now: new Date(), policyVersion: "synthetic-fixture-v1", resolverVersion: "repository-ci",
          }, createFoodV2KnowledgeRepository());
          assert.equal(observed.kind, row.expected.kind, row.id);
          if (observed.kind === "match") {
            assert.equal(observed.matchingEvidence, row.expected.matchingEvidence, row.id);
            assert.equal(observed.variantId, variants.get(row.expected.identity), row.id);
            assert.equal(observed.foodId, foodId, row.id);
            assert.equal(observed.governanceStatus, "verified", row.id);
          } else if (observed.kind === "miss" || observed.kind === "conflict") {
            assert.equal(observed.reason, row.expected.reason, row.id);
          }
        }
      } finally {
        vi.mocked(getDb).mockReset();
        await connection.rollback();
        const [[remaining]] = await connection.execute<RowDataPacket[]>(
          `SELECT (SELECT COUNT(*) FROM foods WHERE canonical_key=?) AS f,
                  (SELECT COUNT(*) FROM food_sources WHERE id=?) AS s,
                  (SELECT COUNT(*) FROM food_variants WHERE food_id=?) AS v,
                  (SELECT COUNT(*) FROM food_nutrition_profiles WHERE source_id=?) AS p,
                  (SELECT COUNT(*) FROM food_source_read_grants WHERE source_id=?) AS g`,
          [prefix,sourceId ?? 0,foodId ?? 0,sourceId ?? 0,sourceId ?? 0]);
        for (const key of ["f","s","v","p","g"]) assert.equal(Number(remaining[key]), 0, `cleanup:${key}`);
      }
    } finally { connection.release(); }
  } finally { await pool.end(); }
});
