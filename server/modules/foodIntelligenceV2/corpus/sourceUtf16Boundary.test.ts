import { describe, expect, it } from "vitest";
import { hasSourceUtf16Boundary } from "./sourceUtf16Boundary";

describe("source UTF-16 boundaries", () => {
  it.each([
    ["", 0, true],
    ["ação", 1, true],
    ["a😀b", 1, true],
    ["a😀b", 2, false],
    ["a😀b", 3, true],
    ["a😀b", 4, true],
    ["\uD800", 1, true],
    ["\uDC00\uD800", 1, true],
    ["A𐐷Z", 2, false],
  ] as const)("preserves %j at offset %i", (source, offset, expected) => {
    expect(hasSourceUtf16Boundary(source, offset)).toBe(expected);
  });
});
