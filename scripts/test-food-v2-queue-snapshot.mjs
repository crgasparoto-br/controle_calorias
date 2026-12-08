import assert from "node:assert/strict";

export const fixtureUrl = "mysql://root@127.0.0.1:4000/ci_foodv2_upgrade";
const table = "test_review_queue_snapshot_1309";
export function assertFixture(env) {
  assert.ok(env.DATABASE_URL === fixtureUrl &&
    env.FOOD_V2_TEST_MODE === "upgrade" &&
    env.FOOD_V2_TEST_DB_ISOLATED === "1",
    "snapshot test requires the exact disposable TiDB upgrade fixture");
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
    await writer.query(`INSERT INTO ${table} VALUES (0,1,NULL,NULL),(1,1,5,NULL),(2,1,4,NULL),(3,1,3,NULL)`);
    const readHeader = async () => {
      const [[header]] = await reader.query(`SELECT revision,demand FROM ${table} WHERE id=0`);
      return [header.revision, header.demand];
    };
    const readRows = async () => {
      const [rows] = await reader.query(`SELECT id,revision FROM ${table} WHERE id>0 ORDER BY score DESC,id`);
      return rows.map(row => [row.id, row.revision]);
    };

    const old = await readHeader();
    assert.deepEqual(old, [1,null]);
    await reader.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    reading = true;
    await reader.beginTransaction();
    assert.deepEqual(await readHeader(), old); // Establish the transaction snapshot.

    writing = true;
    await writer.beginTransaction();
    await writer.query(`UPDATE ${table} SET revision=2, score=CASE WHEN id=3 THEN 9 ELSE score END, demand=CASE WHEN id=0 THEN 31 ELSE demand END`);
    await writer.commit();
    writing = false;

    assert.deepEqual(await readRows(), [[1,1],[2,1],[3,1]]);
    assert.deepEqual(await readHeader(), old);
    reading = false;
    releaseUncertain = true;
    await reader.rollback();
    releaseUncertain = false;
    assert.deepEqual(await readHeader(), [2,31]);
    assert.deepEqual(await readRows(), [[3,2],[1,2],[2,2]]);
    return { oldRevision: 1, newRevision: 2, typedNullPreserved: true };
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
