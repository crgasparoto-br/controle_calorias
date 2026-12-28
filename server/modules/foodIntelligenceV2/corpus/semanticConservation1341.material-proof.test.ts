import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { FOOD_CONTRACT_LIMITS } from "../contracts";
import { diagnoseFoodMaterialClarificationEvidence, diagnoseFoodMaterialPendingIncrements, diagnoseFoodMaterialUnquantifiedIncrements, diagnoseFoodMaterialOwnerAlternatives, type GovernedLexiconEntry } from "../linguisticComprehension";
import { parseFoodMaterialObservationBatch, type FoodMaterialObservation } from "../schemas";
import { comparePublicClarificationProof, comparePublicTextTranscriptPreservation, compareSealedMaterialProof, compareSealedUnquantifiedMaterialProof, compareSealedUnquantifiedMaterialProofWithPlan, compareSealedUnquantifiedMaterialPairs, prepareMaterialProofInputs, prepareUnquantifiedMaterialProofInputs, preflightUnquantifiedMaterialProofReference } from "./semanticConservation1341.material-proof.test.support";

import { genericReferenceProfile,genericReferenceProfileV2,prepareGenericReferenceInputs,prepareGenericReferenceInputsV2,preflightGenericReference,preflightGenericReferenceV2,compareGenericReference,compareGenericReferenceV2,genericReferenceProfileV3,prepareGenericReferenceInputsV3,preflightGenericReferenceV3,compareGenericReferenceV3,summarizeGenericReferenceV3 } from "./semanticConservation1341.generic-reference.test.support";

const ref = {
  studyId: "b".repeat(32), parserSha: "c".repeat(40), comparatorSha: "d".repeat(40),
  adrSha256: "e".repeat(64), lockfileSha256: "f".repeat(64), lexiconRevision: "public-authored",
};
const runId = "a".repeat(32), profile = "r3-material-proof-v1";
const json = (x: unknown) => Buffer.from(JSON.stringify(x));
const digest = (x: Uint8Array) => createHash("sha256").update(x).digest("hex");
type Mode = "text" | "audio_transcript";
const lex = (term: string, id: number, extra: Partial<GovernedLexiconEntry> = {}): GovernedLexiconEntry => ({
  term, normalizedTerm: term, id, locale: "pt-BR", scope: "global", userId: null, source: null,
  status: "verified", current: true, validFrom: null, validTo: null, confidence: null, requiresClarification: false,
  kind: "alias_surface", targetType: "food_variant", targetRef: "public-author-" + id, ...extra,
});
const snapshot = [lex("bolo", 1), lex("anis", 2), lex("crepe", 3),
  lex("medidores", 4, { kind: "unit_term", targetType: "canonical_term", targetRef: "copo" }),
  lex("medidores", 5, { kind: "portion_term", targetType: "canonical_term", targetRef: "fatia" })];
const publicText = "🍐 2 fatias de pão com 3 g de canela; bolo sem anis; MAIS 4 fatias; mais um pouco; figos";
const conflictText = "2 medidores de crepe sem anis; 3 damascos";
const at = (raw: string, literal: string, from = 0) => {
  const start = raw.indexOf(literal, from);
  if (start < 0) throw new Error("authored reference text mismatch");
  return { start, end: start + literal.length };
};
const input = (n: number, text = publicText, modality: Mode = "text", semanticGroup = "9".repeat(32)) =>
  ({ id: String(n).repeat(32), text, modality, split: "holdout", semanticGroup });
type Input = ReturnType<typeof input>;

function authoredFacts(raw: string) {
  // Authored from the wording/roles and fixed synthetic S2 snapshot, before
  // invoking the producer. These are not reconstructed output expectations.
  return [
    { kind: "ingredient-measured", scope: at(raw, "🍐 2 fatias de pão com 3 g de canela"),
      owner: { name: at(raw, "pão"), nameHint: "pao", whole: { status: "exact", value: 2, unit: "fatia",
        measure: at(raw, "2 fatias"), serving: at(raw, "2 fatias de") } },
      ingredient: at(raw, "canela"), amount: { value: 3, unit: "g", measure: at(raw, "3 g") } },
    { kind: "negation-local", scope: at(raw, "bolo sem anis"),
      owner: { name: at(raw, "bolo"), nameHint: "bolo", lexical: { entryId: 1, variant: "public-author-1" },
        whole: { status: "absent" } },
      operator: at(raw, "sem"), ingredient: at(raw, "anis") },
    { kind: "pending-increment", scope: at(raw, "MAIS 4 fatias"), operator: at(raw, "MAIS"),
      amount: { value: 4, unit: "fatia", measure: at(raw, "4 fatias") } },
    { kind: "independent-sibling", scope: at(raw, "figos"),
      owner: { name: at(raw, "figos"), nameHint: "figos", whole: { status: "absent" } } },
  ];
}

function conflictFacts(raw: string) {
  const wording = at(raw, "2 medidores");
  return [
    { kind: "negation-local", scope: at(raw, "2 medidores de crepe sem anis"),
      owner: { name: at(raw, "crepe"), nameHint: "crepe", lexical: { entryId: 3, variant: "public-author-3" }, whole: {
        status: "unit-conflict", serving: at(raw, "2"),
        hypotheses: [{ value: 2, unit: "copo", serving: wording }, { value: 2, unit: "fatia", serving: wording }],
      } }, operator: at(raw, "sem"), ingredient: at(raw, "anis") },
    { kind: "independent-sibling", scope: at(raw, "3 damascos"),
      owner: { name: at(raw, "damascos"), nameHint: "damascos", whole: {
        status: "exact", value: 3, unit: "un", measure: at(raw, "3"), serving: at(raw, "3"),
      } } },
  ];
}

function seal(entries: Input[], outputRows: unknown[], labels: unknown[] = entries.map(row =>
  ({ id: row.id, facts: authoredFacts(row.text) })), manifestChange: Record<string, unknown> = {},
  lexicalEntries = snapshot) {
  const lexiconSnapshot = json(lexicalEntries), inputs = json(entries), outputs = json(outputRows);
  const labelBytes = json({ nonce: "1".repeat(64), rows: labels });
  const manifest = json({ profile, schemaVersion: 1, ...ref, lexiconSha256: digest(lexiconSnapshot),
    inputsSha256: digest(inputs), labelsSha256: digest(labelBytes), caseCount: entries.length, ...manifestChange });
  const receipt = json({ profile: manifestChange.profile ?? profile, schemaVersion: 1, studyId: ref.studyId, runId, parserSha: ref.parserSha,
    manifestSha256: digest(manifest), outputsSha256: digest(outputs) });
  return { manifest, inputs, outputs, receipt, lexiconSnapshot, adrSha256: ref.adrSha256, lockfileSha256: ref.lockfileSha256,
    pinnedManifestSha256: digest(manifest), pinnedReceiptSha256: digest(receipt),
    parserCheckoutSha: ref.parserSha, comparatorCheckoutSha: ref.comparatorSha, expectedRunId: runId,
    readLabels: vi.fn(() => labelBytes) };
}

async function capture(entry: Input, lexiconEntries = snapshot) {
  return diagnoseFoodMaterialPendingIncrements({
    rawText: entry.text, modality: entry.modality, sourceRef: "c1b:" + entry.id,
    lexiconRevision: ref.lexiconRevision, ownerUserId: null, locale: "pt-BR", now: new Date("2026-11-25T00:00:00Z"),
  }, { load: async () => lexiconEntries });
}
async function mixed(entry = input(1)) {
  const r = await capture(entry);
  if (r.ok || r.reason !== "unproven-material") throw new Error("public control did not produce mixed batch");
  return r;
}

