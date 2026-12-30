import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { verifySignedWhatsAppText, type VerifiedInboundOriginGrant } from "../modules/whatsapp/verifiedTextIngress";
import {
  whatsappConversationMessages,
  whatsappConnections,
  whatsappConversations,
  whatsappConversationSummaries,
  whatsappMessageDomainLinks,
} from "../../drizzle/schema";
import { WHATSAPP_CONVERSATION_ACTIVE_TTL_MS } from "../modules/whatsapp/conversationPolicy";
import { createDrizzleWhatsAppRepository } from "./whatsappRepository";
import { createDrizzleWhatsAppConversationRepository } from "./whatsappConversationRepository";

vi.mock("drizzle-orm", () => ({
  eq: (col: { name: string }, val: unknown) => ({ __op: "eq", col, val }),
  gte: (col: { name: string }, val: unknown) => ({ __op: "gte", col, val }),
  gt: (col: { name: string }, val: unknown) => ({ __op: "gt", col, val }),
  lt: (col: { name: string }, val: unknown) => ({ __op: "lt", col, val }),
  isNotNull: (col: { name: string }) => ({ __op: "isNotNull", col }),
  isNull: (col: { name: string }) => ({ __op: "isNull", col }),
  asc: (col: { name: string }) => ({ __op: "asc", col }),
  desc: (col: { name: string }) => ({ __op: "desc", col }),
  and: (...conditions: unknown[]) => ({ __op: "and", conditions }),
  or: (...conditions: unknown[]) => ({ __op: "or", conditions }),
}));

type Row = Record<string, unknown>;
type Condition =
  | { __op: "eq"; col: { name: string }; val: unknown }
  | { __op: "lt" | "gt" | "gte"; col: { name: string }; val: unknown }
  | { __op: "isNotNull" | "isNull"; col: { name: string } }
  | { __op: "and"; conditions: Condition[] }
  | { __op: "or"; conditions: Condition[] }
  | { __op: "asc" | "desc"; col: { name: string } };

/**
 * Fake DB em memória que realmente filtra/ordena/gera id autoincrementado,
 * o suficiente para exercitar de forma genuína os critérios de persistência,
 * unicidade, ordenação, recuperação e isolamento exigidos pela issue #763.
 */
