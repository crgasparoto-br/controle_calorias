import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import mysql from "mysql2/promise";
import { probeSnapshot } from "./test-food-v2-queue-snapshot.mjs";
import { prepareCurrentSlotFixtures } from "./test-food-v2-current-slots.mjs";
import { namedZone, observeNamedOverlap } from "./test-food-v2-deadline-overlap.mjs";
import { assertDisposableUtcCutoff, probeFractionalDeadline } from "./test-food-v2-deadline-cutoff.mjs";

const databaseUrl = process.env.DATABASE_URL;
const mode = process.env.FOOD_V2_TEST_MODE;
if (process.env.FOOD_V2_TEST_DB_ISOLATED !== "1" || !databaseUrl || !["upgrade", "rollback"].includes(mode)) {
  throw new Error("An isolated database, DATABASE_URL and FOOD_V2_TEST_MODE=upgrade|rollback are required.");
}
// The workflow provisions exactly these two disposable loopback URLs.
// Compare the full literal before creating any connection or pool, including
// credentials, port and schema. Do not echo a rejected URL into CI logs.
const fixtureUrl = `mysql://root@127.0.0.1:4000/ci_foodv2_${mode}`;
if (databaseUrl !== fixtureUrl) {
  throw new Error("Refusing to connect outside the dedicated loopback TiDB fixture for this mode.");
}
const connection = await mysql.createConnection({ uri: databaseUrl, multipleStatements: false });
const [[checkSetting]] = await connection.query("SHOW GLOBAL VARIABLES LIKE 'tidb_enable_check_constraint'");
if (checkSetting && String(checkSetting.Value).toUpperCase() !== "ON") {
  await connection.end();
  throw new Error("TiDB CHECK enforcement is OFF; the V2 migration cannot be safely accepted.");
}
const pool = mysql.createPool({ uri: databaseUrl, connectionLimit: 4 });