describe("sealed material proof, only public synthetic controls", () => {
  it("runs the label-blind API through the current opt-in producer in both modalities", async () => {
    const entries = [input(1), input(2, publicText, "audio_transcript")];
    const setup = seal(entries, []);
    const plan = prepareMaterialProofInputs(setup);
    expect(plan).toEqual({ lexiconRevision: ref.lexiconRevision, inputs: entries.map(x => ({
      id: x.id, rawText: x.text, modality: x.modality, sourceRef: "c1b:" + x.id,
    })) });
    expect(setup.readLabels).not.toHaveBeenCalled();
    const results = await Promise.all(plan.inputs.map(async ({ id, ...req }) => ({ id,
      result: await diagnoseFoodMaterialPendingIncrements({
        ...req, lexiconRevision: plan.lexiconRevision, locale: "pt-BR", ownerUserId: null, now: new Date("2026-11-25T00:00:00Z"),
      }, { load: async () => JSON.parse(setup.lexiconSnapshot.toString()) as GovernedLexiconEntry[] }) })));
    const packet = seal(entries, results.reverse());
    const report = compareSealedMaterialProof(packet);
    expect(report).toMatchObject({ authority: "diagnostic-only", profile,
      totals: { verified: 6, abstained: 2, missing: 0, mismatch: 0, duplicate: 0, extra: 2 } });
    expect(report.reasons["holdout/audio_transcript/pending-increment/typed-pending-anchored"]).toBe(1);
    expect(report.strata["holdout/text/unlabeled"]).toEqual({
      verified: 0, abstained: 0, missing: 0, mismatch: 0, duplicate: 0, extra: 1,
    });
    expect(packet.readLabels).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(report)).not.toContain(publicText);
  });

  it("matches both independently authored surfaces after reversing relevant clause order", async () => {
    const reformulated = "figos; MAIS 4 fatias; bolo sem anis; mais um pouco; 🍐 2 fatias de pão com 3 g de canela";
    const entries = [input(1), input(2, reformulated)];
    const gold = entries.map(row => ({ id: row.id, facts: authoredFacts(row.text) }));
    const captureRows = await Promise.all(entries.map(async row => ({ id: row.id, result: await capture(row) })));
    expect(compareSealedMaterialProof(seal(entries, captureRows, gold)).totals)
      .toEqual({ verified: 6, abstained: 2, missing: 0, mismatch: 0, duplicate: 0, extra: 2 });
  });

  it("accepts separately labeled lexical uncertainty without crediting an exact main amount", async () => {
    const entry = input(1, conflictText);
    const gold = [{ id: entry.id, facts: conflictFacts(entry.text) }];
    const result = await capture(entry);
    if (!result.ok) throw new Error("public control must preserve even unresolved quantitative owner");
    const [owner] = result.observations;
    expect(owner.quantityHints.value).toBeNull();
    expect(owner.unresolvedReason).toBe("source_conflict");
    owner.alternatives.reverse();
    const good = seal([entry], [{ id: entry.id, result }], gold);
    expect(compareSealedMaterialProof(good).totals).toMatchObject({ verified: 2, mismatch: 0 });
    owner.alternatives = owner.alternatives.filter(x => x.quantityHints.unit !== "fatia");
    const missing = seal([entry], [{ id: entry.id, result }], gold);
    expect(compareSealedMaterialProof(missing).totals).toMatchObject({ verified: 1, mismatch: 1 });
    expect(missing.readLabels).toHaveBeenCalledTimes(1);
  });

  it.each(["transplant", "owner-anchor", "promote-pending", "swapped-parent", "strip", "other-profile"] as const)(
    "rejects repinned provenance, profile or partition error before label access: %s", async kind => {
      const entry = input(1);
      const result = await mixed(entry);
      const ret: Record<string, unknown> = result;
      const [typ] = result.affected;
      const child = typ.pendingObservation!;
      if (kind === "transplant") {
        // Same original text in another captured entry; leave raw/modality and
        // all same-case evidence untouched to exercise the transplanted ref.
        const other = await mixed(input(2, publicText, "audio_transcript"));
        const row = result.observations[0];
        const foreign = other.observations[0].surfaceSpan.sourceRef;
        row.surfaceSpan.sourceRef = foreign;
        for (const item of [...row.evidence, ...row.normalizationPath]) item.anchor.sourceRef = foreign;
      }
      if (kind === "owner-anchor") result.observations[0].normalizationPath[0].anchor = result.observations[1].surfaceSpan;
      if (kind === "promote-pending") {
        result.affected.shift();
        result.observations.push(child);
      }
      if (kind === "swapped-parent") typ.surfaceSpan = result.affected[1].surfaceSpan;
      if (kind === "strip") delete ret.diagnosticProfile;
      if (kind === "other-profile") ret.diagnosticProfile = "r3-pending-increment-v0";
      const packet = seal([entry], [{ id: entry.id, result }]);
      expect(() => compareSealedMaterialProof(packet)).toThrow({
        transplant: "source-provenance", "owner-anchor": "owner-provenance", "promote-pending": "ordinary-pending",
        "swapped-parent": "pending-parent", strip: "outputs-shape", "other-profile": "outputs-shape",
      }[kind]);
      expect(packet.readLabels).not.toHaveBeenCalled();
    });

  it("rejects crossed pending children instead of repairing the relation by ID", async () => {
    const entry = input(1, publicText + "; mais 3 kg");
    const result = await mixed(entry);
    const [left, right] = result.affected.filter(x => x.pendingObservation);
    [left.pendingObservation, right.pendingObservation] = [right.pendingObservation, left.pendingObservation];
    const packet = seal([entry], [{ id: entry.id, result }]);
    expect(() => compareSealedMaterialProof(packet)).toThrow("pending-parent");
    expect(packet.readLabels).not.toHaveBeenCalled();
  });

  it("rejects a repinned but inconsistent reference that labels a possible continued increment", async () => {
    const text = "mais 4 fatias\r\nde jaca; figos";
    const entry = input(1, text);
    const gold = [{ id: entry.id, facts: [{
      kind: "pending-increment", scope: at(text, "mais 4 fatias"), operator: at(text, "mais"),
      amount: { value: 4, unit: "fatia", measure: at(text, "4 fatias") },
    }] }];
    const result = await mixed(entry);
    const packet = seal([entry], [{ id: entry.id, result }], gold);
    expect(() => compareSealedMaterialProof(packet)).toThrow("label-operator");
    expect(packet.readLabels).toHaveBeenCalledTimes(1);
  });

  it.each(["text", "audio_transcript"] as const)(
    "does not credit an anchor with its increment child removed as continuation (%s)", async mode => {
      const entry = input(1, publicText, mode);
      const facts = authoredFacts(entry.text);
      const rows = [{ id: entry.id, result: await mixed(entry) }];
      const increment = facts.find(x => x.kind === "pending-increment")!;
      const affected = rows[0].result.affected.find(row => row.surfaceSpan.span?.start === increment.scope.start)!;
      expect(affected.pendingObservation?.materialClaims[0].kind).toBe("increment");
      delete affected.pendingObservation;
      const wrong = seal([entry], rows, [{ id: entry.id, facts: facts.map(f =>
        f === increment ? { kind: "pending-continuation", scope: f.scope } : f) }]);
      expect(() => compareSealedMaterialProof(wrong)).toThrow("labels-shape");
      expect(wrong.readLabels).toHaveBeenCalledTimes(1);

      const correct = compareSealedMaterialProof(seal([entry], rows));
      expect(correct.totals).toEqual({ verified: 3, abstained: 0, missing: 1, mismatch: 0, duplicate: 0, extra: 1 });
      expect(correct.reasons[`holdout/${mode}/pending-increment/pending-evidence-absent`]).toBe(1);
    });

  it.each(["missing", "duplicate", "extra"] as const)("distinguishes capture row %s before labels", async fault => {
    const entry = input(1), result = await mixed(entry);
    const row = { id: entry.id, result };
    const packet = seal([entry], fault === "missing" ? [] : fault === "duplicate" ? [row, row] : [row, { ...row, id: "2".repeat(32) }]);
    expect(() => compareSealedMaterialProof(packet)).toThrow("outputs-" + fault);
    expect(packet.readLabels).not.toHaveBeenCalled();
  });

  it("reports an invented attributed amount and an otherwise shape-valid downgrade after labels", async () => {
    const entry = input(1);
    const result = await mixed(entry);
    const [owner] = result.observations;
    owner.evidence.push({ ...owner.evidence[0], evidenceId: "extra-quantity",
      field: "quantity.grams", value: 7, unit: "g" });
    delete result.affected[0].pendingObservation;
    const packet = seal([entry], [{ id: entry.id, result }]);
    const report = compareSealedMaterialProof(packet);
    expect(report.totals).toMatchObject({ verified: 2, abstained: 0, missing: 1, mismatch: 1, extra: 1 });
    expect(report.reasons["holdout/text/pending-increment/pending-evidence-absent"]).toBe(1);
    expect(packet.readLabels).toHaveBeenCalledTimes(1);
  });

  it.each(["missing", "duplicate", "extra"] as const)("keeps semantic scope %s separate from capture rows", async fault => {
    const entry = input(1, fault === "extra" ? publicText + "; caquis" : publicText);
    const result = await mixed(entry);
    const sibling = result.observations.find(o => o.identityHints.foodName === "figos")!;
    if (fault === "missing") result.observations.splice(result.observations.indexOf(sibling), 1);
    if (fault === "duplicate") {
      const duplicate: FoodMaterialObservation = structuredClone(sibling);
      duplicate.observationId = "extra-distinct-observation-id";
      duplicate.evidence.forEach(e => { e.evidenceId += "-distinct"; });
      result.observations.push(duplicate);
    }
    const packet = seal([entry], [{ id: entry.id, result }]);
    const report = compareSealedMaterialProof(packet);
    for (const kind of ["missing", "duplicate", "extra"] as const) expect(report.totals[kind]).toBe(Number(kind === fault) + Number(kind === "extra"));
    expect(packet.readLabels).toHaveBeenCalledTimes(1);
  });

  it.each([
    [" com ", " sem "], [" com ", ";    "], ["3 g de canela", "3 g do canela"],
  ])("rejects repinned positive ingredient labels with invalid literal boundary: %j → %j", async (old, replacement) => {
    expect(replacement.length).toBe(old.length);
    const original = input(1), result = await mixed(original);
    const gold = [{ id: original.id, facts: authoredFacts(original.text) }];
    const entry = { ...original, text: original.text.replace(old, replacement) };
    for (const row of result.observations) row.rawInput = entry.text;
    for (const item of result.affected) if (item.pendingObservation) item.pendingObservation.rawInput = entry.text;
    const packet = seal([entry], [{ id: entry.id, result }], gold);
    // Producer claim remains wire-valid and repinned, but gold is no longer a
    // plausible literal positive. It cannot return a passing score.
    expect(() => compareSealedMaterialProof(packet)).toThrow("label-ingredient-clause");
    expect(packet.readLabels).toHaveBeenCalledTimes(1);
  });

  it("refuses a labeled role variant absent from the pinned synthetic lexicon", async () => {
    const entry = input(1);
    const facts = authoredFacts(entry.text);
    const nominal = facts[1].owner!;
    nominal.lexical = { entryId: 1, variant: "not-a-pinned-variant" };
    const result = await mixed(entry);
    const packet = seal([entry], [{ id: entry.id, result }], [{ id: entry.id, facts }]);
    expect(() => compareSealedMaterialProof(packet)).toThrow("label-lexical-role");
    expect(packet.readLabels).toHaveBeenCalledTimes(1);
  });

  it("rejects a gold name that replaces rather than folds the raw owner", async () => {
    const entry = input(1), result = await mixed(entry);
    const facts = authoredFacts(entry.text);
    facts[0].owner!.nameHint = "guacamole";
    const packet = seal([entry], [{ id: entry.id, result }], [{ id: entry.id, facts }]);
    expect(() => compareSealedMaterialProof(packet)).toThrow("label-nominal-name");
    expect(packet.readLabels).toHaveBeenCalledTimes(1);
  });

  it("does not credit a nominal role if the pinned row is revoked", async () => {
    const entry = input(1), result = await mixed(entry);
    const restricted = snapshot.map(row => row.id === 1 ? { ...row, status: "revoked" as const } : row);
    const packet = seal([entry], [{ id: entry.id, result }], undefined, {}, restricted);
    expect(() => compareSealedMaterialProof(packet)).toThrow("label-lexical-role");
    expect(packet.readLabels).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["brand", "pao"], ["qualifier", "pao"], ["catalog", "pao"],
    ["alternative", "pao"], ["normalized", "pao"], ["interpreter", "pao"],
    ["catalog", "bolo"], ["alternative", "bolo"], ["normalized", "bolo"],
    ["preparation", "figos"], ["barcode", "figos"], ["primary-variant", "figos"],
    ["interpreter", "figos"],
  ] as const)("reports repinned %s claim on nominal owner %s as a semantic mismatch", async (fault, food) => {
    const entry = input(1), result = await mixed(entry);
    const item = result.observations.find(o => o.identityHints.foodName === food)!;
    if (fault === "brand") item.identityHints.brand = "Marca inventada";
    if (fault === "qualifier") {
      item.identityHints.qualifiers.push({ value: "zero lactose", role: "lactose", attributeCode: null, confidence: null });
      item.evidence.push({ ...item.evidence[0], evidenceId: "invented-qualifier", field: "identity.qualifiers", value: "zero lactose" });
    }
    if (fault === "catalog") {
      const echo = item.evidence.find(e => e.origin === "catalog");
      if (echo) echo.value = "guacamole";
      else item.evidence.push({ ...item.evidence[0], evidenceId: "invented-catalog-name",
        field: "identity.foodName", origin: "catalog", value: "guacamole" });
    }
    if (fault === "alternative") item.alternatives.push({ hypothesisId: "invented-name",
      identityHints: { ...item.identityHints, foodName: "guacamole" }, quantityHints: { ...item.quantityHints },
      evidenceIds: [], confidence: null });
    if (fault === "normalized") item.normalizedInput = "guacamole";
    if (fault === "interpreter") {
      item.interpreterVersion = "synthetic-interpreter";
      item.normalizationPath.push({ stage: "S3", origin: "interpreter",
        lexiconEntryId: null, anchor: item.surfaceSpan, confidence: 0.91 });
    }
    if (fault === "preparation") item.identityHints.preparation = ["assados"];
    if (fault === "barcode") item.identityHints.barcode = "0123456789012";
    if (fault === "primary-variant") item.identityHints.variant = "unobserved-variant";
    const packet = seal([entry], [{ id: entry.id, result }]);
    const report = compareSealedMaterialProof(packet);
    expect(report.totals).toEqual({ verified: 2, abstained: 1, mismatch: 1, missing: 0, duplicate: 0, extra: 1 });
    expect(packet.readLabels).toHaveBeenCalledTimes(1);
  });

  it("keeps the pinned same-name S2 variant but rejects a different identity in a valid unit hypothesis", async () => {
    const entry = input(1, conflictText), gold = [{ id: entry.id, facts: conflictFacts(entry.text) }];
    const result = await capture(entry);
    if (!result.ok) throw new Error("expected ordinary conflict");
    const owner = result.observations[0];
    const variant = owner.alternatives.find(x => x.identityHints.variant === "public-author-3");
    if (!variant) throw new Error("expected separately labeled same-name S2 role");
    const good = seal([entry], [{ id: entry.id, result }], gold);
    expect(compareSealedMaterialProof(good).totals).toMatchObject({ verified: 2, mismatch: 0 });
    owner.alternatives.find(x => x.quantityHints.value !== null)!.identityHints.foodName = "guacamole";
    const repinned = seal([entry], [{ id: entry.id, result }], gold);
    expect(compareSealedMaterialProof(repinned).totals).toMatchObject({ verified: 1, mismatch: 1 });
    expect(repinned.readLabels).toHaveBeenCalledTimes(1);
  });

  it("does not allow an aligned subtoken of the nominal owner to receive credit", async () => {
    const entry = input(1), result = await mixed(entry);
    const facts = authoredFacts(entry.text), expected = facts[0].owner!;
    expected.name = { ...expected.name, start: expected.name.start + 1 };
    expected.nameHint = "ao";
    const actual = result.observations[0];
    actual.identityHints.foodName = actual.normalizedInput = "ao";
    const name = actual.evidence.find(e => e.field === "identity.foodName")!;
    name.anchor.span = expected.name;
    name.value = "ão";
    const packet = seal([entry], [{ id: entry.id, result }], [{ id: entry.id, facts }]);
    expect(() => compareSealedMaterialProof(packet)).toThrow("label-nominal-boundary");
    expect(packet.readLabels).toHaveBeenCalledTimes(1);
  });

  it("credits the complete multiword owner, not an independently aligned suffix word", async () => {
    const raw = "2 copos de caldo de sopa com 3 g de alho";
    const entry = input(1, raw);
    const result = await capture(entry);
    if (!result.ok) throw new Error("independent control needs a measured compound name");
    const gold = { kind: "ingredient-measured", scope: at(raw, raw),
      owner: { name: at(raw, "caldo de sopa"), nameHint: "caldo de sopa",
        whole: { status: "exact", measure: at(raw, "2 copos"), serving: at(raw, "2 copos de"), value: 2, unit: "copo" } },
      ingredient: at(raw, "alho"), amount: { measure: at(raw, "3 g"), value: 3, unit: "g" },
    };
    const labels = [{ id: entry.id, facts: [gold] }];
    expect(compareSealedMaterialProof(seal([entry], [{ id: entry.id, result }], labels)).totals.verified).toBe(1);
    const row = result.observations[0], name = row.evidence.find(e => e.field === "identity.foodName")!;
    for (const attempted of ["sopa", "caldo"]) {
      gold.owner.name = at(raw, attempted);
      gold.owner.nameHint = row.identityHints.foodName = row.normalizedInput = name.value = attempted;
      name.anchor.span = gold.owner.name;
      const packet = seal([entry], [{ id: entry.id, result }], labels);
      expect(() => compareSealedMaterialProof(packet)).toThrow("label-");
      expect(packet.readLabels).toHaveBeenCalledTimes(1);
    }
  });

  it("does not let a hard-bounded sibling claim skip quotes or a lexical prefix", async () => {
    for (const raw of ["«sopa»", "caldo de sopa"]) {
      const entry = input(1, raw), result = await capture(entry);
      if (!result.ok) throw new Error("expected ordinary sibling control");
      const row = result.observations[0];
      row.surfaceSpan.span = at(raw, "sopa");
      const name = row.evidence.find(e => e.field === "identity.foodName")!;
      name.anchor.span = row.surfaceSpan.span;
      name.value = row.identityHints.foodName = row.normalizedInput = "sopa";
      row.normalizationPath = [];
      const labels = [{ id: entry.id, facts: [{
        kind: "independent-sibling", scope: at(raw, "sopa"),
        owner: { name: at(raw, "sopa"), nameHint: "sopa", whole: { status: "absent" } },
      }] }];
      const packet = seal([entry], [{ id: entry.id, result }], labels);
      expect(() => compareSealedMaterialProof(packet)).toThrow("label-nominal-boundary");
      expect(packet.readLabels).toHaveBeenCalledTimes(1);
    }
  });

  it.each(["different-kind", "same-target", "target-role"] as const)(
    "rejects all compatible active S2 competitors independently of order: %s", async kind => {
      const entry = input(1), captured = await mixed(entry);
      const competitor = kind === "same-target" ? lex("bôlo", 12, { targetRef: "public-author-1" }) :
        lex(kind === "target-role" ? "anis" : "bôlo", 12,
          { kind: "slang", targetType: "canonical_term", targetRef: "public-independent-term" });
      const universe = [...snapshot, competitor];
      for (const order of [universe, [...universe].reverse()]) {
        const real = await capture(entry, order);
        expect("observations" in real && real.observations.some(row =>
          row.materialClaims.some(claim => claim.kind === "negation"))).toBe(false);
        const packet = seal([entry], [{ id: entry.id, result: captured }], undefined, {}, order);
        expect(() => compareSealedMaterialProof(packet)).toThrow("label-lexical-role");
        expect(packet.readLabels).toHaveBeenCalledTimes(1);
      }
    });

  it("ignores inapplicable competing rows, but does not guess time for an otherwise compatible dated row", async () => {
    const entry = input(1), captured = await mixed(entry);
    const optional = lex("bolo", 12, { kind: "slang", targetType: "canonical_term", targetRef: "out-of-scope-role" });
    const inert = [{ ...optional, status: "revoked" as const }, { ...optional, locale: "pt-PT", id: 13 }];
    const allowed = seal([entry], [{ id: entry.id, result: captured }], undefined, {}, [...snapshot, ...inert]);
    expect(compareSealedMaterialProof(allowed).totals.verified).toBe(3);
    const uncertain = seal([entry], [{ id: entry.id, result: captured }], undefined, {},
      [...snapshot, { ...optional, validTo: new Date("2026-12-01T00:00:00Z") }]);
    expect(() => compareSealedMaterialProof(uncertain)).toThrow("label-lexical-role");
  });

  it("requires the pinned literal unit group, not a self-consistent but invented conflict", async () => {
    const entry = input(1, conflictText), gold = [{ id: entry.id, facts: conflictFacts(entry.text) }];
    const captured = await capture(entry);
    const reduced = snapshot.filter(x => x.id !== 5);
    const real = await capture(entry, reduced);
    if (!("observations" in real)) throw new Error("expected control with resolved unit");
    expect(real.observations[0].quantityHints).toMatchObject({ value: 2, unit: "copo" });
    for (const supplied of [reduced, [...reduced].reverse(),
      [...snapshot, lex("medidores", 14, { kind: "portion_term", targetType: "canonical_term", targetRef: "colher" })]]) {
      const forged = seal([entry], [{ id: entry.id, result: captured }], gold, {}, supplied);
      expect(() => compareSealedMaterialProof(forged)).toThrow("label-unit-conflict");
      expect(forged.readLabels).toHaveBeenCalledTimes(1);
    }
    const revoked = [...snapshot, lex("medidores", 14, {
      kind: "portion_term", targetType: "canonical_term", targetRef: "colher", status: "revoked",
    })].reverse();
    expect(compareSealedMaterialProof(seal([entry], [{ id: entry.id, result: captured }], gold, {}, revoked)).totals.verified).toBe(2);
  });

  it.each([
    ["3 g de canela", "-3g de canela"], ["3 g de canela", "4 g de canela"],
    ["3 g de canela", "3 l de canela"], ["2 fatias de pão", "9 fatias de pão"],
    ["MAIS 4 fatias", "MAIS 9 fatias"],
  ])("rejects a repinned exact quantity that differs from the literal witness: %j", async (from, to) => {
    expect(from.length).toBe(to.length);
    const original = input(1), result = await mixed(original);
    const facts = authoredFacts(original.text);
    const entry = { ...original, text: original.text.replace(from, to) };
    for (const row of result.observations) row.rawInput = entry.text;
    for (const item of result.affected) if (item.pendingObservation) item.pendingObservation.rawInput = entry.text;
    const packet = seal([entry], [{ id: entry.id, result }], [{ id: entry.id, facts }]);
    expect(() => compareSealedMaterialProof(packet)).toThrow("label-exact-amount");
    expect(packet.readLabels).toHaveBeenCalledTimes(1);
  });

  it("recognizes explicitly witnessed decimal and fractional amounts without interpreting a range", async () => {
    const raw = "MAIS ½ copo; 1,25 g de damascos";
    const entry = input(1, raw);
    const gold = [{ id: entry.id, facts: [
      { kind: "pending-increment", scope: at(raw, "MAIS ½ copo"), operator: at(raw, "MAIS"),
        amount: { value: .5, unit: "copo", measure: at(raw, "½ copo") } },
      { kind: "independent-sibling", scope: at(raw, "1,25 g de damascos"),
        owner: { name: at(raw, "damascos"), nameHint: "damascos", whole: {
          status: "exact", measure: at(raw, "1,25 g"), serving: at(raw, "1,25 g de"), value: 1.25, unit: "g",
        } } },
    ] }];
    const live = await capture(entry);
    expect(compareSealedMaterialProof(seal([entry], [{ id: entry.id, result: live }], gold)).totals)
      .toEqual({ verified: 1, abstained: 1, mismatch: 0, missing: 0, duplicate: 0, extra: 0 });
  });

  it.each([
    ["ingredient", "alho ou sal"], ["ingredient", "???"], ["ingredient", "alho, 1 pera"],
    ["ingredient", "alho e sal"], ["ingredient", "alho sal"], ["ingredient", "alho de dois"],
    ["ingredient", "alho de sal de cozinha"], ["ingredient", "alho-poró"], ["ingredient", "alho2"],
    ["negation", "anis ou alho"], ["negation", "anis do campo"], ["negation", "anis!"],
  ] as const)("refuses a repinned %s target outside the nominal profile: %j", async (kind, target) => {
    const originalTail = kind === "ingredient" ? "alho" : "anis";
    const prefix = kind === "ingredient" ? "sopa com 4 g de " : "bolo sem ";
    const original = input(1, prefix + originalTail);
    const captured = await capture(original);
    if (!captured.ok) throw new Error("expected known positive source");
    const entry = { ...original, text: prefix + target };
    const row = captured.observations[0], [claim] = row.materialClaims;
    if (claim.kind !== "ingredient" && claim.kind !== "negation") throw new Error("expected ingredient-role claim");
    const evidence = row.evidence.find(e => e.evidenceId === claim.ingredient.evidenceId)!;
    row.rawInput = entry.text;
    for (const anchor of [row.surfaceSpan, ...row.evidence.map(e => e.anchor), ...row.normalizationPath.map(s => s.anchor)]) {
      if (anchor.span?.end === original.text.length) anchor.span = { ...anchor.span, end: entry.text.length };
    }
    claim.ingredient.name = evidence.value = target;
    expect(parseFoodMaterialObservationBatch(captured.observations).ok).toBe(true);

    const scope = at(entry.text, entry.text), ingredient = at(entry.text, target, prefix.length);
    const gold = kind === "ingredient" ? {
      kind: "ingredient-measured", scope, ingredient,
      owner: { name: at(entry.text, "sopa"), nameHint: "sopa", whole: { status: "absent" } },
      amount: { value: 4, unit: "g", measure: at(entry.text, "4 g") },
    } : {
      kind: "negation-local", scope, ingredient, operator: at(entry.text, "sem"),
      owner: { name: at(entry.text, "bolo"), nameHint: "bolo", whole: { status: "absent" },
        lexical: { entryId: 1, variant: "public-author-1" } },
    };
    // A new nominal alias cannot make the wrong clause structure legitimate.
    const supplied = kind === "ingredient" ? snapshot : [...snapshot, lex(target, 90)];
    const packet = seal([entry], [{ id: entry.id, result: captured }], [{ id: entry.id, facts: [gold] }], {}, supplied);
    expect(() => compareSealedMaterialProof(packet)).toThrow("label-target-nominal");
    expect(packet.readLabels).toHaveBeenCalledTimes(1);
  });

  it.each(["text", "audio_transcript"] as const)(
    "preserves an explicit multiword nominal link and a separate single-target negation in %s", async mode => {
      const raw = "sopa com 4 g de pimenta do reino; bolo sem anis";
      const entry = input(1, raw, mode);
      const labels = [{ id: entry.id, facts: [
        { kind: "ingredient-measured", scope: at(raw, "sopa com 4 g de pimenta do reino"),
          owner: { name: at(raw, "sopa"), nameHint: "sopa", whole: { status: "absent" } },
          ingredient: at(raw, "pimenta do reino"), amount: { value: 4, unit: "g", measure: at(raw, "4 g") } },
        { kind: "negation-local", scope: at(raw, "bolo sem anis"),
          owner: { name: at(raw, "bolo"), nameHint: "bolo", whole: { status: "absent" },
            lexical: { entryId: 1, variant: "public-author-1" } }, operator: at(raw, "sem"), ingredient: at(raw, "anis") },
      ] }];
      const live = await capture(entry);
      const packet = seal([entry], [{ id: entry.id, result: live }], labels);
      expect(compareSealedMaterialProof(packet).totals).toEqual({
        verified: 2, abstained: 0, mismatch: 0, missing: 0, duplicate: 0, extra: 0,
      });
    });

  it.each([
    ["ingredient-measured", " ou "], ["ingredient-measured", " e  "], ["ingredient-measured", ",   "],
    ["independent-sibling", " ou "], ["independent-sibling", " e  "], ["independent-sibling", "/   "],
  ] as const)("does not certify an entire but non-nominal owner slot (%s, %j)", async (kind, separator) => {
    const nominal = "sopa de caldo", raw = nominal + (kind === "ingredient-measured" ? " com 4 g de alho" : "");
    const original = input(1, raw), known = await capture(original);
    if (!known.ok) throw new Error("expected positive compound owner");
    const entry = { ...original, text: raw.replace(" de ", separator) };
    const candidate = known.observations[0], forgedName = nominal.replace(" de ", separator);
    const witness = candidate.evidence.find(e => e.field === "identity.foodName")!;
    candidate.rawInput = entry.text;
    candidate.identityHints.foodName = candidate.normalizedInput = forgedName.trim().replace(/\s+/gu, " ");
    witness.value = forgedName;
    expect(parseFoodMaterialObservationBatch(known.observations).ok).toBe(true);
    const labels = [{ id: entry.id, facts: [{
      kind, scope: at(entry.text, entry.text),
      owner: { name: at(entry.text, forgedName), nameHint: candidate.identityHints.foodName, whole: { status: "absent" } },
      ...(kind === "ingredient-measured" ? { ingredient: at(entry.text, "alho"),
        amount: { value: 4, unit: "g", measure: at(entry.text, "4 g") } } : {}),
    }] }];
    const packet = seal([entry], [{ id: entry.id, result: known }], labels);
    expect(() => compareSealedMaterialProof(packet)).toThrow("label-nominal-boundary");
    expect(packet.readLabels).toHaveBeenCalledTimes(1);
  });

  const roleCycles = [
    ["text", "unit_term", "active"], ["audio_transcript", "portion_term", "active"],
    ["audio_transcript", "unit_term", "revoked"], ["text", "portion_term", "revoked"],
    ["text", "unit_term", "inactive"], ["audio_transcript", "portion_term", "inactive"],
    ["text", "unit_term", "dated"], ["audio_transcript", "portion_term", "dated"],
  ] as const;
  it.each(roleCycles)("checks nominal/unit competition by literal key (%s, %s, %s)", async (mode, kind, lifecycle) => {
    const entry = input(1, publicText, mode);
    const stale = await mixed(entry);
    const extra = lex("Ánis", 95, {
      kind, targetType: "canonical_term", targetRef: "copo",
      status: lifecycle === "revoked" ? "revoked" : "verified",
      current: lifecycle !== "inactive",
      validTo: lifecycle === "dated" ? new Date("2026-01-01T00:00:00Z") : null,
    });
    const roles = [...snapshot, extra];
    const live = await capture(entry, roles);
    const liveNegation = "observations" in live && live.observations.some(row =>
      row.materialClaims.some(claim => claim.kind === "negation"));
    expect(liveNegation).toBe(lifecycle !== "active");
    for (const ordered of [roles, [...roles].reverse()]) {
      const packet = seal([entry], [{ id: entry.id, result: stale }], undefined, {}, ordered);
      if (lifecycle === "revoked" || lifecycle === "inactive") {
        expect(compareSealedMaterialProof(packet).totals).toMatchObject({ verified: 3, mismatch: 0, abstained: 1, extra: 1 });
      } else {
        // Executor time is not sealed by this comparator: a dated compatible
        // role is not declared safely out of the way even if today's run is.
        expect(() => compareSealedMaterialProof(packet)).toThrow("label-nominal-unit-role");
      }
      expect(packet.readLabels).toHaveBeenCalledTimes(1);
    }
  });

  it.each(["owner-atom", "ingredient-atom", "sibling-atom"] as const)(
    "applies the same role boundary to an atom inside a valid nominal link: %s", async which => {
      const raw = "caldo de sopa com 4 g de pimenta do reino; suco de uva";
      const entry = input(1, raw), live = await capture(entry);
      const labels = [{ id: entry.id, facts: [
        { kind: "ingredient-measured", scope: at(raw, "caldo de sopa com 4 g de pimenta do reino"),
          owner: { name: at(raw, "caldo de sopa"), nameHint: "caldo de sopa", whole: { status: "absent" } },
          ingredient: at(raw, "pimenta do reino"), amount: { value: 4, unit: "g", measure: at(raw, "4 g") } },
        { kind: "independent-sibling", scope: at(raw, "suco de uva"),
          owner: { name: at(raw, "suco de uva"), nameHint: "suco de uva", whole: { status: "absent" } } },
      ] }];
      const clean = seal([entry], [{ id: entry.id, result: live }], labels);
      expect(compareSealedMaterialProof(clean).totals.verified).toBe(2);
      const key = { "owner-atom": "sopa", "ingredient-atom": "reino", "sibling-atom": "uva" }[which];
      const homonym = lex(key, 96, { kind: "unit_term", targetType: "canonical_term", targetRef: "copo" });
      const collision = seal([entry], [{ id: entry.id, result: live }], labels, {}, [...snapshot, homonym]);
      expect(() => compareSealedMaterialProof(collision)).toThrow("label-nominal-unit-role");
      expect(collision.readLabels).toHaveBeenCalledTimes(1);
    });

  it("does not double-count a typed pending child, but rejects the aggregate +1 before labels", async () => {
    const entry = input(1);
    const result = await mixed(entry);
    const { pendingObservation: _typedChild, ...plain } = result.affected[0];
    for (let i = result.affected.length + result.observations.length; i < FOOD_CONTRACT_LIMITS.observations; i++) {
      result.affected.push({ ...plain, observationId: "public-extra-" + i });
    }
    const full = seal([entry], [{ id: entry.id, result }]);
    expect(compareSealedMaterialProof(full).totals.duplicate).toBe(FOOD_CONTRACT_LIMITS.observations - 5);
    result.affected.push({ ...plain, observationId: "public-over-budget" });
    const packet = seal([entry], [{ id: entry.id, result }]);
    expect(() => compareSealedMaterialProof(packet)).toThrow("occurrence-budget");
    expect(packet.readLabels).not.toHaveBeenCalled();
  });
});


