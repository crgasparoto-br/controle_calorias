export function hasSourceUtf16Boundary(text: string, at: number): boolean {
  return !(/[\uD800-\uDBFF]/u.test(text[at - 1] ?? "") && /[\uDC00-\uDFFF]/u.test(text[at] ?? ""));
}
