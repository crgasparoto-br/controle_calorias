import assert from "node:assert/strict";

// Candidate test-only SELECT. All witnesses are synthetic and the caller owns
// the same verified disposable upgrade session for this entire probe.
const keys = Object.freeze(["havana-first", "havana-second", "havana-null"]);
export const cutoffs = Object.freeze([
  ["2026-11-01 03:59:59", []],
  ["2026-11-01 04:00:00", [keys[0]]],
  ["2026-11-01 04:30:00", [keys[0]]],
  ["2026-11-01 04:59:59", [keys[0]]],
  ["2026-11-01 05:00:00", keys.slice(0, 2)],
  ["2026-11-01 05:00:01", keys.slice(0, 2)],
].map(([instant, selected]) => Object.freeze([instant, Object.freeze(selected)])));
const PROVE = "SELECT @@session.time_zone AS zone, CONNECTION_ID() AS id";
const QUERY =
  "SELECT case_key FROM food_review_cases WHERE case_key IN (?, ?, ?) " +
  "AND deadline_at IS NOT NULL AND deadline_at <= CAST(? AS DATETIME)";

export async function assertDisposableUtcCutoff(conn, expectedId) {
  assert.equal(typeof expectedId, "string");
  assert.match(expectedId, /^[1-9][0-9]*$/);
  const verify = async () => {
    const [session] = await conn.query(PROVE);
    assert.ok(Array.isArray(session) && session.length === 1, "one session required");
    assert.equal(session[0].zone, "+00:00", "verified UTC session required");
    assert.equal(String(session[0].id), expectedId, "same SQL connection required");
  };
  for (const [cutoff, want] of cutoffs) {
    await verify();
    const [rows] = await conn.execute(QUERY, [...keys, cutoff]);
    await verify();
    assert.ok(Array.isArray(rows));
    const selected = rows.map(x => x.case_key);
    assert.equal(new Set(selected).size, selected.length, "duplicate key");
    assert.deepEqual(selected.sort(), want.slice().sort(), "exact selected fixture keys at " + cutoff);
  }
}


const sessionSQL = "SELECT @@session.time_zone AS zone, CONNECTION_ID() AS id";
const metadataSQL = "SELECT DATA_TYPE AS kind, DATETIME_PRECISION AS fsp, IS_NULLABLE AS nullable " +
  "FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?";
const echoSQL = "SELECT DATE_FORMAT(CAST(? AS DATETIME(3)), '%Y-%m-%d %H:%i:%s.%f') AS bound";
const selectSQL = "SELECT case_key FROM food_review_cases WHERE case_key IN (?, ?, ?) " +
  "AND deadline_at IS NOT NULL AND deadline_at <= CAST(? AS DATETIME(3))";

const cases = [
  ["2026-11-01 04:59:59.999", [keys[0]]],
  ["2026-11-01 05:00:00.000", keys.slice(0, 2)],
  ["2026-11-01 05:00:00.001", keys.slice(0, 2)],
];

// Test-only: caller has guarded the disposable upgrade DB and seeded exactly
// the named witnesses; never called with production credentials.
export async function probeFractionalDeadline(conn, connectionId) {
  assert.match(connectionId, /^[1-9][0-9]*$/);
  const verifySession = async () => {
    const [rows] = await conn.query(sessionSQL);
    assert.equal(rows.length, 1, "one session row");
    assert.equal(rows[0].zone, "+00:00", "UTC session");
    assert.equal(String(rows[0].id), connectionId, "same connection");
  };
  await verifySession();
  const [metadata] = await conn.execute(metadataSQL, ["food_review_cases", "deadline_at"]);
  assert.equal(metadata.length, 1, "one column metadata row");
  assert.equal(metadata[0].kind, "timestamp", "TIMESTAMP metadata");
  assert.ok(metadata[0].fsp === 0 || metadata[0].fsp === "0", "expected whole-second column precision");
  assert.equal(metadata[0].nullable, "YES", "expected nullable column");
  await verifySession();
  for (const [cutoff, expected] of cases) {
    const [echo] = await conn.execute(echoSQL, [cutoff]);
    assert.equal(echo.length, 1, "one echo row");
    assert.equal(echo[0].bound, cutoff + "000", "CAST echo must preserve cutoff milliseconds");
    await verifySession();
    const [out] = await conn.execute(selectSQL, [...keys, cutoff]);
    await verifySession();
    const selected = out.map(row => row.case_key);
    assert.equal(new Set(selected).size, selected.length, "unexpected duplicate selected key");
    assert.deepEqual(selected.sort(), expected.slice().sort(), "mismatched exact selection at " + cutoff);
  }
  return { cutoffs: cases.length, precision: 3, deadlinePrecision: 0 };
}

