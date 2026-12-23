/**
 * #1302 / B2 — Drizzle-backed governed knowledge adapter. This is the only
 * storage-facing reader for V2 food identities and profiles. Not wired into
 * the V1 entrypoints until the ADR's shadow/cutover gates.
 */
import { createHash } from "node:crypto";
import { and, eq, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { foodAliases, foodBrands, foodPortions, foodSources, foods } from "../../../drizzle/schema";
import {
  foodBarcodes, foodEvidence, foodNutritionProfiles, foodSourceReadGrants, foodVariantSources,
  foodVariants, userFoodAliases,
} from "../../../drizzle/food-intelligence-v2-schema";
import { normalizeFoodName } from "../../../scripts/import-foods/normalize_food_name";
import { canReadFoodSource, canPersistProvisionalEvidence, canPublishGlobalKnowledge, isAuthorizedSourceReference, isValidHttpsSourceReference } from "./sourceGrants";
import { isGovernedFamilyVisible, eligibleCommercialProfileProofScope, hasCurrentBarcodeProof, isTrustedBrandlessSelection } from "./knowledgeEligibility";
import { isExternalFoodAssertionConsistent, isNutritionFacts } from "./knowledgeRead";
import { foodPortionSnapshotSchema, type GovernedFoodPortion } from "./portionProvenance";
import { getDb } from "../../db";
import { readExactMySqlScalar } from "../../_core/mysql2ScalarResult";
import { createKnowledgeValidityTracker } from "./knowledgeValidity";
import type {
  ExternalProvisionalCandidate, FoodKnowledgeLocalResult, FoodKnowledgeRequest,
  FoodKnowledgeStore, GovernedFoodMatch, NutritionFacts,
} from "./knowledgeRead";

const MAX_CANDIDATES = 30;
type V2Database = NonNullable<Awaited<ReturnType<typeof getDb>>>;
type MatchType = GovernedFoodMatch["matchingEvidence"];
type ValidityTracker = ReturnType<typeof createKnowledgeValidityTracker>;

const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const at = (request: FoodKnowledgeRequest) => request.now ?? new Date();
const currentlyValid = (from: Date | null, to: Date | null, now: Date) =>
  (!from || from.getTime() <= now.getTime()) &&
  (!to || to.getTime() > now.getTime());


function evidenceCacheKey(request: FoodKnowledgeRequest) {
  // Keyed by the specific user, policy/resolver revision and exact query.
  // Hashes are identifiers, not anonymization or authorization.
  return "v2cache:" + hash({
    u: request.userId,
    n: request.normalizedName,
    b: request.brand ?? null,
    e: request.barcode ?? null,
    resolver: request.resolverVersion,
    policy: request.policyVersion,
  });
}

async function readApprovedSource(
  db: V2Database, sourceId: number, now: Date, requireGlobalPublication = false,
  validity?: ValidityTracker,
) {
  const [row] = await db.select({
    source: foodSources,
    grant: foodSourceReadGrants,
  }).from(foodSources)
    .innerJoin(foodSourceReadGrants, eq(foodSourceReadGrants.sourceId, foodSources.id))
    .where(eq(foodSources.id, sourceId))
    .limit(1);
  // A scheduled approval can make another candidate eligible without a data
  // revision. Reuse must end before that time-dependent selection changes.
  if (row) validity?.includeFutureStart(row.grant.approvedAt);
  if (
    !row ||
    !canReadFoodSource(row.grant, row.source.version, now) ||
    (requireGlobalPublication && !canPublishGlobalKnowledge(row.grant, row.source.version, now))
  ) return null;
  validity?.include(row.grant.validUntil);
  return row;
}

async function eligibleVariant(
  db: V2Database, variantId: number, request: FoodKnowledgeRequest, match: MatchType,
) {
  const [row] = await db.select({
    variant: foodVariants, family: foods, brand: foodBrands,
  }).from(foodVariants)
    .innerJoin(foods, eq(foodVariants.foodId, foods.id))
    .leftJoin(foodBrands, eq(foodVariants.brandId, foodBrands.id))
    .where(eq(foodVariants.id, variantId))
    .limit(1);
  if (!row || row.variant.status !== "active" ||
      row.variant.governanceStatus === "rejected" ||
      row.variant.governanceStatus === "revoked" ||
      row.family.status !== "active" ||
      !isGovernedFamilyVisible(row.family.scope, row.family.ownerUserId, request.userId)) return null;

  if (request.brand?.trim()) {
    if (!row.brand || normalizeFoodName(row.brand.name) !== normalizeFoodName(request.brand)) {
      return null;
    }
  } else if (row.variant.variantType === "branded" &&
             !isTrustedBrandlessSelection(match, request.barcode)) {
    // Brandless input does not silently resolve to one commercial SKU.
    return null;
  }
  return row;
}

/** An explicit food name accompanying a barcode is another identity claim,
 * not decorative text. Permit only the same governed variant/family or a
 * still-authorized alias; never silently ignore a contradictory name. */
function confirmedCurrentPersonalAlias(userId: number, normalizedName: string, asOf: Date) {
  return and(
    eq(userFoodAliases.userId, userId),
    eq(userFoodAliases.normalizedAlias, normalizedName),
    eq(userFoodAliases.source, "user_confirmed"),
    eq(userFoodAliases.status, "active"),
    eq(userFoodAliases.currentSlot, 1),
    isNull(userFoodAliases.revokedAt),
    // Source/status alone do not establish that confirmation has occurred.
    isNotNull(userFoodAliases.confirmedAt),
    lte(userFoodAliases.confirmedAt, asOf),
  );
}

async function barcodeNameAuthority(
  db: V2Database,
  request: FoodKnowledgeRequest,
  row: NonNullable<Awaited<ReturnType<typeof eligibleVariant>>>,
  validity: ValidityTracker,
): Promise<"independent" | "personal_alias" | "conflict"> {
  const name = normalizeFoodName(request.normalizedName);
  if (!name) return "independent";
  if ([row.variant.normalizedName, row.family.normalizedName].some(
    known => typeof known === "string" && normalizeFoodName(known) === name,
  )) return "independent";

  if (request.userId !== null) {
    const personal = await db.select({ id: userFoodAliases.foodVariantId })
      .from(userFoodAliases).where(and(
        confirmedCurrentPersonalAlias(request.userId, name, at(request)),
        eq(userFoodAliases.foodVariantId, row.variant.id),
      )).limit(1);
    if (personal.length === 1) return "personal_alias";
  }
  if (row.family.scope !== "global") return "conflict";
  const aliases = await db.select().from(foodAliases).where(and(
    eq(foodAliases.foodVariantId, row.variant.id),
    eq(foodAliases.normalizedAlias, name),
    eq(foodAliases.status, "active"),
    eq(foodAliases.governanceStatus, "verified"),
  )).limit(MAX_CANDIDATES + 1);
  if (aliases.length > MAX_CANDIDATES) return "conflict";
  for (const alias of aliases) {
    if (alias.foodId !== row.family.id || !alias.sourceVersion || !alias.sourceId) continue;
    const approval = await readApprovedSource(db, alias.sourceId, at(request), true, validity);
    if (approval?.source.version === alias.sourceVersion) return "independent";
  }
  return "conflict";
}

async function readCurrentProfile(
  db: V2Database, variantId: number, request: FoodKnowledgeRequest,
  variantType: "generic" | "branded" | "custom",
  familyScope: "global" | "user" | null,
  validity: ValidityTracker,
): Promise<{ profile: typeof foodNutritionProfiles.$inferSelect; sourceId: number; sourceVersion: string; sourceReference: string; personalEvidence: boolean } | "conflict" | null> {
  // An explicit commercial assertion needs same-product nutritional proof
  // even when a stored variant was classified as generic or custom.
  const commercial = variantType === "branded" ||
    !!request.brand?.trim() || !!request.barcode?.trim();
  const rows = await db.select().from(foodNutritionProfiles)
    .where(eq(foodNutritionProfiles.foodVariantId, variantId))
    .limit(MAX_CANDIDATES + 1);
  if (rows.length > MAX_CANDIDATES) return "conflict";

  const usable: Array<{
    profile: typeof foodNutritionProfiles.$inferSelect;
    sourceId: number;
    sourceVersion: string;
    sourceReference: string;
    personalEvidence: boolean;
  }> = [];
  for (const profile of rows) {
    validity.includeFutureStart(profile.validFrom);
    if (profile.currentSlot !== 1 ||
        (profile.status !== "verified" && profile.status !== "provisional") ||
        !currentlyValid(profile.validFrom, profile.validTo, at(request))) continue;
    const permission = await readApprovedSource(db, profile.sourceId, at(request), familyScope === "global", validity);
    // A freshly approved grant does not certify older source-version macros.
    // Unversioned B1/legacy rows are ineligible until explicitly reviewed.
    if (!permission || !profile.sourceVersion ||
        profile.sourceVersion !== permission.source.version) continue;
    const [mapping] = profile.foodVariantSourceId === null
      ? [null]
      : await db.select().from(foodVariantSources)
        .where(eq(foodVariantSources.id, profile.foodVariantSourceId)).limit(1);
    // An explicit but retired/broken mapping invalidates the profile.
    if (profile.foodVariantSourceId !== null &&
        (!mapping || mapping.status !== "active" ||
          mapping.foodVariantId !== variantId || mapping.sourceId !== profile.sourceId)) continue;
    let personalEvidence = false;
    if (commercial) {
      const proofs = await db.select().from(foodEvidence)
        .where(and(
          eq(foodEvidence.foodVariantId, variantId),
          eq(foodEvidence.sourceId, profile.sourceId),
        )).limit(MAX_CANDIDATES + 1);
      if (proofs.length > MAX_CANDIDATES) continue;
      const proofScope = eligibleCommercialProfileProofScope(
        {
          variantId, sourceId: profile.sourceId, mapping,
          sourceUrl: permission.source.sourceUrl,
          sourceVersion: permission.source.version,
          nutrition: {
            basisQuantity: profile.basisQuantity, basisUnit: profile.basisUnit,
            caloriesKcal: profile.caloriesKcal, proteinG: profile.proteinG,
            carbG: profile.carbG, fatG: profile.fatG,
          },
        },
        proofs, at(request), familyScope === "user" ? "user" : "global", request.userId,
      );
      if (!proofScope) continue;
      // Every matching proof that can support this selection contributes its
      // retention bound; an expired proof is never silently kept by reuse.
      for (const proof of proofs) {
        if (eligibleCommercialProfileProofScope({
          variantId, sourceId: profile.sourceId, mapping,
          sourceUrl: permission.source.sourceUrl, sourceVersion: permission.source.version,
          nutrition: { basisQuantity: profile.basisQuantity, basisUnit: profile.basisUnit,
            caloriesKcal: profile.caloriesKcal, proteinG: profile.proteinG,
            carbG: profile.carbG, fatG: profile.fatG },
        }, [proof], at(request), familyScope === "user" ? "user" : "global", request.userId) === proofScope) {
          validity.include(proof.retentionUntil);
        }
      }
      personalEvidence = proofScope === "personal";
    }
    // A license reference proves permission, never nutritional provenance.
    // Exact commercial mapping already passed the same-SKU proof above.
    const sourceReference = commercial
      ? mapping?.sourceUrl : permission.source.sourceUrl;
    if (!isValidHttpsSourceReference(sourceReference)) continue;
    validity.include(profile.validTo);
    usable.push({
      profile, sourceId: permission.source.id,
      sourceVersion: permission.source.version,
      sourceReference, personalEvidence,
    });
  }
  if (usable.length === 0) return null;

  const verified = usable.filter(row => row.profile.status === "verified");
  const eligible = verified.length ? verified : usable;
  // Do not adjudicate conflicting strong sources via latest timestamp/write.
  const nutritionalSignatures = new Set(eligible.map(row =>
    hash([
      row.profile.basisQuantity, row.profile.basisUnit, row.profile.caloriesKcal,
      row.profile.proteinG, row.profile.carbG, row.profile.fatG,
    ])
  ));
  if (nutritionalSignatures.size !== 1) return "conflict";
  eligible.sort((a, b) => a.profile.id - b.profile.id);
  return eligible[0];
}

/** Return only a complete row set within the caller's database read budget. */
async function readCompleteBoundedRows<T>(
  rowBudget: number, select: (limit: number) => PromiseLike<T[]>,
): Promise<T[] | null> {
  const rows = await select(rowBudget + 1);
  return rows.length > rowBudget ? null : rows;
}

async function portionsFor(
  db: V2Database, variantId: number, familyId: number, request: FoodKnowledgeRequest,
  familyScope: "global" | "user" | null,
  validity: ValidityTracker,
): Promise<GovernedFoodMatch["portions"]> {
  // The existing 50-row database budget is not a serving or nutritional value.
  const rows = await readCompleteBoundedRows(50, limit => db.select().from(foodPortions)
    .where(eq(foodPortions.foodVariantId, variantId))
    .limit(limit));
  // Keep proven identity and profile, but never convert from an incomplete row set.
  if (rows === null) return [];
  const result: GovernedFoodPortion[] = [];
  for (const portion of rows) {
    validity.includeFutureStart(portion.validFrom);
    // The two independent foreign keys do not guarantee that a portion's
    // family is the family owning the selected variant. Never return a
    // serving measure from another food, even if its variant ID matches.
    if (portion.foodId !== familyId || portion.foodVariantId !== variantId ||
        (portion.status !== "verified" && portion.status !== "provisional") ||
        !currentlyValid(portion.validFrom, portion.validTo, at(request)) ||
        !portion.sourceId || !portion.sourceVersion ||
        !Number.isFinite(portion.grams) || portion.grams <= 0) continue;
    const approvedPortionSource = await readApprovedSource(
      db, portion.sourceId, at(request), familyScope === "global", validity,
    );
    if (!approvedPortionSource ||
        portion.sourceVersion !== approvedPortionSource.source.version) continue;
    // Preserve the actual record and its approved source; never borrow the profile source.
    const snapshot = foodPortionSnapshotSchema.safeParse({
      portionId: portion.id, foodEntityId: portion.foodId, variantId: portion.foodVariantId,
      label: portion.label, unit: portion.unit, quantity: portion.quantity, grams: portion.grams,
      measureKind: portion.measureKind, confidence: portion.confidence,
      sourceId: portion.sourceId, sourceVersion: portion.sourceVersion,
      sourceReference: approvedPortionSource.source.sourceUrl,
      sourcePortionCode: portion.sourcePortionCode, evidenceId: portion.evidenceId,
      status: portion.status,
      validFrom: portion.validFrom?.toISOString() ?? null,
      validTo: portion.validTo?.toISOString() ?? null,
      updatedAt: portion.updatedAt?.toISOString(),
    });
    if (snapshot.success) {
      validity.include(portion.validTo);
      result.push(snapshot.data);
    }
  }
  return result;
}

export function createFoodV2KnowledgeRepository(): FoodKnowledgeStore {
  return {
    async readLocal(request): Promise<FoodKnowledgeLocalResult> {
      // One instant for every dependency, including calls without an injected clock.
      request = { ...request, now: at(request) };
      const validity = createKnowledgeValidityTracker(at(request), request.userId, request.resolverVersion);
      const db = await getDb();
      if (!db) throw new Error("Governed Food V2 database unavailable");

      const name = request.normalizedName.trim();
      const groups: Array<{ match: MatchType; ids: number[]; identitySourceId?: number; barcodeEvidenceOwnerUserId?: number | null; matchedBarcode?: string; aliasFamilyIds?: Map<number, number> }> = [];
      if (request.barcode?.trim()) {
        const barcodeRows = await db.select().from(foodBarcodes)
          .where(eq(foodBarcodes.barcode, request.barcode.trim())).limit(MAX_CANDIDATES + 1);
        if (barcodeRows.length !== 1) return { kind: "miss", reason: "incompatible_evidence" };
        const barcode = barcodeRows[0];
        if (barcode.status !== "active" || !barcode.sourceId || !barcode.evidenceId) {
          return { kind: "miss", reason: "incompatible_evidence" };
        }
        const source = await readApprovedSource(db, barcode.sourceId, at(request), false, validity);
        if (!source) return { kind: "miss", reason: "incompatible_evidence" };
        const [proof] = await db.select().from(foodEvidence)
          .where(eq(foodEvidence.id, barcode.evidenceId)).limit(1);
        // A barcode assertion must independently bind the same commercial
        // product resource and source item, not merely the source homepage.
        const mappings = await db.select().from(foodVariantSources)
          .where(and(
            eq(foodVariantSources.foodVariantId, barcode.foodVariantId),
            eq(foodVariantSources.sourceId, barcode.sourceId),
            eq(foodVariantSources.status, "active"),
          )).limit(2);
        if (mappings.length !== 1 || !hasCurrentBarcodeProof(
          proof, request.barcode.trim(), barcode.foodVariantId, barcode.sourceId,
          source.source.sourceUrl, mappings[0], request.userId, at(request),
          source.source.version,
        )) {
          return { kind: "miss", reason: "incompatible_evidence" };
        }
        validity.include(proof.retentionUntil);
        groups.push({
          match: "barcode", ids: [barcode.foodVariantId], identitySourceId: barcode.sourceId,
          barcodeEvidenceOwnerUserId: proof?.ownerUserId,
          matchedBarcode: barcode.barcode,
        });
      } else if (name) {
        // Personal confirmation takes precedence over a homonymous generic
        // exact name, but must never override an explicitly supplied brand.
        if (request.userId !== null && !request.brand?.trim()) {
          const personal = await db.select({ id: userFoodAliases.foodVariantId })
            .from(userFoodAliases)
            .where(confirmedCurrentPersonalAlias(request.userId, name, at(request))).limit(MAX_CANDIDATES + 1);
          groups.push({ match: "personal_alias", ids: personal.map(row => row.id) });
        }
        const exact = await db.select({ id: foodVariants.id }).from(foodVariants)
          .where(eq(foodVariants.normalizedName, name)).limit(MAX_CANDIDATES + 1);
        groups.push({ match: "exact_variant", ids: exact.map(row => row.id) });
        const global = await db.select().from(foodAliases)
          .where(and(eq(foodAliases.normalizedAlias, name), eq(foodAliases.status, "active")))
          .limit(MAX_CANDIDATES + 1);
        const licensedGlobalIds: number[] = [];
        const aliasFamilyIds = new Map<number, number>();
        for (const alias of global) {
          if (!alias.foodVariantId || alias.governanceStatus !== "verified" ||
              !alias.sourceId || !alias.sourceVersion) continue;
          // A current grant cannot silently re-approve an alias asserted by an
          // older source revision. Unversioned V1 aliases remain ineligible.
          const approval = await readApprovedSource(db, alias.sourceId, at(request), true, validity);
          if (approval?.source.version !== alias.sourceVersion) continue;
          licensedGlobalIds.push(alias.foodVariantId);
          aliasFamilyIds.set(alias.foodVariantId, alias.foodId);
        }
        groups.push({ match: "global_alias", ids: licensedGlobalIds, aliasFamilyIds });
        if (!request.brand?.trim()) {
          const familyRows = await db.select({ id: foodVariants.id }).from(foodVariants)
            .innerJoin(foods, eq(foods.id, foodVariants.foodId))
            .where(and(eq(foods.normalizedName, name), eq(foodVariants.variantType, "generic")))
            .limit(MAX_CANDIDATES + 1);
          groups.push({ match: "generic_family", ids: familyRows.map(row => row.id) });
        }
      }

      for (const group of groups) {
        if (group.ids.length > MAX_CANDIDATES ||
            (group.match === "personal_alias" && new Set(group.ids).size > 1)) {
          return { kind: "conflict", reason: "multiple_identities" };
        }
        const matches: GovernedFoodMatch[] = [];
        for (const id of new Set(group.ids)) {
          const row = await eligibleVariant(db, id, request, group.match);
          if (!row) continue;
          // food_aliases retains a V1 food_id as well as the V2 variant FK.
          // Reject a mismatched family instead of borrowing another food's macros.
          if (group.match === "global_alias" && group.aliasFamilyIds?.get(id) !== row.family.id) continue;
          // A globally shared barcode cannot derive its identity from private
          // user evidence, even when its source is licensed for publication.
          // Private variants may continue to use their own owner-bound proof.
          if (group.match === "barcode" && row.family.scope === "global" &&
              group.barcodeEvidenceOwnerUserId !== null) {
            return { kind: "miss", reason: "incompatible_evidence" };
          }
          const nameAuthority = group.match === "barcode"
            ? await barcodeNameAuthority(db, request, row, validity) : "independent";
          if (nameAuthority === "conflict") {
            return { kind: "conflict", reason: "multiple_identities" };
          }
          // A globally visible barcode identity also needs permission to
          // publish the barcode's source, independently of the macro profile.
          if (group.identitySourceId && row.family.scope === "global" &&
              !await readApprovedSource(db, group.identitySourceId, at(request), true, validity)) continue;
          const profileResult = await readCurrentProfile(
            db, id, request, row.variant.variantType, row.family.scope, validity,
          );
          if (profileResult === "conflict") {
            return { kind: "conflict", reason: "material_nutrition_conflict" };
          }
          if (!profileResult) continue;
          const p = profileResult.profile;
          const profileValues: NutritionFacts = {
            caloriesKcal: p.caloriesKcal, proteinG: p.proteinG, carbG: p.carbG,
            fatG: p.fatG, basisQuantity: p.basisQuantity, basisUnit: p.basisUnit,
          };
          matches.push({
            kind: "match", matchingEvidence: group.match,
            ...(nameAuthority === "personal_alias" ? { barcodeNameRequiresPersonalAlias: true as const } : {}),
            foodId: row.family.id, variantId: id, profileId: p.id,
            variantName: row.variant.displayName,
            // Return the stored identity that passed the governance checks,
            // never manufacture commercial proof from the request assertions.
            matchedBrand: row.brand?.name ?? null,
            matchedBarcode: group.matchedBarcode ?? null,
            sourceId: profileResult.sourceId, sourceVersion: profileResult.sourceVersion,
            sourceReference: profileResult.sourceReference,
            nutrition: profileValues,
            governanceStatus: p.status === "verified" &&
              row.variant.governanceStatus === "verified" &&
              !profileResult.personalEvidence ? "verified" : "provisional",
            portions: await portionsFor(db, id, row.family.id, request, row.family.scope, validity),
          });
        }
        if (matches.length > 1) return { kind: "conflict", reason: "multiple_identities" };
        // Include later candidates whose scheduled activation may change the
        // currently unique result, not only dependencies read before the hit.
        if (matches.length === 1) {
          const [match] = matches;
          // This metadata has a clock bound, not a durable per-alias revision.
          // Do not grant cached authority for a current personal confirmation.
          return match.matchingEvidence === "personal_alias" || match.barcodeNameRequiresPersonalAlias
            ? match : { ...match, knowledgeValidity: validity.snapshot() };
        }
        // An existing confirmed personal alias already fixes identity. If its
        // variant/profile is revoked, expired or unavailable, never borrow
        // macros from a same-name variant or an external cache/provider.
        if (group.match === "personal_alias" && group.ids.length > 0) {
          return { kind: "miss", reason: "no_governed_profile" };
        }
        if (request.barcode?.trim()) {
          return { kind: "miss", reason: "incompatible_evidence" };
        }
      }
      return { kind: "miss", reason: "not_found" };
    },

    async readPendingEvidence(request) {
      if (request.userId === null) return null;
      const db = await getDb();
      if (!db) throw new Error("Governed Food V2 evidence store unavailable");
      const rows = await db.select().from(foodEvidence).where(and(
        eq(foodEvidence.ownerUserId, request.userId),
        eq(foodEvidence.subjectKey, evidenceCacheKey(request)),
        eq(foodEvidence.evidenceType, "external_source"),
      )).limit(MAX_CANDIDATES + 1);
      if (rows.length > MAX_CANDIDATES) return null;
      const candidates: ExternalProvisionalCandidate[] = [];
      for (const row of rows) {
        if (!row.sourceId || !row.retentionUntil || !(row.capturedAt instanceof Date)) continue;
        const now = at(request);
        const source = await readApprovedSource(db, row.sourceId, now);
        const retentionDays = source?.grant.retentionDays;
        if (!source || !canPersistProvisionalEvidence(source.grant, source.source.version, now) ||
            retentionDays == null) continue;
        // The CURRENT source policy applies to the ORIGINAL capture, not the
        // last cache hit or replay. A shortened policy invalidates old entries
        // immediately even when their persisted TTL is still in the future.
        const capturedAt = row.capturedAt.getTime();
        const persistedUntil = row.retentionUntil.getTime();
        if (!Number.isFinite(capturedAt) || !Number.isFinite(persistedUntil) ||
            capturedAt > now.getTime() ||
            now.getTime() >= Math.min(persistedUntil, capturedAt + retentionDays * 86400000)) continue;
        try {
          const payload = JSON.parse(row.payloadJson) as {
            status?: unknown; sourceVersion?: unknown; sourceReference?: unknown;
            nutrition?: NutritionFacts; policyVersion?: unknown; resolverVersion?: unknown;
            identity?: ExternalProvisionalCandidate["identity"];
          };
          // A matching cache key is not enough: rehash the fetched evidence.
          if (row.contentHash !== hash(payload) ||
              payload.status !== "provisional" ||
              payload.sourceVersion !== source.source.version ||
              payload.policyVersion !== request.policyVersion ||
              payload.resolverVersion !== request.resolverVersion ||
              typeof payload.sourceReference !== "string" ||
              row.sourceReference !== payload.sourceReference ||
              !isAuthorizedSourceReference(payload.sourceReference, source.source.sourceUrl) ||
              !payload.nutrition || !isNutritionFacts(payload.nutrition)) continue;
          const candidate: ExternalProvisionalCandidate = {
            sourceId: row.sourceId, sourceReference: payload.sourceReference,
            nutrition: payload.nutrition, ...(payload.identity === undefined ? {} : { identity: payload.identity }),
          };
          if (!isExternalFoodAssertionConsistent(request, candidate)) continue;
          candidates.push(candidate);
        } catch { /* Invalid legacy JSON is never silently trusted. */ }
      }
      const signatures = new Set(candidates.map(c => hash(c)));
      if (signatures.size > 1) return { kind: "conflict" as const };
      return signatures.size === 1 ? candidates[0] : null;
    },

    async stagePendingEvidence(request, candidate) {
      const ownerUserId = request.userId;
      if (ownerUserId === null || !isNutritionFacts(candidate.nutrition) ||
          !isExternalFoodAssertionConsistent(request, candidate)) return false;
      const db = await getDb();
      if (!db) return false;

      // The source version and grant are one authorization decision. A current
      // locking read is required even under REPEATABLE READ; use the same lock
      // order (source, grant, evidence) for writers that touch these rows.
      const rollbackUnprovenWrite = new Error("pending-food-evidence-write-unproven");
      try {
        return await db.transaction(async tx => {
          const [source] = await tx.select().from(foodSources)
            .where(eq(foodSources.id, candidate.sourceId)).limit(1).for("update");
          if (!source) return false;
          // SQL epoch projections avoid interpreting TIMESTAMP values in a
          // possibly different client timezone when comparing them with DB time.
          const epoch = (raw: unknown): number => {
            const ms = typeof raw === "number" ? raw :
              typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : NaN;
            return Number.isSafeInteger(ms) && ms >= 0 && ms <= 8.64e15 ? ms : NaN;
          };
          const asDate = (raw: unknown) => raw === null ? null : new Date(epoch(raw));
          const [lockedGrant] = await tx.select({
            grant: foodSourceReadGrants,
            approvedAtMs: sql<unknown>`CAST(UNIX_TIMESTAMP(${foodSourceReadGrants.approvedAt}) * 1000 AS UNSIGNED)`,
            validUntilMs: sql<unknown>`CAST(UNIX_TIMESTAMP(${foodSourceReadGrants.validUntil}) * 1000 AS UNSIGNED)`,
            revokedAtMs: sql<unknown>`CAST(UNIX_TIMESTAMP(${foodSourceReadGrants.revokedAt}) * 1000 AS UNSIGNED)`,
          }).from(foodSourceReadGrants)
            .where(eq(foodSourceReadGrants.sourceId, source.id)).limit(1).for("update");
          const grant = lockedGrant && {
            ...lockedGrant.grant, approvedAt: asDate(lockedGrant.approvedAtMs),
            validUntil: asDate(lockedGrant.validUntilMs), revokedAt: asDate(lockedGrant.revokedAtMs),
          };
          const readClock = async () => new Date(epoch(readExactMySqlScalar(await tx.execute(sql`
              SELECT CAST(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3)) * 1000 AS UNSIGNED) AS evidence_now_ms
            `), "evidence_now_ms")));
          const now = await readClock();
          const days = grant?.retentionDays;
          if (!grant || !canPersistProvisionalEvidence(grant, source.version, now) || !days ||
              !isAuthorizedSourceReference(candidate.sourceReference, source.sourceUrl)) return false;

          const payload = {
            status: "provisional" as const, sourceVersion: source.version,
            sourceReference: candidate.sourceReference,
            resolverVersion: request.resolverVersion, policyVersion: request.policyVersion,
            nutrition: candidate.nutrition,
            ...(candidate.identity === undefined ? {} : { identity: candidate.identity }),
          };
          const subjectKey = evidenceCacheKey(request);
          const contentHash = hash(payload);
          const payloadJson = JSON.stringify(payload);
          // Read the actual unique key before choosing INSERT vs retention-only
          // UPDATE. Never let a conflicting row be mutated by an upsert.
          const readLockedEvidence = async () => {
            const [row] = await tx.select({
              id: foodEvidence.id, ownerUserId: foodEvidence.ownerUserId,
              subjectKey: foodEvidence.subjectKey, contentHash: foodEvidence.contentHash,
              sourceId: foodEvidence.sourceId, evidenceType: foodEvidence.evidenceType,
              sourceReference: foodEvidence.sourceReference, payloadJson: foodEvidence.payloadJson,
              capturedAtMs: sql<unknown>`CAST(UNIX_TIMESTAMP(${foodEvidence.capturedAt}) * 1000 AS UNSIGNED)`,
              retentionUntilMs: sql<unknown>`CAST(UNIX_TIMESTAMP(${foodEvidence.retentionUntil}) * 1000 AS UNSIGNED)`,
            }).from(foodEvidence).where(and(
              eq(foodEvidence.ownerUserId, ownerUserId),
              eq(foodEvidence.subjectKey, subjectKey),
              eq(foodEvidence.contentHash, contentHash),
            )).limit(1).for("update");
            return row;
          };
          const exactRow = (row: Awaited<ReturnType<typeof readLockedEvidence>>) =>
            !!row && Number.isSafeInteger(row.id) && row.id > 0 &&
            row.ownerUserId === ownerUserId && row.subjectKey === subjectKey &&
            row.contentHash === contentHash && row.sourceId === candidate.sourceId &&
            row.evidenceType === "external_source" && row.sourceReference === candidate.sourceReference &&
            row.payloadJson === payloadJson;
          const original = await readLockedEvidence();
          let firstCapture: number;
          let deadline: number;
          if (original) {
            firstCapture = epoch(original.capturedAtMs);
            const oldDeadline = epoch(original.retentionUntilMs);
            if (!exactRow(original) || !Number.isFinite(firstCapture) ||
                firstCapture > now.getTime() || !Number.isFinite(oldDeadline) ||
                oldDeadline <= firstCapture) return false;
            deadline = Math.min(oldDeadline, firstCapture + days * 86400000);
            if (deadline < oldDeadline) {
              await tx.update(foodEvidence).set({ retentionUntil: sql`FROM_UNIXTIME(${deadline / 1000})` })
                .where(eq(foodEvidence.id, original.id));
            }
          } else {
            // TIMESTAMP columns have whole-second precision. Bind epoch values
            // through SQL to round-trip against the same clock projection.
            firstCapture = Math.floor(now.getTime() / 1000) * 1000;
            deadline = firstCapture + days * 86400000;
            await tx.insert(foodEvidence).values({
              subjectKey, evidenceType: "external_source", sourceId: candidate.sourceId,
              ownerUserId, contentHash, sourceReference: candidate.sourceReference,
              payloadJson, capturedAt: sql`FROM_UNIXTIME(${firstCapture / 1000})`,
              retentionUntil: sql`FROM_UNIXTIME(${deadline / 1000})`,
            });
          }
          const stored = await readLockedEvidence();
          const beforeCommit = await readClock();
          if (!canPersistProvisionalEvidence(grant, source.version, beforeCommit) ||
              beforeCommit.getTime() < now.getTime() || !exactRow(stored) ||
              (original && stored?.id !== original.id) ||
              epoch(stored?.capturedAtMs) !== firstCapture ||
              epoch(stored?.retentionUntilMs) !== deadline) {
            throw rollbackUnprovenWrite;
          }
          // An expired NEW write must roll back. An exact existing duplicate
          // can commit its cap-only reduction even if it is no longer usable.
          // The last clock read is not an atomic commit-time guarantee.
          if (deadline <= beforeCommit.getTime() && !original) throw rollbackUnprovenWrite;
          return deadline > beforeCommit.getTime();
        });
      } catch (error) {
        if (error === rollbackUnprovenWrite) return false;
        throw error;
      }
    },
  };
}