function createFakeDb(clock?: () => Date, roundExplicitTimestamps = false) {
  const tables = new Map<unknown, Row[]>();
  const uniqueColumns = new Map<unknown, Set<string>>();
  const uniqueCompositeColumns = new Map<unknown, string[][]>();
  let nextId = 1;
  let rejectNextMessageInsert = false;
  const queried: Array<{ table: unknown; fields: string[] | null }> = [];

  function tableRows(table: unknown): Row[] {
    if (!tables.has(table)) tables.set(table, []);
    return tables.get(table)!;
  }

  function matches(row: Row, condition?: Condition): boolean {
    if (!condition) return true;
    if (condition.__op === "eq") return row[condition.col.name] === condition.val;
    if (condition.__op === "lt" || condition.__op === "gt" || condition.__op === "gte") {
      const value = row[condition.col.name] instanceof Date ? (row[condition.col.name] as Date).getTime() : row[condition.col.name];
      const compareTo = condition.val instanceof Date ? condition.val.getTime() : condition.val;
      return condition.__op === "lt" ? (value as number) < (compareTo as number) :
        condition.__op === "gt" ? (value as number) > (compareTo as number) : (value as number) >= (compareTo as number);
    }
    if (condition.__op === "isNotNull") return row[condition.col.name] !== null && row[condition.col.name] !== undefined;
    if (condition.__op === "isNull") return row[condition.col.name] === null || row[condition.col.name] === undefined;
    if (condition.__op === "and") return condition.conditions.every(inner => matches(row, inner));
    if (condition.__op === "or") return condition.conditions.some(inner => matches(row, inner));
    return true;
  }

  function applyWhere(rows: Row[], condition?: Condition): Row[] {
    return rows.filter(row => matches(row, condition));
  }

  function applyOrder(rows: Row[], conditions: Condition[]): Row[] {
    const sorted = [...rows];
    sorted.sort((a, b) => {
      for (const condition of conditions) {
        if (condition.__op !== "asc" && condition.__op !== "desc") continue;
        const key = condition.col.name;
        const av = a[key] instanceof Date ? (a[key] as Date).getTime() : a[key];
        const bv = b[key] instanceof Date ? (b[key] as Date).getTime() : b[key];
        if (av === bv) continue;
        const cmp = (av as number) < (bv as number) ? -1 : 1;
        return condition.__op === "asc" ? cmp : -cmp;
      }
      return 0;
    });
    return sorted;
  }

  function createSelectChain(table: unknown, projection?: Record<string, { name: string }>) {
    let whereCondition: Condition | undefined;
    let orderConditions: Condition[] = [];
    let limitValue: number | undefined;

    const resolve = () => {
      let rows = applyWhere(tableRows(table), whereCondition);
      if (orderConditions.length) rows = applyOrder(rows, orderConditions);
      if (limitValue !== undefined) rows = rows.slice(0, limitValue);
      queried.push({ table, fields: projection ? Object.keys(projection) : null });
      return rows.map(row => projection ? Object.fromEntries(Object.entries(projection).map(([key, col]) => [key, row[col.name]])) : ({ ...row }));
    };

    const chain: any = {
      from: vi.fn(() => chain),
      where: vi.fn((condition: Condition) => {
        whereCondition = condition;
        return chain;
      }),
      orderBy: vi.fn((...conditions: Condition[]) => {
        orderConditions = conditions;
        return chain;
      }),
      limit: vi.fn((value: number) => {
        limitValue = value;
        return chain;
      }),
      for: vi.fn(() => chain),
      then: (resolveFn: (value: unknown) => unknown, rejectFn: (reason: unknown) => unknown) =>
        Promise.resolve(resolve()).then(resolveFn, rejectFn),
    };
    return chain;
  }

  function createInsertChain(table: unknown) {
    return {
      values: vi.fn((payload: Row) => {
        if (table === whatsappConversationMessages && rejectNextMessageInsert) {
          rejectNextMessageInsert = false;
          const error = new Error("Synthetic duplicate during insert") as Error & { code?: string };
          error.code = "ER_DUP_ENTRY";
          throw error;
        }
        const uniqueSet = uniqueColumns.get(table);
        if (uniqueSet) {
          for (const columnName of uniqueSet) {
            if (payload[columnName] === undefined || payload[columnName] === null) continue;
            const clash = tableRows(table).some(row => row[columnName] === payload[columnName]);
            if (clash) {
              const error = new Error("Duplicate entry") as Error & { code?: string };
              error.code = "ER_DUP_ENTRY";
              throw error;
            }
          }
        }

        const compositeSets = uniqueCompositeColumns.get(table);
        if (compositeSets) {
          for (const columnNames of compositeSets) {
            if (columnNames.some(columnName => payload[columnName] === undefined || payload[columnName] === null)) continue;
            const clash = tableRows(table).some(row => columnNames.every(columnName => row[columnName] === payload[columnName]));
            if (clash) {
              const error = new Error("Duplicate entry") as Error & { code?: string };
              error.code = "ER_DUP_ENTRY";
              throw error;
            }
          }
        }

        const id = nextId++;
        const defaults = clock ? { createdAt: clock(), updatedAt: clock(),
          ...(table === whatsappConversations ? { endedAt: null } : {}) } : {};
        const row: Row = { id, ...defaults, ...payload };
        if (clock) for (const [key, value] of Object.entries(row)) if (value instanceof Date) {
          // TiDB TIMESTAMP(0) rounds explicitly supplied fractional values;
          // default NOW() is whole seconds. Keep other fixtures unchanged.
          const quantize = roundExplicitTimestamps && key in payload ? Math.round : Math.floor;
          row[key] = new Date(quantize(value.getTime() / 1000) * 1000);
        }
        tableRows(table).push(row);
        return Promise.resolve({ insertId: id });
      }),
    };
  }

  function createUpdateChain(table: unknown) {
    let setPayload: Row = {};
    const chain: any = {
      set: vi.fn((payload: Row) => {
        setPayload = payload;
        return chain;
      }),
      where: vi.fn((condition: Condition) => {
        const rows = applyWhere(tableRows(table), condition);
        for (const row of rows) {
          Object.assign(row, setPayload);
          if (clock) for (const [key, value] of Object.entries(setPayload)) if (value instanceof Date) {
            const quantize = roundExplicitTimestamps ? Math.round : Math.floor;
            row[key] = new Date(quantize(value.getTime() / 1000) * 1000);
          }
        }
        return Promise.resolve({ affectedRows: rows.length });
      }),
    };
    return chain;
  }

  function createDeleteChain(table: unknown) {
    return {
      where: vi.fn((condition: Condition) => {
        const rows = tableRows(table);
        const remaining = rows.filter(row => !matches(row, condition));
        const deletedCount = rows.length - remaining.length;
        tables.set(table, remaining);
        return Promise.resolve({ affectedRows: deletedCount });
      }),
    };
  }

  const db = {
    queried,
    rows(table: unknown) { return tableRows(table).map(row => structuredClone(row)); },
    failNextMessageInsert() { rejectNextMessageInsert = true; },
    async transaction<T>(operation: (tx: unknown) => Promise<T>): Promise<T> {
      // Synthetic DB behavioral transaction/rollback only; this fake does not
      // establish real TiDB locking or concurrency.
      const snapshot = new Map([...tables].map(([table, rows]) => [table, structuredClone(rows)]));
      try { return await operation(db); }
      catch (error) { tables.clear(); for (const [table, rows] of snapshot) tables.set(table, rows); throw error; }
    },
    markUnique(table: unknown, columnName: string) {
      if (!uniqueColumns.has(table)) uniqueColumns.set(table, new Set());
      uniqueColumns.get(table)!.add(columnName);
    },
    markUniqueComposite(table: unknown, columnNames: string[]) {
      if (!uniqueCompositeColumns.has(table)) uniqueCompositeColumns.set(table, []);
      uniqueCompositeColumns.get(table)!.push(columnNames);
    },
    select: vi.fn((projection?: Record<string, { name: string }>) => ({ from: vi.fn((table: unknown) => createSelectChain(table, projection)) })),
    insert: vi.fn((table: unknown) => createInsertChain(table)),
    update: vi.fn((table: unknown) => createUpdateChain(table)),
    delete: vi.fn((table: unknown) => createDeleteChain(table)),
  };
  return db;
}

function createRepository() {
  const db = createFakeDb();
  db.markUnique(whatsappConversationMessages, "idempotencyKey");
  db.markUniqueComposite(whatsappConversationSummaries, ["conversationId", "toMessageId"]);
  const onWarning = vi.fn();
  const repository = createDrizzleWhatsAppConversationRepository({ getDb: async () => db, onWarning });
  return { db, onWarning, repository };
}

