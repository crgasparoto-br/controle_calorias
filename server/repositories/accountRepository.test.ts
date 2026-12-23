import { describe, expect, it, vi } from "vitest";
import { getTableName, type Table } from "drizzle-orm";
import { createDrizzleAccountRepository } from "./accountRepository";
import { getTableConfig } from "drizzle-orm/mysql-core";
import {
  users,
  whatsappConversationMessages,
  whatsappConversations,
  whatsappConversationSummaries,
  whatsappMessageDomainLinks,
  whatsappPendingOperations,
} from "../../drizzle/schema";

/**
 * Exclusão de conta (issue #767): `purgeUserData` não apaga explicitamente as
 * tabelas do WhatsApp — depende do ON DELETE CASCADE declarado no schema a
 * partir de users.id (ver comentário em accountRepository.ts). Este teste é a
 * garantia estática de que essa dependência continua válida: se uma migration
 * futura remover o cascade de qualquer uma dessas tabelas, este teste falha
 * antes que vire um vazamento de dados em produção.
 */
describe("cascade de exclusão de conta cobre as tabelas do WhatsApp (issue #767)", () => {
  const tablesWithDirectUserFk = [
    { name: "whatsappConversations", table: whatsappConversations },
    { name: "whatsappConversationMessages", table: whatsappConversationMessages },
    { name: "whatsappConversationSummaries", table: whatsappConversationSummaries },
    { name: "whatsappPendingOperations", table: whatsappPendingOperations },
  ];

  it.each(tablesWithDirectUserFk)("$name tem FK para users.id com onDelete cascade", ({ table }) => {
    const config = getTableConfig(table);
    const userFk = config.foreignKeys.find((fk) => {
      const reference = fk.reference();
      return reference.foreignTable === users;
    });

    expect(userFk).toBeDefined();
    expect(userFk?.onDelete).toBe("cascade");
  });

  it("whatsappMessageDomainLinks cascade transitivamente via messageId -> whatsappConversationMessages -> users", () => {
    const config = getTableConfig(whatsappMessageDomainLinks);
    const messageFk = config.foreignKeys.find((fk) => fk.reference().foreignTable === whatsappConversationMessages);

    expect(messageFk).toBeDefined();
    expect(messageFk?.onDelete).toBe("cascade");
  });
});

describe("purgeUserData: fronteira transacional da exclusão", () => {
  const first = [
    "delete:mealItems", "delete:mealMedia", "delete:mealInferences",
    "delete:inferenceLogs", "delete:foodFavorites", "delete:mealFavorites",
    "delete:habitMemories", "delete:dailySummaries", "delete:exercises",
    "delete:waterLogs", "delete:waterGoals", "delete:weightEntries",
    "delete:userPreferences", "delete:userRestrictions", "delete:userBadges",
    "delete:userGamificationSettings", "delete:whatsappConnections",
    "delete:billingEntitlements", "update:foodCatalog", "update:appSecrets",
    "delete:userProfiles", "delete:meals", "delete:users",
  ];
  function stub(lastDeleteError?: Error | undefined) {
    type Provider = Parameters<typeof createDrizzleAccountRepository>[0]["getDb"];
    type Db = NonNullable<Awaited<ReturnType<Provider>>>;
    type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
    const pending: string[] = [];
    const committed: string[] = [];
    const outside = vi.fn(() => { throw new Error("fora da transação"); });
    let rollbacks = 0;
    const read = vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({ getSQL: () => { throw new Error("stub da subconsulta"); } })),
      })),
    }));
    const observe = (operation: string, table: Table) => {
      const key = operation + ":" + getTableName(table);
      pending.push(key);
      if (key === "delete:users" && lastDeleteError) throw lastDeleteError;
      return [{ affectedRows: 1 }];
    };
    const tx = {
      select: read,
      delete: vi.fn((table: Table) => ({ where: async () => observe("delete", table) })),
      update: vi.fn((table: Table) => ({
        set: () => ({ where: async () => observe("update", table) }),
      })),
    };
    const transaction: Db["transaction"] = async (run) => {
      try {
        const value = await run(tx as unknown as Tx);
        committed.push(...pending.splice(0));
        return value;
      } catch (error) {
        rollbacks += 1;
        pending.length = 0;
        throw error;
      }
    };
    const wrapped = vi.fn(transaction);
    const db = { transaction: wrapped as Db["transaction"], select: outside, delete: outside, update: outside };
    return { repository: createDrizzleAccountRepository({ getDb: async () => db }), wrapped,
      pending, committed, read, outside, rollbacks: () => rollbacks };
  }
  it("usa somente uma transação e preserva os comandos de billing e WhatsApp", async () => {
    const m = stub();
    await m.repository.purgeUserData(41);
    expect(m.wrapped).toHaveBeenCalledTimes(1);
    expect(m.read).toHaveBeenCalledTimes(1);
    expect(m.outside).not.toHaveBeenCalled();
    expect(m.committed).toEqual(first);
    expect(m.rollbacks()).toBe(0);
  });
  it("propaga a falha no último delete e não confirma alterações anteriores", async () => {
    const error = new Error("FK impede exclusão de users");
    const m = stub(error);
    await expect(m.repository.purgeUserData(41)).rejects.toBe(error);
    expect(m.outside).not.toHaveBeenCalled();
    expect(m.wrapped).toHaveBeenCalledTimes(1);
    expect(m.rollbacks()).toBe(1);
    expect(m.committed).toEqual([]);
    expect(m.pending).toEqual([]);
  });
});
