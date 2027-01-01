import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { createPool } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { foodEvidence, userFoodAliases } from "../../../drizzle/food-intelligence-v2-schema";
import { normalizeFoodName } from "../../../scripts/import-foods/normalize_food_name";
import { createConfirmedSuccessorPrivateAlias, createFirstPrivateAlias, type CreateProof, type CreationReceipt, type PersonalAliasCreationTx, type PersonalAliasSuccessorTx, type SuccessorProof } from "./personalAliasAcquisition";
import { withPersonalAliasSuccessorTiDB, withPersonalAliasTiDB } from "./personalAliasAcquisitionTiDB";
import { isPersonalAliasRequestKey, isPersonalAliasSha256, personalAliasRequestKeySchema, personalAliasSha256Schema } from "./personalAliasIdentitySchemas";
import { getDb } from "../../db";
import { createDrizzleAccountRepository } from "../../repositories/accountRepository";
import { buildFoodObservationFixture } from "./fixtures";
import { comprehendFoodLanguage } from "./linguisticComprehension";
import { governedLinguisticLexiconStore, readGovernedLinguisticLexicon } from "./linguisticLexiconRepository";
import {
  createPersonalAliasRevocation, personalAliasConfirmationSubject, personalAliasRevision,
} from "./personalAliasRevocation";
import { createFoodV2KnowledgeRepository } from "./repository";
import { resolveFoodObservation } from "./resolver";

vi.mock("../../db", () => ({ getDb: vi.fn() }));

type Dependencies = Parameters<typeof createPersonalAliasRevocation>[0];
const sample = { aliasId: 1, variantId: 2, aliasRevision: "a".repeat(64), confirmationId: 3,
  confirmationHash: "b".repeat(64), requestKey: "fixture_request_001" };
const denied = { kind: "denied" };

describe("identidade técnica compartilhada do alias pessoal", () => {
  it("preserva os domínios anteriores de aquisição e revogação sem coerção ou transformação", () => {
    const validKey = "Aa09_-".repeat(3);
    const validHash = "0123456789abcdef".repeat(4);
    const boundaries = [undefined, null, 0, true, {}, [], new String(validKey),
      "", ...[15, 16, 17, 63, 64, 65, 127, 128, 129].map(n => "a".repeat(n)),
      validKey, validHash, validHash.toUpperCase(),
      ...[" ", "\n", "\r", "\r\n", "\t", "\0", "\u2028", "\u2029", "\ud800", "\u200d", "é", "Ａ", "🙂", "/", ".", "+", "="].flatMap(c =>
        [c + validKey, validKey + c, validKey.slice(0, 8) + c + validKey.slice(9),
         c + validHash, validHash + c, validHash.slice(0, 31) + c + validHash.slice(32)])];
    for (const value of boundaries) {
      const oldAcquire = typeof value === "string" && /^[A-Za-z0-9_-]{16,128}$/.test(value);
      const oldRevoke = typeof value === "string" && value.length >= 16 && value.length <= 128 && /^[A-Za-z0-9_-]+$/.test(value);
      const oldHash = typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
      expect(oldAcquire).toBe(oldRevoke);
      expect(isPersonalAliasRequestKey(value)).toBe(oldAcquire);
      expect(isPersonalAliasSha256(value)).toBe(oldHash);
      const parsedKey = personalAliasRequestKeySchema.safeParse(value);
      const parsedHash = personalAliasSha256Schema.safeParse(value);
      expect(parsedKey.success).toBe(oldRevoke);
      expect(parsedHash.success).toBe(oldHash);
      if (parsedKey.success) expect(parsedKey.data).toBe(value);
      if (parsedHash.success) expect(parsedHash.data).toBe(value);
    }
  });

  it("mantém a mesma recusa de identidade antes de autenticação nas três entradas", async () => {
    const authenticateHolder = vi.fn(async () => null);
    const transact = vi.fn();
    const create = createFirstPrivateAlias({ authenticateHolder, transact, normalizeAlias: normalizeFoodName, nowMs: Date.now });
    const successor = createConfirmedSuccessorPrivateAlias({ authenticateHolder, transact, normalizeAlias: normalizeFoodName, nowMs: Date.now });
    const revoke = createPersonalAliasRevocation({ db: { transaction: transact }, authenticateHolder, lockConfirmationAuthority: async () => null });
    const first = { requestKey: sample.requestKey, alias: "apelido fixture", variantId: sample.variantId, variantRevision: sample.aliasRevision };
    const next = { ...first, requestKey: "fixture_successor_01", predecessorRequestKey: first.requestKey, predecessorAliasId: sample.aliasId,
      predecessorAliasRevision: sample.aliasRevision, predecessorVariantRevision: sample.aliasRevision, predecessorRevocationHash: sample.confirmationHash };
    for (const invalid of [undefined, null, 123, "", "a".repeat(15), "a".repeat(129), sample.requestKey + "\n"]) {
      await expect(create({ ...first, requestKey: invalid })).resolves.toEqual(denied);
      await expect(successor({ ...next, requestKey: invalid })).resolves.toEqual(denied);
      await expect(successor({ ...next, predecessorRequestKey: invalid })).resolves.toEqual(denied);
      await expect(revoke({ ...sample, requestKey: invalid })).resolves.toEqual(denied);
    }
    for (const invalid of [undefined, null, 123, "", "a".repeat(63), "a".repeat(65), "A".repeat(64), sample.aliasRevision + "\n"]) {
      await expect(create({ ...first, variantRevision: invalid })).resolves.toEqual(denied);
      await expect(successor({ ...next, variantRevision: invalid })).resolves.toEqual(denied);
      for (const field of ["predecessorAliasRevision", "predecessorVariantRevision", "predecessorRevocationHash"]) {
        await expect(successor({ ...next, [field]: invalid })).resolves.toEqual(denied);
      }
      await expect(revoke({ ...sample, aliasRevision: invalid })).resolves.toEqual(denied);
      await expect(revoke({ ...sample, confirmationHash: invalid })).resolves.toEqual(denied);
    }
    expect(authenticateHolder).not.toHaveBeenCalled();
    expect(transact).not.toHaveBeenCalled();
    // Positive transport control: valid identity reaches authentication, not persistence.
    await expect(create(first)).resolves.toEqual(denied);
    await expect(successor(next)).resolves.toEqual(denied);
    await expect(revoke(sample)).resolves.toEqual(denied);
    expect(authenticateHolder).toHaveBeenCalledTimes(3);
    expect(transact).not.toHaveBeenCalled();
  });
});

