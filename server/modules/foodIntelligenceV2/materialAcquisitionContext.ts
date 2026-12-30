/** Owner-scoped, read-only adapter for the inactive material acquisition.
 * Repository null means unavailable, not an empty user history. Context never
 * becomes evidence of a current food occurrence or its consumed quantity.
 */
import type { WhatsappContextMemoryEntry } from "../whatsapp/contextMemory";
import type { HabitsRepository } from "../../repositories/habitsRepository";
import type { FoodOperationEnvelope } from "./schemas";
import { FOOD_CONTEXT_SOURCE_NAMES } from "./contracts";
import { z } from "zod";
const contextSourceNames = z.enum(FOOD_CONTEXT_SOURCE_NAMES).enum;

type ContextSources = FoodOperationEnvelope["contextSources"];
type ContextEntry = {
  ownerUserId: number;
  sourceRef: string;
  occurredAt: number;
  expiresAt: number | null;
  /** Bounded context guidance, never an observation. */
  content: string;
  conversationRef?: string;
  turnRef?: string;
};
export type MaterialContextScope = {
  ownerUserId: number; traceId: string; conversationRef: string; turnRef: string;
};
type Pass = { entries: ContextEntry[] | null; nonApplicable?: boolean };
export type MaterialContextReader = Readonly<{
  readSource(source: keyof ContextSources, scope: MaterialContextScope, at: Date, turnAt: Date): Promise<Pass>;
}>;

export function createMaterialContextReader(deps: {
  habits: Pick<HabitsRepository, "findRawByUserId">;
  loadPreferences(ownerUserId: number): Promise<WhatsappContextMemoryEntry[] | null>;
  // Must be a repository read authorized against the actual conversation and
  // current turn. Owner-keyed ephemeral memory is not such a read.
  readPreviousTurn?(scope: MaterialContextScope, at: Date, turnAt: Date): Promise<ContextEntry[] | null>;
}): MaterialContextReader {
  const readHabits = deps.habits.findRawByUserId.bind(deps.habits);
  const readPreferences = deps.loadPreferences.bind(deps);
  const readPrevious = deps.readPreviousTurn?.bind(deps);
  return {
    async readSource(source, scope, at, turnAt) {
      const { ownerUserId } = scope;
      switch (source) {
        case "previousMessage": {
          return { entries: readPrevious ? await readPrevious(scope, at, turnAt) : null };
        }
        case "preferences": {
          const entries = await readPreferences(ownerUserId);
          if (entries === null) return { entries: null };
          // Only active, owner-bound, explicitly authored individual context;
          // never use a habit or a global/AI hypothesis as a preference.
          return { entries: entries.flatMap(entry => {
            if (entry.userId !== ownerUserId) throw new TypeError("context-owner-mismatch");
            const expiresAt = entry.expiresAt === null ? null : Date.parse(entry.expiresAt);
            // Retain an explicitly expired record as expired disposition only;
            // it is not eligible for prompt guidance.
            if (entry.scope !== "individual" || entry.status !== "active" &&
                !(entry.status === "expired" && expiresAt !== null && expiresAt <= at.getTime()) ||
                entry.replacedByMemoryId || !["feedback", "review", "manual"].includes(entry.source.sourceType) ||
                entry.appliesToIntents.length > 0 && !entry.appliesToIntents.includes("add_foods_to_meal"))
              return [];
            const occurredAt = Date.parse(entry.updatedAt);
            if (!Number.isFinite(occurredAt) || expiresAt !== null && !Number.isFinite(expiresAt))
              return [];
            return [{ ownerUserId, sourceRef: `preference:${entry.id}`, occurredAt, expiresAt,
              content: `${entry.key}: ${entry.value}` }];
          }) };
        }
        case "recentHistory": {
          const rows = await readHabits(ownerUserId);
          if (rows === null) return { entries: null };
          return { entries: rows.map(row => {
            if (row.userId !== ownerUserId) throw new TypeError("context-owner-mismatch");
            return { ownerUserId, sourceRef: `habit:${row.id}`, occurredAt: new Date(row.lastSeenAt).getTime(),
              expiresAt: null, content: `${row.foodName} | frequência: ${row.occurrenceCount}` };
          }) };
        }
      }
    },
  };
}

export async function readMaterialContext(reader: MaterialContextReader, scope: MaterialContextScope, at: Date, turnAt: Date) {
  const read = reader.readSource.bind(reader);
  const { ownerUserId } = scope;
  const time = at.getTime();
  const cutoff = turnAt.getTime();
  const keys = FOOD_CONTEXT_SOURCE_NAMES;
  const result = await Promise.all(keys.map(async key => {
    let pass: Pass;
    try { pass = structuredClone(await read(key, { ...scope }, new Date(time), new Date(cutoff))); }
    catch { return { key, disposition: { status: "unavailable", reason: "context_read_failed", sourceRef: null } as const, guidance: [] }; }
    if (pass.nonApplicable) return { key, disposition: { status: "not_applicable", reason: "context_not_applicable", sourceRef: null } as const, guidance: [] };
    if (pass.entries === null) return { key, disposition: { status: "unavailable", reason: "context_read_unavailable", sourceRef: null } as const, guidance: [] };
    const entries = pass.entries;
    if (entries.some(item => item.ownerUserId !== ownerUserId ||
      key === contextSourceNames.previousMessage && (item.conversationRef !== scope.conversationRef ||
        !item.turnRef || item.turnRef === scope.turnRef || item.occurredAt >= cutoff) ||
      !Number.isFinite(item.occurredAt) ||
      item.occurredAt > cutoff || item.expiresAt !== null && !Number.isFinite(item.expiresAt) ||
      !item.sourceRef || item.sourceRef.includes("://") || item.sourceRef.length > 512))
      return { key, disposition: { status: "unavailable", reason: "context_scope_invalid", sourceRef: null } as const, guidance: [] };
    const current = entries.filter(item => item.expiresAt === null || item.expiresAt > time)
      .sort((a, b) => b.occurredAt - a.occurredAt).slice(0, 8);
    if (!current.length) return { key, disposition: {
      status: entries.length ? "expired" : "absent", reason: entries.length ? "context_expired" : "context_empty", sourceRef: null,
    } as const, guidance: [] };
    return { key, disposition: { status: "available", reason: null, sourceRef: current[0].sourceRef } as const,
      guidance: current.map(item => ({ sourceRef: item.sourceRef, content: item.content.slice(0, 240) })) };
  }));
  // Preserve individual source dispositions. Guidance is strictly separate from
  // the original current-turn sources and cannot supply names, spans or amounts.
  const contextSources = Object.fromEntries(result.map(item => [item.key, item.disposition])) as ContextSources;
  return { contextSources, guidance: result.flatMap(item => item.guidance.map(guide => ({ source: item.key, ...guide }))) };
}
