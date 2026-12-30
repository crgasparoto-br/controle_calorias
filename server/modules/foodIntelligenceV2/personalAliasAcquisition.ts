import { createHash } from "node:crypto";

export type PersonalAliasTarget = Readonly<{
  holderId: number;
  requestKey: string;
  alias: string;
  normalizedAlias: string;
  variantId: number;
  variantRevision: string;
}>;

export type CreateProof = PersonalAliasTarget & Readonly<{
  purpose: "first_private_alias";
  confirmedAtMs: number;
  validUntilMs: number;
  evidenceUntilMs: number;
}>;

type StoredAlias = Readonly<{
  id: number;
  holderId: number;
  variantId: number;
  alias: string;
  normalizedAlias: string;
  source: "user_confirmed";
  confidence: null;
  createdAtMs: number;
  confirmedAtMs: number;
}>;

export type CreationReceipt = Readonly<{
  aliasId: number;
  variantId: number;
  aliasRevision: string;
  confirmationId: number;
  confirmationHash: string;
}>;

type RequestRecord = Readonly<{
  fingerprint: string;
  state: "active" | "revoked";
  receipt: CreationReceipt;
}>;

export interface PersonalAliasCreationTx {
  // These reads must be serialized with creation and revocation. A holder/request
  // binding survives revocation and any purge of personal evidence.
  readRequest(holderId: number, key: string): Promise<RequestRecord | null>;
  readExistingAlias(holderId: number, normalizedAlias: string): Promise<boolean>;
  readProof(target: PersonalAliasTarget): Promise<CreateProof | null>;
  isEligibleVariant(id: number, revision: string): Promise<boolean>;
  // Insert only; no update/upsert. Return the exact persisted row after read-back.
  insertAndReadAlias(target: PersonalAliasTarget, confirmedAtMs: number): Promise<StoredAlias>;
  insertEvidence(evidence: Readonly<{
    holderId: number; variantId: number; subjectKey: string; contentHash: string;
    payloadJson: string; capturedAtMs: number; retentionUntilMs: number;
  }>): Promise<number>;
  recordRequest(holderId: number, key: string, fingerprint: string, receipt: CreationReceipt): Promise<void>;
}

type Result =
  | { kind: "denied" | "conflict" | "previously_revoked" }
  | { kind: "created" | "replayed"; receipt: CreationReceipt };

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function id(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 2_147_483_647;
}

const keyPattern = /^[A-Za-z0-9_-]{16,128}$/;
const revisionPattern = /^[a-f0-9]{64}$/;

function validTime(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value)
    && value >= 0 && Number.isFinite(new Date(value).valueOf());
}

// Storage/transport validation only: reject Unicode control (Cc), formatting
// (Cf) and lone surrogate (Cs) scalar ranges. This is not food-name inference.
const nonDisplayScalars: ReadonlyArray<readonly [number, number]> = [
  [0x0000, 0x001f], [0x007f, 0x009f], [0x00ad, 0x00ad],
  [0x0600, 0x0605], [0x061c, 0x061c], [0x06dd, 0x06dd], [0x070f, 0x070f],
  [0x0890, 0x0891], [0x08e2, 0x08e2], [0x180e, 0x180e], [0x200b, 0x200f],
  [0x202a, 0x202e], [0x2060, 0x2064], [0x2066, 0x206f], [0xd800, 0xdfff],
  [0xfeff, 0xfeff], [0xfff9, 0xfffb], [0x110bd, 0x110bd], [0x110cd, 0x110cd],
  [0x13430, 0x1343f], [0x1bca0, 0x1bca3], [0x1d173, 0x1d17a],
  [0xe0001, 0xe0001], [0xe0020, 0xe007f],
];
function hasNonDisplayScalar(value: string) {
  for (const character of value) {
    const scalar = character.codePointAt(0)!;
    if (nonDisplayScalars.some(([first, last]) => first <= scalar && scalar <= last)) return true;
  }
  return false;
}

function readCommand(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const v = input as Record<string, unknown>;
  const fields = ["requestKey", "alias", "variantId", "variantRevision"];
  if (Object.keys(v).length !== fields.length || !fields.every(field => Object.hasOwn(v, field))) return null;
  const { requestKey, alias, variantId, variantRevision } = v;
  if (typeof requestKey !== "string" || !keyPattern.test(requestKey)
    || typeof alias !== "string" || !alias.trim() || alias !== alias.trim() || [...alias].length > 255
    || hasNonDisplayScalar(alias)
    || !id(variantId) || typeof variantRevision !== "string" || !revisionPattern.test(variantRevision)) return null;
  return { requestKey, alias, variantId, variantRevision };
}

