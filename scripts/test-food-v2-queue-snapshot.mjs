import assert from "node:assert/strict";

export const fixtureUrl = "mysql://root@127.0.0.1:4000/ci_foodv2_upgrade";
const table = "test_review_queue_snapshot_1309";
export function assertFixture(env) {
  assert.ok(env.DATABASE_URL === fixtureUrl &&
    env.FOOD_V2_TEST_MODE === "upgrade" &&
    env.FOOD_V2_TEST_DB_ISOLATED === "1",
    "snapshot test requires the exact disposable TiDB upgrade fixture");
}

const asOfMs = Date.parse("2026-03-11T12:00:00Z");
const cycleOpenedAtMs = asOfMs - 86_400_000;
const timeZone = "America/Sao_Paulo";
const weekStartDate = "2026-03-09";

function projectObservedPages(project, { header: [revision, demand], rows }) {
  const identity = { snapshotId: `test-revision-${revision}`, asOfMs };
  const observation = minutes => ({ ...identity, timeZone, weekStartDate, minutes });
  const coherent = new Set(rows.map(row => row.id)).size === rows.length &&
    rows.every(row => row.revision === revision);
  const caseSnapshot = coherent ? {
    ...identity,
    cases: rows.map(({ id, score }) => ({
      id, cycleOpenedAtMs, recordedDeadlineDate: null,
      factors: {
        affectedUsers90d: 99, occurrences90d: 99, scope: "personal",
        severity: score === 9 ? 5 : score === 5 ? 3 : 1,
        effort: [], readyEvidence: [],
      },
    })),
  } : null;
  const estimates = coherent ? {
    ...identity, timeZone, weekStartDate,
    cases: rows.map(({ id, score }) => ({ id, cycleOpenedAtMs, minutes: score })),
  } : null;
  return project({
    ...identity, timeZone, caseSnapshot,
    spentMinutesThisWeek: observation(48),
    outstandingDemandMinutes: demand === null ? null : observation(demand),
  }, estimates);
}

async function verifyCapacityProjection({ old, current, mixed }) {
  // SQL supplies revision, id, score and demand. Dates, impacts and spend
  // are fixture constants, not observations of the production queue.
  const { tsImport } = await import("tsx/esm/api");
  const { projectCapacityAlertPreviewForSnapshot: project } = await tsImport(
    "../server/modules/foodIntelligenceV2/reviewQueuePolicy.ts", import.meta.url
  );
  const oldPreview = projectObservedPages(project, old);
  const currentPreview = projectObservedPages(project, current);
  const mixedPreview = projectObservedPages(project, mixed);
  for (const [preview, basis, expectedIds] of [
    [oldPreview, "ordered_estimates", [3]],
    [currentPreview, "ordered_estimates", [2, 1]],
    [mixedPreview, "aggregate_only", []],
  ]) {
    assert.equal(preview.status, "overload_preview");
    assert.equal(preview.basis, basis);
    assert.deepEqual(preview.cases.map(row => row.id), expectedIds);
  }
  assert.equal(mixed.rows.length, current.rows.length);
}

async function verifyFixture(conn) {
  const [[meta]] = await conn.query(
    "SELECT DATABASE() AS databaseName, VERSION() AS serverVersion, CONNECTION_ID() AS connectionId"
  );
  assert.equal(meta.databaseName, "ci_foodv2_upgrade");
  assert.match(meta.serverVersion, /TiDB/i);
  assert.match(String(meta.connectionId), /^[1-9][0-9]*$/);
  return String(meta.connectionId);
}

