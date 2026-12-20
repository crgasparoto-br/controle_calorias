import type { Pool, PoolConnection } from "mysql2/promise";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import type { PersonalAliasCreationTx } from "./personalAliasAcquisition";

type Binding = Pick<NonNullable<Awaited<ReturnType<PersonalAliasCreationTx["readRequest"]>>>,
  "fingerprint" | "receipt"> & Readonly<{ aliasId: number }>;

type LockedPorts = Pick<PersonalAliasCreationTx, "readProof" | "isEligibleVariant" | "recordRequest"> & {
  readBinding(holderId: number, key: string): Promise<Binding | null>;
};

/** Inactive: callers must supply the existing proof authority and durable request store.
 * The factory receives the same holder-locked connection for every port.
 */
export async function withPersonalAliasTiDB<T>(
  pool: Pick<Pool, "getConnection">,
  holderId: number,
  lockedPorts: (connection: PoolConnection) => LockedPorts,
  run: (tx: PersonalAliasCreationTx) => Promise<T>,
): Promise<T> {
  const c = await pool.getConnection();
  let reusable = false;
  try {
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
        const binding = await ports.readBinding(user, key);
        if (binding === null) return null;
        if (binding.aliasId !== binding.receipt.aliasId) throw new Error("personal-alias-create: inconsistent request binding");
        const [[row]] = await c.execute<RowDataPacket[]>(
          "SELECT status FROM user_food_aliases WHERE id=? AND user_id=? FOR UPDATE", [binding.aliasId, user]);
        if (row?.status !== "active" && row?.status !== "revoked") {
          throw new Error("personal-alias-create: unresolved request binding");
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
          target.normalizedAlias,new Date(Math.floor(at / 1000) * 1000)]);
        const [[r]] = await c.execute<RowDataPacket[]>(`SELECT id,user_id,food_variant_id,alias,normalized_alias,
          source,confidence,status,current_slot,created_at,confirmed_at FROM user_food_aliases
          WHERE id=? AND user_id=? FOR UPDATE`, [w.insertId,holderId]);
        if (!r || r.status !== "active" || r.current_slot !== 1) throw new Error("personal-alias-create: invalid alias readback");
        return { id:r.id, holderId:r.user_id, variantId:r.food_variant_id, alias:r.alias,
          normalizedAlias:r.normalized_alias, source:r.source, confidence:r.confidence,
          confirmedAtMs:r.confirmed_at.valueOf(), createdAtMs:r.created_at.valueOf() };
      },
      async insertEvidence(e) {
        requireHolder(e.holderId);
        const [w] = await c.execute<ResultSetHeader>(`INSERT INTO food_evidence
          (subject_key,food_variant_id,evidence_type,owner_user_id,content_hash,payload_json,captured_at,retention_until)
          VALUES(?,?,'user_correction',?,?,?,?,?)`, [e.subjectKey,e.variantId,holderId,e.contentHash,e.payloadJson,
          new Date(e.capturedAtMs),new Date(e.retentionUntilMs)]);
        return w.insertId;
      },
      async recordRequest(user, key, fingerprint, receipt) {
        requireHolder(user);
        await ports.recordRequest(user,key,fingerprint,receipt);
      },
    };
    const result = await run(tx);
    await c.commit();
    reusable = true;
    return result;
  } catch (error) {
    try { await c.rollback(); } catch {
      // A connection with unknown transaction state must not return to the pool.
    }
    throw error;
  } finally {
    if (reusable) c.release();
    else c.destroy();
  }
}