/**
 * Dormant first-confirmation core, without HTTP routes or a production adapter.
 * The adapter must serialize both request and alias identities, validating proof
 * and variant in the same transaction. Any failed write/commit must not return a
 * receipt, and an indeterminate commit is resolved only by retrying this key.
 */
export function createFirstPrivateAlias(deps: Readonly<{
  authenticateHolder(): Promise<number | null>;
  normalizeAlias(value: string): string;
  nowMs(): number;
  transact<T>(run: (tx: PersonalAliasCreationTx) => Promise<T>): Promise<T>;
}>) {
  return async (input: unknown): Promise<Result> => {
    const command = readCommand(input);
    if (!command) return { kind: "denied" };
    const holderId = await deps.authenticateHolder();
    if (!id(holderId)) return { kind: "denied" };
    const normalizedAlias = deps.normalizeAlias(command.alias);
    if (!normalizedAlias || [...normalizedAlias].length > 191) return { kind: "denied" };
    const target = Object.freeze({ ...command, holderId, normalizedAlias });
    const fingerprint = digest(JSON.stringify([
      "first-private-alias-v1", holderId, command.requestKey, command.alias,
      normalizedAlias, command.variantId, command.variantRevision,
    ]));
    return deps.transact<Result>(async tx => {
      const previous = await tx.readRequest(holderId, target.requestKey);
      if (previous) {
        if (previous.fingerprint !== fingerprint) return { kind: "conflict" };
        if (previous.state === "revoked") return { kind: "previously_revoked" };
        return { kind: "replayed", receipt: previous.receipt };
      }

      const proof = await tx.readProof(target);
      const now = deps.nowMs();
      if (!proof || proof.purpose !== "first_private_alias" || !validTime(now)
        || !validTime(proof.confirmedAtMs) || !validTime(proof.validUntilMs)
        || !validTime(proof.evidenceUntilMs) || proof.confirmedAtMs > now
        || proof.validUntilMs <= now || proof.evidenceUntilMs <= now
        || !Object.keys(target).every(key => proof[key as keyof PersonalAliasTarget] === target[key as keyof PersonalAliasTarget])) {
        return { kind: "denied" };
      }
      if (!await tx.isEligibleVariant(target.variantId, target.variantRevision)) return { kind: "denied" };
      if (await tx.readExistingAlias(holderId, normalizedAlias)) return { kind: "conflict" };
      const beforeWrite = deps.nowMs();
      if (!validTime(beforeWrite) || beforeWrite < proof.confirmedAtMs
        || beforeWrite >= Math.min(proof.validUntilMs, proof.evidenceUntilMs)) return { kind: "denied" };

      return persistPrivateAlias(tx, target, proof, fingerprint);
    });
  };
}

/** A single successor is prepared explicitly; arbitrary successor chains require
 * durable predecessor authority and are intentionally outside this contract. */
export type PersonalAliasSuccessorTarget = PersonalAliasTarget & Readonly<{
  predecessorRequestKey: string;
  predecessorAliasId: number;
  predecessorAliasRevision: string;
  predecessorVariantRevision: string;
  predecessorRevocationHash: string;
}>;
export type SuccessorProof = PersonalAliasSuccessorTarget & Readonly<{
  purpose: "successor_private_alias";
  confirmedAtMs: number;
  validUntilMs: number;
  evidenceUntilMs: number;
}>;

export interface PersonalAliasSuccessorTx extends PersonalAliasCreationTx {
  // Same holder lock and connection as the request, eligibility and writes.
  // Must refuse any additional rows for this normalized alias, not infer a
  // lineage from numeric IDs or timestamps.
  readSingleRevokedPredecessor(target: PersonalAliasSuccessorTarget): Promise<{ revokedAtMs: number } | null>;
  readSuccessorProof(target: PersonalAliasSuccessorTarget): Promise<SuccessorProof | null>;
}

