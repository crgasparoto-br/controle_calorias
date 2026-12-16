import assert from "node:assert/strict";

export const namedZone = "America/Havana";
export const witnesses = Object.freeze([
  Object.freeze({ key: "havana-first", utc: "2026-11-01 04:00:00", seconds: "1793505600" }),
  Object.freeze({ key: "havana-second", utc: "2026-11-01 05:00:00", seconds: "1793509200" }),
]);
const repeated = "2026-11-01 00:00:00";

function ordered(rows) {
  assert.equal(rows.length, witnesses.length);
  const byKey = new Map(rows.map(row => [row.key, row]));
  assert.equal(byKey.size, witnesses.length);
  return witnesses.map(({key}) => {
    assert.ok(byKey.has(key), "both exact fixture keys are required");
    return byKey.get(key);
  });
}

export function characterize(utcRows, namedRows) {
  const baseline = ordered(utcRows);
  assert.deepEqual(baseline.map(r => [r.civil, r.seconds]), witnesses.map(w => [w.utc, w.seconds]));
  const named = ordered(namedRows);
  assert.deepEqual(named.map(r => r.civil), [repeated, repeated], "the named SQL zone must actually repeat the clock label");
  const expected = witnesses.map(w => w.seconds);
  const observed = named.map(r => r.seconds);
  if (observed[0] === observed[1] && expected.includes(observed[0])) return "collapsed";
  assert.deepEqual(observed, expected, "unexpected epoch result");
  return "preserved";
}

// Called only by the loopback upgrade fixture. The injected reader opens and closes
// each isolated SQL session and asserts @@session.time_zone and CONNECTION_ID().
export async function observeNamedOverlap({ withSession, insert }) {
  const writerId = await insert(witnesses);
  assert.equal(typeof writerId, "string", "writer identity required");
  assert.ok(writerId, "writer identity required");
  const ids = new Set([writerId]);
  const safeRead = async (conn, id) => {
    assert.ok(!ids.has(id), "diagnostic requires new sessions");
    ids.add(id);
    const [rows] = await conn.execute(
      "SELECT case_key AS \x60key\x60, DATE_FORMAT(deadline_at, '%Y-%m-%d %H:%i:%s') AS civil, " +
      "CAST(UNIX_TIMESTAMP(deadline_at) AS CHAR) AS seconds FROM food_review_cases WHERE case_key IN (?, ?)",
      witnesses.map(w => w.key),
    );
    return rows;
  };
  const utc = await withSession("+00:00", safeRead);
  let zoned;
  try {
    zoned = await withSession(namedZone, safeRead);
  } catch (error) {
    // Reject every other I/O or comparison failure. Unsupported timezone must be
    // explicitly wrapped by the session adapter only at its SET statement.
    if (error?.name === "NamedZoneUnavailable"
        && error.cause?.code === "ER_UNKNOWN_TIME_ZONE") {
      return { state: "not_observed", zone: namedZone, reason: "zone-not-available" };
    }
    throw error;
  }
  return { state: characterize(utc, zoned), zone: namedZone, freshReaders: ids.size - 1 };
}
