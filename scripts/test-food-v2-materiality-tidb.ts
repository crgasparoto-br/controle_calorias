import assert from "node:assert/strict";
import type { Connection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { and, eq, exists, isNull } from "drizzle-orm";
import { QueryBuilder } from "drizzle-orm/mysql-core";
import { foods } from "../drizzle/schema";
import {
  foodAttributes as attributes,
  foodAttributeMateriality as materiality,
  foodAttributeMaterialityOverrides as overrides,
} from "../drizzle/food-intelligence-v2-schema";

/** Offline diagnostic projection: only explicitly global, ownerless, active families.
 * Does not read evidence payloads or prove license/source provenance; no caller may use
 * its result to decide nutrition, grant eligibility or relax release protections.
 */
export function materialitySnapshotQuery(foodId:number, attributeId:number) {
  if (![foodId,attributeId].every(n => Number.isSafeInteger(n) && n > 0)) {
    throw new RangeError("Materiality requires positive integer IDs");
  }
  const qb = new QueryBuilder();
  const hasOverride = exists(qb.select({foodId:overrides.foodId}).from(overrides).where(and(
    eq(overrides.foodId,foods.id), eq(overrides.attributeId,attributes.id), eq(overrides.status,"active"),
  )));
  const compiled = qb.select({
    attributeId:attributes.id, rowId:materiality.id, foodId:materiality.foodId,
    currentSlot:materiality.currentSlot, status:materiality.status, materiality:materiality.materiality,
    derivation:materiality.derivation, evidenceId:materiality.evidenceId,
    validFrom:materiality.validFrom, validTo:materiality.validTo, hasOverride,
  }).from(attributes).innerJoin(foods, and(
    eq(foods.id,foodId), eq(foods.scope,"global"), isNull(foods.ownerUserId), eq(foods.status,"active"),
  )).leftJoin(materiality, and(
    eq(materiality.foodId,foods.id), eq(materiality.attributeId,attributes.id), eq(materiality.currentSlot,1),
  )).where(and(eq(attributes.id,attributeId),eq(attributes.status,"active"),eq(attributes.isIndexed,1)))
    .orderBy(materiality.id).toSQL();
  // TiDB v8.5.1 rejected the prepared LIMIT parameter. The bound is a
  // fixed SQL literal, never input; all lookup values remain parameters.
  return { sql: compiled.sql + " limit 2", params: compiled.params };
}
export function decodeOverrideFlag(value:unknown):boolean|null {
  // EXISTS can arrive as numeric/boolean representation; do not coerce truthiness.
  if (value===0 || value===0n || value===false || value==="0") return false;
  if (value===1 || value===1n || value===true || value==="1") return true;
  return null;
}


/** Called only from the real migration harness after the upgraded fixture is loaded. */
export async function probeMaterialityRead(
  connection: Connection,
  existing: { userId: number },
  env: NodeJS.ProcessEnv,
): Promise<void> {
  if (env.FOOD_V2_TEST_DB_ISOLATED !== "1" || env.FOOD_V2_TEST_MODE !== "upgrade" ||
      env.DATABASE_URL !== "mysql://root@127.0.0.1:4000/ci_foodv2_upgrade") {
    throw new Error("Materiality probe requires the exact disposable upgrade fixture.");
  }
  const [[server]] = await connection.query<RowDataPacket[]>(
    "SELECT DATABASE() AS schemaName, TIDB_VERSION() AS serverVersion",
  );
  assert.equal(server?.schemaName, "ci_foodv2_upgrade");
  assert.ok(typeof server?.serverVersion === "string" && server.serverVersion.trim().length > 0);
  const insert = async (sql: string, params: (number|string|null)[]) => {
    const [result] = await connection.execute<ResultSetHeader>(sql, params);
    assert.ok(Number.isSafeInteger(result.insertId) && result.insertId > 0);
    return result.insertId;
  };
  const codes = ["ci-materiality-global", "ci-materiality-other", "ci-materiality-personal", "ci-materiality-unknown", "ci-materiality-owned-global"];
  const addFood = (code: string, scope: "global"|"user"|null, owner: number|null) =>
    insert("INSERT INTO foods (name,normalized_name,scope,owner_user_id,calories_kcal_per_100g,protein_grams_per_100g,carbs_grams_per_100g,fat_grams_per_100g) VALUES (?,?, ?,?,1,0,0,0)", [code,code,scope,owner]);
  const select = async (foodId: number, attrId: number) => {
    const { sql, params } = materialitySnapshotQuery(foodId, attrId);
    const [rows] = await connection.execute<RowDataPacket[]>({sql, rowsAsArray:true}, params);
    return rows.map(row => [row[1],row[6],decodeOverrideFlag(row[10])]);
  };
  await connection.beginTransaction();
  try {
    const good = await addFood(codes[0], "global", null);
    const other = await addFood(codes[1], "global", null);
    const personal = await addFood(codes[2], "user", existing.userId);
    const ambiguous = await addFood(codes[3], null, null);
    const ownedGlobal = await addFood(codes[4], "global", existing.userId);
    const attr = await insert("INSERT INTO food_attributes (code,label,value_kind,is_indexed) VALUES (?,?,'enumerated',1)",
      ["ci-read-materiality","CI materiality"]);
    const addRow = (food: number, slot: number|null, derivation: string) =>
      insert("INSERT INTO food_attribute_materiality (food_id,attribute_id,current_slot,status,materiality,derivation) VALUES (?,?,?,'verified','informational',?)", [food,attr,slot,derivation]);
    const addOverride = (food: number, status: string, slot: number|null) =>
      insert("INSERT INTO food_attribute_materiality_overrides (food_id,attribute_id,materiality,justification,author,status,current_slot) VALUES (?,?,'identity','synthetic CI scenario','ci-test',?,?)", [food,attr,status,slot]);
    await addRow(good,null,"from_variants");
    const row = await addRow(good,1,"from_profile_divergence");
    await addRow(other,1,"from_variants");
    await addRow(personal,1,"from_variants");
    await addRow(ownedGlobal,1,"from_variants");
    await addOverride(other,"active",1);
    await addOverride(good,"revoked",null);
    assert.deepEqual(await select(personal,attr),[]);
    assert.deepEqual(await select(ambiguous,attr),[]);
    assert.deepEqual(await select(ownedGlobal,attr),[]);
    assert.deepEqual(await select(good,attr),[[row,"from_profile_divergence",false]]);
    await addOverride(good,"active",1);
    assert.deepEqual(await select(good,attr),[[row,"from_profile_divergence",true]]);
  } finally {
    // DML only; never commit diagnostic rows into the rest of the existing suite.
    await connection.rollback();
  }
  const [[remaining]] = await connection.query<RowDataPacket[]>(
    "SELECT COUNT(*) AS n FROM food_attributes WHERE code = 'ci-read-materiality'",
  );
  assert.equal(Number(remaining?.n), 0);
  const [[remainingFoods]] = await connection.execute<RowDataPacket[]>(
    "SELECT COUNT(*) AS n FROM foods WHERE name IN (?,?,?,?,?)", codes,
  );
  assert.equal(Number(remainingFoods?.n), 0);
  console.log(JSON.stringify({ event:"food_v2_materiality_read_diagnostic.passed", assertions:7, rollback:true }));
}