describe("sealed v2 evidence for an indefinite increment", () => {
  const version = { profile: "r3-material-proof-v2" };
  const entries = [input(1), input(2, publicText, "audio_transcript")];
  const labels = entries.map(({ id, text }) => ({ id, facts: [
    ...authoredFacts(text),
    { kind: "pending-increment", scope: at(text, "mais um pouco"),
      operator: at(text, "mais", at(text, "mais um pouco").start),
      amount: null },
  ] }));
  async function run() {
    const plan = prepareUnquantifiedMaterialProofInputs(seal(entries, [], labels, version));
    return Promise.all(plan.inputs.map(async ({ id, ...req }) => ({ id,
      result: await diagnoseFoodMaterialUnquantifiedIncrements({
        ...req, lexiconRevision: plan.lexiconRevision, locale: "pt-BR", ownerUserId: null,
        now: new Date("2026-11-25T00:00:00Z"),
      }, { load: async () => snapshot }) })));
  }

  it("binds the independent plan to a valid receipt and input projection before reading labels", async () => {
    const packet = seal(entries, await run(), labels, version);
    const descriptor = {
      version: 1,
      manifestSha256: packet.pinnedManifestSha256,
      projectionSha256: digest(json(prepareUnquantifiedMaterialProofInputs(packet))),
      excludedFamilies: [] as string[],
      minima: [{ split: "holdout", modality: "text", kind: "ingredient-measured", families: 1, preserve: 1, change: 1 }],
      pairs: [],
    };
    // This fixture tests plan identity, not completeness of the plan or pair scoring.
    const plan = json(descriptor);
    const pinnedPlanSha256 = digest(plan);
    expect(() => compareSealedUnquantifiedMaterialProofWithPlan(packet, {
      plan: json({ ...descriptor, excludedFamilies: ["7".repeat(32)] }), pinnedPlanSha256,
    })).toThrow("plan-digest");
    const wrongManifest = json({ ...descriptor, manifestSha256: "7".repeat(64) });
    expect(() => compareSealedUnquantifiedMaterialProofWithPlan(packet, {
      plan: wrongManifest, pinnedPlanSha256: digest(wrongManifest),
    })).toThrow("plan-manifest");
    const wrongProjection = json({ ...descriptor, projectionSha256: "7".repeat(64) });
    expect(() => compareSealedUnquantifiedMaterialProofWithPlan(packet, {
      plan: wrongProjection, pinnedPlanSha256: digest(wrongProjection),
    })).toThrow("plan-projection-digest");
    expect(packet.readLabels).not.toHaveBeenCalled();
    expect(compareSealedUnquantifiedMaterialProofWithPlan(packet, { plan, pinnedPlanSha256 }))
      .toMatchObject({ planSha256: pinnedPlanSha256, pairScoring: "not-evaluated",
        totals: { verified: 6, abstained: 4, missing: 0, mismatch: 0 } });
    expect(packet.readLabels).toHaveBeenCalledTimes(1);
  });

  it("evaluates the same captured pairs and does not hide a missing sibling", async () => {
    const rows = [input(1), input(2, "figos; " + publicText.replace("; figos", "")),
      input(3, publicText.replace("3 g de canela", "4 g de canela"))];
    const gold = rows.map(row => {
      const publishedSurface = row.text.replace("4 g de canela", "3 g de canela");
      const facts = authoredFacts(publishedSurface);
      if (row.id === rows[2].id) {
        const measured = facts[0];
        if (!measured.amount) throw new Error("fixture measurement absent");
        measured.amount.value = 4;
      }
      return { id: row.id, facts: [...facts, {
        kind: "pending-increment", scope: at(row.text, "mais um pouco"),
        operator: at(row.text, "mais", at(row.text, "mais um pouco").start), amount: null,
      }] };
    });
    const projected = prepareUnquantifiedMaterialProofInputs(seal(rows, [], gold, version));
    const captured = await Promise.all(projected.inputs.map(async ({ id, ...req }) => ({ id,
      result: await diagnoseFoodMaterialUnquantifiedIncrements({
        ...req, lexiconRevision: projected.lexiconRevision, locale: "pt-BR", ownerUserId: null,
        now: new Date("2026-11-25T00:00:00Z"),
      }, { load: async () => snapshot }) })));
    const packet = seal(rows, captured, gold, version);
    const descriptors = {
      version: 1, manifestSha256: packet.pinnedManifestSha256, projectionSha256: digest(json(projected)),
      excludedFamilies: [],
      minima: [{ split: "holdout", modality: "text", kind: "ingredient-measured", families: 1, preserve: 1, change: 1 }],
      pairs: [
        { members: [rows[0].id, rows[1].id], kind: "ingredient-measured", expectation: "preserve" },
        { members: [rows[0].id, rows[2].id], kind: "ingredient-measured", expectation: "change" },
      ],
    };
    const plan = json(descriptors), pinnedPlanSha256 = digest(plan);
    const aligned = [[0, 0], [1, 1], [2, 2], [3, 3], [4, 4]];
    const alignment = json({ version: 1, planSha256: pinnedPlanSha256, pairs: [
      { aligned, changeValueAt: null }, { aligned, changeValueAt: 0 },
    ] });
    const binding = { plan, pinnedPlanSha256, alignment, pinnedAlignmentSha256: digest(alignment),
      requiredCells: [{ split: "holdout", modality: "text", kind: "ingredient-measured",
        families: 1, preserve: 1, change: 1 }] as const, protocolExcludedFamilies: [] };
    expect(() => compareSealedUnquantifiedMaterialPairs(packet, { ...binding,
      pinnedAlignmentSha256: "f".repeat(64) })).toThrow("pair-alignment-digest");
    expect(packet.readLabels).not.toHaveBeenCalled();
    expect(compareSealedUnquantifiedMaterialPairs(packet, binding)).toMatchObject({
      pairScoring: "same-modality-diagnostic",
      pairStrata: { "holdout/text/ingredient-measured/preserve": { pass: 1 },
        "holdout/text/ingredient-measured/change": { pass: 1 } },
    });
    expect(packet.readLabels).toHaveBeenCalledTimes(1);

    // Audit A-002: re-pinning a captured plan with the same manifest is
    // not evidence that exclusions, cells or floors are eligible.
    const malicious = [
      { descriptor: { ...descriptors, excludedFamilies: [rows[0].semanticGroup] }, why: "plan-excluded-family" },
      { descriptor: { ...descriptors, minima: [{ ...descriptors.minima[0], modality: "audio_transcript" }] },
        floor: [{ ...binding.requiredCells[0], modality: "audio_transcript" as const }], why: "plan-pair-unregistered" },
      { descriptor: { ...descriptors, minima: [{ ...descriptors.minima[0], families: 2 }] }, why: "plan-family-minimum" },
    ];
    for (const { descriptor, why, floor } of malicious) {
      const packet = seal(rows, captured, gold, version);
      const plan = json(descriptor), pinnedPlanSha256 = digest(plan);
      const repinned = json({ ...JSON.parse(alignment.toString()), planSha256: pinnedPlanSha256 });
      expect(() => compareSealedUnquantifiedMaterialPairs(packet, { ...binding, plan, pinnedPlanSha256,
        requiredCells: floor ?? binding.requiredCells,
        alignment: repinned, pinnedAlignmentSha256: digest(repinned) })).toThrow(why);
      expect(packet.readLabels).not.toHaveBeenCalled();
    }

    // Audit A-003: impossible index reuse is visible without opening labels.
    const badIndices = [[0, 0], [1, 0], [2, 2], [3, 3], [4, 4]];
    const duplicate = json({ version: 1, planSha256: pinnedPlanSha256, pairs: [
      { aligned: badIndices, changeValueAt: null }, { aligned: badIndices, changeValueAt: 0 },
    ] });
    const unopened = seal(rows, captured, gold, version);
    expect(() => compareSealedUnquantifiedMaterialPairs(unopened, { ...binding,
      alignment: duplicate, pinnedAlignmentSha256: digest(duplicate) })).toThrow("pair-alignment-one-to-one");
    expect(unopened.readLabels).not.toHaveBeenCalled();

    // Audit A-004: each alignment is locally a permutation, but the same
    // case cannot have two full lengths, even when it changes sides.
    for (const sharedOnRight of [false, true]) {
      const frame = { ...descriptors, pairs: [descriptors.pairs[0], { ...descriptors.pairs[1],
        members: sharedOnRight ? [rows[2].id, rows[0].id] : descriptors.pairs[1].members }] };
      const plan = json(frame), pinnedPlanSha256 = digest(plan);
      const alignedBytes = json({ version: 1, planSha256: pinnedPlanSha256, pairs: [
        { aligned, changeValueAt: null },
        { aligned: [[0, 0]], changeValueAt: 0 },
      ] });
      const unopened = seal(rows, captured, gold, version);
      expect(() => compareSealedUnquantifiedMaterialPairs(unopened, { ...binding, plan, pinnedPlanSha256,
        alignment: alignedBytes, pinnedAlignmentSha256: digest(alignedBytes) }))
        .toThrow("pair-alignment-member-cardinality");
      expect(unopened.readLabels).not.toHaveBeenCalled();
    }

    const damaged = structuredClone(captured);
    const target = damaged[1].result;
    if (!("observations" in target)) throw new Error("fixture has no observations");
    const before = target.observations.length;
    target.observations = target.observations.filter(row => row.identityHints.foodName !== "figos");
    expect(target.observations).toHaveLength(before - 1);
    const missing = seal(rows, damaged, gold, version);
    expect(compareSealedUnquantifiedMaterialPairs(missing, binding)).toMatchObject({
      totals: { missing: 1 },
      pairStrata: { "holdout/text/ingredient-measured/preserve": { "member-unproved": 1 },
        "holdout/text/ingredient-measured/change": { pass: 1 } },
    });
  });

  it.each([
    ["owner", "preserve"], ["owner", "change"], ["ingredient", "preserve"], ["ingredient", "change"],
  ] as const)("does not conflate distinct %s literals in a %s pair", async (field, relation) => {
    const variants = [0, 1, 2].map(i => {
      const substituted = i === (relation === "preserve" ? 1 : 2) ? "maca" : "maçã";
      const owner = field === "owner" ? substituted : "pera";
      const ingredient = field === "ingredient" ? substituted : "cravo";
      const value = i === 2 ? 4 : 2;
      const clause = owner + " com " + value + " g de " + ingredient;
      const text = i === 1 ? "figos; " + clause : clause + "; figos";
      const scope = at(text, clause);
      const row = input(i + 1, text);
      return { row, facts: [
        { kind: "ingredient-measured", scope, owner: { name: at(text, owner, scope.start),
          nameHint: owner.normalize("NFD").replace(/\p{M}/gu, ""), whole: { status: "absent" } },
          ingredient: at(text, ingredient, scope.start),
          amount: { value, unit: "g", measure: at(text, value + " g", scope.start) } },
        { kind: "independent-sibling", scope: at(text, "figos"),
          owner: { name: at(text, "figos"), nameHint: "figos", whole: { status: "absent" } } },
      ] };
    });
    const rows = variants.map(v => v.row), gold = variants.map(v => ({ id: v.row.id, facts: v.facts }));
    const blank = seal(rows, [], gold, version, []);
    const projected = prepareUnquantifiedMaterialProofInputs(blank);
    const captured = await Promise.all(projected.inputs.map(async ({ id, ...req }) => ({ id,
      result: await diagnoseFoodMaterialUnquantifiedIncrements({
        ...req, lexiconRevision: projected.lexiconRevision, locale: "pt-BR", ownerUserId: null,
        now: new Date("2026-11-25T00:00:00Z"),
      }, { load: async () => [] }) })));
    const packet = seal(rows, captured, gold, version, []);
    const requiredCells = [{ split: "holdout", modality: "text", kind: "ingredient-measured",
      families: 1, preserve: 1, change: 1 }] as const;
    const plan = json({ version: 1, manifestSha256: packet.pinnedManifestSha256, projectionSha256: digest(json(projected)),
      excludedFamilies: [], minima: requiredCells, pairs: [
        { members: [rows[0].id, rows[1].id], kind: "ingredient-measured", expectation: "preserve" },
        { members: [rows[0].id, rows[2].id], kind: "ingredient-measured", expectation: "change" },
      ] });
    const pinnedPlanSha256 = digest(plan), alignment = json({ version: 1, planSha256: pinnedPlanSha256, pairs: [
      { aligned: [[0, 0], [1, 1]], changeValueAt: null },
      { aligned: [[0, 0], [1, 1]], changeValueAt: 0 },
    ] });
    const report = compareSealedUnquantifiedMaterialPairs(packet, { plan, pinnedPlanSha256,
      alignment, pinnedAlignmentSha256: digest(alignment), requiredCells, protocolExcludedFamilies: [] });
    expect(report.totals).toMatchObject({ verified: 6, missing: 0, mismatch: 0 });
    expect(report.pairResults?.map(x => x.result)).toEqual(relation === "preserve"
      ? ["reference-invalid", "pass"] : ["pass", "reference-invalid"]);
  });

  it.each(["text", "audio_transcript"] as const)(
    "scores explicit unattached change and preserves indefinite absence within %s",
    async modality => {
      const reordered = publicText.split("; ").reverse().join("; ");
      const changed = publicText.replace("MAIS 4 fatias", "MAIS 3 fatias");
      const rows = [input(1, publicText, modality), input(2, reordered, modality), input(3, changed, modality)];
      const gold = rows.map(row => {
        const facts = authoredFacts(row.text.replace("MAIS 3 fatias", "MAIS 4 fatias"));
        if (row === rows[2] && facts[2].amount) facts[2].amount.value = 3;
        return { id: row.id, facts: [...facts, {
          kind: "pending-increment", scope: at(row.text, "mais um pouco"),
          operator: at(row.text, "mais", at(row.text, "mais um pouco").start), amount: null,
        }] };
      });
      const projected = prepareUnquantifiedMaterialProofInputs(seal(rows, [], gold, version));
      const captured = await Promise.all(projected.inputs.map(async ({ id, ...req }) => ({ id,
        result: await diagnoseFoodMaterialUnquantifiedIncrements({
          ...req, lexiconRevision: projected.lexiconRevision, locale: "pt-BR", ownerUserId: null,
          now: new Date("2026-11-25T00:00:00Z"),
        }, { load: async () => snapshot }) })));
      const packet = seal(rows, captured, gold, version);
      const requiredCells = [{ split: "holdout", modality, kind: "pending-increment",
        families: 1, preserve: 1, change: 1 }] as const;
      const plan = json({ version: 1, manifestSha256: packet.pinnedManifestSha256, projectionSha256: digest(json(projected)),
        excludedFamilies: [], minima: requiredCells, pairs: [
          { members: [rows[0].id, rows[1].id], kind: "pending-increment", expectation: "preserve" },
          { members: [rows[0].id, rows[2].id], kind: "pending-increment", expectation: "change" },
        ] });
      const pinnedPlanSha256 = digest(plan), aligned = [[0, 0], [1, 1], [2, 2], [3, 3], [4, 4]];
      const bind = (changeValueAt: number) => {
        const alignment = json({ version: 1, planSha256: pinnedPlanSha256, pairs: [
          { aligned, changeValueAt: null }, { aligned, changeValueAt },
        ] });
        return { plan, pinnedPlanSha256, alignment, pinnedAlignmentSha256: digest(alignment),
          requiredCells, protocolExcludedFamilies: [] };
      };
      const report = compareSealedUnquantifiedMaterialPairs(packet, bind(2));
      expect(report.totals).toMatchObject({ abstained: 6, missing: 0, mismatch: 0 });
      expect(report.pairStrata).toEqual({
        ["holdout/" + modality + "/pending-increment/preserve"]: { pass: 1 },
        ["holdout/" + modality + "/pending-increment/change"]: { pass: 1 },
      });

      const indefiniteSelected = compareSealedUnquantifiedMaterialPairs(seal(rows, captured, gold, version), bind(4));
      expect(indefiniteSelected.pairResults?.map(row => row.result)).toEqual(["pass", "reference-invalid"]);

      const fabricated = structuredClone(captured), target = fabricated[1].result;
      if (!("affected" in target)) throw new Error("pending fixture without typed affected rows");
      const pending = target.affected.find(row => row.pendingObservation?.materialClaims[0]?.kind === "increment" &&
        row.pendingObservation.materialClaims[0].unresolvedAmount !== null)?.pendingObservation;
      if (!pending) throw new Error("pending fixture without literal amount");
      pending.identityHints.foodName = "pão";
      const fabricatedPacket = seal(rows, fabricated, gold, version);
      expect(() => compareSealedUnquantifiedMaterialPairs(fabricatedPacket, bind(2))).toThrow(/^c1b-r3-material-proof:/u);
      expect(fabricatedPacket.readLabels).not.toHaveBeenCalled();
    },
  );

  // Reuse the already published independently authored old R3-v2 surface,
  // snapshot and exact producer output. No reference is read from a result.
  // The generic reference expands the same public facts to its atomic schema.
  function genericPublicReference(entry: Input) {
    const pieces = [
      ["emoji","unknown","🍐"],["s0","separator"," "],["wholeN","numeral","2"],["s1","separator"," "],["wholeU","unit","fatias"],
      ["s2","separator"," "],["de1","connector","de"],["s3","separator"," "],["pao","name","pão"],["s4","separator"," "],
      ["com","connector","com"],["s5","separator"," "],["ingredientN","numeral","3"],["s6","separator"," "],["ingredientU","unit","g"],
      ["s7","separator"," "],["de2","connector","de"],["s8","separator"," "],["canela","ingredient","canela"],["sep1","separator","; "],
      ["bolo","name","bolo"],["s9","separator"," "],["sem","negation","sem"],["s10","separator"," "],["anis","ingredient","anis"],
      ["sep2","separator","; "],["op1","increment","MAIS"],["s11","separator"," "],["incN","numeral","4"],["s12","separator"," "],["incU","unit","fatias"],
      ["sep3","separator","; "],["op2","increment","mais"],["s13","separator"," "],["portion","portion","um pouco"],
      ["sep4","separator","; "],["figos","name","figos"],
    ] as const;
    const raw = entry.text;
    if (pieces.map(x=>x[2]).join("") !== raw) throw Error("published public reference surface");
    let offset=0;
    const atoms=pieces.map(([id,role,literal])=>{
      const span={start:offset,end:offset+literal.length};offset=span.end;
      return {id,role,literal,span,sourceRef:"c1b:"+entry.id};
    });
    const scope=(s:string)=>at(raw,s);
    const whole=scope("🍐 2 fatias de pão com 3 g de canela"),neg=scope("bolo sem anis"),
      inc=scope("MAIS 4 fatias"),indef=scope("mais um pouco");
    const owner=(id:string,name:string,nameKey:string,s:{start:number;end:number})=>({id,kind:"owner",name,nameKey,scope:s});
    const amount=(id:string,targetKind:string,targetId:string,numeral:string,unit:string,value:number,unitCode:string,measure:string,
      s:{start:number;end:number},serving:string|null=null)=>({id,kind:"quantity",scope:s,target:{kind:targetKind,id:targetId},status:"exact",
      alternatives:[],numeral,unit,portion:null,measure:scope(measure),serving:serving===null?null:scope(serving),value,unitCode,reason:null});
    const connector=(id:string,atom:string,relation:string)=>({id,kind:"connector",atom,scope:atoms.find(a=>a.id===atom)!.span,relation});
    const binding={status:"unresolved",reason:"owner_unknown",alternatives:[]};
    return {id:entry.id,atoms,facts:[
      {id:"visual",kind:"unknown",scope:scope("🍐"),atom:"emoji",reason:"not-resolved"},
      owner("p","pao","pao",whole),amount("pq","owner","p","wholeN","wholeU",2,"fatia","2 fatias",whole,"2 fatias de"),
      connector("pd","de1","pq"),connector("pc","com","ing"),{id:"ing",kind:"ingredient",scope:whole,owner:"p",ingredient:"canela",meaning:"canela"},
      amount("iq","ingredient","ing","ingredientN","ingredientU",3,"g","3 g",whole),connector("id","de2","iq"),
      owner("b","bolo","bolo",neg),{id:"neg",kind:"negation",scope:neg,owner:"b",operator:"sem",ingredient:"anis",meaning:"anis"},
      {id:"inc",kind:"increment",scope:inc,operator:"op1",operand:null,binding},
      amount("incq","increment","inc","incN","incU",4,"fatia","4 fatias",inc),
      {id:"indef",kind:"increment",scope:indef,operator:"op2",operand:null,binding},
      {id:"indefq",kind:"quantity",scope:indef,target:{kind:"increment",id:"indef"},status:"unresolved",alternatives:[],
       numeral:null,unit:null,portion:"portion",measure:scope("um pouco"),serving:null,value:null,unitCode:null,reason:"uncertain-portion"},
      owner("fig","figos","figos",scope("figos")),
    ]};
  }
  function genericPublicPacket(out:Awaited<ReturnType<typeof run>>,profileId:string=genericReferenceProfile,lexicalEntries=snapshot) {
    const original=seal(entries,out,labels,version,lexicalEntries);
    const labelBytes=json({nonce:"1".repeat(64),rows:entries.map(genericPublicReference),pairs:[]});
    const lexicalAtUtc="2026-11-25T00:00:00.000Z";
    const manifest=json({...JSON.parse(original.manifest.toString()),profile:profileId,lexicalAtUtc,labelsSha256:digest(labelBytes)});
    const receipt=json({...JSON.parse(original.receipt.toString()),profile:profileId,lexicalAtUtc,manifestSha256:digest(manifest)});
    return {...original,manifest,receipt,labels:labelBytes,pinnedManifestSha256:digest(manifest),pinnedReceiptSha256:digest(receipt),
      expectedLexicalAtUtc:lexicalAtUtc,readLabels:vi.fn(()=>labelBytes)};
  }

  it("generic v2 proves observed facts from the same published real R3-v2 output without proving identity resolution", async()=>{
    const out=await run();
    expect(compareSealedUnquantifiedMaterialProof(seal(entries,out,labels,version)).totals).toEqual({verified:6,abstained:4,missing:0,mismatch:0,duplicate:0,extra:0});
    for(const {result} of out){
      if(!("observations" in result))throw Error("published public control");
      const figos=result.observations.find(o=>o.identityHints.foodName==="figos");
      const bolo=result.observations.find(o=>o.identityHints.foodName==="bolo");
      expect(figos).toMatchObject({unresolvedReason:"unknown_surface"});
      expect(figos?.normalizationPath.some(s=>s.stage==="S2")).toBe(false);
      expect(bolo).toMatchObject({unresolvedReason:"unknown_surface"});
      expect(bolo?.normalizationPath).toEqual(expect.arrayContaining([expect.objectContaining({stage:"S2",origin:"lexicon",lexiconEntryId:1})]));
      expect(bolo?.alternatives).toEqual(expect.arrayContaining([expect.objectContaining({hypothesisId:"lex-1"})]));
    }
    const generic=genericPublicPacket(out);
    const historicalPreflight=preflightGenericReference(generic);
    const historicalPreflightProfile:typeof genericReferenceProfile=historicalPreflight.profile;
    expect(historicalPreflight).toMatchObject({profile:historicalPreflightProfile,caseCount:2});
    expect(prepareGenericReferenceInputs(generic).inputs).toEqual(prepareUnquantifiedMaterialProofInputs(seal(entries,out,labels,version)).inputs);
    // Preserve the historical outcome; v1's result is not silently repaired.
    const historical=compareGenericReference(generic);
    const historicalProfile:typeof genericReferenceProfile=historical.profile;
    expect(historicalProfile).toBe(genericReferenceProfile);
    expect(historical.strata).toMatchObject({
      "holdout/text/owner":{PROVED:0,MISMATCH:3},"holdout/text/negation":{PROVED:0,MISMATCH:1},
      "holdout/audio_transcript/owner":{PROVED:0,MISMATCH:3},"holdout/audio_transcript/negation":{PROVED:0,MISMATCH:1},
    });
    const v2=genericPublicPacket(out,genericReferenceProfileV2);
    expect(preflightGenericReferenceV2(v2)).toMatchObject({profile:genericReferenceProfileV2,caseCount:2});
    expect(prepareGenericReferenceInputsV2(v2).inputs).toEqual(prepareGenericReferenceInputs(generic).inputs);
    const report=compareGenericReferenceV2(v2);
    const successorProfile:typeof genericReferenceProfileV2=report.profile;
    expect(successorProfile).toBe(genericReferenceProfileV2);
    expect(report.strata).toMatchObject({
      "holdout/text/owner":{PROVED:3,MISMATCH:0},"holdout/text/negation":{PROVED:1,MISMATCH:0},
      "holdout/text/ingredient":{PROVED:1,MISMATCH:0},"holdout/text/quantity":{PROVED:2,PROVED_PENDING:1,UNSUPPORTED:1},
      "holdout/text/increment":{PROVED_PENDING:1,UNSUPPORTED:1},
      "holdout/audio_transcript/owner":{PROVED:3,MISMATCH:0},"holdout/audio_transcript/negation":{PROVED:1,MISMATCH:0},
    });
    expect(report).toMatchObject({profile:genericReferenceProfileV2,authority:"diagnostic-only",
      semanticClassification:"INDEPENDENT_REVIEW_REQUIRED",completeCases:0,operationalEffects:"NOT_MEASURED"});
    const wrongV1=genericPublicPacket(out),wrongV2=genericPublicPacket(out,genericReferenceProfileV2);
    expect(()=>compareGenericReferenceV2(wrongV1)).toThrow("manifest-shape");
    expect(()=>compareGenericReference(wrongV2)).toThrow("manifest-shape");
    expect(wrongV1.readLabels).not.toHaveBeenCalled();expect(wrongV2.readLabels).not.toHaveBeenCalled();
    const crossedReceipt={...wrongV2,receipt:wrongV1.receipt,pinnedReceiptSha256:wrongV1.pinnedReceiptSha256};
    expect(()=>compareGenericReferenceV2(crossedReceipt)).toThrow("receipt-shape");
    expect(wrongV2.readLabels).not.toHaveBeenCalled();
    for(const reason of ["unsupported-input","invalid-material-observations"] as const){
      const technical=[{id:out[0].id,result:{diagnosticProfile:"r3-pending-increment-v2" as const,ok:false as const,reason}},...out.slice(1)];
      const stopped=genericPublicPacket(technical,genericReferenceProfileV2);
      expect(()=>compareGenericReferenceV2(stopped)).toThrow("unsupported-wire-or-technical");
      expect(stopped.readLabels).not.toHaveBeenCalled();
    }

    const negationMismatch=(p:ReturnType<typeof genericPublicPacket>)=>{
      const failed=compareGenericReferenceV2(p);
      expect(failed.strata["holdout/text/negation"]).toMatchObject({PROVED:0,MISMATCH:1,UNSUPPORTED:0});
      expect(failed.completeCases).toBe(0);
    };
    // The captured body is unchanged. Self-consistent new packet hashes do
    // not turn a missing/conflicting/incompatible lexical witness into proof.
    for(const candidate of [
      snapshot.filter(e=>e.id!==1),
      [...snapshot,lex("bolo",91)],
      snapshot.map(e=>e.id===1?{...e,status:"revoked" as const}:e),
      snapshot.map(e=>e.id===1?{...e,kind:"unit_term" as const,targetType:"canonical_term" as const,targetRef:"g"}:e),
      snapshot.map(e=>e.id===1?{...e,targetRef:"another-variant"}:e),
    ])negationMismatch(genericPublicPacket(out,genericReferenceProfileV2,candidate));

    // Mutate a clone of the first public wire only. Explicitly require a
    // canonically valid batch so structural rejection cannot replace the
    // narrower expected evidence/provenance mismatch.
    function mutated(name:string,change:(row:FoodMaterialObservation)=>void){
      const copy=structuredClone(out),r=copy[0].result;
      if(!("observations" in r))throw Error("public control wire");
      const row=r.observations.find(o=>o.identityHints.foodName===name);
      if(!row)throw Error("public observed occurrence");
      change(row);
      const pendingRows="affected" in r?r.affected.flatMap(a=>a.pendingObservation?[a.pendingObservation]:[]):[];
      expect(parseFoodMaterialObservationBatch([...r.observations,...pendingRows]).ok).toBe(true);
      return genericPublicPacket(copy,genericReferenceProfileV2);
    }
    const echo=(r:FoodMaterialObservation)=>r.evidence.find(e=>e.field==="identity.foodName"&&e.origin==="catalog")!;
    for(const change of [
      (r:FoodMaterialObservation)=>{echo(r).value="other-echo";},
      (r:FoodMaterialObservation)=>{r.alternatives.find(a=>a.hypothesisId==="lex-1")!.identityHints.variant="wrong";},
      (r:FoodMaterialObservation)=>{r.normalizationPath.find(a=>a.stage==="S2")!.anchor={...r.evidence.find(e=>e.field==="identity.foodName"&&e.origin==="text")!.anchor};},
      (r:FoodMaterialObservation)=>{echo(r).confidence=0.9;r.normalizationPath.find(a=>a.stage==="S2")!.confidence=0.9;r.alternatives.find(a=>a.hypothesisId==="lex-1")!.confidence=0.9;},
    ])negationMismatch(mutated("bolo",change));
    const serving=compareGenericReferenceV2(mutated("pao",r=>{r.quantityHints.servingText="changed";}));
    expect(serving.strata["holdout/text/ingredient"]).toMatchObject({PROVED:0,MISMATCH:1});
    expect(serving.strata["holdout/text/quantity"]).toMatchObject({PROVED:0,MISMATCH:2,PROVED_PENDING:1,UNSUPPORTED:1});
    for(const reason of ["source_conflict","provider_unavailable"] as const){
      const failed=compareGenericReferenceV2(mutated("figos",r=>{r.unresolvedReason=reason;}));
      expect(failed.strata["holdout/text/owner"]).toMatchObject({PROVED:2,MISMATCH:1});
    }
    const resolved=compareGenericReferenceV2(mutated("figos",r=>{r.unresolvedReason=null;}));
    expect(resolved.strata["holdout/text/owner"]).toMatchObject({PROVED:3,MISMATCH:0});
  });

  it("scores the operator, null measure and explicit sibling evidence independently", async () => {
    const out = await run();
    const packet = seal(entries, out, labels, version);
    expect(compareSealedUnquantifiedMaterialProof(packet)).toMatchObject({
      profile: "r3-material-proof-v2",
      totals: { verified: 6, abstained: 4, missing: 0, mismatch: 0, duplicate: 0, extra: 0 },
    });
    expect(packet.readLabels).toHaveBeenCalledTimes(1);
    const wrongComparator = seal(entries, out, labels, version);
    expect(() => compareSealedMaterialProof(wrongComparator)).toThrow("manifest-shape");
    expect(wrongComparator.readLabels).not.toHaveBeenCalled();
  });

  it("rejects cross-profile results before reading labels", async () => {
    const stale = seal(entries, await Promise.all(entries.map(async row => ({
      id: row.id, result: await capture(row),
    }))), labels, version);
    expect(() => compareSealedUnquantifiedMaterialProof(stale)).toThrow("outputs-shape");
    expect(stale.readLabels).not.toHaveBeenCalled();
  });

  it("does not confuse a plain affected range with a proved indefinite increment", async () => {
    const out = await run();
    for (const row of out) {
      if (row.result.ok || row.result.reason !== "unproven-material") throw new Error("expected affected");
      const indefinite = row.result.affected.find(x => x.pendingObservation?.materialClaims.some(c =>
        c.kind === "increment" && c.unresolvedAmount === null));
      if (!indefinite) throw new Error("expected indefinite child");
      delete indefinite.pendingObservation;
    }
    expect(compareSealedUnquantifiedMaterialProof(seal(entries, out, labels, version)).totals)
      .toEqual({ verified: 6, abstained: 2, missing: 2, mismatch: 0, duplicate: 0, extra: 0 });
  });
});