// #1309, ADR §14.4–14.5: storage-only hypothesis on disposable fixtures.
// A first-overdue UTC instant can fit the existing column. This does not
// define that column's production contract or implement a queue consumer.
async function testReviewDeadlineRoundTrip(fixture) {
  if (mode !== "upgrade") {
    throw new Error("Deadline round-trip requires the disposable loopback upgrade fixture");
  }
  const vectors = [
    { key: "spring", day: "2026-03-14", nextDay: "2026-03-15", threshold: "2026-03-15 04:00:00", offset: "-04:00", shiftHours: -4, wrong: "2026-03-14 00:00:00", previous: "2026-03-13" },
    { key: "fall", day: "2026-11-08", nextDay: "2026-11-09", threshold: "2026-11-09 05:00:00", offset: "-05:00", shiftHours: -5, wrong: "2026-11-08 00:00:00", previous: "2026-11-07" },
  ];
  const name = key => "ci-foodv2:deadline:" + key;
  const sqlDate = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  });
  const civilDay = instant => {
    const parts = Object.fromEntries(sqlDate.formatToParts(instant).map(({ type, value }) => [type, value]));
    return parts.year + "-" + parts.month + "-" + parts.day;
  };
  const utcMillis = value => Date.parse(value.replace(" ", "T") + "Z");
  const withSession = async (offset, run) => {
    const conn = await mysql.createConnection({ uri: databaseUrl, multipleStatements: false });
    try {
      try {
        await conn.query("SET SESSION time_zone = ?", [offset]);
      } catch (error) {
        if (offset !== namedZone || error?.code !== "ER_UNKNOWN_TIME_ZONE") throw error;
        const unavailable = new Error("Named TiDB session timezone does not exist", { cause: error });
        unavailable.name = "NamedZoneUnavailable";
        throw unavailable;
      }
      const [[session]] = await conn.query("SELECT @@session.time_zone AS zone, CONNECTION_ID() AS id");
      assert.equal(session.zone, offset);
      return await run(conn, String(session.id));
    } finally {
      await conn.end();
    }
  };
  const read = async (conn, key) => {
    const [[row]] = await conn.execute(
      "SELECT DATE_FORMAT(deadline_at, '%Y-%m-%d %H:%i:%s') AS stamp, priority_score AS score FROM food_review_cases WHERE case_key=?",
      [name(key)],
    );
    assert.ok(row);
    return row;
  };
  // CI uses plain Node for this script. Load the actual TypeScript column only
  // inside the guarded upgrade path, not a second definition of the schema.
  const [{ drizzle }, { eq }, { tsImport }] = await Promise.all([
    import("drizzle-orm/mysql2"),
    import("drizzle-orm"),
    import("tsx/esm/api"),
  ]);
  const { foodReviewCases } = await tsImport("../drizzle/food-intelligence-v2-schema.ts", import.meta.url);
  const readTypedDeadline = async (conn, key) => {
    // Pass the same isolated connection whose SQL session zone was verified.
    const rows = await drizzle(conn).select({ deadlineAt: foodReviewCases.deadlineAt })
      .from(foodReviewCases).where(eq(foodReviewCases.caseKey, name(key)));
    assert.equal(rows.length, 1);
    return rows[0].deadlineAt;
  };
  const readEpoch = async (conn, key) => {
    const value = await readTypedDeadline(conn, key);
    assert.ok(value instanceof Date && Number.isFinite(value.getTime()), "expected a typed deadline Date");
    return value.getTime();
  };
  const writer = await withSession("+00:00", async (conn, id) => {
    const insert = (key, stamp) => conn.execute(
      "INSERT INTO food_review_cases (case_key, case_type, target_artifact_type, target_artifact_id, target_revision, target_content_hash, priority_score, deadline_at) VALUES (?, 'profile', 'nutrition_profile', ?, 1, ?, 12, ?)",
      [name(key), String(fixture.foodId), "4".repeat(64), stamp],
    );
    for (const v of vectors) {
      await insert(v.key, v.threshold);
      await insert(v.key + "-wrong", v.wrong);
    }
    await insert("missing", null);
    const [result] = await conn.execute("UPDATE food_review_cases SET priority_score=2 WHERE case_key=?", [name("spring")]);
    assert.equal(result.affectedRows, 1);
    return id;
  });
  // SQL-only diagnostic: compare server-side epoch seconds as text, without
  // the driver's temporal decoder. This is not a runtime adapter or contract.
  const expectedEpochRows = new Map([
    ...vectors.flatMap(v => [
      [name(v.key), String(utcMillis(v.threshold) / 1000)],
      [name(v.key + "-wrong"), String(utcMillis(v.wrong) / 1000)],
    ]),
    [name("missing"), null],
  ]);
  const assertSqlEpochProjection = async conn => {
    const keys = [...expectedEpochRows.keys()];
    const placeholders = keys.map(() => "?").join(", ");
    const [rows] = await conn.execute(
      "SELECT case_key AS fixture_key, CAST(UNIX_TIMESTAMP(deadline_at) AS CHAR) AS epoch_seconds FROM food_review_cases WHERE case_key IN (" + placeholders + ")",
      keys,
    );
    assert.equal(rows.length, keys.length, "epoch projection must include every fixture");
    const observed = new Map();
    for (const row of rows) {
      assert.ok(expectedEpochRows.has(row.fixture_key) && !observed.has(row.fixture_key),
        "epoch projection returned an unexpected or duplicate fixture");
      observed.set(row.fixture_key, row.epoch_seconds);
    }
    assert.deepEqual(observed, expectedEpochRows, "SQL epoch projection must preserve exact seconds and null");
  };
  const sessionIds = new Set([writer]);
  const requireFresh = id => {
    assert.equal(sessionIds.has(id), false, "expected a new TiDB session");
    sessionIds.add(id);
  };
  await withSession("+00:00", async (conn, id) => {
    requireFresh(id);
    await assertSqlEpochProjection(conn);
    assert.equal((await read(conn, "missing")).stamp, null);
    assert.equal(await readTypedDeadline(conn, "missing"), null);
    for (const v of vectors) {
      const original = await read(conn, v.key);
      assert.equal(original.stamp, v.threshold);
      assert.equal(await readEpoch(conn, v.key), utcMillis(v.threshold));
      assert.equal(Number(original.score), v.key === "spring" ? 2 : 12);
      const last = utcMillis(v.threshold) - 1;
      const overdue = instant => instant >= utcMillis(original.stamp);
      assert.equal(civilDay(last), v.day);
      assert.equal(overdue(last), false);
      assert.equal(overdue(last + 1), true);
      const wrong = (await read(conn, v.key + "-wrong")).stamp;
      assert.equal(wrong, v.wrong);
      assert.equal(civilDay(utcMillis(wrong)), v.previous);
    }
  });
  for (const v of vectors) {
    await withSession(v.offset, async (conn, id) => {
      requireFresh(id);
      await assertSqlEpochProjection(conn);
      const threshold = utcMillis(v.threshold);
      assert.equal(civilDay(threshold), v.nextDay);
      assert.equal((await read(conn, v.key)).stamp, v.nextDay + " 00:00:00");
      assert.equal(await readTypedDeadline(conn, "missing"), null);
      // Diagnostic negative, not a supported non-UTC runtime contract:
      // the driver text is local to the TiDB session, while Drizzle parses it as UTC.
      assert.equal(await readEpoch(conn, v.key), threshold + v.shiftHours * 3_600_000);
    });
  }
  const fixedOffsetSessions = sessionIds.size;
  let overlapWriterId;
  const overlap = await observeNamedOverlap({
    insert: rows => withSession("+00:00", async (conn, id) => {
      requireFresh(id);
      overlapWriterId = id;
      for (const row of [...rows, { key: "havana-null", utc: null }]) {
        const [result] = await conn.execute(
          "INSERT INTO food_review_cases (case_key, case_type, target_artifact_type, target_artifact_id, target_revision, target_content_hash, priority_score, deadline_at) VALUES (?, 'profile', 'nutrition_profile', ?, 1, ?, 12, ?)",
          [row.key, String(fixture.foodId), "4".repeat(64), row.utc],
        );
        assert.equal(result.affectedRows, 1);
      }
      return id;
    }),
    withSession: (zone, run) => withSession(zone, async (conn, id) => {
      assert.notEqual(id, overlapWriterId, "overlap reader must not reuse its writer");
      requireFresh(id);
      return run(conn, id);
    }),
  });
  console.log(JSON.stringify({ event: "food_v2_deadline_named_overlap.result", ...overlap }));
  // A separate verified UTC session tests only the selection predicate, not the queue.
  await withSession("+00:00", async (conn, id) => {
    requireFresh(id);
    await assertDisposableUtcCutoff(conn, id);
    const fractional = await probeFractionalDeadline(conn, id);
    console.log(JSON.stringify({
      event: "food_v2_deadline_fractional_cutoff_diagnostic.passed",
      zone: "+00:00", boundEcho: true, ...fractional,
    }));
  });
  // Pin the host TZ per child, without changing this process or propagating
  // its environment wholesale. The child independently checks loopback and mode.
  const bindProbeModule = new URL("./test-food-v2-deadline-cutoff.mjs", import.meta.url).href;
  const bindWorker = "import mysql from 'mysql2/promise';" +
    "const {probeDeadlineDriverBinding}=await import(process.argv[1]);" +
    "console.log(JSON.stringify(await probeDeadlineDriverBinding(mysql,process.env)));";
  for (const hostZone of ["UTC", "America/Sao_Paulo"]) {
    const report = JSON.parse(execFileSync(process.execPath,
      ["--input-type=module", "-e", bindWorker, bindProbeModule], {
        env: { TZ: hostZone, DATABASE_URL: databaseUrl,
          FOOD_V2_TEST_MODE: mode, FOOD_V2_TEST_DB_ISOLATED: process.env.FOOD_V2_TEST_DB_ISOLATED },
        timeout: 30_000, maxBuffer: 8192, encoding: "utf8",
      }));
    assert.deepEqual(report, { hostZone, sessionZone: "+00:00", samples: 12, freshReaders: 2 });
    console.log(JSON.stringify({ event: "food_v2_deadline_driver_binding_diagnostic.passed", ...report }));
    const tag = "FOOD_V2_RUNTIME_ADAPTER_DIAGNOSTIC ";
    const worker = "const {probeDeadlineRuntimeAdapter}=await import(process.argv[1]);" +
      "console.log(" + JSON.stringify(tag) + "+JSON.stringify(await probeDeadlineRuntimeAdapter()));";
    const output = execFileSync(process.execPath,
      ["--input-type=module", "-e", worker, bindProbeModule], {
        env: { TZ: hostZone, DATABASE_URL: databaseUrl, FOOD_V2_TEST_MODE: mode,
          FOOD_V2_TEST_DB_ISOLATED: process.env.FOOD_V2_TEST_DB_ISOLATED, TIDB_ENABLE_SSL: "false" },
        timeout: 30_000, maxBuffer: 8192, encoding: "utf8",
      });
    const reports = output.split("\n").filter(line => line.startsWith(tag));
    assert.equal(reports.length, 1, "expected one runtime adapter diagnostic");
    const adapterReport = JSON.parse(reports[0].slice(tag.length));
    assert.equal(adapterReport.typedNullPreserved, true);
    assert.equal(adapterReport.namedShiftsMs.length, 2);
    const orderedShifts = adapterReport.namedShiftsMs.map(sample => {
      assert.deepEqual(Object.keys(sample), ["spring", "fall"]);
      assert.ok(Number.isSafeInteger(sample.spring) && Number.isSafeInteger(sample.fall));
      return [sample.spring, sample.fall];
    });
    assert.deepEqual(adapterReport.shiftsMs, orderedShifts);
    console.log(JSON.stringify({ event: "food_v2_deadline_runtime_adapter_diagnostic.passed",
      hostZone, ...adapterReport }));
  }
  console.log(JSON.stringify({
    event: "food_v2_deadline_utc_cutoff_diagnostic.passed",
    cutoffs: 6, fixtures: 3, zone: "+00:00", nullable: true,
  }));
  console.log(JSON.stringify({ event: "food_v2_deadline_round_trip.passed", vectors: vectors.map(v => v.key), freshRead: true }));
  console.log(JSON.stringify({
    event: "food_v2_deadline_sql_epoch_diagnostic.passed",
    sessionZones: ["+00:00", ...vectors.map(v => v.offset)],
    fixturesPerZone: expectedEpochRows.size,
    nullable: true,
  }));
  console.log(JSON.stringify({
    event: "food_v2_deadline_drizzle_read_diagnostic.passed",
    utcVectors: vectors.map(v => v.key),
    nonUtcShiftsHours: vectors.map(v => v.shiftHours),
    nullable: true,
    freshSessions: fixedOffsetSessions,
  }));
}