async function persistPrivateAlias(
  tx: PersonalAliasCreationTx, target: PersonalAliasTarget,
  proof: Pick<CreateProof, "confirmedAtMs" | "evidenceUntilMs">,
  fingerprint: string, predecessor?: CreationReceipt,
): Promise<Result> {
  const { holderId, normalizedAlias } = target;
  const returned = await tx.insertAndReadAlias(target, proof.confirmedAtMs);
  const row = predecessor ? Object.freeze({ ...returned }) : returned;
  if ((predecessor && row.id === predecessor.aliasId) || !id(row.id) || row.holderId !== holderId || row.variantId !== target.variantId
    || row.alias !== target.alias || row.normalizedAlias !== normalizedAlias
    || row.source !== "user_confirmed" || row.confidence !== null
    || !validTime(row.createdAtMs) || !validTime(row.confirmedAtMs)
    || row.confirmedAtMs !== Math.floor(proof.confirmedAtMs / 1000) * 1000) {
    throw new Error("personal-alias-create: inconsistent persisted alias");
  }
  const aliasRevision = digest(JSON.stringify([
    "personal-alias-row-v1", row.id, holderId, row.variantId, row.alias, row.normalizedAlias,
    row.confidence, new Date(row.confirmedAtMs).toISOString(), new Date(row.createdAtMs).toISOString(),
  ]));
  const payloadJson = JSON.stringify({
    purpose: "personal_alias_confirmation", schemaVersion: 1, aliasId: row.id,
    userId: holderId, variantId: row.variantId, aliasRevision,
  });
  const confirmationHash = digest(payloadJson);
  const evidence = {
    holderId, variantId: row.variantId, subjectKey: "personal-alias-confirmation:v1:" + row.id,
    contentHash: confirmationHash, payloadJson, capturedAtMs: row.confirmedAtMs,
    retentionUntilMs: proof.evidenceUntilMs,
  };
  const confirmationId = await tx.insertEvidence(predecessor ? Object.freeze(evidence) : evidence);
  if ((predecessor && confirmationId === predecessor.confirmationId) || !id(confirmationId)) throw new Error("personal-alias-create: missing evidence ID");
  const receipt = Object.freeze({ aliasId: row.id, variantId: row.variantId, aliasRevision, confirmationId, confirmationHash });
  await tx.recordRequest(holderId, target.requestKey, fingerprint, receipt);
  return { kind: "created", receipt };
}

// Snapshot the trusted store's primitive readback before yielding again.
function snapshotSuccessorRequest(raw: RequestRecord | null): RequestRecord | null {
  if (raw === null) return null;
  const { fingerprint, state, receipt } = raw;
  const { aliasId, variantId, aliasRevision, confirmationId, confirmationHash } = receipt;
  if (typeof fingerprint !== "string" || !revisionPattern.test(fingerprint)
      || (state !== "active" && state !== "revoked") || !id(aliasId) || !id(variantId) || !id(confirmationId)
      || typeof aliasRevision !== "string" || !revisionPattern.test(aliasRevision)
      || typeof confirmationHash !== "string" || !revisionPattern.test(confirmationHash)) {
    throw new Error("personal-alias-successor: inconsistent request binding");
  }
  return Object.freeze({ fingerprint, state, receipt:Object.freeze({
    aliasId, variantId, aliasRevision, confirmationId, confirmationHash,
  }) });
}

/** Opt-in inactive first-successor core. The trusted proof authority must
 * explicitly confirm this new mapping after the exact predecessor revocation,
 * with an authorized retention deadline. No V1 inference, issuer, route, or
 * reactivation of a revoked row is supplied by this function. */
