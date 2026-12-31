import type { Pool, PoolConnection } from "mysql2/promise";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { readExactMySqlScalar } from "../../_core/mysql2ScalarResult";
import type { PersonalAliasCreationTx, PersonalAliasSuccessorTx } from "./personalAliasAcquisition";
import { personalAliasRevision } from "./personalAliasRevocation";

type Binding = Pick<NonNullable<Awaited<ReturnType<PersonalAliasCreationTx["readRequest"]>>>,
  "fingerprint" | "receipt"> & Readonly<{ aliasId: number }>;

type LockedPorts = Pick<PersonalAliasCreationTx, "readProof" | "isEligibleVariant" | "recordRequest"> & {
  readBinding(holderId: number, key: string): Promise<Binding | null>;
};

/** TIMESTAMP columns store seconds. Send UTC text, never a Date interpreted by the driver. */
function utcTimestampText(ms: number) {
  if (!Number.isSafeInteger(ms)) throw new Error("personal-alias-create: invalid timestamp");
  const iso = new Date(ms).toISOString();
  if (iso.length !== 24) throw new Error("personal-alias-create: invalid timestamp");
  return iso.slice(0, 23).replace("T", " ");
}

function readEpochMs(value: unknown): number {
  const seconds = typeof value === "number" ? value :
    typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  const ms = seconds * 1000;
  if (!Number.isSafeInteger(seconds) || !Number.isSafeInteger(ms) || seconds < 0) {
    throw new Error("personal-alias-create: invalid timestamp readback");
  }
  return ms;
}

/** Inactive: callers must supply the existing proof authority and durable request store.
 * The factory receives the same holder-locked connection for every port.
 */
export async function withPersonalAliasTiDB<T>(
  pool: Pick<Pool, "getConnection">,
  holderId: number,
  lockedPorts: (connection: PoolConnection) => LockedPorts,
  run: (tx: PersonalAliasCreationTx) => Promise<T>,
): Promise<T> {
  return withLockedPersonalAliasTransaction(pool, holderId, lockedPorts, run, true);
}

type SuccessorLockedPorts = LockedPorts & Pick<PersonalAliasSuccessorTx, "readSuccessorProof">;

/** Inactive opt-in using the very same transaction and request store as first
 * acquisition. No inference of a predecessor from legacy IDs or a "latest"
 * row: multiple historical rows require an approved durable lineage model. */
export async function withPersonalAliasSuccessorTiDB<T>(
  pool: Pick<Pool, "getConnection">,
  holderId: number,
  lockedPorts: (connection: PoolConnection) => SuccessorLockedPorts,
  run: (tx: PersonalAliasSuccessorTx) => Promise<T>,
): Promise<T> {
  // Preserve the configured authority callbacks for this transaction; the
  // returned proof and binding are copied at the read boundary.
  const boundPorts = (connection: PoolConnection): SuccessorLockedPorts => {
    const ports = lockedPorts(connection);
    return Object.freeze({
      readBinding: ports.readBinding.bind(ports),
      readProof: ports.readProof.bind(ports),
      readSuccessorProof: ports.readSuccessorProof.bind(ports),
      isEligibleVariant: ports.isEligibleVariant.bind(ports),
      recordRequest: ports.recordRequest.bind(ports),
    });
  };
  return withLockedPersonalAliasTransaction(pool, holderId, boundPorts, (tx, c, ports) => run({
    ...tx,
    async readSingleRevokedPredecessor(target) {
      if (target.holderId !== holderId) throw new Error("personal-alias-create: holder mismatch");
      const [rows] = await c.execute<RowDataPacket[]>(`SELECT id,user_id,food_variant_id,alias,normalized_alias,
        source,confidence,status,current_slot,revocation_request_hash,
        UNIX_TIMESTAMP(created_at) AS created_seconds,UNIX_TIMESTAMP(confirmed_at) AS confirmed_seconds,
        UNIX_TIMESTAMP(revoked_at) AS revoked_seconds FROM user_food_aliases
        WHERE user_id=? AND normalized_alias=? LIMIT 2 FOR UPDATE`, [holderId,target.normalizedAlias]);
      if (rows.length !== 1) return null;
      const row = rows[0];
      if (row.id !== target.predecessorAliasId || row.user_id !== holderId ||
          row.alias !== target.alias || row.normalized_alias !== target.normalizedAlias || row.source !== "user_confirmed" ||
          row.status !== "revoked" || row.current_slot !== null || row.confirmed_seconds === null ||
          row.revoked_seconds === null || row.revocation_request_hash !== target.predecessorRevocationHash) return null;
      const confirmedAtMs = readEpochMs(row.confirmed_seconds);
      const revokedAtMs = readEpochMs(row.revoked_seconds);
      const revision = personalAliasRevision({
        id: row.id, userId: row.user_id, foodVariantId: row.food_variant_id, alias: row.alias,
        normalizedAlias: row.normalized_alias, source: row.source, confidence: row.confidence,
        confirmedAt: new Date(confirmedAtMs), createdAt: new Date(readEpochMs(row.created_seconds)),
      });
      if (revision !== target.predecessorAliasRevision || revokedAtMs < confirmedAtMs) return null;
      return { revokedAtMs };
    },
    async readSuccessorProof(target) {
      if (target.holderId !== holderId) throw new Error("personal-alias-create: holder mismatch");
      return ports.readSuccessorProof(target);
    },
  }), true);
}

