import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { aliasLookupResult, personalAliasValidityCases } from "./personalAliasValidity.test.fixture";
import { getDb } from "../../db";
import { createFoodV2KnowledgeRepository } from "./repository";
import { readThroughGovernedKnowledge } from "./knowledgeRead";
import type { FoodSourceGrant } from "./sourceGrants";

vi.mock("../../db", () => ({ getDb: vi.fn() }));

const now = new Date("2026-10-21T12:00:00Z");
const grant: FoodSourceGrant = {
  sourceVersion: "v1", status: "approved", allowRead: 1, allowPersistEvidence: 1,
  allowGlobalPublication: 1, licenseReference: "https://manufacturer.example/license",
  approvalReference: "approved:1", approvedAt: new Date("2026-10-20T12:00:00Z"),
  validUntil: null, revokedAt: null, retentionDays: 30,
};
const source = { id: 7, version: "v1", sourceUrl: "https://manufacturer.example" };
const request = {
  normalizedName: "meu pao", userId: 41, brand: null, barcode: null,
  policyVersion: "p1", resolverVersion: "v2", now,
};

const evidenceCandidate = {
  sourceId: 7, sourceReference: "https://manufacturer.example/products/sku-1",
  identity: { name: request.normalizedName },
  nutrition: { caloriesKcal: 200, proteinG: 8, carbG: 37, fatG: 2,
    basisQuantity: 100, basisUnit: "g" as const },
};


/** Use the actual repository adapter with a deterministic Drizzle result
 * queue; an incorrect read order or extra ungoverned query breaks the fixture. */
type TestPage = unknown[] | ((query: ReturnType<MySqlDialect["sqlToQuery"]>) => unknown[]);
function installResults(...pages: TestPage[]) {
  const selects = vi.fn(() => {
    const where = vi.fn().mockReturnThis();
    return {
      from() { return this; },
      innerJoin() { return this; },
      leftJoin() { return this; },
      where,
      limit: vi.fn(async () => {
        if (!pages.length) throw new Error("Unexpected governed query");
        const page = pages.shift();
        return typeof page === "function"
          ? page(new MySqlDialect().sqlToQuery(where.mock.calls[0][0])) : page;
      }),
    };
  });
  vi.mocked(getDb).mockResolvedValue({ select: selects } as never);
  return selects;
}

function grantRow(current: FoodSourceGrant) {
  return { grant: current, approvedAtMs: current.approvedAt?.getTime() ?? null,
    validUntilMs: current.validUntil?.getTime() ?? null, revokedAtMs: current.revokedAt?.getTime() ?? null };
}

function installEvidenceTransaction(options: {
  sourceUrl: string;
  currentGrant?: FoodSourceGrant;
  clocks?: number[];
  existing?: { capturedAtMs: number; retentionUntilMs: number; overrides?: Record<string, unknown> };
  readBack?: (written: Record<string, unknown>) => Record<string, unknown>;
}) {
  const initialClock = now.getTime();
  const clocks = [...(options.clocks ?? [initialClock, initialClock])];
  const trace: string[] = [];
  const reads = ["source", "grant", "existing", "evidence"];
  const payloadJson = JSON.stringify({ status: "provisional", sourceVersion: "v1",
    sourceReference: evidenceCandidate.sourceReference, resolverVersion: request.resolverVersion,
    policyVersion: request.policyVersion, nutrition: evidenceCandidate.nutrition, identity: evidenceCandidate.identity });
  const contentHash = createHash("sha256").update(payloadJson).digest("hex");
  const subjectKey = "v2cache:" + createHash("sha256").update(JSON.stringify({
    u: request.userId, n: request.normalizedName, b: request.brand, e: request.barcode,
    resolver: request.resolverVersion, policy: request.policyVersion,
  })).digest("hex");
  let stored: Record<string, unknown> | undefined = options.existing ? {
    id: 10, ownerUserId: request.userId, subjectKey, contentHash, sourceId: evidenceCandidate.sourceId,
    evidenceType: "external_source", sourceReference: evidenceCandidate.sourceReference, payloadJson,
    capturedAtMs: options.existing.capturedAtMs, retentionUntilMs: options.existing.retentionUntilMs,
    ...options.existing.overrides,
  } : undefined;
  const before = stored && { ...stored };
  const getEpoch = (value: unknown) => {
    const query = new MySqlDialect().sqlToQuery(value as Parameters<MySqlDialect["sqlToQuery"]>[0]);
    expect(query.sql).toBe("FROM_UNIXTIME(?)");
    expect(query.params).toHaveLength(1);
    return Number(query.params[0]) * 1000;
  };
  const insert = vi.fn(() => ({ async values(values: Record<string, unknown>) {
    trace.push("stage");
    expect(stored).toBeUndefined();
    stored = { ...values, id: 10, capturedAtMs: getEpoch(values.capturedAt), retentionUntilMs: getEpoch(values.retentionUntil) };
  } }));
  const update = vi.fn(() => ({ set(values: Record<string, unknown>) {
    expect(Object.keys(values)).toEqual(["retentionUntil"]);
    return { async where() {
      trace.push("cap");
      if (!stored) throw new Error("cannot cap an absent row");
      const next = getEpoch(values.retentionUntil);
      expect(next).toBeLessThan(Number(stored.retentionUntilMs));
      stored = { ...stored, retentionUntilMs: next };
    } };
  } }));
  const transaction = vi.fn(async (work: (tx: unknown) => Promise<unknown>) => {
    trace.push("begin");
    try {
      const result = await work({
        select: vi.fn(() => ({
          from() { return this; }, where() { return this; }, limit() { return this; },
          async for(lock: string) {
            expect(lock).toBe("update");
            const get = reads.shift();
            trace.push(`lock:${get}`);
            if (get === "source") return [{ ...source, sourceUrl: options.sourceUrl }];
            if (get === "grant") return [grantRow(options.currentGrant ?? grant)];
            if (get === "existing") return stored ? [{ ...stored }] : [];
            if (get === "evidence") return stored ? [options.readBack?.({ ...stored }) ?? { ...stored }] : [];
            throw new Error("unexpected locked read");
          },
        })),
        execute: vi.fn(async () => {
          trace.push("clock");
          const value = clocks.shift();
          if (value === undefined) throw new Error("unexpected clock read");
          return [[{ evidence_now_ms: String(value) }], [{ name: "evidence_now_ms" }]];
        }),
        insert, update,
      });
      trace.push("commit");
      return result;
    } catch (error) {
      trace.push("rollback");
      stored = before;
      throw error;
    }
  });
  const outsideRead = vi.fn(() => { throw new Error("unexpected unlocked grant read"); });
  vi.mocked(getDb).mockResolvedValue({ transaction, select: outsideRead } as never);
  return { trace, insert, update, transaction, outsideRead, stored: () => stored };
}

