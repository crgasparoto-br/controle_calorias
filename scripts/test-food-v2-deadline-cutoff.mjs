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