async function withLockedPersonalAliasTransaction<T, P extends LockedPorts>(
  pool: Pick<Pool, "getConnection">,
  holderId: number,
  lockedPorts: (connection: PoolConnection) => P,
  run: (tx: PersonalAliasCreationTx, connection: PoolConnection, ports: P) => Promise<T>,
  snapshotBindings = false,
): Promise<T> {
  const c = await pool.getConnection();
  let reusable = false;
  let mayHaveTransaction = false;
  try {
    if (readExactMySqlScalar(await c.execute("SELECT @@session.time_zone AS zone", []), "zone") !== "+00:00") {
      throw new Error("personal-alias-create: explicit UTC session required");
    }
    mayHaveTransaction = true; // BEGIN may reach the server before an error is observed.
    await c.query("BEGIN PESSIMISTIC");
    const [[actor]] = await c.execute<RowDataPacket[]>("SELECT id FROM users WHERE id=? FOR UPDATE", [holderId]);
    if (actor?.id !== holderId) throw new Error("personal-alias-create: missing holder");
    const ports = lockedPorts(c);
    const requireHolder = (id: number) => {
      if (id !== holderId) throw new Error("personal-alias-create: holder mismatch");
    };
    const tx: PersonalAliasCreationTx = {
      async readRequest(user, key) {
        requireHolder(user);
        const returned = await ports.readBinding(user, key);
        if (returned === null) return null;
        const binding = snapshotBindings
          ? Object.freeze({ ...returned, receipt:Object.freeze({ ...returned.receipt }) })
          : returned;
        if (binding.aliasId !== binding.receipt.aliasId) throw new Error("personal-alias-create: inconsistent request binding");
        const [[row]] = await c.execute<RowDataPacket[]>(`SELECT id,user_id,food_variant_id,alias,
          normalized_alias,source,confidence,status,UNIX_TIMESTAMP(created_at) AS created_seconds,
          UNIX_TIMESTAMP(confirmed_at) AS confirmed_seconds FROM user_food_aliases
          WHERE id=? AND user_id=? FOR UPDATE`, [binding.aliasId, user]);
        if (row?.status !== "active" && row?.status !== "revoked") {
          throw new Error("personal-alias-create: unresolved request binding");
        }
        // Validate only the immutable confirmation identity, not mutable
        // lifecycle timestamps or evidence that may no longer be retained.
        const revision = row.source === "user_confirmed" && row.confirmed_seconds != null
          ? personalAliasRevision({
              id: row.id, userId: row.user_id, foodVariantId: row.food_variant_id,
              alias: row.alias, normalizedAlias: row.normalized_alias, source: row.source,
              confidence: row.confidence, confirmedAt: new Date(readEpochMs(row.confirmed_seconds)),
              createdAt: new Date(readEpochMs(row.created_seconds)),
            })
          : null;
        if (row.id !== binding.aliasId || row.user_id !== user ||
            row.food_variant_id !== binding.receipt.variantId ||
            revision === null || revision !== binding.receipt.aliasRevision) {
          throw new Error("personal-alias-create: inconsistent replay alias");
        }
        return { fingerprint: binding.fingerprint, state: row.status, receipt: binding.receipt };
      },
      async readExistingAlias(user, normalized) {
        requireHolder(user);
        const [[row]] = await c.execute<RowDataPacket[]>(`SELECT id FROM user_food_aliases
          WHERE user_id=? AND normalized_alias=? LIMIT 1 FOR UPDATE`, [user, normalized]);
        return !!row;
      },
      async readProof(target) {
        requireHolder(target.holderId);
        return ports.readProof(target);
      },
      async isEligibleVariant(id, revision) { return ports.isEligibleVariant(id, revision); },
      async insertAndReadAlias(target, at) {
        requireHolder(target.holderId);
        const [w] = await c.execute<ResultSetHeader>(`INSERT INTO user_food_aliases
          (user_id,food_variant_id,alias,normalized_alias,source,confirmed_at)
          VALUES(?,?,?,?,'user_confirmed',?)`, [holderId,target.variantId,target.alias,
          target.normalizedAlias,utcTimestampText(Math.floor(at / 1000) * 1000)]);
        const [[r]] = await c.execute<RowDataPacket[]>(`SELECT id,user_id,food_variant_id,alias,normalized_alias,
          source,confidence,status,current_slot,UNIX_TIMESTAMP(created_at) AS created_seconds,
          UNIX_TIMESTAMP(confirmed_at) AS confirmed_seconds FROM user_food_aliases
          WHERE id=? AND user_id=? FOR UPDATE`, [w.insertId,holderId]);
        if (!r || r.status !== "active" || r.current_slot !== 1) throw new Error("personal-alias-create: invalid alias readback");
        return { id:r.id, holderId:r.user_id, variantId:r.food_variant_id, alias:r.alias,
          normalizedAlias:r.normalized_alias, source:r.source, confidence:r.confidence,
          confirmedAtMs:readEpochMs(r.confirmed_seconds), createdAtMs:readEpochMs(r.created_seconds) };
      },
      async insertEvidence(e) {
        requireHolder(e.holderId);
        // TIMESTAMP(0) cannot represent a fractional deadline. Do not let
        // implicit rounding extend (or otherwise change) the authorized value.
        if (e.retentionUntilMs % 1000 !== 0) {
          throw new Error("personal-alias-create: unrepresentable evidence retention");
        }
        const [w] = await c.execute<ResultSetHeader>(`INSERT INTO food_evidence
          (subject_key,food_variant_id,evidence_type,owner_user_id,content_hash,payload_json,captured_at,retention_until)
          VALUES(?,?,'user_correction',?,?,?,?,?)`, [e.subjectKey,e.variantId,holderId,e.contentHash,e.payloadJson,
          utcTimestampText(e.capturedAtMs),utcTimestampText(e.retentionUntilMs)]);
        const insertedId = w.insertId;
        if (!Number.isSafeInteger(insertedId) || insertedId <= 0) {
          throw new Error("personal-alias-create: missing evidence ID");
        }
        const [[stored]] = await c.execute<RowDataPacket[]>(`SELECT
          UNIX_TIMESTAMP(captured_at) AS captured_seconds,
          UNIX_TIMESTAMP(retention_until) AS retained_seconds
          FROM food_evidence WHERE id=? AND owner_user_id=? FOR UPDATE`, [insertedId, holderId]);
        if (!stored || readEpochMs(stored.captured_seconds) !== e.capturedAtMs
          || readEpochMs(stored.retained_seconds) !== e.retentionUntilMs) {
          throw new Error("personal-alias-create: inconsistent evidence timestamps");
        }
        return snapshotBindings ? insertedId : w.insertId;
      },
      async recordRequest(user, key, fingerprint, receipt) {
        requireHolder(user);
        await ports.recordRequest(user,key,fingerprint,receipt);
      },
    };
    const result = await run(tx, c, ports);
    await c.commit();
    reusable = true;
    return result;
  } catch (error) {
    try { if (mayHaveTransaction) await c.rollback(); } catch {
      // A connection with unknown transaction state must not return to the pool.
    }
    throw error;
  } finally {
    if (reusable) c.release();
    else c.destroy();
  }
}
