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

// Compare tokens from fields whose syntax is already validated, without
// introducing another food lexicon or changing the supplied bytes.
const tokenComparison = new Intl.Collator("pt-BR", { sensitivity: "base" });
const words = (phrase: string) => phrase.replaceAll("'", " ").split(" ").filter(Boolean);
const sameTokens = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((word, i) => tokenComparison.compare(word, b[i]) === 0);

function containsPhrase(haystack: readonly string[], needle: readonly string[]) {
  return haystack.some((_, index) => sameTokens(haystack.slice(index, index + needle.length), needle));
}

function overlappingPhrases(a: readonly string[], b: readonly string[]) {
  if (containsPhrase(a, b) || containsPhrase(b, a)) return true;
  for (let n = 1; n < Math.min(a.length, b.length); n++) {
    if (sameTokens(a.slice(-n), b.slice(0, n)) ||
        sameTokens(b.slice(-n), a.slice(0, n))) return true;
  }
  return false;
}

/**
 * Dormant contract only. The pin must come from independently governed
 * configuration, never from the same payload or a caller's message. Neither a
 * trusted pin source nor a production consumer is introduced here.
 * Snapshot bytes are compact JSON; rejecting non-round-trip bytes also
 * rejects duplicate members and lossy UTF-8 rather than silently normalizing.
 * No precedence is inferred: separate rules may not share a match span, an
 * output may not trigger another rule, and uncertainty may not overlap rule
 * vocabulary. A rule may list its own raw spelling as a form and may emit a
 * spelling equivalent to its own input; any future consumer must apply a
 * match once, not rescan its own output. Intentional legacy precedence is
 * not expressible by this version, which is not a drop-in V1 replacement.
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
  const inputs: string[][][] = [];
  const rules: Rule[] = [];
  for (const row of value.rules) {
    if (!record(row) || !keys(row, ["raw", "forms", "output", "kind", "score", "transform"]) ||
        !word(row.raw) || !kinds.has(row.kind) ||
        !transforms.has(row.transform) || typeof row.output !== "string" || !output.test(row.output) ||
        !row.output.trim() || typeof row.score !== "number" || !Number.isFinite(row.score) ||
        row.score < 0 || row.score > 1 || !Array.isArray(row.forms) ||
        row.forms.length < 1 || row.forms.length > 3 || !row.forms.every(word)) return null;
    const forms = row.forms.map(words);
    if (forms.some((form, index) => forms.slice(0, index).some(other => overlappingPhrases(form, other)))) return null;
    const keysForRule = [words(row.raw), ...forms];
    if (inputs.some(other => other.some(a => keysForRule.some(b => overlappingPhrases(a, b))))) return null;
    inputs.push(keysForRule);
    rules.push(Object.freeze({
      raw: row.raw, forms: Object.freeze([...row.forms]), output: row.output,
      kind: row.kind as Kind, score: row.score, transform: row.transform as Transform,
    }));
  }
  if (!value.uncertain.every(x => word(x) && !x.includes(" "))) return null;
  const uncertain = value.uncertain.map(words);
  if (uncertain.some((term, i) => uncertain.slice(0, i).some(previous => sameTokens(term, previous)))) return null;
  for (const [index, rule] of rules.entries()) {
    const replacement = words(rule.output);
    if (replacement.length === 0 || uncertain.some(term => containsPhrase(replacement, term) ||
        inputs[index].some(phrase => containsPhrase(phrase, term))) ||
        inputs.some((other, owner) => owner !== index &&
          other.some(phrase => overlappingPhrases(replacement, phrase)))) return null;
  }
  return Object.freeze({
    revision: pin.revision,
    rules: Object.freeze(rules),
    uncertain: Object.freeze([...value.uncertain]),
  });
}
