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