it("scores a proved measured prefix and each coordinated indefinite suffix at its own span", async () => {
  const text = "Café com 1 colher de chá de açúcar e leite com mais um pouco e mais um pouco.";
  const entry = input(1, text);
  const first = at(text, "mais");
  const second = at(text, "mais", first.end);
  const labelRows = [{ id: entry.id, facts: [
    { kind: "ingredient-measured", scope: at(text, "Café com 1 colher de chá de açúcar"),
      owner: { name: at(text, "Café"), nameHint: "cafe", whole: { status: "absent" } },
      ingredient: at(text, "açúcar"), amount: { value: 1, unit: "colher de chá", measure: at(text, "1 colher de chá") } },
    { kind: "pending-increment", scope: at(text, "leite com mais um pouco"), operator: first, amount: null },
    { kind: "pending-increment", scope: at(text, "mais um pouco.", second.start), operator: second, amount: null },
  ] }];
  const result = await diagnoseFoodMaterialUnquantifiedIncrements({
    rawText: text, modality: entry.modality, sourceRef: "c1b:" + entry.id,
    lexiconRevision: ref.lexiconRevision, ownerUserId: null, locale: "pt-BR",
    now: new Date("2026-11-25T00:00:00Z"),
  }, { load: async () => [] });
  const packet = seal([entry], [{ id: entry.id, result }], labelRows, { profile: "r3-material-proof-v2" }, []);
  expect(compareSealedUnquantifiedMaterialProof(packet).totals)
    .toEqual({ verified: 1, abstained: 2, missing: 0, mismatch: 0, duplicate: 0, extra: 0 });

  const sealLabels = (facts: unknown[]) => seal([entry], [{ id: entry.id, result }],
    [{ id: entry.id, facts }], { profile: "r3-material-proof-v2" }, []);
  expect(() => compareSealedUnquantifiedMaterialProof(sealLabels(labelRows[0].facts.slice(0, 2))))
    .toThrow("label-ingredient-clause");
  const counterfeitUnit = structuredClone(labelRows[0].facts);
  const [measure] = counterfeitUnit;
  if (!measure.amount) throw new Error("expected measure");
  measure.amount.unit = "colher de sopa";
  expect(() => compareSealedUnquantifiedMaterialProof(sealLabels(counterfeitUnit)))
    .toThrow("label-exact-amount");

  if (result.ok || result.reason !== "unproven-material") throw new Error("expected pending output");
  const borrowed = structuredClone(result);
  const [firstChild, secondChild] = borrowed.affected;
  firstChild.pendingObservation = secondChild.pendingObservation;
  const falseOrigin = seal([entry], [{ id: entry.id, result: borrowed }], labelRows,
    { profile: "r3-material-proof-v2" }, []);
  expect(() => compareSealedUnquantifiedMaterialProof(falseOrigin)).toThrow(/^c1b-r3-material-proof:/u);
  expect(falseOrigin.readLabels).not.toHaveBeenCalled();
});

