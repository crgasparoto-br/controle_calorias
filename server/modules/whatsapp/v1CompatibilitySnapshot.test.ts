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
const makeTestPin = (bytes: Uint8Array, revision = "test-r1") => ({
  revision, sha256: createHash("sha256").update(bytes).digest("hex"),
});

describe("dormant WhatsApp V1 compatibility snapshot", () => {
  it("validates exact bytes and returns immutable data without installing anything", () => {
    const p = fixture();
    const bytes = encode(p);
    const result = read(bytes, makeTestPin(bytes));
    expect(result).toEqual({ revision: p.revision, rules: p.rules, uncertain: p.uncertain });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result?.rules[0]?.forms)).toBe(true);
    bytes.fill(0);
    expect(result?.rules[0]?.forms).toEqual(["termo alfa"]);
  });

  it("rejects absent bytes or pin and wrong digest or revision", () => {
    const a = encode(fixture());
    const b = encode({ ...fixture(), uncertain: ["alternativo"] });
    expect(read(null, makeTestPin(a))).toBeNull();
    expect(read(a, null)).toBeNull();
    expect(read(b, makeTestPin(a))).toBeNull();
    expect(read(a, makeTestPin(a, "old-r1"))).toBeNull();
    expect(read(a, { revision: "test-r1", sha256: "bad" })).toBeNull();
  });

  it("rejects duplicates and noncanonical or corrupt bytes independently of digest", () => {
    for (const bytes of [
      Buffer.from(JSON.stringify(fixture()).replace('"schema":1', '"schema":0,"schema":1')),
      Buffer.from(JSON.stringify(fixture()).replace('"score":0.9', '"score":0.1,"score":0.9')),
      Buffer.from(JSON.stringify(fixture()) + "\n"),
      Buffer.from([0xff, 0x05]),
      Buffer.alloc(4097),
      Buffer.alloc(0),
    ]) expect(read(bytes, makeTestPin(bytes))).toBeNull();
  });

  it("rejects unsupported contract and unknown keys even when the bytes are pinned", () => {
    for (const value of [{ ...fixture(), schema: 2 }, { ...fixture(), locale: "pt" },
      { ...fixture(), source: "unapproved" }, { ...fixture(), rules: [] }]) {
      const bytes = encode(value);
      expect(read(bytes, makeTestPin(bytes))).toBeNull();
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
      expect(read(bytes, makeTestPin(bytes))).toBeNull();
    }
  });

  it("rejects lexical conflicts even with the exact pin, without substring false positives", () => {
    const p = fixture(), [rule] = p.rules;
    const other = { ...rule, raw: "outro", forms: ["outro"], output: "gama" };
    for (const value of [
      { ...p, uncertain: ["Álfa"] },
      { ...p, rules: [{ ...rule, raw: "indefinido" }] },
      { ...p, rules: [{ ...rule, output: "fica indefinido" }] },
      { ...p, uncertain: ["vago", "vágo"] },
      { ...p, rules: [rule, { ...other, raw: "Termo álfa" }] },
      { ...p, rules: [rule, { ...other, forms: ["álfa"] }] },
      { ...p, rules: [rule, { ...other, forms: ["alfa extra"] }] },
      { ...p, rules: [rule, { ...other, raw: "termo alfa" }] },
      { ...p, rules: [rule, { ...other, forms: ["beta"] }] },
      { ...p, rules: [{ ...rule, forms: ["faixa longa", "longa"] }] },
    ]) {
      const bytes = encode(value);
      expect(read(bytes, makeTestPin(bytes))).toBeNull();
    }
    const bytes = encode({ ...p, uncertain: ["alf"] });
    expect(read(bytes, makeTestPin(bytes))?.uncertain).toEqual(["alf"]);
  });

  it("enforces each cardinality and the revision grammar with correct digests", () => {
    const p = fixture(), [rule] = p.rules;
    const letters = "abcdefghijklmnopq";
    const rules = [...letters].map(letter => ({
      ...rule, raw: letter, forms: [letter], output: "destino",
    }));
    const terms = [...letters.slice(0, 13)].map(letter => "incerto" + letter);
    for (const value of [{ ...p, rules }, { ...p, uncertain: terms },
      { ...p, rules: [{ ...rule, forms: ["a", "b", "c", "d"] }] }]) {
      const bytes = encode(value);
      expect(read(bytes, makeTestPin(bytes))).toBeNull();
    }
    const limit = encode({ ...p, rules: rules.slice(0, 16), uncertain: terms.slice(0, 12) });
    expect(read(limit, makeTestPin(limit))?.rules.length).toBe(16);
    for (const revision of ["", "Wrong", "bad/slash", "a".repeat(65)]) {
      const bytes = encode({ ...p, revision });
      expect(read(bytes, makeTestPin(bytes, revision))).toBeNull();
    }
  });

  it("preserves disjoint kinds and transforms as data, without applying them", () => {
    const p = fixture(), [rule] = p.rules;
    const rules = [
      { ...rule, raw: "pao", forms: ["pao", "po"], output: "pão", score: 0 },
      { ...rule, raw: "centena", forms: ["centena"], kind: "quantity", transform: "count-before-letter", score: 1 },
      { ...rule, raw: "terço", forms: ["terço"], kind: "brand", transform: "before-letter" },
      { ...rule, raw: "delta", forms: ["delta"], kind: "food" },
      { ...rule, raw: "gama", forms: ["gama"], kind: "regionalism" },
    ];
    const bytes = encode({ ...p, rules });
    expect(read(bytes, makeTestPin(bytes))?.rules).toEqual(rules);
  });
});