/** Commercial evidence fixtures must prove their nutrient assertions, not just
 * carry a nonempty digest that the real repository now correctly rejects. */
function commercialLabelEvidence(
  mapping: { foodVariantId: number; sourceId: number; sourceItemCode: string; sourceUrl: string },
  nutrition: { caloriesKcal: number; proteinG: number; carbG: number; fatG: number;
    basisQuantity: number; basisUnit: string },
  sourceVersion = "v1",
) {
  const payload = {
    foodVariantId: mapping.foodVariantId, sourceId: mapping.sourceId,
    sourceItemCode: mapping.sourceItemCode, sourceReference: mapping.sourceUrl,
    sourceVersion, nutrition,
  };
  return {
    foodVariantId: mapping.foodVariantId, sourceId: mapping.sourceId, ownerUserId: null,
    evidenceType: "nutrition_label", sourceReference: mapping.sourceUrl,
    payloadJson: JSON.stringify(payload),
    contentHash: createHash("sha256").update(JSON.stringify(payload)).digest("hex"),
    retentionUntil: new Date("2026-11-21T12:00:00Z"),
  };
}

beforeEach(() => { vi.resetAllMocks(); });

describe("B2 actual repository governed read", () => {
  it("resolves user-confirmed commercial aliases without brand repetition", async () => {
    const nutrition = {
      caloriesKcal: 250, proteinG: 9, carbG: 48, fatG: 3,
      basisQuantity: 100, basisUnit: "g",
    };
    const mapping = {
      id: 9, status: "active", foodVariantId: 22, sourceId: 7,
      sourceItemCode: "SKU-1", sourceUrl: "https://manufacturer.example/products/sku-1",
    };
    const evidence = commercialLabelEvidence(mapping, nutrition);
    const select = installResults(
      [{ id: 22 }],                 // confirmed alias points to SKU 22
      [{ id: 99 }],                 // homonymous exact name points elsewhere
      [],                           // unrelated global alias
      [{ id: 99 }],                 // generic would also match if alias lost
      [{ variant: { id: 22, status: "active", governanceStatus: "verified",
          variantType: "branded", displayName: "Panco integral" },
        family: { id: 4, status: "active", scope: "global", ownerUserId: null },
        brand: { name: "Panco" } }],
      [{ id: 10, currentSlot: 1, status: "verified", sourceId: 7, sourceVersion: "v1",
        foodVariantSourceId: mapping.id, validFrom: null, validTo: null, ...nutrition }],
      [{ source, grant }],
      [mapping],
      [evidence],
      [],                           // portions
    );
    const result = await createFoodV2KnowledgeRepository().readLocal(request);
    expect(result).toMatchObject({
      kind: "match", matchingEvidence: "personal_alias",
      variantId: 22, governanceStatus: "verified",
      sourceReference: mapping.sourceUrl,
    });
    expect(result).not.toHaveProperty("knowledgeValidity");
    const query = new MySqlDialect().sqlToQuery(select.mock.results[0].value.where.mock.calls[0][0]);
    expect(query.sql).toContain("`user_food_aliases`.`user_id` = ?");
    expect(query.sql).toContain("`user_food_aliases`.`normalized_alias` = ?");
    expect(query.sql).toContain("`user_food_aliases`.`source` = ?");
    expect(query.sql).toContain("`user_food_aliases`.`status` = ?");
    expect(query.sql).toContain("`user_food_aliases`.`current_slot` = ?");
    expect(query.sql).toContain("`user_food_aliases`.`revoked_at` is null");
    expect(query.sql).toContain("`user_food_aliases`.`confirmed_at` is not null");
    expect(query.sql).toContain("`user_food_aliases`.`confirmed_at` <= ?");
    expect(query.params).toEqual([41, "meu pao", "user_confirmed", "active", 1, "2026-10-21 12:00:00.000"]);
  });


  it.each(personalAliasValidityCases)("uses name alias only when authorized: %s", async (_case, alias, allowed) => {
    const nutrition = { caloriesKcal: 250, proteinG: 9, carbG: 48, fatG: 3,
      basisQuantity: 100, basisUnit: "g" };
    const select = installResults(
      query => aliasLookupResult(query, alias), [], [], [],
      [{ variant: { id: 22, status: "active", governanceStatus: "verified",
          variantType: "generic", displayName: "pao integral" },
        family: { id: 4, status: "active", scope: "user", ownerUserId: 41 }, brand: null }],
      [{ id: 10, currentSlot: 1, status: "verified", sourceId: 7, sourceVersion: "v1",
        foodVariantSourceId: null, validFrom: null, validTo: null, ...nutrition }],
      [{ source, grant }], [],
    );
    const result = await createFoodV2KnowledgeRepository().readLocal(request);
    expect(result).toMatchObject(allowed
      ? { kind: "match", matchingEvidence: "personal_alias", variantId: 22 }
      : { kind: "miss", reason: "not_found" });
    expect(select).toHaveBeenCalledTimes(allowed ? 8 : 4);
  });

  it("still allows independently governed exact identity when an alias is not yet confirmed", async () => {
    const futureAlias = personalAliasValidityCases[3][1];
    const select = installResults(
      query => aliasLookupResult(query, futureAlias), [{ id: 23 }], [], [],
      [{ variant: { id: 23, status: "active", governanceStatus: "verified",
          variantType: "generic", displayName: "meu pao" },
        family: { id: 4, status: "active", scope: "user", ownerUserId: 41 }, brand: null }],
      [{ id: 10, currentSlot: 1, status: "verified", sourceId: 7, sourceVersion: "v1",
        foodVariantSourceId: null, validFrom: null, validTo: null,
        caloriesKcal: 250, proteinG: 9, carbG: 48, fatG: 3, basisQuantity: 100, basisUnit: "g" }],
      [{ source, grant }], [],
    );
    expect(await createFoodV2KnowledgeRepository().readLocal(request))
      .toMatchObject({ kind: "match", matchingEvidence: "exact_variant", variantId: 23 });
    expect(select).toHaveBeenCalledTimes(8);
  });

  it("AUD-1302-022: a revoked personal alias never falls through to homonymous macros", async () => {
    const nutrition = {
      caloriesKcal: 250, proteinG: 9, carbG: 48, fatG: 3,
      basisQuantity: 100, basisUnit: "g",
    };
    const select = installResults(
      [{ id: 22 }], // User confirmed SKU variant 22
      [{ id: 99 }], // Same name, unrelated generic variant 99
      [], [{ id: 99 }],
      [{ variant: { id: 22, status: "active", governanceStatus: "verified",
          variantType: "branded", displayName: "Panco integral" },
        family: { id: 4, status: "active", scope: "global", ownerUserId: null },
        brand: { name: "Panco" } }],
      [{ id: 10, currentSlot: 1, status: "verified", sourceId: 7, sourceVersion: "v1",
        foodVariantSourceId: null, validFrom: null, validTo: null, ...nutrition }],
      [{ source, grant: { ...grant, status: "revoked", revokedAt: now } }],
    );
    const external = vi.fn();
    expect(await readThroughGovernedKnowledge(request,
      createFoodV2KnowledgeRepository(), external))
      .toEqual({ kind: "miss", reason: "no_governed_profile" });
    expect(select).toHaveBeenCalledTimes(7);
    expect(external).not.toHaveBeenCalled();
  });

  it("AUD-1302-022: retired personal variant cannot fall back to unrelated nutrition", async () => {
    const select = installResults(
      [{ id: 22 }], [{ id: 99 }], [], [{ id: 99 }],
      [{ variant: { id: 22, status: "active", governanceStatus: "revoked",
          variantType: "branded", displayName: "Panco integral" },
        family: { id: 4, status: "active", scope: "global", ownerUserId: null },
        brand: { name: "Panco" } }],
    );
    const external = vi.fn();
    expect(await readThroughGovernedKnowledge(request,
      createFoodV2KnowledgeRepository(), external))
      .toEqual({ kind: "miss", reason: "no_governed_profile" });
    expect(external).not.toHaveBeenCalled();
    expect(select).toHaveBeenCalledTimes(5); // no homonym or profile read
  });

  it("AUD-1302-022: two confirmed identities stay ambiguous even if one is unusable", async () => {
    const select = installResults(
      [{ id: 22 }, { id: 99 }], // conflicting confirmations
      [{ id: 99 }], [], [{ id: 99 }],
    );
    expect(await createFoodV2KnowledgeRepository().readLocal(request))
      .toEqual({ kind: "conflict", reason: "multiple_identities" });
    expect(select).toHaveBeenCalledTimes(4);
  });

  it("denies globally visible profiles from read-only sources", async () => {
    const mapping = {
      id: 9, status: "active", foodVariantId: 22, sourceId: 7,
      sourceItemCode: "SKU-1", sourceUrl: "https://manufacturer.example/products/sku-1",
    };
    const evidence = {
      foodVariantId: 22, sourceId: 7, ownerUserId: null,
      evidenceType: "nutrition_label", sourceReference: mapping.sourceUrl,
      contentHash: "proof", retentionUntil: new Date("2026-11-21T12:00:00Z"),
    };
    installResults(
      [{ id: 22 }], [],
      [{ variant: { id: 22, status: "active", governanceStatus: "verified",
          variantType: "branded", displayName: "Panco" },
        family: { id: 4, status: "active", scope: "global", ownerUserId: null },
        brand: { name: "Panco" } }],
      [{ id: 10, currentSlot: 1, status: "verified", sourceId: 7, sourceVersion: "v1",
        foodVariantSourceId: mapping.id, validFrom: null, validTo: null,
        caloriesKcal: 200, proteinG: 8, carbG: 37, fatG: 2, basisQuantity: 100, basisUnit: "g" }],
      [{ source, grant: { ...grant, allowGlobalPublication: 0 } }],
      [mapping], [evidence], [],
    );
    expect(await createFoodV2KnowledgeRepository().readLocal({ ...request, brand: "Panco" }))
      .toEqual({ kind: "miss", reason: "not_found" });
  });

  it("allows a personally scoped food with read-only source authorization", async () => {
    const nutrition = {
      caloriesKcal: 210, proteinG: 8, carbG: 37, fatG: 2,
      basisQuantity: 100, basisUnit: "g",
    };
    const mapping = {
      id: 9, status: "active", foodVariantId: 22, sourceId: 7,
      sourceItemCode: "SKU-1", sourceUrl: "https://manufacturer.example/products/sku-1",
    };
    installResults(
      [{ id: 22 }], [],
      [{ variant: { id: 22, status: "active", governanceStatus: "verified",
          variantType: "branded", displayName: "Panco pessoal" },
        family: { id: 4, status: "active", scope: "user", ownerUserId: 41 },
        brand: { name: "Panco" } }],
      [{ id: 10, currentSlot: 1, status: "verified", sourceId: 7, sourceVersion: "v1",
        foodVariantSourceId: mapping.id, validFrom: null, validTo: null,
        ...nutrition }],
      [{ source, grant: { ...grant, allowGlobalPublication: 0 } }],
      [mapping],
      [commercialLabelEvidence(mapping, nutrition)],
      [],
    );
    expect(await createFoodV2KnowledgeRepository().readLocal({ ...request, brand: "Panco" }))
      .toMatchObject({ kind: "match", variantId: 22, nutrition: { caloriesKcal: 210 } });
  });

  it("AUD-1302-021: owner's exact private SKU label is readable but stays provisional", async () => {
    const nutrition = {
      caloriesKcal: 210, proteinG: 8, carbG: 37, fatG: 2,
      basisQuantity: 100, basisUnit: "g" as const,
    };
    const mapping = {
      id: 9, status: "active", foodVariantId: 22, sourceId: 7,
      sourceItemCode: "SKU-1", sourceUrl: "https://manufacturer.example/products/sku-1",
    };
    const evidence = { ...commercialLabelEvidence(mapping, nutrition), ownerUserId: 41 };
    const rows = () => [
      [{ id: 22 }], [], // exact variant and global alias
      [{ variant: { id: 22, status: "active", governanceStatus: "verified",
        variantType: "branded", displayName: "Meu Panco" },
        family: { id: 4, status: "active", scope: "user", ownerUserId: 41 },
        brand: { name: "Panco" } }],
      [{ id: 10, currentSlot: 1, status: "verified", sourceId: 7, sourceVersion: "v1",
        foodVariantSourceId: mapping.id, validFrom: null, validTo: null, ...nutrition }],
      [{ source, grant: { ...grant, allowGlobalPublication: 0 } }],
      [mapping], [evidence], [],
    ];
    installResults(...rows());
    const personal = await createFoodV2KnowledgeRepository().readLocal({ ...request, brand: "Panco" });
    expect(personal).toMatchObject({ kind: "match", variantId: 22,
      governanceStatus: "provisional", nutrition: { caloriesKcal: 210 } });
    installResults(...rows());
    expect(await createFoodV2KnowledgeRepository().readLocal({ ...request, userId: 42, brand: "Panco" }))
      .toEqual({ kind: "miss", reason: "not_found" });
    installResults(...rows());
    expect(await createFoodV2KnowledgeRepository().readLocal({ ...request, userId: null, brand: "Panco" }))
      .toEqual({ kind: "miss", reason: "not_found" });
  });

  it("does not publish a global alias licensed only for source reading", async () => {
    installResults(
      [], // no exact variant
      [{ foodId: 4, foodVariantId: 22, governanceStatus: "verified", sourceId: 7, sourceVersion: "v1" }],
      [{ source, grant: { ...grant, allowGlobalPublication: 0 } }],
      [], // no generic family
    );
    expect(await createFoodV2KnowledgeRepository().readLocal({ ...request, userId: null }))
      .toEqual({ kind: "miss", reason: "not_found" });
  });

  it("rejects a public barcode identity when its own source has read-only permission", async () => {
    // Reading the barcode source is allowed, but its global publication is
    // not: the reader must revalidate that grant before loading nutrition.
    const readOnly = { ...grant, allowGlobalPublication: 0 };
    const reference = "https://manufacturer.example/products/sku-1";
    const proofPayload = {
      barcode: "7890000000001", foodVariantId: 22, sourceId: 7,
      sourceItemCode: "SKU-1", sourceReference: reference,
      sourceVersion: "v1",
    };
    const contentHash = createHash("sha256").update(JSON.stringify(proofPayload)).digest("hex");
    const selects = installResults(
      [{ foodVariantId: 22, status: "active", sourceId: 7, evidenceId: 17 }],
      [{ source: { ...source, sourceUrl: reference }, grant: readOnly }], // initial read permission
      [{ id: 17, sourceId: 7, foodVariantId: 22, ownerUserId: null,
        evidenceType: "barcode", retentionUntil: new Date("2026-11-21T12:00:00Z"),
        sourceReference: reference, payloadJson: JSON.stringify(proofPayload), contentHash }],
      [{ foodVariantId: 22, sourceId: 7, sourceItemCode: "SKU-1",
        sourceUrl: reference, status: "active" }], // exact authorized SKU proof
      [{ variant: { id: 22, status: "active", governanceStatus: "verified",
          variantType: "generic", displayName: "Pao", normalizedName: "pao" },
        family: { id: 4, status: "active", scope: "global", ownerUserId: null,
          normalizedName: "meu pao" },
        brand: null }],
      [{ source, grant: readOnly }], // public identity permission: denied
    );
    expect(await createFoodV2KnowledgeRepository().readLocal({
      ...request, barcode: "7890000000001",
    })).toEqual({ kind: "miss", reason: "incompatible_evidence" });
    expect(selects).toHaveBeenCalledTimes(6); // reaches the global source grant denial
  });

  it("does not persist against a stale grant when the current locked grant is revoked", async () => {
    const candidate = {
      sourceId: 7, sourceReference: "https://manufacturer.example/products/sku-1",
      identity: { name: request.normalizedName },
      nutrition: { caloriesKcal: 200, proteinG: 8, carbG: 37, fatG: 2,
        basisQuantity: 100, basisUnit: "g" as const },
    };
    const currentSource = { ...source, sourceUrl: candidate.sourceReference };
    const currentGrant: FoodSourceGrant = { ...grant, status: "revoked", revokedAt: now };
    let written: Record<string, unknown> = {};
    let unlockedReads = 0;
    const insert = vi.fn(() => ({ values(values: Record<string, unknown>) {
      written = values;
      return { async onDuplicateKeyUpdate() {} };
    } }));
    const lockedRows = [[currentSource], [grantRow(currentGrant)]];
    const transaction = vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work({
      select: () => ({ from() { return this; }, where() { return this; }, limit() { return this; },
        async for(mode: string) { expect(mode).toBe("update"); return lockedRows.shift() ?? []; } }),
      execute: async () => [[{ evidence_now_ms: String(now.getTime()) }], [{ name: "evidence_now_ms" }]],
      insert,
    }));
    // Nonlocking reads expose the earlier approved snapshot. The current
    // locking read observes the revocation before the writer is admitted.
    vi.mocked(getDb).mockResolvedValue({ transaction, insert,
      select: () => ({ from() { return this; }, innerJoin() { return this; }, where() { return this; },
        async limit() { return ++unlockedReads === 1 ? [{ source: currentSource, grant }] : [written]; } }),
    } as never);
    expect(await createFoodV2KnowledgeRepository().stagePendingEvidence(request, candidate)).toBe(false);
    expect(transaction).toHaveBeenCalledOnce();
    expect(insert).not.toHaveBeenCalled();
    expect(unlockedReads).toBe(0);
  });

  it("does not renew the first-capture retention on duplicate external evidence", async () => {
    const candidate = {
      sourceId: 7, sourceReference: "https://manufacturer.example/products/sku-1",
      identity: { name: request.normalizedName },
      nutrition: { caloriesKcal: 200, proteinG: 8, carbG: 37, fatG: 2,
        basisQuantity: 100, basisUnit: "g" as const },
    };
    const oldDeadline = now.getTime() - 1000;
    const mock = installEvidenceTransaction({ sourceUrl: candidate.sourceReference,
      existing: { capturedAtMs: now.getTime() - 86_400_000, retentionUntilMs: oldDeadline } });
    expect(await createFoodV2KnowledgeRepository().stagePendingEvidence(request, candidate)).toBe(false);
    expect(mock.insert).not.toHaveBeenCalled();
    expect(mock.update).not.toHaveBeenCalled();
    expect(mock.stored()?.retentionUntilMs).toBe(oldDeadline);
    expect(mock.trace.at(-1)).toBe("commit");
  });


  it("does not insert evidence when the current source version is not authorized", async () => {
    const mock = installEvidenceTransaction({ sourceUrl: evidenceCandidate.sourceReference,
      currentGrant: { ...grant, sourceVersion: "other" } });
    expect(await createFoodV2KnowledgeRepository().stagePendingEvidence(request, evidenceCandidate)).toBe(false);
    expect(mock.insert).not.toHaveBeenCalled();
  });

  it("rolls back when the grant expires while persisting the evidence", async () => {
    const mock = installEvidenceTransaction({ sourceUrl: evidenceCandidate.sourceReference,
      currentGrant: { ...grant, validUntil: new Date(now.getTime() + 1) },
      clocks: [now.getTime(), now.getTime() + 1] });
    expect(await createFoodV2KnowledgeRepository().stagePendingEvidence(request, evidenceCandidate)).toBe(false);
    expect(mock.insert).toHaveBeenCalledOnce();
    expect(mock.trace).toEqual(["begin", "lock:source", "lock:grant", "clock", "lock:existing", "stage", "lock:evidence", "clock", "rollback"]);
  });

  it("does not commit a new evidence row that expires before the final check", async () => {
    const mock = installEvidenceTransaction({ sourceUrl: evidenceCandidate.sourceReference,
      currentGrant: { ...grant, retentionDays: 1 }, clocks: [now.getTime(), now.getTime() + 86_400_000] });
    expect(await createFoodV2KnowledgeRepository().stagePendingEvidence(request, evidenceCandidate)).toBe(false);
    expect(mock.insert).toHaveBeenCalledOnce();
    expect(mock.trace.at(-1)).toBe("rollback");
    expect(mock.stored()).toBeUndefined();
  });

  it("rolls back an unproven write rather than returning false after commit", async () => {
    const mock = installEvidenceTransaction({ sourceUrl: evidenceCandidate.sourceReference,
      readBack: row => ({ ...row, payloadJson: "invalid" }) });
    expect(await createFoodV2KnowledgeRepository().stagePendingEvidence(request, evidenceCandidate)).toBe(false);
    expect(mock.insert).toHaveBeenCalledOnce();
    expect(mock.trace.at(-1)).toBe("rollback");
    expect(mock.trace).not.toContain("commit");
  });

  it("persists authorized evidence and confirms it within the same transaction", async () => {
    const mock = installEvidenceTransaction({ sourceUrl: evidenceCandidate.sourceReference });
    expect(await createFoodV2KnowledgeRepository().stagePendingEvidence(request, evidenceCandidate)).toBe(true);
    expect(mock.trace).toEqual(["begin", "lock:source", "lock:grant", "clock", "lock:existing", "stage", "lock:evidence", "clock", "commit"]);
    expect(mock.outsideRead).not.toHaveBeenCalled();
  });

  it("commits a legitimate cap-only reduction even when the shortened duplicate is already expired", async () => {
    const originalCapture = now.getTime() - 2 * 86_400_000;
    const mock = installEvidenceTransaction({ sourceUrl: evidenceCandidate.sourceReference,
      currentGrant: { ...grant, retentionDays: 1 },
      existing: { capturedAtMs: originalCapture, retentionUntilMs: originalCapture + 30 * 86_400_000 } });
    expect(await createFoodV2KnowledgeRepository().stagePendingEvidence(request, evidenceCandidate)).toBe(false);
    expect(mock.update).toHaveBeenCalledOnce();
    expect(mock.insert).not.toHaveBeenCalled();
    expect(mock.stored()?.retentionUntilMs).toBe(originalCapture + 86_400_000);
    expect(mock.trace.at(-1)).toBe("commit");
  });

  it("accepts an existing still-valid duplicate without renewal of the first deadline", async () => {
    const originalCapture = now.getTime() - 86_400_000;
    const oldDeadline = originalCapture + 30 * 86_400_000;
    const mock = installEvidenceTransaction({ sourceUrl: evidenceCandidate.sourceReference,
      existing: { capturedAtMs: originalCapture, retentionUntilMs: oldDeadline } });
    expect(await createFoodV2KnowledgeRepository().stagePendingEvidence(request, evidenceCandidate)).toBe(true);
    expect(mock.trace.at(-1)).toBe("commit");
    expect(mock.insert).not.toHaveBeenCalled();
    expect(mock.update).not.toHaveBeenCalled();
    expect(mock.stored()?.retentionUntilMs).toBe(oldDeadline);
  });

  it("rejects a unique triple belonging to another source without changing that row", async () => {
    const originalCapture = now.getTime() - 2 * 86_400_000;
    const oldDeadline = originalCapture + 30 * 86_400_000;
    const mock = installEvidenceTransaction({ sourceUrl: evidenceCandidate.sourceReference,
      currentGrant: { ...grant, retentionDays: 1 },
      existing: { capturedAtMs: originalCapture, retentionUntilMs: oldDeadline, overrides: { sourceId: 99 } } });
    expect(await createFoodV2KnowledgeRepository().stagePendingEvidence(request, evidenceCandidate)).toBe(false);
    expect(mock.insert).not.toHaveBeenCalled();
    expect(mock.update).not.toHaveBeenCalled();
    expect(mock.stored()?.retentionUntilMs).toBe(oldDeadline);
  });

  it("rejects a cap readback with a changed payload and restores the previous deadline", async () => {
    const originalCapture = now.getTime() - 2 * 86_400_000;
    const oldDeadline = originalCapture + 30 * 86_400_000;
    const mock = installEvidenceTransaction({ sourceUrl: evidenceCandidate.sourceReference,
      currentGrant: { ...grant, retentionDays: 1 },
      existing: { capturedAtMs: originalCapture, retentionUntilMs: oldDeadline },
      readBack: row => ({ ...row, payloadJson: "invalid" }) });
    expect(await createFoodV2KnowledgeRepository().stagePendingEvidence(request, evidenceCandidate)).toBe(false);
    expect(mock.update).toHaveBeenCalledOnce();
    expect(mock.trace.at(-1)).toBe("rollback");
    expect(mock.stored()?.retentionUntilMs).toBe(oldDeadline);
  });

  it("rejects cached payload references from a different source origin", async () => {
    const cachePayload = {
      status: "provisional", sourceVersion: "v1", policyVersion: "p1",
      resolverVersion: "v2", sourceReference: "https://other.example/sku-1",
      identity: { name: request.normalizedName },
      nutrition: { caloriesKcal: 200, proteinG: 5, carbG: 15,
        fatG: 4, basisQuantity: 100, basisUnit: "g" },
    };
    const digest = createHash("sha256").update(JSON.stringify(cachePayload)).digest("hex");
    installResults(
      [{ sourceId: 7, ownerUserId: 41, contentHash: digest,
        sourceReference: cachePayload.sourceReference, evidenceType: "external_source",
        capturedAt: new Date("2026-10-21T00:00:00Z"),
        retentionUntil: new Date("2026-10-22T12:00:00Z"),
        payloadJson: JSON.stringify(cachePayload) }],
      [{ source, grant }],
    );
    expect(await createFoodV2KnowledgeRepository().readPendingEvidence(request)).toBeNull();
  });

  it("rejects cached evidence when the persisted source reference differs from the payload", async () => {
    const payload = {
      status: "provisional", sourceVersion: "v1", policyVersion: "p1",
      resolverVersion: "v2", sourceReference: "https://manufacturer.example/sku-1",
      identity: { name: request.normalizedName },
      nutrition: { caloriesKcal: 200, proteinG: 5, carbG: 15,
        fatG: 4, basisQuantity: 100, basisUnit: "g" },
    };
    const digest = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
    installResults(
      [{ sourceId: 7, ownerUserId: 41, contentHash: digest,
        sourceReference: "https://manufacturer.example/other-sku",
        capturedAt: new Date("2026-10-21T00:00:00Z"),
        retentionUntil: new Date("2026-10-22T12:00:00Z"),
        payloadJson: JSON.stringify(payload) }],
      [{ source: { ...source, sourceUrl: payload.sourceReference }, grant }],
    );
    expect(await createFoodV2KnowledgeRepository().readPendingEvidence(request)).toBeNull();
  });

  it("never contacts the external provider after governed database unavailability", async () => {
    vi.mocked(getDb).mockResolvedValue(null);
    const external = vi.fn();
    expect(await readThroughGovernedKnowledge(request,
      createFoodV2KnowledgeRepository(), external))
      .toEqual({ kind: "unavailable", reason: "governed_store_unavailable" });
    expect(external).not.toHaveBeenCalled();
  });
  it("does not use the license reference as nutrition provenance when source URL is absent", async () => {
    const nutrition = { caloriesKcal: 210, proteinG: 8, carbG: 37, fatG: 2,
      basisQuantity: 100, basisUnit: "g" };
    const mapping = { id: 9, status: "active", foodVariantId: 22, sourceId: 7,
      sourceItemCode: "SKU-1", sourceUrl: "https://manufacturer.example/products/sku-1" };
    installResults(
      [{ id: 22 }], [], // exact, global aliases
      [{ variant: { id: 22, status: "active", governanceStatus: "verified",
          variantType: "generic", displayName: "Pao" },
        family: { id: 4, status: "active", scope: "user", ownerUserId: 41 },
        brand: { name: "Panco" } }],
      [{ id: 10, currentSlot: 1, status: "verified", sourceId: 7, sourceVersion: "v1",
        foodVariantSourceId: mapping.id, validFrom: null, validTo: null, ...nutrition }],
      [{ source: { ...source, sourceUrl: null }, grant }],
      [mapping], [commercialLabelEvidence(mapping, nutrition)],
    );
    expect(await createFoodV2KnowledgeRepository().readLocal({ ...request, brand: "Panco" }))
      .toEqual({ kind: "miss", reason: "not_found" });
  });

  it("rejects a same-origin but different SKU on cache read", async () => {
    const candidate = {
      sourceId: 7, sourceReference: "https://manufacturer.example/products/sku-b",
      nutrition: { caloriesKcal: 360, proteinG: 12, carbG: 45,
        fatG: 13, basisQuantity: 100, basisUnit: "g" as const },
    };
    const payload = {
      status: "provisional", sourceVersion: "v1",
      sourceReference: candidate.sourceReference,
      resolverVersion: "v2", policyVersion: "p1",
      identity: { name: request.normalizedName },
      nutrition: candidate.nutrition,
    };
    const digest = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
    installResults(
      [{ sourceId: 7, contentHash: digest, sourceReference: candidate.sourceReference,
        capturedAt: new Date("2026-10-21T00:00:00Z"),
        retentionUntil: new Date("2026-10-22T12:00:00Z"), payloadJson: JSON.stringify(payload) }],
      [{ source: { ...source, sourceUrl: "https://manufacturer.example/products/sku-a" }, grant }],
    );
    expect(await createFoodV2KnowledgeRepository().readPendingEvidence(request)).toBeNull();
  });

  it("rejects a same-origin different SKU before the cache write", async () => {
    const candidate = {
      sourceId: 7, sourceReference: "https://manufacturer.example/products/sku-b",
      identity: { name: request.normalizedName },
      nutrition: { caloriesKcal: 360, proteinG: 12, carbG: 45,
        fatG: 13, basisQuantity: 100, basisUnit: "g" as const },
    };
    const mock = installEvidenceTransaction({ sourceUrl: "https://manufacturer.example/products/sku-a" });
    expect(await createFoodV2KnowledgeRepository().stagePendingEvidence(request, candidate)).toBe(false);
    expect(mock.insert).not.toHaveBeenCalled();
    expect(mock.trace).toEqual(["begin", "lock:source", "lock:grant", "clock", "commit"]);
  });

  it("rejects tampered nutritional macros even when source, version and URL are valid", async () => {
    const original = {
      status: "provisional", sourceVersion: "v1",
      sourceReference: "https://manufacturer.example/products/sku-a",
      resolverVersion: "v2", policyVersion: "p1",
      identity: { name: request.normalizedName },
      nutrition: { caloriesKcal: 200, proteinG: 8, carbG: 37, fatG: 2,
        basisQuantity: 100, basisUnit: "g" as const },
    };
    const digest = createHash("sha256").update(JSON.stringify(original)).digest("hex");
    const tampered = { ...original, nutrition: { ...original.nutrition, caloriesKcal: 999 } };
    installResults(
      [{ sourceId: 7, contentHash: digest, sourceReference: original.sourceReference,
        capturedAt: new Date("2026-10-21T00:00:00Z"),
        retentionUntil: new Date("2026-10-22T12:00:00Z"), payloadJson: JSON.stringify(tampered) }],
      [{ source: { ...source, sourceUrl: original.sourceReference }, grant }],
    );
    expect(await createFoodV2KnowledgeRepository().readPendingEvidence(request)).toBeNull();
  });


  it("AUD-1302-025: shortening retention invalidates a previously valid cache without replay", async () => {
    const sourceReference = "https://manufacturer.example/products/sku-a";
    const payload = {
      status: "provisional", sourceVersion: "v1",
      sourceReference, resolverVersion: "v2", policyVersion: "p1",
      identity: { name: request.normalizedName },
      nutrition: { caloriesKcal: 200, proteinG: 8, carbG: 37, fatG: 2,
        basisQuantity: 100, basisUnit: "g" as const },
    };
    const capturedAt = new Date("2026-10-18T12:00:00Z");
    const evidence = {
      sourceId: 7, ownerUserId: 41, capturedAt,
      contentHash: createHash("sha256").update(JSON.stringify(payload)).digest("hex"),
      sourceReference, retentionUntil: new Date("2026-11-17T12:00:00Z"),
      payloadJson: JSON.stringify(payload),
    };
    const authorizedSource = { ...source, sourceUrl: sourceReference };
    const approvedAt = new Date("2026-10-17T12:00:00Z");
    // Control: the original 30-day grant accepts this exact cached evidence.
    installResults([evidence], [{
      source: authorizedSource, grant: { ...grant, approvedAt, retentionDays: 30 },
    }]);
    expect(await createFoodV2KnowledgeRepository().readPendingEvidence(request))
      .toMatchObject({ sourceId: 7, nutrition: { caloriesKcal: 200 } });
    // Same row and source version, but the updated 1-day grant must deny it.
    installResults([evidence], [{
      source: authorizedSource, grant: { ...grant, approvedAt, retentionDays: 1 },
    }]);
    expect(await createFoodV2KnowledgeRepository().readPendingEvidence(request)).toBeNull();
    // Missing capture lineage is also denied; a later TTL alone proves nothing.
    installResults([{ ...evidence, capturedAt: null }], [{
      source: authorizedSource, grant: { ...grant, approvedAt, retentionDays: 30 },
    }]);
    expect(await createFoodV2KnowledgeRepository().readPendingEvidence(request)).toBeNull();
  });

  it("accepts a matching untampered cache entry with exact approved URL", async () => {
    const payload = {
      status: "provisional", sourceVersion: "v1",
      sourceReference: "https://manufacturer.example/products/sku-a",
      resolverVersion: "v2", policyVersion: "p1",
      identity: { name: request.normalizedName },
      nutrition: { caloriesKcal: 200, proteinG: 8, carbG: 37, fatG: 2,
        basisQuantity: 100, basisUnit: "g" as const },
    };
    const digest = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
    installResults(
      [{ sourceId: 7, contentHash: digest, sourceReference: payload.sourceReference,
        capturedAt: new Date("2026-10-21T00:00:00Z"),
        retentionUntil: new Date("2026-10-22T12:00:00Z"), payloadJson: JSON.stringify(payload) }],
      [{ source: { ...source, sourceUrl: payload.sourceReference }, grant }],
    );
    expect(await createFoodV2KnowledgeRepository().readPendingEvidence(request))
      .toMatchObject({ sourceId: 7, sourceReference: payload.sourceReference, nutrition: { caloriesKcal: 200 } });
  });

});