describe("indefinite evidence cannot borrow authority from quoted or alternative context", () => {
  const version = { profile: "r3-material-proof-v2" };
  const producer = (entry: Input, lexicalEntries: GovernedLexiconEntry[] = []) => diagnoseFoodMaterialUnquantifiedIncrements({
    rawText: entry.text, modality: entry.modality, sourceRef: "c1b:" + entry.id,
    lexiconRevision: ref.lexiconRevision, ownerUserId: null, locale: "pt-BR",
    now: new Date("2026-11-25T00:00:00Z"),
  }, { load: async () => lexicalEntries });
  const gold = (entry: Input) => [{ id: entry.id, facts: [{
    kind: "pending-increment", scope: at(entry.text, "mais um pouco"),
    operator: at(entry.text, "mais"), amount: null,
  }] }];

  it.each([
    ["Café ou chá e mais um pouco", "Café e  chá e mais um pouco"],
    ["Café sem chá e mais um pouco", "Café com chá e mais um pouco"],
    ["Não acrescente café e mais um pouco", "Xxx acrescente café e mais um pouco"],
    ["Na\u0303o acrescente café e mais um pouco", "Xxxx acrescente café e mais um pouco"],
    ["“café; mais um pouco; chá”", " café; mais um pouco; chá "],
    ["«café e mais um pouco; chá»", " café e mais um pouco; chá "],
  ])("refuses both a mislabeled scope and a forged child: %s", async (text, neutral) => {
    const entry = input(1, text);
    const other = input(1, neutral);
    expect(at(entry.text, "mais um pouco")).toEqual(at(other.text, "mais um pouco"));
    const result = await producer(entry);
    const positive = await producer(other);
    if (result.ok || positive.ok || result.reason !== "unproven-material" ||
        positive.reason !== "unproven-material") throw new Error("expected controlled pending");
    const span = at(entry.text, "mais um pouco");
    const heldRows = result.affected;
    const held = heldRows.find(r => r.surfaceSpan.span?.start === span.start && r.surfaceSpan.span.end === span.end);
    const source = positive.affected.find(r => r.pendingObservation?.surfaceSpan.span?.start === span.start);
    if (!held || !source?.pendingObservation) throw new Error("expected author-independent donor and affected range");
    expect(held.pendingObservation).toBeUndefined();
    const packet = seal([entry], [{ id: entry.id, result }], gold(entry), version, []);
    expect(() => preflightUnquantifiedMaterialProofReference({ ...packet, labels: packet.readLabels() }))
      .toThrow("label-operator");
    packet.readLabels.mockClear();
    expect(() => compareSealedUnquantifiedMaterialProof(packet)).toThrow("label-operator");
    expect(packet.readLabels).toHaveBeenCalledTimes(1);

    held.pendingObservation = { ...source.pendingObservation, rawInput: text,
      observationId: held.observationId, surfaceSpan: held.surfaceSpan };
    const forged = seal([entry], [{ id: entry.id, result }], gold(entry), version, []);
    expect(() => compareSealedUnquantifiedMaterialProof(forged)).toThrow("pending-authority");
    expect(forged.readLabels).not.toHaveBeenCalled();
  });

  const protectedRole = (term: string, extra: Partial<GovernedLexiconEntry> = {}) =>
    lex(term, 25, { kind: "protected_token", targetType: "none", targetRef: null, ...extra });
  it.each([
    ["exact protection", "mais um pouco", "mais um pouco", [protectedRole("mais um pouco")]],
    ["protected edge", "Café e leite com mais um pouco", "leite com mais um pouco", [protectedRole("mais um pouco")]],
    ["protected interior", "Café e leite com mais um pouco", "leite com mais um pouco", [protectedRole("com mais um pouco")]],
    ["protected coordination", "Café e leite com mais um pouco", "leite com mais um pouco", [protectedRole("café e leite")]],
    ["active alias", "mais um pouco", "mais um pouco", [lex("mais um pouco", 20)]],
    ["competing aliases", "mais um pouco", "mais um pouco", [lex("mais um pouco", 20), lex("mais um pouco", 21)]],
  ] as const)("uses the pinned S2 context independently at admission and capture: %s",
    async (_name, text, fragment, rows) => {
      const entry = input(1, text);
      const claimed = [{ id: entry.id, facts: [{
        kind: "pending-increment", scope: at(text, fragment), operator: at(text, "mais"), amount: null,
      }] }];
      const activeRows = [...rows];
      const actual = await producer(entry, activeRows);
      const actualChildren = "affected" in actual ? actual.affected.filter(row => row.pendingObservation) : [];
      expect(actualChildren).toHaveLength(0);
      const packet = seal([entry], [{ id: entry.id, result: actual }], claimed, version, activeRows);
      expect(() => preflightUnquantifiedMaterialProofReference({ ...packet, labels: packet.readLabels() }))
        .toThrow("label-operator");
      const forged = seal([entry], [{ id: entry.id, result: await producer(entry) }], claimed, version, activeRows);
      expect(() => compareSealedUnquantifiedMaterialProof(forged)).toThrow("pending-authority");
      expect(forged.readLabels).not.toHaveBeenCalled();
    });

  it("distinguishes inactive protection from an unpinned time-dependent role", async () => {
    const entry = input(1, "mais um pouco");
    for (const inactive of [
      protectedRole(entry.text, { current: false }),
      protectedRole(entry.text, { status: "revoked" }),
      protectedRole(entry.text, { locale: "en-US" }),
    ]) {
      const capture = await producer(entry, [inactive]);
      const packet = seal([entry], [{ id: entry.id, result: capture }], gold(entry), version, [inactive]);
      expect(compareSealedUnquantifiedMaterialProof(packet).totals).toMatchObject({ abstained: 1, missing: 0 });
    }
    const future = protectedRole(entry.text, { validFrom: new Date("2026-12-01T00:00:00Z") });
    const candidate = seal([entry], [{ id: entry.id, result: await producer(entry, [future]) }],
      gold(entry), version, [future]);
    expect(() => preflightUnquantifiedMaterialProofReference({ ...candidate, labels: candidate.readLabels() }))
      .toThrow("label-operator");
    candidate.readLabels.mockClear();
    expect(() => compareSealedUnquantifiedMaterialProof(candidate)).toThrow("pending-authority");
    expect(candidate.readLabels).not.toHaveBeenCalled();
  });

  it("keeps an independently delimited fact after completed speech and an alternative", async () => {
    const entry = input(1, "“fala; outra fala”; café ou chá; mais um pouco", "audio_transcript");
    const packet = seal([entry], [{ id: entry.id, result: await producer(entry) }], gold(entry), version, []);
    expect(compareSealedUnquantifiedMaterialProof(packet).totals)
      .toMatchObject({ abstained: 1, missing: 0, mismatch: 0 });
  });
});

describe("synthetic R3 projection-to-score rehearsal (#1341)", () => {
  const text = "Café com 1 colher de chá de açúcar e leite com mais um pouco e mais um pouco.";
  const prefix = "Café com 1 colher de chá de açúcar";
  const first = at(text, "mais"), second = at(text, "mais", first.end);
  const rows = [input(1, text), input(2, text, "audio_transcript")]
    .map(row => ({ ...row, split: "calibration" }));
  const facts = [
    { kind: "ingredient-measured", scope: at(text, prefix),
      owner: { name: at(text, "Café"), nameHint: "cafe", whole: { status: "absent" } },
      ingredient: at(text, "açúcar"), amount: { value: 1, unit: "colher de chá", measure: at(text, "1 colher de chá") } },
    { kind: "pending-increment", scope: at(text, "leite com mais um pouco"), operator: first, amount: null },
    { kind: "pending-increment", scope: at(text, "mais um pouco.", second.start), operator: second, amount: null },
  ];
  const labels = rows.map(({ id }) => ({ id, facts }));
  const version = { profile: "r3-material-proof-v2" };
  // This fixture models the commitments that a separate authority would supply.
  // No production authority, reserved cases, or access control are under test.
  const expectedProjection = json({ lexiconRevision: ref.lexiconRevision,
    inputs: rows.map(({ id, text, modality }) => ({ id, rawText: text, modality, sourceRef: "c1b:" + id })) });

  it("carries the confirmed public calibration projection through the real parser and sealed score", async () => {
    const prepared = seal(rows, [], labels, version, []);
    const labelBytes = json({ nonce: "1".repeat(64), rows: labels });
    const { outputs: _outputs, receipt: _receipt, pinnedReceiptSha256: _receiptPin,
      expectedRunId: _run, readLabels: _reader, ...custodianPins } = prepared;
    const reference = preflightUnquantifiedMaterialProofReference({ ...custodianPins, labels: labelBytes });
    expect(reference).toMatchObject({ caseCount: 2, families: { calibration: 1, holdout: 0 },
      facts: { "calibration/text/pending-increment": 2, "calibration/audio_transcript/pending-increment": 2 } });

    const projected = prepareUnquantifiedMaterialProofInputs(custodianPins);
    const projectedBytes = json(projected);
    expect(projectedBytes).toEqual(expectedProjection);
    const captured = await Promise.all(projected.inputs.map(async ({ id, ...req }) => ({ id,
      result: await diagnoseFoodMaterialUnquantifiedIncrements({
        ...req, lexiconRevision: projected.lexiconRevision, ownerUserId: null, locale: "pt-BR",
        now: new Date("2026-11-25T00:00:00Z"),
      }, { load: async () => [] }) })));
    const { receipt, outputs } = seal(rows, captured, labels, version, []);
    const readLabels = vi.fn(() => labelBytes);
    const packet = { ...custodianPins, expectedRunId: runId,
      pinnedReceiptSha256: digest(receipt), receipt, outputs, readLabels };

    expect(() => compareSealedUnquantifiedMaterialProof({ ...packet, expectedRunId: "8".repeat(32) }))
      .toThrow("receipt-identity");
    expect(() => compareSealedUnquantifiedMaterialProof({ ...packet, outputs: Buffer.concat([outputs, Buffer.from(" ")]) }))
      .toThrow("outputs-digest");
    expect(readLabels).not.toHaveBeenCalled();

    const report = compareSealedUnquantifiedMaterialProof(packet);
    expect(readLabels).toHaveBeenCalledTimes(1);
    expect(report).toMatchObject({ authority: "diagnostic-only",
      totals: { verified: 2, abstained: 4, missing: 0, mismatch: 0, duplicate: 0, extra: 0 },
      strata: {
        "calibration/text/pending-increment": { abstained: 2 },
        "calibration/audio_transcript/pending-increment": { abstained: 2 },
      } });
  });
});