describe("createDrizzleWhatsAppConversationRepository", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("cria uma conversa para usuário sem histórico", async () => {
    const { repository } = createRepository();

    const conversation = await repository.createOrGetActiveConversation(1, null, "5511999999999");

    expect(conversation).not.toBeNull();
    expect(conversation?.userId).toBe(1);
    expect(conversation?.status).toBe("active");
  });

  it("reaproveita a conversa ativa dentro do TTL", async () => {
    const { repository } = createRepository();
    const now = new Date("2026-07-10T10:00:00Z");

    const first = await repository.createOrGetActiveConversation(1, null, "5511999999999", now);
    const later = new Date(now.getTime() + 5 * 60 * 1000);
    const second = await repository.createOrGetActiveConversation(1, null, "5511999999999", later);

    expect(second?.id).toBe(first?.id);
    expect(second?.status).toBe("active");
  });

  it("abre uma nova conversa após a expiração da anterior, sem apagar mensagens antigas", async () => {
    const { repository, db } = createRepository();
    const now = new Date("2026-07-10T10:00:00Z");

    const first = await repository.createOrGetActiveConversation(1, null, "5511999999999", now);
    await repository.appendMessage({
      conversationId: first!.id,
      userId: 1,
      direction: "inbound",
      externalMessageId: "wamid.old",
      contentType: "text",
      text: "mensagem antiga",
      occurredAt: now,
    });

    const afterTtl = new Date(now.getTime() + WHATSAPP_CONVERSATION_ACTIVE_TTL_MS + 1000);
    const second = await repository.createOrGetActiveConversation(1, null, "5511999999999", afterTtl);

    expect(second?.id).not.toBe(first?.id);
    expect(second?.status).toBe("active");

    const [oldConversation] = (db as any).select
      ? await (async () => {
          const rows = await (db.select() as any).from(whatsappConversations);
          return rows.filter((row: Row) => row.id === first?.id);
        })()
      : [];
    expect(oldConversation.status).toBe("expired");
    expect(oldConversation.endedAt).not.toBeNull();

    const oldMessages = await repository.findRecentMessages(first!.id);
    expect(oldMessages).toHaveLength(1);
    expect(oldMessages[0].sanitizedText).toBe("mensagem antiga");
  });

  it("persiste uma mensagem de texto", async () => {
    const { repository } = createRepository();
    const conversation = await repository.createOrGetActiveConversation(1, null, "5511999999999");

    const { message } = await repository.appendMessage({
      conversationId: conversation!.id,
      userId: 1,
      direction: "inbound",
      externalMessageId: "wamid.text-1",
      contentType: "text",
      text: "150g de frango e 100g de arroz",
      allowRawContentStorage: true,
      occurredAt: new Date("2026-07-10T12:00:00Z"),
    });

    expect(message).not.toBeNull();
    expect(message?.contentType).toBe("text");
    expect(message?.sanitizedText).toBeTruthy();
  });

  it("persiste uma mensagem de imagem com legenda e referência de mídia, sem armazenar binário", async () => {
    const { repository } = createRepository();
    const conversation = await repository.createOrGetActiveConversation(1, null, "5511999999999");

    const { message } = await repository.appendMessage({
      conversationId: conversation!.id,
      userId: 1,
      direction: "inbound",
      externalMessageId: "wamid.image-1",
      contentType: "image",
      captionText: "meu almoço",
      mediaStorageKey: "media/abc123.jpg",
      mediaMimeType: "image/jpeg",
      occurredAt: new Date("2026-07-10T12:05:00Z"),
    });

    expect(message?.contentType).toBe("image");
    expect(message?.mediaStorageKey).toBe("media/abc123.jpg");
    expect(message?.captionText).toBe("meu almoço");
  });

  it("persiste uma mensagem de áudio com transcrição", async () => {
    const { repository } = createRepository();
    const conversation = await repository.createOrGetActiveConversation(1, null, "5511999999999");

    const { message } = await repository.appendMessage({
      conversationId: conversation!.id,
      userId: 1,
      direction: "inbound",
      externalMessageId: "wamid.audio-1",
      contentType: "audio",
      transcript: "no jantar comi arroz e feijão",
      allowRawContentStorage: true,
      occurredAt: new Date("2026-07-10T20:00:00Z"),
    });

    expect(message?.contentType).toBe("audio");
    expect(message?.sanitizedTranscript).toBeTruthy();
  });

  it("persiste uma mensagem multimodal com mídia, transcrição e legenda no mesmo contrato", async () => {
    const { repository } = createRepository();
    const conversation = await repository.createOrGetActiveConversation(1, null, "5511999999999");

    const { message } = await repository.appendMessage({
      conversationId: conversation!.id,
      userId: 1,
      direction: "inbound",
      externalMessageId: "wamid.multi-1",
      contentType: "multimodal",
      mediaStorageKey: "media/label.jpg",
      captionText: "rótulo do produto",
      transcript: "corrige a quantidade para 80g",
      allowRawContentStorage: true,
      occurredAt: new Date("2026-07-10T21:00:00Z"),
    });

    expect(message?.contentType).toBe("multimodal");
    expect(message?.mediaStorageKey).toBe("media/label.jpg");
    expect(message?.sanitizedTranscript).toBeTruthy();
  });

  it("vincula a resposta enviada à mensagem recebida que a originou", async () => {
    const { repository } = createRepository();
    const conversation = await repository.createOrGetActiveConversation(1, null, "5511999999999");

    const { message: inbound } = await repository.appendMessage({
      conversationId: conversation!.id,
      userId: 1,
      direction: "inbound",
      externalMessageId: "wamid.in-1",
      contentType: "text",
      text: "quanto deu de proteína?",
      occurredAt: new Date("2026-07-10T12:10:00Z"),
    });
    const { message: outbound } = await repository.appendMessage({
      conversationId: conversation!.id,
      userId: 1,
      direction: "outbound",
      contentType: "text",
      text: "Deu 42g de proteína.",
      occurredAt: new Date("2026-07-10T12:10:05Z"),
    });

    await repository.linkResponse(inbound!.id, outbound!.id);

    const messages = await repository.findRecentMessages(conversation!.id);
    const updatedOutbound = messages.find(row => row.id === outbound!.id);
    expect(updatedOutbound?.respondsToMessageId).toBe(inbound!.id);
  });

  it("vincula uma mensagem a um registro de domínio (refeição)", async () => {
    const { repository } = createRepository();
    const conversation = await repository.createOrGetActiveConversation(1, null, "5511999999999");
    const { message } = await repository.appendMessage({
      conversationId: conversation!.id,
      userId: 1,
      direction: "inbound",
      externalMessageId: "wamid.meal-1",
      contentType: "text",
      text: "150g de frango",
      occurredAt: new Date("2026-07-10T12:00:00Z"),
    });

    await repository.linkDomainRecord(message!.id, { mealId: 42 });

    const links = await repository.findDomainLinksForMessage(message!.id);
    expect(links).toHaveLength(1);
    expect(links[0].mealId).toBe(42);
  });

  it("reentrega do mesmo message.id não duplica a mensagem", async () => {
    const { repository } = createRepository();
    const conversation = await repository.createOrGetActiveConversation(1, null, "5511999999999");
    const input = {
      conversationId: conversation!.id,
      userId: 1,
      direction: "inbound" as const,
      externalMessageId: "wamid.redelivered",
      contentType: "text" as const,
      text: "150g de frango",
      occurredAt: new Date("2026-07-10T12:00:00Z"),
    };

    const { message: first } = await repository.appendMessage(input);
    const { message: redelivered } = await repository.appendMessage(input);

    expect(redelivered?.id).toBe(first?.id);

    const messages = await repository.findRecentMessages(conversation!.id);
    expect(messages).toHaveLength(1);
  });

  it("mensagens fora de ordem são recuperadas ordenadas por occurredAt, com id como desempate", async () => {
    const { repository } = createRepository();
    const conversation = await repository.createOrGetActiveConversation(1, null, "5511999999999");

    await repository.appendMessage({
      conversationId: conversation!.id,
      userId: 1,
      direction: "inbound",
      externalMessageId: "wamid.later-arrival",
      contentType: "text",
      text: "chegou depois mas é mais antiga",
      occurredAt: new Date("2026-07-10T12:00:00Z"),
    });
    await repository.appendMessage({
      conversationId: conversation!.id,
      userId: 1,
      direction: "inbound",
      externalMessageId: "wamid.earlier-arrival",
      contentType: "text",
      text: "chegou antes mas é mais recente",
      occurredAt: new Date("2026-07-10T13:00:00Z"),
    });

    const messages = await repository.findRecentMessages(conversation!.id);
    expect(messages.map(m => m.sanitizedText)).toEqual([
      "chegou depois mas é mais antiga",
      "chegou antes mas é mais recente",
    ]);
  });

  it("isola mensagens entre usuários diferentes", async () => {
    const { repository } = createRepository();
    const conversationA = await repository.createOrGetActiveConversation(1, null, "5511999999999");
    const conversationB = await repository.createOrGetActiveConversation(2, null, "5511888888888");

    await repository.appendMessage({
      conversationId: conversationA!.id,
      userId: 1,
      direction: "inbound",
      externalMessageId: "wamid.userA",
      contentType: "text",
      text: "mensagem do usuário A",
      occurredAt: new Date("2026-07-10T12:00:00Z"),
    });
    await repository.appendMessage({
      conversationId: conversationB!.id,
      userId: 2,
      direction: "inbound",
      externalMessageId: "wamid.userB",
      contentType: "text",
      text: "mensagem do usuário B",
      occurredAt: new Date("2026-07-10T12:00:00Z"),
    });

    const messagesA = await repository.findRecentMessagesByUser(1);
    const messagesB = await repository.findRecentMessagesByUser(2);

    expect(messagesA).toHaveLength(1);
    expect(messagesA[0].sanitizedText).toBe("mensagem do usuário A");
    expect(messagesB).toHaveLength(1);
    expect(messagesB[0].sanitizedText).toBe("mensagem do usuário B");
  });

  it("recupera o histórico após recriar o repositório contra o mesmo armazenamento subjacente (simula reinício/nova instância)", async () => {
    const db = createFakeDb();
    db.markUnique(whatsappConversationMessages, "idempotencyKey");
    const onWarning = vi.fn();
    const firstInstance = createDrizzleWhatsAppConversationRepository({ getDb: async () => db, onWarning });

    const conversation = await firstInstance.createOrGetActiveConversation(1, null, "5511999999999");
    await firstInstance.appendMessage({
      conversationId: conversation!.id,
      userId: 1,
      direction: "inbound",
      externalMessageId: "wamid.persisted",
      contentType: "text",
      text: "sobrevive ao reinício",
      occurredAt: new Date("2026-07-10T12:00:00Z"),
    });

    const secondInstance = createDrizzleWhatsAppConversationRepository({ getDb: async () => db, onWarning });
    const recovered = await secondInstance.findRecentMessages(conversation!.id);

    expect(recovered).toHaveLength(1);
    expect(recovered[0].sanitizedText).toBe("sobrevive ao reinício");
  });

  it("não duplica a resposta funcional registrada no retry do mesmo inbound", async () => {
    const { repository } = createRepository();
    const conversation = await repository.createOrGetActiveConversation(1, null, "5511999999999");
    const input = {
      conversationId: conversation!.id,
      userId: 1,
      direction: "outbound" as const,
      contentType: "text" as const,
      text: "Resposta funcional",
      respondsToMessageId: 123,
      occurredAt: new Date("2026-07-10T12:00:00Z"),
    };

    const first = await repository.appendMessage(input);
    const retry = await repository.appendMessage({ ...input, occurredAt: new Date("2026-07-10T12:01:00Z") });

    expect(first?.wasNewInsert).toBe(true);
    expect(retry?.wasNewInsert).toBe(false);
    expect(retry?.message.id).toBe(first?.message.id);
    expect(await repository.findRecentMessages(conversation!.id)).toHaveLength(1);
  });

  it("retorna valores de fallback seguros quando não há banco disponível", async () => {
    const onWarning = vi.fn();
    const repository = createDrizzleWhatsAppConversationRepository({ getDb: async () => null, onWarning });

    await expect(repository.createOrGetActiveConversation(1, null, "5511999999999")).resolves.toBeNull();
    await expect(
      repository.appendMessage({
        conversationId: 1,
        userId: 1,
        direction: "inbound",
        contentType: "text",
        text: "x",
        occurredAt: new Date(),
      }),
    ).resolves.toBeNull();
    await expect(repository.findByIdempotencyKey("whatsapp:inbound:wamid.x")).resolves.toBeNull();
    await expect(repository.findRecentMessages(1)).resolves.toEqual([]);
    await expect(repository.findRecentMessagesByUser(1)).resolves.toEqual([]);
    await expect(repository.findDomainLinksForMessage(1)).resolves.toEqual([]);
    await expect(repository.linkResponse(1, 2)).resolves.toBeUndefined();
    await expect(repository.linkDomainRecord(1, { mealId: 1 })).resolves.toBeUndefined();
    await expect(repository.markProcessed(1)).resolves.toBeUndefined();
    await expect(
      repository.insertConversationSummary({
        userId: 1,
        conversationId: 1,
        summaryText: "resumo",
        fromMessageId: 1,
        toMessageId: 2,
        promptVersion: "v1",
        algorithmVersion: "v1",
      }),
    ).resolves.toBeUndefined();
    await expect(repository.findLatestConversationSummary(1)).resolves.toBeNull();
  });

  it("insere um resumo de conversa e recupera o mais recente por conversationId", async () => {
    const { repository } = createRepository();
    const conversation = await repository.createOrGetActiveConversation(1, null, "5511999999999");
    const { message: first } = await repository.appendMessage({
      conversationId: conversation!.id,
      userId: 1,
      direction: "inbound",
      externalMessageId: "wamid.s1",
      contentType: "text",
      text: "primeira mensagem",
      occurredAt: new Date("2026-07-11T12:00:00Z"),
    });
    const { message: second } = await repository.appendMessage({
      conversationId: conversation!.id,
      userId: 1,
      direction: "inbound",
      externalMessageId: "wamid.s2",
      contentType: "text",
      text: "segunda mensagem",
      occurredAt: new Date("2026-07-11T12:05:00Z"),
    });

    await repository.insertConversationSummary({
      userId: 1,
      conversationId: conversation!.id,
      summaryText: "resumo antigo",
      fromMessageId: first!.id,
      toMessageId: first!.id,
      promptVersion: "v1",
      algorithmVersion: "v1",
    });
    await repository.insertConversationSummary({
      userId: 1,
      conversationId: conversation!.id,
      summaryText: "resumo mais recente",
      fromMessageId: first!.id,
      toMessageId: second!.id,
      promptVersion: "v1",
      algorithmVersion: "v1",
    });

    const latest = await repository.findLatestConversationSummary(conversation!.id);
    expect(latest?.summaryText).toBe("resumo mais recente");
    expect(latest?.fromMessageId).toBe(first!.id);
    expect(latest?.toMessageId).toBe(second!.id);
  });

  it("supera o resumo anterior imediatamente ao inserir um novo (retenção issue #767: mantém só o mais recente)", async () => {
    const { repository, db } = createRepository();
    const conversation = await repository.createOrGetActiveConversation(1, null, "5511999999999");

    await repository.insertConversationSummary({
      userId: 1, conversationId: conversation!.id, summaryText: "primeiro",
      fromMessageId: 1, toMessageId: 1, promptVersion: "v1", algorithmVersion: "v1",
    });
    await repository.insertConversationSummary({
      userId: 1, conversationId: conversation!.id, summaryText: "segundo",
      fromMessageId: 1, toMessageId: 2, promptVersion: "v1", algorithmVersion: "v1",
    });

    const allRows = await (db.select() as any).from(whatsappConversationSummaries);
    const rowsForConversation = allRows.filter((row: Row) => row.conversationId === conversation!.id);
    expect(rowsForConversation).toHaveLength(1);
    expect(rowsForConversation[0].summaryText).toBe("segundo");
  });

  it("ignora resumo redundante quando outra chamada já cobriu faixa igual ou mais avançada (corrida de regeneração concorrente, issue #767)", async () => {
    const { repository, db } = createRepository();
    const conversation = await repository.createOrGetActiveConversation(1, null, "5511999999999");

    const [first, second] = await Promise.all([
      repository.insertConversationSummary({
        userId: 1, conversationId: conversation!.id, summaryText: "resumo A",
        fromMessageId: 1, toMessageId: 5, promptVersion: "v1", algorithmVersion: "v1",
      }),
      repository.insertConversationSummary({
        userId: 1, conversationId: conversation!.id, summaryText: "resumo B",
        fromMessageId: 1, toMessageId: 5, promptVersion: "v1", algorithmVersion: "v1",
      }),
    ]);
    void first;
    void second;

    const allRows = await (db.select() as any).from(whatsappConversationSummaries);
    const rowsForConversation = allRows.filter((row: Row) => row.conversationId === conversation!.id);
    expect(rowsForConversation).toHaveLength(1);
  });

  it("CAS em createOrGetActiveConversation: duas atualizações concorrentes de lastActivityAt não corrompem a versão", async () => {
    const { repository } = createRepository();
    const now = new Date("2026-07-11T12:00:00Z");
    await repository.createOrGetActiveConversation(1, null, "5511999999999", now);

    const laterA = new Date(now.getTime() + 1000);
    const laterB = new Date(now.getTime() + 2000);
    const [resultA, resultB] = await Promise.all([
      repository.createOrGetActiveConversation(1, null, "5511999999999", laterA),
      repository.createOrGetActiveConversation(1, null, "5511999999999", laterB),
    ]);

    expect(resultA?.id).toBe(resultB?.id);
    expect(resultA).not.toBeNull();
    expect(resultB).not.toBeNull();
  });

  describe("retenção (issue #767)", () => {
    it("zera texto/transcript bruto cujo retentionExpiresAt já passou, mantendo sanitizado e a linha", async () => {
      const { repository, db } = createRepository();
      const conversation = await repository.createOrGetActiveConversation(1, null, "5511999999999");
      const { message } = await repository.appendMessage({
        conversationId: conversation!.id,
        userId: 1,
        direction: "inbound",
        externalMessageId: "wamid.raw-expiry",
        contentType: "text",
        text: "150g de frango",
        allowRawContentStorage: true,
        occurredAt: new Date("2026-01-01T12:00:00Z"),
      });
      // A política de privacidade atual nunca permite armazenar texto bruto de raw_message
      // (anonymizationRequired sempre true para esse kind) — simula o cenário em que a
      // coluna bruta está preenchida (ex.: mudança futura de política) para exercitar a
      // mecânica da query de purge isoladamente.
      await (db.update(whatsappConversationMessages) as any)
        .set({ text: "150g de frango" })
        .where({ __op: "eq", col: { name: "id" }, val: message!.id });

      const affected = await repository.purgeExpiredRawText(new Date(message!.retentionExpiresAt!.getTime() + 1000));
      expect(affected).toBe(1);

      const [reread] = await repository.findRecentMessages(conversation!.id);
      expect(reread.text).toBeNull();
      expect(reread.sanitizedText).toBeTruthy();
    });

    it("zera texto/transcript sanitizado de mensagens mais antigas que o limite operacional", async () => {
      const { repository } = createRepository();
      const conversation = await repository.createOrGetActiveConversation(1, null, "5511999999999");
      await repository.appendMessage({
        conversationId: conversation!.id,
        userId: 1,
        direction: "inbound",
        externalMessageId: "wamid.sanitized-expiry",
        contentType: "text",
        text: "150g de frango",
        occurredAt: new Date("2026-01-01T12:00:00Z"),
      });

      const affected = await repository.purgeExpiredSanitizedText(30, new Date("2026-03-01T12:00:00Z"));
      expect(affected).toBe(1);

      const [reread] = await repository.findRecentMessages(conversation!.id);
      expect(reread.sanitizedText).toBeNull();
    });

    it("apaga a linha inteira só depois que bruto e sanitizado já estão nulos e o prazo de auditoria passou", async () => {
      const { repository } = createRepository();
      const conversation = await repository.createOrGetActiveConversation(1, null, "5511999999999");
      await repository.appendMessage({
        conversationId: conversation!.id,
        userId: 1,
        direction: "inbound",
        externalMessageId: "wamid.audit-expiry",
        contentType: "text",
        text: "150g de frango",
        occurredAt: new Date("2025-01-01T12:00:00Z"),
      });

      const farFuture = new Date("2027-01-01T12:00:00Z");
      // Ainda não zerou bruto/sanitizado: apagar por auditoria não deve remover a linha.
      const deletedTooEarly = await repository.purgeExpiredAuditRows(365, farFuture);
      expect(deletedTooEarly).toBe(0);

      await repository.purgeExpiredRawText(farFuture);
      await repository.purgeExpiredSanitizedText(30, farFuture);
      const deleted = await repository.purgeExpiredAuditRows(365, farFuture);
      expect(deleted).toBe(1);

      const remaining = await repository.findRecentMessages(conversation!.id);
      expect(remaining).toHaveLength(0);
    });
  });

  describe("histórico volumoso e paginação por cursor (issue #767)", () => {
    it("pagina por cursor por milhares de mensagens sem pular ou duplicar linhas", async () => {
      const { repository } = createRepository();
      const conversation = await repository.createOrGetActiveConversation(1, null, "5511999999999");
      const totalMessages = 3000;
      const baseTime = new Date("2026-01-01T00:00:00Z").getTime();

      for (let i = 0; i < totalMessages; i++) {
        await repository.appendMessage({
          conversationId: conversation!.id,
          userId: 1,
          direction: "inbound",
          externalMessageId: `wamid.volume-${i}`,
          contentType: "text",
          text: `mensagem ${i}`,
          occurredAt: new Date(baseTime + i * 1000),
        });
      }

      const recent = await repository.findRecentMessages(conversation!.id, 20);
      expect(recent).toHaveLength(20);
      expect(recent[recent.length - 1].sanitizedText).toBe(`mensagem ${totalMessages - 1}`);

      const seenIds = new Set<number>();
      let cursor = recent[0];
      let pages = 0;
      while (cursor) {
        const page = await repository.findMessagesBefore(conversation!.id, cursor.occurredAt, cursor.id, 250);
        if (page.length === 0) break;
        for (const message of page) {
          expect(seenIds.has(message.id)).toBe(false);
          seenIds.add(message.id);
        }
        cursor = page[0];
        pages++;
        expect(pages).toBeLessThan(50); // salvaguarda contra loop infinito
      }

      // 20 já recuperadas via findRecentMessages + o restante paginado devem cobrir tudo, sem gaps/duplicatas.
      expect(seenIds.size).toBe(totalMessages - 20);
    }, 15_000);
  });
});

