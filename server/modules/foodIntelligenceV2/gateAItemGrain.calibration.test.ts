import { describe, expect, it } from "vitest";

// #1311/#1335, ADR §8.12: synthetic preflight of the measurement method,
// not an extract, an eligibility policy or evidence that Gate A passed.
type Outcome = "mapped" | "unmapped" | "quarantined";
type Item = { id: number; meal: number; outcome: Outcome; photo?: string };
type Media = { meal: number; kind: "image" | "audio"; key: string };
type Row = Pick<Item, "id" | "outcome"> & { modality: "image" | "unknown" };
const items: Item[] = [
  { id: 1, meal: 10, outcome: "mapped", photo: "photo-a" },
  { id: 2, meal: 10, outcome: "mapped" },
  { id: 3, meal: 20, outcome: "unmapped" },
];
const media: Media[] = [
  { meal: 10, kind: "image", key: "photo-a" },
  { meal: 10, kind: "audio", key: "voice-a" },
  { meal: 50, kind: "image", key: "photo-a" },
];

function itemRows(eligible: readonly Item[], attachments: readonly Media[]): Row[] {
  return eligible.map(item => ({
    id: item.id, outcome: item.outcome,
    modality: attachments.some(attachment => attachment.meal === item.meal &&
      attachment.kind === "image" && attachment.key === item.photo) ? "image" : "unknown",
  }));
}

function reconcile(eligible: readonly number[], rows: readonly Row[]) {
  const expected = new Set(eligible);
  if (expected.size !== eligible.length) throw new Error("duplicate in eligible population");
  const byOutcome = { mapped: 0, unmapped: 0, quarantined: 0 };
  const byModality = { image: 0, unknown: 0 };
  for (const row of rows) {
    if (!expected.delete(row.id)) throw new Error("duplicate or unexpected classified item");
    byOutcome[row.outcome]++;
    byModality[row.modality]++;
  }
  if (expected.size) throw new Error("missing eligible item");
  return { eligible: eligible.length, byOutcome, byModality };
}

describe("synthetic Gate A preflight: one eligible row per consumption item", () => {
  it("does not drop unlinked items or derive modality from meal attachments", () => {
    expect(reconcile([1, 2, 3], itemRows(items, media))).toEqual({
      eligible: 3, byOutcome: { mapped: 2, unmapped: 1, quarantined: 0 },
      byModality: { image: 1, unknown: 2 },
    });
  });

  it("requires the media key and meal to match, and preserves quarantine", () => {
    const rows = itemRows([...items, { id: 4, meal: 40, outcome: "quarantined", photo: "photo-a" },
      { id: 5, meal: 10, outcome: "unmapped", photo: "voice-a" }], media);
    expect(rows.slice(3)).toEqual([
      { id: 4, outcome: "quarantined", modality: "unknown" },
      { id: 5, outcome: "unmapped", modality: "unknown" },
    ]);
    expect(reconcile([1, 2, 3, 4, 5], rows)).toEqual({
      eligible: 5, byOutcome: { mapped: 2, unmapped: 2, quarantined: 1 },
      byModality: { image: 1, unknown: 4 },
    });
  });

  it("rejects dropped, cross-population and duplicated rows instead of publishing a rate", () => {
    const rows = itemRows(items, media);
    expect(() => reconcile([1, 1, 2, 3], rows)).toThrow("duplicate in eligible population");
    expect(() => reconcile([1, 2, 3], rows.slice(0, 2))).toThrow("missing eligible item");
    expect(() => reconcile([1, 2, 3], [...rows, { ...rows[0], id: 4 }]))
      .toThrow("duplicate or unexpected classified item");
    expect(() => reconcile([1, 2, 3], [rows[0], rows[0], ...rows.slice(1)]))
      .toThrow("duplicate or unexpected classified item");
  });
});