describe("public coffee and pudding attachment probe", () => {
  it.each(["text", "audio_transcript"] as const)("proves both anchored facts before scoring the relation in %s", async modality => {
    const version = { profile: "r3-material-proof-v2" };
    const cases = [
      { row: input(1, "1 copo de café com 2 g de açúcar; 2 fatias de pudim", modality), measured: "café", sibling: "pudim" },
      { row: input(2, "2 fatias de pudim; 1 copo de café com 2 g de açúcar", modality), measured: "café", sibling: "pudim" },
      { row: input(3, "1 copo de café; 2 fatias de pudim com 2 g de açúcar", modality), measured: "pudim", sibling: "café" },
      { row: input(4, "1 copo de café com 3 g de açúcar; 2 fatias de pudim", modality), measured: "café", sibling: "pudim" },
      { row: input(5, "1 copo de café com 2 g de açúcar ; 2 fatias de pudim", modality), measured: "café", sibling: "pudim" },
      { row: { ...input(6, "1 copo de café com 4 g de açúcar; 2 fatias de pudim", modality),
        semanticGroup: "7".repeat(32) }, measured: "café", sibling: "pudim" },
      { row: { ...input(7, "1 copo de café com 5 g de açúcar; 2 fatias de pudim", modality),
        semanticGroup: "7".repeat(32) }, measured: "café", sibling: "pudim" },
    ];
    const labels = cases.map(({ row: { id, text }, measured, sibling }, ordinal) => {
      const value = [2, 2, 2, 3, 2, 4, 5][ordinal], measure = value + " g";
      const scoped = (noun: string) => {
        const coffee = noun === "café", literal = coffee ? "1 copo" : "2 fatias";
        return { surface: literal + " de " + noun,
          owner: { name: at(text, noun), nameHint: coffee ? "cafe" : noun,
            whole: { status: "exact", value: coffee ? 1 : 2, unit: coffee ? "copo" : "fatia",
              measure: at(text, literal), serving: at(text, literal + " de") } } };
      };
      const from = scoped(measured), aside = scoped(sibling);
      return { id, facts: [
        { kind: "ingredient-measured", scope: at(text, from.surface + " com " + measure + " de açúcar"),
          owner: from.owner, ingredient: at(text, "açúcar"), amount: { value, unit: "g", measure: at(text, measure) } },
        { kind: "independent-sibling", scope: at(text, aside.surface), owner: aside.owner },
      ] };
    });
    const projected = prepareUnquantifiedMaterialProofInputs(seal(cases.map(c => c.row), [], labels, version));
    const captured = await Promise.all(projected.inputs.map(async ({ id, ...req }) => ({ id,
      result: await diagnoseFoodMaterialUnquantifiedIncrements({
        ...req, lexiconRevision: projected.lexiconRevision, locale: "pt-BR", ownerUserId: null,
        now: new Date("2026-11-25T00:00:00Z"),
      }, { load: async () => snapshot }) })));
    const packet = seal(cases.map(c => c.row), captured, labels, version);
    expect(compareSealedUnquantifiedMaterialProof(packet).totals).toEqual({
      verified: 14, abstained: 0, mismatch: 0, missing: 0, duplicate: 0, extra: 0,
    });
    const minimum = { split: "holdout", modality, kind: "ingredient-measured",
      families: 1, preserve: 1, change: 1 } as const;
    const left = cases[0].row.id;
    const plan = json({
      version: 1, manifestSha256: packet.pinnedManifestSha256, projectionSha256: digest(json(projected)),
      excludedFamilies: [], minima: [minimum], pairs: [
        { members: [left, cases[1].row.id], kind: minimum.kind, expectation: "preserve" },
        { members: [left, cases[2].row.id], kind: minimum.kind, expectation: "change" },
      ],
    });
    const pinnedPlanSha256 = digest(plan), aligned = [[0, 0], [1, 1]];
    const alignment = json({ version: 1, planSha256: pinnedPlanSha256, pairs: [
      { aligned, changeValueAt: null }, { aligned, changeValueAt: 0 },
    ] });
    const legacy = compareSealedUnquantifiedMaterialPairs(packet, {
      plan, pinnedPlanSha256, alignment, pinnedAlignmentSha256: digest(alignment),
      requiredCells: [minimum], protocolExcludedFamilies: [],
    });
    expect(legacy).not.toHaveProperty("pairFamilyStrata");
    expect(legacy.pairStrata).toMatchObject({
      ["holdout/" + modality + "/ingredient-measured/preserve"]: { pass: 1 },
      ["holdout/" + modality + "/ingredient-measured/change"]: { "reference-invalid": 1 },
    });

    const both = { ...minimum, transferOwner: 1 };
    const numeric = { members: [left, cases[3].row.id], kind: minimum.kind, expectation: "change" };
    const transfer = { members: [left, cases[2].row.id], kind: minimum.kind, expectation: "transfer-owner" };
    const keep = { members: [left, cases[1].row.id], kind: minimum.kind, expectation: "preserve" };
    const noChange = { aligned, changeValueAt: null, transferOwnerAt: null };
    const valueChange = { ...noChange, changeValueAt: 0 };
    const ownerTransfer = { ...noChange, transferOwnerAt: [0, 1] };
    const compareV2 = (pairs = [keep, numeric, transfer], selected = [noChange, valueChange, ownerTransfer],
      declared = both, required = both) => {
      const encodedPlan = json({
        version: 2, manifestSha256: packet.pinnedManifestSha256, projectionSha256: digest(json(projected)),
        excludedFamilies: [], minima: [declared], pairs,
      });
      const pinnedPlanSha256 = digest(encodedPlan);
      const encodedAlignment = json({ version: 2, planSha256: pinnedPlanSha256, pairs: selected });
      return compareSealedUnquantifiedMaterialPairs(packet, {
        plan: encodedPlan, pinnedPlanSha256, alignment: encodedAlignment, pinnedAlignmentSha256: digest(encodedAlignment),
        requiredCells: [required], protocolExcludedFamilies: [],
      });
    };
    expect(compareV2().pairStrata).toEqual({
      ["holdout/" + modality + "/ingredient-measured/preserve"]: { pass: 1 },
      ["holdout/" + modality + "/ingredient-measured/change"]: { pass: 1 },
      ["holdout/" + modality + "/ingredient-measured/transfer-owner"]: { pass: 1 },
    });

    const linked = (from: number, to: number) => ({ ...keep, members: [cases[from].row.id, cases[to].row.id] });
    const key = "holdout/" + modality + "/ingredient-measured/";
    const twoFamilies = { ...both, families: 2, preserve: 2 };
    const breadth = compareV2([keep, linked(0, 4), linked(5, 6), numeric, transfer],
      [noChange, noChange, noChange, valueChange, ownerTransfer], twoFamilies, twoFamilies);
    expect(breadth.pairStrata?.[key + "preserve"]).toEqual({ pass: 2, "reference-invalid": 1 });
    expect(breadth.pairFamilyStrata).toEqual({
      [key + "preserve"]: { declared: 2, allPairsPassed: 1, anyPairFailed: 1 },
      [key + "change"]: { declared: 1, allPairsPassed: 1, anyPairFailed: 0 },
      [key + "transfer-owner"]: { declared: 1, allPairsPassed: 1, anyPairFailed: 0 },
    });
    const mixed = compareV2([linked(1, 3), keep, linked(0, 4), linked(5, 6), numeric, transfer],
      [noChange, noChange, noChange, noChange, valueChange, ownerTransfer], twoFamilies, twoFamilies);
    expect(mixed.pairFamilyStrata?.[key + "preserve"])
      .toEqual({ declared: 2, allPairsPassed: 0, anyPairFailed: 2 });
    expect(JSON.stringify(mixed.pairFamilyStrata)).not.toContain(cases[5].row.semanticGroup);

    packet.readLabels.mockClear();
    expect(() => compareV2(undefined, [noChange, ownerTransfer, ownerTransfer])).toThrow("pair-alignment-contrast");
    expect(() => compareV2(undefined, [noChange, valueChange, valueChange])).toThrow("pair-alignment-contrast");
    expect(() => compareV2(undefined, [noChange, valueChange, { ...ownerTransfer, changeValueAt: 0 }]))
      .toThrow("pair-alignment-contrast");
    expect(() => compareV2(undefined, [noChange, valueChange, { ...ownerTransfer, transferOwnerAt: [0, 0] }]))
      .toThrow("pair-alignment-contrast");
    expect(() => compareV2([keep, transfer], [noChange, ownerTransfer])).toThrow("plan-pair-minimum");
    expect(() => compareV2([keep, numeric], [noChange, valueChange])).toThrow("plan-pair-minimum");
    expect(() => compareV2(undefined, undefined, { ...both, transferOwner: 2 }, { ...both, transferOwner: 3 }))
      .toThrow("plan-below-required-minimum");
    expect(packet.readLabels).not.toHaveBeenCalled();

    // Roles can be structurally valid but point at the wrong authored facts.
    expect(compareV2(undefined, [noChange, valueChange, { ...ownerTransfer, transferOwnerAt: [1, 0] }]).pairStrata)
      .toMatchObject({ ["holdout/" + modality + "/ingredient-measured/transfer-owner"]: { "reference-invalid": 1 } });
  });
});

describe("two locally measured occurrences of the same ingredient", () => {
  it.each(["text", "audio_transcript"] as const)("keeps each measure on its own occurrence in %s", async modality => {
    const profile = { profile: "r3-material-proof-v2" };
    const rows = [
      input(1, "pão com 2 g de canela; mingau com 5 g de canela", modality),
      input(2, "mingau com 5 g de canela; pão com 2 g de canela", modality),
      input(3, "pão com 3 g de canela; mingau com 5 g de canela", modality),
    ];
    // Literal oracle authored independently of capture, in source order.
    const expected = [
      [["pão", 2], ["mingau", 5]],
      [["mingau", 5], ["pão", 2]],
      [["pão", 3], ["mingau", 5]],
    ] as const;
    const labels = rows.map(({ id, text }, i) => ({ id, facts: expected[i].map(([owner, value]) => {
      const measure = value + " g";
      const scope = at(text, owner + " com " + measure + " de canela");
      return { kind: "ingredient-measured", scope,
        owner: { name: at(text, owner, scope.start), nameHint: owner === "pão" ? "pao" : owner, whole: { status: "absent" } },
        ingredient: at(text, "canela", scope.start), amount: { value, unit: "g", measure: at(text, measure, scope.start) } };
    }) }));
    const projection = prepareUnquantifiedMaterialProofInputs(seal(rows, [], labels, profile));
    const outputs = await Promise.all(projection.inputs.map(async ({ id, ...req }) => {
      const result = await diagnoseFoodMaterialUnquantifiedIncrements({
        ...req, lexiconRevision: projection.lexiconRevision, locale: "pt-BR", ownerUserId: null,
        now: new Date("2026-11-25T00:00:00Z"),
      }, { load: async () => snapshot });
      if (!result.ok) throw new Error("public fixture capture failed");
      return { id, result };
    }));
    const minimum = { split: "holdout", modality, kind: "ingredient-measured", families: 1, preserve: 1, change: 1 } as const;
    const selections = [
      { aligned: [[0, 1], [1, 0]], changeValueAt: null, transferOwnerAt: null },
      { aligned: [[0, 0], [1, 1]], changeValueAt: 0, transferOwnerAt: null },
    ];
    const compare = (captured = outputs, selection = selections, readLabels?: ReturnType<typeof seal>["readLabels"]) => {
      const packet = seal(rows, captured, labels, profile);
      const plan = json({
        version: 2, manifestSha256: packet.pinnedManifestSha256, projectionSha256: digest(json(projection)),
        excludedFamilies: [], minima: [minimum], pairs: [
          { members: [rows[0].id, rows[1].id], kind: minimum.kind, expectation: "preserve" },
          { members: [rows[0].id, rows[2].id], kind: minimum.kind, expectation: "change" },
        ],
      });
      const pinnedPlanSha256 = digest(plan);
      const alignment = json({ version: 2, planSha256: pinnedPlanSha256, pairs: selection });
      return compareSealedUnquantifiedMaterialPairs({ ...packet, readLabels: readLabels ?? packet.readLabels }, {
        plan, pinnedPlanSha256, alignment, pinnedAlignmentSha256: digest(alignment),
        requiredCells: [minimum], protocolExcludedFamilies: [],
      });
    };
    const clean = compare();
    expect(clean.totals).toEqual({ verified: 6, abstained: 0, missing: 0, mismatch: 0, duplicate: 0, extra: 0 });
    expect(clean.pairResults?.map(row => row.result)).toEqual(["pass", "pass"]);
    expect(compare(outputs, [{ ...selections[0], aligned: [[0, 0], [1, 1]] }, selections[1]])
      .pairResults?.map(row => row.result)).toEqual(["reference-invalid", "pass"]);
    expect(compare(outputs, [selections[0], { ...selections[1], changeValueAt: 1 }])
      .pairResults?.map(row => row.result)).toEqual(["pass", "reference-invalid"]);

    const missing = structuredClone(outputs);
    const altered = missing.find(row => row.id === rows[2].id)!;
    altered.result.observations = altered.result.observations.filter(occurrence => occurrence.identityHints.foodName !== "mingau");
    const omitted = compare(missing);
    expect(omitted.totals).toMatchObject({ verified: 5, missing: 1 });
    expect(omitted.pairResults?.map(row => row.result)).toEqual(["pass", "member-unproved"]);

    const repeated = structuredClone(outputs);
    const repeatedCase = repeated.find(row => row.id === rows[2].id)!;
    const original = repeatedCase.result.observations.find(row => row.identityHints.foodName === "mingau")!;
    const duplicate: FoodMaterialObservation = JSON.parse(JSON.stringify(original)
      .replaceAll(original.observationId, original.observationId + "-repeat"));
    for (const entry of duplicate.evidence) {
      if (entry.field === "identity.foodName") entry.evidenceId += "-repeat";
    }
    // A fresh ID does not make a second material claim on the same span valid.
    repeatedCase.result.observations.push(duplicate);
    const unopened = vi.fn(() => { throw new Error("labels unexpected"); });
    expect(() => compare(repeated, selections, unopened)).toThrow("invalid-wire");
    expect(unopened).not.toHaveBeenCalled();

    const swapped = structuredClone(outputs);
    const swappedCase = swapped.find(row => row.id === rows[2].id)!;
    for (const occurrence of swappedCase.result.observations) {
      const claim = occurrence.materialClaims.find(claim => claim.kind === "ingredient");
      if (!claim || claim.kind !== "ingredient" || !claim.amount) throw new Error("expected measured claim");
      const amount = claim.amount;
      const evidence = occurrence.evidence.find(e => e.evidenceId === amount.evidenceId)!;
      amount.value = evidence.value = occurrence.identityHints.foodName === "mingau" ? 3 : 5;
    }
    expect(parseFoodMaterialObservationBatch(swappedCase.result.observations).ok).toBe(true);
    const swappedReport = compare(swapped);
    expect(swappedReport.totals).toMatchObject({ verified: 4, mismatch: 2 });
    expect(swappedReport.pairResults?.map(row => row.result)).toEqual(["pass", "member-unproved"]);
  });
});

describe("sealed equivalence of public text and synthetic transcript", () => {
  it("requires each modality to prove its own aligned facts", async () => {
    const profile = { profile: "r3-material-proof-v2" };
    const rows = [
      input(1, "crepe com 2 g de mel; fruta com 4 g de mel", "text"),
      input(2, "fruta com 4 g de mel; crepe com 2 g de mel", "audio_transcript"),
    ];
    const expected = [[["crepe", 2], ["fruta", 4]], [["fruta", 4], ["crepe", 2]]] as const;
    const labels = rows.map(({ id, text }, i) => ({ id, facts: expected[i].map(([owner, value]) => {
      const measure = value + " g", scope = at(text, owner + " com " + measure + " de mel");
      return { kind: "ingredient-measured", scope,
        owner: { name: at(text, owner, scope.start), nameHint: owner, whole: { status: "absent" } },
        ingredient: at(text, "mel", scope.start), amount: { value, unit: "g", measure: at(text, measure, scope.start) } };
    }) }));
    const projection = prepareUnquantifiedMaterialProofInputs(seal(rows, [], labels, profile, []));
    const outputs = await Promise.all(projection.inputs.map(async ({ id, ...req }) => {
      const result = await diagnoseFoodMaterialUnquantifiedIncrements({
        ...req, lexiconRevision: projection.lexiconRevision, locale: "pt-BR", ownerUserId: null,
        now: new Date("2026-11-25T00:00:00Z"),
      }, { load: async () => [] });
      if (!result.ok) throw new Error("public fixture capture failed");
      return { id, result };
    }));
    const packet = seal(rows, outputs, labels, profile, []);
    const declaration = { profile: "public-cross-modal-preserve-v1", manifestSha256: packet.pinnedManifestSha256,
      projectionSha256: digest(json(projection)), members: rows.map(row => row.id), aligned: [[0, 1], [1, 0]] };
    const bind = (value = declaration) => {
      const bytes = json(value);
      return { declaration: bytes, pinnedDeclarationSha256: digest(bytes) };
    };
    const original = compareSealedUnquantifiedMaterialProof(packet);
    expect(original).not.toHaveProperty("crossModalPreservation");
    const report = comparePublicTextTranscriptPreservation(packet, bind());
    expect(report.totals).toMatchObject({ verified: 4, missing: 0, mismatch: 0 });
    expect(report.crossModalPreservation).toEqual({ scope: "synthetic-text-transcript-diagnostic",
      result: "pass", declarationSha256: bind().pinnedDeclarationSha256 });
    expect(report).not.toHaveProperty("pairFamilyStrata");

    packet.readLabels.mockClear();
    for (const [value, error] of [
      [{ ...declaration, members: [rows[1].id, rows[0].id] }, "cross-modal-identity"],
      [{ ...declaration, members: [rows[0].id, rows[0].id] }, "cross-modal-identity"],
      [{ ...declaration, manifestSha256: "3".repeat(64) }, "cross-modal-identity"],
      [{ ...declaration, projectionSha256: "3".repeat(64) }, "cross-modal-projection"],
      [{ ...declaration, aligned: [[0, 1], [0, 0]] }, "cross-modal-alignment"],
      [{ ...declaration, aligned: [[0, 2], [1, 0]] }, "cross-modal-alignment"],
    ] as const) {
      const bytes = json(value);
      expect(() => comparePublicTextTranscriptPreservation(packet, {
        declaration: bytes, pinnedDeclarationSha256: digest(bytes),
      })).toThrow(error);
    }
    expect(packet.readLabels).not.toHaveBeenCalled();
    expect(comparePublicTextTranscriptPreservation(packet, bind({ ...declaration, aligned: [[0, 0], [1, 1]] }))
      .crossModalPreservation?.result).toBe("reference-invalid");
    expect(comparePublicTextTranscriptPreservation(packet, bind({ ...declaration, aligned: [[0, 0]] }))
      .crossModalPreservation?.result).toBe("reference-invalid");

    const equallyWrong = structuredClone(outputs);
    for (const entry of equallyWrong) {
      const row = entry.result.observations.find(row => row.identityHints.foodName === "crepe")!;
      const claim = row.materialClaims[0];
      if (claim.kind !== "ingredient" || !claim.amount) throw new Error("expected measure");
      const measure = claim.amount;
      const evidence = row.evidence.find(e => e.evidenceId === measure.evidenceId)!;
      measure.value = evidence.value = 3;
      expect(parseFoodMaterialObservationBatch(entry.result.observations).ok).toBe(true);
    }
    const wrong = comparePublicTextTranscriptPreservation(seal(rows, equallyWrong, labels, profile, []), bind());
    expect(wrong.totals).toMatchObject({ verified: 2, mismatch: 2 });
    expect(wrong.crossModalPreservation?.result).toBe("member-unproved");
  });
});

