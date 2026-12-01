import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { readWhatsappV1CompatibilitySnapshot as read } from "./v1CompatibilitySnapshot";

function fixture() {
  return {
    schema: 1,
    locale: "pt-BR",
    revision: "test-r1",
    rules: [{ raw: "termo alfa", forms: ["termo alfa"], output: "termo beta", kind: "spelling", score: 0.9, transform: "phrase" }],
    uncertain: ["indefinido"],
  };
}
const encode = (value: unknown) => Buffer.from(JSON.stringify(value));
const authority = (bytes: Uint8Array, revision = "test-r1") => ({
  revision, sha256: createHash("sha256").update(bytes).digest("hex"),
});

describe("dormant WhatsApp V1 compatibility snapshot", () => {
  it("validates exact bytes and returns immutable data without installing anything", () => {
    const p = fixture();
    const bytes = encode(p);
    const result = read(bytes, authority(bytes));
    expect(result).toEqual({ revision: p.revision, rules: p.rules, uncertain: p.uncertain });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result?.rules[0]?.forms)).toBe(true);
    bytes.fill(0);
    expect(result?.rules[0]?.forms).toEqual(["termo alfa"]);
  });

  it("rejects absent bytes or approval and wrong digest or revision", () => {
    const a = encode(fixture());
    const b = encode({ ...fixture(), uncertain: ["alternativo"] });
    expect(read(null, authority(a))).toBeNull();
    expect(read(a, null)).toBeNull();
    expect(read(b, authority(a))).toBeNull();
    expect(read(a, authority(a, "old-r1"))).toBeNull();
    expect(read(a, { revision: "test-r1", sha256: "bad" })).toBeNull();
  });

  it("rejects duplicates and noncanonical or corrupt bytes independently of digest", () => {
    for (const bytes of [
      Buffer.from(JSON.stringify(fixture()).replace('"schema":1', '"schema":0,"schema":1')),
      Buffer.from(JSON.stringify(fixture()) + "\n"),
      Buffer.from([0xff, 0x05]),
      Buffer.alloc(4097),
      Buffer.alloc(0),
    ]) expect(read(bytes, authority(bytes))).toBeNull();
  });

  it("rejects unsupported contract and unknown keys even when the bytes are pinned", () => {
    for (const value of [{ ...fixture(), schema: 2 }, { ...fixture(), locale: "pt" },
      { ...fixture(), source: "unapproved" }, { ...fixture(), rules: [] }]) {
      const bytes = encode(value);
      expect(read(bytes, authority(bytes))).toBeNull();
    }
  });

  it("rejects malformed, overlapping, or unbounded rules and terms", () => {
    const p = fixture(), [rule] = p.rules;
    for (const value of [
      { ...p, rules: [{ ...rule, kind: "command" }] },
      { ...p, rules: [{ ...rule, transform: "program" }] },
      { ...p, rules: [{ ...rule, score: 1.01 }] },
      { ...p, rules: [{ ...rule, output: "    " }] },
      { ...p, rules: [{ ...rule, forms: ["(.*)+"] }] },
      { ...p, rules: [rule, { ...rule, raw: "outro termo", forms: ["Termo alfa"] }] },
      { ...p, uncertain: ["indefinido", "Indefinido"] },
      { ...p, uncertain: ["duas palavras"] },
      { ...p, rules: [{ ...rule, forms: ["a".repeat(81)] }] },
    ]) {
      const bytes = encode(value);
      expect(read(bytes, authority(bytes))).toBeNull();
    }
  });
});