describe("AUD-1302-026: governed profile and portion revisions", () => {
  const query = { ...request, normalizedName: "pao integral", brand: "Panco" };
  const nutrition = (caloriesKcal: number) => ({
    caloriesKcal, proteinG: 8, carbG: 35, fatG: 3,
    basisQuantity: 100, basisUnit: "g",
  });
  const variant = {
    variant: { id: 22, status: "active", governanceStatus: "verified",
      variantType: "generic", displayName: "Pao integral" },
    family: { id: 4, status: "active", scope: "user", ownerUserId: 41 },
    brand: { name: "Panco" },
  };
  // Version/portion scenarios must start with complete same-product proof;
  // otherwise an unrelated commercial-provenance denial masks the oracle.
  const mapping = { id: 9, status: "active", foodVariantId: 22, sourceId: 7,
    sourceItemCode: "SKU-1", sourceUrl: "https://manufacturer.example/products/sku-1" };
  const profile = (version: string | null, kcal: number) => ({
    id: 10, currentSlot: 1, status: "verified", sourceId: 7,
    sourceVersion: version, foodVariantSourceId: mapping.id,
    validFrom: null, validTo: null, ...nutrition(kcal),
  });
  const portion = (version: string | null, foodId = 4) => ({
    id: 31, foodId, foodVariantId: 22, status: "verified", sourceId: 7, sourceVersion: version,
    validFrom: null, validTo: null, grams: 30, label: "fatia",
    unit: "serving", quantity: 1, measureKind: "usual_average", confidence: 0.8,
    evidenceId: 32, sourcePortionCode: "slice-31", updatedAt: now,
  });
  const licensed = (version: string) => ({
    source: { ...source, version },
    grant: { ...grant, sourceVersion: version },
  });
  const stage = (profileVersion: string | null, sourceVersion: string,
    portionVersion?: string | null, kcal = 100) => {
    const pages: unknown[][] = [
      [{ id: 22 }], [], [variant], [profile(profileVersion, kcal)],
      [licensed(sourceVersion)],
    ];
    if (profileVersion === sourceVersion) {
      pages.push([mapping], [commercialLabelEvidence(mapping, nutrition(kcal), sourceVersion)]);
      pages.push(portionVersion === undefined ? [] : [portion(portionVersion)]);
      if (portionVersion != null) pages.push([licensed(sourceVersion)]);
    }
    return installResults(...pages);
  };

  it("accepts a matching v1 profile and portion", async () => {
    const select = stage("v1", "v1", "v1");
    expect(await createFoodV2KnowledgeRepository().readLocal(query)).toMatchObject({
      kind: "match", sourceVersion: "v1",
      nutrition: { caloriesKcal: 100 }, portions: [{ label: "fatia", grams: 30 }],
    });
    expect(select).toHaveBeenCalledTimes(9);
  });

  it("AUD-1302-031: never returns a portion belonging to a different food family", async () => {
    // Deliberately different family identifiers; both portions have valid
    // source/grant revisions and plausible, different physical weights.
    installResults(
      [{ id: 22 }], [], [variant], [profile("v1", 100)], [licensed("v1")],
      [mapping], [commercialLabelEvidence(mapping, nutrition(100))],
      [portion("v1"), { ...portion("v1", 99), label: "pacote", grams: 250 }],
      [licensed("v1")],
    );
    const result = await createFoodV2KnowledgeRepository().readLocal(query);
    expect(result).toMatchObject({
      kind: "match", foodId: 4, variantId: 22,
      portions: [{ label: "fatia", grams: 30 }],
    });
    if (result.kind !== "match") throw new Error("expected governed match");
    expect(result.portions).not.toContainEqual(expect.objectContaining({ grams: 250 }));
  });

  it("AUD-1302-031: a foreign-only serving cannot borrow an authorized variant", async () => {
    installResults(
      [{ id: 22 }], [], [variant], [profile("v1", 100)], [licensed("v1")],
      [mapping], [commercialLabelEvidence(mapping, nutrition(100))],
      [portion("v1", 99)],
    );
    expect(await createFoodV2KnowledgeRepository().readLocal(query))
      .toMatchObject({ kind: "match", portions: [] });
  });

  it("rejects v1 macros after source/grant upgrade to v2", async () => {
    const select = stage("v1", "v2");
    // This scenario asserts the governed repository boundary: a stale V1
    // profile cannot be reported as current V2 nutrition. The orchestrator
    // may separately consult pending evidence after this legitimate miss.
    expect(await createFoodV2KnowledgeRepository().readLocal(query)).toEqual({
      kind: "miss", reason: "not_found",
    });
    expect(select).toHaveBeenCalledTimes(5);
  });

  it("uses revalidated v2 nutrition without silently reusing v1 portions", async () => {
    const select = stage("v2", "v2", "v1", 160);
    expect(await createFoodV2KnowledgeRepository().readLocal(query)).toMatchObject({
      kind: "match", sourceVersion: "v2",
      nutrition: { caloriesKcal: 160 }, portions: [],
    });
    expect(select).toHaveBeenCalledTimes(9);
    stage("v2", "v2", "v2", 160);
    expect(await createFoodV2KnowledgeRepository().readLocal(query)).toMatchObject({
      kind: "match", sourceVersion: "v2",
      nutrition: { caloriesKcal: 160 }, portions: [{ grams: 30 }],
    });
  });

  it("fails closed for unknown legacy source revisions", async () => {
    stage(null, "v2");
    expect(await createFoodV2KnowledgeRepository().readLocal(query))
      .toEqual({ kind: "miss", reason: "not_found" });
    stage("v2", "v2", null, 160);
    expect(await createFoodV2KnowledgeRepository().readLocal(query))
      .toMatchObject({ kind: "match", portions: [] });
  });

  it("does not allow a revoked grant even with matching source versions", async () => {
    installResults([{ id: 22 }], [], [variant], [profile("v2", 160)],
      [{ source: { ...source, version: "v2" },
        grant: { ...grant, sourceVersion: "v2", status: "revoked", revokedAt: now } }]);
    expect(await createFoodV2KnowledgeRepository().readLocal(query))
      .toEqual({ kind: "miss", reason: "not_found" });
  });
});