describe.each(["text", "audio_transcript"] as const)("public R4 whole-food contrast: %s", modality => {
  it("proves only the independent sibling's new volume, with anchors on both sides", async () => {
    const quantities = [500, 750] as const;
    const measured = "crepe com 2 g de mel";
    const lexicalAtUtc = "2026-12-01T00:00:00.000Z";
    const rows = quantities.map((value, i) => ({
      ...input(i + 1, measured + "; " + value + " ml de leite", modality),
      split: "calibration",
    }));
    const labels = rows.map(({ id, text }, i) => {
      const value = quantities[i];
      const measure = value + " ml";
      return { id, clarification: [], facts: [
        { kind: "ingredient-measured", scope: at(text, measured),
          owner: { name: at(text, "crepe"), nameHint: "crepe", whole: { status: "absent" } },
          ingredient: at(text, "mel"), amount: { value: 2, unit: "g", measure: at(text, "2 g") } },
        { kind: "independent-sibling", scope: at(text, measure + " de leite"),
          owner: { name: at(text, "leite"), nameHint: "leite", whole: {
            status: "exact", value, unit: "ml", measure: at(text, measure), serving: at(text, measure + " de"),
          } } },
      ] };
    });
    // The projection pairs reference occurrences, not positions in parser output.
    const policy = { aligned: [[0, 0], [1, 1]] as [number, number][], wholeQuantityAt: 1 };
    const outputs = await Promise.all(rows.map(async ({ id, text }) => {
      const result = await diagnoseFoodMaterialClarificationEvidence({
        rawText: text, modality, sourceRef: "c1b:" + id, locale: "pt-BR", ownerUserId: null,
        lexiconRevision: ref.lexiconRevision, now: new Date(lexicalAtUtc),
      }, { load: async () => [] });
      if (!result.ok) throw new Error("public R4 capture did not resolve both ordinary observations");
      return { id, result };
    }));
    const packetFor = (capture = outputs) => {
      const packet = seal(rows, capture, labels, { profile: "r4-clarification-public-proof-v1", lexicalAtUtc }, []);
      const receipt = json({ ...JSON.parse(packet.receipt.toString()), lexicalAtUtc });
      return { ...packet, receipt, pinnedReceiptSha256: digest(receipt), expectedLexicalAtUtc: lexicalAtUtc };
    };
    const packet = packetFor();
    const report = comparePublicClarificationProof(packet, policy);
    expect(report.material).toEqual({ verified: 4, missing: 0, mismatch: 0, duplicate: 0, extra: 0, abstained: 0 });
    expect(report.wholeQuantityContrast).toEqual({ scope: "public-whole-quantity-diagnostic", modality, result: "pass" });
    expect(report).not.toHaveProperty("pairFamilyStrata");
    expect(comparePublicClarificationProof(packet)).not.toHaveProperty("wholeQuantityContrast");

    packet.readLabels.mockClear();
    expect(() => comparePublicClarificationProof(packet, { ...policy, aligned: [[0, 0], [1, 0]] }))
      .toThrow("public-whole-contrast-identity");
    expect(packet.readLabels).not.toHaveBeenCalled();
    expect(comparePublicClarificationProof(packet, { ...policy, wholeQuantityAt: 0 }).wholeQuantityContrast?.result)
      .toBe("reference-invalid");

    for (const fault of ["stale-quantity", "wrong-unit", "wrong-anchor", "lost-sibling"] as const) {
      const mutant = structuredClone(outputs);
      const ordinary = mutant[1].result.observations;
      const milk = ordinary.find(row => row.identityHints.foodName === "leite")!;
      const amount = milk.evidence.find(evidence => evidence.field === "quantity.value")!;
      if (fault === "lost-sibling") ordinary.splice(ordinary.indexOf(milk), 1);
      else if (fault === "stale-quantity") milk.quantityHints.value = amount.value = quantities[0];
      else if (fault === "wrong-unit") milk.quantityHints.unit = amount.unit = "g";
      else amount.anchor.span = at(rows[1].text, "leite");
      expect(comparePublicClarificationProof(packetFor(mutant), policy).wholeQuantityContrast?.result)
        .toBe("member-unproved");
    }
  });
});

describe("public R3-v2 candidate-owner observation #1341 AC4", () => {
  it.each(["text", "audio_transcript"] as const)(
    "retains explicitly named alternative owners without guessing in %s",
    async modality => {
      // Authored public wording and independent literal anchors, not labels
      // reconstructed from the capture. This tests diagnostic observation only.
      const origin = modality === "text" ? "text" : "transcription";
      const owners = [
        { scope: "2 g de milho", name: "milho", value: 2 },
        { scope: "3 g de abóbora", name: "abóbora", value: 3 },
        { scope: "4 g de aveia", name: "aveia", value: 4 },
      ] as const;
      const probe = async (clause: string, marker: string, id: number) => {
        const rawText = owners[0].scope + "; " + owners[1].scope + "; " + clause + "; " + owners[2].scope;
        const entry = input(id, rawText, modality);
        const sourceRef = "c1b:" + entry.id;
        const result = await diagnoseFoodMaterialOwnerAlternatives({
          rawText, sourceRef, modality, lexiconRevision: ref.lexiconRevision, ownerUserId: null,
          locale: "pt-BR", now: new Date("2026-11-25T00:00:00Z"),
        }, { load: async () => [] });
        if (result.ok || result.reason !== "unproven-material") {
          throw new Error(marker + ":result-boundary:" + (result.ok ? "ok" : result.reason));
        }
        expect(result.observations, marker + ":independent-owner-count").toHaveLength(3);
        const observed = owners.map(({ scope, name, value }) => {
          const span = at(rawText, scope);
          const matches = result.observations.filter(o =>
            o.surfaceSpan.span?.start === span.start && o.surfaceSpan.span.end === span.end);
          expect(matches, marker + ":owner-unique:" + name).toHaveLength(1);
          const owner = matches[0];
          expect(owner, marker + ":owner-provenance:" + name).toMatchObject({
            rawInput: rawText, modality, surfaceSpan: { sourceRef, span },
            quantityHints: { value, unit: "g" }, materialClaims: [],
          });
          const nameEvidence = owner.evidence.filter(e => e.field === "identity.foodName" && e.origin === origin);
          expect(nameEvidence, marker + ":owner-name:" + name).toEqual([expect.objectContaining({
            value: name, anchor: expect.objectContaining({ sourceRef, span: at(rawText, name, span.start) }),
          })]);
          const quantityEvidence = owner.evidence.filter(e => e.field === "quantity.value");
          expect(quantityEvidence, marker + ":owner-quantity:" + name)
            .toEqual([expect.objectContaining({ value, unit: "g", origin, anchor: expect.objectContaining({ sourceRef }) })]);
          const quantitySpan = quantityEvidence[0].anchor.span;
          expect(quantitySpan, marker + ":owner-quantity-anchor:" + name).not.toBeNull();
          if (!quantitySpan) throw new Error(marker + ":quantity-span-absent");
          expect(quantitySpan.start).toBeGreaterThanOrEqual(span.start);
          expect(quantitySpan.end).toBeLessThanOrEqual(span.end);
          expect(rawText.slice(quantitySpan.start, quantitySpan.end)).toContain(value + " g");
          expect(owner.identityHints.foodName, marker + ":owner-normalized-name:" + name)
            .toBe(name === "abóbora" ? "abobora" : name);
          return owner;
        });
        const scope = at(rawText, clause);
        expect(result.affected, marker + ":affected-count").toHaveLength(1);
        const [affected] = result.affected;
        expect(affected.surfaceSpan, marker + ":affected-scope").toMatchObject({ sourceRef, span: scope });
        const pending = affected.pendingObservation;
        if (!pending) throw new Error(marker + ":typed-pending-absent-after-affected-scope");
        expect(pending, marker + ":pending-unmaterialized").toMatchObject({
          observationId: affected.observationId, rawInput: rawText, modality,
          surfaceSpan: affected.surfaceSpan, identityHints: { foodName: null },
          quantityHints: { value: null, unit: null },
        });
        expect(pending.materialClaims, marker + ":claim-count").toHaveLength(1);
        const [claim] = pending.materialClaims;
        if (claim.kind !== "increment") throw new Error(marker + ":not-increment");
        expect(claim, marker + ":measure-and-target").toMatchObject({
          ingredient: null, target: null, unresolvedAmount: { value: 1, unit: "g" },
          binding: { status: "unresolved" },
        });
        expect(pending.evidence, marker + ":exact-operator-and-measure").toEqual(expect.arrayContaining([
          expect.objectContaining({ evidenceId: claim.operatorEvidenceId, field: "material.increment",
            origin, value: "mais", anchor: expect.objectContaining({ sourceRef, span: at(rawText, "mais", scope.start) }) }),
          expect.objectContaining({ evidenceId: claim.unresolvedAmount?.evidenceId, field: "material.amount",
            origin, value: 1, unit: "g", anchor: expect.objectContaining({ sourceRef, span: at(rawText, "1 g", scope.start) }) }),
        ]));
        expect(parseFoodMaterialObservationBatch([...observed, pending]).ok, marker + ":canonical-batch").toBe(true);
        return { observed, pending, claim, entry, result };
      };
      // Nearby food rows alone do not establish any owner.
      const unknown = await probe("mais 1 g", "N", 2);
      expect(unknown.claim.binding, "N:unknown-candidates").toEqual({
        status: "unresolved", reason: "owner_unknown", candidateObservationIds: [],
      });
      const known = await probe("mais 1 g para milho ou para abóbora", "P", 1);
      const expectedIds = known.observed.slice(0, 2).map(o => o.observationId).sort();
      const exactCandidates = (claim: typeof known.claim) => {
        expect(claim.binding.status).toBe("unresolved");
        if (claim.binding.status !== "unresolved") throw new Error("P:wrong-binding");
        expect(claim.binding.reason, "P:known-owner-reason").toBe("owner_ambiguous");
        expect([...claim.binding.candidateObservationIds].sort(), "P:exact-owned-occurrences").toEqual(expectedIds);
      };
      exactCandidates(known.claim);
      // This impostor is schema-valid and refers only to observed occurrences
      // of the same source, but the independent wording excludes aveia.
      const wrong = structuredClone(known.pending);
      const [wrongClaim] = wrong.materialClaims;
      if (wrongClaim.kind !== "increment") throw new Error("P:wrong-control-claim");
      wrongClaim.binding = { status: "unresolved", reason: "owner_ambiguous",
        candidateObservationIds: [expectedIds[0], known.observed[2].observationId] };
      expect(parseFoodMaterialObservationBatch([...known.observed, wrong]).ok).toBe(true);
      expect(() => exactCandidates(wrongClaim)).toThrow("P:exact-owned-occurrences");
      // Historical v2's explicit limit is intentionally unchanged.
      for (const { entry, result } of [known, unknown]) {
        const old = await diagnoseFoodMaterialUnquantifiedIncrements({
          rawText: entry.text, sourceRef: "c1b:" + entry.id, modality, lexiconRevision: ref.lexiconRevision,
          ownerUserId: null, locale: "pt-BR", now: new Date("2026-11-25T00:00:00Z"),
        }, { load: async () => [] });
        if (old.ok || old.reason !== "unproven-material") throw Error("historic-profile-boundary");
        if (entry.id === known.entry.id) {
          expect(old.observations).toEqual(result.observations);
          expect(old.affected).toEqual(result.affected.map(({ pendingObservation: _child, ...held }) => held));
        } else {
          expect(old).toEqual({ ...result, diagnosticProfile: "r3-pending-increment-v2" });
        }
      }

      // Source-authored atomic inventory; the destination context is required
      // but unmeasured, and the expected owner set is independent of observed IDs.
      function reference(entry: Input, explicit: boolean) {
        const atoms: {id:string;role:string;literal:string;sourceRef:string;span:{start:number;end:number}}[]=[];
        let offset=0;
        const add=(id:string,role:string,literal:string)=>{
          const span={start:offset,end:offset+literal.length};offset=span.end;
          atoms.push({id,role,literal,sourceRef:"c1b:"+entry.id,span});return span;
        };
        const sep=(id:string,literal=" ")=>add(id,"separator",literal);
        const facts:Record<string,unknown>[]=[];
        const amount=(id:string,kind:string,target:string,value:number,measure:{start:number;end:number},scope:{start:number;end:number},
          serving:{start:number;end:number}|null)=>({id,kind:"quantity",scope,target:{kind,id:target},status:"exact",
            alternatives:[],numeral:id+"n",unit:id+"u",portion:null,measure,serving,value,unitCode:"g",reason:null});
        const owner=(id:string,value:number,name:string,nameKey:string)=>{
          const start=offset;
          add(id+"qn","numeral",String(value));sep(id+"s1");add(id+"qu","unit","g");
          const measure={start,end:offset};sep(id+"s2");add(id+"de","connector","de");
          const serving={start,end:offset};sep(id+"s3");add(id+"name","name",name);
          const scope={start,end:offset};
          facts.push({id,kind:"owner",scope,name:id+"name",nameKey},amount(id+"q","owner",id,value,measure,scope,serving),
            {id:id+"connector",kind:"connector",scope,atom:id+"de",relation:id+"q"});
        };
        owner("corn",2,"milho","milho");sep("break1","; ");
        owner("pumpkin",3,"abóbora","abobora");sep("break2","; ");
        const start=offset;
        add("op","increment","mais");sep("is1");const measureStart=offset;
        add("incqn","numeral","1");sep("is2");add("incqu","unit","g");
        const measure={start:measureStart,end:offset};
        if(explicit){sep("is3");const span=add("dest","context","para milho ou para abóbora");
          facts.push({id:"destination",kind:"context",scope:span,atom:"dest",status:"unknown",reason:"mention-anchors-not-on-wire"});}
        const scope={start,end:offset};
        facts.push({id:"inc",kind:"increment",scope,operator:"op",operand:null,binding:explicit?
          {status:"unresolved",reason:"owner_ambiguous",alternatives:[{owner:"corn",target:null},{owner:"pumpkin",target:null}]}:
          {status:"unresolved",reason:"owner_unknown",alternatives:[]}},amount("incq","increment","inc",1,measure,scope,null));
        sep("break3","; ");owner("oat",4,"aveia","aveia");
        expect(atoms.map(a=>a.literal).join("")).toBe(entry.text);
        return {id:entry.id,atoms,facts};
      }
      const entries=[known.entry,unknown.entry];
      const labels=entries.map((entry,i)=>reference(entry,i===0));
      const pair={id:"4".repeat(32),left:entries[0].id,right:entries[1].id,relation:"change",
        aligned:labels[0].facts.map(f=>[f.id,labels[1].facts.some(other=>other.id===f.id)?f.id:null]),
        changed:labels[0].facts.flatMap((f,i)=>f.id==="inc"||f.id==="destination"?[i]:[])};
      const labelBytes=json({nonce:"3".repeat(64),rows:labels,pairs:[pair]});
      const lexicalAtUtc="2026-11-25T00:00:00.000Z";
      const outputRows=[{id:known.entry.id,result:known.result},{id:unknown.entry.id,result:unknown.result}];
      const packet=(rows:unknown[]=outputRows,profileId:string=genericReferenceProfileV3,referenceBytes=labelBytes)=>{
        const sealed=seal(entries,rows,[],{profile:"r3-material-proof-v2"},[]);
        const manifest=json({...JSON.parse(sealed.manifest.toString()),profile:profileId,lexicalAtUtc,labelsSha256:digest(referenceBytes)});
        const receipt=json({...JSON.parse(sealed.receipt.toString()),profile:profileId,lexicalAtUtc,manifestSha256:digest(manifest)});
        return {...sealed,manifest,receipt,labels:referenceBytes,pinnedManifestSha256:digest(manifest),pinnedReceiptSha256:digest(receipt),
          expectedLexicalAtUtc:lexicalAtUtc,readLabels:vi.fn(()=>referenceBytes)};
      };
      const sealed=packet();
      expect(preflightGenericReferenceV3(sealed)).toMatchObject({profile:genericReferenceProfileV3,caseCount:2});
      expect(prepareGenericReferenceInputsV3(sealed).inputs).toEqual(entries.map(e=>({
        id:e.id,rawText:e.text,modality:e.modality,sourceRef:"c1b:"+e.id,
      })));
      const report=compareGenericReferenceV3(sealed);
      const fact=(r:typeof report,id:string,factId:string)=>r.privateTrace.cases.find(c=>c.caseId===id)!.facts.find(f=>f.factId===factId)!;
      expect(fact(report,known.entry.id,"inc")).toMatchObject({status:"PROVED_PENDING",reason:"exact-owner-alternatives"});
      expect(fact(report,known.entry.id,"incq").status).toBe("PROVED_PENDING");
      expect(fact(report,unknown.entry.id,"inc")).toMatchObject({status:"PROVED_PENDING",reason:"exact-owner-unknown"});
      expect(fact(report,known.entry.id,"destination").status).toBe("UNSUPPORTED");
      expect(report).toMatchObject({completeCases:0,operationalEffects:"NOT_MEASURED",foodCompleteConditional:2,integralEvidenceCompleteConditional:0});
      expect(report.privateTrace.scope).toBe("custody-only");
      const aggregate=summarizeGenericReferenceV3(report),publicBytes=JSON.stringify(aggregate);
      expect(aggregate).toMatchObject({totals:report.totals,strata:report.strata,reasons:report.reasons,extra:report.extra,pairStatuses:{NOT_MEASURED:1}});
      expect(aggregate).not.toHaveProperty("privateTrace");expect(aggregate).not.toHaveProperty("pairResults");
      for(const withheld of [known.entry.id,unknown.entry.id,pair.id,known.pending.observationId,
        known.pending.evidence[0].evidenceId,known.entry.text,"abóbora","observationId","evidenceId","sourceRef","span"])
        expect(publicBytes).not.toContain(withheld);
      function reconciled(r:typeof report){
        const totals={PROVED:0,PROVED_PENDING:0,MISSING:0,MISMATCH:0,UNSUPPORTED:0};
        const strata:Record<string,typeof totals>={},reasons:Record<string,number>={};
        let extras=0;
        for(const row of r.privateTrace.cases){
          const authored=labels.find(l=>l.id===row.caseId)!;
          expect(row.facts.map(f=>f.factId)).toEqual(authored.facts.map(f=>f.id));
          expect(new Set(row.occurrences.map(o=>o.ordinal)).size).toBe(row.occurrences.length);
          extras+=row.occurrences.filter(o=>o.disposition==="extra").length;
          for(const f of row.facts){
            totals[f.status]++;
            const cell=row.split+"/"+row.modality+"/"+f.kind;
            (strata[cell]??={PROVED:0,PROVED_PENDING:0,MISSING:0,MISMATCH:0,UNSUPPORTED:0})[f.status]++;
            const why=f.kind+"/"+f.status+"/"+f.reason;reasons[why]=(reasons[why]??0)+1;
            for(const ordinal of f.consideredOrdinals)expect(row.occurrences[ordinal]).toBeDefined();
            if(f.status==="PROVED"||f.status==="PROVED_PENDING"){
              expect(f.provedOccurrenceOrdinal).not.toBeNull();
              const observed=row.occurrences[f.provedOccurrenceOrdinal!];
              expect(f.provedEvidenceIds.length).toBeGreaterThan(0);
              expect(f.provedEvidenceIds.every(id=>observed.evidence.some(e=>e.evidenceId===id))).toBe(true);
            }else{expect(f.provedOccurrenceOrdinal).toBeNull();expect(f.provedEvidenceIds).toEqual([]);}
          }
        }
        expect(totals).toEqual(r.totals);expect(strata).toEqual(r.strata);expect(reasons).toEqual(r.reasons);
        expect(extras).toBe(r.extra);expect(Object.values(totals).reduce((a,b)=>a+b,0)).toBe(r.expected);
        expect(r.privateTrace.pairs.map(({left:_left,right:_right,...pair})=>pair)).toEqual(r.pairResults);
      }
      reconciled(report);
      expect(report.pairResults).toEqual([{id:pair.id,relation:"change",status:"NOT_MEASURED",scope:"wire-projection-only"}]);
      expect(compareGenericReferenceV3(packet())).toEqual(report);
      const mutant=structuredClone(outputRows);
      mutant[0].result.affected[0].pendingObservation=wrong;
      const wrongReport=compareGenericReferenceV3(packet(mutant));
      expect(fact(wrongReport,known.entry.id,"inc").status).toBe("MISMATCH");
      expect(fact(wrongReport,known.entry.id,"incq").status).toBe("MISMATCH");
      reconciled(wrongReport);
      // The restricted producer dialect cannot prove a destination that is
      // observed only later, even with an otherwise canonical forged wire.
      const laterLabels=JSON.parse(labelBytes.toString());
      laterLabels.rows[0].facts.find((f:{id:string})=>f.id==="inc").binding.alternatives=
        [{owner:"corn",target:null},{owner:"oat",target:null}];
      const later=compareGenericReferenceV3(packet(mutant,genericReferenceProfileV3,json(laterLabels)));
      expect(fact(later,known.entry.id,"inc").status).toBe("UNSUPPORTED");
      expect(fact(later,known.entry.id,"incq").status).toBe("UNSUPPORTED");
      expect(later.expected).toBe(report.expected);
      const wrongAmount=structuredClone(outputRows);
      const wrongAmountChild=wrongAmount[0].result.affected[0].pendingObservation!;
      const wrongAmountClaim=wrongAmountChild.materialClaims[0];
      if(wrongAmountClaim.kind!=="increment"||!wrongAmountClaim.unresolvedAmount)throw Error("amount-control");
      wrongAmountClaim.unresolvedAmount.value=9;
      wrongAmountChild.evidence.find(e=>e.evidenceId===wrongAmountClaim.unresolvedAmount?.evidenceId)!.value=9;
      expect(fact(compareGenericReferenceV3(packet(wrongAmount)),known.entry.id,"inc").status).toBe("MISMATCH");
      const wrongOwner=structuredClone(outputRows);
      const corn=wrongOwner[0].result.observations.find(o=>o.observationId===known.observed[0].observationId)!;
      corn.quantityHints.value=9;
      corn.evidence.find(e=>e.field==="quantity.value")!.value=9;
      const wrongOwnerReport=compareGenericReferenceV3(packet(wrongOwner));
      expect(fact(wrongOwnerReport,known.entry.id,"corn").status).toBe("MISMATCH");
      expect(fact(wrongOwnerReport,known.entry.id,"inc").status).toBe("MISMATCH");
      const unsupportedLabels=JSON.parse(labelBytes.toString());
      unsupportedLabels.rows[0].facts.find((f:{id:string})=>f.id==="inc").binding.alternatives[0].target="cornq";
      const unsupported=compareGenericReferenceV3(packet(outputRows,genericReferenceProfileV3,json(unsupportedLabels)));
      expect(fact(unsupported,known.entry.id,"inc").status).toBe("UNSUPPORTED");
      expect(fact(unsupported,known.entry.id,"incq").status).toBe("UNSUPPORTED");
      const missing=structuredClone(outputRows);
      delete missing[0].result.affected[0].pendingObservation;
      const missingReport=compareGenericReferenceV3(packet(missing));
      expect(fact(missingReport,known.entry.id,"inc").status).toBe("MISSING");
      expect(missingReport.privateTrace.cases[0].occurrences.find(o=>o.observationId===known.pending.observationId))
        .toMatchObject({typed:false,pending:true,disposition:"matched"});
      reconciled(missingReport);
      const duplicate=structuredClone(outputRows);
      duplicate[0].result.affected.push({observationId:"public-duplicate-affected",surfaceSpan:known.pending.surfaceSpan});
      const duplicateReport=compareGenericReferenceV3(packet(duplicate));
      expect(fact(duplicateReport,known.entry.id,"inc").status).toBe("MISMATCH");
      expect(duplicateReport.privateTrace.cases[0].occurrences.filter(o=>o.disposition==="duplicate-or-reused")).toHaveLength(2);
      reconciled(duplicateReport);
      const extra=structuredClone(outputRows);
      extra[0].result.affected.push({observationId:"public-extra-affected",surfaceSpan:known.observed[2].surfaceSpan});
      const extraReport=compareGenericReferenceV3(packet(extra));
      expect(extraReport.extra).toBe(1);
      expect(extraReport.privateTrace.cases[0].occurrences.find(o=>o.observationId==="public-extra-affected")?.disposition).toBe("extra");
      reconciled(extraReport);
      const oldProfilePacket=packet(outputRows,genericReferenceProfileV2);
      expect(()=>compareGenericReferenceV2(oldProfilePacket)).toThrow("outputs-shape");
      expect(oldProfilePacket.readLabels).not.toHaveBeenCalled();
      const newProfilePacket=packet();
      expect(()=>compareGenericReferenceV2(newProfilePacket)).toThrow("manifest-shape");
      expect(newProfilePacket.readLabels).not.toHaveBeenCalled();
      const oldWirePacket=packet(outputRows.map(row=>({...row,result:{...row.result,diagnosticProfile:"r3-pending-increment-v2"}})));
      expect(()=>compareGenericReferenceV3(oldWirePacket)).toThrow("outputs-shape");
      expect(oldWirePacket.readLabels).not.toHaveBeenCalled();

      // Preserve withheld alternatives rather than a partial, guessed binding.
      for (const [prefix,clause,lexicalEntries] of [
        ["2 g de milho; 3 g de abóbora","mais 1 g para milho ou para manga",[]],
        ["2 g de milho; 3 g de abóbora","mais 1 g para milho ou para milho",[]],
        ["2 g de milho; 3 g de milho; 3 g de abóbora","mais 1 g para milho ou para abóbora",[]],
        ["2 g de milho; 3 g de abóbora","mais 1 g para milho ou para abóbora sem aveia",[]],
        ["2 g de milho; 3 g de abóbora","“mais 1 g para milho ou para abóbora”",[]],
        ["2 g de milho; 3 g de abóbora","mais 1 g para milho ou para abóbora",
          [lex("para milho",30,{kind:"protected_token",targetType:"none",targetRef:null})]],
      ] as [string,string,GovernedLexiconEntry[]][]) {
        const rawText=prefix+"; "+clause+"; 4 g de aveia";
        const rejected=await diagnoseFoodMaterialOwnerAlternatives({
          rawText,sourceRef:"public:invalid-owner-alternative:"+modality,modality,
          lexiconRevision:ref.lexiconRevision,ownerUserId:null,locale:"pt-BR",now:new Date(lexicalAtUtc),
        },{load:async()=>lexicalEntries});
        expect(rejected.ok).toBe(false);
        if("affected" in rejected)expect(rejected.affected.every(a=>!a.pendingObservation)).toBe(true);
      }
    },
  );
});