// Compare the actual bound driver value and selection for the two parameter
// representations. The worker holds server timezone fixed at UTC and changes
// only the client timezone. No production connection or Date policy implied.
const bindFixture = "mysql://root@127.0.0.1:4000/ci_foodv2_upgrade";
const hostZones = Object.freeze(["UTC", "America/Sao_Paulo"]);
const shiftClock = (stamp, hours) =>
  new Date(Date.parse(stamp.replace(" ", "T") + "Z") + hours * 3600000)
    .toISOString().slice(0,-1).replace("T", " ");
export async function probeDeadlineDriverBinding(mysql, env) {
  assert.ok(env.FOOD_V2_TEST_DB_ISOLATED === "1" &&
    env.FOOD_V2_TEST_MODE === "upgrade" && env.DATABASE_URL === bindFixture,
  "deadline binding probe requires the exact isolated upgrade fixture");
  assert.ok(hostZones.includes(env.TZ) && process.env.TZ === env.TZ,
    "deadline binding probe requires a controlled worker timezone");
  const hostShift = env.TZ === "America/Sao_Paulo" ? -3 : 0;
  assert.equal(new Date("2026-11-01T05:00:00.000Z").getTimezoneOffset(), hostShift === 0 ? 0 : -hostShift * 60,
    "unexpected host offset at the fixture instant");
  const ids = new Set();
  for (const clientZone of ["local", "Z"]) {
    const conn = await mysql.createConnection({ uri: bindFixture, multipleStatements: false, timezone: clientZone });
    try {
      await conn.query("SET SESSION time_zone = ?", ["+00:00"]);
      const [[first]] = await conn.query(sessionSQL);
      const id = String(first.id);
      assert.match(id, /^[1-9][0-9]*$/);
      assert.ok(!ids.has(id), "the driver modes must use distinct sessions");
      ids.add(id);
      const verify = async () => {
        const [rows] = await conn.query(sessionSQL);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].zone, "+00:00", "database session must remain UTC");
        assert.equal(String(rows[0].id), id, "database session changed");
      };
      for (const [cutoff, selected] of cases) {
        for (const asDate of [false, true]) {
          const param = asDate ? new Date(cutoff.replace(" ", "T") + "Z") : cutoff;
          const shift = asDate && clientZone === "local" ? hostShift : 0;
          await verify();
          const [echo] = await conn.execute(echoSQL, [param]);
          assert.equal(echo.length, 1);
          assert.equal(echo[0].bound, shiftClock(cutoff, shift) + "000",
            "wrong cutoff bound for driver mode " + clientZone);
          const [rows] = await conn.execute(selectSQL, [...keys, param]);
          await verify();
          const actual = rows.map(r => r.case_key);
          assert.equal(new Set(actual).size, actual.length, "duplicate fixture");
          assert.deepEqual(actual.sort(), (shift === 0 ? selected.slice() : []).sort(),
            "wrong fixture selection for driver mode " + clientZone);
        }
      }
    } finally { await conn.end(); }
  }
  return { hostZone: env.TZ, sessionZone: "+00:00", samples: 12, freshReaders: ids.size };
}