const seed = async () => {
  const [u] = await connection.query(
    "INSERT INTO users (openId, name, email) VALUES ('ci-foodv2-user', 'Food V2 test', 'ci-foodv2@example.invalid')"
  );
  const userId = u.insertId;
  const [f] = await connection.query(
    "INSERT INTO foods (owner_user_id, name, normalized_name, calories_kcal_per_100g, protein_grams_per_100g, carbs_grams_per_100g, fat_grams_per_100g) VALUES (?, 'Pão integral', 'pao integral', 250, 9, 48, 3)",
    [userId]
  );
  const foodId = f.insertId;
  const [m] = await connection.query("INSERT INTO meals (userId, mealLabel) VALUES (?, 'café da manhã')", [userId]);
  const snapshot = JSON.stringify({ foodId, calories: 125, protein: 4.5, carbs: 24, fat: 1.5, source: "legacy" });
  const [i] = await connection.query(
    "INSERT INTO mealItems (mealId, foodId, itemType, foodName, canonicalName, portionText, calories, protein, carbs, fat, foodSnapshotJson) VALUES (?, ?, 'food', 'Pão integral', 'Pão integral', '50 g', 125, 4.5, 24, 1.5, ?)",
    [m.insertId, foodId, snapshot]
  );
  const [src] = await connection.query("INSERT INTO food_sources (slug, name, version) VALUES ('ci-foodv2', 'CI Food V2', 'v1')");
  return { userId, foodId, mealItemId: i.insertId, sourceId: src.insertId, snapshot };
};
const queryRows = async (sql, args = []) => (await connection.query(sql, args))[0];
const assertLegacy = async (fixture, afterMigration) => {
  const [item] = await queryRows(
    "SELECT foodId, foodName, calories, protein, carbs, fat, foodSnapshotJson FROM mealItems WHERE id=?",
    [fixture.mealItemId]
  );
  assert.equal(item.foodId, fixture.foodId);
  assert.equal(item.foodName, "Pão integral");
  assert.deepEqual([item.calories, item.protein, item.carbs, item.fat].map(Number), [125, 4.5, 24, 1.5]);
  assert.equal(item.foodSnapshotJson, fixture.snapshot);
  if (afterMigration) {
    const [food] = await queryRows("SELECT canonical_key, scope FROM foods WHERE id=?", [fixture.foodId]);
    assert.equal(food.canonical_key, `legacy:food:${fixture.foodId}`);
    assert.equal(food.scope, "user");
  }
};
const applyFile = async path => {
  const contents = readFileSync(new URL(path, import.meta.url), "utf8");
  const statements = contents.split(/--> statement-breakpoint/).map(s => s.trim()).filter(Boolean);
  for (const [i, statement] of statements.entries()) {
    try { await connection.query(statement); }
    catch (error) { throw new Error(`Migration statement ${i + 1}/${statements.length} failed (${error.code || "unknown"}): ${statement.slice(0, 150)}`, { cause: error }); }
  }
  return statements.length;
};
const mustReject = async (promise, label) => {
  await assert.rejects(promise, error =>
    ["ER_DUP_ENTRY", "ER_CHECK_CONSTRAINT_VIOLATED", "ER_ROW_IS_REFERENCED_2", "ER_NO_REFERENCED_ROW_2", "ER_BAD_NULL_ERROR", "ER_NO_DEFAULT_FOR_FIELD"].includes(error.code) ||
    /duplicate|check constraint|foreign key|cannot be null|doesn't have a default/i.test(String(error.message))
  , label);
};
// Negative regression control: V1 continues creating foods after B1 without V2 fields.
// Unreconciled V1 records must remain explicitly unscoped and ineligible for V2.
const assertLegacyWritesAfterMigration = async f => {
  const insertSql = "INSERT INTO foods (owner_user_id, name, normalized_name, calories_kcal_per_100g, protein_grams_per_100g, carbs_grams_per_100g, fat_grams_per_100g) VALUES (?, ?, ?, 250, 9, 48, 3)";
  const [first] = await connection.query(insertSql, [f.userId, "Pão legado novo A", "pao legado novo a"]);
  const [second] = await connection.query(insertSql, [f.userId, "Pão legado novo B", "pao legado novo b"]);
  const rows = await queryRows("SELECT id, owner_user_id, scope, canonical_name, canonical_key FROM foods WHERE id IN (?, ?) ORDER BY id", [first.insertId, second.insertId]);
  assert.equal(rows.length, 2, "V1 must accept two legacy inserts after the V2 migration");
  for (const row of rows) {
    assert.equal(row.owner_user_id, f.userId);
    assert.equal(row.scope, null, "unreconciled personal records must not be implicitly global");
    assert.equal(row.canonical_name, null, "legacy identity must not be fabricated");
    assert.equal(row.canonical_key, null, "legacy records must not impersonate V2 canonical identities");
  }
  if (mode === "upgrade") {
    await connection.query("UPDATE foods SET scope='user', canonical_name='Pão legado novo A', canonical_key='ci-foodv2:reconciled' WHERE id=?", [first.insertId]);
    await mustReject(
      connection.query("UPDATE foods SET scope='user', canonical_name='Pão legado novo B', canonical_key='ci-foodv2:reconciled' WHERE id=?", [second.insertId]),
      "explicitly reconciled V2 canonical keys must still be unique"
    );
  }
  await assertLegacy(f, true);
};