describe("inactive material admission read queries (synthetic Drizzle boundary)", () => {
  it("scopes current and prior rows to exact owner, sender, conversation, chronological cutoff", async () => {
    const { db, repository } = createRepository();
    const time = new Date("2026-12-29T21:00:00Z");
    const owner = 7, phone = "5511999990000";
    const convo = await repository.createOrGetActiveConversation(owner, null, phone, time);
    const foreign = await repository.createOrGetActiveConversation(8, null, "5511999990001", time);
    expect(convo).not.toBeNull(); expect(foreign).not.toBeNull();
    const insert = (userId: number, conversationId: number, externalMessageId: string, occurredAt: Date) =>
      repository.appendMessage({ userId, conversationId, direction: "inbound", externalMessageId,
        contentType: "text", text: "synthetic material", occurredAt, allowRawContentStorage: true });
    const prior = await insert(owner, convo!.id, "prior", new Date(time.getTime() - 60_000));
    const old = await insert(owner, convo!.id, "pre-link", new Date(time.getTime() - 180_000));
    const stale = await insert(owner, convo!.id, "pre-persistence", new Date(time.getTime() - 60_000));
    // Deliberate inconsistent owner row in same conversation, and foreign conversation.
    await insert(8, convo!.id, "wrong-owner", new Date(time.getTime() - 60_000));
    await insert(8, foreign!.id, "wrong-conversation", new Date(time.getTime() - 60_000));
    const current = await insert(owner, convo!.id, "current", time);
    await insert(owner, convo!.id, "inserted-later", new Date(time.getTime() - 60_000));
    expect(current).not.toBeNull(); expect(prior).not.toBeNull();
    // Force the retained fixture fields at the database seam, rather than
    // overriding the production privacy policy or reading real data.
    for (const item of [prior!, current!, old!, stale!]) await db.update(whatsappConversationMessages)
      .set({ rawTextStored: true, text: "synthetic material", retentionExpiresAt: new Date(time.getTime() + 60_000), createdAt: item === stale ? new Date(time.getTime() - 1) : time })
      .where({ __op: "eq", col: whatsappConversationMessages.id, val: item.message.id } as Condition);
    expect(await repository.findMaterialSource({ ownerUserId: 8, externalMessageId: "current", phoneNumber: phone, at: time })).toBeNull();
    expect(await repository.findMaterialSource({ ownerUserId: owner, externalMessageId: "current", phoneNumber: "5511999990001", at: time })).toBeNull();
    const retrieved = await repository.findMaterialSource({ ownerUserId: owner, externalMessageId: "current", phoneNumber: phone, at: time });
    expect(retrieved?.message.id).toBe(current!.message.id);
    expect(retrieved?.conversation.id).toBe(convo!.id);
    const rows = await repository.findMaterialPreviousMessages({ ownerUserId: owner, conversationId: convo!.id,
      beforeOccurredAt: time, beforeId: current!.message.id, at: time,
      afterOccurredAt: new Date(time.getTime() - 120_000), afterCreatedAt: time });
    expect(rows?.map(entry => entry.externalMessageId)).toEqual(["prior"]);
  });
});

