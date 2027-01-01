import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import mysql, {
  type ResultSetHeader,
  type RowDataPacket,
} from "mysql2/promise";
import { beforeEach, describe, expect, it, vi } from "vitest";

const controls = vi.hoisted(() => ({
  crashNextDownstream: true,
  crashQuestionAfterAck: false,
  downstreamCalls: 0,
  questionCalls: 0,
  processMealInput: vi.fn(),
}));

vi.mock("./modules/billing/service", () => ({
  billingService: {
    getUserEntitlements: vi.fn(async () => ({ allowed: true })),
  },
}));

vi.mock("./whatsappBillingWriteGate", () => ({
  gateSuspendedWhatsAppWrites: vi.fn(async (payload: unknown) => ({
    handledCount: 0,
    remainingPayload: payload,
  })),
}));

vi.mock("./nutritionEngine", async () => {
  const actual =
    await vi.importActual<typeof import("./nutritionEngine")>(
      "./nutritionEngine"
    );
  return { ...actual, processMealInput: controls.processMealInput };
});

vi.mock("./modules/whatsapp/aiQuestionAssistant", async () => {
  const actual = await vi.importActual<
    typeof import("./modules/whatsapp/aiQuestionAssistant")
  >("./modules/whatsapp/aiQuestionAssistant");
  return {
    ...actual,
    executeWhatsappAiQuestionIntent: vi.fn(async (
      _userId: number,
      input: Parameters<typeof actual.executeWhatsappAiQuestionIntent>[1],
    ) => {
      const text = input.text.trim();
      if (!text.startsWith("/") && !text.includes("?")) return null;
      controls.questionCalls += 1;
      if (controls.crashQuestionAfterAck) {
        controls.crashQuestionAfterAck = false;
        // O ACK é disparado em paralelo antes da IA. Aguardar brevemente permite
        // que a entrega física e sua trilha idempotente sejam concluídas antes
        // de simular a morte abrupta durante o processamento caro.
        await new Promise(resolve => setTimeout(resolve, 250));
        throw new Error(
          "simulated abrupt runtime termination after ACK delivery"
        );
      }
      return {
        handled: true,
        action: "ai_question_answered",
        reply: "Resposta final única após recuperar o owner órfão.",
        eventType: "whatsapp.ai_question.answered",
        detail: "RESTART-IDEM-001 recovered question response.",
        data: { usedUserKnowledgeBase: true },
      };
    }),
  };
});

vi.mock("./whatsappIntentWebhook", async () => {
  const actual = await vi.importActual<
    typeof import("./whatsappIntentWebhook")
  >("./whatsappIntentWebhook");
  return {
    ...actual,
    handleWhatsAppWebhookWithTextIntent: async (
      ...args: Parameters<typeof actual.handleWhatsAppWebhookWithTextIntent>
    ) => {
      controls.downstreamCalls += 1;
      if (controls.crashNextDownstream) {
        controls.crashNextDownstream = false;
        throw new Error(
          "simulated abrupt runtime termination after persistent claim"
        );
      }
      return actual.handleWhatsAppWebhookWithTextIntent(...args);
    },
  };
});

const { getDb, logPersistenceWarning, upsertUserWhatsappConnection } =
  await import("./db");
const { createMessageLifecycleService, withMessageLifecycleService } =
  await import("./modules/whatsapp/messageLifecycle");
const { createDrizzleWhatsAppConversationRepository } = await import(
  "./repositories/whatsappConversationRepository"
);
const { createDrizzleWhatsAppProcessingClaimRepository } = await import(
  "./repositories/whatsappProcessingClaimRepository"
);
const { createDrizzleWhatsAppPendingOperationRepository } = await import(
  "./repositories/whatsappPendingOperationRepository"
);
const { createDrizzleWhatsAppQuestionRecoveryRepository } = await import(
  "./repositories/whatsappQuestionRecoveryRepository"
);
const { runWhatsappQuestionRecoveryCycle } = await import(
  "./modules/whatsapp/questionRecovery"
);
const { handleWhatsAppPersistentContextWebhook } = await import(
  "./whatsappPersistentContextWebhook"
);
const { __resetWhatsAppImageIdempotencyForTests } = await import(
  "./whatsappImageIdempotencyWebhook"
);

const ACK_TEXT = "✅ Recebi sua mensagem. Estou preparando a resposta…";
const FINAL_TEXT = "Resposta final única após recuperar o owner órfão.";
const HEARTBEAT_TIMEOUT_MS = 1_500;
const HEARTBEAT_INTERVAL_MS = 250;

function createRuntime(ownerToken: string) {
  return createMessageLifecycleService({
    conversationRepository: createDrizzleWhatsAppConversationRepository({
      getDb,
      onWarning: logPersistenceWarning,
    }),
    processingClaimRepository: createDrizzleWhatsAppProcessingClaimRepository({
      getDb,
      onWarning: logPersistenceWarning,
    }),
    processingHeartbeatTimeoutMs: HEARTBEAT_TIMEOUT_MS,
    processingHeartbeatIntervalMs: HEARTBEAT_INTERVAL_MS,
    ownerTokenFactory: () => ownerToken,
  });
}