describe("E1 revogação do alias pessoal: fronteira inativa", () => {
  it.each([{ ...sample, userId: 17 }, { ...sample, sourceFeedbackId: 51 },
    { ...sample, confirmationHash: "C".repeat(64) }, { ...sample, requestKey: "too short" },
  ])("recusa entrada sem acionar autenticação ou persistência", async input => {
    const authenticateHolder = vi.fn(async () => 17);
    const db = { transaction: vi.fn() };
    const revoke = createPersonalAliasRevocation({ db, authenticateHolder, lockConfirmationAuthority: async () => null });
    await expect(revoke(input)).resolves.toEqual(denied);
    expect(authenticateHolder).not.toHaveBeenCalled();
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it("recusa sessão ausente ou inválida antes de ler alias", async () => {
    const db = { transaction: vi.fn() };
    for (const user of [null, 0, 2_147_483_648]) {
      const revoke = createPersonalAliasRevocation({ db, authenticateHolder: async () => user,
        lockConfirmationAuthority: async () => null });
      await expect(revoke(sample)).resolves.toEqual(denied);
    }
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it.each([0, -1000])("valida o readback do CAS com testemunho exato e deslocamento de %s ms", async offset => {
    type Tx = Parameters<Parameters<Dependencies["db"]["transaction"]>[0]>[0];
    const confirmedAt = new Date(Date.now() - 60_000);
    const row = { id: 1, userId: 17, foodVariantId: 2, source: "user_confirmed" as const,
      alias: "apelido fixture", normalizedAlias: "apelido fixture", confidence: null, status: "active" as const,
      confirmedAt, createdAt: confirmedAt, updatedAt: confirmedAt, revokedAt: null, currentSlot: 1,
      revocationRequestHash: null };
    const aliasRevision = personalAliasRevision(row)!;
    const payloadJson = JSON.stringify({ purpose: "personal_alias_confirmation", schemaVersion: 1,
      aliasId: row.id, userId: row.userId, variantId: row.foodVariantId, aliasRevision });
    const confirmationHash = createHash("sha256").update(payloadJson).digest("hex");
    const input = { ...sample, aliasRevision, confirmationHash };
    const contents = [{ ...row }, { capturedAt: confirmedAt, retentionUntil: new Date(Date.now() + 60_000),
      payloadJson, contentHash: confirmationHash }, { revokedAt: new Date(confirmedAt.getTime() + offset) }];
    const reads = vi.fn(() => ({ from: () => ({ where: () => ({ limit: () => {
      const value = contents.shift();
      return Object.assign(Promise.resolve([value]), { for: async () => [value] });
    } }) }) }));
    const set = vi.fn(() => ({ where: async () => [{ affectedRows: 1 }] }));
    const stubDb: Dependencies["db"] = { transaction: work => work({ select: reads, update: () => ({ set }) } as unknown as Tx) };
    const lockConfirmationAuthority = vi.fn<Dependencies["lockConfirmationAuthority"]>(async (_read, scope) => ({
      ...scope, authority: "personal_alias_confirmation",
    }));
    const revoke = createPersonalAliasRevocation({
      db: stubDb, authenticateHolder: async () => row.userId, lockConfirmationAuthority,
    });
    if (offset === 0) {
      await expect(revoke(input)).resolves.toEqual({ kind: "revoked", revokedAt: confirmedAt.toISOString() });
    } else {
      await expect(revoke(input)).rejects.toThrow("personal-alias-revocation-receipt-unavailable");
    }
    expect(lockConfirmationAuthority.mock.calls[0][1]).toEqual({
      aliasId: row.id, userId: row.userId, variantId: row.foodVariantId, aliasRevision,
      confirmationId: input.confirmationId, confirmationHash,
    });
    expect(set).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledWith({ status: "revoked", currentSlot: null,
      revokedAt: expect.anything(), revocationRequestHash: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(reads).toHaveBeenCalledTimes(3);
  });
});

describe("E1 primeira confirmação: fronteira de transporte", () => {
  it.each(["\u0000", "\u0085", "\u202e", "\ud800", "\u{e0020}"])(
    "recusa código de controle ou formatação sem autenticar nem gravar",
    async character => {
      const authenticateHolder = vi.fn(async () => 17);
      const transact = vi.fn();
      const create = createFirstPrivateAlias({ authenticateHolder, transact, normalizeAlias: normalizeFoodName, nowMs: Date.now });
      await expect(create({
        alias: "maçã" + character + " inteira", variantId: 2,
        variantRevision: "a".repeat(64), requestKey: "fixture_request_001",
      })).resolves.toEqual(denied);
      expect(authenticateHolder).not.toHaveBeenCalled();
      expect(transact).not.toHaveBeenCalled();
    },
  );
});

describe("E1 primeira confirmação: snapshots da autoridade entre operações", () => {
  it("conserva o readback confirmado e o recibo retornado até o final da transação", async () => {
    const now = 1_800_000_000_000;
    const holderId = 17;
    const command = {requestKey:"fixture_first_readback",alias:"alias sintético",variantId:22,variantRevision:"a".repeat(64)};
    const proof = {...command,holderId,normalizedAlias:command.alias,purpose:"first_private_alias" as const,
      confirmedAtMs:now-1000,validUntilMs:now+60_000,evidenceUntilMs:now+120_000};
    const row = {id:12,holderId,variantId:22,alias:command.alias,normalizedAlias:command.alias,
      source:"user_confirmed" as const,confidence:null,createdAtMs:now,confirmedAtMs:proof.confirmedAtMs};
    const recordRequest = vi.fn<PersonalAliasCreationTx["recordRequest"]>(async () => {});
    const tx:PersonalAliasCreationTx = {
      readRequest:async ()=>null,readExistingAlias:async ()=>false,readProof:async ()=>proof,
      isEligibleVariant:async ()=>true,insertAndReadAlias:async ()=>row,
      async insertEvidence(e) {
        expect(Object.isFrozen(e)).toBe(true);
        expect(e).toMatchObject({holderId,variantId:22,retentionUntilMs:proof.evidenceUntilMs});
        Object.assign(row,{id:999,variantId:999,confirmedAtMs:0});
        return 32;
      },
      recordRequest,
    };
    const create = createFirstPrivateAlias({authenticateHolder:async()=>holderId,
      normalizeAlias:value=>value,nowMs:()=>now,transact:async work=>work(tx)});
    const created = await create(command);
    expect(created).toMatchObject({kind:"created",receipt:{aliasId:12,variantId:22,confirmationId:32}});
    if (created.kind !== "created") throw new Error("fixture: missing created receipt");
    expect(recordRequest).toHaveBeenCalledWith(holderId,command.requestKey,expect.any(String),created.receipt);
    const fingerprint = recordRequest.mock.calls[0][2];
    const receipt = {...created.receipt};
    tx.readRequest = async()=>({fingerprint,state:"active",receipt});
    const replay = createFirstPrivateAlias({authenticateHolder:async()=>holderId,
      normalizeAlias:value=>value,nowMs:()=>now,transact:async work=>{
        const result = await work(tx);
        Object.assign(receipt,{aliasId:999,variantId:999});
        return result;
      }});
    expect(await replay(command)).toStrictEqual({kind:"replayed",receipt:created.receipt});
    expect(recordRequest).toHaveBeenCalledTimes(1);
  });
});

describe("E1 primeiro sucessor: snapshots da autoridade entre operações", () => {
  function fixture() {
    const sha = (value:string) => createHash("sha256").update(value).digest("hex");
    const now = 1_800_000_000_000, holderId = 17, alias = "alias sintético";
    const command = {
      requestKey:"fixture_successor_new",alias,variantId:22,variantRevision:sha("new-target"),
      predecessorRequestKey:"fixture_successor_original",predecessorAliasId:11,
      predecessorAliasRevision:sha("old-row"),predecessorVariantRevision:sha("old-target"),
      predecessorRevocationHash:sha("old-revocation"),
    };
    const prior = {
      fingerprint:sha(JSON.stringify(["first-private-alias-v1",holderId,command.predecessorRequestKey,
        alias,alias,21,command.predecessorVariantRevision])),
      state:"revoked" as const,
      receipt:{aliasId:11,variantId:21,aliasRevision:command.predecessorAliasRevision,
        confirmationId:31,confirmationHash:sha("old-evidence")},
    };
    const history = { revokedAtMs:now-2000 };
    const proof = {...command,holderId,normalizedAlias:alias,purpose:"successor_private_alias" as const,
      confirmedAtMs:now-1000,validUntilMs:now+60_000,evidenceUntilMs:now+120_000 };
    const row = {id:12,holderId,variantId:command.variantId,alias,normalizedAlias:alias,
      source:"user_confirmed" as const,confidence:null,createdAtMs:now,confirmedAtMs:proof.confirmedAtMs};
    const insertAndReadAlias = vi.fn<PersonalAliasSuccessorTx["insertAndReadAlias"]>(async () => row);
    const insertEvidence = vi.fn<PersonalAliasSuccessorTx["insertEvidence"]>(async () => 32);
    const recordRequest = vi.fn<PersonalAliasSuccessorTx["recordRequest"]>(async () => {});
    const tx:PersonalAliasSuccessorTx = {
      readRequest:async (_holder,key)=>key===command.predecessorRequestKey?prior:null,
      readExistingAlias:async ()=>true,readProof:async ()=>null,
      readSingleRevokedPredecessor:async ()=>history,readSuccessorProof:async ()=>proof,
      isEligibleVariant:async ()=>true,insertAndReadAlias,insertEvidence,recordRequest,
    };
    const create = createConfirmedSuccessorPrivateAlias({authenticateHolder:async()=>holderId,
      normalizeAlias:value=>value,nowMs:()=>now,transact:async work=>work(tx)});
    return { command,holderId,now,prior,history,proof,row,tx,create,insertAndReadAlias,insertEvidence,recordRequest };
  }

  it("não aceita confirmação do mesmo segundo quando a leitura da prova altera o histórico retornado", async () => {
    const f = fixture();
    f.history.revokedAtMs = f.proof.confirmedAtMs;
    f.tx.readSuccessorProof = async () => {
      f.history.revokedAtMs -= 2000;
      return f.proof;
    };
    expect(await f.create(f.command)).toEqual(denied);
    expect(f.insertAndReadAlias).not.toHaveBeenCalled();
    expect(f.insertEvidence).not.toHaveBeenCalled();
    expect(f.recordRequest).not.toHaveBeenCalled();
  });

  it("persiste somente a prova validada, mesmo quando elegibilidade altera o objeto original", async () => {
    const f = fixture();
    const prior = {...f.proof};
    f.tx.isEligibleVariant = async () => {
      Object.assign(f.proof,{purpose:"first_private_alias",confirmedAtMs:f.history.revokedAtMs,
        evidenceUntilMs:f.now+999_000,variantId:999});
      return true;
    };
    const result = await f.create(f.command);
    expect(result).toMatchObject({kind:"created",receipt:{aliasId:12,variantId:22,confirmationId:32}});
    expect(f.insertAndReadAlias).toHaveBeenCalledWith(expect.objectContaining({variantId:22}),prior.confirmedAtMs);
    expect(f.insertEvidence).toHaveBeenCalledWith(expect.objectContaining({variantId:22,
      capturedAtMs:prior.confirmedAtMs,retentionUntilMs:prior.evidenceUntilMs}));
  });

  it("não reutiliza ID antigo mesmo quando outro callback altera o recibo anterior retornado", async () => {
    const f = fixture();
    f.row.id = f.prior.receipt.aliasId;
    f.tx.readSuccessorProof = async () => {
      f.prior.receipt.aliasId = 99;
      return f.proof;
    };
    await expect(f.create(f.command)).rejects.toThrow("inconsistent persisted alias");
    expect(f.insertEvidence).not.toHaveBeenCalled();
    expect(f.recordRequest).not.toHaveBeenCalled();
  });

  it("recibo final usa o readback validado antes de outra escrita poder alterar a referência", async () => {
    const f = fixture();
    f.insertEvidence.mockImplementation(async e => {
      expect(Object.isFrozen(e)).toBe(true);
      Object.assign(f.row,{id:999,variantId:999,confirmedAtMs:0});
      return 32;
    });
    const result = await f.create(f.command);
    expect(result).toMatchObject({kind:"created",receipt:{aliasId:12,variantId:22,confirmationId:32}});
    expect(f.recordRequest).toHaveBeenCalledWith(f.holderId,f.command.requestKey,expect.any(String),
      expect.objectContaining({aliasId:12,variantId:22,confirmationId:32}));
  });
});

const rawUrl = process.env.FOOD_V2_REVOCATION_TEST_DB;
function isolatedUrl() {
  if (!rawUrl) return undefined;
  const parsed = new URL(rawUrl);
  if (process.env.FOOD_V2_TEST_DB_ISOLATED !== "1" || process.env.FOOD_V2_TEST_MODE !== "upgrade" ||
      parsed.protocol !== "mysql:" || parsed.hostname !== "127.0.0.1" ||
      parsed.port !== "4000" || parsed.username !== "root" || parsed.password ||
      parsed.pathname !== "/ci_foodv2_upgrade" || parsed.search || parsed.hash) {
    throw new Error("Refusing to touch a non-isolated personal-alias fixture.");
  }
  return rawUrl;
}
const databaseUrl = isolatedUrl();
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

const restartReader = process.env.FOOD_V2_ALIAS_FIXTURE_READER === "1";
const restartReaderTitle = "reads committed alias in the isolated child process";
const precommitChild = process.env.FOOD_V2_ALIAS_FIXTURE_PRECOMMIT === "1";
const precommitChildTitle = "stages confirmation effects in the isolated precommit child";

// Both parent and child use the production resolver/repository. Only the DB
// provider is substituted with the isolated connection from the TiDB CI step.
async function resolveRestartFixture(alias: string, userId: number) {
  const literal = `65 g de ${alias}`;
  const observation = buildFoodObservationFixture({
    observationId: "obs-alias-restart", rawInput: literal, normalizedInput: literal,
    identityHints: { foodName: alias }, quantityHints: { value: 65, unit: "g", servingText: null },
    surfaceSpan: { span: { start: 0, end: literal.length } }, evidence: [],
  });
  const decision = await resolveFoodObservation(observation, {
    userId, traceId: "fixture:alias-restart", knowledgeRevision: "fixture:fixed-catalog",
    policyVersion: "fixture:policy", resolverVersion: "fixture:resolver",
  }, createFoodV2KnowledgeRepository());
  return {
    action: decision.nextAction, variantId: decision.identity.variantId,
    grams: decision.quantity.grams, calories: decision.nutrition.consumed?.calories ?? null,
    origin: decision.evidence.find(e => e.field === "identity.foodName")?.origin ?? null,
  };
}

async function resolveRestartText(alias: string, userId: number, now: Date) {
  const snapshot = await readGovernedLinguisticLexicon({ locale: "pt-BR", ownerUserId: userId, now });
  const items = await comprehendFoodLanguage({
    rawText: "65 gramas de " + alias, modality: "text", sourceRef: "fixture:alias-restart-text",
    ownerUserId: userId, lexiconRevision: snapshot.revision, locale: "pt-BR", now,
  }, governedLinguisticLexiconStore);
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({
    identityHints: { foodName: alias }, quantityHints: { value: 65, unit: "g" },
  });
  const result = await resolveFoodObservation(items[0]!, {
    userId, traceId: "fixture:alias-restart-text", knowledgeRevision: "fixture:fixed-catalog",
    policyVersion: "fixture:policy", resolverVersion: "fixture:resolver", now,
  }, createFoodV2KnowledgeRepository());
  return {
    revision: snapshot.revision, action: result.nextAction, variantId: result.identity.variantId,
    grams: result.quantity.grams, calories: result.nutrition.consumed?.calories ?? null,
  };
}

describe.runIf(restartReader)(restartReaderTitle, () => {
  it("uses a real resolver with no previous decision", async () => {
    if (!databaseUrl || process.env.DATABASE_URL) throw new Error("Invalid isolated reader environment");
    const holder = Number(process.env.FOOD_V2_ALIAS_FIXTURE_HOLDER);
    const other = Number(process.env.FOOD_V2_ALIAS_FIXTURE_OTHER);
    const outputDir = process.env.FOOD_V2_ALIAS_FIXTURE_DIRECTORY;
    const nowMs = Number(process.env.FOOD_V2_ALIAS_FIXTURE_LANGUAGE_CLOCK);
    if (!Number.isSafeInteger(holder) || holder <= 0 || !Number.isSafeInteger(other) ||
        other <= 0 || holder === other || !outputDir || !Number.isSafeInteger(nowMs) ||
        nowMs <= 0 || !Number.isFinite(new Date(nowMs).getTime())) throw new Error("Invalid isolated reader input");
    const pool = createPool({ uri: databaseUrl, connectionLimit: 1, timezone: "Z" });
    try {
      const [[session]] = await pool.query<RowDataPacket[]>("SELECT CONNECTION_ID() AS id");
      vi.mocked(getDb).mockResolvedValue(drizzle(pool) as unknown as Awaited<ReturnType<typeof getDb>>);
      const alias = normalizeFoodName("Apelido inaugural process-restart");
      const own = await resolveRestartFixture(alias, holder);
      const foreign = await resolveRestartFixture(alias, other);
      const ownText = await resolveRestartText(alias, holder, new Date(nowMs));
      const foreignText = await resolveRestartText(alias, other, new Date(nowMs));
      writeFileSync(join(outputDir, "result.json"), JSON.stringify({
        pid: process.pid, session: String(session.id), own, foreign, ownText, foreignText,
      }), { flag: "wx", mode: 0o600 });
    } finally { await pool.end(); }
  });
});


describe.runIf(Boolean(databaseUrl) && !restartReader)("TiDB descartável: revogação explícita, atomicidade e leitura canônica", () => {
  const pool = databaseUrl ? createPool({ uri: databaseUrl, connectionLimit: 8, timezone: "Z" }) : undefined!;
  const db = databaseUrl ? drizzle(pool) : undefined!;
  let owner: number;
  let other: number;

  async function insert(query: string, values: unknown[] = []) {
    return (await pool.execute<ResultSetHeader>(query, values))[0].insertId;
  }

  beforeAll(async () => {
    vi.mocked(getDb).mockResolvedValue(db as unknown as Awaited<ReturnType<typeof getDb>>);
    if (precommitChild) {
      if (!databaseUrl || process.env.DATABASE_URL) throw new Error("Invalid isolated precommit environment");
      owner = Number(process.env.FOOD_V2_ALIAS_FIXTURE_HOLDER);
      other = Number(process.env.FOOD_V2_ALIAS_FIXTURE_OTHER);
      if (!Number.isSafeInteger(owner) || owner <= 0 || !Number.isSafeInteger(other) || other <= 0 || owner === other) {
        throw new Error("Invalid precommit fixture users");
      }
      return;
    }
    for (const suffix of ["owner", "other"]) {
      const id = await insert("INSERT INTO users (openId, name) VALUES (?, 'Fixture revocation')", [`revocation:${suffix}`]);
      if (suffix === "owner") owner = id;
      else other = id;
    }
  });
  afterAll(async () => { await pool.end(); });

  const sharedFixtureDb = () => db as unknown as Awaited<ReturnType<typeof getDb>>;

  async function onFreshDatabaseSession<T>(run: () => Promise<T>) {
    const cold = createPool({ uri: databaseUrl!, connectionLimit: 1, timezone: "Z" });
    try {
      const [[session]] = await cold.query<RowDataPacket[]>("SELECT CONNECTION_ID() AS id");
      const id = String(session.id);
      expect(id).toMatch(/^[1-9][0-9]*$/);
      vi.mocked(getDb).mockResolvedValue(drizzle(cold) as unknown as Awaited<ReturnType<typeof getDb>>);
      const result = await run();
      const [[end]] = await cold.query<RowDataPacket[]>("SELECT CONNECTION_ID() AS id");
      expect(String(end.id)).toBe(id);
      return { id, result };
    } finally {
      vi.mocked(getDb).mockResolvedValue(sharedFixtureDb());
      await cold.end();
    }
  }

  const observeAlias = (normalizedName: string, userId: number) => createFoodV2KnowledgeRepository().readLocal({
    normalizedName, userId, policyVersion: "fixture:policy", resolverVersion: "fixture:resolver",
  });

  type Problem = "legacy" | "wrong_owner" | "wrong_variant" | "wrong_alias" | "expired" | "inherited";
  async function seedTarget(label: string, holder: number | null, calories: number) {
    const name = `revocation fixture ${label}`;
    const foodId = await insert(`INSERT INTO foods
      (name, normalized_name, canonical_key, canonical_name, scope, owner_user_id,
       calories_kcal_per_100g, protein_grams_per_100g, carbs_grams_per_100g, fat_grams_per_100g)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, 2, 3)`, [name, name, `ci:revoke:food:${label}`, name, holder === null ? 'global' : 'user', holder, calories]);
    const variantId = await insert(`INSERT INTO food_variants
      (food_id, variant_type, display_name, normalized_name, identity_key, status, governance_status)
      VALUES (?, 'generic', ?, ?, ?, 'active', 'verified')`, [foodId, name, name, `ci:revoke:variant:${label}`]);
    const sourceId = await insert(`INSERT INTO food_sources (slug, name, version, source_url)
      VALUES (?, ?, 'v1', 'https://food-revocation.example.invalid/source')`, [`ci-revoke-${label}`, name]);
    await insert(`INSERT INTO food_source_read_grants
      (source_id, source_version, status, allow_read, allow_global_publication, license_reference, approval_reference, approved_at)
      VALUES (?, 'v1', 'approved', 1, ?, 'https://food-revocation.example.invalid/license', 'fixture', NOW())`, [sourceId, holder === null ? 1 : 0]);
    await insert(`INSERT INTO food_nutrition_profiles (food_variant_id, source_id, source_version, profile_key,
      version, status, basis_quantity, basis_unit, calories_kcal, protein_g, carb_g, fat_g, content_hash, current_slot)
      VALUES (?, ?, 'v1', ?, 1, 'verified', 100, 'g', ?, 1, 2, 3, ?, 1)`,
    [variantId, sourceId, `ci:revoke:profile:${label}`, calories, digest(label)]);

    return { foodId, variantId, sourceId };
  }

  async function seed(label: string, problem?: Problem, options: {
    holder?: number; normalizedAlias?: string; calories?: number; confirmedAt?: Date;
  } = {}) {
    const holder = options.holder ?? owner;
    const normalizedAlias = options.normalizedAlias ?? `alias fixture ${label}`;
    const { foodId, variantId } = await seedTarget(label, holder, options.calories ?? 100);
    const confirmedAt = options.confirmedAt ?? new Date(Math.floor(Date.now() / 1000 - 60) * 1000);
    const [alias] = await db.insert(userFoodAliases).values({
      userId: holder, foodVariantId: variantId, alias: normalizedAlias, normalizedAlias, source: "user_confirmed", confirmedAt,
    });
    const aliasId = alias.insertId;
    const readAlias = async () => (await db.select().from(userFoodAliases).where(eq(userFoodAliases.id, aliasId)))[0];
    const aliasRevision = personalAliasRevision(await readAlias())!;
    const payloadJson = problem === "inherited" ? JSON.stringify({ sourceHistoryId: 21, sourceFeedbackId: 51 }) :
      JSON.stringify({ purpose: "personal_alias_confirmation", schemaVersion: 1,
        aliasId: problem === "wrong_alias" ? aliasId + 1 : aliasId, userId: holder, variantId, aliasRevision });
    const confirmationHash = digest(payloadJson);
    const [proof] = problem === "legacy" ? [{ insertId: 2147483647 }] : await db.insert(foodEvidence).values({
      subjectKey: personalAliasConfirmationSubject(aliasId), foodVariantId: problem === "wrong_variant" ? null : variantId,
      ownerUserId: problem === "wrong_owner" ? other : holder, evidenceType: "user_correction", contentHash: confirmationHash,
      payloadJson, capturedAt: confirmedAt, retentionUntil: new Date(Date.now() + (problem === "expired" ? -1000 : 2 * 60 * 60 * 1000)),
    });
    const input = { aliasId, variantId, aliasRevision, confirmationId: proof.insertId, confirmationHash,
      requestKey: "fixture_revocation_request_01" };
    const issuer: Dependencies["lockConfirmationAuthority"] = async (_read, bound) => (
      bound.userId === holder && bound.aliasId === aliasId && bound.variantId === variantId &&
      bound.aliasRevision === aliasRevision && bound.confirmationId === proof.insertId && bound.confirmationHash === confirmationHash
    ) ? { ...bound, authority: "personal_alias_confirmation" } : null;
    const revoke = (actor = holder, lockConfirmationAuthority = issuer, txDb: Dependencies["db"] = db) =>
      createPersonalAliasRevocation({ db: txDb, authenticateHolder: async () => actor, lockConfirmationAuthority });
    const readProof = async () => (await db.select().from(foodEvidence).where(eq(foodEvidence.id, proof.insertId)))[0];
    const observe = (userId: number) => observeAlias(normalizedAlias, userId);
    return { input, normalizedAlias, revoke, readAlias, readProof, observe, issuer, foodId };
  }

  it("isola o alias em novas conexões TiDB, revoga uma vez e preserva evidência/refeição", async () => {
    // The approved fixture is a database row, not acquisition through a product API.
    const baseline = await onFreshDatabaseSession(() => observeAlias("alias fixture lifecycle", owner));
    expect(baseline.result.kind).toBe("miss");
    const f = await seed("lifecycle");
    const live = await onFreshDatabaseSession(async () => ({ owner: await f.observe(owner), other: await f.observe(other) }));
    expect(live.result.owner).toMatchObject({ kind: "match", matchingEvidence: "personal_alias", variantId: f.input.variantId });
    expect(live.result.other.kind).toBe("miss");
    const meal = await insert("INSERT INTO meals (userId, mealLabel) VALUES (?, 'Fixture histórica')", [owner]);
    const snapshot = JSON.stringify({ foodId: f.foodId, calories: 33, source: "synthetic_history" });
    const item = await insert(`INSERT INTO mealItems
      (mealId, foodId, itemType, foodName, canonicalName, portionText, calories, protein, carbs, fat, foodSnapshotJson)
      VALUES (?, ?, 'food', 'Histórico', 'Histórico', '33 g', 33, 1, 2, 3, ?)`, [meal, f.foodId, snapshot]);
    const proof = await f.readProof();
    const resolverContext = { userId: owner, traceId: "fixture:revoke", knowledgeRevision: "original-revision",
      policyVersion: "fixture:policy", resolverVersion: "fixture:resolver" };
    const first = buildFoodObservationFixture({ identityHints: { foodName: f.normalizedAlias },
      quantityHints: { value: 100, unit: "g" }, evidence: [] });
    const { id: originalSession, result: originally } = await onFreshDatabaseSession(() =>
      resolveFoodObservation(first, resolverContext, createFoodV2KnowledgeRepository()));
    expect(originally.nextAction).toBe("propose");
    const frozenSnapshot = JSON.stringify(originally);
    const explicitText = `65 g de ${f.normalizedAlias}`;
    const explicit = buildFoodObservationFixture({ observationId: "obs-fresh-explicit", rawInput: explicitText,
      normalizedInput: explicitText, identityHints: { foodName: f.normalizedAlias },
      surfaceSpan: { span: { start: 0, end: explicitText.length } },
      quantityHints: { value: 65, unit: "g", servingText: null }, evidence: [] });
    const current = await onFreshDatabaseSession(async () => {
      const sameInputContext = { ...resolverContext, previousDecision: JSON.parse(frozenSnapshot) };
      return {
        newObservation: await resolveFoodObservation(explicit, sameInputContext, createFoodV2KnowledgeRepository()),
        conflictingRevision: await resolveFoodObservation({ ...explicit, observationId: first.observationId },
          sameInputContext, createFoodV2KnowledgeRepository()),
      };
    });
    expect(current.result.newObservation.quantity).toMatchObject({ value: 65, unit: "g", grams: 65 });
    expect(current.result.newObservation.nutrition.consumed?.calories).toBe(65);
    expect(current.result.newObservation.evidence).toContainEqual(expect.objectContaining({
      field: "quantity.value", origin: "text", value: 65, unit: "g",
    }));
    expect(current.result.conflictingRevision.nextAction).toBe("clarify");
    expect(current.result.conflictingRevision.unresolvedFields).toContain("quantity");
    expect(current.result.conflictingRevision.nutrition.consumed).toBeNull();
    const result = await f.revoke()(f.input);
    expect(result).toMatchObject({ kind: "revoked" });
    expect(await f.readAlias()).toMatchObject({ status: "revoked", currentSlot: null });
    expect(await f.revoke()(f.input)).toEqual(result); // fresh service object, exact durable request
    expect(await f.revoke(other)(f.input)).toEqual(denied);
    expect(await f.revoke()({ ...f.input, requestKey: "different_request_key" })).toEqual(denied);
    const retired = await onFreshDatabaseSession(async () => ({ owner: await f.observe(owner), other: await f.observe(other) }));
    expect(retired.result.owner.kind).toBe("miss");
    expect(retired.result.other.kind).toBe("miss");
    const reply = buildFoodObservationFixture({ identityHints: { foodName: null },
      quantityHints: { value: null, unit: null, servingText: null }, evidence: [] });
    const { id: afterSession, result: after } = await onFreshDatabaseSession(() =>
      resolveFoodObservation(reply, { ...resolverContext, previousDecision: JSON.parse(frozenSnapshot) },
        createFoodV2KnowledgeRepository()));
    expect(new Set([baseline.id, live.id, originalSession, current.id, retired.id, afterSession]).size).toBe(6);
    expect(after.nextAction).not.toBe("propose");
    expect(after.nutrition.consumed).toBeNull();
    expect(await f.readProof()).toEqual(proof);
    expect(JSON.stringify(originally)).toBe(frozenSnapshot);
    const [[history]] = await pool.execute<RowDataPacket[]>("SELECT foodSnapshotJson FROM mealItems WHERE id=?", [item]);
    expect(history.foodSnapshotJson).toBe(snapshot);
  });

  it.each(["legacy", "wrong_owner", "wrong_variant", "wrong_alias", "expired", "inherited"] as const)(
    "não infere nem altera alias com vínculo %s", async problem => {
      const f = await seed(problem, problem);
      const before = await f.readAlias();
      const authority = vi.fn(f.issuer);
      expect(await f.revoke(owner, authority)(f.input)).toEqual(denied);
      expect(authority).not.toHaveBeenCalled();
      expect(await f.readAlias()).toEqual(before);
    },
  );

  it("nega falso titular, hash/alvo obsoleto e autoridade ausente ou divergente", async () => {
    const f = await seed("authority");
    const before = await f.readAlias();
    const verify = vi.fn(f.issuer);
    expect(await f.revoke(other, verify)(f.input)).toEqual(denied);
    expect(await f.revoke(owner, verify)({ ...f.input, variantId: f.input.variantId + 1 })).toEqual(denied);
    expect(await f.revoke(owner, verify)({ ...f.input, aliasRevision: "a".repeat(64) })).toEqual(denied);
    expect(await f.revoke(owner, verify)({ ...f.input, confirmationHash: "a".repeat(64) })).toEqual(denied);
    expect(verify).not.toHaveBeenCalled();
    expect(await f.revoke(owner, async () => null)(f.input)).toEqual(denied);
    expect(await f.revoke(owner, async (_read, scope) => ({
      ...scope, variantId: scope.variantId + 1, authority: "personal_alias_confirmation",
    }))(f.input)).toEqual(denied);
    expect(await f.readAlias()).toEqual(before);
  });

  it("serializa duas entregas do mesmo comando, disputa conflitante e outra conta", async () => {
    const f = await seed("same-command");
    const duplicated = await Promise.all([f.revoke()(f.input), f.revoke()(f.input), f.revoke(other)(f.input)]);
    expect(duplicated[0]).toMatchObject({ kind: "revoked" });
    expect(duplicated[1]).toEqual(duplicated[0]);
    expect(duplicated[2]).toEqual(denied);
    const g = await seed("competing");
    const race = await Promise.all([g.revoke()(g.input), g.revoke()({ ...g.input, requestKey: "fixture_alt_command_02" })]);
    expect(race.map(entry => entry.kind).sort()).toEqual(["denied", "revoked"]);
    expect(await g.readAlias()).toMatchObject({ status: "revoked", currentSlot: null });
  });

  it("CAS de outra proposta de vínculo não altera a linha após o titular revogar", async () => {
    const f = await seed("rebind-base");
    const g = await seed("rebind-other-target");
    let lockObserved!: () => void;
    let release!: () => void;
    const locked = new Promise<void>(ready => { lockObserved = ready; });
    const resume = new Promise<void>(ready => { release = ready; });
    const pending = f.revoke(owner, async (read, scope) => {
      lockObserved();
      await resume;
      return f.issuer(read, scope);
    })(f.input);
    const gate = await Promise.race([locked.then(() => "locked"), pending.then(() => "completed")]);
    expect(gate).toBe("locked");
    const otherBinding = db.update(userFoodAliases).set({ foodVariantId: g.input.variantId })
      .where(and(eq(userFoodAliases.id, f.input.aliasId), eq(userFoodAliases.userId, owner),
        eq(userFoodAliases.foodVariantId, f.input.variantId), eq(userFoodAliases.status, "active"),
        eq(userFoodAliases.currentSlot, 1))).execute();
    release();
    const [revoked, [rebind]] = await Promise.all([pending, otherBinding]);
    expect(revoked).toMatchObject({ kind: "revoked" });
    expect(rebind.affectedRows).toBe(0);
    expect(await f.readAlias()).toMatchObject({ foodVariantId: f.input.variantId, status: "revoked" });
    expect(await f.revoke()({ ...f.input, variantId: g.input.variantId })).toEqual(denied);
  });

  it("reentrega antiga nunca alcança o sucessor nem reativa a linha anterior", async () => {
    const f = await seed("redefinition");
    const receipt = await f.revoke()(f.input);
    // TIMESTAMP(0) may round a fractional second up in TiDB. Seed a confirmed
    // successor at whole-second precision, not in the reader's future.
    const confirmedAt = new Date(Math.floor(Date.now() / 1000) * 1000);
    const [newRow] = await db.insert(userFoodAliases).values({
      alias: f.normalizedAlias, normalizedAlias: f.normalizedAlias, userId: owner,
      foodVariantId: f.input.variantId, source: "user_confirmed", confirmedAt,
    });
    const [stored] = await db.select({ confirmedAt: userFoodAliases.confirmedAt })
      .from(userFoodAliases).where(eq(userFoodAliases.id, newRow.insertId));
    expect(stored?.confirmedAt).toEqual(confirmedAt);
    expect(await f.revoke()(f.input)).toEqual(receipt);
    expect(await f.revoke()({ ...f.input, aliasId: newRow.insertId })).toEqual(denied);
    expect((await f.observe(owner)).kind).toBe("match");
    expect(await f.readAlias()).toMatchObject({ status: "revoked", currentSlot: null });
  });

  it("#1309 reentrega só o recibo exato após expirar a confirmação original", async () => {
    const f = await seed("expired-revocation-receipt");
    const warm = createPool({ uri: databaseUrl!, connectionLimit: 1, timezone: "Z" });
    const cold = createPool({ uri: databaseUrl!, connectionLimit: 1, timezone: "Z" });
    try {
      const [[warmSession]] = await warm.query<RowDataPacket[]>("SELECT CONNECTION_ID() AS id");
      const original = await f.revoke(owner, f.issuer, drizzle(warm))(f.input);
      expect(original).toMatchObject({ kind: "revoked" });
      const revokedRow = await f.readAlias();
      expect(revokedRow).toMatchObject({ status: "revoked", currentSlot: null });

      // Change only the synthetic proof's expiry; the stored request remains untouched.
      const proof = await f.readProof();
      const expiry = new Date(proof.capturedAt.getTime() + 1000);
      const [expired] = await db.update(foodEvidence).set({ retentionUntil: expiry })
        .where(and(eq(foodEvidence.id, f.input.confirmationId), eq(foodEvidence.ownerUserId, owner)));
      expect(expired.affectedRows).toBe(1);
      expect((await f.readProof()).retentionUntil).toEqual(expiry);
      expect(expiry.getTime()).toBeLessThan(Date.now());

      const [[coldSession]] = await cold.query<RowDataPacket[]>("SELECT CONNECTION_ID() AS id");
      expect(String(coldSession.id)).toMatch(/^[1-9][0-9]*$/);
      expect(String(coldSession.id)).not.toBe(String(warmSession.id));
      const noNewAuthority = vi.fn(async () => null);
      const coldDb = drizzle(cold);
      const replay = f.revoke(owner, noNewAuthority, coldDb);
      expect(await replay(f.input)).toEqual(original);
      expect(await replay({ ...f.input, requestKey: "another_revocation_request" })).toEqual(denied);
      expect(await f.revoke(other, noNewAuthority, coldDb)(f.input)).toEqual(denied);
      expect(noNewAuthority).not.toHaveBeenCalled();
      expect(await f.readAlias()).toEqual(revokedRow);
    } finally {
      await Promise.all([warm.end(), cold.end()]);
    }
  });

  it("recusa CAS quando o relógio do TiDB precede a confirmação válida para a aplicação", async () => {
    const [[databaseClock]] = await pool.query<RowDataPacket[]>(
      "SELECT UNIX_TIMESTAMP(CURRENT_TIMESTAMP) AS seconds",
    );
    const dbMs = Number(databaseClock.seconds) * 1000;
    expect(Number.isSafeInteger(dbMs)).toBe(true);
    // Use the actual database clock, not a mocked SQL timestamp.
    const confirmedAt = new Date(dbMs + 600_000);
    const f = await seed("future-database-confirmation", undefined, { confirmedAt });
    const before = await f.readAlias();
    const proof = await f.readProof();
    expect(before.confirmedAt).toEqual(confirmedAt);
    expect(proof.capturedAt).toEqual(confirmedAt);
    const authority = vi.fn(f.issuer);
    const clock = vi.spyOn(Date, "now").mockReturnValue(confirmedAt.getTime() + 60_000);
    try {
      expect(proof.retentionUntil!.getTime()).toBeGreaterThan(Date.now());
      await expect(f.revoke(owner, authority)(f.input)).resolves.toEqual({ kind: "conflict" });
      expect(authority).toHaveBeenCalledTimes(1);
      await expect(f.revoke(owner, authority)(f.input)).resolves.toEqual({ kind: "conflict" });
    } finally {
      clock.mockRestore();
    }
    const [[afterClock]] = await pool.query<RowDataPacket[]>(
      "SELECT UNIX_TIMESTAMP(CURRENT_TIMESTAMP) AS seconds",
    );
    expect(Number(afterClock.seconds) * 1000).toBeLessThan(confirmedAt.getTime());
    expect(await f.readAlias()).toEqual(before);
    expect(await f.readProof()).toEqual(proof);
  });

  it("nega reentrega de recibo historicamente anterior à confirmação sem alterar a linha", async () => {
    const f = await seed("incoherent-revocation-receipt");
    await expect(f.revoke()(f.input)).resolves.toMatchObject({ kind: "revoked" });
    const original = await f.readAlias();
    const proof = await f.readProof();
    const malformedDate = new Date(original.confirmedAt!.getTime() - 1000);
    // Model a legacy inconsistent receipt permitted by the existing schema.
    const [changed] = await db.update(userFoodAliases).set({ revokedAt: malformedDate })
      .where(eq(userFoodAliases.id, f.input.aliasId));
    expect(changed.affectedRows).toBe(1);
    const malformed = await f.readAlias();
    expect(malformed.revokedAt).toEqual(malformedDate);
    expect(malformed.revocationRequestHash).toEqual(original.revocationRequestHash);
    const noNewAuthority = vi.fn(async () => null);
    await expect(f.revoke(owner, noNewAuthority)(f.input)).resolves.toEqual(denied);
    expect(noNewAuthority).not.toHaveBeenCalled();
    expect(await f.readAlias()).toEqual(malformed);
    expect(await f.readProof()).toEqual(proof);
  });

  it("erro SQL após o CAS desfaz status, slot e recibo juntos", async () => {
    const f = await seed("rollback");
    const row = await f.readAlias();
    const conflictingTx: Dependencies["db"] = {
      transaction: (work, config) => db.transaction(async tx => {
        const result = await work(tx);
        expect(result).toMatchObject({ kind: "revoked" });
        await tx.execute(sql`UPDATE user_food_aliases SET revoked_at=NULL WHERE id=${f.input.aliasId}`);
        return result;
      }, config),
    };
    await expect(f.revoke(owner, f.issuer, conflictingTx)(f.input)).rejects.toMatchObject({
      cause: {
        errno: 3819,
        sqlMessage: expect.stringContaining("Check constraint 'user_food_aliases_revocation_ck' is violated"),
      },
    });
    expect(await f.readAlias()).toEqual(row);
    expect((await f.observe(owner)).kind).toBe("match");
    expect(await f.revoke()(f.input)).toMatchObject({ kind: "revoked" });
  });
  // Test-only adapter: the operation relation and authority below are fixtures,
  // not a migration, a product issuer, or an approved data-retention policy.
  const fixtureOperationTable = "ci_first_private_alias_operation";
  const fixtureProofTable = "ci_first_private_alias_proof";
  async function firstAliasFixture(label: string, existingVariantId?: number) {
    const variantId = existingVariantId ?? (await seed("acquisition-target-" + label)).input.variantId;
    await pool.query(`CREATE TABLE IF NOT EXISTS ${fixtureOperationTable} (
      holder INT NOT NULL, request_key VARBINARY(128) NOT NULL, fingerprint CHAR(64) NOT NULL,
      alias_id INT NOT NULL, receipt_json TEXT NOT NULL, PRIMARY KEY(holder, request_key)
    )`);
    const variantRevision = digest("ci:known-eligible:" + variantId);
    const command = {
      alias: "Apelido inaugural " + label, variantId, variantRevision,
      requestKey: "ci_first_alias_" + label + "_01",
    } as const;
    const normalizedAlias = normalizeFoodName(command.alias);
    const failure = new Error("fixture: fail between alias and evidence write");

    async function ensureProofFixtureTable() {
      await pool.query(`CREATE TABLE IF NOT EXISTS ${fixtureProofTable} (
        holder INT NOT NULL, request_key VARBINARY(128) NOT NULL, full_alias VARBINARY(512) NOT NULL,
        normalized_alias VARBINARY(512) NOT NULL, variant_id INT NOT NULL, variant_revision BINARY(64) NOT NULL,
        confirmed_ms BIGINT NOT NULL, valid_until_ms BIGINT NOT NULL, evidence_until_ms BIGINT NOT NULL,
        successor_proof_json TEXT NULL,
        PRIMARY KEY(holder, request_key)
      )`);
    }
    async function freezeSyntheticProof(now: number, evidenceRemainderMs = 0) {
      await ensureProofFixtureTable();
      const timestamps = {
        confirmedAtMs: now - 1000, validUntilMs: now + 60_000,
        evidenceUntilMs: Math.floor(now / 1000) * 1000 + 120_000 + evidenceRemainderMs,
      };
      await pool.execute(`INSERT INTO ${fixtureProofTable}
        (holder,request_key,full_alias,normalized_alias,variant_id,variant_revision,confirmed_ms,valid_until_ms,evidence_until_ms)
        VALUES (?,?,?,?,?,?,?,?,?)`,
        [owner, command.requestKey, command.alias, normalizedAlias, variantId, variantRevision,
          timestamps.confirmedAtMs, timestamps.validUntilMs, timestamps.evidenceUntilMs]);
      return timestamps;
    }

    function service(options: {
      holder?: number; approved?: Omit<typeof command, "requestKey"> & { requestKey: string }; fail?: boolean;
      fixedClock?: number; staged?: (receipt: CreationReceipt) => never;
      checkout?: Parameters<typeof withPersonalAliasTiDB>[0];
      committed?: (receipt: CreationReceipt) => never;
      reuseProofAfterEligibility?: (proof: CreateProof) => void;
    } = {}) {
      const holder = options.holder ?? owner;
      const approved = options.approved ?? command;
      return createFirstPrivateAlias({
        authenticateHolder: async () => holder,
        normalizeAlias: normalizeFoodName,
        nowMs: options.fixedClock === undefined ? Date.now : () => options.fixedClock!,
        transact: async work => {
          let writtenReceipt: CreationReceipt | undefined;
          let returnedProof: CreateProof | null = null;
          const checkout = options.checkout ?? {
            async getConnection() {
              const c = await pool.getConnection();
              try {
                await c.query("SET SESSION time_zone = '+00:00'");
                return c;
              } catch (error) {
                c.destroy();
                throw error;
              }
            },
          };
          const result = await withPersonalAliasTiDB(checkout, holder, c => ({
              async readBinding(user, key) {
                const [[r]] = await c.execute<RowDataPacket[]>(`SELECT fingerprint, receipt_json, alias_id
                  FROM ${fixtureOperationTable} WHERE holder=? AND request_key=? FOR UPDATE`, [user, key]);
                return r ? { fingerprint: r.fingerprint, aliasId: r.alias_id,
                  receipt: JSON.parse(r.receipt_json) } : null;
              },
              async readProof(target) {
                if (options.fixedClock !== undefined) {
                  const [[proof]] = await c.execute<RowDataPacket[]>(`SELECT confirmed_ms, valid_until_ms, evidence_until_ms
                    FROM ${fixtureProofTable} WHERE holder=? AND request_key=? AND full_alias=? AND normalized_alias=?
                      AND variant_id=? AND variant_revision=? AND successor_proof_json IS NULL FOR UPDATE`,
                    [target.holderId, target.requestKey, target.alias, target.normalizedAlias, target.variantId, target.variantRevision]);
                  if (!proof) return null;
                  returnedProof = { ...target, purpose: "first_private_alias", confirmedAtMs: Number(proof.confirmed_ms),
                    validUntilMs: Number(proof.valid_until_ms), evidenceUntilMs: Number(proof.evidence_until_ms) };
                  return returnedProof;
                }
                if (holder !== owner || target.holderId !== owner || target.normalizedAlias !== normalizedAlias ||
                    target.alias !== approved.alias || target.requestKey !== approved.requestKey ||
                    target.variantId !== approved.variantId || target.variantRevision !== approved.variantRevision) return null;
                const now = Date.now();
                return { ...target, purpose: "first_private_alias", confirmedAtMs: now - 1000,
                  validUntilMs: now + 60_000, evidenceUntilMs: Math.floor(now / 1000) * 1000 + 120_000 };
              },
              async isEligibleVariant(id, revision) {
                if (id !== variantId || revision !== variantRevision) return false;
                const [[r]] = await c.execute<RowDataPacket[]>(`SELECT id FROM food_variants
                  WHERE id=? AND status='active' AND governance_status='verified' FOR UPDATE`, [id]);
                if (returnedProof) options.reuseProofAfterEligibility?.(returnedProof);
                return r?.id === id;
              },
              async recordRequest(user,key,fingerprint,receipt) {
                await c.execute(`INSERT INTO ${fixtureOperationTable}
                  (holder,request_key,fingerprint,alias_id,receipt_json) VALUES(?,?,?,?,?)`,
                [user,key,fingerprint,receipt.aliasId,JSON.stringify(receipt)]);
                writtenReceipt = receipt;
                if (options.staged) options.staged(receipt);
              },
          }), async tx => {
            const result = await work(options.fail ? {
              ...tx,
              async insertEvidence() { throw failure; },
            } : tx);
            if (options.committed && !writtenReceipt) throw new Error("fixture: missing newly written receipt");
            return result;
          });
          if (options.committed && writtenReceipt) options.committed(writtenReceipt);
          return result;
        },
      });
    }

    async function freezeSuccessorProof(proof: SuccessorProof) {
      await ensureProofFixtureTable();
      // A predetermined, independently bound synthetic confirmation. The
      // transaction reads this exact row; it does not derive proof from input.
      await pool.execute(`INSERT INTO ${fixtureProofTable}
        (holder,request_key,full_alias,normalized_alias,variant_id,variant_revision,confirmed_ms,valid_until_ms,evidence_until_ms,successor_proof_json)
        VALUES (?,?,?,?,?,?,?,?,?,?)`, [proof.holderId,proof.requestKey,proof.alias,proof.normalizedAlias,
        proof.variantId,proof.variantRevision,proof.confirmedAtMs,proof.validUntilMs,proof.evidenceUntilMs,JSON.stringify(proof)]);
    }

    function successorService(holder = owner, nowMs = Date.now) {
      return createConfirmedSuccessorPrivateAlias({
        authenticateHolder: async () => holder, normalizeAlias: normalizeFoodName, nowMs,
        transact: work => withPersonalAliasSuccessorTiDB({
          async getConnection() {
            const c = await pool.getConnection();
            try { await c.query("SET SESSION time_zone = '+00:00'"); return c; }
            catch (error) { c.destroy(); throw error; }
          },
        }, holder, c => ({
          async readBinding(user, key) {
            const [[r]] = await c.execute<RowDataPacket[]>(`SELECT fingerprint, receipt_json, alias_id
              FROM ${fixtureOperationTable} WHERE holder=? AND request_key=? FOR UPDATE`, [user,key]);
            return r ? { fingerprint:r.fingerprint, aliasId:r.alias_id, receipt:JSON.parse(r.receipt_json) } : null;
          },
          async readProof() { return null; },
          async readSuccessorProof(target) {
            const [[r]] = await c.execute<RowDataPacket[]>(`SELECT successor_proof_json FROM ${fixtureProofTable}
              WHERE holder=? AND request_key=? AND full_alias=? AND normalized_alias=?
                AND variant_id=? AND variant_revision=? FOR UPDATE`,
              [target.holderId,target.requestKey,target.alias,target.normalizedAlias,target.variantId,target.variantRevision]);
            return r?.successor_proof_json ? JSON.parse(r.successor_proof_json) as SuccessorProof : null;
          },
          async isEligibleVariant(id, revision) {
            if (revision !== digest("ci:known-eligible:" + id)) return false;
            const [[r]] = await c.execute<RowDataPacket[]>(`SELECT id FROM food_variants
              WHERE id=? AND status='active' AND governance_status='verified' FOR UPDATE`, [id]);
            return r?.id === id;
          },
          async recordRequest(user,key,fingerprint,receipt) {
            await c.execute(`INSERT INTO ${fixtureOperationTable}
              (holder,request_key,fingerprint,alias_id,receipt_json) VALUES(?,?,?,?,?)`,
              [user,key,fingerprint,receipt.aliasId,JSON.stringify(receipt)]);
          },
        }), work),
      });
    }

    function revoker(receipt: CreationReceipt, txDb: Dependencies["db"]) {
      return createPersonalAliasRevocation({
        db: txDb, authenticateHolder: async () => owner,
        lockConfirmationAuthority: async (_read, scope) => {
          const known = receipt;
          return known && scope.userId === owner && ([
            "aliasId", "aliasRevision", "variantId", "confirmationId", "confirmationHash",
          ] as const).every(key => known[key] === scope[key])
            ? { ...scope, authority: "personal_alias_confirmation" } : null;
        },
      });
    }

    async function rows() {
      const [aliases] = await pool.execute<RowDataPacket[]>(`SELECT id,status,current_slot FROM user_food_aliases
        WHERE user_id=? AND normalized_alias=? ORDER BY id`, [owner, normalizedAlias]);
      const [[e]] = await pool.execute<RowDataPacket[]>(`SELECT count(*) AS total FROM food_evidence
        WHERE owner_user_id=? AND food_variant_id=?`, [owner, variantId]);
      const [[o]] = await pool.execute<RowDataPacket[]>(`SELECT count(*) AS total FROM ${fixtureOperationTable}
        WHERE holder=? AND request_key=?`, [owner,command.requestKey]);
      return { aliases, evidence:Number(e.total), operations:Number(o.total) };
    }
    async function seedDanglingBinding() {
      const missingId = 2_147_483_647;
      const [[row]] = await pool.execute<RowDataPacket[]>("SELECT id FROM user_food_aliases WHERE id=?", [missingId]);
      if (row) throw new Error("fixture: expected missing alias");
      await pool.execute(`INSERT INTO ${fixtureOperationTable}
        (holder,request_key,fingerprint,alias_id,receipt_json) VALUES(?,?,?,?,?)`,
        [owner,command.requestKey,digest("fixture-dangling"),missingId,JSON.stringify({ aliasId: missingId })]);
    }
    return { command, failure, freezeSyntheticProof, freezeSuccessorProof, normalizedAlias, revoker, rows, service, successorService, seedDanglingBinding };
  }

  it("recusa sessão não UTC antes da autoridade e preserva as tabelas", async () => {
    const f = await firstAliasFixture("non-utc-refusal");
    const before = await f.rows();
    const locked = vi.fn(() => { throw new Error("must not create transaction ports"); });
    const work = vi.fn(async () => { throw new Error("must not run transaction"); });
    const isolated = createPool({ uri: databaseUrl!, connectionLimit: 1, timezone: "Z" });
    try {
      await expect(withPersonalAliasTiDB({
        async getConnection() {
          const c = await isolated.getConnection();
          try {
            await c.query("SET SESSION time_zone = '+03:00'");
            return c;
          } catch (error) {
            c.destroy();
            throw error;
          }
        },
      }, owner, locked, work)).rejects.toThrow("explicit UTC session required");
      expect(locked).not.toHaveBeenCalled();
      expect(work).not.toHaveBeenCalled();
      expect(await f.rows()).toStrictEqual(before);
    } finally {
      await isolated.end();
    }
  });

  it("persiste epoch UTC e o mesmo recibo com decodificação do driver não UTC", async () => {
    const f = await firstAliasFixture("utc-independent-session");
    const fixedClock = Math.floor(Date.now() / 1000) * 1000;
    const proof = await f.freezeSyntheticProof(fixedClock);
    const writer = createPool({ uri: databaseUrl!, connectionLimit: 1, timezone: "+07:00" });
    const reader = createPool({ uri: databaseUrl!, connectionLimit: 1, timezone: "Z" });
    let writerId = "";
    const writerCheckout = {
      async getConnection() {
        const c = await writer.getConnection();
        try {
          await c.query("SET SESSION time_zone = '+00:00'");
          const [[r]] = await c.query<RowDataPacket[]>("SELECT CONNECTION_ID() AS id");
          writerId = String(r.id);
          return c;
        } catch (error) {
          c.destroy();
          throw error;
        }
      },
    };
    try {
      const result = await f.service({ fixedClock, checkout: writerCheckout })(f.command);
      if (result.kind !== "created") throw new Error("fixture: expected committed alias");
      const { receipt } = result;
      const c = await reader.getConnection();
      try {
        await c.query("SET SESSION time_zone = '+00:00'");
        const [[session]] = await c.query<RowDataPacket[]>("SELECT CONNECTION_ID() AS id");
        expect(writerId).toMatch(/^[1-9][0-9]*$/);
        expect(String(session.id)).not.toBe(writerId);
        const [[stored]] = await c.execute<RowDataPacket[]>(`SELECT
          UNIX_TIMESTAMP(a.confirmed_at) AS confirmed_s,
          UNIX_TIMESTAMP(e.captured_at) AS captured_s,
          UNIX_TIMESTAMP(e.retention_until) AS retained_s,
          o.receipt_json
          FROM user_food_aliases a JOIN food_evidence e ON e.owner_user_id=a.user_id
          JOIN ${fixtureOperationTable} o ON o.holder=a.user_id AND o.alias_id=a.id
          WHERE a.user_id=? AND a.id=? AND e.id=? AND o.request_key=?`,
          [owner, receipt.aliasId, receipt.confirmationId, f.command.requestKey]);
        expect(Number(stored.confirmed_s) * 1000).toBe(proof.confirmedAtMs);
        expect(Number(stored.captured_s) * 1000).toBe(proof.confirmedAtMs);
        expect(Number(stored.retained_s) * 1000).toBe(proof.evidenceUntilMs);
        expect(JSON.parse(stored.receipt_json)).toStrictEqual(receipt);
        const [row] = await drizzle(c).select().from(userFoodAliases).where(eq(userFoodAliases.id, receipt.aliasId));
        expect(personalAliasRevision(row)).toBe(receipt.aliasRevision);
      } finally { c.release(); }
      expect(await f.service({ fixedClock: fixedClock + 1 })(f.command))
        .toStrictEqual({ kind: "replayed", receipt });
    } finally {
      await Promise.all([writer.end(), reader.end()]);
    }
  });

  it("primeira confirmação persiste somente os instantes da prova lida e autorizada, mesmo após reuso da representação", async () => {
    const f = await firstAliasFixture("confirmation-snapshot");
    const fixedClock = Math.floor(Date.now() / 1000) * 1000;
    const original = await f.freezeSyntheticProof(fixedClock);
    const baseline = await f.rows();
    const outside = async () => {
      const [[personal]] = await pool.execute<RowDataPacket[]>(`SELECT COUNT(*) AS total FROM user_food_aliases
        WHERE user_id<>? AND normalized_alias=?`,[owner,f.normalizedAlias]);
      const [[global]] = await pool.execute<RowDataPacket[]>(`SELECT COUNT(*) AS total FROM food_aliases
        WHERE normalized_alias=?`,[f.normalizedAlias]);
      return {personal:Number(personal.total),global:Number(global.total)};
    };
    const outsideBefore = await outside();
    expect(outsideBefore).toEqual({personal:0,global:0});
    const reused = vi.fn((value:CreateProof) => {
      expect(value).toMatchObject(original);
      // Simulate a mutable representation being reused by the authority after
      // eligibility. The durable proof row stays unchanged throughout.
      Object.assign(value,{confirmedAtMs:fixedClock-2000,validUntilMs:fixedClock+300_000,
        evidenceUntilMs:fixedClock+360_000});
    });
    const created = await f.service({fixedClock,reuseProofAfterEligibility:reused})(f.command);
    expect(reused).toHaveBeenCalledTimes(1);
    if (created.kind !== "created") throw new Error("fixture: missing committed alias");
    const receipt = created.receipt;
    const cold = createPool({uri:databaseUrl!,connectionLimit:1,timezone:"Z"});
    try {
      const c = await cold.getConnection();
      try {
        await c.query("SET SESSION time_zone = '+00:00'");
        const [[stored]] = await c.execute<RowDataPacket[]>(`SELECT
          a.user_id,a.food_variant_id,a.alias,a.normalized_alias,
          UNIX_TIMESTAMP(a.confirmed_at) AS confirmed_s,
          UNIX_TIMESTAMP(e.captured_at) AS captured_s,
          UNIX_TIMESTAMP(e.retention_until) AS retained_s,o.receipt_json,
          e.content_hash
          FROM user_food_aliases a JOIN food_evidence e ON e.owner_user_id=a.user_id
          JOIN ${fixtureOperationTable} o ON o.holder=a.user_id AND o.alias_id=a.id
          WHERE a.user_id=? AND a.id=? AND e.id=? AND o.request_key=?`,
          [owner,receipt.aliasId,receipt.confirmationId,f.command.requestKey]);
        expect(stored).toMatchObject({user_id:owner,food_variant_id:f.command.variantId,
          alias:f.command.alias,normalized_alias:f.normalizedAlias,content_hash:receipt.confirmationHash});
        expect(Number(stored.confirmed_s)*1000).toBe(original.confirmedAtMs);
        expect(Number(stored.captured_s)*1000).toBe(original.confirmedAtMs);
        expect(Number(stored.retained_s)*1000).toBe(original.evidenceUntilMs);
        expect(JSON.parse(stored.receipt_json)).toStrictEqual(receipt);
        const [row] = await drizzle(c).select().from(userFoodAliases).where(eq(userFoodAliases.id,receipt.aliasId));
        expect(personalAliasRevision(row)).toBe(receipt.aliasRevision);
      } finally { c.release(); }
    } finally { await cold.end(); }
    expect(await f.service({fixedClock:fixedClock+1})(f.command)).toStrictEqual({kind:"replayed",receipt});
    expect(await f.rows()).toEqual({aliases:[{id:receipt.aliasId,status:"active",current_slot:1}],
      evidence:baseline.evidence+1,operations:1});
    expect(await outside()).toEqual(outsideBefore);

    const expired = await firstAliasFixture("snapshot-expired");
    const deadline = await expired.freezeSyntheticProof(fixedClock);
    const expiredBefore = await expired.rows();
    const unexpected = vi.fn();
    expect(await expired.service({fixedClock:deadline.validUntilMs,reuseProofAfterEligibility:unexpected})(expired.command))
      .toStrictEqual(denied);
    expect(unexpected).not.toHaveBeenCalled();
    expect(await expired.rows()).toStrictEqual(expiredBefore);
  });

  it("reverte alias e não emite evidência ou recibo se o prazo de retenção não cabe em segundos", async () => {
    const f = await firstAliasFixture("fractional-retention-refusal");
    const fixedClock = Math.floor(Date.now() / 1000) * 1000;
    const proof = await f.freezeSyntheticProof(fixedClock, 750);
    expect(proof.evidenceUntilMs % 1000).toBe(750);
    const before = await f.rows();
    expect(before.aliases).toEqual([]);
    expect(before.operations).toBe(0);
    await expect(f.service({ fixedClock })(f.command)).rejects.toThrow("unrepresentable evidence retention");
    // The rejecting transaction destroys its checkout. Observe through a
    // different pool checkout and preserve any pre-existing seed evidence.
    expect(await f.rows()).toStrictEqual(before);
  });

  it("recusa vínculo existente sem alias do titular sem criar evento ou recibo", async () => {
    const f = await firstAliasFixture("dangling-binding");
    const baseline = await f.rows();
    // The trusted variant seed already records one unrelated confirmation.
    expect(baseline).toEqual({ aliases: [], evidence: 1, operations: 0 });
    await f.seedDanglingBinding();
    const before = await f.rows();
    expect(before).toEqual({ ...baseline, operations: 1 });
    await expect(f.service()(f.command)).rejects.toThrow("unresolved request binding");
    expect(await f.rows()).toEqual(before);
  });

  it("primeira confirmação deixa recibo legível; retry após revogação não ressuscita", async () => {
    const f = await firstAliasFixture("lifecycle");
    const baseline = await f.rows();
    expect((await onFreshDatabaseSession(() => observeAlias(f.normalizedAlias, owner))).result.kind).toBe("miss");
    const created = await f.service()(f.command);
    expect(created.kind).toBe("created");
    if (created.kind !== "created") throw new Error("fixture: missing receipt");
    const { receipt } = created;
    const actual = await onFreshDatabaseSession(async () => ({
      own: await observeAlias(f.normalizedAlias, owner),
      foreign: await observeAlias(f.normalizedAlias, other),
    }));
    expect(actual.result.own).toMatchObject({kind:"match", variantId:receipt.variantId});
    expect(actual.result.foreign.kind).toBe("miss");
    expect(await f.service()(f.command)).toEqual({kind:"replayed",receipt});
    expect(await f.service({holder:other})(f.command)).toEqual(denied);
    expect(await f.service()({...f.command,variantId:f.command.variantId+1})).toEqual({kind:"conflict"});
    const [row] = await db.select().from(userFoodAliases).where(eq(userFoodAliases.id, receipt.aliasId));
    expect(personalAliasRevision(row)).toBe(receipt.aliasRevision);
    const cold = createPool({ uri: databaseUrl!, connectionLimit: 1, timezone: "Z" });
    try {
      expect(await f.revoker(receipt,drizzle(cold))({...receipt,requestKey:"ci_exact_create_revoke"}))
        .toMatchObject({kind:"revoked"});
    } finally { await cold.end(); }
    expect((await onFreshDatabaseSession(() => observeAlias(f.normalizedAlias, owner))).result.kind).toBe("miss");
    const revoked = await f.rows();
    expect(revoked).toEqual({aliases:[{id:receipt.aliasId,status:"revoked",current_slot:null}],
      evidence:baseline.evidence+1,operations:1});
    expect(await f.service()(f.command)).toEqual({kind:"previously_revoked"});
    const freshKey = {...f.command,requestKey:"ci_first_alias_lifecycle_02"};
    expect(await f.service({approved:freshKey})(freshKey)).toEqual({kind:"conflict"});
    expect(await f.rows()).toEqual(revoked);
  });

  it("primeiro sucessor exige confirmação nova e exata; concorrência não duplica nem restaura o anterior", async () => {
    const initialTarget = await seedTarget("successor-first", null, 100);
    const newTarget = await seedTarget("successor-second", null, 200);
    const alternative = await seedTarget("successor-third", null, 300);
    const f = await firstAliasFixture("successor-lineage", initialTarget.variantId);
    const created = await f.service()(f.command);
    if (created.kind !== "created") throw new Error("fixture: missing original receipt");
    const prior = created.receipt;
    const meal = await insert("INSERT INTO meals (userId, mealLabel) VALUES (?, 'Fixture histórica')", [owner]);
    const snapshot = JSON.stringify({ foodId: initialTarget.foodId, calories: 33, source: "synthetic_history" });
    const item = await insert(`INSERT INTO mealItems
      (mealId, foodId, itemType, foodName, canonicalName, portionText, calories, protein, carbs, fat, foodSnapshotJson)
      VALUES (?, ?, 'food', 'Histórico', 'Histórico', '33 g', 33, 1, 2, 3, ?)`, [meal, initialTarget.foodId, snapshot]);
    const readState = async () => {
      const [aliases] = await pool.execute<RowDataPacket[]>(`SELECT * FROM user_food_aliases
        WHERE user_id=? AND normalized_alias=? ORDER BY id`, [owner,f.normalizedAlias]);
      const [evidence] = await pool.execute<RowDataPacket[]>(`SELECT * FROM food_evidence
        WHERE owner_user_id=? AND food_variant_id IN (?,?,?) ORDER BY id`,
        [owner,initialTarget.variantId,newTarget.variantId,alternative.variantId]);
      const [operations] = await pool.execute<RowDataPacket[]>(`SELECT * FROM ${fixtureOperationTable}
        WHERE holder=? ORDER BY request_key`, [owner]);
      const [history] = await pool.execute<RowDataPacket[]>("SELECT * FROM mealItems WHERE id=?", [item]);
      return { aliases, evidence, operations, history };
    };
    const baseCommand = { alias:f.command.alias, variantId:newTarget.variantId,
      variantRevision:digest("ci:known-eligible:" + newTarget.variantId), requestKey:"ci_alias_successor_01",
      predecessorRequestKey:f.command.requestKey, predecessorAliasId:prior.aliasId,
      predecessorAliasRevision:prior.aliasRevision, predecessorVariantRevision:f.command.variantRevision, predecessorRevocationHash:digest("not-yet-revoked") };
    const original = await readState();
    expect(await f.successorService()(baseCommand)).toEqual(denied);
    expect(await readState()).toEqual(original);
    const priorRevocation = await f.revoker(prior,db)({ ...prior, requestKey:"ci_revoke_prior_alias" });
    expect(priorRevocation).toMatchObject({kind:"revoked"});
    const retired = await readState();
    const old = retired.aliases[0];
    expect(old).toMatchObject({id:prior.aliasId,status:"revoked",current_slot:null});
    expect(old.revocation_request_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(retired.history).toEqual(original.history);
    expect(retired.evidence).toEqual(original.evidence);
    expect(retired.operations).toEqual(original.operations);
    expect((await onFreshDatabaseSession(() => observeAlias(f.normalizedAlias,owner))).result.kind).toBe("miss");

    // Wait for genuine next-second ordering, not a clock or timestamp rewrite.
    async function freshConfirmationTime(revokedAt: Date) {
      const delay = Math.max(0, revokedAt.getTime() + 1000 - Date.now());
      expect(delay).toBeLessThan(3000);
      if (delay) await new Promise(resolve => setTimeout(resolve, delay + 5));
      const now = Math.floor(Date.now()/1000)*1000;
      expect(now).toBeGreaterThan(revokedAt.getTime());
      return now;
    }
    const confirmedAtMs = await freshConfirmationTime(old.revoked_at);
    const command = { ...baseCommand, predecessorRevocationHash:String(old.revocation_request_hash) };
    type Command = typeof command;
    const proofFor = (c:Command, at = confirmedAtMs): SuccessorProof => ({
      ...c, holderId:owner, normalizedAlias:f.normalizedAlias, purpose:"successor_private_alias",
      confirmedAtMs:at, validUntilMs:confirmedAtMs+60_000,evidenceUntilMs:confirmedAtMs+120_000,
    });
    const create = f.successorService();
    // No confirmation, foreign holder, old key, stale revision or wrong hash.
    await f.freezeSuccessorProof(proofFor({ ...command,requestKey:"ci_alias_successor_seed" }));
    expect(await create(command)).toEqual(denied);
    expect(await f.successorService(other)(command)).toEqual(denied);
    expect(await create({ ...command,requestKey:f.command.requestKey })).toEqual(denied);
    expect(await create({ ...command,predecessorAliasRevision:digest("stale-revision") })).toEqual(denied);
    expect(await create({ ...command,predecessorVariantRevision:digest("stale-prior-target") })).toEqual(denied);
    expect(await create({ ...command,predecessorRevocationHash:digest("other-hash") })).toEqual({kind:"conflict"});
    const sameSecond = { ...command, requestKey:"ci_alias_successor_same_second" };
    await f.freezeSuccessorProof(proofFor(sameSecond,old.revoked_at.getTime()));
    expect(await create(sameSecond)).toEqual(denied);
    const staleTarget = { ...command,requestKey:"ci_alias_successor_stale_target",variantRevision:digest("stale-target") };
    await f.freezeSuccessorProof(proofFor(staleTarget));
    expect(await create(staleTarget)).toEqual(denied);
    const wrongProof = {...command,requestKey:"ci_alias_successor_wrong_proof"};
    await f.freezeSuccessorProof({...proofFor(wrongProof),predecessorRevocationHash:digest("wrong-proof-hash")});
    expect(await create(wrongProof)).toEqual(denied);
    const expired = {...command,requestKey:"ci_alias_successor_expired"};
    await f.freezeSuccessorProof({...proofFor(expired),validUntilMs:confirmedAtMs});
    expect(await create(expired)).toEqual(denied);
    const impossibleDeadline = {...command,requestKey:"ci_alias_successor_fractional_retention"};
    await f.freezeSuccessorProof({...proofFor(impossibleDeadline),evidenceUntilMs:confirmedAtMs+120_001});
    // The actual adapter discovers this after inserting the alias; the
    // existing transaction must roll back all effects, not emit a receipt.
    await expect(create(impossibleDeadline)).rejects.toThrow("unrepresentable evidence retention");
    expect(await readState()).toEqual(retired);

    // Both independently frozen approvals are valid; holder serialization +
    // single-predecessor check and the existing unique slot allow just one.
    const competing = {...command,requestKey:"ci_alias_successor_02",variantId:alternative.variantId,
      variantRevision:digest("ci:known-eligible:" + alternative.variantId)};
    await f.freezeSuccessorProof(proofFor(command));
    await f.freezeSuccessorProof(proofFor(competing));
    const admissions = await Promise.all([create(command),f.successorService()(competing)]);
    expect(admissions.map(r => r.kind).sort()).toEqual(["conflict","created"]);
    const winnerIndex = admissions.findIndex(r => r.kind==="created");
    const winner = admissions[winnerIndex], winnerCommand = [command,competing][winnerIndex];
    if (winner.kind !== "created") throw new Error("fixture: missing successor receipt");
    const successor = winner.receipt;
    expect(successor.aliasId).not.toBe(prior.aliasId);
    expect(successor.confirmationId).not.toBe(prior.confirmationId);
    expect(successor.variantId).toBe(winnerCommand.variantId);
    const active = await readState();
    expect(active.aliases).toHaveLength(2);
    expect(active.aliases[0]).toEqual(old);
    expect(active.aliases[1]).toMatchObject({id:successor.aliasId,food_variant_id:successor.variantId,status:"active",current_slot:1});
    expect(active.evidence.filter(e=>e.id!==successor.confirmationId)).toEqual(retired.evidence);
    expect(active.operations.filter(o=>o.alias_id!==successor.aliasId)).toEqual(retired.operations);
    expect(active.history).toEqual(retired.history);
    expect((await onFreshDatabaseSession(() => observeAlias(f.normalizedAlias,owner))).result)
      .toMatchObject({kind:"match",variantId:successor.variantId});
    expect((await onFreshDatabaseSession(() => observeAlias(f.normalizedAlias,other))).result.kind).toBe("miss");
    expect(await f.successorService()(winnerCommand)).toEqual({kind:"replayed",receipt:successor});
    expect(await f.successorService()({...winnerCommand,variantRevision:digest("other-revision")})).toEqual({kind:"conflict"});
    expect(await f.service()(f.command)).toEqual({kind:"previously_revoked"});
    expect(await f.revoker(prior,db)({...prior,requestKey:"ci_revoke_prior_alias"})).toEqual(priorRevocation);
    expect(await readState()).toEqual(active);

    expect(await f.revoker(successor,db)({...successor,requestKey:"ci_revoke_successor_alias"})).toMatchObject({kind:"revoked"});
    const twoRetired = await readState();
    expect(twoRetired.aliases[0]).toEqual(old);
    expect(twoRetired.aliases[1]).toMatchObject({id:successor.aliasId,status:"revoked",current_slot:null});
    expect(await f.successorService()(winnerCommand)).toEqual({kind:"previously_revoked"});
    const next = {...winnerCommand,requestKey:"ci_alias_successor_chain_03",predecessorRequestKey:winnerCommand.requestKey,
      predecessorAliasId:successor.aliasId,predecessorAliasRevision:successor.aliasRevision,
      predecessorVariantRevision:winnerCommand.variantRevision,predecessorRevocationHash:String(twoRetired.aliases[1].revocation_request_hash)};
    const nextAt = await freshConfirmationTime(twoRetired.aliases[1].revoked_at);
    await f.freezeSuccessorProof({...proofFor(next,nextAt),validUntilMs:nextAt+60_000,evidenceUntilMs:nextAt+120_000});
    expect(await f.successorService()(next)).toEqual(denied);
    const branch = {...command,requestKey:"ci_alias_successor_branch_03"};
    await f.freezeSuccessorProof({...proofFor(branch,nextAt),validUntilMs:nextAt+60_000,evidenceUntilMs:nextAt+120_000});
    expect(await f.successorService()(branch)).toEqual({kind:"conflict"});
    expect(await readState()).toEqual(twoRetired);
    expect((await onFreshDatabaseSession(() => observeAlias(f.normalizedAlias,owner))).result.kind).toBe("miss");
  }, 30_000);

  it("confere variante e revisão na reentrega da aquisição sem novos efeitos", async () => {
    const target = await seedTarget("first-alias-replay-reconciliation", null, 100);
    const wrongTarget = await seedTarget("first-alias-other-replay-variant", null, 200);
    const f = await firstAliasFixture("replay-reconciliation", target.variantId);
    const created = await f.service()(f.command);
    if (created.kind !== "created") throw new Error("fixture: missing committed acquisition");
    const { receipt } = created;
    const meal = await insert("INSERT INTO meals (userId, mealLabel) VALUES (?, 'Fixture histórica')", [owner]);
    const snapshot = JSON.stringify({ foodId: target.foodId, calories: 33, source: "synthetic_history" });
    const item = await insert(`INSERT INTO mealItems
      (mealId, foodId, itemType, foodName, canonicalName, portionText, calories, protein, carbs, fat, foodSnapshotJson)
      VALUES (?, ?, 'food', 'Histórico', 'Histórico', '33 g', 33, 1, 2, 3, ?)`, [meal, target.foodId, snapshot]);
    const readFixtureState = async () => {
      const reader = createPool({ uri: databaseUrl!, connectionLimit: 1, timezone: "Z" });
      try {
        const [aliases] = await reader.execute<RowDataPacket[]>(`SELECT * FROM user_food_aliases
          WHERE user_id=? AND normalized_alias=? ORDER BY id`, [owner, f.normalizedAlias]);
        const [evidence] = await reader.execute<RowDataPacket[]>(`SELECT * FROM food_evidence
          WHERE owner_user_id=? AND food_variant_id=? ORDER BY id`, [owner, target.variantId]);
        const [operations] = await reader.execute<RowDataPacket[]>(`SELECT * FROM ${fixtureOperationTable}
          WHERE holder=? AND request_key=?`, [owner, f.command.requestKey]);
        const [history] = await reader.execute<RowDataPacket[]>(
          "SELECT * FROM mealItems WHERE id=?", [item]);
        return { aliases, evidence, operations, history };
      } finally {
        await reader.end();
      }
    };

    const initial = await readFixtureState();
    expect(initial.aliases).toHaveLength(1);
    expect(initial.evidence).toContainEqual(expect.objectContaining({ id: receipt.confirmationId }));
    expect(initial.operations).toHaveLength(1);
    expect(initial.history[0].foodSnapshotJson).toBe(snapshot);
    expect(await f.service()(f.command)).toStrictEqual({ kind: "replayed", receipt });
    expect(await readFixtureState()).toStrictEqual(initial);

    // Change only the synthetic receipt in the fixture ledger, independently
    // for each comparison. Keep the original alias, holder, key and fingerprint.
    for (const changed of [
      { ...receipt, variantId: wrongTarget.variantId },
      { ...receipt, aliasRevision: digest("fixture-other-alias-revision") },
    ]) {
      const [updated] = await pool.execute<ResultSetHeader>(`UPDATE ${fixtureOperationTable}
        SET receipt_json=? WHERE holder=? AND request_key=?`,
      [JSON.stringify(changed), owner, f.command.requestKey]);
      expect(updated.affectedRows).toBe(1);
      const before = await readFixtureState();
      await expect(f.service()(f.command)).rejects.toThrow("personal-alias-create: inconsistent replay alias");
      expect(await readFixtureState()).toStrictEqual(before);
    }

    await pool.execute(`UPDATE ${fixtureOperationTable}
      SET receipt_json=? WHERE holder=? AND request_key=?`,
    [JSON.stringify(receipt), owner, f.command.requestKey]);
    expect(await f.revoker(receipt, db)({ ...receipt, requestKey: "ci_exact_replay_revoke" }))
      .toMatchObject({ kind: "revoked" });
    // Expire only the synthetic evidence to prove re-delivery is not based on
    // re-authorizing the acquisition; no production retention policy changes.
    await db.update(foodEvidence).set({ retentionUntil: new Date(Date.now() - 1_000) })
      .where(and(eq(foodEvidence.id, receipt.confirmationId), eq(foodEvidence.ownerUserId, owner)));
    const retired = await readFixtureState();
    expect(retired.aliases).toMatchObject([{ status: "revoked", current_slot: null }]);
    expect(retired.history).toStrictEqual(initial.history);
    expect(await f.service()(f.command)).toStrictEqual({ kind: "previously_revoked" });
    expect(await readFixtureState()).toStrictEqual(retired);
  });

  it("primeira aquisição preserva o alias global homônimo e não publica outra linha global", async () => {
    const f = await firstAliasFixture("global-write-boundary");
    const catalog = await seedTarget("acquisition-global-control", null, 200);
    const aliasId = await insert(`INSERT INTO food_aliases
      (food_id, food_variant_id, alias, normalized_alias, status, governance_status, source_id, source_version)
      VALUES (?, ?, ?, ?, 'active', 'verified', ?, 'v1')`,
    [catalog.foodId, catalog.variantId, f.command.alias, f.normalizedAlias, catalog.sourceId]);

    // An ineligible row may be invisible to the resolver. The SQL oracle
    // deliberately includes every status, locale and governance state.
    const globalRows = async () => (await pool.execute<RowDataPacket[]>(`SELECT
      id, food_id, food_variant_id, alias, normalized_alias, locale, status,
      governance_status, revision, source_id, source_version, created_at, updated_at
      FROM food_aliases WHERE normalized_alias=? ORDER BY id`, [f.normalizedAlias]))[0];
    const globalBefore = await globalRows();
    expect(globalBefore).toEqual([expect.objectContaining({
      id: aliasId, food_variant_id: catalog.variantId, status: "active", governance_status: "verified",
    })]);
    const asGlobal = {action: "propose", variantId: catalog.variantId, grams: 65, calories: 130, origin: "catalog"};
    const resolvePair = () => onFreshDatabaseSession(async () => ({
      own: await resolveRestartFixture(f.normalizedAlias, owner),
      foreign: await resolveRestartFixture(f.normalizedAlias, other),
    }));
    const baseline = await resolvePair();
    expect(baseline.result.own).toEqual(asGlobal);
    expect(baseline.result.foreign).toEqual(asGlobal);

    const create = f.service();
    const created = await create(f.command);
    if (created.kind !== "created") throw new Error("fixture: missing personal acquisition");
    expect(created.receipt.variantId).not.toBe(catalog.variantId);
    expect(await globalRows()).toEqual(globalBefore);
    const written = await f.rows();
    expect(written).toMatchObject({
      aliases: [{id: created.receipt.aliasId, status: "active", current_slot: 1}], operations: 1,
    });

    expect(await create(f.command)).toEqual({kind: "replayed", receipt: created.receipt});
    const after = await resolvePair();
    expect(after.result.own).toEqual({
      action: "propose", variantId: created.receipt.variantId, grams: 65, calories: 65, origin: "memory",
    });
    expect(after.result.foreign).toEqual(asGlobal);
    expect(await globalRows()).toEqual(globalBefore);
    expect(await f.rows()).toEqual(written);
  });

  it("mede reuso literal no resolvedor após a primeira aquisição e antes e depois da revogação", async () => {
    const f = await firstAliasFixture("resolver-literal");
    const literal = `65 g de ${f.normalizedAlias}`;
    const observation = buildFoodObservationFixture({
      observationId: "fixture-alias-literal",
      rawInput: literal,
      normalizedInput: literal,
      identityHints: { foodName: f.normalizedAlias },
      quantityHints: { value: 65, unit: "g", servingText: null },
      surfaceSpan: { span: { start: 0, end: literal.length } },
      evidence: [],
    });
    // Fresh independent reads, with no previous decision or stored nutrition
    // injected into the resolver. Only the holder and knowledge state vary.
    const resolve = (userId: number) => resolveFoodObservation(observation, {
      userId, traceId: "fixture:alias-literal", knowledgeRevision: "fixture:fixed-catalog",
      policyVersion: "fixture:policy", resolverVersion: "fixture:resolver",
    }, createFoodV2KnowledgeRepository());
    const assertNoResolution = (decision: Awaited<ReturnType<typeof resolve>>) => {
      expect(decision.nextAction).not.toBe("propose");
      expect(decision.identity.variantId).toBeNull();
      expect(decision.nutrition.consumed).toBeNull();
    };

    const before = await onFreshDatabaseSession(() => resolve(owner));
    assertNoResolution(before.result);
    const created = await f.service()(f.command);
    if (created.kind !== "created") throw new Error("fixture: missing acquisition");
    const { receipt } = created;

    const after = await onFreshDatabaseSession(async () => ({
      own: await resolve(owner),
      other: await resolve(other),
    }));
    expect(after.result.own).toMatchObject({
      nextAction: "propose", identity: { variantId: receipt.variantId },
      quantity: { value: 65, unit: "g", grams: 65 },
      nutrition: { consumed: { calories: 65 } },
    });
    assertNoResolution(after.result.other);

    expect(await f.revoker(receipt, db)({...receipt, requestKey: "ci_exact_resolver_literal"}))
      .toMatchObject({kind: "revoked"});
    const retired = await onFreshDatabaseSession(() => resolve(owner));
    assertNoResolution(retired.result);
    expect(new Set([before.id, after.id, retired.id]).size).toBe(3);
  });

  it("verifica aquisição e revogação em texto sintético pelo C1 e C2 reais", async () => {
    const f = await firstAliasFixture("linguagem");
    const fixedClock = Math.floor(Date.now() / 1_000) * 1_000;
    const now = new Date(fixedClock + 1_000);
    await f.freezeSyntheticProof(fixedClock);
    // The alternate surface is never inserted as a second lexical entry.
    const literal = "65 g de " + f.command.alias;
    const alternate = "65 gramas de " + f.command.alias;
    const unrelatedName = "alimento distinto zevalon";
    const pins = await onFreshDatabaseSession(async () => {
      const read = (ownerUserId: number) => readGovernedLinguisticLexicon({ locale: "pt-BR", ownerUserId, now });
      return { own: (await read(owner)).revision, foreign: (await read(other)).revision };
    });
    const evaluate = async (text: string, userId: number, revision: string, name: string) => {
      const items = await comprehendFoodLanguage({
        rawText: text, modality: "text", sourceRef: "fixture:alias-language",
        ownerUserId: userId, lexiconRevision: revision, locale: "pt-BR", now,
      }, governedLinguisticLexiconStore);
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        identityHints: { foodName: name }, quantityHints: { value: 65, unit: "g" },
      });
      return resolveFoodObservation(items[0]!, {
        userId, traceId: "fixture:alias-language", knowledgeRevision: "fixture:fixed-catalog",
        policyVersion: "fixture:policy", resolverVersion: "fixture:resolver", now,
      }, createFoodV2KnowledgeRepository());
    };
    const read = () => onFreshDatabaseSession(async () => ({
      own: await evaluate(alternate, owner, pins.result.own, f.normalizedAlias),
      literal: await evaluate(literal, owner, pins.result.own, f.normalizedAlias),
      foreign: await evaluate(alternate, other, pins.result.foreign, f.normalizedAlias),
      unrelated: await evaluate("65 gramas de " + unrelatedName, owner, pins.result.own, unrelatedName),
    }));
    const notResolved = (decision: Awaited<ReturnType<typeof evaluate>>) => {
      expect(decision.nextAction).not.toBe("propose");
      expect(decision.identity.variantId).toBeNull();
      expect(decision.nutrition.consumed).toBeNull();
    };
    const before = await read();
    Object.values(before.result).forEach(notResolved);
    const created = await f.service({ fixedClock })(f.command);
    if (created.kind !== "created") throw new Error("fixture: missing committed acquisition");
    expect(created.receipt.variantId).toBe(f.command.variantId);
    const after = await read();
    for (const result of [after.result.literal, after.result.own]) {
      expect(result).toMatchObject({
        nextAction: "propose", identity: { variantId: f.command.variantId },
        quantity: { grams: 65 }, nutrition: { consumed: { calories: 65 } },
      });
    }
    notResolved(after.result.foreign);
    notResolved(after.result.unrelated);
    expect(await f.revoker(created.receipt, db)({
      ...created.receipt, requestKey: "ci_exact_alias_language_revoked",
    })).toMatchObject({ kind: "revoked" });
    const retired = await read();
    Object.values(retired.result).forEach(notResolved);
    expect(new Set([pins.id, before.id, after.id, retired.id]).size).toBe(4);
  });

  it("reconcilia aquisição e revogação do alias em novos processos sem vazar para outro titular", async () => {
    const f = await firstAliasFixture("process-restart");
    const fixedClock = Math.floor(Date.now() / 1_000) * 1_000;
    const now = new Date(fixedClock + 1_000);
    await f.freezeSyntheticProof(fixedClock);
    const before = await onFreshDatabaseSession(async () => ({
      own: await resolveRestartFixture(f.normalizedAlias, owner),
      foreign: await resolveRestartFixture(f.normalizedAlias, other),
      ownText: await resolveRestartText(f.normalizedAlias, owner, now),
      foreignText: await resolveRestartText(f.normalizedAlias, other, now),
    }));
    for (const result of Object.values(before.result)) {
      expect(result.action).not.toBe("propose");
      expect(result).toMatchObject({variantId: null, calories: null});
    }
    const created = await f.service({ fixedClock })(f.command);
    if (created.kind !== "created") throw new Error("fixture: missing committed acquisition");
    expect(created.receipt.variantId).toBe(f.command.variantId);
    const stored = await f.rows();
    expect(stored).toMatchObject({aliases: [{id: created.receipt.aliasId, status: "active", current_slot: 1}], operations: 1});

    const readInNewProcess = () => {
      const exchange = mkdtempSync(join(tmpdir(), "food-v2-alias-restart-"));
      try {
        const require = createRequire(import.meta.url);
        const runner = join(dirname(require.resolve("vitest/package.json")), "vitest.mjs");
        const child = spawnSync(process.execPath, [runner, "run", fileURLToPath(import.meta.url),
          "--testNamePattern", restartReaderTitle, "--pool=threads", "--maxWorkers=1", "--minWorkers=1"], {
          env: {
            PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
            NODE_ENV: "test",
            FOOD_V2_TEST_DB_ISOLATED: "1", FOOD_V2_TEST_MODE: "upgrade",
            FOOD_V2_REVOCATION_TEST_DB: databaseUrl!, FOOD_V2_ALIAS_FIXTURE_READER: "1",
            FOOD_V2_ALIAS_FIXTURE_HOLDER: String(owner), FOOD_V2_ALIAS_FIXTURE_OTHER: String(other),
            FOOD_V2_ALIAS_FIXTURE_DIRECTORY: exchange,
            FOOD_V2_ALIAS_FIXTURE_LANGUAGE_CLOCK: String(now.getTime()),
          },
          encoding: "utf8", timeout: 30_000, maxBuffer: 256 * 1024,
        });
        if (child.error) throw child.error;
        expect(child.status, child.stderr || child.stdout).toBe(0);
        const after = JSON.parse(readFileSync(join(exchange, "result.json"), "utf8"));
        expect(after.pid).toBe(child.pid);
        expect(after.pid).not.toBe(process.pid);
        expect(after.session).toMatch(/^[1-9][0-9]*$/);
        return after;
      } finally { rmSync(exchange, {recursive: true, force: true}); }
    };

    const after = readInNewProcess();
    expect(after.session).not.toBe(before.id);
    expect(after.own).toMatchObject({
      action: "propose", variantId: created.receipt.variantId, grams: 65, calories: 65, origin: "memory",
    });
    expect(after.foreign.action).not.toBe("propose");
    expect(after.foreign).toMatchObject({variantId: null, calories: null});
    expect(after.ownText).toEqual({
      revision: before.result.ownText.revision, action: "propose",
      variantId: f.command.variantId, grams: 65, calories: 65,
    });
    expect(after.foreignText).toEqual(before.result.foreignText);
    expect(await f.rows()).toEqual(stored);

    expect(await f.revoker(created.receipt, db)({
      ...created.receipt, requestKey: "ci_exact_process_restart_revoked",
    })).toMatchObject({kind: "revoked"});
    const revoked = await f.rows();
    expect(revoked).toMatchObject({
      aliases: [{id: created.receipt.aliasId, status: "revoked", current_slot: null}],
      evidence: stored.evidence, operations: stored.operations,
    });
    const retired = readInNewProcess();
    expect(retired.pid).not.toBe(after.pid);
    expect(new Set([before.id, after.session, retired.session]).size).toBe(3);
    for (const result of [retired.own, retired.foreign]) {
      expect(result.action).not.toBe("propose");
      expect(result).toMatchObject({variantId: null, calories: null});
    }
    expect(retired.ownText).toEqual(before.result.ownText);
    expect(retired.foreignText).toEqual(before.result.foreignText);
    expect(await f.rows()).toEqual(revoked);
  }, 75_000);

  it("prefere o novo alimento explícito ao alias pessoal anterior do mesmo titular", async () => {
    const personal = await seed("explicit-food-precedence", undefined, {
      normalizedAlias: "alimento pessoal de teste", calories: 120,
    });
    const alternative = await seedTarget("explicit-food-alternative", null, 200);
    const explicitName = "alimento alternativo de teste";
    await insert(`INSERT INTO food_aliases
      (food_id, food_variant_id, alias, normalized_alias, status, governance_status, source_id, source_version)
      VALUES (?, ?, ?, ?, 'active', 'verified', ?, 'v1')`,
      [alternative.foodId, alternative.variantId, explicitName, explicitName, alternative.sourceId]);
    const context = { userId: owner, traceId: "fixture:explicit-food", knowledgeRevision: "fixture:fixed-catalog",
      policyVersion: "fixture:policy", resolverVersion: "fixture:resolver" };
    const incoming = (id: string, name: string, grams: number) => {
      const text = `${grams} g de ${name}`;
      return buildFoodObservationFixture({ observationId: id, rawInput: text, normalizedInput: text,
        identityHints: { foodName: name }, quantityHints: { value: grams, unit: "g", servingText: null },
        surfaceSpan: { sourceRef: id, span: { start: 0, end: text.length } }, evidence: [], normalizationPath: [],
      });
    };
    const first = await onFreshDatabaseSession(() => resolveFoodObservation(
      incoming("obs-explicit-food-prior", personal.normalizedAlias, 65), context, createFoodV2KnowledgeRepository()));
    expect(first.result).toMatchObject({
      nextAction: "propose", identity: {variantId: personal.input.variantId},
      quantity: {grams: 65}, nutrition: {consumed: {calories: 78}},
    });
    const frozen = JSON.stringify(first.result);
    const current = await onFreshDatabaseSession(() => resolveFoodObservation(
      incoming("obs-explicit-food-new", explicitName, 50), {...context, previousDecision: first.result},
      createFoodV2KnowledgeRepository()));
    expect(current.id).not.toBe(first.id);
    expect(current.result).toMatchObject({
      nextAction: "propose", identity: {variantId: alternative.variantId},
      quantity: {grams: 50}, nutrition: {consumed: {calories: 100}},
    });
    expect(current.result.evidence).toContainEqual(expect.objectContaining({
      field: "identity.foodName", origin: "catalog", value: explicitName,
    }));
    expect(current.result.evidence).not.toContainEqual(expect.objectContaining({
      field: "identity.foodName", origin: "memory", value: personal.normalizedAlias,
    }));
    expect(JSON.stringify(first.result)).toBe(frozen);
    expect(await personal.readAlias()).toMatchObject({userId: owner, status: "active", currentSlot: 1});
  });

  it("revoga só o alias do titular e preserva o outro alias e a alternativa global", async () => {
    const alias = "expressao comum de escopo fixture";
    const g = await seedTarget("scope-fallback-global", null, 100);
    const globalAliasId = await insert(`INSERT INTO food_aliases
      (food_id, food_variant_id, alias, normalized_alias, status, governance_status, source_id, source_version)
      VALUES (?, ?, ?, ?, 'active', 'verified', ?, 'v1')`, [g.foodId, g.variantId, alias, alias, g.sourceId]);
    const literal = `50 g de ${alias}`;
    const first = buildFoodObservationFixture({
      observationId: "obs-scope-fixture", rawInput: literal, normalizedInput: literal,
      identityHints: { foodName: alias }, quantityHints: { value: 50, unit: "g", servingText: null },
      surfaceSpan: { span: { start: 0, end: literal.length } }, evidence: [],
    });
    const follow = buildFoodObservationFixture({
      observationId: first.observationId, rawInput: "50 g", normalizedInput: "50 g",
      surfaceSpan: { span: { start: 0, end: 4 } }, normalizationPath: [], evidence: [],
      identityHints: { foodName: null }, quantityHints: { value: 50, unit: "g", servingText: null },
    });
    type Decision = Awaited<ReturnType<typeof resolveFoodObservation>>;
    const run = (userId: number, previousDecision?: Decision) => resolveFoodObservation(previousDecision ? follow : first, {
      userId, traceId: "fixture:scope", knowledgeRevision: "fixture:fixed-catalog",
      policyVersion: "fixture:policy", resolverVersion: "fixture:resolver", previousDecision,
    }, createFoodV2KnowledgeRepository());
    const ex = (value: Decision, variantId: number, calories: number, origin: "catalog" | "memory") => {
      expect(value).toMatchObject({
        nextAction: "propose", identity: { variantId }, quantity: { grams: 50 },
        nutrition: { consumed: { calories } },
      });
      expect(value.evidence).toContainEqual(expect.objectContaining({
        field: "identity.foodName", origin, value: alias,
        anchor: expect.objectContaining({ sourceRef: `food-lookup:${value.decisionId}` }),
      }));
    };
    const baseline = await onFreshDatabaseSession(async () => [await run(owner), await run(other)] as const);
    for (const result of baseline.result) ex(result, g.variantId, 50, "catalog");
    // These two personal authorities are seeded: this witnesses coexistence
    // and selective revocation, not the separate first-acquisition flow.
    const a = await seed("scope-holder-a", undefined, { normalizedAlias: alias, calories: 180 });
    const b = await seed("scope-holder-b", undefined, { holder: other, normalizedAlias: alias, calories: 260 });
    const active = await onFreshDatabaseSession(async () => [await run(owner), await run(other)] as const);
    ex(active.result[0], a.input.variantId, 90, "memory");
    ex(active.result[1], b.input.variantId, 130, "memory");

    expect(await a.revoke()(a.input)).toMatchObject({ kind: "revoked" });
    const next = await onFreshDatabaseSession(async () => ({
      freshA: await run(owner), freshB: await run(other),
      continuedA: await run(owner, active.result[0]), continuedB: await run(other, active.result[1]),
    }));
    expect(new Set([baseline.id, active.id, next.id]).size).toBe(3);
    ex(next.result.freshA, g.variantId, 50, "catalog");
    ex(next.result.freshB, b.input.variantId, 130, "memory");
    ex(next.result.continuedB, b.input.variantId, 130, "memory");
    expect(next.result.continuedA).toMatchObject({
      nextAction: "clarify", identity: { variantId: null }, nutrition: { consumed: null },
    });
    expect(next.result.continuedA.evidence).not.toContainEqual(expect.objectContaining({
      field: "variant.variantId", value: a.input.variantId,
    }));
    expect(await b.readAlias()).toMatchObject({ userId: other, status: "active", currentSlot: 1 });
    const [globalRows] = await pool.execute<RowDataPacket[]>(`SELECT id, food_variant_id, status FROM food_aliases
      WHERE normalized_alias=?`, [alias]);
    expect(globalRows).toEqual([expect.objectContaining({ id: globalAliasId, food_variant_id: g.variantId, status: "active" })]);
  });

  it.runIf(precommitChild)(precommitChildTitle, async () => {
    const variantId = Number(process.env.FOOD_V2_ALIAS_FIXTURE_VARIANT);
    const fixedClock = Number(process.env.FOOD_V2_ALIAS_FIXTURE_CLOCK);
    const outputDir = process.env.FOOD_V2_ALIAS_FIXTURE_DIRECTORY;
    if (!Number.isSafeInteger(variantId) || variantId <= 0 ||
        !Number.isSafeInteger(fixedClock) || fixedClock <= 0 || !outputDir) {
      throw new Error("Invalid isolated precommit staging input");
    }
    const afterCommit = process.env.FOOD_V2_ALIAS_FIXTURE_AFTER_COMMIT === "1";
    const f = await firstAliasFixture(afterCommit ? "process-postcommit" : "process-precommit", variantId);
    const stop = (receipt: CreationReceipt): never => {
      writeFileSync(join(outputDir, afterCommit ? "committed.json" : "staged.json"),
        JSON.stringify({pid: process.pid, receipt}), {flag: "wx", mode: 0o600});
      process.kill(process.pid, "SIGKILL");
      throw new Error("fixture process survived termination");
    };
    await f.service(afterCommit ? {fixedClock, committed: stop} : {fixedClock, staged: stop})(f.command);
    throw new Error("fixture child returned from the isolated attempt");
  });

  it.skipIf(precommitChild)("retoma confirmação persistida após queda antes do commit", async () => {
    const f = await firstAliasFixture("process-precommit");
    const fixedClock = Date.now();
    const frozen = await f.freezeSyntheticProof(fixedClock);
    const baseline = await f.rows();
    const exchange = mkdtempSync(join(tmpdir(), "food-v2-alias-precommit-"));
    try {
      const require = createRequire(import.meta.url);
      const runner = join(dirname(require.resolve("vitest/package.json")), "vitest.mjs");
      const child = spawnSync(process.execPath, [runner, "run", fileURLToPath(import.meta.url),
        "--testNamePattern", precommitChildTitle, "--pool=threads", "--maxWorkers=1", "--minWorkers=1"], {
        env: {
          PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, NODE_ENV: "test",
          FOOD_V2_TEST_DB_ISOLATED: "1", FOOD_V2_TEST_MODE: "upgrade",
          FOOD_V2_REVOCATION_TEST_DB: databaseUrl!, FOOD_V2_ALIAS_FIXTURE_PRECOMMIT: "1",
          FOOD_V2_ALIAS_FIXTURE_HOLDER: String(owner), FOOD_V2_ALIAS_FIXTURE_OTHER: String(other),
          FOOD_V2_ALIAS_FIXTURE_VARIANT: String(f.command.variantId),
          FOOD_V2_ALIAS_FIXTURE_CLOCK: String(fixedClock), FOOD_V2_ALIAS_FIXTURE_DIRECTORY: exchange,
        },
        encoding: "utf8", timeout: 30_000, maxBuffer: 256 * 1024,
      });
      if (child.error) throw child.error;
      expect(child.signal, child.stderr || child.stdout).toBe("SIGKILL");
      const staged = JSON.parse(readFileSync(join(exchange, "staged.json"), "utf8"));
      expect(staged.pid).toBe(child.pid);
      expect(staged.pid).not.toBe(process.pid);
      expect(staged.receipt).toMatchObject({variantId: f.command.variantId});
      expect(await f.rows()).toEqual(baseline);
      expect(await f.service({holder: other, fixedClock})(f.command)).toEqual(denied);
      expect(await f.service({fixedClock})({...f.command, variantRevision: digest("other revision")})).toEqual(denied);
      expect(await f.rows()).toEqual(baseline);

      const created = await f.service({fixedClock: fixedClock + 1})(f.command);
      if (created.kind !== "created") throw new Error("fixture: confirmation not recoverable");
      expect(await f.service({fixedClock: fixedClock + 2})(f.command)).toEqual({
        kind: "replayed", receipt: created.receipt,
      });
      expect(await f.rows()).toMatchObject({aliases: [{id: created.receipt.aliasId, status: "active"}],
        evidence: baseline.evidence + 1, operations: baseline.operations + 1});

      const expired = await firstAliasFixture("process-precommit-expired");
      await expired.freezeSyntheticProof(fixedClock);
      const expiredBaseline = await expired.rows();
      expect(await expired.service({fixedClock: frozen.validUntilMs})(expired.command)).toEqual(denied);
      expect(await expired.rows()).toEqual(expiredBaseline);
    } finally { rmSync(exchange, {recursive: true, force: true}); }
  }, 45_000);

  it.skipIf(precommitChild)("recupera o mesmo recibo após queda entre commit e resposta da primeira confirmação", async () => {
    const f = await firstAliasFixture("process-postcommit");
    const fixedClock = Date.now();
    await f.freezeSyntheticProof(fixedClock);
    const baseline = await f.rows();
    const exchange = mkdtempSync(join(tmpdir(), "food-v2-alias-postcommit-"));
    try {
      const require = createRequire(import.meta.url);
      const runner = join(dirname(require.resolve("vitest/package.json")), "vitest.mjs");
      const child = spawnSync(process.execPath, [runner, "run", fileURLToPath(import.meta.url),
        "--testNamePattern", precommitChildTitle, "--pool=threads", "--maxWorkers=1", "--minWorkers=1"], {
        env: {
          PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
          NODE_ENV: "test", FOOD_V2_TEST_DB_ISOLATED: "1", FOOD_V2_TEST_MODE: "upgrade",
          FOOD_V2_REVOCATION_TEST_DB: databaseUrl!, FOOD_V2_ALIAS_FIXTURE_PRECOMMIT: "1",
          FOOD_V2_ALIAS_FIXTURE_AFTER_COMMIT: "1",
          FOOD_V2_ALIAS_FIXTURE_HOLDER: String(owner), FOOD_V2_ALIAS_FIXTURE_OTHER: String(other),
          FOOD_V2_ALIAS_FIXTURE_VARIANT: String(f.command.variantId),
          FOOD_V2_ALIAS_FIXTURE_CLOCK: String(fixedClock), FOOD_V2_ALIAS_FIXTURE_DIRECTORY: exchange,
        },
        encoding: "utf8", timeout: 30_000, maxBuffer: 256 * 1024,
      });
      if (child.error) throw child.error;
      expect(child.signal, child.stderr || child.stdout).toBe("SIGKILL");
      const committed = JSON.parse(readFileSync(join(exchange, "committed.json"), "utf8"));
      expect(committed.pid).toBe(child.pid);
      expect(committed.pid).not.toBe(process.pid);
      expect(committed.receipt).toMatchObject({variantId: f.command.variantId});
      const stored = await f.rows();
      expect(stored.aliases).toHaveLength(1);
      expect(stored).toMatchObject({
        aliases: [{id: committed.receipt.aliasId, status: "active", current_slot: 1}],
        evidence: baseline.evidence + 1, operations: baseline.operations + 1,
      });
      expect(await f.service({holder: other, fixedClock: fixedClock + 1})(f.command)).toEqual(denied);
      expect(await f.service({fixedClock: fixedClock + 2})(f.command)).toEqual({
        kind: "replayed", receipt: committed.receipt,
      });
      expect(await f.rows()).toEqual(stored);
    } finally { rmSync(exchange, {recursive: true, force: true}); }
  }, 45_000);

  it("primeira confirmação serializa dois escritores e desfaz falha entre gravações", async () => {
    const f = await firstAliasFixture("race");
    const baseline = await f.rows();
    await expect(f.service({fail:true})(f.command)).rejects.toThrow(f.failure.message);
    expect(await f.rows()).toEqual(baseline);
    const second = {...f.command,requestKey:"ci_first_alias_race_02"};
    const outcome = await Promise.all([f.service()(f.command), f.service({approved:second})(second)]);
    expect(outcome.map(r=>r.kind).sort()).toEqual(["conflict","created"]);
    const written = await f.rows();
    expect(written.aliases).toHaveLength(1);
    expect(written.aliases[0]).toMatchObject({status:"active",current_slot:1});
    expect(written.evidence).toBe(baseline.evidence+1);
  });

  it("reverte toda a exclusão quando uma evidência V2 impede a remoção da conta", async () => {
    const seed = "ci-purge-" + process.pid + "-" + Date.now();
    const a = await insert("INSERT INTO users (openId) VALUES (?)", [seed + "-a"]);
    const b = await insert("INSERT INTO users (openId) VALUES (?)", [seed + "-b"]);
    const mealA = await insert("INSERT INTO meals (userId, mealLabel) VALUES (?, ?)", [a, seed]);
    const mealB = await insert("INSERT INTO meals (userId, mealLabel) VALUES (?, ?)", [b, seed]);
    const addItem = (mealId: number) => insert(
      "INSERT INTO mealItems (mealId,foodName,canonicalName,portionText,calories,protein,carbs,fat) VALUES (?, ?, ?, '1g', 1, 0, 0, 0)",
      [mealId, seed, seed],
    );
    const itemA = await addItem(mealA);
    const itemB = await addItem(mealB);
    const secretA = await insert(
      "INSERT INTO appSecrets (secretKey,valueEncrypted,updatedByUserId) VALUES (?, 'synthetic-fixture-not-a-secret', ?)",
      [seed + "-attribution", a],
    );
    const sponsored = seed + "-sponsored";
    const unaffected = seed + "-unaffected";
    await pool.execute(
      "INSERT INTO billingEntitlements (id,beneficiaryUserId,sponsorUserId,sourceType,sourceId,entitlementsJson) VALUES (?, ?, ?, 'admin_override', ?, '{}'), (?, ?, NULL, 'admin_override', ?, '{}')",
      [sponsored, b, a, sponsored, unaffected, b, unaffected],
    );
    const userCatalog = await insert(
      "INSERT INTO foodCatalog (slug,name,servingLabel,gramsPerServing,calories,protein,carbs,fat,createdByUserId) VALUES (?, ?, '1g', 1, 1, 0, 0, 0, ?)",
      [seed + "-attributed", seed, a],
    );
    const globalCatalog = await insert(
      "INSERT INTO foodCatalog (slug,name,servingLabel,gramsPerServing,calories,protein,carbs,fat) VALUES (?, ?, '1g', 1, 1, 0, 0, 0)",
      [seed + "-global", seed],
    );
    const q = async (holder: number, suffix: string) => insert(
      "INSERT INTO whatsappPendingOperations (userId,type,target,dedupeKey,origin,expiresAt) VALUES (?, 'ci-purge', '{}', ?, 'fixture', DATE_ADD(CURRENT_TIMESTAMP, INTERVAL 1 DAY))",
      [holder, seed + suffix],
    );
    const waA = await q(a, "wa-a");
    const waB = await q(b, "wa-b");
    async function evidence(holder: number | null, suffix: string) {
      return insert(
        "INSERT INTO food_evidence (subject_key,evidence_type,owner_user_id,content_hash,payload_json,retention_until) VALUES (?, 'user_correction', ?, ?, '{}', DATE_ADD(CURRENT_TIMESTAMP, INTERVAL 1 DAY))",
        [seed + suffix, holder, digest(seed + suffix)],
      );
    }
    const evA = await evidence(a, "-ev-a");
    const evB = await evidence(b, "-ev-b");
    const evG = await evidence(null, "-ev-g");
    async function state() {
      // Separate connection, and no mocks, so a read your own writes in the
      // deletion transaction cannot masquerade as commit / rollback.
      const cold = createPool({ uri: databaseUrl!, connectionLimit: 1, timezone: "Z" });
      try {
        return await Promise.all([
          cold.execute<RowDataPacket[]>("SELECT id FROM users WHERE id IN (?,?) ORDER BY id", [a,b]),
          cold.execute<RowDataPacket[]>("SELECT id,userId FROM meals WHERE id IN (?,?) ORDER BY id", [mealA,mealB]),
          cold.execute<RowDataPacket[]>("SELECT id,createdByUserId,slug FROM foodCatalog WHERE id IN (?,?) ORDER BY id", [userCatalog,globalCatalog]),
          cold.execute<RowDataPacket[]>("SELECT id,userId FROM whatsappPendingOperations WHERE id IN (?,?) ORDER BY id", [waA,waB]),
          cold.execute<RowDataPacket[]>("SELECT id,owner_user_id,content_hash FROM food_evidence WHERE id IN (?,?,?) ORDER BY id", [evA,evB,evG]),
          cold.execute<RowDataPacket[]>("SELECT id,mealId FROM mealItems WHERE id IN (?,?) ORDER BY id", [itemA,itemB]),
          cold.execute<RowDataPacket[]>("SELECT id,updatedByUserId FROM appSecrets WHERE id=?", [secretA]),
          cold.execute<RowDataPacket[]>("SELECT id,beneficiaryUserId,sponsorUserId FROM billingEntitlements WHERE id IN (?,?) ORDER BY id", [sponsored,unaffected]),
        ]).then(results => results.map(([rows]) => rows));
      } finally { await cold.end(); }
    }
    const repo = createDrizzleAccountRepository({ getDb: async () => db });
    const before = await state();
    expect(before.map(rows => rows.length)).toEqual([2,2,2,2,3,2,1,2]);
    await expect(repo.purgeUserData(a)).rejects.toMatchObject({
      query: expect.stringMatching(/delete from `users`/i), cause: { errno: 1451 },
    });
    expect(await state()).toEqual(before);

    // Test fixture only: remove the blocker through SQL, not by changing
    // production purge, then exercise the original success behavior.
    await pool.execute("DELETE FROM food_evidence WHERE id=? AND owner_user_id=?", [evA,a]);
    await repo.purgeUserData(a);
    expect(await state()).toEqual([
      before[0].filter(row => row.id !== a),
      before[1].filter(row => row.id !== mealA),
      before[2].map(row => row.id === userCatalog ? { ...row, createdByUserId: null } : row),
      before[3].filter(row => row.id !== waA),
      before[4].filter(row => row.id !== evA),
      before[5].filter(row => row.id !== itemA),
      before[6].map(row => row.id === secretA ? { ...row, updatedByUserId: null } : row),
      before[7].filter(row => row.id !== sponsored),
    ]);
  });
});
