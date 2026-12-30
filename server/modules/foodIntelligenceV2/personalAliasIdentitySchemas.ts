/** Shared transport identity contract for personal-alias acquisition and
 * revocation. These are opaque request identities and SHA-256 receipts, not
 * food surface, lexical knowledge, authorization or materiality decisions. */
import { z } from "zod";

export const personalAliasRequestKeySchema = z.string().min(16).max(128).regex(/^[A-Za-z0-9_-]+$/);
export const personalAliasSha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

export function isPersonalAliasRequestKey(value: unknown): value is string {
  return personalAliasRequestKeySchema.safeParse(value).success;
}

export function isPersonalAliasSha256(value: unknown): value is string {
  return personalAliasSha256Schema.safeParse(value).success;
}
