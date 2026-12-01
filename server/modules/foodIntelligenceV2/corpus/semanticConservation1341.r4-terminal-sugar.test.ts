import { describe, expect, it } from "vitest";
import { diagnoseFoodMaterialClarificationEvidence, diagnoseFoodMaterialPendingIncrements, type GovernedLexiconEntry } from "../linguisticComprehension";
import { splitFoodSurface, type MaterialSegmentSyntax } from "../linguisticSurface";

const now = new Date("2026-12-01T00:00:00Z");
const nominalEntry = (extra: Partial<GovernedLexiconEntry> = {}): GovernedLexiconEntry => ({
  id: 8, term: "açúcar", normalizedTerm: "açúcar", kind: "alias_surface", targetType: "food_variant",
  targetRef: "synthetic-variant", locale: "pt-BR", current: true, scope: "global", userId: null, source: "imported",
  status: "verified", confidence: 1, requiresClarification: false, validFrom: null, validTo: null, ...extra,
});

const withEligibleAlias = { load: async () => [nominalEntry()] };
const withoutEligibleAlias = { load: async () => [] };

const cases = [
  { id: "dotted-without-proof", ingredient: "açúcar.", noProof: true, expectMeasure: false },
  { id: "bare", ingredient: "açúcar", expectMeasure: true },
  { id: "dotted", ingredient: "açúcar.", expectMeasure: true },
  { id: "uppercase", ingredient: "AÇÚCAR.", expectMeasure: true },
  { id: "accent-decomposed", ingredient: "açúcar.", expectMeasure: true },
  { id: "protected", ingredient: "açúcar.", protected: ["AÇÚCAR."], expectMeasure: false },
  { id: "protected-long", ingredient: "açúcar.", protected: ["g de açúCAR."], expectMeasure: false },
  { id: "no-unlisted", ingredient: "arroz.", expectMeasure: false },
  { id: "no-approximation", ingredient: "aprox.", expectMeasure: false },
  { id: "no-ellipsis", ingredient: "açúcar...", expectMeasure: false },
  { id: "already-supported", ingredient: "cacau.", expectMeasure: true },
  { id: "decimal", ingredient: "açúcar.", amount: "2.5", expectMeasure: true },
];
describe("R4 terminal grammar with optional nominal proof", () => {
  it.each(cases)("$id", ({ ingredient, amount, protected: terms, noProof, expectMeasure }) => {
    const source = "Café com " + (amount ?? "2") + " g de " + ingredient;
    const r4: MaterialSegmentSyntax[] = [], r3: MaterialSegmentSyntax[] = [];
    const proveTerminalNominal = (literal: string) => !noProof &&
      literal.normalize("NFC").toLocaleLowerCase("pt-BR") === "açúcar";
    expect(splitFoodSurface(source, [], terms ?? [], r4, {
      allowUnquantified: true, retainWrittenMeasure: true, proveTerminalNominal,
    })).toEqual(
      splitFoodSurface(source, [], terms ?? [], r3, { allowUnquantified: true }));
    const fact = r4[0]?.measure;
    expect(Boolean(fact)).toBe(expectMeasure);
    if (fact) {
      const literal = ingredient.endsWith(".") ? ingredient.slice(0, -1) : ingredient;
      expect(fact.ingredient.text).toBe(literal);
      expect(source.slice(fact.ingredient.start, fact.ingredient.end)).toBe(literal);
      expect(source.slice(fact.measureSpan.start, fact.measureSpan.end)).toBe((amount ?? "2") + " g");
      expect(fact.value).toBe(Number(amount ?? 2));
      expect(fact.unit).toBe("g");
    }
    if (ingredient.endsWith(".")) expect(r3[0]?.measure).toBeNull();
  });
});
describe.each(["text", "audio_transcript"] as const)("R4 governed terminal checks %s", modality => {
  it("restores only terminal sugar, with the separate middle scope still affected", async () => {
    const rawText = "mingau com 3 g de cacau; pudim com mais um pouco; Café com 2 g de açúcar.";
    const args = { rawText, modality, sourceRef: "synthetic:terminal:" + modality, ownerUserId: null, locale: "pt-BR", lexiconRevision: "synthetic", now: new Date("2026-12-01T00:00:00Z") };
    const [r4, r3, r3WithoutAlias, r4WithoutAlias] = await Promise.all([
      diagnoseFoodMaterialClarificationEvidence(args, withEligibleAlias),
      diagnoseFoodMaterialPendingIncrements(args, withEligibleAlias),
      diagnoseFoodMaterialPendingIncrements(args, withoutEligibleAlias),
      diagnoseFoodMaterialClarificationEvidence(args, withoutEligibleAlias),
    ]);
    expect(r3).toEqual(r3WithoutAlias);
    if (r4WithoutAlias.ok || r4WithoutAlias.reason !== "unproven-material") {
      throw Error("unproven terminal literal must remain uncertain");
    }
    expect(r4WithoutAlias.observations.map(item => item.identityHints.foodName)).toEqual(["mingau"]);
    expect(r4WithoutAlias.affected).toHaveLength(2);
    if (r4.ok || r4.reason !== "unproven-material") throw Error("expected partial outcome");
    expect(r4.observations.map(o => o.identityHints.foodName)).toEqual(["mingau","cafe"]);
    expect(r4.affected).toHaveLength(1);
    if (r3.ok || r3.reason !== "unproven-material") throw Error("R3 must still abstain");
    expect(r3.observations.map(o => o.identityHints.foodName)).toEqual(["mingau"]);
    expect(r3.affected).toHaveLength(2);
    expect(r4.affected.every(x => !x.pendingObservation && !x.writtenMeasureForClarification)).toBe(true);
    {
      const sugar = r4.observations[1];
      const claim = sugar.materialClaims[0];
      if (claim.kind !== "ingredient" || !claim.amount) throw Error("missing exact sugar measure");
      expect(claim.binding).toEqual({status:"bound",ownerObservationId:sugar.observationId});
      expect(claim.ingredient.name).toBe("açúcar");
      expect(claim.amount).toMatchObject({value:2,unit:"g"});
      const span = sugar.evidence.find(x=>x.evidenceId===claim.ingredient.evidenceId)?.anchor.span;
      expect(rawText.slice(span?.start,span?.end)).toBe("açúcar");
    }
  });
  it("does not expand the comma-written clarification inventory", async () => {
    const rawText = "Café com 2 g de cacau, 25 g de açúcar; 150 g de arroz";
    const result = await diagnoseFoodMaterialClarificationEvidence({
      rawText, modality, sourceRef: "synthetic:comma:" + modality, ownerUserId: null, locale: "pt-BR",
      lexiconRevision: "synthetic", now: new Date("2026-12-01T00:00:00Z"),
    }, withEligibleAlias);
    if (result.ok || result.reason !== "unproven-material") throw Error("must remain pending");
    expect(result.affected.every(x => !x.writtenMeasureForClarification)).toBe(true);
  });
});