// AUD-1301-006: inspect indexes built by actual DDL, not just static declarations.
const assertRequiredReadIndexes = async () => {
  const required = [
    ["food_variants", "food_variants_i1", ["brand_id", "normalized_name", "status"]],
    ["food_nutrition_profiles", "food_nutrition_profi_i1", ["food_variant_id", "status", "valid_from", "valid_to"]],
    ["food_review_cases", "food_review_cases_i1", ["status", "priority_score", "cycle_opened_at", "id"]],
    ["food_resolution_events", "food_resolution_even_i1", ["user_id", "created_at"]],
    ["food_resolution_events", "food_resolution_even_i2", ["food_variant_id", "created_at"]],
  ];
  for (const [table, name, expectedColumns] of required) {
    const indexes = await queryRows(
      "SELECT COLUMN_NAME AS column_name, NON_UNIQUE AS non_unique FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND INDEX_NAME=? ORDER BY SEQ_IN_INDEX",
      [table, name]
    );
    assert.deepEqual(indexes.map(row => row.column_name), expectedColumns, `DB index columns: ${name}`);
    assert.ok(indexes.every(row => Number(row.non_unique) === 1), `Read index must not enforce a new uniqueness constraint: ${name}`);
  }
};

const assertEvidenceRetention = async f => {
  const sql = "INSERT INTO food_evidence (subject_key, evidence_type, owner_user_id, content_hash, payload_json, retention_until) VALUES (?, 'user_correction', ?, ?, '{}', ?)";
  await mustReject(connection.query(sql, ["ci-foodv2:missing-retention", f.userId, "a".repeat(64), null]), "personal evidence without TTL must be rejected by database");
  await connection.query(sql, ["ci-foodv2:personal-retained", f.userId, "b".repeat(64), new Date(Date.now() + 86400000)]);
  const [personal] = await queryRows("SELECT owner_user_id, retention_until, retention_guard FROM food_evidence WHERE subject_key='ci-foodv2:personal-retained'");
  assert.equal(Number(personal.owner_user_id), f.userId);
  assert.ok(personal.retention_until);
  assert.equal(Number(personal.retention_guard), 1);
  await connection.query("INSERT INTO food_evidence (subject_key, evidence_type, content_hash, payload_json) VALUES ('ci-foodv2:global-source', 'official_source', ?, '{}')", ["c".repeat(64)]);
  const [global] = await queryRows("SELECT owner_user_id, retention_until FROM food_evidence WHERE subject_key='ci-foodv2:global-source'");
  assert.equal(global.owner_user_id, null);
  assert.equal(global.retention_until, null);
};
const assertSupersededReview = async f => {
  const baseSql = "INSERT INTO food_review_cases (case_key, case_type, status, outcome, closed_at, superseded_by_case_id, target_artifact_type, target_artifact_id, target_revision, target_content_hash) VALUES (?, 'profile', 'closed', 'superseded', NOW(), ?, 'nutrition_profile', ?, 1, ?)";
  await mustReject(connection.query(baseSql, ["ci-foodv2:orphan-superseded", null, String(f.foodId), "a".repeat(64)]), "superseded case without successor must fail");
  const [next] = await connection.query("INSERT INTO food_review_cases (case_key, case_type, target_artifact_type, target_artifact_id, target_revision, target_content_hash) VALUES ('ci-foodv2:successor', 'profile', 'nutrition_profile', ?, 1, ?)", [String(f.foodId), "a".repeat(64)]);
  const [prior] = await connection.query(baseSql, ["ci-foodv2:superseded", next.insertId, String(f.foodId), "a".repeat(64)]);
  await mustReject(connection.query("UPDATE food_review_cases SET superseded_by_case_id=NULL WHERE id=?", [prior.insertId]), "superseded case cannot lose successor during update");
  const [read] = await queryRows("SELECT outcome, superseded_by_case_id, supersession_guard FROM food_review_cases WHERE id=?", [prior.insertId]);
  assert.equal(read.outcome, "superseded");
  assert.equal(Number(read.superseded_by_case_id), next.insertId);
  assert.equal(Number(read.supersession_guard), 1);
};