function createPayload(
  phoneNumber: string,
  messageId: string,
  text = "/como está minha proteína hoje?",
  timestamp = "1789164000"
) {
  return {
    entry: [
      {
        changes: [
          {
            value: {
              metadata: {
                phone_number_id: "phone-number-test",
                display_phone_number: "5511000000000",
              },
              messages: [
                {
                  id: messageId,
                  from: phoneNumber,
                  timestamp,
                  type: "text",
                  text: { body: text },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

function createResponse() {
  return {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
    send(payload: unknown) {
      this.body = payload;
      return this;
    },
  };
}

async function deliver(
  runtime: ReturnType<typeof createRuntime>,
  payload: ReturnType<typeof createPayload>
) {
  const response = createResponse();
  await withMessageLifecycleService(runtime, () =>
    handleWhatsAppPersistentContextWebhook(
      { body: structuredClone(payload) } as never,
      response as never
    )
  );
  return response;
}

async function createPersistedQuestionFixture(connection: mysql.Connection) {
  const suffix = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const openId = `restart-idem-${suffix}`;
  const phoneNumber = `5511${suffix.slice(-9).padStart(9, "7")}`;
  const messageId = `wamid.restart-idem.${suffix}`;
  const payload = createPayload(phoneNumber, messageId);

  const [created] = await connection.execute<ResultSetHeader>(
    "INSERT INTO users (openId, name) VALUES (?, ?)",
    [openId, "Restart idempotency regression"]
  );
  const userId = created.insertId;
  expect(userId).toBeGreaterThan(0);
  await upsertUserWhatsappConnection({
    userId,
    phoneNumber,
    displayName: "Restart Idempotency",
  });

  return { userId, phoneNumber, messageId, payload };
}

async function createGlobalPortionFixture(
  connection: mysql.Connection,
  suffix: string
) {
  const foodName = `Mussarela global QA ${suffix}`;
  const brand = "Issue 997 QA brand";
  const productVariant = `slice-variant-${suffix}`;
  const normalizedName = foodName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  const [foodInsert] = await connection.execute<ResultSetHeader>(
    `INSERT INTO foods (
       owner_user_id, name, scope, canonical_name, canonical_key, normalized_name,
       brand_name, status, calories_kcal_per_100g, protein_grams_per_100g,
       carbs_grams_per_100g, fat_grams_per_100g
     ) VALUES (NULL, ?, 'global', ?, ?, ?, ?, 'active', 400, 25, 3, 32)`,
    [foodName, foodName, `issue997:food:${suffix}`, normalizedName, brand]
  );
  const foodId = foodInsert.insertId;
  const [variantInsert] = await connection.execute<ResultSetHeader>(
    `INSERT INTO food_variants (
       food_id, variant_type, display_name, normalized_name, variant_name,
       identity_key, status, governance_status, revision
     ) VALUES (?, 'branded', ?, ?, ?, ?, 'active', 'verified', 1)`,
    [
      foodId,
      foodName,
      normalizedName,
      productVariant,
      `issue997:variant:${suffix}`,
    ]
  );
  const foodVariantId = variantInsert.insertId;
  const subjectKey = `issue997:portion:${suffix}`;
  const contentHash = createHash("sha256").update(subjectKey).digest("hex");
  const payloadJson = JSON.stringify({
    foodName,
    productVariant,
    portion: "1 fatia",
    grams: 30,
  });
  const [evidenceInsert] = await connection.execute<ResultSetHeader>(
    `INSERT INTO food_evidence (
       subject_key, food_variant_id, evidence_type, source_reference,
       content_hash, payload_json, confidence
     ) VALUES (?, ?, 'official_source', 'fixture:issue997', ?, ?, 1)`,
    [subjectKey, foodVariantId, contentHash, payloadJson]
  );
  const evidenceId = evidenceInsert.insertId;
  const [portionInsert] = await connection.execute<ResultSetHeader>(
    `INSERT INTO food_portions (
       food_id, label, normalized_label, unit, quantity, grams, food_variant_id,
       measure_kind, evidence_id, confidence, status, valid_from, is_default
     ) VALUES (?, '1 fatia', '1 fatia', 'fatia', 1, 30, ?, 'exact', ?, 1, 'verified', CURRENT_TIMESTAMP, 1)`,
    [foodId, foodVariantId, evidenceId]
  );

  return {
    foodId,
    foodVariantId,
    foodPortionId: portionInsert.insertId,
    evidenceId,
    foodName,
    brand,
    productVariant,
  };
}

async function deleteGlobalPortionFixture(
  connection: mysql.Connection,
  fixture: Awaited<ReturnType<typeof createGlobalPortionFixture>>
) {
  await connection.execute(
    `UPDATE mealItems
        SET foodId = NULL, foodVariantId = NULL, nutritionProfileId = NULL,
            foodPortionId = NULL, foodSnapshotJson = NULL
      WHERE foodId = ?`,
    [fixture.foodId]
  );
  await connection.execute("DELETE FROM food_portions WHERE id = ?", [
    fixture.foodPortionId,
  ]);
  await connection.execute("DELETE FROM food_evidence WHERE id = ?", [
    fixture.evidenceId,
  ]);
  await connection.execute("DELETE FROM food_variants WHERE id = ?", [
    fixture.foodVariantId,
  ]);
  await connection.execute("DELETE FROM foods WHERE id = ?", [fixture.foodId]);
}

async function findPersistedRecoveryCandidate(messageId: string) {
  const realRepository = createDrizzleWhatsAppQuestionRecoveryRepository({
    getDb,
    onWarning: logPersistenceWarning,
  });
  const candidates = await realRepository.findRecoverableQuestions({
    now: new Date(),
    horizonMs: 20 * 60 * 1000,
    limit: 20,
    processingStaleBefore: new Date(Date.now() - HEARTBEAT_TIMEOUT_MS),
  });
  return candidates.find(item => item.externalMessageId === messageId);
}

const describeTidb =
  process.env.WHATSAPP_RESTART_TIDB_REGRESSION === "1"
    ? describe
    : describe.skip;

describeTidb(
  "RESTART-IDEM-001: webhook canônico + lifecycle persistente em TiDB",
  () => {
    let outboundPayloads: Array<Record<string, any>> = [];

    beforeEach(() => {
      controls.crashNextDownstream = true;
      controls.crashQuestionAfterAck = false;
      controls.downstreamCalls = 0;
      controls.questionCalls = 0;
      controls.processMealInput.mockReset();
      outboundPayloads = [];
      __resetWhatsAppImageIdempotencyForTests();

      process.env.OPENAI_API_KEY = "sk-restart-idem-test";
      process.env.AI_QUESTION_PROVIDER = "openai";
      process.env.AI_QUESTION_MODEL = "gpt-4.1-mini";
      process.env.AI_QUESTION_MAX_ATTEMPTS = "1";
      process.env.AI_QUESTION_FALLBACK_ENABLED = "false";
      process.env.WHATSAPP_ACCESS_TOKEN = "access-token-test";
      process.env.WHATSAPP_PHONE_NUMBER = "5511000000000";
      process.env.WHATSAPP_PHONE_NUMBER_ID = "phone-number-test";

      global.fetch = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.includes("/messages")) {
            const payload = JSON.parse(String(init?.body ?? "{}"));
            outboundPayloads.push(payload);
            return {
              ok: true,
              status: 200,
              statusText: "OK",
              json: async () => ({
                messages: [{ id: `wamid.out.${outboundPayloads.length}` }],
              }),
            } as Response;
          }
          return {
            ok: true,
            status: 200,
            statusText: "OK",
            json: async () => ({}),
          } as Response;
        }
      ) as typeof fetch;
    });

    it("repete o mesmo POST/messageId após crash, não confirma owner ativo e recupera uma única resposta", async () => {
      const databaseUrl = process.env.DATABASE_URL?.trim();
      expect(databaseUrl).toBeTruthy();
      const connection = await mysql.createConnection(databaseUrl!);
      const { messageId, payload } =
        await createPersistedQuestionFixture(connection);

      const runtimeA = createRuntime("runtime-a");
      const runtimeB = createRuntime("runtime-b");
      const runtimeC = createRuntime("runtime-c");

      await expect(deliver(runtimeA, payload)).rejects.toThrow(
        "simulated abrupt runtime termination after persistent claim"
      );

      const [claimedRows] = await connection.execute<RowDataPacket[]>(
        `SELECT m.id, m.processedAt, c.ownerToken
         FROM whatsappConversationMessages m
         JOIN whatsappMessageProcessingClaims c ON c.messageId = m.id
        WHERE m.idempotencyKey = ?`,
        [`whatsapp:inbound:${messageId}`]
      );
      expect(claimedRows).toHaveLength(1);
      expect(claimedRows[0].processedAt).toBeNull();
      expect(claimedRows[0].ownerToken).toBe("runtime-a");
      expect(controls.questionCalls).toBe(0);

      // Simula o novo processo: caches locais não participam da decisão terminal.
      __resetWhatsAppImageIdempotencyForTests();
      const immediateReplay = await deliver(runtimeB, payload);
      expect(immediateReplay.statusCode).toBe(503);
      expect(immediateReplay.body).toEqual({
        ok: false,
        retryable: true,
        reason: "message_processing_inflight",
      });
      expect(controls.downstreamCalls).toBe(1);
      expect(controls.questionCalls).toBe(0);

      await new Promise(resolve =>
        setTimeout(resolve, HEARTBEAT_TIMEOUT_MS + 750)
      );

      const recoveredReplay = await deliver(runtimeB, payload);
      expect(recoveredReplay.statusCode).toBe(200);
      expect(recoveredReplay.body).toEqual({ ok: true, processed: 1 });
      expect(controls.downstreamCalls).toBe(2);
      expect(controls.questionCalls).toBe(1);

      const textBodies = outboundPayloads
        .filter(payloadItem => payloadItem.type === "text")
        .map(payloadItem => payloadItem.text?.body);
      expect(textBodies).toEqual([ACK_TEXT, FINAL_TEXT]);

      const [completedRows] = await connection.execute<RowDataPacket[]>(
        `SELECT id, conversationId, processedAt
         FROM whatsappConversationMessages
        WHERE idempotencyKey = ?`,
        [`whatsapp:inbound:${messageId}`]
      );
      expect(completedRows).toHaveLength(1);
      expect(completedRows[0].processedAt).not.toBeNull();
      const inboundMessageId = Number(completedRows[0].id);

      const [responseRows] = await connection.execute<RowDataPacket[]>(
        `SELECT id, sanitizedText
         FROM whatsappConversationMessages
        WHERE direction = 'outbound' AND respondsToMessageId = ?`,
        [inboundMessageId]
      );
      expect(responseRows).toHaveLength(1);
      expect(responseRows[0].sanitizedText).toBe(FINAL_TEXT);

      const [claimRowsAfterCompletion] = await connection.execute<
        RowDataPacket[]
      >(
        "SELECT messageId FROM whatsappMessageProcessingClaims WHERE messageId = ?",
        [inboundMessageId]
      );
      expect(claimRowsAfterCompletion).toHaveLength(0);

      const beforeTerminalReplay = outboundPayloads.length;
      __resetWhatsAppImageIdempotencyForTests();
      const terminalReplay = await deliver(runtimeC, payload);
      expect(terminalReplay.statusCode).toBe(200);
      expect(terminalReplay.body).toEqual({
        ok: true,
        processed: 0,
        deduplicated: true,
      });
      expect(controls.downstreamCalls).toBe(2);
      expect(controls.questionCalls).toBe(1);
      expect(outboundPayloads).toHaveLength(beforeTerminalReplay);

      await connection.end();
    }, 20_000);

    it("retoma a QUESTION órfã após crash sem qualquer redelivery do provider", async () => {
      const databaseUrl = process.env.DATABASE_URL?.trim();
      expect(databaseUrl).toBeTruthy();
      const connection = await mysql.createConnection(databaseUrl!);
      const { messageId, payload } =
        await createPersistedQuestionFixture(connection);

      const runtimeA = createRuntime("runtime-a-no-redelivery");
      const runtimeB = createRuntime("runtime-b-recovery");

      await expect(deliver(runtimeA, payload)).rejects.toThrow(
        "simulated abrupt runtime termination after persistent claim"
      );
      expect(controls.downstreamCalls).toBe(1);
      expect(controls.questionCalls).toBe(0);
      expect(outboundPayloads).toHaveLength(0);

      await new Promise(resolve =>
        setTimeout(resolve, HEARTBEAT_TIMEOUT_MS + 750)
      );

      const candidate = await findPersistedRecoveryCandidate(messageId);
      expect(candidate).toBeTruthy();
      const recoveryRepository =
        createDrizzleWhatsAppQuestionRecoveryRepository({
          getDb,
          onWarning: logPersistenceWarning,
        });
      const recoveryNow = new Date(Date.now() + 31_000);

      const cycle = await withMessageLifecycleService(runtimeB, () =>
        runWhatsappQuestionRecoveryCycle({
          repository: recoveryRepository,
          now: recoveryNow,
          horizonMs: 20 * 60 * 1000,
          limit: 1,
        })
      );

      expect(cycle).toEqual({
        candidates: 1,
        outcomes: [{ messageId: candidate!.messageId, outcome: "recovered" }],
      });
      // Nenhum segundo POST foi executado: o downstream do webhook segue com uma única chamada.
      expect(controls.downstreamCalls).toBe(1);
      expect(controls.questionCalls).toBe(1);

      const textBodies = outboundPayloads
        .filter(payloadItem => payloadItem.type === "text")
        .map(payloadItem => payloadItem.text?.body);
      expect(textBodies).toEqual([ACK_TEXT, FINAL_TEXT]);

      const [completedRows] = await connection.execute<RowDataPacket[]>(
        `SELECT id, processedAt
         FROM whatsappConversationMessages
        WHERE idempotencyKey = ?`,
        [`whatsapp:inbound:${messageId}`]
      );
      expect(completedRows).toHaveLength(1);
      expect(completedRows[0].processedAt).not.toBeNull();
      const inboundMessageId = Number(completedRows[0].id);

      const [responseRows] = await connection.execute<RowDataPacket[]>(
        `SELECT id, sanitizedText
         FROM whatsappConversationMessages
        WHERE direction = 'outbound' AND respondsToMessageId = ?`,
        [inboundMessageId]
      );
      expect(responseRows).toHaveLength(1);
      expect(responseRows[0].sanitizedText).toBe(FINAL_TEXT);

      const [claimRowsAfterCompletion] = await connection.execute<
        RowDataPacket[]
      >(
        "SELECT messageId FROM whatsappMessageProcessingClaims WHERE messageId = ?",
        [inboundMessageId]
      );
      expect(claimRowsAfterCompletion).toHaveLength(0);

      await connection.end();
    }, 20_000);

    it("não duplica ACK físico quando o runtime morre depois do ACK e o recovery envia apenas a final", async () => {
      const databaseUrl = process.env.DATABASE_URL?.trim();
      expect(databaseUrl).toBeTruthy();
      const connection = await mysql.createConnection(databaseUrl!);
      const { messageId, payload } =
        await createPersistedQuestionFixture(connection);

      controls.crashNextDownstream = false;
      controls.crashQuestionAfterAck = true;
      const runtimeA = createRuntime("runtime-a-after-ack");
      const runtimeB = createRuntime("runtime-b-after-ack-recovery");

      await expect(deliver(runtimeA, payload)).rejects.toThrow(
        "simulated abrupt runtime termination after ACK delivery"
      );
      expect(controls.downstreamCalls).toBe(1);
      expect(controls.questionCalls).toBe(1);
      const afterCrashBodies = outboundPayloads
        .filter(payloadItem => payloadItem.type === "text")
        .map(payloadItem => payloadItem.text?.body);
      expect(afterCrashBodies).toEqual([ACK_TEXT]);

      await new Promise(resolve =>
        setTimeout(resolve, HEARTBEAT_TIMEOUT_MS + 750)
      );
      const candidate = await findPersistedRecoveryCandidate(messageId);
      expect(candidate).toBeTruthy();
      const recoveryRepository =
        createDrizzleWhatsAppQuestionRecoveryRepository({
          getDb,
          onWarning: logPersistenceWarning,
        });
      const recoveryNow = new Date(Date.now() + 31_000);

      const cycle = await withMessageLifecycleService(runtimeB, () =>
        runWhatsappQuestionRecoveryCycle({
          repository: recoveryRepository,
          now: recoveryNow,
          horizonMs: 20 * 60 * 1000,
          limit: 1,
        })
      );

      expect(cycle).toEqual({
        candidates: 1,
        outcomes: [{ messageId: candidate!.messageId, outcome: "recovered" }],
      });
      expect(controls.questionCalls).toBe(2);
      const finalBodies = outboundPayloads
        .filter(payloadItem => payloadItem.type === "text")
        .map(payloadItem => payloadItem.text?.body);
      expect(finalBodies).toEqual([ACK_TEXT, FINAL_TEXT]);

      const [responseRows] = await connection.execute<RowDataPacket[]>(
        `SELECT id, sanitizedText
         FROM whatsappConversationMessages
        WHERE direction = 'outbound'
          AND respondsToMessageId = (
            SELECT id FROM whatsappConversationMessages WHERE idempotencyKey = ? LIMIT 1
          )`,
        [`whatsapp:inbound:${messageId}`]
      );
      expect(responseRows).toHaveLength(1);
      expect(responseRows[0].sanitizedText).toBe(FINAL_TEXT);

      await connection.end();
    }, 20_000);

    it("fecha o lifecycle sem nova IA/outbound quando a final já foi persistida antes de processedAt", async () => {
      const databaseUrl = process.env.DATABASE_URL?.trim();
      expect(databaseUrl).toBeTruthy();
      const connection = await mysql.createConnection(databaseUrl!);
      const { messageId, payload } =
        await createPersistedQuestionFixture(connection);

      controls.crashNextDownstream = false;
      const runtimeA = createRuntime("runtime-a-final-persisted");
      const runtimeB = createRuntime("runtime-b-final-recovery");

      const initial = await deliver(runtimeA, payload);
      expect(initial.statusCode).toBe(200);
      expect(controls.questionCalls).toBe(1);
      const deliveredBeforeRecovery = outboundPayloads.length;
      expect(
        outboundPayloads
          .filter(payloadItem => payloadItem.type === "text")
          .map(payloadItem => payloadItem.text?.body)
      ).toEqual([ACK_TEXT, FINAL_TEXT]);

      const [rows] = await connection.execute<RowDataPacket[]>(
        `SELECT id FROM whatsappConversationMessages WHERE idempotencyKey = ?`,
        [`whatsapp:inbound:${messageId}`]
      );
      expect(rows).toHaveLength(1);
      const inboundMessageId = Number(rows[0].id);

      // Reconstitui exatamente a janela crash-after-final/before-processedAt:
      // resposta funcional continua persistida, inbound volta a aberto e existe
      // um owner antigo já fora da janela de liveness.
      await connection.execute(
        "UPDATE whatsappConversationMessages SET processedAt = NULL WHERE id = ?",
        [inboundMessageId]
      );
      await connection.execute(
        `INSERT INTO whatsappMessageProcessingClaims (messageId, ownerToken, claimedAt, heartbeatAt)
       VALUES (?, ?, DATE_SUB(NOW(), INTERVAL 10 SECOND), DATE_SUB(NOW(), INTERVAL 10 SECOND))`,
        [inboundMessageId, "dead-final-owner"]
      );

      const candidate = await findPersistedRecoveryCandidate(messageId);
      expect(candidate).toBeTruthy();
      const recoveryRepository =
        createDrizzleWhatsAppQuestionRecoveryRepository({
          getDb,
          onWarning: logPersistenceWarning,
        });
      const recoveryNow = new Date(Date.now() + 31_000);
      const cycle = await withMessageLifecycleService(runtimeB, () =>
        runWhatsappQuestionRecoveryCycle({
          repository: recoveryRepository,
          now: recoveryNow,
          horizonMs: 20 * 60 * 1000,
          limit: 1,
        })
      );

      expect(cycle).toEqual({
        candidates: 1,
        outcomes: [
          { messageId: inboundMessageId, outcome: "completed_existing" },
        ],
      });
      expect(controls.questionCalls).toBe(1);
      expect(outboundPayloads).toHaveLength(deliveredBeforeRecovery);

      const [completedRows] = await connection.execute<RowDataPacket[]>(
        "SELECT processedAt FROM whatsappConversationMessages WHERE id = ?",
        [inboundMessageId]
      );
      expect(completedRows[0].processedAt).not.toBeNull();
      const [claimRows] = await connection.execute<RowDataPacket[]>(
        "SELECT messageId FROM whatsappMessageProcessingClaims WHERE messageId = ?",
        [inboundMessageId]
      );
      expect(claimRows).toHaveLength(0);

      await connection.end();
    }, 20_000);

    it("mantém só a clarificação durável quando nenhum segmento do registro inicial pode ser salvo", async () => {
      const databaseUrl = process.env.DATABASE_URL?.trim();
      expect(databaseUrl).toBeTruthy();
      const connection = await mysql.createConnection(databaseUrl!);

      try {
        const fixture = await createPersistedQuestionFixture(connection);
        const { listMealsForAdjustment } = await import(
          "./modules/meals/service"
        );
        // Both the initial all-pending command and the weighted continuation enter
        // through the public webhook. The countable gate, pending state and writes
        // are real; model inference is deterministic only for the resolved reply.
        const registrationText = "1 fatia queijo prato";
        controls.crashNextDownstream = false;
        const registrationMessageId = `wamid.issue997.all-pending.${Date.now()}`;
        const initial = await deliver(
          createRuntime(`runtime-all-pending-initial-${Date.now()}`),
          createPayload(
            fixture.phoneNumber,
            registrationMessageId,
            registrationText,
            String(Math.floor(Date.now() / 1000))
          )
        );

        expect(initial.statusCode).toBe(200);
        expect(initial.body).toEqual({ ok: true, processed: 1 });
        expect(controls.processMealInput).not.toHaveBeenCalled();
        expect(await listMealsForAdjustment(fixture.userId)).toHaveLength(0);

        const [mealRows] = await connection.execute<RowDataPacket[]>(
          "SELECT id FROM meals WHERE userId = ?",
          [fixture.userId]
        );
        const [draftRows] = await connection.execute<RowDataPacket[]>(
          "SELECT id FROM mealInferences WHERE userId = ?",
          [fixture.userId]
        );
        const [pendingRows] = await connection.execute<RowDataPacket[]>(
          `SELECT id, state FROM whatsappPendingOperations
          WHERE userId = ? AND state = 'active'`,
          [fixture.userId]
        );
        expect(mealRows).toHaveLength(0);
        expect(draftRows).toHaveLength(0);
        expect(pendingRows).toHaveLength(1);
        expect(pendingRows[0].state).toBe("active");

        const { buildHeuristicItem } = await import("./mealItemBuilders");
        const { calculateMealTotals } = await import("../shared/mealTotals");
        controls.crashNextDownstream = false;
        controls.processMealInput.mockImplementation(
          async (input: { text?: string }) => {
            const text = input.text ?? "25 g de queijo prato";
            const items = [buildHeuristicItem(text)];
            return {
              detectedMealLabel: "Refeição",
              sourceText: text,
              confidence: 0.95,
              needsConfirmation: false,
              reasoning:
                "Fixture determinística após resolver a quantidade pendente.",
              items,
              totals: calculateMealTotals(items),
            } as never;
          }
        );
        const answerMessageId = `wamid.issue997.all-pending-answer.${Date.now()}`;
        const response = await deliver(
          createRuntime(`runtime-all-pending-${Date.now()}`),
          createPayload(
            fixture.phoneNumber,
            answerMessageId,
            "25 g",
            String(Math.floor(Date.now() / 1000))
          )
        );

        expect(response.statusCode).toBe(200);
        expect(response.body).toEqual({ ok: true, processed: 1 });
        expect(controls.processMealInput).toHaveBeenCalledTimes(1);
        expect(await listMealsForAdjustment(fixture.userId)).toHaveLength(1);
        const [activePendingRows] = await connection.execute<RowDataPacket[]>(
          `SELECT id FROM whatsappPendingOperations
          WHERE userId = ? AND state = 'active'`,
          [fixture.userId]
        );
        expect(activePendingRows).toHaveLength(0);
        expect(outboundPayloads.map(item => item.type)).toContain("text");
      } finally {
        await connection.end();
      }
    }, 20_000);

    it("salva segmentos seguros, retoma omissões após restart e conclui uma única vez", async () => {
      const databaseUrl = process.env.DATABASE_URL?.trim();
      expect(databaseUrl).toBeTruthy();
      const connection = await mysql.createConnection(databaseUrl!);

      try {
        const fixture = await createPersistedQuestionFixture(connection);
        const { listMealsForAdjustment, getDayTotals } = await import(
          "./modules/meals/service"
        );
        const { buildHeuristicItem } = await import("./mealItemBuilders");
        const { calculateMealTotals } = await import("../shared/mealTotals");
        const registrationMessageId = `wamid.issue997.partial.${Date.now()}`;
        const registrationText = "80 g banana nanica, 1 fatia queijo prato";
        const registrationTimestamp = String(Math.floor(Date.now() / 1000));
        controls.crashNextDownstream = false;
        controls.processMealInput.mockImplementation(
          async (input: { text?: string }) => {
            const text = input.text ?? "";
            if (/queijo prato/i.test(text)) {
              throw new Error(
                `item omitido por quantidade foi enviado antes da clarificação: ${text}`
              );
            }
            const items = [buildHeuristicItem(text)];
            return {
              detectedMealLabel: "Refeição",
              sourceText: text,
              confidence: 0.95,
              needsConfirmation: false,
              reasoning: "Fixture determinística de registro misto para issue #997.",
              items,
              totals: calculateMealTotals(items),
            } as never;
          }
        );

        const initialPayload = createPayload(
          fixture.phoneNumber,
          registrationMessageId,
          registrationText,
          registrationTimestamp,
        );
        const initial = await deliver(
          createRuntime(`runtime-partial-initial-${Date.now()}`),
          initialPayload,
        );
        expect(initial.statusCode).toBe(200);
        expect(initial.body).toEqual({ ok: true, processed: 1 });
        expect(controls.processMealInput).toHaveBeenCalledTimes(1);
        expect(controls.processMealInput.mock.calls[0]?.[0]?.text).toMatch(
          /banana nanica/i,
        );
        expect(controls.processMealInput.mock.calls[0]?.[0]?.text).not.toMatch(
          /queijo prato/i,
        );

        const mealsAfterInitial = await listMealsForAdjustment(fixture.userId);
        expect(mealsAfterInitial).toHaveLength(1);
        expect(mealsAfterInitial[0].items).toHaveLength(1);
        expect(mealsAfterInitial[0].items[0].foodName).toMatch(/banana nanica/i);
        const [activePartialRows] = await connection.execute<RowDataPacket[]>(
          `SELECT id, state, target FROM whatsappPendingOperations
          WHERE userId = ? AND state = 'active'`,
          [fixture.userId],
        );
        expect(activePartialRows).toHaveLength(1);
        expect(activePartialRows[0].state).toBe("active");
        expect(
          activePartialRows[0].target.resolutionContext.originalText,
        ).toBe(registrationText);
        const outboundBodiesAfterInitial = outboundPayloads.flatMap(payload =>
          typeof payload.text?.body === "string" ? [payload.text.body] : [],
        );
        expect(outboundBodiesAfterInitial.some(body => /registro ficou parcial/i.test(body))).toBe(true);
        expect(outboundBodiesAfterInitial.some(body => /queijo prato/i.test(body))).toBe(true);

        controls.processMealInput.mockImplementation(
          async (input: { text?: string }) => {
            const text = input.text ?? "25 g de queijo prato";
            const items = [buildHeuristicItem(text)];
            return {
              detectedMealLabel: "Refeição",
              sourceText: text,
              confidence: 0.95,
              needsConfirmation: false,
              reasoning: "Fixture determinística após clarificação explícita.",
              items,
              totals: calculateMealTotals(items),
            } as never;
          }
        );
        const answerMessageId = `wamid.issue997.partial-answer.${Date.now()}`;
        const answerPayload = createPayload(
          fixture.phoneNumber,
          answerMessageId,
          "25 g",
          String(Math.floor(Date.now() / 1000)),
        );
        const resumed = await deliver(
          createRuntime(`runtime-partial-resumed-${Date.now()}`),
          answerPayload,
        );
        expect(resumed.statusCode).toBe(200);
        expect(resumed.body).toEqual({ ok: true, processed: 1 });
        expect(controls.processMealInput).toHaveBeenCalledTimes(2);

        const finalMeals = await listMealsForAdjustment(fixture.userId);
        expect(finalMeals).toHaveLength(1);
        const finalMeal = finalMeals[0];
        expect(finalMeal.items).toHaveLength(2);
        expect(
          finalMeal.items.find(item => /queijo prato/i.test(item.foodName)),
        ).toEqual(
          expect.objectContaining({
            quantity: 25,
            unit: "g",
            estimatedGrams: 25,
          }),
        );
        expect(finalMeal.items.map(item => item.foodName).join(" ")).toMatch(
          /banana nanica/i,
        );
        expect(finalMeal.items.map(item => item.foodName).join(" ")).toMatch(
          /queijo prato/i,
        );
        const [activeRowsAfterCompletion] = await connection.execute<RowDataPacket[]>(
          `SELECT id FROM whatsappPendingOperations
          WHERE userId = ? AND state = 'active'`,
          [fixture.userId],
        );
        expect(activeRowsAfterCompletion).toHaveLength(0);

        const expectedTotals = calculateMealTotals(finalMeal.items);
        const dateParts = new Intl.DateTimeFormat("en-US", {
          timeZone: "America/Sao_Paulo",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).formatToParts(new Date(finalMeal.occurredAt));
        const datePart = (type: string) =>
          dateParts.find(part => part.type === type)?.value ?? "";
        const localDate = `${datePart("year")}-${datePart("month")}-${datePart("day")}`;
        const daySummary = await getDayTotals(
          fixture.userId,
          localDate,
          "America/Sao_Paulo",
        );
        expect(daySummary.totals).toEqual(expectedTotals);
        const outboundBodiesAfterCompletion = outboundPayloads.flatMap(payload =>
          typeof payload.text?.body === "string" ? [payload.text.body] : [],
        );
        expect(outboundBodiesAfterCompletion.length).toBeGreaterThan(
          outboundBodiesAfterInitial.length,
        );
        expect(outboundBodiesAfterCompletion.join("\n")).toMatch(
          /registro parcial concluído/i,
        );

        const sendsBeforeRedelivery = outboundPayloads.length;
        await deliver(
          createRuntime(`runtime-partial-redelivery-${Date.now()}`),
          answerPayload,
        );
        const afterRedelivery = await listMealsForAdjustment(fixture.userId);
        expect(afterRedelivery).toHaveLength(1);
        expect(afterRedelivery[0].items).toHaveLength(2);
        expect(outboundPayloads).toHaveLength(sendsBeforeRedelivery);
        expect(controls.processMealInput).toHaveBeenCalledTimes(2);
      } finally {
        await connection.end();
      }
    }, 20_000);

    it("registra pelo serviço real e ajusta via webhook sem duplicar na redelivery", async () => {
      const databaseUrl = process.env.DATABASE_URL?.trim();
      expect(databaseUrl).toBeTruthy();
      const connection = await mysql.createConnection(databaseUrl!);
      let globalPortionFixture: Awaited<
        ReturnType<typeof createGlobalPortionFixture>
      > | null = null;

      try {
        const fixture = await createPersistedQuestionFixture(connection);
        const { listMealsForAdjustment } = await import(
          "./modules/meals/service"
        );
        const { buildHeuristicItem } = await import("./mealItemBuilders");
        const { calculateMealTotals } = await import("../shared/mealTotals");
        const registrationText = [
          "1 pão francês",
          "1 ovo frito",
          "1 fatia presunto",
          "1 fatia mussarela",
          "45g requeijão catupiry light",
          "3 xícaras de café sem açúcar",
        ].join("\n");
        // W07 oracle boundary: mixed initial registration starts at the real
        // registration service, not the public initial webhook. That public route
        // is covered separately above for all-pending/zero-save behavior. Here the
        // gate, TiDB persistence/reload, and adjustment webhook are real; inference
        // is deterministic and this case does not claim live-provider coverage.
        controls.processMealInput.mockImplementation(
          async (input: { text?: string }) => {
            const text = input.text ?? "";
            if (/presunto|mussarela|muçarela|mozarela/i.test(text)) {
              throw new Error(
                `medida contável resolvida localmente foi enviada ao motor nutricional: ${text}`
              );
            }
            const items = [buildHeuristicItem(text)];
            return {
              detectedMealLabel: "Refeição",
              sourceText: text,
              confidence: 0.95,
              needsConfirmation: false,
              reasoning:
                "Fixture local determinística para os segmentos não contáveis do cenário.",
              items,
              totals: calculateMealTotals(items),
            } as never;
          }
        );
        controls.crashNextDownstream = false;
        const { executeConfirmedWhatsAppMealRegistration } = await import(
          "./modules/whatsapp/confirmedMealRegistration"
        );
        const registrationMessageId = `wamid.issue997.registration.${Date.now()}`;
        const registrationOutcome =
          await executeConfirmedWhatsAppMealRegistration({
            userId: fixture.userId,
            registrationText,
            originalText: registrationText,
            occurredAt: new Date(),
            userTimezone: "America/Sao_Paulo",
            inboundMessageId: registrationMessageId,
          });

        expect(registrationOutcome.status).toBe("registered");
        expect(
          controls.processMealInput.mock.calls.some(([input]) =>
            /presunto|mussarela|muçarela|mozarela/i.test(input.text ?? "")
          )
        ).toBe(false);

        const registeredMeals = await listMealsForAdjustment(fixture.userId);
        const registeredMeal = registeredMeals.find(meal =>
          meal.items.some(item => /mussarela|mozarela/i.test(item.foodName))
        );
        expect(registeredMeal).toBeTruthy();
        globalPortionFixture = await createGlobalPortionFixture(
          connection,
          `${Date.now()}-${Math.floor(Math.random() * 100000)}`
        );
        const [mussarelaRows] = await connection.execute<RowDataPacket[]>(
          `SELECT id FROM mealItems
          WHERE mealId = ? AND (
            LOWER(foodName) LIKE '%mussarela%' OR LOWER(canonicalName) LIKE '%mussarela%' OR
            LOWER(foodName) LIKE '%muçarela%' OR LOWER(canonicalName) LIKE '%muçarela%' OR
            LOWER(foodName) LIKE '%mozarela%' OR LOWER(canonicalName) LIKE '%mozarela%'
          )`,
          [registeredMeal!.id]
        );
        expect(mussarelaRows).toHaveLength(1);
        await connection.execute(
          `UPDATE mealItems
            SET calories = 0, protein = 0, carbs = 0, fat = 0,
                caloriesKcal = 0, proteinG = 0, carbG = 0, fatG = 0
          WHERE mealId = ?`,
          [registeredMeal!.id]
        );
        const [registeredItemRows] = await connection.execute<RowDataPacket[]>(
          "SELECT id, foodName FROM mealItems WHERE mealId = ?",
          [registeredMeal!.id]
        );
        for (const control of [
          { pattern: /presunto/i, values: [30, 5, 1, 2] },
          { pattern: /requeijão/i, values: [90, 4.5, 2.25, 9] },
        ]) {
          const matches = registeredItemRows.filter(row =>
            control.pattern.test(String(row.foodName))
          );
          expect(matches).toHaveLength(1);
          await connection.execute(
            `UPDATE mealItems
              SET calories = ?, protein = ?, carbs = ?, fat = ?,
                  caloriesKcal = ?, proteinG = ?, carbG = ?, fatG = ?
            WHERE id = ?`,
            [...control.values, ...control.values, matches[0].id]
          );
        }
        const globalItemNutrients = {
          calories: 120,
          protein: 7.5,
          carbs: 0.9,
          fat: 9.6,
        };
        const globalSnapshot = JSON.stringify({
          confirmedCommercialIdentity: {
            brand: globalPortionFixture.brand,
            productVariant: globalPortionFixture.productVariant,
          },
        });
        await connection.execute(
          `UPDATE mealItems
            SET foodId = ?, foodCatalogId = NULL, foodVariantId = ?, nutritionProfileId = NULL,
                foodPortionId = ?, portionId = NULL, foodName = ?, canonicalName = ?,
                portionText = '1 fatia', quantity = 1, unit = 'fatia', servings = 1,
                estimatedGrams = 30, grams = 30, calories = ?, protein = ?, carbs = ?, fat = ?,
                caloriesKcal = ?, proteinG = ?, carbG = ?, fatG = ?, foodSnapshotJson = ?
          WHERE id = ?`,
          [
            globalPortionFixture.foodId,
            globalPortionFixture.foodVariantId,
            globalPortionFixture.foodPortionId,
            globalPortionFixture.foodName,
            globalPortionFixture.foodName,
            globalItemNutrients.calories,
            globalItemNutrients.protein,
            globalItemNutrients.carbs,
            globalItemNutrients.fat,
            globalItemNutrients.calories,
            globalItemNutrients.protein,
            globalItemNutrients.carbs,
            globalItemNutrients.fat,
            globalSnapshot,
            mussarelaRows[0].id,
          ]
        );

        const initialMeals = await listMealsForAdjustment(fixture.userId);
        const initialMeal = initialMeals.find(
          meal =>
            meal.items.some(item => /presunto/i.test(item.foodName)) &&
            meal.items.some(item => /mussarela|mozarela/i.test(item.foodName))
        );
        expect(initialMeal).toBeTruthy();
        const initialPresunto = initialMeal!.items.find(item =>
          /presunto/i.test(item.foodName)
        )!;
        const initialMussarela = initialMeal!.items.find(item =>
          /mussarela|mozarela/i.test(item.foodName)
        )!;
        const initialRequeijao = initialMeal!.items.find(item =>
          /requeijão/i.test(item.foodName)
        )!;
        const { resolveSafeCountableCatalogGrams } = await import(
          "./foodItemResolution"
        );
        expect(
          resolveSafeCountableCatalogGrams("mussarela", 1, "fatia")?.grams
        ).toBe(20);
        expect(initialPresunto).toMatchObject({
          quantity: 1,
          unit: "fatia",
          estimatedGrams: 18,
          calories: 30,
          protein: 5,
          carbs: 1,
          fat: 2,
        });
        expect(initialMussarela).toMatchObject({
          quantity: 1,
          unit: "fatia",
          estimatedGrams: 30,
          foodId: globalPortionFixture.foodId,
          foodVariantId: globalPortionFixture.foodVariantId,
          foodPortionId: globalPortionFixture.foodPortionId,
          brand: globalPortionFixture.brand,
          productVariant: globalPortionFixture.productVariant,
          calories: 120,
          protein: 7.5,
          carbs: 0.9,
          fat: 9.6,
        });
        expect(initialRequeijao).toMatchObject({
          estimatedGrams: 45,
          calories: 90,
          protein: 4.5,
          carbs: 2.25,
          fat: 9,
        });
        expect(initialPresunto.foodId).toBeUndefined();

        controls.crashNextDownstream = false;
        const adjustmentMessageId = `wamid.issue997.adjustment.${Date.now()}`;
        const adjustmentPayload = createPayload(
          fixture.phoneNumber,
          adjustmentMessageId,
          "Adicionar 48g ao requeijão, 1 fatia ao presunto e uma na mussarela",
          String(Math.floor(Date.now() / 1000))
        );
        const downstreamBefore = controls.downstreamCalls;
        const repliesBefore = outboundPayloads.length;
        const adjustment = await deliver(
          createRuntime(`runtime-issue997-${Date.now()}`),
          adjustmentPayload
        );
        expect(adjustment.statusCode).toBe(200);
        expect(adjustment.body).toEqual({ ok: true, processed: 1 });
        expect(controls.downstreamCalls).toBe(downstreamBefore + 1);
        const repliesAfterAdjustment = outboundPayloads.length;
        expect(repliesAfterAdjustment).toBeGreaterThan(repliesBefore);

        __resetWhatsAppImageIdempotencyForTests();
        const duplicate = await deliver(
          createRuntime(`runtime-issue997-replay-${Date.now()}`),
          adjustmentPayload
        );
        expect(duplicate.statusCode).toBe(200);
        expect(duplicate.body).toEqual({
          ok: true,
          processed: 0,
          deduplicated: true,
        });
        expect(controls.downstreamCalls).toBe(downstreamBefore + 1);
        expect(outboundPayloads).toHaveLength(repliesAfterAdjustment);

        const finalMeals = await listMealsForAdjustment(fixture.userId);
        const finalMeal = finalMeals.find(meal => meal.id === initialMeal!.id)!;
        const finalPresunto = finalMeal.items.find(item =>
          /presunto/i.test(item.foodName)
        )!;
        const finalMussarela = finalMeal.items.find(item =>
          /mussarela|mozarela/i.test(item.foodName)
        )!;
        const finalRequeijao = finalMeal.items.find(item =>
          /requeijão/i.test(item.foodName)
        )!;
        expect(finalPresunto).toMatchObject({
          quantity: 2,
          unit: "fatia",
          portionText: "2 fatias",
          estimatedGrams: 36,
        });
        expect(finalMussarela).toMatchObject({
          quantity: 2,
          unit: "fatia",
          portionText: "2 fatias",
          estimatedGrams: 60,
          foodId: globalPortionFixture.foodId,
          foodVariantId: globalPortionFixture.foodVariantId,
          foodPortionId: globalPortionFixture.foodPortionId,
          brand: globalPortionFixture.brand,
          productVariant: globalPortionFixture.productVariant,
        });
        expect(finalRequeijao.estimatedGrams).toBe(93);

        expect(finalMeal.items.map(item => item.foodName)).toEqual(
          initialMeal!.items.map(item => item.foodName)
        );
        const expectedFinalNutrients = finalMeal.items.map(item =>
          /presunto/i.test(item.foodName)
            ? { calories: 60, protein: 10, carbs: 2, fat: 4 }
            : /mussarela|mozarela/i.test(item.foodName)
              ? { calories: 240, protein: 15, carbs: 1.8, fat: 19.2 }
              : /requeijão/i.test(item.foodName)
                ? { calories: 186, protein: 9.3, carbs: 4.7, fat: 18.6 }
                : { calories: 0, protein: 0, carbs: 0, fat: 0 }
        );
        const actualFinalNutrients = finalMeal.items.map(item => ({
          calories: item.calories,
          protein: item.protein,
          carbs: item.carbs,
          fat: item.fat,
        }));
        expect(actualFinalNutrients).toEqual(expectedFinalNutrients);

        const expectedFinalTotals = {
          calories: 486,
          protein: 34.3,
          carbs: 8.5,
          fat: 41.8,
        };
        expect(calculateMealTotals(finalMeal.items)).toEqual(
          expectedFinalTotals
        );
        const dateParts = new Intl.DateTimeFormat("en-US", {
          timeZone: "America/Sao_Paulo",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).formatToParts(new Date());
        const datePart = (type: string) =>
          dateParts.find(part => part.type === type)?.value ?? "";
        const localDate = `${datePart("year")}-${datePart("month")}-${datePart("day")}`;
        const { getDayTotals } = await import("./modules/meals/service");
        const daySummary = await getDayTotals(
          fixture.userId,
          localDate,
          "America/Sao_Paulo"
        );
        expect(daySummary.date).toBe(localDate);
        expect(daySummary.totals).toEqual(expectedFinalTotals);
      } finally {
        if (globalPortionFixture) {
          await deleteGlobalPortionFixture(connection, globalPortionFixture);
        }
        await connection.end();
      }
    }, 20_000);

    it("rejeita em TiDB um gravador com pre-image obsoleto sem sobrescrever a atualização concorrente", async () => {
      const databaseUrl = process.env.DATABASE_URL?.trim();
      expect(databaseUrl).toBeTruthy();
      const connection = await mysql.createConnection(databaseUrl!);

      try {
        const fixture = await createPersistedQuestionFixture(connection);
        const occurredAt = new Date();
        const [mealInsert] = await connection.execute<ResultSetHeader>(
          `INSERT INTO meals (userId, source, status, mealLabel, sourceText, confidence, occurredAt)
         VALUES (?, 'whatsapp', 'confirmed', 'Almoço', 'fixture CAS issue 997', 0.95, ?)`,
          [fixture.userId, occurredAt]
        );
        const mealId = mealInsert.insertId;
        const [itemInsert] = await connection.execute<ResultSetHeader>(
          `INSERT INTO mealItems (
           mealId, itemType, foodName, canonicalName, portionText, quantity, unit,
           servings, estimatedGrams, grams, calories, protein, carbs, fat,
           caloriesKcal, proteinG, carbG, fatG, source
         ) VALUES (?, 'food', 'Arroz integral', 'Arroz integral', '40 g', 40, 'g',
                   1, 40, 40, 50, 2, 10, 1, 50, 2, 10, 1, 'heuristic')`,
          [mealId]
        );

        const {
          listMealsForAdjustment,
          updateMeal,
          MEAL_UPDATE_SERVICE_OPTIONS,
          getMealMutationPreImage,
        } = await import("./modules/meals/service");
        const original = (await listMealsForAdjustment(fixture.userId)).find(
          meal => meal.id === mealId
        );
        expect(original).toBeTruthy();
        const expectedPreImage = getMealMutationPreImage(original!);
        expect(expectedPreImage).toMatch(/^[a-f0-9]{64}$/);

        await connection.execute(
          `UPDATE mealItems
            SET portionText = '60 g', quantity = 60, unit = 'g', estimatedGrams = 60, grams = 60,
                calories = 75, protein = 3, carbs = 15, fat = 1.5,
                caloriesKcal = 75, proteinG = 3, carbG = 15, fatG = 1.5
          WHERE id = ?`,
          [itemInsert.insertId]
        );

        const staleWrite = {
          mealId,
          mealLabel: original!.mealLabel,
          occurredAt: new Date(original!.occurredAt).toISOString(),
          notes: original!.notes ?? undefined,
          items: original!.items,
          [MEAL_UPDATE_SERVICE_OPTIONS]: {
            expectedPreImage,
            recordCatalogUsage: false,
            updateHabits: false,
            logEvent: false,
          },
        };
        await expect(
          updateMeal(fixture.userId, staleWrite as never)
        ).rejects.toThrow(/pre-image/i);

        const reloaded = (await listMealsForAdjustment(fixture.userId)).find(
          meal => meal.id === mealId
        )!;
        expect(reloaded.items[0]).toMatchObject({
          estimatedGrams: 60,
          quantity: 60,
          calories: 75,
          protein: 3,
          carbs: 15,
          fat: 1.5,
        });
      } finally {
        await connection.end();
      }
    }, 20_000);

    it("transiciona pendências ativas e em processamento para expired e purga somente após a retenção", async () => {
      const databaseUrl = process.env.DATABASE_URL?.trim();
      expect(databaseUrl).toBeTruthy();
      const connection = await mysql.createConnection(databaseUrl!);

      try {
        const fixture = await createPersistedQuestionFixture(connection);
        const repository = createDrizzleWhatsAppPendingOperationRepository({
          getDb,
          onWarning: logPersistenceWarning,
        });
        const now = new Date();
        const createdAt = new Date(now.getTime() - 12 * 60 * 1000);
        const ttlMs = 10 * 60 * 1000;
        const active = await repository.createPendingOperation({
          userId: fixture.userId,
          type: "issue997_ttl_active",
          target: { source: "active" },
          dedupeKey: `issue997:ttl:active:${Date.now()}`,
          origin: "issue997_ttl_test",
          ttlMs,
          now: createdAt,
        });
        const processing = await repository.createPendingOperation({
          userId: fixture.userId,
          type: "issue997_ttl_processing",
          target: { source: "processing" },
          dedupeKey: `issue997:ttl:processing:${Date.now()}`,
          origin: "issue997_ttl_test",
          ttlMs,
          now: createdAt,
        });
        expect(active).toBeTruthy();
        expect(processing).toBeTruthy();
        const claim = await repository.beginPendingOperationProcessing({
          id: processing!.id,
          expectedVersion: processing!.version,
          now: new Date(createdAt.getTime() + 9 * 60 * 1000),
        });
        expect(claim.claimed).toBe(true);

        expect(
          await repository.getActivePendingOperationByType!(
            fixture.userId,
            active!.type,
            now
          )
        ).toBeNull();
        expect(
          await repository.getActivePendingOperationByType!(
            fixture.userId,
            processing!.type,
            now
          )
        ).toBeNull();
        const [expiredRows] = await connection.execute<RowDataPacket[]>(
          `SELECT id, state, dedupeKey FROM whatsappPendingOperations
          WHERE id IN (?, ?) ORDER BY id`,
          [active!.id, processing!.id]
        );
        expect(expiredRows).toHaveLength(2);
        expect(expiredRows.map(row => row.state)).toEqual([
          "expired",
          "expired",
        ]);
        expect(expiredRows.every(row => row.dedupeKey === null)).toBe(true);

        const deleted = await repository.purgeInactiveOperations(
          30,
          new Date(now.getTime() + 31 * 24 * 60 * 60 * 1000)
        );
        expect(deleted).toBeGreaterThanOrEqual(2);
        const [retainedRows] = await connection.execute<RowDataPacket[]>(
          "SELECT id FROM whatsappPendingOperations WHERE id IN (?, ?)",
          [active!.id, processing!.id]
        );
        expect(retainedRows).toHaveLength(0);
      } finally {
        await connection.end();
      }
    }, 20_000);
  }
);

// Existing disposable TiDB gate only. No live credentials, provider, or
// route activation; these tests use signed synthetic data and the native DB
// transaction, private grant, persistent ownership and canonical C2.
describeTidb("R5 inactive verified textual origin and native lease", () => {
  it("persists only the official projection, retains exact scope and fences concurrent/recovered dry runs", async () => {
    const sql = await mysql.createConnection(process.env.DATABASE_URL!);
    const userIds: number[] = [];
    const key = Buffer.alloc(32, 53);
    const channel = "synthetic-r5-tidb-channel";
    const { createHmac } = await import("node:crypto");
    const { getWhatsAppPhoneNumberVariants } = await import("./dbImplementation");
    const { createDrizzleWhatsAppRepository } = await import("./repositories/whatsappRepository");
    const { withInactiveVerifiedWhatsAppText, withInactiveVerifiedWhatsAppPost } = await import("./modules/foodIntelligenceV2/materialAcquisitionWhatsApp");
    const { createInactiveVerifiedHttpIngress } = await import("./modules/whatsapp/verifiedTextIngress");
    const { registerWhatsAppPublicPostRoute } = await import("./whatsappPublicRoute");
    const { default: express } = await import("express");
    const { createServer, request: httpRequest } = await import("node:http");
    const { acquireMaterialTurn } = await import("./modules/foodIntelligenceV2/materialAcquisition");
    const { createMaterialSyntheticTransport } = await import("./modules/foodIntelligenceV2/materialAcquisitionSyntheticTransport");
    const lifecycle = await import("./modules/whatsapp/messageLifecycle");
    // Spy-through observations at the actual DB/claim boundaries only.
    // Report fixed stage names, enum/boolean outcomes, allowlisted error
    // identifiers and source line numbers, never SQL, input, IDs or values.
    const probe: string[] = [];
    const record = (stage: string, outcome: string) => {
      if (probe.length < 250) probe.push(stage + ":" + outcome);
    };
    const failureCode = (error: unknown) => {
      const labels: string[] = [];
      for (let depth = 0; depth < 4 && error && typeof error === "object"; depth++) {
        const cause = error as { message?: unknown; code?: unknown; errno?: unknown; stack?: unknown; cause?: unknown };
        if (typeof cause.message === "string" && /^verified-origin-(conflict|connection|duplicate-conflict|duplicate-expired|duplicate-effects|ambiguous-conversation|conversation)$/u.test(cause.message))
          labels.push(cause.message);
        if (typeof cause.code === "string" && /^ER_[A-Z0-9_]{1,64}$/u.test(cause.code)) labels.push(cause.code);
        if (typeof cause.errno === "number" && Number.isSafeInteger(cause.errno)) labels.push("errno=" + cause.errno);
        if (typeof cause.stack === "string") {
          const locations = [...cause.stack.matchAll(/\b(whatsappConversationRepository|whatsappProcessingClaimRepository|messageLifecycle|materialAcquisitionWhatsApp|materialAcquisition)\.ts:(\d+):(\d+)/gu)];
          labels.push(...locations.slice(0, 6).map(match => match[1] + ":" + match[2] + ":" + match[3]));
        }
        error = cause.cause;
      }
      return labels.join(",") || "unclassified";
    };
    const observe = <A extends unknown[], R>(stage: string, call: (...args: A) => Promise<R>, classify: (value: R) => string) =>
      async (...args: A): Promise<R> => {
        try {
          const value = await call(...args);
          record(stage, classify(value));
          return value;
        } catch (error) { record(stage, failureCode(error)); throw error; }
      };
    const repositories = { getDb, onWarning: (_scope: string, error: unknown) => record("db-warning", failureCode(error)),
      phoneVariants: getWhatsAppPhoneNumberVariants };
    const actualMessages = createDrizzleWhatsAppConversationRepository(repositories);
    const actualConnections = createDrizzleWhatsAppRepository(repositories);
    const actualClaims = createDrizzleWhatsAppProcessingClaimRepository(repositories);
    const messages = { ...actualMessages,
      beginVerifiedInboundMessage: observe("begin", actualMessages.beginVerifiedInboundMessage, value => value ? "persisted" : "unavailable"),
      findVerifiedMaterialSource: observe("current", actualMessages.findVerifiedMaterialSource, value => value ? "present" : "unavailable"),
      findVerifiedMaterialPreviousMessages: observe("prior", actualMessages.findVerifiedMaterialPreviousMessages,
        value => value === null ? "unavailable" : value.length ? "nonempty" : "empty"),
    };
    const connections = { ...actualConnections,
      findMaterialActiveConnections: observe("connection", actualConnections.findMaterialActiveConnections,
        value => value === null ? "unavailable" : value.length === 1 ? "unique" : value.length === 0 ? "empty" : "ambiguous"),
    };
    const nativeClaims = { ...actualClaims,
      claimUnprocessedMessage: observe("claim", actualClaims.claimUnprocessedMessage!,
        value => value.state),
      heartbeatOwnedUnprocessedMessage: observe("heartbeat", actualClaims.heartbeatOwnedUnprocessedMessage!,
        value => value ? "owned" : "lost"),
      releaseOwnedUnprocessedMessage: observe("release", actualClaims.releaseOwnedUnprocessedMessage!,
        value => value ? "released" : "lost"),
    };
    const db = await getDb();
    if (!db) throw Error("synthetic TiDB unavailable");
    // Call the original transaction with the original receiver; this does
    // not intercept or change SQL, results, isolation level or rollback.
    const transactionTarget = db as unknown as { transaction: (...args: any[]) => Promise<any> };
    const actualTransaction = transactionTarget.transaction.bind(transactionTarget);
    const transactionSpy = vi.spyOn(transactionTarget, "transaction").mockImplementation(
      observe("transaction", actualTransaction, () => "committed"));
    const diagnosticMessage = (result: { status: string; reason?: string }) =>
      JSON.stringify({ status: result.status, reason: result.reason ?? null, probe });
    const eventBase = Math.floor(Date.now() / 1000) * 1000 - 4000;
    const body = "120 g de pera";
    const dispatches: unknown[][] = [], audioDispatches: unknown[][] = [];
    let imageLookups = 0, knowledgeLookups = 0, knowledgeWrites = 0;
    const knowledgeRequests: Array<{ kind: "local" | "pending"; name: string; owner: number | null }> = [];
    const legacyBefore = controls.processMealInput.mock.calls.length;
    const makePayload = (phone: string, id: string, text: string, occurredAtMs: number) => {
      const rawBody = Buffer.from(JSON.stringify({
        object: "whatsapp_business_account",
        entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: channel },
          messages: [{ id, from: phone, timestamp: String(occurredAtMs / 1000), type: "text", text: { body: text } }] } }] }],
      }));
      return { rawBody, signature: "sha256=" + createHmac("sha256", key).update(rawBody).digest("hex"), messageId: id };
    };
    const run = async (input: ReturnType<typeof makePayload>, token: string, beforeExecution?: () => Promise<void>,
      throughHttp = false, syntheticAudio?: import("./modules/whatsapp/verifiedTextIngress").SyntheticAudioAsset,
      transcript: string = body,
      syntheticImage?: import("./modules/whatsapp/verifiedTextIngress").SyntheticImageAsset,
      emptyImageReport = false,
      reportOverride?: { textualOccurrences?: unknown[]; ocrBlocks?: unknown[]; visualObservations?: unknown[] }) => {
      const service = createMessageLifecycleService({ conversationRepository: messages, processingClaimRepository: nativeClaims,
        processingHeartbeatTimeoutMs: 30_000, processingHeartbeatIntervalMs: 120_000, ownerTokenFactory: () => token });
      const deps = {
        now: new Date(), expectedChannelId: channel, syntheticSigningKey: key, connections, messages,
        policy: { effectiveTimeZone: "America/Sao_Paulo",
          revisions: { code: "synthetic", knowledge: "kb", lexicon: "lex", policy: "policy", resolver: "c2" } },
        contextReader: { readSource: async () => ({ entries: [] }) },
      };
      const consume = async (admitted: import("./modules/foodIntelligenceV2/materialAcquisitionSource").AdmittedMaterialTurn) => {
        record("acquisition", "entered");
        if (beforeExecution) await beforeExecution();
        const ref = "acq:" + createHash("sha256").update(JSON.stringify([
          admitted.authenticatedOwnerUserId, admitted.original.operation.traceId,
          admitted.original.audio ? `transcript:${admitted.original.audio.sourceRef}` : "text",
        ])).digest("hex");
        const transport = createMaterialSyntheticTransport({
          selectors: { AI_MEAL_TEXT_PROVIDER: "openai", AI_MEAL_TEXT_MODEL: "gpt-4.1-mini",
            ...(syntheticImage ? { AI_MEAL_VISION_PROVIDER: "gemini" as const, AI_MEAL_VISION_MODEL: "gemini-2.5-flash" } : {}),
            ...(syntheticAudio ? { AI_TRANSCRIPTION_PROVIDER: "openai" as const, AI_TRANSCRIPTION_MODEL: "whisper-1" } : {}) },
          ...(syntheticAudio ? { transcripts: [transcript] } : {}),
          reports: [JSON.stringify({ textualOccurrences: syntheticImage && !admitted.original.text ? [] :
            [{ sourceRef: ref, span: { start: 0, end: transcript.length } }],
            ocrBlocks: [], visualObservations: syntheticImage && !emptyImageReport ? [{ name: "pera", region: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 }, count: null }] : [], ...reportOverride })],
        });
        try {
          return await acquireMaterialTurn(admitted.original, admitted.authenticatedOwnerUserId, {
            sourceReader: admitted.sourceReader, contextReader: admitted.contextReader, now: admitted.now,
            syntheticTransport: transport.handle, lexicon: { load: async () => [] },
            knowledge: {
              readLocal: async request => {
                knowledgeLookups++; if (syntheticImage) imageLookups++;
                knowledgeRequests.push({ kind: "local", name: request.normalizedName, owner: request.userId });
                // Only this independently declared exact nominal is governed by
                // the fixture. Do not confirm a vague whole surface as Pera.
                if (request.normalizedName !== "pera" || request.userId !== admitted.authenticatedOwnerUserId ||
                    request.brand || request.barcode) return { kind: "miss", reason: "not_found" };
                return { kind: "match", matchingEvidence: "exact_variant", foodId: 101,
                  variantId: 102, profileId: 103, variantName: "Pera", sourceId: 104, sourceVersion: "source-1",
                  sourceReference: "https://example.org/pera", nutrition: { caloriesKcal: 50, proteinG: 1,
                    carbG: 12, fatG: 0.2, basisQuantity: 100, basisUnit: "g" },
                  governanceStatus: "verified", portions: [] };
              },
              readPendingEvidence: async request => {
                knowledgeLookups++; if (syntheticImage) imageLookups++;
                knowledgeRequests.push({ kind: "pending", name: request.normalizedName, owner: request.userId });
                return null;
              },
              stagePendingEvidence: async () => { knowledgeWrites++; throw Error("no diagnostic write"); },
            },
          });
        } catch (error) {
          record("acquisition", failureCode(error));
          throw error;
        } finally { dispatches.push(transport.observedRequests()); audioDispatches.push(transport.observedAudioRequests()); }
      };
      const direct = () => withMessageLifecycleService(service, () => withInactiveVerifiedWhatsAppText(input, deps, lifecycle, consume));
      if (!throughHttp) return direct();
      // Actual public route and parser, exact signed raw bytes, same native
      // lifecycle and existing disposable TiDB fixture. No production handler.
      const ingress = createInactiveVerifiedHttpIngress();
      const outcomes: Array<Awaited<ReturnType<typeof direct>>> = [];
      const app = express();
      registerWhatsAppPublicPostRoute(app, { runtimeBootId: "synthetic-r5-native-tidb-post",
        observeIngress: (_req, _res, next) => next(), webhookRateLimit: (_req, _res, next) => next(),
        inactiveVerifiedIngress: ingress,
        async handle(req, res) {
          outcomes.push(await withMessageLifecycleService(service, () =>
            withInactiveVerifiedWhatsAppPost({ ingress, request: req, ...(syntheticAudio ? { syntheticAudio } : {}), ...(syntheticImage ? { syntheticImage } : {}) }, deps, lifecycle, consume)));
          res.status(204).end();
        },
      });
      const server = createServer(app);
      await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
      try {
        const address = server.address();
        if (!address || typeof address === "string") throw Error("synthetic HTTP route unavailable");
        // The preceding TiDB recovery fixture deliberately replaces global
        // fetch with its external-provider fake. Keep it in place and use
        // the actual Node HTTP client solely for this loopback POST.
        const status = await new Promise<number>((resolve, reject) => {
          const request = httpRequest(`http://127.0.0.1:${address.port}/api/whatsapp/webhook`, {
            method: "POST", headers: { host: `127.0.0.1:${address.port}`, "content-type": "application/json", "x-hub-signature-256": input.signature,
              "content-length": input.rawBody.length, connection: "close" },
          }, response => {
            response.resume();
            response.once("error", reject);
            response.once("end", () => resolve(response.statusCode!));
          });
          request.once("error", reject);
          request.end(input.rawBody);
        });
        expect(status).toBe(204);
        expect(outcomes).toHaveLength(1);
        return outcomes[0];
      } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
    };
    const seed = async () => {
      const fixture = await createPersistedQuestionFixture(sql);
      userIds.push(fixture.userId);
      const linkedAt = new Date(eventBase - 60_000);
      await sql.execute("UPDATE whatsappConnections SET createdAt=?, updatedAt=? WHERE userId=?",
        [linkedAt, linkedAt, fixture.userId]);
      return fixture;
    };
    const read = async (id: string) => {
      const [rows] = await sql.execute<RowDataPacket[]>(`
        SELECT m.*, c.whatsappConnectionId FROM whatsappConversationMessages m
        JOIN whatsappConversations c ON c.id=m.conversationId WHERE m.externalMessageId=?`, [id]);
      return rows;
    };
    try {
      const firstOwner = await seed(), foreign = await seed();
      // Deterministically exercise the actual driver + TIMESTAMP(0)
      // rounding of an explicit fractional timestamp on the disposable
      // legacy-null row; no modification to system/session clocks.
      const legacyAt = new Date(eventBase - 250);
      const legacyConversation = await messages.createOrGetActiveConversation(firstOwner.userId, null, firstOwner.phoneNumber, legacyAt);
      expect(legacyConversation?.whatsappConnectionId).toBeNull();
      expect(legacyConversation?.startedAt.getTime()).toBe(eventBase);
      const firstId = firstOwner.messageId + ".r5-first", secondId = firstOwner.messageId + ".r5-second";
      const firstInput = makePayload(firstOwner.phoneNumber, firstId, body, eventBase);
      const secondInput = makePayload(firstOwner.phoneNumber, secondId, body, eventBase + 1000);
      // Wrong HMAC at the real POST cannot create a durable source or enter
      // the existing claim/extraction. The valid signed request below does.
      const rejectedPost = await run({ ...firstInput, signature: "sha256=" + "0".repeat(64) }, "native-invalid-post", undefined, true);
      expect(rejectedPost).toEqual({ status: "blocked", reason: "invalid_ingress" });
      expect(await read(firstId)).toHaveLength(0);
      expect(dispatches).toHaveLength(0);
      const first = await run(firstInput, "native-first", undefined, true);
      expect(first.status, diagnosticMessage(first)).toBe("diagnostic");
      if (first.status !== "diagnostic") throw Error("first native source unavailable");
      expect(first.result.decisions[0].nutrition.consumed?.calories).toBe(60);
      const stored = await read(firstId);
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({ userId: firstOwner.userId, rawTextStored: 0, text: null, transcript: null,
        sanitizedText: body, processedAt: null });
      expect(stored[0].whatsappConnectionId).toBeGreaterThan(0);
      expect(stored[0].conversationId).not.toBe(legacyConversation?.id);
      const second = await run(secondInput, "native-second");
      expect(second.status, diagnosticMessage(second)).toBe("diagnostic");
      expect(JSON.stringify(dispatches.at(-1))).toContain("[contexto sanitizado] " + body);
      expect((await read(secondId))[0].conversationId).toBe(stored[0].conversationId);

      let ready!: () => void, proceed!: () => void;
      const claimed = new Promise<void>(resolve => { ready = resolve; });
      const held = new Promise<void>(resolve => { proceed = resolve; });
      const older = run(secondInput, "native-old", async () => { ready(); await held; });
      try {
        await Promise.race([claimed, older.then(() => { throw Error("claim not acquired"); })]);
        const count = dispatches.flat().length;
        expect(await run(secondInput, "native-busy")).toMatchObject({ status: "blocked", reason: "claim_inflight" });
        expect(dispatches.flat().length).toBe(count);
        const secondRow = (await read(secondId))[0];
        // Force a stale heartbeat in the isolated fixture, not a clock or
        // repository mock. The original native owner remains suspended.
        await sql.execute("UPDATE whatsappMessageProcessingClaims SET heartbeatAt=? WHERE messageId=?",
          [new Date(Date.now() - 60_000), secondRow.id]);
        const recovered = await run(secondInput, "native-recovered");
        expect(recovered.status, diagnosticMessage(recovered)).toBe("diagnostic");
        expect(dispatches.flat().length).toBe(count + 1);
      } finally { proceed(); await older; }
      expect((await older).status).toBe("blocked");
      expect(dispatches.flat().length).toBe(3);
      expect(await read(secondId)).toHaveLength(1);
      const [claims] = await sql.execute<RowDataPacket[]>(
        "SELECT messageId FROM whatsappMessageProcessingClaims WHERE messageId IN (?,?)",
        [stored[0].id, (await read(secondId))[0].id]);
      expect(claims).toHaveLength(0);
      expect((await read(secondId))[0].processedAt).toBeNull();

      const [before] = await sql.execute<RowDataPacket[]>("SELECT id FROM whatsappConversations WHERE userId=?", [foreign.userId]);
      expect((await run(makePayload(foreign.phoneNumber, secondId, body, eventBase + 1000), "native-foreign")).status).toBe("blocked");
      const [after] = await sql.execute<RowDataPacket[]>("SELECT id FROM whatsappConversations WHERE userId=?", [foreign.userId]);
      expect(after).toEqual(before);
      expect((await run(makePayload(firstOwner.phoneNumber, secondId, "240 g de pera", eventBase + 1000), "native-altered")).status).toBe("blocked");
      const redacted = firstOwner.messageId + ".r5-redacted";
      expect((await run(makePayload(firstOwner.phoneNumber, redacted, "qa@example.invalid", eventBase + 2000), "native-redacted")).status).toBe("blocked");
      expect(await read(redacted)).toHaveLength(0);
      expect(dispatches.flat().length).toBe(3);
      expect((await read(secondId))[0].sanitizedText).toBe(body);
      const [legacyRows] = await sql.execute<RowDataPacket[]>("SELECT whatsappConnectionId FROM whatsappConversations WHERE id=?", [legacyConversation!.id]);
      expect(legacyRows[0].whatsappConnectionId).toBeNull();
      expect(controls.processMealInput.mock.calls.length).toBe(legacyBefore);

      // Actual signed POST -> existing native writer/claim -> R5 audio decode
      // -> real TRANSCRIPTION and MEAL_TEXT executors with local data-only
      // transports. These opaque fixture bytes prove byte transport, not an
      // audio container, acoustic validity or ASR recognition accuracy.
      const audioOwner = await seed();
      const bytes = Buffer.from("public synthetic audio bytes");
      const asset = { mediaId: "synthetic-fixture-media", mimeType: "audio/ogg; codecs=opus", bytes };
      const signedAudio = (id: string, descriptor: Record<string, unknown>, phone = audioOwner.phoneNumber,
        time = eventBase) => {
        const rawBody = Buffer.from(JSON.stringify({ object: "whatsapp_business_account",
          entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: channel },
            messages: [{ id, from: phone, timestamp: String(time / 1000), type: "audio", audio: descriptor }] } }] }] }));
        return { rawBody, signature: "sha256=" + createHmac("sha256", key).update(rawBody).digest("hex"), messageId: id };
      };
      const descriptor = { id: asset.mediaId, mime_type: asset.mimeType,
        sha256: createHash("sha256").update(bytes).digest("base64"), voice: true };
      const audioId = audioOwner.messageId + ".r5-audio";
      const valid = signedAudio(audioId, descriptor);
      const invalidCases = [
        { payload: signedAudio(audioId, { ...descriptor, sha256: createHash("sha256").update(bytes).digest("hex") }), asset },
        { payload: signedAudio(audioId, { ...descriptor, sha256: undefined }), asset },
        { payload: valid, asset: { ...asset, bytes: Buffer.from("changed synthetic bytes") } },
        { payload: valid, asset: { ...asset, mediaId: "different-media" } },
        { payload: valid, asset: { ...asset, mimeType: "audio/mpeg" } },
        { payload: signedAudio(audioId, descriptor, audioOwner.phoneNumber, eventBase - 8 * 86400_000), asset },
      ];
      for (const [index, invalid] of invalidCases.entries()) {
        expect((await run(invalid.payload, `audio-invalid-${index}`, undefined, true, invalid.asset)).status).toBe("blocked");
        expect(await read(audioId)).toHaveLength(0);
        expect(audioDispatches.flat()).toHaveLength(0);
        expect(dispatches.flat()).toHaveLength(3);
      }
      const audioResult = await run(valid, "audio-native", undefined, true, asset);
      expect(audioResult.status, diagnosticMessage(audioResult)).toBe("diagnostic");
      if (audioResult.status !== "diagnostic") throw Error("audio source unavailable");
      expect(audioResult.result.transcription).toMatchObject({ status: "transcribed", attempted: true,
        bytesSha256: createHash("sha256").update(bytes).digest("hex"),
        transcriptSha256: createHash("sha256").update(body).digest("hex") });
      expect(audioResult.result.decisions).toHaveLength(1);
      expect(audioResult.result.decisions[0].nutrition.consumed?.calories).toBe(60);
      expect(audioDispatches.flat()).toEqual([{ provider: "openai", model: "whisper-1",
        mimeType: "audio/ogg", size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }]);
      expect(dispatches.flat()).toHaveLength(4);
      const audioRows = await read(audioId);
      expect(audioRows).toHaveLength(1);
      expect(audioRows[0]).toMatchObject({ userId: audioOwner.userId, contentType: "audio",
        rawTextStored: 0, text: null, sanitizedText: null, transcript: null, sanitizedTranscript: null,
        captionText: null, mediaStorageKey: null, mediaMimeType: asset.mimeType, processedAt: null });
      expect(new Date(audioRows[0].retentionExpiresAt).getTime()).toBe(eventBase + 7 * 86400_000);
      // No durable media descriptor exists: all redeliveries (including a
      // newly constructed lifecycle) and conflicting account are refused.
      expect((await run(valid, "audio-retry", undefined, true, asset)).status).toBe("blocked");
      expect((await run(signedAudio(audioId, descriptor, foreign.phoneNumber), "audio-foreign", undefined, true, asset)).status).toBe("blocked");
      expect(await read(audioId)).toEqual(audioRows);
      expect(audioDispatches.flat()).toHaveLength(1);
      expect(dispatches.flat()).toHaveLength(4);
      const failureId = audioOwner.messageId + ".r5-audio-unavailable";
      const failed = await run(signedAudio(failureId, descriptor), "audio-failed", undefined, true, asset, "");
      expect(failed.status, diagnosticMessage(failed)).toBe("diagnostic");
      if (failed.status !== "diagnostic") throw Error("missing unavailable audio result");
      expect(failed.result.status).toBe("source_unavailable");
      expect(failed.result.decisions).toHaveLength(0);
      expect(audioDispatches.flat()).toHaveLength(2);
      expect(dispatches.flat()).toHaveLength(4);
      expect((await read(failureId))[0]).toMatchObject({ text: null, transcript: null, sanitizedTranscript: null,
        mediaStorageKey: null, processedAt: null });
      const [audioClaims] = await sql.execute<RowDataPacket[]>(
        "SELECT messageId FROM whatsappMessageProcessingClaims WHERE messageId IN (?,?)",
        [audioRows[0].id, (await read(failureId))[0].id]);
      expect(audioClaims).toHaveLength(0);
      const lostId = audioOwner.messageId + ".r5-audio-lost";
      const lost = await run(signedAudio(lostId, descriptor), "audio-owner-lost", async () => {
        const row = (await read(lostId))[0];
        await sql.execute("UPDATE whatsappMessageProcessingClaims SET ownerToken=? WHERE messageId=?",
          ["synthetic-new-owner", row.id]);
      }, true, asset);
      expect(lost.status).toBe("blocked");
      expect(audioDispatches.flat()).toHaveLength(2);
      expect(dispatches.flat()).toHaveLength(4);
      expect((await read(lostId))[0].processedAt).toBeNull();
      // Same signed POST, native metadata writer, one-shot grant and claim.
      // The image is generated locally; the report is a synthetic transport
      // fixture, not recognition accuracy or consumed quantity evidence.
      const imageOwner = await seed();
      const region = { x: 0.1, y: 0.1, width: 0.8, height: 0.8 };
      const imageBytes = await sharp({ create: { width: 64, height: 64, channels: 3, background: "green" } }).png().toBuffer();
      const jpegBytes = await sharp(imageBytes).jpeg().toBuffer();
      const imageAsset = { mediaId: "synthetic-r5-image", mimeType: "image/png", bytes: imageBytes };
      const imageDescriptor = { id: imageAsset.mediaId, mime_type: imageAsset.mimeType,
        sha256: createHash("sha256").update(imageBytes).digest("base64") };
      const signedImage = (id: string, descriptor: Record<string, unknown>, phone = imageOwner.phoneNumber) => {
        const rawBody = Buffer.from(JSON.stringify({ object: "whatsapp_business_account",
          entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: channel },
            messages: [{ id, from: phone, timestamp: String(eventBase / 1000), type: "image", image: descriptor }] } }] }] }));
        return { rawBody, signature: "sha256=" + createHmac("sha256", key).update(rawBody).digest("hex"), messageId: id };
      };
      const imageId = imageOwner.messageId + ".r5-image";
      const imageInput = signedImage(imageId, imageDescriptor);
      for (const invalid of [
        { input: signedImage(imageId, { ...imageDescriptor, sha256: undefined }), asset: imageAsset },
        { input: imageInput, asset: { ...imageAsset, bytes: jpegBytes } },
        { input: imageInput, asset: { ...imageAsset, mediaId: "wrong-media" } },
        { input: imageInput, asset: { ...imageAsset, mimeType: "image/jpeg" } },
      ]) {
        expect((await run(invalid.input, "image-invalid", undefined, true, undefined, body, invalid.asset)).status).toBe("blocked");
        expect(await read(imageId)).toHaveLength(0);
        expect(dispatches.flat()).toHaveLength(4);
      }
      const imageResult = await run(imageInput, "image-native", undefined, true, undefined, body, imageAsset);
      expect(imageResult.status, diagnosticMessage(imageResult)).toBe("diagnostic");
      if (imageResult.status !== "diagnostic") throw Error("image source unavailable");
      expect(imageResult.result.acquisition).toEqual({ capability: "MEAL_VISION", attempted: true });
      expect(imageResult.result.imagePreparation).toMatchObject({ status: "normalized",
        bytesSha256: createHash("sha256").update(imageBytes).digest("hex") });
      expect(imageResult.result.observations).toHaveLength(1);
      expect(imageResult.result.observations[0].surfaceSpan.region).toEqual(region);
      expect(imageResult.result.decisions).toHaveLength(1);
      expect(imageResult.result.decisions[0]).toMatchObject({ materialState: "held", quantity: { grams: null },
        nutrition: { consumed: null } });
      expect(dispatches.flat()).toHaveLength(5);
      const imageRows = await read(imageId);
      expect(imageRows).toHaveLength(1);
      expect(imageRows[0]).toMatchObject({ userId: imageOwner.userId, contentType: "image", rawTextStored: 0,
        text: null, sanitizedText: null, transcript: null, sanitizedTranscript: null, captionText: null,
        mediaStorageKey: null, mediaMimeType: "image/png", processedAt: null });
      expect(new Date(imageRows[0].retentionExpiresAt).getTime()).toBe(eventBase + 7 * 86400_000);
      expect((await run(imageInput, "image-retry", undefined, true, undefined, body, imageAsset)).status).toBe("blocked");
      expect((await run(signedImage(imageId, imageDescriptor, foreign.phoneNumber), "image-foreign",
        undefined, true, undefined, body, imageAsset)).status).toBe("blocked");
      expect(await read(imageId)).toEqual(imageRows);
      // A signed caption is the only textual authority, ephemeral and
      // literal. A JPEG supplies a separate visual origin; neither becomes
      // a consumed-measure assertion for the mixed batch.
      const captionId = imageOwner.messageId + ".r5-caption";
      const captionAsset = { ...imageAsset, mimeType: "image/jpeg", bytes: jpegBytes };
      const captionDescriptor = { ...imageDescriptor, mime_type: captionAsset.mimeType,
        sha256: createHash("sha256").update(jpegBytes).digest("base64"), caption: body };
      const captionResult = await run(signedImage(captionId, captionDescriptor), "caption-native",
        undefined, true, undefined, body, captionAsset);
      expect(captionResult.status, diagnosticMessage(captionResult)).toBe("diagnostic");
      if (captionResult.status !== "diagnostic") throw Error("caption source unavailable");
      expect(captionResult.result.acquisition).toEqual({ capability: "MEAL_VISION", attempted: true });
      expect(captionResult.result.sourceContext.sources).toHaveLength(2);
      expect(captionResult.result.sourceContext.sources[0]).toMatchObject({ origin: "text", rawText: body });
      expect(captionResult.result.decisions).toHaveLength(2);
      expect(captionResult.result.decisions.every(row => row.materialState === "held" && row.nutrition.consumed === null)).toBe(true);
      expect((await read(captionId))[0]).toMatchObject({ contentType: "image", rawTextStored: 0, text: null,
        sanitizedText: null, captionText: null, mediaStorageKey: null, processedAt: null });
      const spoonId = imageOwner.messageId + ".r5-caption-spoon";
      const spoon = "1 colher de pera";
      const spoonResult = await run(signedImage(spoonId, { ...captionDescriptor, caption: spoon }), "image-spoon",
        undefined, true, undefined, spoon, captionAsset);
      expect(spoonResult.status, diagnosticMessage(spoonResult)).toBe("diagnostic");
      if (spoonResult.status !== "diagnostic") throw Error("caption spoon unavailable");
      expect(spoonResult.result.status).toBe("quantity_clarification");
      expect(spoonResult.result.decisions).toHaveLength(0);
      expect(dispatches.flat()).toHaveLength(6);
      const badBytes = Buffer.from("not a decodable PNG");
      const badAsset = { ...imageAsset, bytes: badBytes };
      const badId = imageOwner.messageId + ".r5-bad-image";
      const badResult = await run(signedImage(badId, { ...imageDescriptor,
        sha256: createHash("sha256").update(badBytes).digest("base64") }), "image-codec",
        undefined, true, undefined, body, badAsset);
      expect(badResult.status, diagnosticMessage(badResult)).toBe("diagnostic");
      if (badResult.status !== "diagnostic") throw Error("image codec unavailable");
      expect(badResult.result.status).toBe("invalid_acquisition");
      expect(badResult.result.decisions).toHaveLength(0);
      expect(dispatches.flat()).toHaveLength(6);
      expect(audioDispatches.flat()).toHaveLength(2);
      const emptyImageId = imageOwner.messageId + ".r5-empty-image";
      const emptyImage = await run(signedImage(emptyImageId, imageDescriptor), "image-empty",
        undefined, true, undefined, body, imageAsset, true);
      expect(emptyImage.status, diagnosticMessage(emptyImage)).toBe("diagnostic");
      if (emptyImage.status !== "diagnostic") throw Error("empty image result unavailable");
      expect(emptyImage.result.status).toBe("empty_acquisition");
      expect(emptyImage.result.decisions).toHaveLength(0);
      expect(emptyImage.result.sourceContext.sources).toHaveLength(1);
      expect(emptyImage.result.sourceContext.sources[0]).toMatchObject({ origin: "vision", status: "unavailable" });
      expect(dispatches.flat()).toHaveLength(7);
      const lostImageId = imageOwner.messageId + ".r5-image-lost";
      const lostImage = await run(signedImage(lostImageId, imageDescriptor), "image-owner-lost", async () => {
        const row = (await read(lostImageId))[0];
        await sql.execute("UPDATE whatsappMessageProcessingClaims SET ownerToken=? WHERE messageId=?",
          ["synthetic-new-owner", row.id]);
      }, true, undefined, body, imageAsset);
      expect(lostImage.status).toBe("blocked");
      expect(dispatches.flat()).toHaveLength(7);
      expect((await read(lostImageId))[0].processedAt).toBeNull();
      const [imageClaims] = await sql.execute<RowDataPacket[]>(
        "SELECT messageId FROM whatsappMessageProcessingClaims WHERE messageId IN (?,?,?,?,?)",
        [imageRows[0].id, (await read(captionId))[0].id, (await read(spoonId))[0].id,
          (await read(badId))[0].id, (await read(emptyImageId))[0].id]);
      expect(imageClaims).toHaveLength(0);
      expect(imageLookups).toBe(0);
      // Signed text and byte-bound synthetic audio retain an uncertain
      // portion. A proved standalone source scope is independent, not a
      // confirmed identity, quantity or nutrition. The fixture has no
      // governed entry for this whole nominal and does not invent its suffix.
      const vague = "pratão de pera";
      const vagueTextOwner = await seed(), vagueAudioOwner = await seed();
      const vagueTextId = vagueTextOwner.messageId + ".r5-vague-text", vagueAudioId = vagueAudioOwner.messageId + ".r5-vague-audio";
      const beforeVagueReads = knowledgeLookups, beforeVagueDispatch = dispatches.flat().length;
      const beforeVagueAudio = audioDispatches.flat().length, beforeVagueRequests = knowledgeRequests.length;
      const vagueText = await run(makePayload(vagueTextOwner.phoneNumber, vagueTextId, vague, eventBase),
        "vague-text", undefined, true, undefined, vague);
      const vagueAudio = await run(signedAudio(vagueAudioId, descriptor, vagueAudioOwner.phoneNumber),
        "vague-audio", undefined, true, asset, vague);
      expect(vagueText.status, diagnosticMessage(vagueText)).toBe("diagnostic");
      expect(vagueAudio.status, diagnosticMessage(vagueAudio)).toBe("diagnostic");
      if (vagueText.status !== "diagnostic" || vagueAudio.status !== "diagnostic") throw Error("vague source unavailable");
      for (const [result, origin, owner] of [[vagueText.result, "text", vagueTextOwner.userId],
        [vagueAudio.result, "transcription", vagueAudioOwner.userId]] as const) {
        expect(result.status).toBe("prepared");
        expect(result.sourceContext.ownerUserId).toBe(owner);
        expect(result.sourceContext.sources).toHaveLength(1);
        expect(result.sourceContext.associations).toHaveLength(0);
        const source = result.sourceContext.sources[0];
        expect(source).toMatchObject({ origin, status: "available", rawText: vague });
        expect(result.observations).toHaveLength(1);
        const row = result.observations[0];
        const literalAnchor = { sourceRef: source.sourceRef, span: { start: 0, end: vague.length }, region: null };
        expect(row).toMatchObject({ rawInput: vague, modality: origin === "text" ? "text" : "audio_transcript",
          surfaceSpan: literalAnchor, identityHints: { foodName: "pratao de pera" },
          quantityHints: { value: null, unit: null, servingText: vague }, materialClaims: [], alternatives: [] });
        expect(row.evidence).toHaveLength(1);
        expect(row.evidence[0]).toMatchObject({ field: "identity.foodName", value: vague, origin,
          sourceId: null, verified: false, anchor: literalAnchor });
        expect(result.decisions).toHaveLength(1);
        expect(result.decisions[0]).toMatchObject({ materialState: "independent", scalarProof: { profile: "r4-source-exact" },
          materialObservation: row, observationIds: [row.observationId], ownerUserId: owner,
          status: "unknown", nextAction: "clarify", reasonCodes: ["unknown_surface"],
          unresolvedFields: ["identity", "variant", "quantity", "nutrition"],
          identity: { candidateKey: null, foodEntityId: null, variantId: null, canonicalName: null },
          quantity: { value: null, unit: null, grams: null, milliliters: null, portionId: null },
          nutrition: { consumed: null, basis: null, profileId: null, sourceId: null, verified: false, provisional: false } });
      }
      expect(vagueAudio.result.transcription).toMatchObject({ status: "transcribed", attempted: true,
        transcriptSha256: createHash("sha256").update(vague).digest("hex") });
      expect(dispatches.flat()).toHaveLength(beforeVagueDispatch + 2);
      expect(audioDispatches.flat()).toHaveLength(beforeVagueAudio + 1);
      expect(knowledgeLookups).toBe(beforeVagueReads + 4);
      expect(knowledgeRequests.slice(beforeVagueRequests)).toEqual([
        { kind: "local", name: "pratao de pera", owner: vagueTextOwner.userId },
        { kind: "pending", name: "pratao de pera", owner: vagueTextOwner.userId },
        { kind: "local", name: "pratao de pera", owner: vagueAudioOwner.userId },
        { kind: "pending", name: "pratao de pera", owner: vagueAudioOwner.userId },
      ]);
      expect(knowledgeWrites).toBe(0);
      // Discriminating explicit measured pera contrast, already executed above.
      expect(first.result.observations).toHaveLength(1);
      expect(first.result.observations[0]).toMatchObject({ rawInput: body, quantityHints: { value: 120, unit: "g" } });
      expect(first.result.decisions[0].nutrition.consumed?.calories).toBe(60);

      // Actual signed image/decoder, synthetic OCR report only. Package
      // weight is not evidence of consumption; spans are independent literals.
      const labelId = imageOwner.messageId + ".r5-ocr-label";
      const labelBlock = { rawText: "cevada 300 g", region, identitySpan: { start: 0, end: 6 },
        packageMeasureSpan: { start: 7, end: 12 }, packageUnitSpan: { start: 11, end: 12 } };
      const beforeLabelDispatch = dispatches.flat().length, beforeLabelReads = knowledgeLookups;
      const label = await run(signedImage(labelId, imageDescriptor), "ocr-label",
        undefined, true, undefined, body, imageAsset, true, { ocrBlocks: [labelBlock], visualObservations: [] });
      expect(label.status, diagnosticMessage(label)).toBe("diagnostic");
      if (label.status !== "diagnostic") throw Error("OCR source unavailable");
      expect(label.result.status).toBe("prepared");
      expect(label.result.acquisition).toEqual({ capability: "MEAL_VISION", attempted: true });
      expect(label.result.imagePreparation).toMatchObject({ status: "normalized",
        bytesSha256: createHash("sha256").update(imageBytes).digest("hex") });
      expect(label.result.sourceContext.sources).toHaveLength(2);
      const [mediaSource, ocrSource] = label.result.sourceContext.sources;
      expect(mediaSource).toMatchObject({ origin: "vision", status: "available", rawText: null });
      expect(ocrSource).toMatchObject({ origin: "ocr", status: "available", rawText: labelBlock.rawText,
        region, mediaSourceRef: mediaSource.sourceRef });
      expect(label.result.sourceContext.associations).toHaveLength(0);
      expect(label.result.observations).toHaveLength(1);
      const labelRow = label.result.observations[0];
      expect(labelRow).toMatchObject({ rawInput: labelBlock.rawText, modality: "image",
        surfaceSpan: { sourceRef: ocrSource.sourceRef, span: { start: 0, end: 12 }, region },
        identityHints: { foodName: "cevada" },
        quantityHints: { value: null, visiblePackageQuantity: 300, visiblePackageUnit: "g" } });
      expect(labelRow.evidence).toHaveLength(3);
      for (const evidence of labelRow.evidence) expect(evidence).toMatchObject({ origin: "ocr", verified: false });
      expect(labelRow.evidence.find(evidence => evidence.field === "quantity.visiblePackageQuantity")).toMatchObject({
        value: 300, unit: "g", anchor: { sourceRef: ocrSource.sourceRef, span: { start: 7, end: 12 }, region } });
      expect(label.result.decisions).toHaveLength(1);
      expect(label.result.decisions[0]).toMatchObject({ materialState: "held", quantity: { grams: null },
        nutrition: { consumed: null }, observationIds: [labelRow.observationId] });
      expect(dispatches.flat()).toHaveLength(beforeLabelDispatch + 1);
      expect(knowledgeLookups).toBe(beforeLabelReads);

      const invalidLabelId = imageOwner.messageId + ".r5-ocr-invalid-span";
      const invalidLabel = await run(signedImage(invalidLabelId, imageDescriptor), "ocr-invalid",
        undefined, true, undefined, body, imageAsset, true,
        { ocrBlocks: [{ ...labelBlock, packageUnitSpan: { start: 0, end: 6 } }], visualObservations: [] });
      expect(invalidLabel.status, diagnosticMessage(invalidLabel)).toBe("diagnostic");
      if (invalidLabel.status !== "diagnostic") throw Error("invalid OCR source unavailable");
      expect(invalidLabel.result.status).toBe("invalid_acquisition");
      expect(invalidLabel.result.decisions).toHaveLength(0);
      expect(invalidLabel.result.sourceContext.sources).toHaveLength(1);
      expect(invalidLabel.result.sourceContext.sources[0]).toMatchObject({ origin: "vision", status: "unavailable" });
      expect(dispatches.flat()).toHaveLength(beforeLabelDispatch + 2);
      expect(knowledgeLookups).toBe(beforeLabelReads);

      // Literal caption data cannot authorize a report about a foreign source.
      // This is deterministic scope protection, not live-model safety.
      const conflictId = imageOwner.messageId + ".r5-caption-conflict";
      const conflict = await run(signedImage(conflictId, captionDescriptor), "caption-conflict",
        undefined, true, undefined, body, captionAsset, false,
        { textualOccurrences: [{ sourceRef: "foreign-fixture-source", span: { start: 0, end: body.length } }] });
      expect(conflict.status, diagnosticMessage(conflict)).toBe("diagnostic");
      if (conflict.status !== "diagnostic") throw Error("caption conflict unavailable");
      expect(conflict.result.status).toBe("source_conflict");
      expect(conflict.result.decisions).toHaveLength(0);
      expect(conflict.result.sourceContext.sources).toHaveLength(2);
      const [conflictCaption, conflictImage] = conflict.result.sourceContext.sources;
      expect(conflictCaption).toMatchObject({ origin: "text", rawText: body, status: "available" });
      expect(conflictImage).toMatchObject({ origin: "vision", status: "unavailable" });
      expect(conflict.result.observations).toHaveLength(2);
      expect(conflict.result.observations[0]).toMatchObject({ rawInput: body,
        surfaceSpan: { sourceRef: conflictCaption.sourceRef, span: { start: 0, end: body.length }, region: null } });
      const capture = dispatches.at(-1) as { provider: string; request: { input: Array<{
        role: string; content: Array<{ type: string; text?: string }>;
      }> } }[];
      expect(capture).toHaveLength(1);
      expect(capture[0].request.input).toHaveLength(1);
      expect(capture[0].request.input[0].role).toBe("user");
      const literal = capture[0].request.input[0].content.find(item => item.type === "input_text")?.text;
      if (!literal) throw Error("caption was not dispatched as literal data");
      expect(JSON.parse(literal).sources).toEqual([{ sourceRef: conflictCaption.sourceRef,
        origin: "text", status: "available", rawText: body }]);
      expect(dispatches.flat()).toHaveLength(beforeLabelDispatch + 3);
      expect(audioDispatches.flat()).toHaveLength(beforeVagueAudio + 1);
      expect(knowledgeLookups).toBe(beforeLabelReads);
      expect(imageLookups).toBe(0);

      const extraOwners = [[vagueTextId, vagueTextOwner.userId, "text"], [vagueAudioId, vagueAudioOwner.userId, "audio"],
        [labelId, imageOwner.userId, "image"], [invalidLabelId, imageOwner.userId, "image"], [conflictId, imageOwner.userId, "image"]] as const;
      const extraMessageIds: number[] = [];
      for (const [id, ownerUserId, contentType] of extraOwners) {
        const extraRows = await read(id);
        expect(extraRows).toHaveLength(1);
        const row = extraRows[0];
        expect(row).toMatchObject({ userId: ownerUserId, contentType, rawTextStored: 0,
          text: null, sanitizedText: contentType === "text" ? vague : null,
          sanitizedTranscript: null, transcript: null, captionText: null, mediaStorageKey: null, processedAt: null });
        extraMessageIds.push(row.id);
      }
      const [extraClaims] = await sql.execute<RowDataPacket[]>(
        "SELECT messageId FROM whatsappMessageProcessingClaims WHERE messageId IN (?,?,?,?,?)", extraMessageIds);
      expect(extraClaims).toHaveLength(0);
      expect(controls.processMealInput.mock.calls.length).toBe(legacyBefore);
    } finally {
      transactionSpy.mockRestore();
      for (const userId of userIds) await sql.execute("DELETE FROM users WHERE id=?", [userId]);
      await sql.end();
    }
  }, 40_000);
});

