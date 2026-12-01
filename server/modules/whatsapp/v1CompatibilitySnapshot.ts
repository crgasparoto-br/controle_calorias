import { createHash, timingSafeEqual } from "node:crypto";

export type WhatsappV1CompatibilityPin = Readonly<{ revision: string; sha256: string }>;
type Transform = "phrase" | "before-letter" | "count-before-letter";
type Kind = "food" | "brand" | "quantity" | "spelling" | "regionalism";
type Rule = Readonly<{
  raw: string; forms: readonly string[]; output: string; kind: Kind; score: number; transform: Transform;
}>;
export type WhatsappV1CompatibilitySnapshot = Readonly<{
  revision: string; rules: readonly Rule[]; uncertain: readonly string[];
}>;

const MAX_BYTES = 4096;
const revisionPattern = /^[a-z0-9][a-z0-9.-]{0,63}$/u;
const digestPattern = /^[a-f0-9]{64}$/u;
const token = /^[\p{L}]+(?: [\p{L}]+){0,7}$/u;
const output = /^[\p{L}' ]{1,80}$/u;
const kinds = new Set<unknown>(["food", "brand", "quantity", "spelling", "regionalism"]);
const transforms = new Set<unknown>(["phrase", "before-letter", "count-before-letter"]);

function record(x: unknown): x is Record<string, unknown> {
  return x !== null && typeof x === "object" && !Array.isArray(x);
}

function keys(x: Record<string, unknown>, expected: readonly string[]) {
  return Object.keys(x).length === expected.length && expected.every(k => Object.hasOwn(x, k));
}

function word(x: unknown): x is string {
  return typeof x === "string" && x.length <= 80 && token.test(x);
}

/**
 * Dormant contract only. The pin must come from independently governed
 * configuration, never from the same payload or a caller's message. Neither a
 * trusted pin source nor a production consumer is introduced here.
 * Snapshot bytes are compact JSON; rejecting non-round-trip bytes also
 * rejects duplicate members and lossy UTF-8 rather than silently normalizing.
 */
export function readWhatsappV1CompatibilitySnapshot(
  bytes: Uint8Array | null, pin: WhatsappV1CompatibilityPin | null,
): WhatsappV1CompatibilitySnapshot | null {
  if (!bytes || bytes.byteLength === 0 || bytes.byteLength > MAX_BYTES ||
      !pin || typeof pin.revision !== "string" || !revisionPattern.test(pin.revision) ||
      typeof pin.sha256 !== "string" || !digestPattern.test(pin.sha256)) return null;
  const copy = Buffer.from(bytes);
  const digest = createHash("sha256").update(copy).digest();
  if (!timingSafeEqual(digest, Buffer.from(pin.sha256, "hex"))) return null;
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(copy));
  } catch {
    return null;
  }
  if (!record(value) || !Buffer.from(JSON.stringify(value)).equals(copy) ||
      !keys(value, ["schema", "locale", "revision", "rules", "uncertain"]) ||
      value.schema !== 1 || value.locale !== "pt-BR" || value.revision !== pin.revision ||
      !Array.isArray(value.rules) || value.rules.length < 1 || value.rules.length > 16 ||
      !Array.isArray(value.uncertain) || value.uncertain.length < 1 || value.uncertain.length > 12) return null;
  const seen = new Set<string>();
  const forms = new Set<string>();
  const rules: Rule[] = [];
  for (const row of value.rules) {
    if (!record(row) || !keys(row, ["raw", "forms", "output", "kind", "score", "transform"]) ||
        !word(row.raw) || seen.has(row.raw.toLowerCase()) || !kinds.has(row.kind) ||
        !transforms.has(row.transform) || typeof row.output !== "string" || !output.test(row.output) ||
        !row.output.trim() || typeof row.score !== "number" || !Number.isFinite(row.score) ||
        row.score < 0 || row.score > 1 || !Array.isArray(row.forms) ||
        row.forms.length < 1 || row.forms.length > 3 || !row.forms.every(word)) return null;
    for (const form of row.forms) {
      const key = form.toLowerCase();
      if (forms.has(key)) return null;
      forms.add(key);
    }
    seen.add(row.raw.toLowerCase());
    rules.push(Object.freeze({
      raw: row.raw, forms: Object.freeze([...row.forms]), output: row.output,
      kind: row.kind as Kind, score: row.score, transform: row.transform as Transform,
    }));
  }
  if (!value.uncertain.every(x => word(x) && !x.includes(" ")) ||
      new Set(value.uncertain.map(x => x.toLowerCase())).size !== value.uncertain.length) return null;
  return Object.freeze({
    revision: pin.revision,
    rules: Object.freeze(rules),
    uncertain: Object.freeze([...value.uncertain]),
  });
}