export function createConfirmedSuccessorPrivateAlias(deps: Readonly<{
  authenticateHolder(): Promise<number | null>;
  normalizeAlias(value: string): string;
  nowMs(): number;
  transact<T>(run: (tx: PersonalAliasSuccessorTx) => Promise<T>): Promise<T>;
}>) {
  return async (input: unknown): Promise<Result> => {
    if (!input || typeof input !== "object" || Array.isArray(input)) return { kind: "denied" };
    const v = input as Record<string, unknown>;
    const fields = ["requestKey", "alias", "variantId", "variantRevision", "predecessorRequestKey",
      "predecessorAliasId", "predecessorAliasRevision", "predecessorVariantRevision", "predecessorRevocationHash"];
    if (Object.keys(v).length !== fields.length || !fields.every(field => Object.hasOwn(v, field))) return { kind: "denied" };
    const command = readCommand({ requestKey: v.requestKey, alias: v.alias,
      variantId: v.variantId, variantRevision: v.variantRevision });
    const { predecessorRequestKey, predecessorAliasId, predecessorAliasRevision, predecessorVariantRevision, predecessorRevocationHash } = v;
    if (!command || typeof predecessorRequestKey !== "string" || !keyPattern.test(predecessorRequestKey)
        || command.requestKey === predecessorRequestKey || !id(predecessorAliasId)
        || typeof predecessorAliasRevision !== "string" || !revisionPattern.test(predecessorAliasRevision)
        || typeof predecessorVariantRevision !== "string" || !revisionPattern.test(predecessorVariantRevision)
        || typeof predecessorRevocationHash !== "string" || !revisionPattern.test(predecessorRevocationHash)) {
      return { kind: "denied" };
    }
    const holderId = await deps.authenticateHolder();
    if (!id(holderId)) return { kind: "denied" };
    const normalizedAlias = deps.normalizeAlias(command.alias);
    if (typeof normalizedAlias !== "string" || !normalizedAlias || [...normalizedAlias].length > 191) return { kind: "denied" };
    const target: PersonalAliasSuccessorTarget = Object.freeze({ ...command, holderId, normalizedAlias,
      predecessorRequestKey, predecessorAliasId, predecessorAliasRevision, predecessorVariantRevision, predecessorRevocationHash });
    const fingerprint = digest(JSON.stringify([
      "successor-private-alias-v1", holderId, command.requestKey, command.alias, normalizedAlias,
      command.variantId, command.variantRevision, predecessorRequestKey, predecessorAliasId,
      predecessorAliasRevision, predecessorVariantRevision, predecessorRevocationHash,
    ]));
    return deps.transact<Result>(async tx => {
      const previous = snapshotSuccessorRequest(await tx.readRequest(holderId, target.requestKey));
      if (previous) {
        if (previous.fingerprint !== fingerprint) return { kind: "conflict" };
        if (previous.state === "revoked") return { kind: "previously_revoked" };
        return { kind: "replayed", receipt: previous.receipt };
      }
      const predecessor = snapshotSuccessorRequest(await tx.readRequest(holderId, target.predecessorRequestKey));
      if (!predecessor || predecessor.state !== "revoked" ||
          predecessor.receipt.aliasId !== target.predecessorAliasId ||
          predecessor.receipt.aliasRevision !== target.predecessorAliasRevision ||
          !id(predecessor.receipt.variantId) ||
          !id(predecessor.receipt.confirmationId) || !revisionPattern.test(predecessor.receipt.confirmationHash)) {
        return { kind: "denied" };
      }
      // Reconstruct the *original first acquisition* identity from its
      // exact receipt. A successor binding (or lost older history) can never
      // become a first acquisition merely because only one row is visible.
      const expectedPriorFingerprint = digest(JSON.stringify([
        "first-private-alias-v1", holderId, predecessorRequestKey, command.alias,
        normalizedAlias, predecessor.receipt.variantId, predecessorVariantRevision,
      ]));
      if (predecessor.fingerprint !== expectedPriorFingerprint) return { kind: "denied" };
      const history = await tx.readSingleRevokedPredecessor(target);
      const revokedAtMs = history?.revokedAtMs;
      if (typeof revokedAtMs !== "number" || !validTime(revokedAtMs)) return { kind: "conflict" };
      const returnedProof = await tx.readSuccessorProof(target);
      // Detach before the clock, eligibility port or any write can yield.
      const proof = returnedProof ? Object.freeze({ ...returnedProof }) : null;
      const now = deps.nowMs();
      if (!proof || proof.purpose !== "successor_private_alias" || !validTime(now)
          || !validTime(proof.confirmedAtMs) || !validTime(proof.validUntilMs) || !validTime(proof.evidenceUntilMs)
          // Stored revocation and confirmation timestamps are second-grain.
          // Same-second ordering cannot establish a fresh confirmation.
          || Math.floor(proof.confirmedAtMs / 1000) * 1000 <= revokedAtMs
          || proof.confirmedAtMs > now || proof.validUntilMs <= now || proof.evidenceUntilMs <= now
          || !Object.keys(target).every(key => proof[key as keyof PersonalAliasSuccessorTarget] === target[key as keyof PersonalAliasSuccessorTarget])) {
        return { kind: "denied" };
      }
      if (await tx.isEligibleVariant(target.variantId, target.variantRevision) !== true) return { kind: "denied" };
      const beforeWrite = deps.nowMs();
      if (!validTime(beforeWrite) || beforeWrite < proof.confirmedAtMs
          || beforeWrite >= Math.min(proof.validUntilMs, proof.evidenceUntilMs)) return { kind: "denied" };
      return persistPrivateAlias(tx, target, proof, fingerprint, predecessor.receipt);
    });
  };
}