const r6ProcessTitle = "recovers the same signed R6 source after actual process loss without domain effects";
const r6SnapshotTitle = "preserves the first authorized R6 held snapshot across transaction and process loss";
const r6CanonicalTitle = "recovers canonical R6 held bytes from TiDB under the actual governed lexical revision and refuses committed revocation";
const r6DisposableDatabase = "mysql://root@127.0.0.1:4000/controle_calorias";
const r6ChildPhase = process.env.FOOD_V2_WA_R6_FIXTURE_CHILD;
const r6DisposableExecution = () => process.env.NODE_ENV === "test" &&
  process.env.WHATSAPP_RESTART_TIDB_REGRESSION === "1" && process.env.DATABASE_URL === r6DisposableDatabase;
if (r6ChildPhase !== undefined && (!r6DisposableExecution() ||
    !["crash", "busy", "recover", "snapshot-stage", "snapshot-commit", "snapshot-read",
      "canonical-capture", "canonical-resume", "canonical-revoked"].includes(r6ChildPhase)))
  throw Error("invalid isolated R6 process fixture");

describeTidb("R6 inactive selected WhatsApp clarification with actual TiDB ownership", () => {
  async function runScenario(processRecovery: boolean, durableSnapshot = false, canonicalSnapshot = false) {
    if ((processRecovery || r6ChildPhase !== undefined) && !r6DisposableExecution())
      throw Error("R6 process proof requires the exact disposable workflow database");
    if (r6ChildPhase !== undefined && (!processRecovery ||
        canonicalSnapshot !== r6ChildPhase.startsWith("canonical-") ||
        durableSnapshot !== (r6ChildPhase.startsWith("snapshot-") || canonicalSnapshot)))
      throw Error("incorrect isolated R6 child test");
    const exchangeDir = r6ChildPhase === undefined ? null : process.env.FOOD_V2_WA_R6_FIXTURE_DIRECTORY;
    if (r6ChildPhase !== undefined && !exchangeDir) throw Error("missing isolated R6 exchange");
    const plan = exchangeDir ? JSON.parse(readFileSync(join(exchangeDir, "plan.json"), "utf8")) as {
      owner: { userId: number; phoneNumber: string; messageId: string; connectionId: number; conversationId: number };
      occurredAtMs: number; messageId: string; rawBodyBase64: string; signature: string;
      selection: import("./modules/foodIntelligenceV2/mealOperationSelection").InactiveNativeWebClarificationSelection;
      lexicalRevision?: string;
    } : null;
    if (r6ChildPhase !== undefined && !plan) throw Error("empty isolated R6 fixture plan");
    if (plan && (![plan.owner.userId, plan.owner.connectionId, plan.owner.conversationId, plan.occurredAtMs]
      .every(value => Number.isSafeInteger(value) && value > 0) ||
        plan.messageId !== plan.owner.messageId + (canonicalSnapshot ? ".r6-canonical" : durableSnapshot ? ".r6-snapshot" : ".r6-process") ||
        (canonicalSnapshot && !/^[a-f0-9]{64}$/u.test(plan.lexicalRevision ?? ""))))
      throw Error("invalid isolated R6 fixture plan");
    const sql = await mysql.createConnection(process.env.DATABASE_URL!);
    const userIds: number[] = [];
    const canonicalLexiconIds: Array<{ ownerUserId: number; id: number }> = [];
    const canonicalFoods: Array<{ ownerUserId: number; foodId: number; variantId?: number }> = [];
    const { createHmac } = await import("node:crypto");
    const { getWhatsAppPhoneNumberVariants } = await import("./dbImplementation");
    const { createDrizzleWhatsAppRepository } = await import("./repositories/whatsappRepository");
    const { createInactiveVerifiedWhatsAppClarificationPost, createInactiveVerifiedWhatsAppHeldCapturePost,
      createInactiveVerifiedWhatsAppHeldResumePost } = await import("./modules/foodIntelligenceV2/materialAcquisitionWhatsApp");
    const { createInactiveVerifiedHttpIngress } = await import("./modules/whatsapp/verifiedTextIngress");
    const { registerWhatsAppPublicPostRoute } = await import("./whatsappPublicRoute");
    const { default: express } = await import("express");
    const { createServer, request: httpRequest } = await import("node:http");
    const { acquireMaterialTurn, acquireInactiveR6HeldSnapshot, digestOriginalMaterialTurn } = await import("./modules/foodIntelligenceV2/materialAcquisition");
    const canonicalCodec = canonicalSnapshot ? await import("./modules/foodIntelligenceV2/r6HeldSnapshot") : null;
    const governedLexicon = canonicalSnapshot ? await import("./modules/foodIntelligenceV2/linguisticLexiconRepository") : null;
    type CanonicalWire = import("./modules/foodIntelligenceV2/r6HeldSnapshot").R6HeldSnapshotBytes;
    type CanonicalRecord = import("./modules/foodIntelligenceV2/r6HeldSnapshot").R6HeldSnapshot;
    const { createMaterialSyntheticTransport } = await import("./modules/foodIntelligenceV2/materialAcquisitionSyntheticTransport");
    const { FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION } = await import("./modules/foodIntelligenceV2/contracts");
    const lifecycle = await import("./modules/whatsapp/messageLifecycle");
    type Selection = import("./modules/foodIntelligenceV2/mealOperationSelection").InactiveNativeWebClarificationSelection;
    type LexicalEntry = import("./modules/foodIntelligenceV2/linguisticComprehension").GovernedLexiconEntry;
    type Admitted = import("./modules/foodIntelligenceV2/materialAcquisitionSource").AdmittedMaterialTurn;
    const repositories = { getDb, onWarning: () => {}, phoneVariants: getWhatsAppPhoneNumberVariants };
    const messages = createDrizzleWhatsAppConversationRepository(repositories);
    const connections = createDrizzleWhatsAppRepository(repositories);
    const claims = createDrizzleWhatsAppProcessingClaimRepository(repositories);
    const key = Buffer.alloc(32, 54);
    const channel = "synthetic-r6-tidb-channel";
    const raw = "80 g de Nabo com Pera";
    const occurredAtMs = plan?.occurredAtMs ?? Math.floor(Date.now() / 1000) * 1000 - 4000;
    const revisions = { code: "synthetic-r6", knowledge: "kb", lexicon: plan?.lexicalRevision ?? "lex", policy: "policy", resolver: "c2" };
    const legacyBefore = controls.processMealInput.mock.calls.length;
    const questionBefore = controls.questionCalls, downstreamBefore = controls.downstreamCalls;
    let networkCalls = 0, knowledgeReads = 0, knowledgeWrites = 0;
    // The only HTTP in this recut is the Node loopback client below. Any
    // unexpected fetch, even one intercepted by an earlier fixture, is fatal.
    const fetchGuard = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      networkCalls++;
      throw Error("unexpected network or provider call");
    });

    const seed = async () => {
      const fixture = await createPersistedQuestionFixture(sql);
      userIds.push(fixture.userId);
      const linkedAt = new Date(occurredAtMs - 60_000);
      await sql.execute("UPDATE whatsappConnections SET createdAt=?, updatedAt=? WHERE userId=?",
        [linkedAt, linkedAt, fixture.userId]);
      const [links] = await sql.execute<RowDataPacket[]>(
        "SELECT id FROM whatsappConnections WHERE userId=? AND status='active'", [fixture.userId]);
      expect(links).toHaveLength(1);
      const connectionId = Number(links[0].id);
      const conversation = await messages.createOrGetActiveConversation(fixture.userId, connectionId,
        fixture.phoneNumber, new Date(occurredAtMs - 2000));
      if (!conversation) throw Error("synthetic active conversation unavailable");
      expect(conversation.whatsappConnectionId).toBe(connectionId);
      return { ...fixture, connectionId, conversationId: conversation.id };
    };
    type Owner = Pick<Awaited<ReturnType<typeof seed>>, "userId" | "phoneNumber" | "messageId" | "connectionId" | "conversationId">;
    const signed = (owner: Owner, id: string, text = raw) => {
      const rawBody = Buffer.from(JSON.stringify({
        object: "whatsapp_business_account",
        entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: channel },
          messages: [{ id, from: owner.phoneNumber, timestamp: String(occurredAtMs / 1000),
            type: "text", text: { body: text } }] } }] }],
      }, null, 2));
      return { rawBody, signature: "sha256=" + createHmac("sha256", key).update(rawBody).digest("hex"), messageId: id };
    };
    const select = (owner: Owner, text = raw): Selection => {
      const clock = Date.now();
      return {
        mode: "bound-unmeasured-affirmation", ownerUserId: owner.userId,
        sourceTextSha256: createHash("sha256").update(text, "utf8").digest("hex"),
        timeZone: "America/Sao_Paulo", selectedAtUtc: new Date(clock - 2000).toISOString(),
        expiresAtUtc: new Date(clock + 600_000).toISOString(),
        operation: { action: "add_items_to_meal", targetMeal: "Almoço", date: "2026-12-29" },
        scheduleRevision: "fixture-schedule-v1",
        schedule: { ownerUserId: owner.userId, revision: "fixture-schedule-v1",
          entries: [{ mealLabel: "Almoço", enabled: true }] },
      };
    };
    const origin = (owner: Owner, id: string) => ({
      channelId: channel, messageId: id, connectionId: owner.connectionId, conversationId: owner.conversationId,
    });
    const roleEntries = (owner: Owner): LexicalEntry[] => ["Nabo", "Pera"].map((term, i) => ({
      id: 301 + i, term, normalizedTerm: term.toLowerCase(), kind: "alias_surface",
      targetType: "food_variant", targetRef: String(401 + i), locale: "pt-BR",
      scope: "user", userId: owner.userId, source: "user_confirmed", status: "active",
      confidence: 1, requiresClarification: false, current: true, validFrom: null, validTo: null,
    }));
    const readMessage = async (id: string) => {
      const [rows] = await sql.execute<RowDataPacket[]>(`
        SELECT m.*, c.whatsappConnectionId FROM whatsappConversationMessages m
        JOIN whatsappConversations c ON c.id=m.conversationId WHERE m.externalMessageId=?`, [id]);
      return rows;
    };
    const readClaim = async (id: number) => {
      const [rows] = await sql.execute<RowDataPacket[]>(
        "SELECT messageId, ownerToken FROM whatsappMessageProcessingClaims WHERE messageId=?", [id]);
      return rows;
    };
    const assertInbound = async (owner: Owner, messageId: string) => {
      const stored = await readMessage(messageId);
      expect(stored).toHaveLength(1);
      const row = stored[0];
      expect(row).toMatchObject({ userId: owner.userId, conversationId: owner.conversationId,
        whatsappConnectionId: owner.connectionId, direction: "inbound", contentType: "text",
        rawTextStored: 0, text: null, sanitizedText: raw, transcript: null, sanitizedTranscript: null,
        captionText: null, mediaStorageKey: null, processedAt: null, respondsToMessageId: null,
        idempotencyKey: "whatsapp:inbound:" + messageId });
      return Number(row.id);
    };
    type Acquired = import("./modules/foodIntelligenceV2/materialAcquisition").MaterialAcquisitionResult |
      import("./modules/foodIntelligenceV2/materialAcquisition").LexicalMaterialAcquisitionResult;
    type AcquisitionEvidence = { loads: number; dispatches: number; admissions: number; entries: LexicalEntry[]; admittedDigest: string | null };
    type CapturedScope = {
      connection: NonNullable<Awaited<ReturnType<typeof connections.findMaterialActiveConnections>>>[number];
      record: NonNullable<Awaited<ReturnType<typeof messages.findVerifiedMaterialSource>>>;
    };
    type RunInput = {
      owner: Owner; input: ReturnType<typeof signed>; token: string;
      selection?: Selection; selectedOrigin?: ReturnType<typeof origin>;
      beforeExecution?: (admission: Admitted) => Promise<void>; replayFactory?: boolean;
      afterExecution?: (acquired: Acquired, evidence: AcquisitionEvidence, admitted: Admitted, actualToken: string,
        capture: () => CapturedScope) => Promise<void>;
      readSnapshot?: (admitted: Admitted, actualToken: string, capture: () => CapturedScope) => Promise<Acquired>;
      captureCanonical?: (wire: CanonicalWire, acquired: Acquired, evidence: AcquisitionEvidence,
        admitted: Admitted, actualToken: string, capture: () => CapturedScope) => Promise<void>;
      readCanonical?: (scope: Readonly<{ ownerUserId: number; operationKey: string; traceId: string }>,
        issuedToken: string, captured: CapturedScope) => Promise<CanonicalWire | null>;
    };
    const run = async (input: RunInput) => {
      const { owner, token } = input;
      let entries = canonicalSnapshot ? [] : roleEntries(owner);
      let loads = 0, dispatches = 0, admissions = 0, acquisitionCalls = 0, recordReads = 0;
      let lexicalError: string | null = null;
      let resumed: CanonicalRecord | null = null;
      let issuedToken: string | null = null;
      let admittedDigest: string | null = null;
      const lexicon: import("./modules/foodIntelligenceV2/linguisticComprehension").LinguisticLexiconStore = {
        load: async request => {
          loads++;
          if (input.readSnapshot) throw Error("snapshot recovery must never load lexical producer");
          if (canonicalSnapshot) {
            if (!governedLexicon) throw Error("governed fixture store unavailable");
            try {
              entries = [...await governedLexicon.governedLinguisticLexiconStore.load(request)];
            } catch (error) {
              lexicalError = error instanceof Error ? error.message : "unexpected lexical failure";
              throw error;
            }
          }
          return structuredClone(entries);
        },
      };
      const service = createMessageLifecycleService({ conversationRepository: messages, processingClaimRepository: claims,
        processingHeartbeatTimeoutMs: processRecovery ? 120_000 : 30_000,
        processingHeartbeatIntervalMs: 120_000, ownerTokenFactory: () => {
          if (durableSnapshot && issuedToken !== null) throw Error("duplicate fixture owner token issuance");
          issuedToken = token; return token;
        } });
      let nativeConnections: Awaited<ReturnType<typeof connections.findMaterialActiveConnections>> = null;
      let nativeRecord: Awaited<ReturnType<typeof messages.findVerifiedMaterialSource>> = null;
      const capture = (): CapturedScope => {
        if (!nativeConnections || nativeConnections.length !== 1 || !nativeRecord)
          throw Error("fixture native source capture unavailable");
        return structuredClone({ connection: nativeConnections[0], record: nativeRecord });
      };
      // Observe actual native port reads, not a supplied projection.
      const scopedConnections = durableSnapshot ? { ...connections,
        async findMaterialActiveConnections(phone: string) {
          const result = await connections.findMaterialActiveConnections(phone);
          if (nativeConnections === null) nativeConnections = structuredClone(result);
          return result;
        } } : connections;
      const scopedMessages = durableSnapshot ? { ...messages,
        async findVerifiedMaterialSource(query: Parameters<typeof messages.findVerifiedMaterialSource>[0]) {
          const result = await messages.findVerifiedMaterialSource(query);
          nativeRecord = structuredClone(result);
          return result;
        } } : messages;
      const deps = {
        now: new Date(), expectedChannelId: channel, syntheticSigningKey: key,
        connections: scopedConnections, messages: scopedMessages,
        policy: { effectiveTimeZone: "America/Sao_Paulo", revisions },
        contextReader: { readSource: async () => ({ entries: [] }) },
      };
      const consume = async (admitted: Admitted) => {
        admissions++;
        admittedDigest = digestOriginalMaterialTurn(admitted.original);
        if (issuedToken === null) throw Error("native claim token unavailable");
        const actualToken = issuedToken;
        if (input.readSnapshot) return input.readSnapshot(admitted, actualToken, capture);
        const ref = "acq:" + createHash("sha256").update(JSON.stringify([
          admitted.authenticatedOwnerUserId, admitted.original.operation.traceId, "text",
        ])).digest("hex");
        const transport = createMaterialSyntheticTransport({
          selectors: { AI_MEAL_TEXT_PROVIDER: "openai", AI_MEAL_TEXT_MODEL: "gpt-4.1-mini" },
          reports: [JSON.stringify({ textualOccurrences: [{ sourceRef: ref, span: { start: 0, end: raw.length } }],
            ocrBlocks: [], visualObservations: [] })],
        });
        let acquired: Acquired;
        try {
          await input.beforeExecution?.(admitted);
          acquisitionCalls++;
          const acquisitionDeps: Parameters<typeof acquireInactiveR6HeldSnapshot>[1] = {
            sourceReader: admitted.sourceReader, contextReader: admitted.contextReader, now: admitted.now,
            syntheticTransport: transport.handle, lexicon,
            materialContractVersion: FOOD_LEXICAL_MATERIAL_OBSERVATION_SCHEMA_VERSION,
            skipCommercialNutritionSearch: true as const,
            knowledge: {
              readLocal: async () => { knowledgeReads++; throw Error("R6 clarification must not call C2"); },
              readPendingEvidence: async () => { knowledgeReads++; throw Error("R6 clarification must not call C2"); },
              stagePendingEvidence: async () => { knowledgeWrites++; throw Error("R6 clarification must not write"); },
            },
          };
          if (input.captureCanonical) {
            if (!canonicalCodec) throw Error("canonical fixture codec unavailable");
            const wire = await acquireInactiveR6HeldSnapshot(admitted, acquisitionDeps);
            acquired = canonicalCodec.decodeR6HeldSnapshot(wire).held;
            // Count exactly the existing external extraction invocation before committing.
            await input.captureCanonical(wire, acquired,
              { loads, dispatches: transport.observedRequests().length, admissions, entries, admittedDigest },
              admitted, actualToken, capture);
          } else {
            if (input.readCanonical) throw Error("canonical recovery must never invoke acquisition");
            acquired = await acquireMaterialTurn(admitted.original, admitted.authenticatedOwnerUserId, acquisitionDeps);
          }
        } finally { dispatches += transport.observedRequests().length; }
        await input.afterExecution?.(acquired, { loads, dispatches, admissions, entries, admittedDigest }, admitted, actualToken, capture);
        return acquired;
      };
      const selection = input.selection ?? select(owner);
      const selectedOrigin = input.selectedOrigin ?? origin(owner, input.input.messageId);
      const captureOrOrdinary = input.readCanonical ? null : input.captureCanonical ?
        createInactiveVerifiedWhatsAppHeldCapturePost(deps, lifecycle, lexicon, selection, selectedOrigin, consume) :
        createInactiveVerifiedWhatsAppClarificationPost(deps, lifecycle, lexicon, selection, selectedOrigin, consume);
      const resume = input.readCanonical ? createInactiveVerifiedWhatsAppHeldResumePost(
        deps, lifecycle, lexicon, selection, selectedOrigin, {
          async read(scope) {
            recordReads++;
            if (!issuedToken || !input.readCanonical) throw Error("canonical fixture claim unavailable");
            return input.readCanonical(scope, issuedToken, capture());
          },
        }) : null;
      const handlePost = async (post: Parameters<NonNullable<typeof captureOrOrdinary>>[0]) => {
        if (!resume) {
          if (!captureOrOrdinary) throw Error("ordinary fixture composer unavailable");
          return captureOrOrdinary(post);
        }
        const outcome = await resume(post);
        if (outcome.status !== "diagnostic") return outcome;
        resumed = outcome.result;
        return { status: "diagnostic" as const, result: outcome.result.held };
      };
      const ingress = createInactiveVerifiedHttpIngress();
      const outcomes: Array<Awaited<ReturnType<typeof handlePost>>> = [];
      const app = express();
      registerWhatsAppPublicPostRoute(app, { runtimeBootId: "synthetic-r6-tidb-clarification-post",
        observeIngress: (_req, _res, next) => next(), webhookRateLimit: (_req, _res, next) => next(),
        inactiveVerifiedIngress: ingress,
        async handle(req, res) {
          outcomes.push(await withMessageLifecycleService(service, () => handlePost({ ingress, request: req })));
          res.status(204).end();
        },
      });
      const server = createServer(app);
      await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
      try {
        const address = server.address();
        if (!address || typeof address === "string") throw Error("synthetic HTTP route unavailable");
        const post = () => new Promise<number>((resolve, reject) => {
          const request = httpRequest(`http://127.0.0.1:${address.port}/api/whatsapp/webhook`, {
            method: "POST", headers: { host: `127.0.0.1:${address.port}`, "content-type": "application/json",
              "x-hub-signature-256": input.input.signature, "content-length": input.input.rawBody.length, connection: "close" },
          }, response => {
            response.resume();
            response.once("error", reject);
            response.once("end", () => resolve(response.statusCode!));
          });
          request.once("error", reject);
          request.end(input.input.rawBody);
        });
        expect(await post()).toBe(204);
        if (input.replayFactory) expect(await post()).toBe(204);
        expect(outcomes).toHaveLength(input.replayFactory ? 2 : 1);
        return { outcome: outcomes[0], replay: outcomes[1], loads, dispatches, admissions, entries, admittedDigest,
          acquisitionCalls, recordReads, lexicalError: lexicalError as string | null, resumed: resumed as CanonicalRecord | null };
      } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
    };
    type RunResult = Awaited<ReturnType<typeof run>>;
    const assertPrepared = (acquired: Acquired, result: Pick<AcquisitionEvidence, "entries" | "admittedDigest">,
      owner: Owner, selection: Selection, id: string) => {
      if (!("clarificationProposal" in acquired) || !acquired.clarificationProposal)
        throw Error("actual canonical held clarification required");
      const proposal = acquired.clarificationProposal;
      expect(acquired.status).toBe("prepared");
      expect(acquired.envelope.ownerUserId).toBe(owner.userId);
      expect(acquired.envelope.mealOperation).toEqual(selection.operation);
      expect(acquired.envelope.revisions).toEqual(revisions);
      expect(acquired.envelope.idempotencyKey).toBe("wa-material:" + createHash("sha256")
        .update(JSON.stringify(["idempotency", owner.userId, channel, id])).digest("hex"));
      expect(acquired.sourceContext.sources).toHaveLength(1);
      const [source] = acquired.sourceContext.sources;
      expect(source).toMatchObject({ origin: "text", status: "available", rawText: raw,
        sourceRef: "acq:" + createHash("sha256").update(JSON.stringify([owner.userId, acquired.envelope.traceId, "text"])).digest("hex") });
      expect(acquired.observations).toHaveLength(1);
      expect(acquired.decisions).toHaveLength(1);
      const [row] = acquired.observations, [decision] = acquired.decisions;
      expect(row).toMatchObject({ schemaVersion: 6, rawInput: raw,
        surfaceSpan: { sourceRef: source.sourceRef, span: { start: 0, end: raw.length } },
        quantityHints: { value: 80, unit: "g" } });
      expect(row.materialClaims).toHaveLength(1);
      const [claim] = row.materialClaims;
      expect(claim).toMatchObject({ kind: "ingredient", amount: null, ingredient: { name: "Pera" },
        binding: { status: "bound", ownerObservationId: row.observationId } });
      expect(decision).toMatchObject({ schemaVersion: 4, materialState: "held", status: "unknown", nextAction: "clarify",
        identity: { variantId: null }, quantity: { value: null, grams: null }, nutrition: { consumed: null },
        materialObservation: row, scalarProof: { profile: "r6-lexical-source-exact",
          lexiconSnapshotDigest: createHash("sha256").update(JSON.stringify(result.entries)).digest("hex") } });
      expect(proposal).toMatchObject({ operationKey: acquired.envelope.idempotencyKey,
        ownerUserId: owner.userId, traceId: acquired.envelope.traceId, reason: "quantity_missing",
        operation: selection.operation, revisions, observationId: row.observationId, claimId: claim.claimId,
        owner: { literal: "Nabo", anchor: { sourceRef: source.sourceRef, span: { start: 8, end: 12 } } },
        ingredient: { literal: "Pera", anchor: { sourceRef: source.sourceRef, span: { start: 17, end: 21 } } },
        scalarProof: decision.scalarProof, sourceContextDigest: decision.sourceContextDigest,
        operationContextDigest: decision.operationContextDigest });
      expect(result.admittedDigest).toMatch(/^[a-f0-9]{64}$/u);
      expect(proposal.originalDigest).toBe(result.admittedDigest);
      expect(proposal).not.toHaveProperty("questionRef");
      expect(proposal).not.toHaveProperty("receipt");
      return { operationKey: proposal.operationKey, sourceRef: source.sourceRef, traceId: proposal.traceId };
    };
    const assertHeld = (result: RunResult, owner: Owner, selection: Selection, id: string) => {
      expect(result.outcome.status).toBe("diagnostic");
      if (result.outcome.status !== "diagnostic") throw Error("synthetic R6 acquisition unavailable");
      expect(result.loads).toBe(1);
      expect(result.dispatches).toBe(1);
      expect(result.admissions).toBe(1);
      return assertPrepared(result.outcome.result, result, owner, selection, id);
    };
    const assertNoEffects = async (owner: Owner, rowId: number, snapshotId?: number) => {
      const [all] = await sql.execute<RowDataPacket[]>(
        "SELECT id, direction FROM whatsappConversationMessages WHERE userId=?", [owner.userId]);
      expect(all.map(row => ({ id: Number(row.id), direction: row.direction })))
        .toEqual([{ id: rowId, direction: "inbound" }]);
      const [links] = await sql.execute<RowDataPacket[]>(
        "SELECT id FROM whatsappMessageDomainLinks WHERE messageId=?", [rowId]);
      const [meals] = await sql.execute<RowDataPacket[]>("SELECT id FROM meals WHERE userId=?", [owner.userId]);
      const [pending] = await sql.execute<RowDataPacket[]>("SELECT id FROM whatsappPendingOperations WHERE userId=?", [owner.userId]);
      expect(links).toHaveLength(0);
      expect(meals).toHaveLength(0);
      expect(pending.map(row => Number(row.id))).toEqual(snapshotId === undefined ? [] : [snapshotId]);
      expect(networkCalls).toBe(0);
      expect(knowledgeReads).toBe(0);
      expect(knowledgeWrites).toBe(0);
      expect(controls.processMealInput.mock.calls.length).toBe(legacyBefore);
      if (canonicalSnapshot) {
        expect(controls.questionCalls).toBe(questionBefore);
        expect(controls.downstreamCalls).toBe(downstreamBefore);
      }
    };
    const assertBlocked = (result: RunResult, reason?: string) => {
      expect(result.outcome.status).toBe("blocked");
      if (reason) expect(result.outcome).toEqual({ status: "blocked", reason });
      expect(result.loads).toBe(0);
      expect(result.dispatches).toBe(0);
    };

    // Fixture-only representation. This is deliberately outside both the
    // production pending-operation contract and its generic repository.
    const fixtureType = canonicalSnapshot ? "food_v2_r6_canonical_fixture_v1" : "food_v2_r6_held_fixture_v1",
      fixtureState = "r6_fixture_held", fixtureOrigin = canonicalSnapshot ? "ci-r6-canonical" : "ci-r6-snapshot";
    const sha = (bytes: string) => createHash("sha256").update(bytes, "utf8").digest("hex");
    const exactFields = (value: object, names: string[]) => expect(Object.keys(value).sort()).toEqual([...names].sort());
    type Snapshot = { contract: typeof fixtureType; materialVersion: 6; ownerUserId: number;
      connectionId: number; conversationId: number; messageId: number; selection: Selection; expiresAtUtc: string;
      originalDigest: string; entries: LexicalEntry[]; result: Acquired };
    type Stored = { id: number; bytes: string; digest: string; result: Acquired };
    const schemaModule = durableSnapshot ? await import("./modules/foodIntelligenceV2/schemas") : null;
    const sourceSchemas = durableSnapshot ? await import("./modules/foodIntelligenceV2/materialMultisourceSchemas") : null;
    const keyFor = (admitted: Admitted) => "ci:r6:" + sha(JSON.stringify([
      admitted.authenticatedOwnerUserId, admitted.original.operation.idempotencyKey]));
    const scopeFor = (admitted: Admitted) => {
      const op = admitted.original.operation;
      if (op.conversationRef === null || op.turnRef === null) throw Error("fixture source scope unavailable");
      return { ownerUserId: op.ownerUserId, traceId: op.traceId, conversationRef: op.conversationRef, turnRef: op.turnRef };
    };
    const decode = (offered: unknown, admitted: Admitted, owner: Owner, selection: Selection,
      id: string, rowId: number, context: Acquired["envelope"]["contextSources"], now: number) => {
      if (!schemaModule || !sourceSchemas) throw Error("snapshot fixture unavailable");
      const wrapper = offered as { bytes: string; digest: string };
      exactFields(wrapper, ["bytes", "digest"]);
      expect(typeof wrapper.bytes).toBe("string");
      expect(wrapper.bytes.length).toBeLessThan(200_000);
      expect(Buffer.from(wrapper.bytes, "utf8").toString("utf8")).toBe(wrapper.bytes);
      expect(wrapper.digest).toBe(sha(wrapper.bytes));
      const record = JSON.parse(wrapper.bytes) as Snapshot;
      expect(JSON.stringify(record)).toBe(wrapper.bytes);
      exactFields(record, ["contract", "materialVersion", "ownerUserId", "connectionId", "conversationId",
        "messageId", "selection", "expiresAtUtc", "originalDigest", "entries", "result"]);
      expect(record).toMatchObject({ contract: fixtureType, materialVersion: 6, ownerUserId: owner.userId,
        connectionId: owner.connectionId, conversationId: owner.conversationId, messageId: rowId,
        originalDigest: digestOriginalMaterialTurn(admitted.original) });
      expect(record.selection).toEqual(selection);
      expect(record.expiresAtUtc).toBe(new Date(Math.floor(Date.parse(selection.expiresAtUtc) / 1000) * 1000).toISOString());
      expect(Date.parse(record.expiresAtUtc)).toBeGreaterThan(now);
      // The exact two synthetic governed entries observed on the first
      // load, not a fresh lexical acquisition or a production role proof.
      expect(record.entries).toEqual(roleEntries(owner));
      const result = record.result;
      exactFields(result, ["status", "envelope", "sourceContext", "observations", "decisions", "acquisition", "clarificationProposal"]);
      expect(schemaModule.foodOperationEnvelopeSchema.parse(result.envelope)).toEqual(result.envelope);
      expect(result.envelope).toEqual({ ...admitted.original.operation, contextSources: context });
      expect(Object.values(context).every(value => value.status === "absent")).toBe(true);
      expect(sourceSchemas.foodMaterialSourceContextSchema.parse(result.sourceContext)).toEqual(result.sourceContext);
      expect(result.sourceContext).toMatchObject({ ownerUserId: owner.userId, traceId: result.envelope.traceId,
        associations: [], independence: [] });
      const parsed = schemaModule.parseFoodLexicalMaterialObservationBatch(result.observations, result.sourceContext);
      if (!parsed.ok) throw Error("invalid stored lexical batch");
      expect(parsed.value).toEqual(result.observations);
      expect(schemaModule.foodLexicalMaterialResolutionDecisionSchema.parse(result.decisions[0])).toEqual(result.decisions[0]);
      expect(result.acquisition).toEqual({ capability: "MEAL_TEXT", attempted: true });
      if (!("clarificationProposal" in result) || !result.clarificationProposal) throw Error("missing fixture proposal");
      const proposal = result.clarificationProposal;
      exactFields(proposal, ["reason", "operationKey", "ownerUserId", "traceId", "operation", "observationId", "claimId",
        "owner", "ingredient", "originalDigest", "sourceContextDigest", "operationContextDigest", "revisions", "scalarProof"]);
      expect(proposal.sourceContextDigest).toBe(sha(JSON.stringify(sourceSchemas.foodMaterialSourceContextSchema.parse(result.sourceContext))));
      expect(proposal.operationContextDigest).toBe(sha(JSON.stringify(schemaModule.foodOperationEnvelopeSchema.parse(result.envelope))));
      expect(proposal.scalarProof.lexiconSnapshotDigest).toBe(sha(JSON.stringify(record.entries)));
      expect(Date.parse(proposal.scalarProof.lexicalAtUtc)).toBeGreaterThanOrEqual(Date.parse(selection.selectedAtUtc));
      expect(Date.parse(proposal.scalarProof.lexicalAtUtc)).toBeLessThan(Date.parse(record.expiresAtUtc));
      for (const participant of [proposal.owner, proposal.ingredient]) {
        exactFields(participant, ["evidenceId", "literal", "anchor"]);
        const evidence = result.observations[0].evidence.filter(entry => entry.evidenceId === participant.evidenceId);
        expect(evidence).toHaveLength(1);
        expect(evidence[0]).toMatchObject({ value: participant.literal, anchor: participant.anchor });
      }
      assertPrepared(result, { entries: record.entries, admittedDigest: record.originalDigest }, owner, selection, id);
      return { record, wrapper };
    };
    // Only used by this isolated snapshot experiment. The exact token
    // returned by the native lifecycle factory and live opaque source grant
    // must agree with the locked source/claim, never with caller JSON alone.
    const transactSnapshot = async (admitted: Admitted, owner: Owner, selection: Selection, id: string,
      rowId: number, actualToken: string, captured: CapturedScope,
      work: (now: number, assertLive: () => void) => Promise<Stored>): Promise<Stored> => {
      const { verifiedGrantForSourceReader, verifiedReaderAdmitsOriginalText } = await import("./modules/whatsapp/verifiedTextIngress");
      const { ensureCurrentVerifiedSourceAllowed, isCurrentVerifiedSourceScopeActive } = await import("./_core/effectFenceContext");
      const grant = verifiedGrantForSourceReader(admitted.sourceReader);
      const live = () => Boolean(grant && isCurrentVerifiedSourceScopeActive() &&
        verifiedReaderAdmitsOriginalText(admitted.sourceReader, grant) &&
        admitted.authenticatedOwnerUserId === owner.userId &&
        Math.floor(Date.parse(selection.expiresAtUtc) / 1000) * 1000 > Date.now());
      if (!grant || !live()) throw Error("fixture native authority unavailable");
      // Heartbeat uses the real repository; never ask it to update while
      // the separate transaction owns the claim lock.
      await ensureCurrentVerifiedSourceAllowed(grant);
      const phones = getWhatsAppPhoneNumberVariants(owner.phoneNumber);
      expect(phones.length).toBeGreaterThanOrEqual(1);
      expect(phones.length).toBeLessThanOrEqual(2);
      expect(phones).toContain(owner.phoneNumber);
      const time = (value: unknown) => {
        if (!(value instanceof Date) || !Number.isFinite(value.getTime())) throw Error("invalid fixture authority clock");
        return value.getTime();
      };
      let stored: Stored;
      await sql.query("BEGIN PESSIMISTIC");
      try {
        // Match the native lock order and canonical phone-variant scope,
        // not merely the fixture connection ID.
        const [connectionRows] = await sql.execute<RowDataPacket[]>(
          "SELECT * FROM whatsappConnections WHERE status='active' AND phoneNumber IN (" + phones.map(() => "?").join(",") + ") ORDER BY id LIMIT 2 FOR UPDATE", phones);
        expect(connectionRows).toHaveLength(1);
        expect(connectionRows[0]).toEqual(captured.connection);
        expect(connectionRows[0]).toMatchObject({ id: owner.connectionId, userId: owner.userId,
          phoneNumber: owner.phoneNumber, status: "active" });
        expect(time(connectionRows[0].createdAt)).toBeLessThanOrEqual(occurredAtMs);
        expect(time(connectionRows[0].updatedAt)).toBeLessThanOrEqual(occurredAtMs);
        const [messageRows] = await sql.execute<RowDataPacket[]>(
          "SELECT * FROM whatsappConversationMessages WHERE id=? AND userId=? FOR UPDATE", [rowId, owner.userId]);
        expect(messageRows).toHaveLength(1);
        const message = messageRows[0];
        expect(message).toMatchObject({ conversationId: owner.conversationId, externalMessageId: id,
          idempotencyKey: "whatsapp:inbound:" + id, direction: "inbound", channel: "whatsapp", contentType: "text",
          rawTextStored: 0, text: null, sanitizedText: admitted.original.text, processedAt: null,
          mediaMimeType: null, mediaStorageKey: null, transcript: null, sanitizedTranscript: null, captionText: null,
          respondsToMessageId: null });
        expect({ ...message, rawTextStored: Boolean(message.rawTextStored) }).toEqual(captured.record.message);
        expect(time(message.occurredAt)).toBe(occurredAtMs);
        expect(typeof message.privacyPolicyVersion).toBe("string");
        expect(message.privacyPolicyVersion).not.toBe("");
        expect(message.privacyPolicyVersion).toBe(captured.record.message.privacyPolicyVersion);
        const retentionMs = time(message.retentionExpiresAt);
        expect(retentionMs).toBe(time(captured.record.message.retentionExpiresAt));
        expect(retentionMs).toBeGreaterThanOrEqual(Date.parse(selection.expiresAtUtc));
        const [conversationRows] = await sql.execute<RowDataPacket[]>(
          "SELECT * FROM whatsappConversations WHERE id=? AND userId=? FOR UPDATE", [owner.conversationId, owner.userId]);
        expect(conversationRows).toHaveLength(1);
        expect(conversationRows[0]).toEqual(captured.record.conversation);
        expect(conversationRows[0]).toMatchObject({ id: owner.conversationId, userId: owner.userId,
          phoneNumber: owner.phoneNumber, whatsappConnectionId: owner.connectionId, status: "active", endedAt: null });
        const createdMs = time(message.createdAt);
        expect(createdMs).toBeGreaterThanOrEqual(occurredAtMs);
        expect(time(conversationRows[0].startedAt)).toBeLessThanOrEqual(createdMs);
        expect(time(conversationRows[0].createdAt)).toBeLessThanOrEqual(createdMs);
        // Only the isolated original and explicitly empty context ports.
        const [siblings] = await sql.execute<RowDataPacket[]>(
          "SELECT id FROM whatsappConversationMessages WHERE conversationId=? AND id<>? FOR UPDATE", [owner.conversationId, rowId]);
        expect(siblings).toHaveLength(0);
        const [links] = await sql.execute<RowDataPacket[]>(
          "SELECT id FROM whatsappMessageDomainLinks WHERE messageId=? FOR UPDATE", [rowId]);
        expect(links).toHaveLength(0);
        const [claimRows] = await sql.execute<RowDataPacket[]>(
          "SELECT ownerToken, heartbeatAt FROM whatsappMessageProcessingClaims WHERE messageId=? FOR UPDATE", [rowId]);
        expect(claimRows).toHaveLength(1);
        expect(claimRows[0].ownerToken).toBe(actualToken);
        const heartbeatMs = time(claimRows[0].heartbeatAt);
        const assertLive = () => {
          const now = Date.now();
          if (!live() || retentionMs <= now || createdMs > now || time(conversationRows[0].lastActivityAt) > now ||
              heartbeatMs < now - 120_000 || heartbeatMs > Math.ceil(now / 1000) * 1000)
            throw Error("fixture native authority expired");
          // Native takeover uses strict lt(staleBefore). The upper bound
          // permits only the actual TIMESTAMP(0) whole-second precision.
        };
        assertLive();
        stored = await work(Date.now(), assertLive);
        assertLive();
        await sql.commit();
      } catch (error) { await sql.rollback(); throw error; }
      // Outside the rollback handler: losing authority after commit does
      // not undo the snapshot that has already been persisted.
      try { await ensureCurrentVerifiedSourceAllowed(grant); }
      catch (cause) { throw Error("fixture snapshot committed before authority was lost", { cause }); }
      return stored;
    };
    const readLocked = async (admitted: Admitted, owner: Owner, selection: Selection, id: string, rowId: number,
      context: Acquired["envelope"]["contextSources"], now: number, assertLive: () => void): Promise<Stored | null> => {
      const [rows] = await sql.execute<RowDataPacket[]>(
        "SELECT * FROM whatsappPendingOperations WHERE dedupeKey=? FOR UPDATE", [keyFor(admitted)]);
      assertLive();
      if (rows.length === 0) return null;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ userId: owner.userId, type: fixtureType, origin: fixtureOrigin,
        state: fixtureState, version: 1, consumedAt: null });
      const offered = typeof rows[0].target === "string" ? JSON.parse(rows[0].target) : rows[0].target;
      const { record, wrapper } = decode(offered, admitted, owner, selection, id, rowId, context, Math.max(now, Date.now()));
      expect(rows[0].expiresAt.getTime()).toBe(Date.parse(record.expiresAtUtc));
      return { id: Number(rows[0].id), ...wrapper, result: record.result };
    };
    const requireEmptySnapshot = async (...args: Parameters<typeof readLocked>) => {
      if (await readLocked(...args)) throw Error("fixture snapshot already exists");
    };
    const snapshotRows = async (owner: Owner) => (await sql.execute<RowDataPacket[]>(
      "SELECT id, type, state, origin, version, target, expiresAt FROM whatsappPendingOperations WHERE userId=?", [owner.userId]))[0];
    try {
      if (canonicalSnapshot) {
        if (!canonicalCodec || !governedLexicon) throw Error("canonical fixture modules unavailable");
        for (const table of ["user_food_lexicon_entries", "food_lexicon_entries", "food_source_read_grants", "whatsappPendingOperations"]) {
          const [tables] = await sql.execute<RowDataPacket[]>(
            "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?", [table]);
          expect(tables).toEqual([{ name: table }]);
        }
        const checkedWire = (row: RowDataPacket, owner: Owner, rowId: number) => {
          expect(row).toMatchObject({ userId: owner.userId, type: fixtureType, state: fixtureState,
            origin: fixtureOrigin, version: 1, consumedAt: null });
          const wire: CanonicalWire = typeof row.target === "string" ? JSON.parse(row.target) : row.target;
          const record = canonicalCodec.decodeR6HeldSnapshot(wire);
          expect(record.scope).toMatchObject({ ownerUserId: owner.userId, connectionId: owner.connectionId,
            conversationId: owner.conversationId, messageRowId: rowId });
          expect(record.held.envelope.revisions).toEqual(revisions);
          expect(row.expiresAt.getTime()).toBe(Date.parse(record.expiresAtUtc));
          return { wire, record };
        };
        if (plan && exchangeDir && r6ChildPhase) {
          const { owner, messageId, selection } = plan;
          const input = signed(owner, messageId);
          expect(input.rawBody.toString("base64")).toBe(plan.rawBodyBase64);
          expect(input.signature).toBe(plan.signature);
          const token = "r6-" + r6ChildPhase;
          const write = (value: object) => writeFileSync(join(exchangeDir, r6ChildPhase + ".json"),
            JSON.stringify({ pid: process.pid, ...value }), { flag: "wx", mode: 0o600 });
          if (r6ChildPhase === "canonical-capture") {
            let saved: Stored | null = null;
            const result = await run({ owner, input, token, selection,
              async captureCanonical(wire, acquired, evidence, admitted, actualToken, capture) {
                expect([evidence.loads, evidence.dispatches, evidence.admissions]).toEqual([1, 1, 1]);
                assertPrepared(acquired, evidence, owner, selection, messageId);
                const record = canonicalCodec.decodeR6HeldSnapshot(wire);
                expect(record.held.clarificationProposal.scalarProof.lexicalAtUtc).toBe(admitted.now.toISOString());
                expect(record.held.envelope.revisions.lexicon).toBe(plan.lexicalRevision);
                const rowId = await assertInbound(owner, messageId);
                const dedupe = keyFor(admitted);
                saved = await transactSnapshot(admitted, owner, selection, messageId, rowId, actualToken,
                  capture(), async (_now, assertLive) => {
                    const [before] = await sql.execute<RowDataPacket[]>(
                      "SELECT id FROM whatsappPendingOperations WHERE dedupeKey=? FOR UPDATE", [dedupe]);
                    expect(before).toHaveLength(0);
                    assertLive();
                    const [inserted] = await sql.execute<ResultSetHeader>(
                      "INSERT INTO whatsappPendingOperations (userId,type,target,dedupeKey,origin,state,version,expiresAt) VALUES (?,?,?,?,?,?,?,?)",
                      [owner.userId, fixtureType, JSON.stringify(wire), dedupe, fixtureOrigin, fixtureState, 1, new Date(record.expiresAtUtc)]);
                    expect(inserted.affectedRows).toBe(1);
                    const [rows] = await sql.execute<RowDataPacket[]>(
                      "SELECT * FROM whatsappPendingOperations WHERE dedupeKey=? FOR UPDATE", [dedupe]);
                    expect(rows).toHaveLength(1);
                    expect(rows[0].id).toBe(inserted.insertId);
                    const checked = checkedWire(rows[0], owner, rowId);
                    expect(checked.wire).toEqual(wire);
                    expect(checked.record).toEqual(record);
                    assertLive();
                    return { id: inserted.insertId, bytes: wire.bytes, digest: wire.sha256, result: acquired };
                  });
              },
            });
            expect(result.outcome.status).toBe("diagnostic");
            expect([result.loads, result.dispatches, result.acquisitionCalls, result.admissions, result.recordReads]).toEqual([1, 1, 1, 1, 0]);
            const stored = saved as Stored | null;
            if (!stored) throw Error("canonical capture never committed");
            const rowId = await assertInbound(owner, messageId);
            expect(await readClaim(rowId)).toHaveLength(0);
            await assertNoEffects(owner, rowId, stored.id);
            write({ rowId, snapshotId: stored.id, wire: { bytes: stored.bytes, sha256: stored.digest } });
            return;
          }
          const rowId = await assertInbound(owner, messageId);
          const result = await run({ owner, input, token, selection,
            async readCanonical(scope, actualToken, captured) {
              // The native composer invokes this pre-bound read-only port only
              // after genuine source/claim/lexical authority. No public JSON.
              expect(actualToken).toBe(token);
              expect(await readClaim(rowId)).toEqual([{ messageId: rowId, ownerToken: token }]);
              expect(captured.record.message.id).toBe(rowId);
              expect(captured.connection.id).toBe(owner.connectionId);
              expect(scope.ownerUserId).toBe(owner.userId);
              const dedupe = "ci:r6:" + sha(JSON.stringify([scope.ownerUserId, scope.operationKey]));
              const [rows] = await sql.execute<RowDataPacket[]>(
                "SELECT * FROM whatsappPendingOperations WHERE dedupeKey=? AND userId=? AND type=? AND origin=? AND state=? AND version=1",
                [dedupe, scope.ownerUserId, fixtureType, fixtureOrigin, fixtureState]);
              expect(rows).toHaveLength(1);
              const { wire, record } = checkedWire(rows[0], owner, rowId);
              expect(record.held.envelope.idempotencyKey).toBe(scope.operationKey);
              expect(record.held.envelope.traceId).toBe(scope.traceId);
              return wire;
            },
          });
          const rows = await snapshotRows(owner);
          expect(rows).toHaveLength(1);
          expect(await readClaim(rowId)).toHaveLength(0);
          await assertNoEffects(owner, rowId, Number(rows[0].id));
          // admissions counts entry into the acquisition callback, not native
          // signed admission. The fresh governed load occurs after admission.
          expect([result.loads, result.dispatches, result.acquisitionCalls, result.admissions]).toEqual([1, 0, 0, 0]);
          if (r6ChildPhase === "canonical-revoked") {
            expect(result.outcome).toEqual({ status: "blocked", reason: "claim_unavailable" });
            expect(result.lexicalError).toBe("stale-governed-lexicon-revision");
            expect(result.recordReads).toBe(0);
            expect(result.resumed).toBeNull();
            write({ rowId, snapshotId: Number(rows[0].id), status: "blocked", lexicalError: result.lexicalError,
              loads: result.loads, recordReads: result.recordReads });
          } else {
            expect(r6ChildPhase).toBe("canonical-resume");
            expect(result.outcome.status).toBe("diagnostic");
            expect(result.lexicalError).toBeNull();
            expect(result.recordReads).toBe(1);
            if (!result.resumed) throw Error("canonical resume never returned");
            // Serialize the actual recovered object; do not call acquisition,
            // codec encode or the lexical producer to reconstruct its facts.
            const bytes = JSON.stringify(result.resumed);
            const wire = { bytes, sha256: sha(bytes) };
            write({ rowId, snapshotId: Number(rows[0].id), wire, loads: result.loads, recordReads: result.recordReads });
          }
          return;
        }
        if (r6ChildPhase !== undefined) throw Error("missing canonical child plan");
        const require = createRequire(import.meta.url);
        const runner = join(dirname(require.resolve("vitest/package.json")), "vitest.mjs");
        // Deliberately separate owners/records for the positive and revocation
        // contrast. Each capture and resume starts a fresh process. No repeat
        // of the already-proven C1d hard-kill/transaction-loss case.
        for (const revoke of [false, true]) {
          const fixture = await seed();
          const owner: Owner = { userId: fixture.userId, phoneNumber: fixture.phoneNumber, messageId: fixture.messageId,
            connectionId: fixture.connectionId, conversationId: fixture.conversationId };
          const messageId = owner.messageId + ".r6-canonical";
          const input = signed(owner, messageId);
          const selection = select(owner);
          selection.expiresAtUtc = new Date(Math.floor(Date.parse(selection.expiresAtUtc) / 1000) * 1000).toISOString();
          const confirmedAt = new Date(occurredAtMs - 1000);
          const lexicalRows: number[] = [];
          for (const term of ["Nabo", "Pera"]) {
            const key = "r6-canonical:" + owner.userId + ":" + term;
            // Synthetic private variant references only. Legacy NOT NULL
            // nutritional placeholders are never consulted or claimed.
            const [food] = await sql.execute<ResultSetHeader>(
              "INSERT INTO foods (owner_user_id,name,scope,canonical_name,canonical_key,normalized_name,status,calories_kcal_per_100g,protein_grams_per_100g,carbs_grams_per_100g,fat_grams_per_100g) VALUES (?,?,?,?,?,?,?,0,0,0,0)",
              [owner.userId, term, "user", term, key, term.toLowerCase(), "active"]);
            expect(food.affectedRows).toBe(1);
            const refs: { ownerUserId: number; foodId: number; variantId?: number } = { ownerUserId: owner.userId, foodId: food.insertId };
            canonicalFoods.push(refs);
            const [variant] = await sql.execute<ResultSetHeader>(
              "INSERT INTO food_variants (food_id,variant_type,display_name,normalized_name,identity_key,status,governance_status,revision) VALUES (?,?,?,?,?,?,?,1)",
              [refs.foodId, "custom", term, term.toLowerCase(), key, "active", "provisional"]);
            expect(variant.affectedRows).toBe(1);
            refs.variantId = variant.insertId;
            const [inserted] = await sql.execute<ResultSetHeader>(
              "INSERT INTO user_food_lexicon_entries (user_id,term,normalized_term,kind,target_type,target_ref,locale,source,confidence,status,current_slot,confirmed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
              [owner.userId, term, term.toLowerCase(), "alias_surface", "food_variant", String(refs.variantId),
                "pt-BR", "user_confirmed", 1, "active", 1, confirmedAt]);
            expect(inserted.affectedRows).toBe(1);
            lexicalRows.push(inserted.insertId);
            canonicalLexiconIds.push({ ownerUserId: owner.userId, id: inserted.insertId });
          }
          const pinned = await governedLexicon.readGovernedLinguisticLexicon({
            ownerUserId: owner.userId, locale: "pt-BR", now: new Date(),
          });
          expect(pinned.entries.filter(row => row.userId === owner.userId).map(row => row.id).sort((a,b) => a-b))
            .toEqual([...lexicalRows].sort((a,b) => a-b));
          revisions.lexicon = pinned.revision;
          const exchange = mkdtempSync(join(tmpdir(), "food-v2-wa-r6-canonical-"));
          try {
            writeFileSync(join(exchange, "plan.json"), JSON.stringify({ owner, occurredAtMs, messageId, selection,
              lexicalRevision: pinned.revision, rawBodyBase64: input.rawBody.toString("base64"), signature: input.signature }),
              { flag: "wx", mode: 0o600 });
            const child = (phase: "canonical-capture" | "canonical-resume" | "canonical-revoked") => {
              const attempt = spawnSync(process.execPath, [runner, "run", fileURLToPath(import.meta.url),
                "--testNamePattern", r6CanonicalTitle, "--pool=threads", "--maxWorkers=1", "--minWorkers=1"], {
                env: { PATH: dirname(process.execPath) + ":/usr/bin:/bin", NODE_ENV: "test",
                  DATABASE_URL: r6DisposableDatabase, WHATSAPP_RESTART_TIDB_REGRESSION: "1",
                  WHATSAPP_CONTEXT_READ_MODE: "persistent", WHATSAPP_CONTEXT_ROLLOUT_PERCENT: "100",
                  FOOD_V2_WA_R6_FIXTURE_CHILD: phase, FOOD_V2_WA_R6_FIXTURE_DIRECTORY: exchange },
                encoding: "utf8", timeout: 30_000, killSignal: "SIGKILL", maxBuffer: 256 * 1024,
              });
              if (attempt.error) throw attempt.error;
              expect(attempt.signal).toBeNull();
              expect(attempt.status, attempt.stderr || attempt.stdout).toBe(0);
              const witness = JSON.parse(readFileSync(join(exchange, phase + ".json"), "utf8"));
              expect(witness.pid).toBe(attempt.pid);
              expect(witness.pid).not.toBe(process.pid);
              return witness;
            };
            const committed = child("canonical-capture");
            const rowId = await assertInbound(owner, messageId);
            const before = await snapshotRows(owner);
            expect(before).toHaveLength(1);
            expect(before[0]).toMatchObject({ id: committed.snapshotId, type: fixtureType,
              state: fixtureState, origin: fixtureOrigin, version: 1 });
            expect(committed.rowId).toBe(rowId);
            const wire = typeof before[0].target === "string" ? JSON.parse(before[0].target) : before[0].target;
            expect(wire).toEqual(committed.wire);
            const original = canonicalCodec.decodeR6HeldSnapshot(wire);
            expect(original.held.clarificationProposal.scalarProof.lexiconSnapshotDigest).toBe(sha(JSON.stringify(pinned.entries)));
            expect(original.held.envelope.revisions.lexicon).toBe(pinned.revision);
            if (revoke) {
              await sql.beginTransaction();
              try {
                const [changed] = await sql.execute<ResultSetHeader>(
                  "UPDATE user_food_lexicon_entries SET status='revoked', current_slot=NULL, revoked_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=? AND status='active' AND current_slot=1 AND confirmed_at<=CURRENT_TIMESTAMP",
                  [lexicalRows[1], owner.userId]);
                expect(changed.affectedRows).toBe(1);
                await sql.commit();
              } catch (error) { await sql.rollback(); throw error; }
              const [revokedRows] = await sql.execute<RowDataPacket[]>(
                "SELECT status,current_slot,confirmed_at,revoked_at FROM user_food_lexicon_entries WHERE id=? AND user_id=?",
                [lexicalRows[1], owner.userId]);
              expect(revokedRows).toHaveLength(1);
              expect(revokedRows[0]).toMatchObject({ status: "revoked", current_slot: null, revoked_at: expect.any(Date) });
              expect(revokedRows[0].revoked_at.getTime()).toBeGreaterThanOrEqual(revokedRows[0].confirmed_at.getTime());
            }
            const recovered = child(revoke ? "canonical-revoked" : "canonical-resume");
            expect(new Set([process.pid, committed.pid, recovered.pid]).size).toBe(3);
            expect(recovered).toMatchObject({ rowId, snapshotId: committed.snapshotId, loads: 1,
              recordReads: revoke ? 0 : 1, ...(revoke ? { status: "blocked", lexicalError: "stale-governed-lexicon-revision" } : { wire }) });
            expect(await snapshotRows(owner)).toEqual(before);
            expect(await readClaim(rowId)).toHaveLength(0);
            await assertNoEffects(owner, rowId, committed.snapshotId);
          } finally { rmSync(exchange, { recursive: true, force: true }); }
        }
        return;
      }
      if (durableSnapshot && plan && exchangeDir && r6ChildPhase) {
        const owner = plan.owner, input = signed(owner, plan.messageId);
        expect(input.rawBody.toString("base64")).toBe(plan.rawBodyBase64);
        expect(input.signature).toBe(plan.signature);
        const token = "r6-" + r6ChildPhase;
        const write = (value: object) => writeFileSync(join(exchangeDir, r6ChildPhase + ".json"),
          JSON.stringify({ pid: process.pid, ...value }), { flag: "wx", mode: 0o600 });
        const terminate = () => { process.kill(process.pid, "SIGKILL"); throw Error("fixture process survived SIGKILL"); };
        if (r6ChildPhase !== "snapshot-read") {
          await run({ owner, input, token, selection: plan.selection,
            async afterExecution(acquired, evidence, admitted, actualToken, capture) {
              expect([evidence.loads, evidence.dispatches, evidence.admissions]).toEqual([1, 1, 1]);
              assertPrepared(acquired, evidence, owner, plan.selection, plan.messageId);
              if (!("clarificationProposal" in acquired) || !acquired.clarificationProposal) throw Error("fixture proposal missing");
              expect(acquired.clarificationProposal.scalarProof.lexicalAtUtc).toBe(admitted.now.toISOString());
              const rowId = await assertInbound(owner, plan.messageId);
              const record: Snapshot = { contract: fixtureType, materialVersion: 6, ownerUserId: owner.userId,
                connectionId: owner.connectionId, conversationId: owner.conversationId, messageId: rowId,
                selection: plan.selection, expiresAtUtc: new Date(Math.floor(Date.parse(plan.selection.expiresAtUtc) / 1000) * 1000).toISOString(),
                originalDigest: evidence.admittedDigest!, entries: evidence.entries, result: acquired };
              const bytes = JSON.stringify(record), digest = sha(bytes);
              decode({ bytes, digest }, admitted, owner, plan.selection, plan.messageId,
                rowId, acquired.envelope.contextSources, Date.now());
              const stored = await transactSnapshot(admitted, owner, plan.selection, plan.messageId, rowId, actualToken, capture(), async (now, assertLive) => {
                await requireEmptySnapshot(admitted, owner, plan.selection, plan.messageId, rowId, acquired.envelope.contextSources, now, assertLive);
                assertLive();
                const [inserted] = await sql.execute<ResultSetHeader>(
                  "INSERT INTO whatsappPendingOperations (userId,type,target,dedupeKey,origin,state,version,expiresAt) VALUES (?,?,?,?,?,?,?,?)",
                  [owner.userId, fixtureType, JSON.stringify({ bytes, digest }), keyFor(admitted), fixtureOrigin,
                    fixtureState, 1, new Date(record.expiresAtUtc)]);
                expect(inserted.affectedRows).toBe(1);
                const checked = await readLocked(admitted, owner, plan.selection, plan.messageId, rowId, acquired.envelope.contextSources, now, assertLive);
                if (!checked) throw Error("fixture snapshot missing after insert");
                expect(checked).toEqual({ id: inserted.insertId, bytes, digest, result: acquired });
                if (r6ChildPhase === "snapshot-stage") { write({ rowId, snapshotId: checked.id, digest }); terminate(); }
                return checked;
              });
              await assertNoEffects(owner, rowId, stored.id);
              // Commit completed while the exact native claim was owned;
              // the lifecycle has not yet released it.
              write({ rowId, snapshotId: stored.id, bytes: stored.bytes, digest: stored.digest });
              terminate();
            },
          });
          throw Error("snapshot write fixture returned instead of exiting");
        }
        let recovered: Stored | null = null, released: Admitted | null = null, previousToken: string | null = null;
        let previousCapture: CapturedScope | null = null;
        const result = await run({ owner, input, token, selection: plan.selection,
          async readSnapshot(admitted, actualToken, capture) {
            const scope = scopeFor(admitted);
            const original = await admitted.sourceReader.readOriginalTurn({ ...scope, admissionAtUtc: admitted.now.toISOString() });
            expect(original).toEqual({ original: admitted.original, sha256: digestOriginalMaterialTurn(admitted.original) });
            const { readMaterialContext } = await import("./modules/foodIntelligenceV2/materialAcquisitionContext");
            const context = await readMaterialContext(admitted.contextReader, scope, admitted.now, new Date(admitted.original.occurredAtUtc));
            expect(context.guidance).toEqual([]);
            const rowId = await assertInbound(owner, plan.messageId);
            const captured = capture();
            const stored = await transactSnapshot(admitted, owner, plan.selection, plan.messageId, rowId, actualToken, captured, async (now, assertLive) => {
              const read = await readLocked(admitted, owner, plan.selection, plan.messageId, rowId, context.contextSources, now, assertLive);
              if (!read) throw Error("durable fixture snapshot unavailable");
              await expect(requireEmptySnapshot(admitted, owner, plan.selection, plan.messageId, rowId,
                context.contextSources, now, assertLive)).rejects.toThrow("fixture snapshot already exists");
              // The existing row prevents a second insertion. No mutation
              // or compare-and-overwrite path exists in this fixture.
              const conflicting = JSON.parse(read.bytes) as Snapshot;
              conflicting.originalDigest = "0".repeat(64);
              const changed = JSON.stringify(conflicting);
              expect(changed).not.toBe(read.bytes);
              expect(() => decode({ bytes: changed, digest: sha(changed) }, admitted, owner, plan.selection,
                plan.messageId, rowId, context.contextSources, now)).toThrow();
              return read;
            });
            recovered = stored; released = admitted; previousToken = actualToken; previousCapture = captured;
            const check = (offered: unknown, selected = plan.selection, when = Date.now()) =>
              decode(offered, admitted, owner, selected, plan.messageId, rowId, context.contextSources, when);
            expect(() => check({ bytes: stored.bytes, digest: "0".repeat(64) })).toThrow();
            for (const mutate of [(v: Snapshot) => { v.materialVersion = 5 as unknown as 6; },
              (v: Snapshot) => { v.ownerUserId++; }, (v: Snapshot) => { v.connectionId++; },
              (v: Snapshot) => { v.originalDigest = "0".repeat(64); }]) {
              const value: Snapshot = JSON.parse(stored.bytes); mutate(value);
              const changed = JSON.stringify(value);
              expect(() => check({ bytes: changed, digest: sha(changed) })).toThrow();
            }
            expect(() => check({ bytes: stored.bytes, digest: stored.digest }, plan.selection,
              Date.parse(plan.selection.expiresAtUtc))).toThrow();
            return stored.result;
          },
        });
        expect(result.outcome.status).toBe("diagnostic");
        expect([result.loads, result.dispatches, result.acquisitionCalls, result.admissions]).toEqual([0, 0, 0, 1]);
        const stored = recovered as Stored | null;
        const staleReader = released as Admitted | null;
        const staleToken = previousToken as string | null;
        const staleCapture = previousCapture as CapturedScope | null;
        if (!stored || !staleReader || !staleToken || !staleCapture) throw Error("fixture recovery did not read");
        const rowId = await assertInbound(owner, plan.messageId);
        expect(await readClaim(rowId)).toHaveLength(0);
        await expect(transactSnapshot(staleReader, owner, plan.selection, plan.messageId, rowId, staleToken, staleCapture,
          async () => { throw Error("released reader reached transaction"); })).rejects.toThrow("fixture native authority unavailable");
        await assertNoEffects(owner, rowId, stored.id);
        write({ rowId, snapshotId: stored.id, bytes: stored.bytes, digest: stored.digest });
        return;
      }
      if (processRecovery && plan && exchangeDir && r6ChildPhase) {
        const owner = plan.owner;
        const request = signed(owner, plan.messageId);
        expect(request.rawBody.toString("base64")).toBe(plan.rawBodyBase64);
        expect(request.signature).toBe(plan.signature);
        const token = "r6-process-" + r6ChildPhase;
        const writeWitness = (value: object) => writeFileSync(join(exchangeDir, r6ChildPhase + ".json"),
          JSON.stringify({ pid: process.pid, ...value }), { flag: "wx", mode: 0o600 });
        if (r6ChildPhase === "crash") {
          const unexpected = await run({ owner, input: request, selection: plan.selection, token,
            async afterExecution(acquired, evidence) {
              expect([evidence.loads, evidence.dispatches, evidence.admissions]).toEqual([1, 1, 1]);
              const identity = assertPrepared(acquired, evidence, owner, plan.selection, plan.messageId);
              const rowId = await assertInbound(owner, plan.messageId);
              expect(await readClaim(rowId)).toEqual([{ messageId: rowId, ownerToken: token }]);
              await assertNoEffects(owner, rowId);
              writeWitness({ identity, rowId, originalDigest: evidence.admittedDigest });
              // The canonical acquisition has completed, but consume has not
              // returned and the real lifecycle has not released the claim.
              process.kill(process.pid, "SIGKILL");
              throw Error("isolated process survived termination");
            },
          });
          throw Error("R6 crash fixture returned: " + unexpected.outcome.status);
        }
        const repeated = await run({ owner, input: request, selection: plan.selection, token,
          async beforeExecution() {
            const rowId = await assertInbound(owner, plan.messageId);
            expect(await readClaim(rowId)).toEqual([{ messageId: rowId, ownerToken: token }]);
          },
        });
        const rowId = await assertInbound(owner, plan.messageId);
        if (r6ChildPhase === "busy") {
          assertBlocked(repeated, "claim_inflight");
          expect(repeated.admissions).toBe(0);
          expect(await readClaim(rowId)).toEqual([{ messageId: rowId, ownerToken: "r6-process-crash" }]);
          await assertNoEffects(owner, rowId);
          writeWitness({ rowId, status: "claim_inflight" });
        } else {
          const identity = assertHeld(repeated, owner, plan.selection, plan.messageId);
          expect(await readClaim(rowId)).toHaveLength(0);
          await assertNoEffects(owner, rowId);
          writeWitness({ rowId, identity, originalDigest: repeated.admittedDigest });
        }
        return;
      }
      if (processRecovery) {
        const fixture = await seed();
        const owner: Owner = { userId: fixture.userId, phoneNumber: fixture.phoneNumber, messageId: fixture.messageId,
          connectionId: fixture.connectionId, conversationId: fixture.conversationId };
        const messageId = owner.messageId + (durableSnapshot ? ".r6-snapshot" : ".r6-process");
        const request = signed(owner, messageId);
        const selection = select(owner);
        const exchange = mkdtempSync(join(tmpdir(), "food-v2-wa-r6-process-"));
        try {
          writeFileSync(join(exchange, "plan.json"), JSON.stringify({
            owner, occurredAtMs, messageId, selection, rawBodyBase64: request.rawBody.toString("base64"), signature: request.signature,
          }), { flag: "wx", mode: 0o600 });
          const require = createRequire(import.meta.url);
          const runner = join(dirname(require.resolve("vitest/package.json")), "vitest.mjs");
          const child = (phase: "crash" | "busy" | "recover" | "snapshot-stage" | "snapshot-commit" | "snapshot-read") => {
            const attempt = spawnSync(process.execPath, [runner, "run", fileURLToPath(import.meta.url),
              "--testNamePattern", durableSnapshot ? r6SnapshotTitle : r6ProcessTitle, "--pool=threads", "--maxWorkers=1", "--minWorkers=1"], {
              env: {
                PATH: dirname(process.execPath) + ":/usr/bin:/bin", NODE_ENV: "test",
                DATABASE_URL: r6DisposableDatabase, WHATSAPP_RESTART_TIDB_REGRESSION: "1",
                WHATSAPP_CONTEXT_READ_MODE: "persistent", WHATSAPP_CONTEXT_ROLLOUT_PERCENT: "100",
                FOOD_V2_WA_R6_FIXTURE_CHILD: phase, FOOD_V2_WA_R6_FIXTURE_DIRECTORY: exchange,
              },
              encoding: "utf8", timeout: 30_000, killSignal: "SIGKILL", maxBuffer: 256 * 1024,
            });
            if (attempt.error) throw attempt.error;
            if (phase === "crash" || phase === "snapshot-stage" || phase === "snapshot-commit") {
              expect(attempt.signal, attempt.stderr || attempt.stdout).toBe("SIGKILL");
              expect(attempt.status).toBeNull();
            } else {
              expect(attempt.signal).toBeNull();
              expect(attempt.status, attempt.stderr || attempt.stdout).toBe(0);
            }
            const witness = JSON.parse(readFileSync(join(exchange, phase + ".json"), "utf8"));
            expect(witness.pid).toBe(attempt.pid);
            expect(witness.pid).not.toBe(process.pid);
            return witness;
          };
          if (durableSnapshot) {
            const stage = child("snapshot-stage");
            const rowId = await assertInbound(owner, messageId);
            expect(stage.rowId).toBe(rowId);
            expect(await snapshotRows(owner)).toHaveLength(0);
            const age = async (token: string) => {
              expect(await readClaim(rowId)).toEqual([{ messageId: rowId, ownerToken: token }]);
              const [aged] = await sql.execute<ResultSetHeader>(
                "UPDATE whatsappMessageProcessingClaims SET heartbeatAt=? WHERE messageId=? AND ownerToken=?",
                [new Date(Date.now() - 180_000), rowId, token]);
              expect(aged.affectedRows).toBe(1);
            };
            await age("r6-snapshot-stage");
            const committed = child("snapshot-commit");
            expect(committed.rowId).toBe(rowId);
            const before = await snapshotRows(owner);
            expect(before).toHaveLength(1);
            expect(before[0]).toMatchObject({ id: committed.snapshotId, type: fixtureType, state: fixtureState, origin: fixtureOrigin, version: 1 });
            await age("r6-snapshot-commit");
            const recovered = child("snapshot-read");
            expect(recovered).toMatchObject({ rowId, snapshotId: committed.snapshotId,
              bytes: committed.bytes, digest: committed.digest });
            expect(new Set([process.pid, stage.pid, committed.pid, recovered.pid]).size).toBe(4);
            expect(await snapshotRows(owner)).toEqual(before);
            expect(await readClaim(rowId)).toHaveLength(0);
            await assertNoEffects(owner, rowId, committed.snapshotId);
            const deniedRead = async () => { throw Error("rejected native source reached snapshot reader"); };
            const foreign = await seed();
            const wrong = await run({ owner, input: request, token: "r6-snapshot-other",
              selection: { ...selection, ownerUserId: foreign.userId,
                schedule: { ...selection.schedule, ownerUserId: foreign.userId } }, readSnapshot: deniedRead });
            assertBlocked(wrong, "turn_conflict");
            expect(wrong.admissions).toBe(0);
            const [foreignMessages] = await sql.execute<RowDataPacket[]>("SELECT id FROM whatsappConversationMessages WHERE userId=?", [foreign.userId]);
            expect(foreignMessages).toHaveLength(0);
            expect(await snapshotRows(foreign)).toHaveLength(0);
            const expired = await run({ owner, input: request, token: "r6-snapshot-expired",
              selection: { ...selection, expiresAtUtc: new Date(Date.now() - 1).toISOString() }, readSnapshot: deniedRead });
            assertBlocked(expired, "turn_conflict");
            expect(expired.admissions).toBe(0);
            const [disabled] = await sql.execute<ResultSetHeader>("UPDATE whatsappConnections SET status='disabled' WHERE id=? AND userId=?",
              [owner.connectionId, owner.userId]);
            expect(disabled.affectedRows).toBe(1);
            const revoked = await run({ owner, input: request, token: "r6-snapshot-revoked",
              selection, readSnapshot: deniedRead });
            assertBlocked(revoked, "connection_unavailable");
            expect(revoked.admissions).toBe(0);
            expect(await snapshotRows(owner)).toEqual(before);
            expect(await readClaim(rowId)).toHaveLength(0);
            await assertNoEffects(owner, rowId, committed.snapshotId);
            return;
          }
          const first = child("crash");
          const rowId = await assertInbound(owner, messageId);
          expect(first.rowId).toBe(rowId);
          expect(await readClaim(rowId)).toEqual([{ messageId: rowId, ownerToken: "r6-process-crash" }]);
          await assertNoEffects(owner, rowId);
          const busy = child("busy");
          expect(busy).toMatchObject({ rowId, status: "claim_inflight" });
          expect(await readClaim(rowId)).toEqual([{ messageId: rowId, ownerToken: "r6-process-crash" }]);
          // Change only the exact orphan's fixture heartbeat; the next child
          // must acquire the real persistent claim, not a test-owned grant.
          const [aged] = await sql.execute<ResultSetHeader>(
            "UPDATE whatsappMessageProcessingClaims SET heartbeatAt=? WHERE messageId=? AND ownerToken=?",
            [new Date(Date.now() - 180_000), rowId, "r6-process-crash"]);
          expect(aged.affectedRows).toBe(1);
          const recovered = child("recover");
          expect(new Set([process.pid, first.pid, busy.pid, recovered.pid]).size).toBe(4);
          expect(recovered).toMatchObject({ rowId, identity: first.identity, originalDigest: first.originalDigest });
          expect(first.originalDigest).toMatch(/^[a-f0-9]{64}$/u);
          expect(await assertInbound(owner, messageId)).toBe(rowId);
          expect(await readClaim(rowId)).toHaveLength(0);
          await assertNoEffects(owner, rowId);
          // No immutable proposal, lexical admission instant or provider
          // receipt is persisted here. Only the signed original, stable
          // operation identity, held semantics and orphan recovery are proven.
        } finally { rmSync(exchange, { recursive: true, force: true }); }
        return;
      }
      const owner = await seed(), foreign = await seed();
      const positiveId = owner.messageId + ".r6-positive";
      const positive = signed(owner, positiveId), selection = select(owner);
      const first = await run({ owner, input: positive, token: "r6-first", selection, replayFactory: true,
        async beforeExecution(admitted) {
          expect(admitted.authenticatedOwnerUserId).toBe(owner.userId);
          const row = await assertInbound(owner, positiveId);
          expect(await readClaim(row)).toEqual([{ messageId: row, ownerToken: "r6-first" }]);
        },
      });
      const firstIdentity = assertHeld(first, owner, selection, positiveId);
      expect(first.replay).toEqual({ status: "blocked", reason: "claim_unavailable" });
      const positiveRow = await assertInbound(owner, positiveId);
      expect(await readClaim(positiveRow)).toHaveLength(0);

      // The diagnostic may be regenerated by a fresh explicit synthetic
      // selection under a new lease, but no original question or proposal
      // is durably persisted. Only the signed source/key must remain stable.
      const repeatedSelection = select(owner);
      const repeated = await run({ owner, input: positive, token: "r6-repeated", selection: repeatedSelection });
      expect(assertHeld(repeated, owner, repeatedSelection, positiveId)).toEqual(firstIdentity);
      expect(await assertInbound(owner, positiveId)).toBe(positiveRow);
      expect(await readClaim(positiveRow)).toHaveLength(0);

      // Fail before constructing a source row or reaching the consumer
      // when the signed event or independently selected owner/source differs.
      const invalidId = owner.messageId + ".r6-invalid";
      const invalid = signed(owner, invalidId);
      const badSignature = await run({ owner, input: { ...invalid, signature: "sha256=" + "0".repeat(64) }, token: "r6-bad-hmac" });
      assertBlocked(badSignature, "invalid_ingress");
      const expiredSelection = select(owner);
      expiredSelection.expiresAtUtc = new Date(Date.now() - 1).toISOString();
      const beforeClaimNegatives = [
        { token: "r6-expired", selection: expiredSelection },
        { token: "r6-wrong-source", selection: select(owner, "unrelated") },
        { token: "r6-foreign-owner", selection: select(foreign) },
        { token: "r6-foreign-connection", selectedOrigin: { ...origin(owner, invalidId), connectionId: foreign.connectionId } },
      ];
      for (const negative of beforeClaimNegatives) {
        const rejected = await run({ owner, input: invalid, ...negative });
        assertBlocked(rejected, "turn_conflict");
        expect(rejected.admissions).toBe(0);
        expect(await readMessage(invalidId)).toHaveLength(0);
      }
      const conversationId = owner.messageId + ".r6-foreign-conversation";
      const wrongConversation = await run({ owner, input: signed(owner, conversationId), token: "r6-foreign-conversation",
        selectedOrigin: { ...origin(owner, conversationId), conversationId: foreign.conversationId } });
      assertBlocked(wrongConversation, "turn_conflict");
      expect(wrongConversation.admissions).toBe(0);
      const rejectedRow = await assertInbound(owner, conversationId);
      expect(await readClaim(rejectedRow)).toHaveLength(0);

      // An actual stale database lease must be taken over by a separately
      // constructed lifecycle instance. A still-live competing lease is
      // denied, and the suspended predecessor cannot dispatch after takeover.
      const takeoverId = owner.messageId + ".r6-takeover", takeoverInput = signed(owner, takeoverId);
      let ready!: () => void, proceed!: () => void;
      const claimed = new Promise<void>(resolve => { ready = resolve; });
      const held = new Promise<void>(resolve => { proceed = resolve; });
      const older = run({ owner, input: takeoverInput, token: "r6-old",
        async beforeExecution() { ready(); await held; } });
      let takeoverRow = 0;
      try {
        await Promise.race([claimed, older.then(() => { throw Error("synthetic native claim not acquired"); })]);
        takeoverRow = await assertInbound(owner, takeoverId);
        expect(await readClaim(takeoverRow)).toEqual([{ messageId: takeoverRow, ownerToken: "r6-old" }]);
        const busy = await run({ owner, input: takeoverInput, token: "r6-busy" });
        assertBlocked(busy, "claim_inflight");
        expect(busy.admissions).toBe(0);
        expect(await readClaim(takeoverRow)).toEqual([{ messageId: takeoverRow, ownerToken: "r6-old" }]);
        await sql.execute("UPDATE whatsappMessageProcessingClaims SET heartbeatAt=? WHERE messageId=?",
          [new Date(Date.now() - 60_000), takeoverRow]);
        const recoveredSelection = select(owner);
        const recovered = await run({ owner, input: takeoverInput, token: "r6-recovered", selection: recoveredSelection,
          async beforeExecution() {
            expect(await readClaim(takeoverRow)).toEqual([{ messageId: takeoverRow, ownerToken: "r6-recovered" }]);
          },
        });
        assertHeld(recovered, owner, recoveredSelection, takeoverId);
      } finally { proceed(); await older; }
      const lost = await older;
      assertBlocked(lost);
      expect(lost.admissions).toBe(1);
      expect(await assertInbound(owner, takeoverId)).toBe(takeoverRow);
      expect(await readClaim(takeoverRow)).toHaveLength(0);

      // Expire only this synthetic persisted row. A fresh valid selection
      // does not make its retained original eligible again.
      await sql.execute("UPDATE whatsappConversationMessages SET retentionExpiresAt=? WHERE id=?",
        [new Date(Date.now() - 1000), positiveRow]);
      const expiredOriginal = await run({ owner, input: positive, token: "r6-expired-original" });
      assertBlocked(expiredOriginal);
      expect(expiredOriginal.admissions).toBe(0);
      expect(await assertInbound(owner, positiveId)).toBe(positiveRow);
      expect(await readClaim(positiveRow)).toHaveLength(0);

      const [allInbound] = await sql.execute<RowDataPacket[]>(
        "SELECT id FROM whatsappConversationMessages WHERE userId=? AND direction='inbound' ORDER BY id", [owner.userId]);
      expect(allInbound.map(row => Number(row.id)).sort((a, b) => a - b))
        .toEqual([positiveRow, rejectedRow, takeoverRow].sort((a, b) => a - b));
      const [foreignInbound] = await sql.execute<RowDataPacket[]>(
        "SELECT id FROM whatsappConversationMessages WHERE userId=?", [foreign.userId]);
      expect(foreignInbound).toHaveLength(0);
      const [outbound] = await sql.execute<RowDataPacket[]>(
        "SELECT id FROM whatsappConversationMessages WHERE userId=? AND direction='outbound'", [owner.userId]);
      const [domainLinks] = await sql.execute<RowDataPacket[]>(
        "SELECT id FROM whatsappMessageDomainLinks WHERE messageId IN (?,?,?)", [positiveRow, rejectedRow, takeoverRow]);
      const [meals] = await sql.execute<RowDataPacket[]>("SELECT id FROM meals WHERE userId IN (?,?)", [owner.userId, foreign.userId]);
      const [pending] = await sql.execute<RowDataPacket[]>("SELECT id FROM whatsappPendingOperations WHERE userId IN (?,?)",
        [owner.userId, foreign.userId]);
      expect(outbound).toHaveLength(0);
      expect(domainLinks).toHaveLength(0);
      expect(meals).toHaveLength(0);
      expect(pending).toHaveLength(0);
      expect(networkCalls).toBe(0);
      expect(knowledgeReads).toBe(0);
      expect(knowledgeWrites).toBe(0);
      expect(controls.processMealInput.mock.calls.length).toBe(legacyBefore);
    } finally {
      fetchGuard.mockRestore();
      try {
        for (const row of canonicalLexiconIds)
          await sql.execute("DELETE FROM user_food_lexicon_entries WHERE id=? AND user_id=?", [row.id, row.ownerUserId]);
        for (const food of canonicalFoods) {
          if (food.variantId !== undefined)
            await sql.execute("DELETE FROM food_variants WHERE id=? AND food_id=?", [food.variantId, food.foodId]);
          await sql.execute("DELETE FROM foods WHERE id=? AND owner_user_id=?", [food.foodId, food.ownerUserId]);
        }
        for (const userId of userIds) await sql.execute("DELETE FROM users WHERE id=?", [userId]);
      } finally { await sql.end(); }
    }
  }
  it("binds the held proposal to one signed persisted source and fences stale owners without domain effects",
    () => runScenario(false), 60_000);
  it(r6ProcessTitle, () => runScenario(true), 120_000);
  it(r6SnapshotTitle, () => runScenario(true, true), 120_000);
  it(r6CanonicalTitle, () => runScenario(true, true, true), 150_000);
});