describe("AUD-1302-027/028: global alias family and exact source revision", () => {
  const publicRequest = { ...request, userId: null, normalizedName: "feijao preto" };
  const profile = {
    id: 71, currentSlot: 1, status: "verified", sourceId: 7,
    sourceVersion: "v1", foodVariantSourceId: null, validFrom: null, validTo: null,
    caloriesKcal: 132, proteinG: 9, carbG: 23, fatG: 0.5,
    basisQuantity: 100, basisUnit: "g",
  };
  const alias = { id: 81, foodId: 4, foodVariantId: 22,
    governanceStatus: "verified", sourceId: 7, sourceVersion: "v1" };
  const approved = (version = "v1") => ({
    source: { ...source, version }, grant: { ...grant, sourceVersion: version },
  });
  const variant = (familyId: number) => ({
    variant: { id: 22, foodId: familyId, variantType: "generic", status: "active",
      governanceStatus: "verified", displayName: "Feijao preto", normalizedName: "feijao preto" },
    family: { id: familyId, scope: "global", ownerUserId: null, status: "active" },
    brand: null,
  });

  it("rejects alias family mismatch before reading nutrients from a different food", async () => {
    // Alias points at food 4, but variant 22 really belongs to food 99.
    const query = installResults([], [alias], [approved()], [], [variant(99)]);
    expect(await createFoodV2KnowledgeRepository().readLocal(publicRequest))
      .toEqual({ kind: "miss", reason: "not_found" });
    expect(query).toHaveBeenCalledTimes(5); // No profile lookup for food 99.
  });

  it("accepts an explicitly versioned alias whose family and nutritional source agree", async () => {
    installResults([], [alias], [approved()], [], [variant(4)], [profile], [approved()], []);
    expect(await createFoodV2KnowledgeRepository().readLocal(publicRequest)).toMatchObject({
      kind: "match", matchingEvidence: "global_alias", foodId: 4,
      variantId: 22, nutrition: { caloriesKcal: 132 }, sourceVersion: "v1",
    });
  });

  it("denies an alias approved in v1 after its source changes to v2", async () => {
    const query = installResults([], [alias], [approved("v2")], []);
    expect(await createFoodV2KnowledgeRepository().readLocal(publicRequest))
      .toEqual({ kind: "miss", reason: "not_found" });
    expect(query).toHaveBeenCalledTimes(4); // No stale v1 variant/profile selection.
  });

  it("fails closed for an unversioned legacy alias instead of guessing latest approval", async () => {
    const query = installResults([], [{ ...alias, sourceVersion: null }], []);
    expect(await createFoodV2KnowledgeRepository().readLocal(publicRequest))
      .toEqual({ kind: "miss", reason: "not_found" });
    expect(query).toHaveBeenCalledTimes(3); // No source, variant or profile was read.
  });
});