const coffee = { clause: "Café com 2 g de açúcar", owner: "cafe", ingredient: "açúcar", amount: 2 };
const porridge = { clause: "mingau com 3 g de cacau", owner: "mingau", ingredient: "cacau", amount: 3 };
const middle = [
  ["written", "100 ml de leite com mais um pouco"],
  ["unknown", "pudim com mais um pouco de açúcar"],
  ["number", "pudim com 1.000 g de açúcar"],
] as const;
const forms = [
  ["hard", "; ", "; "], ["first-dot", ". ", "; "],
  ["second-dot", "; ", ". "], ["both-dots", ". ", ". "],
] as const;
const factorial = middle.flatMap(([family, central]) =>
  forms.flatMap(([form, a, b]) => [false, true].map(reverse =>
    ({ id: family + ":" + form + ":" + Number(reverse), form, a, b, central, reverse }))));

describe.each(["text", "audio_transcript"] as const)("R4 terminal correction remains distinct from medial cuts: %s", modality => {
  it.each(factorial)("$id", async ({ id, form, a, b, central, reverse }) => {
    const [left, right] = reverse ? [porridge, coffee] : [coffee, porridge];
    const rawText = left.clause + a + central + b + right.clause + ".";
    const sourceRef = "synthetic:terminal-scope:" + modality + ":" + id;
    const result = await diagnoseFoodMaterialClarificationEvidence({
      rawText, modality, sourceRef, ownerUserId: null, locale: "pt-BR", lexiconRevision: "synthetic-fixed",
      now: new Date("2026-12-01T00:00:00Z"),
    }, withEligibleAlias);
    if (result.ok || result.reason !== "unproven-material") throw Error("ambiguous middle must remain pending");
    const keep = form === "hard" ? [left, right] : form === "first-dot" ? [right] : form === "second-dot" ? [left] : [];
    expect(result.observations.map(o => o.identityHints.foodName)).toEqual(keep.map(o => o.owner));
    expect(result.affected).toHaveLength(1);
    const expectedAffected = form === "hard" ? central : form === "first-dot" ? left.clause + a + central
      : form === "second-dot" ? central + b + right.clause + "." : rawText;
    const affected = result.affected[0], span = affected.surfaceSpan.span;
    expect(span).toBeDefined();
    expect(rawText.slice(span!.start, span!.end)).toBe(expectedAffected);
    expect(affected.pendingObservation).toBeUndefined();
    expect(affected.writtenMeasureForClarification).toBeUndefined();
    for (const [i, row] of result.observations.entries()) {
      expect(row.materialClaims).toHaveLength(1);
      const claim = row.materialClaims[0], fact = keep[i];
      if (claim.kind !== "ingredient" || !claim.amount) throw Error("expected ingredient amount");
      expect(claim.binding).toEqual({status:"bound", ownerObservationId:row.observationId});
      expect(claim.ingredient.name).toBe(fact.ingredient);
      expect(claim.amount).toMatchObject({value:fact.amount, unit:"g"});
      const start = rawText.indexOf(fact.clause);
      for (const [evidenceId, literal] of [[claim.ingredient.evidenceId, fact.ingredient], [claim.amount.evidenceId, fact.amount + " g"]]) {
        const exact = rawText.indexOf(literal,start);
        expect(row.evidence.find(e => e.evidenceId === evidenceId)?.anchor.span).toEqual({start:exact, end:exact + literal.length});
      }
    }
  });

  it.each(["açúcar.", "g de açúcar."])("honors a verified optional protected literal through the R4 loader: %s", async term => {
    const entry: GovernedLexiconEntry = { id: 915, term, normalizedTerm: term, kind: "protected_token",
      targetType: "none", targetRef: null, locale: "pt-BR", scope: "global", userId: null, source: "imported", status: "verified",
      confidence: 1, requiresClarification: false, current: true, validFrom: null, validTo: null };
    let calls = 0;
    const result = await diagnoseFoodMaterialClarificationEvidence({
      rawText: "Café com 2 g de açúcar.", modality, sourceRef: "synthetic:protected:" + modality,
      ownerUserId: null, locale: "pt-BR", lexiconRevision: "synthetic-protected", now: new Date("2026-12-01T00:00:00Z"),
    }, { load: async () => { calls++; return [nominalEntry(), entry]; } });
    expect(calls).toBe(1);
    if (result.ok || result.reason !== "unproven-material") throw Error("protected form must remain uncertain");
    expect(result.observations).toEqual([]);
    expect(result.affected).toHaveLength(1);
    expect(result.affected[0].writtenMeasureForClarification).toBeUndefined();
  });
});

