import { eq, inArray } from "drizzle-orm";
import type { drizzle } from "drizzle-orm/mysql2";
import { billingEntitlements } from "../../drizzle/billing-schema";
import {
  appSecrets,
  dailySummaries,
  exercises,
  foodCatalog,
  foodFavorites,
  habitMemories,
  inferenceLogs,
  mealFavorites,
  mealInferences,
  mealItems,
  mealMedia,
  meals,
  userBadges,
  userGamificationSettings,
  userPreferences,
  userProfiles,
  userRestrictions,
  users,
  waterGoals,
  waterLogs,
  weightEntries,
  whatsappConnections,
} from "../../drizzle/schema";

type DbProvider = () => Promise<Pick<ReturnType<typeof drizzle>, "transaction"> | null>;

export type AccountRepository = {
  purgeUserData(userId: number): Promise<void>;
};

export function createDrizzleAccountRepository(deps: {
  getDb: DbProvider;
}): AccountRepository {
  return {
    async purgeUserData(userId) {
      const db = await deps.getDb();
      if (!db) throw new Error("DATABASE_UNAVAILABLE");

      // A late FK error (including from V2) must not leave the account partly purged.
      await db.transaction(async tx => {
        const mealIdsForUser = tx
          .select({ id: meals.id })
          .from(meals)
          .where(eq(meals.userId, userId));
        await tx
          .delete(mealItems)
          .where(inArray(mealItems.mealId, mealIdsForUser));
        await tx
          .delete(mealMedia)
          .where(inArray(mealMedia.mealId, mealIdsForUser));
        await tx.delete(mealInferences).where(eq(mealInferences.userId, userId));
        await tx.delete(inferenceLogs).where(eq(inferenceLogs.userId, userId));
        await tx.delete(foodFavorites).where(eq(foodFavorites.userId, userId));
        await tx.delete(mealFavorites).where(eq(mealFavorites.userId, userId));
        await tx.delete(habitMemories).where(eq(habitMemories.userId, userId));
        await tx.delete(dailySummaries).where(eq(dailySummaries.userId, userId));
        await tx.delete(exercises).where(eq(exercises.userId, userId));
        await tx.delete(waterLogs).where(eq(waterLogs.userId, userId));
        await tx.delete(waterGoals).where(eq(waterGoals.userId, userId));
        await tx.delete(weightEntries).where(eq(weightEntries.userId, userId));
        await tx
          .delete(userPreferences)
          .where(eq(userPreferences.userId, userId));
        await tx
          .delete(userRestrictions)
          .where(eq(userRestrictions.userId, userId));
        await tx.delete(userBadges).where(eq(userBadges.userId, userId));
        await tx
          .delete(userGamificationSettings)
          .where(eq(userGamificationSettings.userId, userId));
        await tx
          .delete(whatsappConnections)
          .where(eq(whatsappConnections.userId, userId));
        // Remove concessões patrocinadas antes de excluir o patrocinador. Os demais
        // registros de billing ligados ao próprio titular usam cascades testados.
        await tx
          .delete(billingEntitlements)
          .where(eq(billingEntitlements.sponsorUserId, userId));
        await tx
          .update(foodCatalog)
          .set({ createdByUserId: null })
          .where(eq(foodCatalog.createdByUserId, userId));
        await tx
          .update(appSecrets)
          .set({ updatedByUserId: null })
          .where(eq(appSecrets.updatedByUserId, userId));
        await tx.delete(userProfiles).where(eq(userProfiles.userId, userId));
        await tx.delete(meals).where(eq(meals.userId, userId));
        // Não apaga explicitamente whatsappConversations/whatsappConversationMessages/
        // whatsappConversationSummaries/whatsappMessageDomainLinks/whatsappPendingOperations
        // (issue #767): todas têm FK com ON DELETE CASCADE até users.id, garantido e
        // testado estaticamente em accountRepository.test.ts. Duplicar os deletes aqui
        // adicionaria manutenção sem adicionar segurança.
        await tx.delete(users).where(eq(users.id, userId));
      });
    },
  };
}