export async function probeSnapshot(env, open) {
  assertFixture(env);
  let reader, writer, created = false, reading = false, writing = false;
  let releaseUncertain = false, primaryFailed = false, primary;
  const cleanupErrors = [];
  async function cleanupStep(label, action) {
    try { await action(); return true; }
    catch (cause) {
      cleanupErrors.push(new Error(label, { cause }));
      return false;
    }
  }
  try {
    reader = await open(fixtureUrl);
    writer = await open(fixtureUrl);
    assert.notEqual(await verifyFixture(reader), await verifyFixture(writer));

    await writer.query(`CREATE TABLE ${table} (id INT PRIMARY KEY, revision INT NOT NULL, score INT, demand INT)`);
    created = true;
    await writer.query(`INSERT INTO ${table} VALUES (0,1,NULL,NULL),(1,1,5,NULL),(2,1,5,NULL),(3,1,3,NULL)`);
    const readHeader = async () => {
      const [[header]] = await reader.query(`SELECT revision,demand FROM ${table} WHERE id=0`);
      return [header.revision, header.demand];
    };
    const readRows = async () => {
      const [rows] = await reader.query(`SELECT id,revision FROM ${table} WHERE id>0 ORDER BY score DESC,id`);
      return rows.map(row => [row.id, row.revision]);
    };

    const readPage = async (cursor, limit) => {
      const predicate = cursor ? " AND (score < ? OR (score = ? AND id > ?))" : "";
      const args = cursor ? [cursor.score, cursor.score, cursor.id, limit] : [limit];
      const [rows] = await reader.query(
        `SELECT id,revision,score FROM ${table} WHERE id>0${predicate} ORDER BY score DESC,id ASC LIMIT ?`,
        args
      );
      return rows;
    };
    const ids = rows => rows.map(row => row.id);

    const old = await readHeader();
    assert.deepEqual(old, [1,null]);
    await reader.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    reading = true;
    await reader.beginTransaction();
    assert.deepEqual(await readHeader(), old); // Establish the transaction snapshot.

    const first = await readPage(null, 1);
    assert.deepEqual(first.map(row => [row.id, row.revision, row.score]), [[1,1,5]]);
    const cursor = first[0];

    writing = true;
    await writer.beginTransaction();
    await writer.query(`UPDATE ${table} SET revision=2, score=CASE WHEN id=3 THEN 9 WHEN id=1 THEN 2 ELSE score END, demand=CASE WHEN id=0 THEN 31 ELSE demand END`);
    await writer.commit();
    writing = false;

    assert.deepEqual(await readRows(), [[1,1],[2,1],[3,1]]);
    assert.deepEqual(await readHeader(), old);
    const sameSnapshot = await readPage(cursor, 2);
    assert.deepEqual(ids(sameSnapshot), [2,3]); // Row 2 ties the cursor's score.
    assert.ok(sameSnapshot.every(row => row.revision === old[0]));
    assert.deepEqual(ids([...first, ...sameSnapshot]), [1,2,3]);
    reading = false;
    releaseUncertain = true;
    await reader.rollback();
    releaseUncertain = false;
    const current = await readHeader();
    assert.deepEqual(current, [2,31]);
    assert.deepEqual(await readRows(), [[3,2],[2,2],[1,2]]);
    // Negative control: the stale cursor can neither repair a duplicate nor recover
    // the case that moved before it. Do not present these mixed pages as one view.
    const mixed = await readPage(cursor, 2);
    assert.deepEqual(ids([...first, ...mixed]), [1,2,1]);
    assert.ok(mixed.every(row => row.revision === 2));
    const restarted = await readPage(null, 1);
    assert.deepEqual(ids(restarted), [3]);
    const resumedAfterRestart = await readPage(restarted[0], 2);
    assert.deepEqual(ids([...restarted, ...resumedAfterRestart]), [3,2,1]);
    assert.ok([...restarted, ...resumedAfterRestart].every(row => row.revision === 2));
    await verifyCapacityProjection({
      old: { header: old, rows: [...first, ...sameSnapshot] },
      current: { header: current, rows: [...restarted, ...resumedAfterRestart] },
      mixed: { header: current, rows: [...first, ...mixed] },
    });
    return { projectionMatchedSnapshot: true, oldRevision: 1, newRevision: 2, typedNullPreserved: true,
      pageTiePreserved: true, staleCursorRepeatedAndOmittedCase: true };
  } catch (error) {
    primaryFailed = true;
    primary = error;
    throw error;
  } finally {
    const readerSettled = !reading || await cleanupStep("reader rollback failed", () => reader.rollback());
    const writerSettled = !writing || await cleanupStep("writer rollback failed", () => writer.rollback());
    if (created) {
      if (!readerSettled || !writerSettled || releaseUncertain) {
        cleanupErrors.push(new Error("fixture cleanup deferred: discard the isolated fixture after uncertain rollback"));
      } else {
        await cleanupStep("fixture DROP failed: discard the isolated fixture", () => writer.query(`DROP TABLE ${table}`));
      }
    }
    if (reader) await cleanupStep("reader close failed", () => reader.end());
    if (writer) await cleanupStep("writer close failed", () => writer.end());
    if (cleanupErrors.length) {
      const errors = primaryFailed ? [primary, ...cleanupErrors] : cleanupErrors;
      throw new AggregateError(errors, "disposable queue snapshot cleanup incomplete");
    }
  }
}