const protect = nominalEntry({id: 29, term:"g de açúcar.", normalizedTerm:"g de açúcar.", kind:"protected_token", targetType:"none", targetRef:null});
const scenarios: {id:string; entries:GovernedLexiconEntry[]; prove:boolean}[] = [
  {id:"empty",entries:[],prove:false},
  {id:"verified",entries:[nominalEntry()],prove:true},
  {id:"same-owner-current",entries:[nominalEntry({scope:"user",userId:17,source:"user_confirmed",status:"active"})],prove:true},
  {id:"another-owner",entries:[nominalEntry({scope:"user",userId:18,source:"user_confirmed",status:"active"})],prove:false},
  {id:"deleted",entries:[nominalEntry({status:"revoked"})],prove:false},
  {id:"expired",entries:[nominalEntry({validTo:now})],prove:false},
  {id:"says-clarify",entries:[nominalEntry({requiresClarification:true})],prove:false},
  {id:"competing",entries:[nominalEntry(),nominalEntry({id:19,targetRef:"different-synthetic-variant"})],prove:false},
  {id:"protected-suffix",entries:[nominalEntry(),protect],prove:false},
  {id:"only-unit",entries:[nominalEntry({kind:"unit_term",targetType:"canonical_term",targetRef:"g"})],prove:false},
];
describe.each(["text","audio_transcript"] as const)("Governed terminal evidence remains opt-in %s",modality=>{
  it.each(scenarios)("$id",async ({id,entries,prove})=>{
    const rawText = "mingau com 3 g de cacau; pudim com mais um pouco; Café com 2 g de açúcar.";
    const request = {rawText,modality,sourceRef:"synthetic:governance:"+modality+":"+id,ownerUserId:17,
      locale:"pt-BR",lexiconRevision:"lab-synthetic-pinned",now};
    const lexicon = {load:async () => entries};
    const r4 = await diagnoseFoodMaterialClarificationEvidence(request,lexicon);
    const r3 = await diagnoseFoodMaterialPendingIncrements(request,lexicon);
    if (r4.ok || r4.reason !== "unproven-material" || r3.ok || r3.reason !== "unproven-material") throw Error("must preserve pending segment");
    expect(r3.observations.map(row=>row.identityHints.foodName)).toEqual(["mingau"]);
    const restored = prove;
    expect(r4.observations.map(row=>row.identityHints.foodName)).toEqual(restored ? ["mingau","cafe"] : ["mingau"]);
    expect(r4.affected).toHaveLength(restored ? 1 : 2);
    expect(r4.affected.every(row=>!row.pendingObservation && !row.writtenMeasureForClarification)).toBe(true);
    if (restored) {
      const row = r4.observations[1], c = row.materialClaims[0];
      if (c.kind !== "ingredient" || !c.amount) throw Error("missing exact ingredient");
      expect(c.binding).toEqual({status:"bound",ownerObservationId:row.observationId});
      expect(c.ingredient.name).toBe("açúcar");
      expect(c.amount).toMatchObject({value:2,unit:"g"});
      const span=row.evidence.find(e=>e.evidenceId===c.ingredient.evidenceId)?.anchor.span;
      expect(rawText.slice(span?.start,span?.end)).toBe("açúcar");
    }
  });

});