it("generic v3 cannot award either of two increments that reuse one affected occurrence",async()=>{
  // Independent wording has two increments; the negative wire intentionally
  // combines them into one canonical affected extent with only the first proof.
  const text="mais 1 g e mais 2 g",entry=input(1,text);
  const sourceRef="c1b:"+entry.id,scope={start:0,end:text.length};
  const prior=await diagnoseFoodMaterialOwnerAlternatives({
    rawText:"mais 1 g",sourceRef,modality:entry.modality,lexiconRevision:ref.lexiconRevision,
    ownerUserId:null,locale:"pt-BR",now:new Date("2026-11-25T00:00:00Z"),
  },{load:async()=>[]});
  if(prior.ok||prior.reason!=="unproven-material"||!prior.affected[0].pendingObservation)
    throw Error("public adversarial donor absent");
  const result=structuredClone(prior),affected=result.affected[0],child=affected.pendingObservation!;
  child.rawInput=text;child.surfaceSpan.span=scope;affected.surfaceSpan.span=scope;
  expect(parseFoodMaterialObservationBatch([child]).ok).toBe(true);
  let offset=0;
  const atoms=[
    ["op1","increment","mais"],["s1","separator"," "],["n1","numeral","1"],
    ["s2","separator"," "],["u1","unit","g"],["s3","separator"," "],
    ["e","connector","e"],["s4","separator"," "],
    ["op2","increment","mais"],["s5","separator"," "],["n2","numeral","2"],
    ["s6","separator"," "],["u2","unit","g"],
  ].map(([id,role,literal])=>{
    const span={start:offset,end:offset+literal.length};offset=span.end;
    return {id,role,literal,span,sourceRef};
  });
  const binding={status:"unresolved",reason:"owner_unknown",alternatives:[]};
  const facts=[
    {id:"inc1",kind:"increment",scope,operator:"op1",operand:null,binding},
    {id:"inc2",kind:"increment",scope,operator:"op2",operand:null,binding},
    ...[1,2].map(value=>({id:"q"+value,kind:"quantity",scope,target:{kind:"increment",id:"inc"+value},
      status:"exact",alternatives:[],numeral:"n"+value,unit:"u"+value,portion:null,
      measure:at(text,value+" g"),serving:null,value,unitCode:"g",reason:null})),
    {id:"coordination",kind:"connector",scope,atom:"e",relation:"inc2"},
  ];
  const labelBytes=json({nonce:"5".repeat(64),rows:[{id:entry.id,atoms,facts}],pairs:[]});
  const sealed=seal([entry],[{id:entry.id,result}],[],{profile:"r3-material-proof-v2"},[]);
  const lexicalAtUtc="2026-11-25T00:00:00.000Z";
  const manifest=json({...JSON.parse(sealed.manifest.toString()),profile:genericReferenceProfileV3,lexicalAtUtc,labelsSha256:digest(labelBytes)});
  const receipt=json({...JSON.parse(sealed.receipt.toString()),profile:genericReferenceProfileV3,lexicalAtUtc,manifestSha256:digest(manifest)});
  const packet={...sealed,manifest,receipt,labels:labelBytes,pinnedManifestSha256:digest(manifest),
    pinnedReceiptSha256:digest(receipt),expectedLexicalAtUtc:lexicalAtUtc,readLabels:vi.fn(()=>labelBytes)};
  expect(preflightGenericReferenceV3(packet)).toMatchObject({caseCount:1});
  const report=compareGenericReferenceV3(packet);
  expect(report.totals).toEqual({PROVED:0,PROVED_PENDING:0,MISSING:0,MISMATCH:4,UNSUPPORTED:1});
  expect(report.expected).toBe(5);expect(report.extra).toBe(0);
  const [trace]=report.privateTrace.cases;
  expect(trace.occurrences).toEqual([expect.objectContaining({
    ordinal:0,observationId:affected.observationId,disposition:"duplicate-or-reused",typed:true,pending:true,
  })]);
  for(const fact of trace.facts.filter(f=>f.factId!=="coordination")){
    expect(fact).toMatchObject({status:"MISMATCH",reason:"duplicate-or-reused-occurrence",
      consideredOrdinals:[0],provedOccurrenceOrdinal:null,provedEvidenceIds:[]});
  }
  expect(trace.facts.find(f=>f.factId==="coordination")).toMatchObject({status:"UNSUPPORTED",provedOccurrenceOrdinal:null,provedEvidenceIds:[]});
});

it("generic v3 private trace distinguishes a same-anchor catalog echo from literal owner proof",async()=>{
  const entry=input(1,"bolo"),sourceRef="c1b:"+entry.id,scope={start:0,end:entry.text.length};
  const lexicalEntries=[lex("bolo",1)];
  const result=await diagnoseFoodMaterialOwnerAlternatives({
    rawText:entry.text,sourceRef,modality:entry.modality,lexiconRevision:ref.lexiconRevision,
    ownerUserId:null,locale:"pt-BR",now:new Date("2026-11-25T00:00:00Z"),
  },{load:async()=>lexicalEntries});
  if(!result.ok)throw Error("public S2 nominal control");
  const [owner]=result.observations;
  const literal=owner.evidence.find(e=>e.field==="identity.foodName"&&e.origin==="text");
  const echo=owner.evidence.find(e=>e.field==="identity.foodName"&&e.origin==="catalog");
  expect(literal?.anchor.span).toEqual(scope);expect(echo?.anchor.span).toEqual(scope);
  const labelBytes=json({nonce:"6".repeat(64),rows:[{id:entry.id,
    atoms:[{id:"name",role:"name",literal:"bolo",span:scope,sourceRef}],
    facts:[{id:"owner",kind:"owner",scope,name:"name",nameKey:"bolo"}]}],pairs:[]});
  const sealed=seal([entry],[{id:entry.id,result}],[],{profile:"r3-material-proof-v2"},lexicalEntries);
  const lexicalAtUtc="2026-11-25T00:00:00.000Z";
  const manifest=json({...JSON.parse(sealed.manifest.toString()),profile:genericReferenceProfileV3,lexicalAtUtc,labelsSha256:digest(labelBytes)});
  const receipt=json({...JSON.parse(sealed.receipt.toString()),profile:genericReferenceProfileV3,lexicalAtUtc,manifestSha256:digest(manifest)});
  const report=compareGenericReferenceV3({...sealed,manifest,receipt,labels:labelBytes,pinnedManifestSha256:digest(manifest),
    pinnedReceiptSha256:digest(receipt),expectedLexicalAtUtc:lexicalAtUtc,readLabels:vi.fn(()=>labelBytes)});
  const [trace]=report.privateTrace.cases;
  expect(trace.facts[0]).toMatchObject({status:"PROVED",consideredOrdinals:[0],provedOccurrenceOrdinal:0,provedEvidenceIds:[literal!.evidenceId]});
  expect(trace.occurrences[0].evidence).toEqual(expect.arrayContaining([
    expect.objectContaining({evidenceId:literal!.evidenceId,origin:"text",anchor:literal!.anchor}),
    expect.objectContaining({evidenceId:echo!.evidenceId,origin:"catalog",anchor:echo!.anchor}),
  ]));
  expect(trace.facts[0].provedEvidenceIds).not.toContain(echo!.evidenceId);
});
