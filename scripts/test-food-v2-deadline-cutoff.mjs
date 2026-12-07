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