// Observe the default application adapter, only inside the verified CI worker.
const runtimeFixtureUrl = "mysql://root@127.0.0.1:4000/ci_foodv2_upgrade";
const runtimeSamples = new Map([
  ["ci-foodv2:deadline:spring", "spring"],
  ["ci-foodv2:deadline:fall", "fall"],
]);
const expected = new Map([
  ["ci-foodv2:deadline:spring", Date.parse("2026-03-15T04:00:00Z")],
  ["ci-foodv2:deadline:fall", Date.parse("2026-11-09T05:00:00Z")],
  ["ci-foodv2:deadline:missing", null],
]);
function assertRuntimeDeadlineFixture(env) {
  assert.ok(env.DATABASE_URL === runtimeFixtureUrl && env.FOOD_V2_TEST_DB_ISOLATED === "1" &&
    env.FOOD_V2_TEST_MODE === "upgrade" && ["UTC", "America/Sao_Paulo"].includes(env.TZ) &&
    env.TZ === process.env.TZ && env.TIDB_ENABLE_SSL === "false",
    "runtime diagnostic requires the exact isolated non-TLS upgrade fixture");
}
export async function observeRuntimeDeadline(env, openReader) {
  assertRuntimeDeadlineFixture(env);
  const reader = await openReader();
  try {
    const observations = [];
    for (let i = 0; i < 2; i += 1) {
      const snapshot = await reader.readPinnedReadOnly([...expected.keys()]);
      assert.ok(typeof snapshot.zone === "string" && snapshot.zone.length > 0);
      assert.match(String(snapshot.connectionId), /^[1-9][0-9]*$/);
      assert.equal(snapshot.schema, "ci_foodv2_upgrade");
      assert.equal(snapshot.rows.length, expected.size);
      const seen = new Set();
      const samples = new Map();
      for (const row of snapshot.rows) {
        assert.ok(expected.has(row.key) && !seen.has(row.key), "unexpected or duplicate key");
        seen.add(row.key);
        const baseline = expected.get(row.key);
        if (baseline === null) {
          assert.equal(row.deadline, null);
          assert.equal(row.serverEpochMs, null);
          continue;
        }
        assert.equal(row.serverEpochMs, baseline);
        assert.ok(row.deadline instanceof Date && Number.isFinite(row.deadline.getTime()));
        samples.set(row.key, row.deadline.getTime() - baseline);
      }
      const namedShiftsMs = Object.fromEntries([...runtimeSamples].map(([key, label]) => [label, samples.get(key)]));
      observations.push({ zone: snapshot.zone, id: String(snapshot.connectionId), namedShiftsMs });
    }
    return { sessionZones: observations.map(x => x.zone), sessionIdsDistinct: observations[0].id !== observations[1].id,
      shiftsMs: observations.map(x => Object.values(x.namedShiftsMs)),
      namedShiftsMs: observations.map(x => x.namedShiftsMs),
      typedNullPreserved: true };
  } finally {
    await reader.close();
  }
}


export function createRuntimeReader(db, table, sql, inArray) {
  assert.ok(db && typeof db.select === "function" && typeof db.$client?.end === "function", "unexpected disposable adapter shape");
  return {
    async readPinnedReadOnly(keys) {
      // Observe session metadata in the same typed SELECT as the fixture rows.
      // Pool reuse is an observation, not a guarantee. Do not set time_zone.
      const rows = await db.select({
        key: table.caseKey,
        deadline: table.deadlineAt,
        serverEpochMs: sql`CAST(UNIX_TIMESTAMP(${table.deadlineAt}) * 1000 AS CHAR)`,
        zone: sql`@@session.time_zone`,
        connectionId: sql`CAST(CONNECTION_ID() AS CHAR)`,
        schema: sql`DATABASE()`,
      }).from(table).where(inArray(table.caseKey, keys));
      assert.ok(rows.length > 0, "missing read-back fixtures");
      const { zone, connectionId, schema } = rows[0];
      return { zone, connectionId, schema, rows: rows.map(row => {
        assert.deepEqual([row.zone, row.connectionId, row.schema], [zone, connectionId, schema]);
        const stamp = row.serverEpochMs;
        assert.ok(stamp === null || typeof stamp === "string" && /^-?[0-9]+(?:\.0+)?$/.test(stamp), "expected exact epoch text");
        const serverEpochMs = stamp === null ? null : Number(stamp);
        assert.ok(serverEpochMs === null || Number.isSafeInteger(serverEpochMs));
        return { key: row.key, deadline: row.deadline, serverEpochMs };
      }) };
    },
    close: () => db.$client.end(),
  };
}

export async function probeDeadlineRuntimeAdapter(env = process.env) {
  return observeRuntimeDeadline(env, async () => {
    assert.equal(env, process.env, "real reader must use the checked worker environment");
    const [{ inArray, sql }, { tsImport }] = await Promise.all([import("drizzle-orm"), import("tsx/esm/api")]);
    const { foodReviewCases } = await tsImport("../drizzle/food-intelligence-v2-schema.ts", import.meta.url);
    const { getConfiguredBillingDbProvider } = await tsImport("../server/repositories/billingRepositorySupport.ts", import.meta.url);
    const { getDb } = await tsImport("../server/db.ts", import.meta.url);
    assert.equal(getConfiguredBillingDbProvider(), null, "outside default adapter scope");
    assertRuntimeDeadlineFixture(process.env); // Recheck after module initialization.
    const db = await getDb();
    return createRuntimeReader(db, foodReviewCases, sql, inArray);
  });
}