it("material active connection read detects aliases without treating disabled entries as authority", async () => {
  const db = createFakeDb(), repository = createDrizzleWhatsAppRepository({ getDb: async () => db, onWarning: vi.fn(),
    phoneVariants: phone => phone === "5511999990000" ? [phone, "11999990000"] : [] });
  await db.insert(whatsappConnections).values({ userId: 7, phoneNumber: "5511999990000", status: "active" });
  await db.insert(whatsappConnections).values({ userId: 8, phoneNumber: "11999990000", status: "active" });
  await db.insert(whatsappConnections).values({ userId: 9, phoneNumber: "5511999990000", status: "disabled" });
  const rows = await repository.findMaterialActiveConnections("5511999990000");
  expect(rows?.map(row => row.userId)).toEqual([7, 8]);
  expect(await repository.findMaterialActiveConnections("")).toBeNull();
  expect(await createDrizzleWhatsAppRepository({ getDb: async () => null, onWarning: vi.fn() })
    .findMaterialActiveConnections("5511999990000")).toBeNull();
  expect(await createDrizzleWhatsAppRepository({ getDb: async () => db, onWarning: vi.fn() })
    .findMaterialActiveConnections("5511999990000")).toBeNull();
});

async function verifiedRepositoryFixture(instant = "2026-12-29T21:01:00.000Z", roundExplicitTimestamps = false) {
  const observedAt = new Date(instant), occurredAt = new Date("2026-12-29T21:00:00.000Z");
  const linkedAt = new Date("2026-12-29T20:00:00.000Z");
  const phone = "5511999990000";
  const db = createFakeDb(() => new Date(observedAt), roundExplicitTimestamps);
  db.markUnique(whatsappConversationMessages, "idempotencyKey");
  const connection = await db.insert(whatsappConnections).values({
    userId: 7, phoneNumber: phone, status: "active", createdAt: linkedAt, updatedAt: linkedAt,
  });
  const getDb = vi.fn(async () => db);
  const phoneVariants = (literal: string) => literal === phone ? [literal, "11999990000"] : [];
  const repository = createDrizzleWhatsAppConversationRepository({ getDb, onWarning: vi.fn(), phoneVariants });
  const connections = createDrizzleWhatsAppRepository({ getDb, onWarning: vi.fn(), phoneVariants });
  const legacy = await repository.createOrGetActiveConversation(7, null, phone, observedAt);
  const origin = {
    userId: 7, connectionId: connection.insertId, phoneNumber: phone, externalMessageId: "verified-event-1",
    text: "120 g de pera", occurredAtMs: occurredAt.getTime(), observedAtMs: observedAt.getTime(),
    connectionCreatedAtMs: linkedAt.getTime(), connectionUpdatedAtMs: linkedAt.getTime(),
  };
  async function grant(offered = origin): Promise<VerifiedInboundOriginGrant> {
    const key = Buffer.alloc(32, 39);
    const rawBody = Buffer.from(JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [{
      field: "messages", value: { metadata: { phone_number_id: "verified-fixture-channel" },
        messages: [{ id: offered.externalMessageId, from: offered.phoneNumber,
          timestamp: String(offered.occurredAtMs / 1000), type: "text", text: { body: offered.text } }] },
    }] }] }));
    const proof = await verifySignedWhatsAppText({ rawBody, messageId: offered.externalMessageId,
      signature: "sha256=" + createHmac("sha256", key).update(rawBody).digest("hex") }, {
      now: new Date(offered.observedAtMs), expectedChannelId: "verified-fixture-channel",
      maximumTextLength: 20_000, syntheticSigningKey: key, findConnections: connections.findMaterialActiveConnections,
    });
    if (proof.status !== "verified") throw Error("signed grant fixture unavailable");
    return proof.snapshot.grant;
  }
  return { db, repository, legacy, origin, observedAt, grant, getDb };
}