const testUpgrade = async f => {
  await assertEvidenceRetention(f);
  await assertSupersededReview(f);
  const [v] = await connection.query(
    "INSERT INTO food_variants (food_id, variant_type, display_name, normalized_name, identity_key, status) VALUES (?, 'branded', 'Pão integral', 'pao integral', 'ci-foodv2:variant', 'active')",
    [f.foodId]
  );
  const variantId = v.insertId;
  const contenders = await Promise.allSettled([
    pool.query("INSERT INTO food_variants (food_id, variant_type, display_name, normalized_name, identity_key) VALUES (?, 'generic', 'A', 'a', 'ci-foodv2:race')", [f.foodId]),
    pool.query("INSERT INTO food_variants (food_id, variant_type, display_name, normalized_name, identity_key) VALUES (?, 'generic', 'B', 'b', 'ci-foodv2:race')", [f.foodId]),
  ]);
  assert.equal(contenders.filter(c => c.status === "fulfilled").length, 1, "duplicate food identity must be excluded");
  const profiles = [
    [variantId, f.sourceId, "ci-foodv2:profile", 1, "a".repeat(64)],
    [variantId, f.sourceId, "ci-foodv2:profile", 2, "b".repeat(64)],
  ];
  const addProfile = row => pool.query(
    "INSERT INTO food_nutrition_profiles (food_variant_id, source_id, source_version, profile_key, version, basis_quantity, basis_unit, calories_kcal, protein_g, carb_g, fat_g, content_hash, current_slot) VALUES (?, ?, 'v1', ?, ?, 100, 'g', 250, 9, 48, 3, ?, 1)",
    row
  );
  const outcomes = await Promise.allSettled(profiles.map(addProfile));
  assert.equal(outcomes.filter(x => x.status === "fulfilled").length, 1, "only one current profile per key");
  const [profile] = await queryRows("SELECT id, version FROM food_nutrition_profiles WHERE profile_key='ci-foodv2:profile'");
  await connection.query("UPDATE mealItems SET foodVariantId=?, nutritionProfileId=? WHERE id=?", [variantId, profile.id, f.mealItemId]);
  await mustReject(connection.query("DELETE FROM food_nutrition_profiles WHERE id=?", [profile.id]), "referenced nutrition profile cannot disappear");
  await assertLegacy(f, true);
  await connection.query(
    "INSERT INTO user_food_aliases (user_id, food_variant_id, alias, normalized_alias, source) VALUES (?, ?, 'meu pão', 'meu pao', 'user_confirmed')",
    [f.userId, variantId]
  );
  await mustReject(connection.query(
    "INSERT INTO user_food_aliases (user_id, food_variant_id, alias, normalized_alias, source) VALUES (?, ?, 'Meu pão', 'meu pao', 'user_confirmed')",
    [f.userId, variantId]), "personal alias must be unique per user");
  await mustReject(connection.query(
    "INSERT INTO food_review_cases (case_key, case_type, status, target_artifact_type, target_artifact_id, target_revision, target_content_hash) VALUES ('ci-foodv2:invalid', 'profile', 'closed', 'nutrition_profile', ?, 1, ?)",
    [String(profile.id), "a".repeat(64)]), "closed review must require an outcome");
  const [c] = await connection.query(
    "INSERT INTO food_review_cases (case_key, case_type, target_artifact_type, target_artifact_id, target_revision, target_content_hash) VALUES ('ci-foodv2:review', 'profile', 'nutrition_profile', ?, 1, ?)",
    [String(profile.id), "a".repeat(64)]
  );
  const eventArgs = [c.insertId, "req-1", String(profile.id), "a".repeat(64)];
  const eventSql = "INSERT INTO food_review_events (case_id, review_cycle, request_key, action, actor_id, new_status, target_artifact_type, target_artifact_id, target_revision, target_content_hash, request_hash, policy_version) VALUES (?, 1, ?, 'open', 'ci-actor', 'open', 'nutrition_profile', ?, 1, ?, 'hash', 'ci-policy')";
  await connection.query(eventSql, eventArgs);
  await mustReject(connection.query(eventSql, eventArgs), "review event retry must be idempotent");
  const [events] = await queryRows("SELECT COUNT(*) AS c FROM food_review_events WHERE case_id=?", [c.insertId]);
  assert.equal(Number(events.c), 1);
  // Supersession must follow the committed winner, not assume which racing version won.
  const successorVersion = Number(profile.version) + 1;
  assert.ok(successorVersion > Number(profile.version));
  // Explicit profile supersession is transactional; historical meal references stay pinned.
  const [replacement] = await connection.query(
    "INSERT INTO food_nutrition_profiles (food_variant_id, source_id, source_version, profile_key, version, basis_quantity, basis_unit, calories_kcal, protein_g, carb_g, fat_g, content_hash, supersedes_profile_id) VALUES (?, ?, 'v1', 'ci-foodv2:profile', ?, 100, 'g', 260, 10, 48, 3, ?, ?)",
    [variantId, f.sourceId, successorVersion, "c".repeat(64), profile.id]
  );
  await connection.beginTransaction();
  try {
    await connection.query(
      "UPDATE food_nutrition_profiles SET current_slot=NULL, valid_to=NOW(), status='revoked' WHERE id=?",
      [profile.id]
    );
    await connection.query(
      "UPDATE food_nutrition_profiles SET current_slot=1, status='verified', verified_at=NOW() WHERE id=?",
      [replacement.insertId]
    );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  }
  await mustReject(pool.query(
    "UPDATE food_nutrition_profiles SET current_slot=1, valid_to=NULL WHERE id=?",
    [profile.id]
  ), "former version cannot become current while its successor is current");
  // A v2 source revision cannot rewrite existing v1 nutritional provenance.
  await connection.query("UPDATE food_sources SET version='v2' WHERE id=?", [f.sourceId]);
  const [older] = await queryRows(
    "SELECT source_version, calories_kcal FROM food_nutrition_profiles WHERE id=?", [profile.id]
  );
  assert.equal(older.source_version, "v1");
  assert.equal(Number(older.calories_kcal), 250);
  const [newer] = await queryRows(
    "SELECT source_version, calories_kcal FROM food_nutrition_profiles WHERE id=?", [replacement.insertId]
  );
  assert.equal(newer.source_version, "v1");
  assert.equal(Number(newer.calories_kcal), 260);
  const [legacyProfile] = await queryRows(
    "SELECT status, current_slot FROM food_nutrition_profiles WHERE id=?",
    [profile.id]
  );
  assert.equal(legacyProfile.status, "revoked");
  assert.equal(legacyProfile.current_slot, null);
  const [historicalMeal] = await queryRows(
    "SELECT nutritionProfileId FROM mealItems WHERE id=?",
    [f.mealItemId]
  );
  assert.equal(historicalMeal.nutritionProfileId, profile.id, "historical meal remains bound to its original profile");
  await assertLegacy(f, true);

  // Revocation must preserve the retired personal alias and allow a new current record.
  await connection.query(
    "UPDATE user_food_aliases SET status='revoked', current_slot=NULL, revoked_at=NOW() WHERE user_id=? AND normalized_alias='meu pao'",
    [f.userId]
  );
  await connection.query(
    "INSERT INTO user_food_aliases (user_id, food_variant_id, alias, normalized_alias, source) VALUES (?, ?, 'meu pão', 'meu pao', 'user_confirmed')",
    [f.userId, variantId]
  );
  const [aliasHistory] = await queryRows(
    "SELECT COUNT(*) AS total, SUM(status='active') AS active FROM user_food_aliases WHERE user_id=? AND normalized_alias='meu pao'",
    [f.userId]
  );
  assert.equal(Number(aliasHistory.total), 2);
  assert.equal(Number(aliasHistory.active), 1);

  console.log(JSON.stringify({ event: "food_v2_migration_integration.passed", mode, variantId, currentProfileId: profile.id, reviewEvents: 1, successorProfileId: replacement.insertId, aliasHistoryCount: 2 }));
};

