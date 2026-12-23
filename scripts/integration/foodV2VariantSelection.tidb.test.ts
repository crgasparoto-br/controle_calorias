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

it("serializes pending evidence authorization against a concurrent grant revocation", async () => {
  const url = process.env.FOOD_V2_VARIANT_TEST_DB;
  assert.equal(process.env.GITHUB_ACTIONS, "true");
  assert.equal(process.env.FOOD_V2_TEST_DB_ISOLATED, "1");
  assert.equal(process.env.FOOD_V2_TEST_MODE, "upgrade");
  assert.equal(process.env.DATABASE_URL, undefined);
  assert.equal(url, "mysql://root@127.0.0.1:4000/ci_foodv2_upgrade");
  const pool = createPool({ uri: url, connectionLimit: 3, timezone: "Z" });
  const suffix = randomBytes(6).toString("hex");
  const reference = `https://curation-fixture.example.invalid/${suffix}`;
  let ownerId: number | undefined, sourceId: number | undefined;
  const control = await pool.getConnection();
  const writer = await pool.getConnection();
  try {
    const [[server]] = await control.query<RowDataPacket[]>("SELECT DATABASE() AS db, VERSION() AS version, CONNECTION_ID() AS sessionId");
    const [[writerServer]] = await writer.query<RowDataPacket[]>("SELECT DATABASE() AS db, VERSION() AS version, CONNECTION_ID() AS sessionId");
    assert.equal(server.db, "ci_foodv2_upgrade");
    assert.equal(writerServer.db, server.db);
    assert.match(server.version, /TiDB/i);
    assert.notEqual(server.sessionId, writerServer.sessionId);
    await control.query("SET time_zone = '+00:00'");
    // Deliberately mismatch server session zone and client UTC setting to
    // discriminate Date-based proofs from the SQL epoch round-trip.
    await writer.query("SET time_zone = '+03:00'");
    const [[zone]] = await writer.query<RowDataPacket[]>("SELECT @@session.time_zone AS tz");
    assert.equal(zone.tz, "+03:00");
    await control.query("SET SESSION tidb_txn_mode = 'pessimistic'");
    await writer.query("SET SESSION tidb_txn_mode = 'pessimistic'");
    const [owner] = await control.execute<ResultSetHeader>("INSERT INTO users (openId) VALUES (?)", [`ci-1335-${suffix}`]);
    ownerId = owner.insertId;
    const [source] = await control.execute<ResultSetHeader>(
      "INSERT INTO food_sources (slug,name,version,source_url) VALUES (?,?,'v1',?)",
      [`ci-1335-${suffix}`, "synthetic evidence fixture", reference]);
    sourceId = source.insertId;
    await control.execute(`INSERT INTO food_source_read_grants
      (source_id, source_version, status, allow_read, allow_persist_evidence, license_reference, approval_reference, approved_at, retention_days)
      VALUES (?, 'v1', 'approved', 1, 1, 'https://curation-fixture.example.invalid/license', 'ci-fixture', NOW(), 30)`, [sourceId]);
    const request = { normalizedName: `alimento ficticio ${suffix}`, userId: ownerId,
      policyVersion: "ci-fixture", resolverVersion: "repository-ci", now: new Date() };
    const candidate = { sourceId, sourceReference: reference,
      identity: { name: request.normalizedName },
      nutrition: { caloriesKcal: 200, proteinG: 8, carbG: 37, fatG: 2, basisQuantity: 100, basisUnit: "g" as const } };
    const readEvidence = async () => (await control.execute<RowDataPacket[]>(
      "SELECT owner_user_id, captured_at, retention_until, payload_json FROM food_evidence WHERE source_id=? AND owner_user_id=?", [sourceId, ownerId]))[0];

    // Real competing transaction updates the grant and holds its row lock.
    // Observe the writer attempting its current locking read before allowing
    // the revocation to commit. Never point this test at an external database.
    let signalGrantRead: () => void = () => {};
    const grantRead = new Promise<void>(resolve => { signalGrantRead = resolve; });
    const lockQueries: string[] = [];
    vi.mocked(getDb).mockResolvedValue(drizzle(writer, { logger: {
      logQuery(query) {
        if (/for update$/i.test(query)) {
          lockQueries.push(query);
          if (query.includes("`food_source_read_grants`")) signalGrantRead();
        }
      },
    } }) as unknown as Awaited<ReturnType<typeof getDb>>);
    await control.beginTransaction();
    let stage: Promise<boolean> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await control.execute(`UPDATE food_source_read_grants SET status='revoked', revoked_at=NOW(),
        allow_read=0, allow_persist_evidence=0 WHERE source_id=?`, [sourceId]);
      stage = createFoodV2KnowledgeRepository().stagePendingEvidence(request, candidate);
      await Promise.race([grantRead, stage.then(() => { throw new Error("writer completed before observing current grant lock"); }),
        new Promise<void>((_, reject) => { timer = setTimeout(() => reject(new Error("grant locking read not reached")), 5000); })]);
      await control.commit();
      assert.equal(await stage, false);
      assert.deepEqual(lockQueries.map(sql => sql.includes("`food_source_read_grants`") ? "grant" : "source"), ["source", "grant"]);
      assert.equal((await readEvidence()).length, 0);
    } finally {
      if (timer) clearTimeout(timer);
      await control.rollback();
      // Let an in-flight waiter settle before deleting the test fixture.
      if (stage) await stage.catch(() => {});
    }

    // Control: the same authority can explicitly restore permission. Real
    // writer inserts one row; identical replay uses first capture and a shorter
    // authorization lifetime, not a fresh retention clock.
    await control.execute(`UPDATE food_source_read_grants SET status='approved', revoked_at=NULL,
      allow_read=1, allow_persist_evidence=1, retention_days=30 WHERE source_id=?`, [sourceId]);
    assert.equal(await createFoodV2KnowledgeRepository().stagePendingEvidence(request, candidate), true);
    const [first] = await readEvidence();
    assert.equal(first.owner_user_id, ownerId);
    assert.equal((await readEvidence()).length, 1);
    assert.equal(new Date(first.retention_until).getTime() - new Date(first.captured_at).getTime(), 30 * 86_400_000);
    await control.execute("UPDATE food_source_read_grants SET retention_days=1 WHERE source_id=?", [sourceId]);
    assert.equal(await createFoodV2KnowledgeRepository().stagePendingEvidence(request, candidate), true);
    const rows = await readEvidence();
    assert.equal(rows.length, 1);
    assert.equal(new Date(rows[0].captured_at).getTime(), new Date(first.captured_at).getTime());
    assert.equal(new Date(rows[0].retention_until).getTime() - new Date(first.captured_at).getTime(), 86_400_000);
    assert.equal(rows[0].payload_json, first.payload_json);

    // Historical, exact duplicate captured under a 30-day grant; after a
    // one-day cap it is already expired. Commit only the shorter deadline.
    const agedCapture = new Date(first.captured_at).getTime() - 2 * 86_400_000;
    await control.execute(`UPDATE food_evidence SET captured_at=FROM_UNIXTIME(?), retention_until=FROM_UNIXTIME(?)
      WHERE source_id=? AND owner_user_id=?`, [agedCapture / 1000, (agedCapture + 30 * 86_400_000) / 1000, sourceId, ownerId]);
    assert.equal(await createFoodV2KnowledgeRepository().stagePendingEvidence(request, candidate), false);
    const capped = await readEvidence();
    assert.equal(capped.length, 1);
    assert.equal(new Date(capped[0].captured_at).getTime(), agedCapture);
    assert.equal(new Date(capped[0].retention_until).getTime(), agedCapture + 86_400_000);
    assert.equal(capped[0].payload_json, first.payload_json);
  } finally {
    vi.mocked(getDb).mockReset();
    try {
      if (sourceId !== undefined) {
        await control.execute("DELETE FROM food_evidence WHERE source_id=? AND owner_user_id=?", [sourceId, ownerId]);
        await control.execute("DELETE FROM food_source_read_grants WHERE source_id=?", [sourceId]);
        await control.execute("DELETE FROM food_sources WHERE id=?", [sourceId]);
      }
      if (ownerId !== undefined) await control.execute("DELETE FROM users WHERE id=?", [ownerId]);
    } finally { writer.release(); control.release(); await pool.end(); }
  }
}, 15_000);