describe("native verified-origin transactional repository (synthetic DB boundary)", () => {
  it("does not round a verified conversation timestamp into the future at TIMESTAMP(0)", async () => {
    const monotonic = vi.spyOn(performance, "now").mockReturnValue(1234);
    try {
      const { db, repository, origin, observedAt, grant } =
        await verifiedRepositoryFixture("2026-12-29T21:01:59.750Z", true);
      const first = await repository.beginVerifiedInboundMessage(await grant());
      expect(first?.wasNewInsert).toBe(true);
      const conversationId = first!.message.conversationId;
      const stored = db.rows(whatsappConversations).find(row => row.id === conversationId)!;
      expect(stored.startedAt).toEqual(new Date("2026-12-29T21:01:59.000Z"));
      expect(stored.lastActivityAt).toEqual(stored.startedAt);
      expect(stored.createdAt).toEqual(stored.startedAt);
      expect(first!.message.createdAt).toEqual(stored.createdAt);
      expect(first!.message.rawTextStored).toBe(false);
      expect(first!.message.text).toBeNull();
      expect(first!.message.sanitizedText).toBe(origin.text);

      observedAt.setTime(Date.parse("2026-12-29T21:02:00.900Z"));
      const second = await repository.beginVerifiedInboundMessage(await grant({
        ...origin, observedAtMs: observedAt.getTime(), externalMessageId: "verified-fsp-next",
      }));
      expect(second?.message.conversationId).toBe(conversationId);
      const touched = db.rows(whatsappConversations).find(row => row.id === conversationId)!;
      expect(touched.lastActivityAt).toEqual(new Date("2026-12-29T21:02:00.000Z"));
      expect((touched.lastActivityAt as Date).getTime()).toBeLessThanOrEqual(observedAt.getTime());

      // The real millisecond clock governs expiry. The old row's persisted
      // activity plus exact TTL has passed by .750, despite its floor.
      observedAt.setTime((touched.lastActivityAt as Date).getTime() + WHATSAPP_CONVERSATION_ACTIVE_TTL_MS + 750);
      const third = await repository.beginVerifiedInboundMessage(await grant({
        ...origin, observedAtMs: observedAt.getTime(), externalMessageId: "verified-fsp-expired",
      }));
      expect(third?.wasNewInsert).toBe(true);
      expect(third?.message.conversationId).not.toBe(conversationId);
      const expired = db.rows(whatsappConversations).find(row => row.id === conversationId)!;
      expect(expired.status).toBe("expired");
      expect(expired.endedAt).toEqual(new Date(Math.floor(observedAt.getTime() / 1000) * 1000));
      const replacement = db.rows(whatsappConversations).find(row => row.id === third!.message.conversationId)!;
      expect(replacement.startedAt).toEqual(replacement.createdAt);
      expect(replacement.whatsappConnectionId).toBe(origin.connectionId);
    } finally { monotonic.mockRestore(); }
  });

  it("creates a verified FK without backfilling active legacy null; exact duplicate reuses the row", async () => {
    const { db, repository, legacy, origin, grant, getDb } = await verifiedRepositoryFixture();
    const oldRow = db.rows(whatsappConversations)[0];
    getDb.mockClear();
    expect(await repository.beginVerifiedInboundMessage(origin as never)).toBeNull();
    expect(await repository.beginVerifiedInboundMessage({ kind: "verified-wa-inbound-origin" })).toBeNull();
    expect(getDb).not.toHaveBeenCalled();
    const authority = await grant();
    const created = await repository.beginVerifiedInboundMessage(authority);
    getDb.mockClear();
    expect(await repository.beginVerifiedInboundMessage(authority)).toBeNull();
    expect(getDb).not.toHaveBeenCalled();
    expect(created?.wasNewInsert).toBe(true);
    expect(created?.message.text).toBeNull();
    expect(created?.message.transcript).toBeNull();
    expect(created?.message.rawTextStored).toBe(false);
    expect(created?.message.sanitizedText).toBe(origin.text);
    expect(created?.message.conversationId).not.toBe(legacy!.id);
    expect(db.rows(whatsappConversations)).toHaveLength(2);
    expect(db.rows(whatsappConversations)[0]).toEqual(oldRow);
    const bound = db.rows(whatsappConversations).find(row => row.id === created!.message.conversationId)!;
    expect(bound.whatsappConnectionId).toBe(origin.connectionId);
    const repeat = await repository.beginVerifiedInboundMessage(await grant());
    expect(repeat?.wasNewInsert).toBe(false);
    expect(repeat?.message.id).toBe(created!.message.id);
    expect(db.rows(whatsappConversationMessages)).toHaveLength(1);
    const changed = await repository.beginVerifiedInboundMessage(await grant({ ...origin, text: "300 g de pera" }));
    expect(changed).toBeNull();
    expect(db.rows(whatsappConversations)).toHaveLength(2);
    const second = await repository.beginVerifiedInboundMessage(await grant({ ...origin, externalMessageId: "verified-event-2" }));
    expect(second?.message.conversationId).toBe(bound.id);
    expect(db.rows(whatsappConversationMessages)).toHaveLength(2);
    // Persisted sanitized projection is not a raw/material source for legacy lane.
    expect(await repository.findMaterialSource({ ownerUserId: origin.userId, externalMessageId: origin.externalMessageId,
      phoneNumber: origin.phoneNumber, at: new Date(origin.observedAtMs) })).toBeNull();
    const readArgs = { ownerUserId: origin.userId, connectionId: origin.connectionId, messageId: created!.message.id,
      externalMessageId: origin.externalMessageId, phoneNumber: origin.phoneNumber, signedText: origin.text,
      occurredAtMs: origin.occurredAtMs, at: new Date(origin.observedAtMs) };
    expect(await repository.findVerifiedMaterialSource(readArgs)).not.toBeNull();
    await db.update(whatsappConversationMessages).set({ privacyPolicyVersion: "changed-policy" })
      .where({ __op: "eq", col: whatsappConversationMessages.id, val: created!.message.id } as Condition);
    expect(await repository.findVerifiedMaterialSource(readArgs)).toBeNull();
    expect(await repository.beginVerifiedInboundMessage(await grant())).toBeNull();
    expect(db.rows(whatsappConversationMessages)).toHaveLength(2);
  });

  it("checks foreign duplicate by metadata, never reads the raw row, no new conversation", async () => {
    const { db, repository, origin, observedAt, grant } = await verifiedRepositoryFixture();
    const foreign = await repository.createOrGetActiveConversation(8, null, "5511999990001", observedAt);
    await repository.appendMessage({ conversationId: foreign!.id, userId: 8, direction: "inbound",
      externalMessageId: origin.externalMessageId, contentType: "text", text: "private-decoy-fixture",
      occurredAt: new Date(origin.occurredAtMs), allowRawContentStorage: true });
    const before = db.rows(whatsappConversations);
    const authority = await grant();
    db.queried.length = 0;
    expect(await repository.beginVerifiedInboundMessage(authority)).toBeNull();
    expect(db.rows(whatsappConversations)).toEqual(before);
    const messageReads = db.queried.filter(query => query.table === whatsappConversationMessages);
    expect(messageReads).toEqual([{ table: whatsappConversationMessages, fields: ["id", "userId", "conversationId", "externalMessageId"] }]);
  });

  it("rolls back new conversation on native append conflict or invalid privacy/time binding", async () => {
    const { db, repository, origin, grant } = await verifiedRepositoryFixture();
    const before = db.rows(whatsappConversations);
    db.failNextMessageInsert();
    expect(await repository.beginVerifiedInboundMessage(await grant())).toBeNull();
    expect(db.rows(whatsappConversations)).toEqual(before);
    expect(db.rows(whatsappConversationMessages)).toHaveLength(0);
    const staleLink = await grant();
    await db.update(whatsappConnections).set({ updatedAt: new Date(origin.connectionUpdatedAtMs + 1000) })
      .where({ __op: "eq", col: whatsappConnections.id, val: origin.connectionId } as Condition);
    expect(await repository.beginVerifiedInboundMessage(staleLink)).toBeNull();
    expect(db.rows(whatsappConversations)).toEqual(before);
    // Existing official privacy projection redacts this synthetic identifier.
    expect(await repository.beginVerifiedInboundMessage(await grant({ ...origin, text: "120 g de pera email qa@example.invalid" }))).toBeNull();
    expect(db.rows(whatsappConversations)).toEqual(before);
    // Existing date policy must not be bypassed for a stale message.
    expect(await repository.beginVerifiedInboundMessage(await grant({ ...origin, observedAtMs: origin.observedAtMs + 3650 * 86400_000 }))).toBeNull();
    expect(db.rows(whatsappConversations)).toEqual(before);
    expect(db.rows(whatsappConversationMessages)).toHaveLength(0);
  });
});