// #1302 — actual TiDB checks for the denied-by-default source grants and
// personal evidence cache index; this is not an in-memory policy-only test.
const assertB2SourceGovernance = async f => {
  const [before] = await queryRows("SELECT COUNT(*) AS c FROM food_source_read_grants");
  assert.equal(Number(before.c), 0, "new source grants must never be auto-approved");
  await connection.query(
    "INSERT INTO food_source_read_grants (source_id, source_version) VALUES (?, 'v1')",
    [f.sourceId]
  );
  const [initial] = await queryRows(
    "SELECT status, allow_read, allow_persist_evidence, allow_global_publication FROM food_source_read_grants WHERE source_id=?",
    [f.sourceId]
  );
  assert.deepEqual([initial.status, Number(initial.allow_read), Number(initial.allow_persist_evidence), Number(initial.allow_global_publication)], ["pending", 0, 0, 0]);
  await mustReject(connection.query(
    "UPDATE food_source_read_grants SET allow_read=1 WHERE source_id=?", [f.sourceId]
  ), "read permission without approval and license must fail");
  await connection.query(
    "UPDATE food_source_read_grants SET status='approved', license_reference='https://example.org/license', approval_reference='approval-b2', approved_at=NOW(), allow_read=1 WHERE source_id=?",
    [f.sourceId]
  );
  await mustReject(connection.query(
    "UPDATE food_source_read_grants SET allow_persist_evidence=1 WHERE source_id=?", [f.sourceId]
  ), "persistent evidence without retention policy must fail");
  await connection.query(
    "UPDATE food_source_read_grants SET retention_days=30, allow_persist_evidence=1 WHERE source_id=?",
    [f.sourceId]
  );
  await mustReject(connection.query(
    "UPDATE food_source_read_grants SET status='revoked' WHERE source_id=?", [f.sourceId]
  ), "revoked source cannot remain authorized");
  await connection.query(
    "UPDATE food_source_read_grants SET status='revoked', revoked_at=NOW(), allow_read=0, allow_persist_evidence=0 WHERE source_id=?",
    [f.sourceId]
  );
  const insertEvidence = "INSERT INTO food_evidence (owner_user_id, subject_key, evidence_type, content_hash, payload_json, retention_until) VALUES (?, ?, 'external_source', ?, '{}', ?)";
  const cacheArgs = [f.userId, "b2:personal-cache", "d".repeat(64), new Date(Date.now() + 86400000)];
  await connection.query(insertEvidence, cacheArgs);
  await mustReject(connection.query(insertEvidence, cacheArgs), "personal cache must be idempotent in DB");
  const [historical] = await queryRows("SELECT foodName, foodSnapshotJson FROM mealItems WHERE id=?", [f.mealItemId]);
  assert.equal(historical.foodSnapshotJson, f.snapshot);
};
try {
  const [before] = await queryRows("SELECT COUNT(*) AS c FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='food_variants'");
  assert.equal(Number(before.c), 0, "test requires pre-V2 baseline schema");
  const fixture = await seed();
  await assertLegacy(fixture, false);
  const forwardStatements = await applyFile("../drizzle/0055_food_intelligence_v2_persistence.sql");
  await assertLegacy(fixture, true);
  await assertRequiredReadIndexes();
  const b2ForwardStatements = await applyFile("../drizzle/0056_food_v2_source_governance.sql");
  assert.equal(b2ForwardStatements, 6);
  const slotFixtures = await prepareCurrentSlotFixtures(connection, fixture);
  const slotChecks = await applyFile("../drizzle/0057_food_v2_current_slot_checks.sql");
  assert.equal(slotChecks, 3);
  await slotFixtures.verifySchemaAndRows(true);
  const revocationReceipt = await applyFile("../drizzle/0058_food_v2_personal_alias_revocation_receipt.sql");
  assert.equal(revocationReceipt, 2);
  const [receiptColumn] = await queryRows(
    "SELECT COUNT(*) AS c FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='user_food_aliases' AND column_name='revocation_request_hash' AND is_nullable='YES'",
  );
  assert.equal(Number(receiptColumn.c), 1);
  const [fabricatedReceipt] = await queryRows("SELECT COUNT(*) AS c FROM user_food_aliases WHERE revocation_request_hash IS NOT NULL");
  assert.equal(Number(fabricatedReceipt.c), 0, "existing aliases must not acquire receipts");
  // AUD-1302-026: database leaves unknown B1/legacy provenance unassigned.
  for (const table of ["food_nutrition_profiles", "food_portions", "food_aliases"]) {
    const [column] = await queryRows(
      "SELECT COLUMN_NAME AS column_name, IS_NULLABLE AS nullable, DATA_TYPE AS data_type FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name=? AND column_name='source_version'",
      [table]
    );
    assert.equal(column?.nullable, "YES", table + " must allow unproven legacy revision");
    assert.equal(column?.data_type, "varchar");
  }
  const [aliasFamily] = await connection.query(
    "INSERT INTO food_aliases (food_id, alias, normalized_alias, source_id) VALUES (?, 'Pão legado', 'pao legado', ?)",
    [fixture.foodId, fixture.sourceId],
  );
  const [unprovenAlias] = await queryRows(
    "SELECT source_version, food_id FROM food_aliases WHERE id=?", [aliasFamily.insertId],
  );
  assert.equal(unprovenAlias.source_version, null, "V1 alias revision must not be guessed");
  assert.equal(Number(unprovenAlias.food_id), fixture.foodId);
  // AUD-1302-020: test physical private ledger lifecycle on disposable TiDB.
  const [scopeCheck] = await queryRows("SELECT COUNT(*) AS c FROM food_personal_reconciliation_quarantine");
  assert.equal(Number(scopeCheck.c), 0);
  const expiry = new Date(Date.now() + 86400000);
  await connection.query(
    "INSERT INTO food_personal_reconciliation_quarantine (legacy_table, legacy_row_id, owner_user_id, scope, reason, retention_until) VALUES ('foods', ?, ?, 'user', 'personal_scope', ?)",
    [fixture.foodId, fixture.userId, expiry]
  );
  await mustReject(connection.query(
    "INSERT INTO food_personal_reconciliation_quarantine (legacy_table, legacy_row_id, owner_user_id, scope, reason, retention_until) VALUES ('foods', 987, ?, 'orphan', 'personal_scope', ?)",
    [fixture.userId, expiry]
  ), "owner and orphan scopes may not be mixed");
  const [privateRow] = await queryRows(
    "SELECT owner_user_id, scope, reason, retention_until FROM food_personal_reconciliation_quarantine WHERE legacy_table='foods' AND legacy_row_id=?",
    [fixture.foodId]
  );
  assert.equal(Number(privateRow.owner_user_id), fixture.userId);
  assert.equal(privateRow.scope, 'user');
  assert.equal(privateRow.reason, 'personal_scope');
  assert.ok(privateRow.retention_until);
  // No private exclusions are published into the shared review queue.
  const [shared] = await queryRows("SELECT COUNT(*) AS c FROM food_review_cases WHERE case_type='legacy_reconciliation_quarantine'");
  assert.equal(Number(shared.c), 0);
  // A user removed after quarantine must no longer be linkable via the ledger.
  const [throwawayUser] = await connection.query(
    "INSERT INTO users (openId, name, email) VALUES ('ci-foodv2-deleted', 'Temporary', 'deleted@example.invalid')"
  );
  await connection.query(
    "INSERT INTO food_personal_reconciliation_quarantine (legacy_table, legacy_row_id, owner_user_id, scope, reason, retention_until) VALUES ('foods', 999991, ?, 'user', 'personal_scope', ?)",
    [throwawayUser.insertId, expiry]
  );
  await connection.query("DELETE FROM users WHERE id=?", [throwawayUser.insertId]);
  const [deleted] = await queryRows(
    "SELECT COUNT(*) AS c FROM food_personal_reconciliation_quarantine WHERE legacy_table='foods' AND legacy_row_id=999991"
  );
  assert.equal(Number(deleted.c), 0, "private quarantine must cascade on user deletion");
  await assertB2SourceGovernance(fixture);
  await assertLegacyWritesAfterMigration(fixture);
  if (mode === "upgrade") {
    await slotFixtures.verifyCurrentRotation();
    await testReviewDeadlineRoundTrip(fixture);
    const { tsImport } = await import("tsx/esm/api");
    const { probeMaterialityRead } = await tsImport("./test-food-v2-materiality-tidb.ts", import.meta.url);
    await probeMaterialityRead(connection, fixture, process.env);
    const queueSnapshot = await probeSnapshot(process.env, uri =>
      mysql.createConnection({ uri, multipleStatements: false, connectTimeout: 5000 })
    );
    console.log(JSON.stringify({ event: "food_v2_queue_snapshot_diagnostic.passed", ...queueSnapshot }));
    await testUpgrade(fixture);
  } else {
    const revocationReversed = await applyFile("../drizzle/rollback/0058_food_v2_personal_alias_revocation_receipt.sql");
    assert.equal(revocationReversed, 2);
    const [remainingReceiptColumn] = await queryRows(
      "SELECT COUNT(*) AS c FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='user_food_aliases' AND column_name='revocation_request_hash'",
    );
    assert.equal(Number(remainingReceiptColumn.c), 0);
    const slotReversed = await applyFile("../drizzle/rollback/0057_food_v2_current_slot_checks.sql");
    assert.equal(slotReversed, 3);
    await slotFixtures.verifySchemaAndRows(false);
    const b2Reversed = await applyFile("../drizzle/rollback/0056_food_v2_source_governance.sql");
    assert.equal(b2Reversed, 6);
    const reversed = await applyFile("../drizzle/rollback/0055_food_intelligence_v2_persistence.sql");
    const [stillThere] = await queryRows("SELECT COUNT(*) AS c FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='food_variants'");
    assert.equal(Number(stillThere.c), 0);
    await assertLegacy(fixture, false);
    console.log(JSON.stringify({ event: "food_v2_migration_integration.passed", mode, forwardStatements, reversed }));
  }
} finally { await pool.end(); await connection.end(); }
