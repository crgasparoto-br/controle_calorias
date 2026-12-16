import { createHash } from "node:crypto";

/**
 * docs/design-docs/adr-taco-v1-catalog-maintenance-1502.md.
 * One versioned maintenance decision, not an entry point for additional exceptions.
 */
export const TACO_MAINTENANCE_1502 = {
  path: "server/tacoCatalog.json",
  previous: "70d1775a4e6e9d372a2358aa9fc343a3a947794968a80d0f00839a7240cff910",
  corrected: "01c5e6f3bdf7c3a3124534740c1deabea744ec1a8ef39d4c41c75764a4321bbb",
  legacyIdentity: "c1343774",
} as const;

export function tacoMaintenanceIdentity(content: string) {
  const digest = createHash("sha256").update(content, "utf8").digest("hex");
  const disposition = digest === TACO_MAINTENANCE_1502.corrected ? "approved-removal" :
    digest === TACO_MAINTENANCE_1502.previous ? "original" : "unrecognized";
  // New bytes cannot inherit a 32-bit legacy fingerprint, even if the normalized
  // JSON digest happens to collide. Both pinned objects still emit the same debt.
  return {
    disposition,
    digest,
    fingerprintDigest: disposition === "unrecognized" ? digest : TACO_MAINTENANCE_1502.legacyIdentity,
  };
}

export function isTacoMaintenanceRollback(
  current: string | undefined,
  base: string | undefined,
) {
  return current !== undefined && base !== undefined &&
    tacoMaintenanceIdentity(base).disposition === "approved-removal" &&
    tacoMaintenanceIdentity(current).disposition === "original";
}
