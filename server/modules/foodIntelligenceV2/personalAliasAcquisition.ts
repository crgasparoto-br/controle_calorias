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

      const row = await tx.insertAndReadAlias(target, proof.confirmedAtMs);
      if (!id(row.id) || row.holderId !== holderId || row.variantId !== target.variantId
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
      const confirmationId = await tx.insertEvidence({
        holderId, variantId: row.variantId, subjectKey: "personal-alias-confirmation:v1:" + row.id,
        contentHash: confirmationHash, payloadJson, capturedAtMs: row.confirmedAtMs,
        retentionUntilMs: proof.evidenceUntilMs,
      });
      if (!id(confirmationId)) throw new Error("personal-alias-create: missing evidence ID");
      const receipt = Object.freeze({ aliasId: row.id, variantId: row.variantId, aliasRevision, confirmationId, confirmationHash });
      await tx.recordRequest(holderId, target.requestKey, fingerprint, receipt);
      return { kind: "created", receipt };
    });
  };
}
