/** Canonical locale pt-BR surface grammar for Food Intelligence V2 (#1304).
 * Syntax, units, numerals and source spans only: no catalog, identity or macros.
 * Maintained separately from orchestration to keep one auditable owner per layer.
 */
import { FOOD_CONTRACT_LIMITS } from "./contracts";

export type Span = { start: number; end: number };
export type Segment = Span & { text: string };
/** Pre-authorized S2 aliases only; a null unit denotes conflicting meanings. */
export type GovernedUnitAlias = {
  term: string;
  unit: string | null;
  entryId: number | null;
  confidence: number | null;
  candidates: readonly {
    entryId: number; unit: string; confidence: number | null; requiresClarification: boolean;
  }[];
};

const unitMap: Readonly<Record<string, string>> = {
  g: "g", gr: "g", grama: "g", gramas: "g",
  kg: "kg", quilo: "kg", quilos: "kg",
  ml: "ml", mililitro: "ml", mililitros: "ml",
  l: "l", litro: "l", litros: "l",
  un: "un", unidade: "un", unidades: "un",
  fatia: "fatia", fatias: "fatia",
  colher: "colher", colheres: "colher",
  xicara: "xícara", xicaras: "xícara",
  copo: "copo", copos: "copo",
  porcao: "porção", porcoes: "porção",
};
const writtenNumbers: Readonly<Record<string, number>> = {
  um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4,
  cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10,
  onze: 11, doze: 12, treze: 13, catorze: 14, quatorze: 14,
  quinze: 15, dezesseis: 16, dezasseis: 16, dezessete: 17,
  dezoito: 18, dezenove: 19,
  vinte: 20, trinta: 30, quarenta: 40, cinquenta: 50,
  sessenta: 60, setenta: 70, oitenta: 80, noventa: 90,
  cem: 100, cento: 100, duzentos: 200, duzentas: 200,
  trezentos: 300, trezentas: 300, quatrocentos: 400, quatrocentas: 400,
  quinhentos: 500, quinhentas: 500, seiscentos: 600, seiscentas: 600,
  setecentos: 700, setecentas: 700, oitocentos: 800, oitocentas: 800,
  novecentos: 900, novecentas: 900,
  meio: 0.5, meia: 0.5,
};
const onesPattern = "um|uma|dois|duas|tr[eê]s|quatro|cinco|seis|sete|oito|nove";
const tensPattern = "vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa";
const teensPattern = "onze|doze|treze|catorze|quatorze|quinze|dezesseis|dezasseis|dezessete|dezoito|dezenove|dez";
const underHundredPattern = "(?:" + tensPattern + ")(?:\\s+e\\s+(?:" + onesPattern + "))?|" +
  teensPattern + "|" + onesPattern;
const hundredsPattern = "cem|cento|duzent[oa]s|trezent[oa]s|quatrocent[oa]s|quinhent[oa]s|" +
  "seiscent[oa]s|setecent[oa]s|oitocent[oa]s|novecent[oa]s";
// Compose hundreds only with another valid number phrase. Never consume a food
// name after an 'e' (e.g. 'cem ovos e banana'). The original text is untouched.
const writtenPattern = "(?:(?:" + hundredsPattern + ")(?:\\s+e\\s+(?:" + underHundredPattern + "))?)|" +
  underHundredPattern + "|meio|meia";
const unitPattern = "g|gr|gramas?|kg|quilos?|ml|mililitros?|l|litros?|un|unidades?|fatias?|colher(?:es)?|x[ií]caras?|copos?|por[cç][oõ](?:es|s)?|por[cç][aã]o";
// Slash fractions and vulgar fractions are quantitative only in the leading
// quantity slot; the original surface/UTF-16 anchors are never rewritten.
const quantityPattern = "\\d+/\\d+|\\d+(?:[,.]\\d+)?|[¼½¾]|" + writtenPattern;
const quantified = new RegExp("^(" + quantityPattern + ")(?:\\s+(?:de\\s+)?|(?<=\\d))(" + unitPattern + ")\\b\\s*(?:de\\s+)?", "iu");
const halfAfterUnit = new RegExp("^(" + quantityPattern + ")(?:\\s+(?:de\\s+)?|(?<=\\d))(" + unitPattern + ")\\s+e\\s+mei[ao]\\b\\s*(?:de\\s+)?", "iu");
const counted = new RegExp("^(" + quantityPattern + ")\\s+(?:de\\s+)?", "iu");
// One vocabulary for the existing soft list delimiters and decimal's
// malformed boundary. Hard boundaries remain owned by the splitter.
const softListDelimiterCharacters = ",/+";
const spokenDecimalMarker = "(?:v[ií]rgula|ponto)";
const spokenDecimalPunctuation = softListDelimiterCharacters + ".;:!?…";
const spokenDecimalMarkerBoundary = "(?=\\s|[" + spokenDecimalPunctuation + "]|$)";

export function foldFoodSurface(value: string, foodNamePunctuation = false): string {
  // Only for S1 food identity hints: a comma plus a material qualifier
  // coordinator is syntax. All other consumers keep their existing folding.
  const nameSurface = foodNamePunctuation
    ? value.replace(/,\s*e\s+(?=(?:sem|com|zero)\s+(?:a[c\u00e7][u\u00fa]car|lactose|gl[u\u00fa]ten|sal|gordura|cafe[i\u00ed]na)\b|(?:frit[ao]s?|cozid[ao]s?|desnatad[ao]s?|integral|diet|light|uht)\b)/giu, " ")
      .replace(/,(?!\d)\s*/gu, " ")
    : value;
  return nameSurface.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("pt-BR").replace(/\s+/gu, " ").trim();
}

function parseNumber(value: string): number | null {
  const folded = foldFoodSurface(value);
  if (Object.prototype.hasOwnProperty.call(writtenNumbers, folded)) return writtenNumbers[folded];
  const words = folded.split(" e ");
  // S1 grammar: 20..99 and 100..999, including 'cento e vinte e duas'.
  // 'cem' does not take a following additive suffix in pt-BR ('cento' does).
  if (words.length === 2 && writtenNumbers[words[0]] >= 20 &&
      writtenNumbers[words[0]] < 100 && writtenNumbers[words[0]] % 10 === 0 &&
      writtenNumbers[words[1]] >= 1 && writtenNumbers[words[1]] <= 9) {
    return writtenNumbers[words[0]] + writtenNumbers[words[1]];
  }
  if (words.length >= 2 && words.length <= 3 && words[0] !== "cem" &&
      writtenNumbers[words[0]] >= 100 && writtenNumbers[words[0]] <= 900 &&
      writtenNumbers[words[0]] % 100 === 0) {
    const remainder = parseNumber(words.slice(1).join(" e "));
    if (remainder !== null && Number.isInteger(remainder) && remainder >= 1 && remainder < 100) {
      return writtenNumbers[words[0]] + remainder;
    }
  }
  const vulgar: Readonly<Record<string, number>> = { "¼": 0.25, "½": 0.5, "¾": 0.75 };
  if (Object.prototype.hasOwnProperty.call(vulgar, folded)) return vulgar[folded];
  const fraction = /^(\d{1,2})\/(\d{1,2})$/u.exec(folded);
  if (fraction) {
    const numerator = Number(fraction[1]);
    const denominator = Number(fraction[2]);
    // Only unambiguous common serving fractions; not dates/IDs or zero division.
    return numerator > 0 && denominator > 1 && denominator <= 8 &&
      numerator <= denominator * 2 ? numerator / denominator : null;
  }
  // '1.000' and '1,500' remain ambiguous (decimal vs thousands).
  // A leading 0 cannot be a thousands group: 0,125 kg is 125 g.
  // Reject arbitrary padded forms rather than weakening the ambiguity gate.
  if (/^\d{1,3}[,.]\d{3}$/.test(folded) && !/^0[,.]\d{3}$/.test(folded)) return null;
  if (!/^\d+(?:[,.]\d+)?$/.test(folded)) return null;
  const number = Number(folded.replace(",", "."));
  return Number.isFinite(number) && number > 0 ? number : null;
}

/** A bare spoon has no defined size. Admission can ask for clarification
 * before an extractor, but it must never infer a conversion from that unit. */
export function isUnqualifiedSpoonUnit(unit: string | null): boolean {
  return unit !== null && unit === unitMap.colher;
}

export function recognizedUnit(value: string): string | null {
  return unitMap[foldFoodSurface(value)] ?? null;
}

type TerminalUnboundMetricScope =
  | { held: true; literal?: never }
  | { held?: never; literal: {
      prefix: Segment; unitLiteral: string; measure: WrittenClarificationPrefix["measure"];
    } };

export type FoodQuantitySourceSpans = {
  name?: Span; quantity?: Span;
  /** The clarification dialect asks this reader to distinguish a single nominal slot. */
  checkWrittenNominal?: true;
  writtenNominalProven?: true;
  // A literal nominal slot, not a selected unit or measured amount.
  nameAfterConflictingUnit?: Span;
  // Candidate only: an exact raw name after an unresolved serving.
  nameAfterUncertainServing?: Span;
  // The governed production reached the end before any nominal slot.
  orphanedGovernedUnit?: true;
  /** Internal syntactic witness: incomplete verbal decimal must not become a counted food. */
  spokenDecimalCandidate?: true;
  spokenDecimalMetric?: true;
  /** New complete multi-period conflict, not a general uncertainty marker. */
  materialMetricPeriodConflict?: true;
  /** Internal terminal witness only: require the physical phrase to end at its unit. */
  isolatedPhysicalMetric?: true;
  /** A complete isolated physical production lost precision; no measured value. */
  inexactPhysicalMetric?: true;
  /** Internal syntactic projection; never returns an assigned whole quantity. */
  readTerminalMetricScope?: true;
  terminalMetricScope?: TerminalUnboundMetricScope;
};

/** The same pinned lexical scope used by the caller, not a new food authority. */
export type SpokenMetricContext = Readonly<{
  protectedTerms: readonly string[];
  /** Diagnostic material projection only; no new separator or role. */
  materialMetricPeriodGuard?: true;
  /** Inactive composition only: exact governed nominal before a local metric. */
  naturalNominalRole?: (literal: string) => boolean;
  hasExactWholeRole?: (literal: string) => boolean;
  /** Existing canonical framing projection, used solely to guard soft boundaries. */
  boundarySurface?: (surface: string) => string;
}>;

export function readQuantity(
  text: string, governedUnits: readonly GovernedUnitAlias[] = [], requireExplicitUnit = false,
  sourceSpans?: FoodQuantitySourceSpans, spokenContext?: SpokenMetricContext,
): {
  value: number | null; unit: string | null; name: string;
  servingText: string | null; uncertain: boolean; governedAlias?: GovernedUnitAlias;
} {
  const source = text.trim();
  // Optional evidence only: raw UTF-16 offsets from the selected production,
  // never a new parse or a lookup of a normalized/value-equivalent string.
  const sourceStart = sourceSpans ? text.length - text.trimStart().length : 0;
  const endConnector = /\s+de$/iu;
  const leading = (consumed: number, name: string, trailingConnector = true) => {
    if (!sourceSpans) return;
    const nameStart = source.length - name.length;
    if (name && nameStart >= consumed && source.endsWith(name)) {
      sourceSpans.name = { start: sourceStart + nameStart, end: sourceStart + source.length };
      if (sourceSpans.checkWrittenNominal && isWrittenClarificationNominal(name)) {
        sourceSpans.writtenNominalProven = true;
      }
    }
    const prefix = source.slice(0, consumed).trimEnd();
    const end = (trailingConnector ? prefix.replace(endConnector, "").trimEnd() : prefix).length;
    if (end > 0) sourceSpans.quantity = { start: sourceStart, end: sourceStart + end };
  };
  const relay = (nested: FoodQuantitySourceSpans | undefined, offset: number) => {
    if (!sourceSpans || !nested) return;
    for (const key of ["name", "quantity"] as const) {
      const span = nested[key];
      if (span) sourceSpans[key] = {
        start: sourceStart + offset + span.start, end: sourceStart + offset + span.end,
      };
    }
  };
  const unresolved = () => ({
    value: null, unit: null, name: source, servingText: source, uncertain: true,
  });
  // The same quantity reader owns the entire terminal metric production.
  // This opt-in syntax witness does not infer an owner or return a whole
  // quantity; its recursive reads consume only the exact candidate suffix.
  if (sourceSpans) {
    delete sourceSpans.terminalMetricScope;
    delete sourceSpans.inexactPhysicalMetric;
    delete sourceSpans.materialMetricPeriodConflict;
  }
  if (sourceSpans?.readTerminalMetricScope) {
    // A reused evidence object cannot carry a prior assigned quantity into
    // the terminal-only projection, nor a terminal witness into the old lane.
    delete sourceSpans.name;
    delete sourceSpans.quantity;
    delete sourceSpans.writtenNominalProven;
    delete sourceSpans.nameAfterConflictingUnit;
    delete sourceSpans.nameAfterUncertainServing;
    delete sourceSpans.orphanedGovernedUnit;
    delete sourceSpans.spokenDecimalCandidate;
    delete sourceSpans.spokenDecimalMetric;
    const surface = source.endsWith(".") ? source.slice(0, -1) : source;
    const precedingShape = new RegExp("^" + nominalWordPattern + "(?:[ \\t]+" + nominalWordPattern + ")*$", "u");
    for (const boundary of surface.matchAll(/[ \t]+(?=\S)/gu)) {
      const at = boundary.index + boundary[0].length;
      const rawPrefix = surface.slice(0, boundary.index);
      const prefix = spokenContext?.naturalNominalRole
        ? rawPrefix.replace(/[ \t]*[,—]$/u, "").trimEnd() : rawPrefix;
      const literal = surface.slice(at);
      if (literal.length > FOOD_CONTRACT_LIMITS.shortText) continue;
      const slots: FoodQuantitySourceSpans = { isolatedPhysicalMetric: true };
      const amount = readQuantity(literal, governedUnits, true, slots);
      if (slots.inexactPhysicalMetric) {
        sourceSpans.terminalMetricScope = { held: true };
        break;
      }
      const unit = WRITTEN_MEASURE_UNITS.find(item => item === amount.unit);
      if (unit === undefined || amount.value === null || !Number.isFinite(amount.value) ||
          amount.value <= 0 || amount.name || amount.uncertain || amount.governedAlias ||
          slots.quantity?.start !== 0 || slots.quantity.end !== literal.length) continue;
      const unitTail = new RegExp("(" + unitPattern + ")$", "iu").exec(literal);
      if (!unitTail || recognizedUnit(unitTail[1]) !== unit) continue;
      if (!isLosslessTerminalLiteral(literal, amount.value, slots.spokenDecimalMetric === true)) {
        sourceSpans.terminalMetricScope = { held: true };
        break;
      }
      const words = prefix.split(/[ \t]+/u);
      // A complete suffix is not permission to select it from a scope that
      // also contains another quantity, malformed attachment or operator.
      // Preserve the entire raw clause as affected; emit no measured descriptor.
      const naturalNominal = spokenContext?.naturalNominalRole?.(prefix) === true &&
        prefix.length > 0 && prefix.length <= FOOD_CONTRACT_LIMITS.nameText;
      if (spokenContext?.naturalNominalRole ? !naturalNominal : (!precedingShape.test(prefix) ||
          words.some(word => parseNumber(word) !== null || recognizedUnit(word) !== null) ||
          nonNominalWord.test(foldFoodSurface(words[0])) ||
          nonNominalWord.test(foldFoodSurface(words.at(-1)!)))) {
        sourceSpans.terminalMetricScope = { held: true };
        break;
      }
      sourceSpans.terminalMetricScope = { literal: {
        prefix: { start: sourceStart, end: sourceStart + prefix.length, text: prefix },
        unitLiteral: unitTail[1], measure: { start: sourceStart + at, end: sourceStart + surface.length,
          text: literal, value: amount.value, unit } } };
      break;
    }
    return unresolved();
  }
  // A-044: a standalone pictographic marker may precede a complete quantity.
  // Keep the caller's raw source/span unchanged; never infer food identity from
  // an emoji, or discard an emoji when the following quantity is ambiguous.
  const pictographicPrefix = /^(?:\p{Extended_Pictographic}\uFE0F?(?:\u200D\p{Extended_Pictographic}\uFE0F?)*\s+)+/u.exec(source);
  if (pictographicPrefix) {
    const nested: FoodQuantitySourceSpans | undefined = sourceSpans ? {} : undefined;
    const following = readQuantity(source.slice(pictographicPrefix[0].length), governedUnits, requireExplicitUnit, nested, spokenContext);
    if (following.value !== null && following.unit !== null && following.name) {
      relay(nested, pictographicPrefix[0].length);
      if (nested?.spokenDecimalMetric && sourceSpans) sourceSpans.spokenDecimalMetric = true;
      return following;
    }
    if (nested?.spokenDecimalCandidate) {
      if (sourceSpans) sourceSpans.spokenDecimalCandidate = true;
      return { value: null, unit: null, name: source, servingText: source, uncertain: true };
    }
  }
  // A second complete metric-led clause after a sentence period cannot be
  // silently absorbed into the first food name. Without a proved boundary,
  // keep the original scope unresolved rather than attach the first amount.
  if (hasCompetingMetricSentences(source, governedUnits, spokenContext, sourceSpans)) return unresolved();
  // A-022: an interval/choice is evidence of an uncertain quantity, never
  // permission to select its first bound. Keep the entire original phrase.
  const bounds = "(?:" + quantityPattern + ")";
  const quantityRange = new RegExp(
    "^(?:(?:de\\s+)?" + bounds + "\\s+(?:a|ou|at[eé])\\s+" + bounds +
      "|entre\\s+" + bounds + "\\s+e\\s+" + bounds +
      "|" + bounds + "\\s*[-–]\\s*" + bounds + ")(?=\\s|$|\\p{L})", "iu",
  );
  // Permit an adjacent unit suffix: "30 a 40g" and "30 a 40 g" are the
  // same uncertain range, not an exact count of 30 food items.
  if (quantityRange.test(source)) return unresolved();
  // A choice of different foods is not an exact quantity of the first food.
  // Preserve both alternatives in the original serving text for downstream
  // clarification instead of interpreting "2 bananas ou 3 maçãs" as 2 bananas.
  if (/\s+ou\s+/iu.test(source)) return unresolved();
  // A verbal decimal is a single leading numerical production, never an
  // integer count followed by a nominal containing the decimal's remainder.
  // It is deliberately separate from quantityPattern: no implicit count,
  // range, spoon or serving conversion may consume the new syntax.
  const spoken = new RegExp("^(" + quantityPattern + "|zero)(\\s+)(" + spokenDecimalMarker +
    ")" + spokenDecimalMarkerBoundary + "[ \\t]*", "iu").exec(source);
  if (spoken) {
    const remaining = source.slice(spoken[0].length);
    // Trim only for the candidate/refusal decision. The actual positive
    // production continues to require its original horizontal spacing.
    const candidateTail = remaining.trimStart();
    const numericOrMarker = new RegExp("^(?:" + quantityPattern + "|zero|" + spokenDecimalMarker +
      ")(?=\\s|$|[,.\\/])", "iu");
    const unitStart = new RegExp("^(?:" + unitPattern + ")\\b", "iu");
    // A word such as "ponto" can belong to an ordinary food name. Require
    // a following numerical/unit slot or unfinished/malformed continuation
    // before entering the production. Punctuation or an immediate coordinator
    // cannot cause a fallback to an integer count; the metric grammar still
    // must consume the original uninterrupted fraction and unit to succeed.
    if (!candidateTail || numericOrMarker.test(candidateTail) || unitStart.test(candidateTail) ||
        /^\d/u.test(candidateTail) || new RegExp("^[" + spokenDecimalPunctuation + "]", "u").test(candidateTail) ||
        /^e(?=\s|$)/iu.test(candidateTail)) {
      if (spokenContext?.hasExactWholeRole?.(source))
        return { value: null, unit: null, name: source, servingText: null, uncertain: false };
      if (sourceSpans) sourceSpans.spokenDecimalCandidate = true;
      const wholeLiteral = spoken[1];
      const wholeFolded = foldFoodSurface(wholeLiteral);
      const whole = /^(?:0|zero)$/u.test(wholeFolded) ? 0 : parseNumber(wholeLiteral);
      const wholeForm = /^(?:0|[1-9]\d*)$/u.test(wholeLiteral) ||
        new RegExp("^(?:" + writtenPattern + "|zero)$", "iu").test(wholeLiteral);
      const digitWord = "(?:zero|" + onesPattern + ")";
      const fractional = "(?:\\d{1,8}|" + digitWord + "(?:[ \\t]+" + digitWord + "){0,7})";
      const metric = new RegExp("^(" + fractional + ")(?:[ \\t]+|(?<=\\d))(" +
        unitPattern + ")\\b[ \\t]*(?:de[ \\t]+)?", "iu").exec(remaining);
      if (!wholeForm || whole === null || !Number.isSafeInteger(whole) || whole < 0 || !metric ||
          !/^[ \t]+$/u.test(spoken[2]) || /[^\S \t]/u.test(wholeLiteral))
        return unresolved();
      const unit = recognizedUnit(metric[2]);
      // Physical metric syntax only. Use the existing canonical unit map;
      // a serving/portion alias cannot become a metric by spelling alone.
      if (![unitMap.g, unitMap.kg, unitMap.ml, unitMap.l].includes(unit ?? "") ||
          governedUnits.some(alias => alias.term === foldFoodSurface(metric[2]) && alias.unit !== unit))
        return unresolved();
      const fractionalDigits = /^\d+$/u.test(metric[1]) ? metric[1].split("") : metric[1].split(/[ \t]+/u).map(token => {
        const digit = /^zero$/iu.test(token) ? 0 : parseNumber(token);
        return digit !== null && Number.isInteger(digit) && digit >= 0 && digit <= 9 ? String(digit) : null;
      });
      if (fractionalDigits.some(digit => digit === null)) return unresolved();
      const digits = fractionalDigits.join("");
      if (!digits || digits.length > 8) return unresolved();
      const decimal = String(whole) + "." + digits;
      const value = Number(decimal);
      const consumed = spoken[0].length + metric[0].length;
      const name = source.slice(consumed).trim();
      // Require a complete nominal-shaped remainder, without silently
      // absorbing a second numeric metric or a range into its food name.
      // This only bounds syntax: no food identity or proof of nutrition.
      const nominalShape = new RegExp("^" + nominalWordPattern + "(?:[ \\t]+" + nominalWordPattern +
        ")*\\.?$", "u");
      const secondMetric = new RegExp("(?:^|[ \\t])(?:" + quantityPattern + "|zero)(?:[ \\t]+(?:" +
        spokenDecimalMarker + ")[ \\t]+(?:" + fractional + "))?[ \\t]+(?:" + unitPattern + ")\\b", "iu");
      const uncertainRange = /^(?:a|at[eé]|ou)[ \t]+/iu;
      const isolated = sourceSpans?.isolatedPhysicalMetric === true && !name &&
        consumed === source.length && !endConnector.test(source);
      if (value <= 0 || !isLosslessWrittenDecimal(decimal, value) || !isolated && (!name ||
          !nominalShape.test(name) || nonNominalWord.test(foldFoodSurface(name)) ||
          uncertainRange.test(name) ||
          new RegExp("^(?:" + quantityPattern + "|zero)(?=\\s|$)", "iu").test(name) ||
          secondMetric.test(name))) return unresolved();
      if (hasProtectedPhrase(source.slice(0, consumed), spokenContext?.protectedTerms ?? [])) {
        if (sourceSpans) delete sourceSpans.spokenDecimalCandidate;
        return { value: null, unit: null, name: source, servingText: null, uncertain: false };
      }
      leading(consumed, name);
      if (sourceSpans) sourceSpans.spokenDecimalMetric = true;
      return { value, unit, name, servingText: source.slice(0, consumed).trim(), uncertain: false };
    }
  }
  // Qualified spoon measures are distinct units, not "sopa/cha" food names.
  // A second "de <food>" is required: "colher de sopa" by itself describes
  // a spoonful of soup, not an absent food. Never invent mass or volume.
  const qualifiedSpoon = new RegExp(
    "^(" + quantityPattern + ")\\s+(?:de\\s+)?colher(?:es)?(\\s+e\\s+mei[ao])?\\s+de\\s+" +
      "(sopa|ch[aá]|sobremesa|caf[eé])\\s+de\\s+", "iu",
  ).exec(source);
  if (qualifiedSpoon) {
    const amount = parseNumber(qualifiedSpoon[1]);
    const qualifier = foldFoodSurface(qualifiedSpoon[3]);
    const unit = "colher de " + (qualifier === "cha" ? "chá" :
      qualifier === "cafe" ? "café" : qualifier);
    const foodName = source.slice(qualifiedSpoon[0].length).trim();
    if (amount !== null && foodName) {
      leading(qualifiedSpoon[0].length, foodName);
      return {
        value: amount + (qualifiedSpoon[2] ? 0.5 : 0), unit, name: foodName,
        servingText: qualifiedSpoon[0].trim(), uncertain: false,
      };
    }
    return unresolved();
  }
  // A terminal half refers to the already counted food, not to a new item:
  // "duas fatias de pão e meia" and "dois ovos e meio".
  // Require a terminal half so "2 ovos e meio copo de leite" is not coerced.
  const halfAfterFoodWithUnit = new RegExp(
    "^(" + quantityPattern + ")\\s+(" + unitPattern + ")\\s+(?:de\\s+)?(.+?)\\s+e\\s+mei[ao]\\s*$", "iu",
  ).exec(source);
  if (halfAfterFoodWithUnit) {
    const value = parseNumber(halfAfterFoodWithUnit[1]);
    const unit = recognizedUnit(halfAfterFoodWithUnit[2]);
    if (value !== null && unit !== null) return {
      value: value + 0.5, unit, name: halfAfterFoodWithUnit[3].trim(),
      servingText: source, uncertain: false,
    };
  }
  // Independent from any name correction: "um ovo cozido" -> 1 un.
  const half = halfAfterUnit.exec(source);
  if (half) {
    const value = parseNumber(half[1]);
    const unit = recognizedUnit(half[2]);
    if (value !== null && unit !== null) {
      const name = source.slice(half[0].length).trim();
      leading(half[0].length, name);
      return { value: value + 0.5, unit, name, servingText: half[0].trim(), uncertain: false };
    }
  }
  const withUnit = quantified.exec(source);
  if (withUnit) {
    const value = parseNumber(withUnit[1]);
    const unit = recognizedUnit(withUnit[2]);
    if (value !== null && unit !== null) {
      const name = source.slice(withUnit[0].length).trim();
      leading(withUnit[0].length, name);
      return { value, unit, name, servingText: withUnit[0].trim(), uncertain: false };
    }
  }
  const writtenHalfWithUnit = new RegExp("^(" + quantityPattern + ")\\s+e\\s+mei[ao]\\s+(" + unitPattern + ")\\b\\s*(?:de\\s+)?", "iu").exec(source);
  if (writtenHalfWithUnit) {
    const value = parseNumber(writtenHalfWithUnit[1]);
    const unit = recognizedUnit(writtenHalfWithUnit[2]);
    if (value !== null && Number.isInteger(value) && unit !== null) {
      const name = source.slice(writtenHalfWithUnit[0].length).trim();
      const total = value + 0.5;
      // Exactness belongs only to the new isolated physical witness.
      // Do not change the historical ordinary quantity reader.
      if (sourceSpans?.isolatedPhysicalMetric &&
          (!Number.isSafeInteger(value) || total - value !== 0.5 ||
            /^[0-9]+(?:[,.][0-9]+)?$/u.test(writtenHalfWithUnit[1]) &&
            !isLosslessWrittenDecimal(writtenHalfWithUnit[1], value))) {
        if (!name && writtenHalfWithUnit[0].length === source.length &&
            !endConnector.test(source) && WRITTEN_MEASURE_UNITS.some(item => item === unit))
          sourceSpans.inexactPhysicalMetric = true;
        return unresolved();
      }
      leading(writtenHalfWithUnit[0].length, name);
      return { value: total, unit, name, servingText: writtenHalfWithUnit[0].trim(), uncertain: false };
    }
  }
  const oneAndHalf = new RegExp("^(" + quantityPattern + ")\\s+e\\s+mei[ao]\\b\\s*(?:de\\s+)?", "iu").exec(source);
  if (oneAndHalf && !requireExplicitUnit) {
    const value = parseNumber(oneAndHalf[1]);
    if (value !== null && Number.isInteger(value)) {
      const name = source.slice(oneAndHalf[0].length).trim();
      leading(oneAndHalf[0].length, name);
      return { value: value + 0.5, unit: "un", name, servingText: oneAndHalf[0].trim(), uncertain: false };
    }
  }
  // A comma-delimited trailing quantity can describe the preceding food:
  // "mortadela, uma fatia e meia". Do not manufacture another food item.
  // A decimal comma belongs to its numeral, as in splitFoodSurface.
  const trailing = /^(.+?)(?:(?<!\d),|,(?!\d))\s*(.+)$/u.exec(source);
  if (trailing) {
    const nested = sourceSpans ? {} : undefined;
    const suffix = readQuantity(trailing[2], governedUnits, requireExplicitUnit, nested, spokenContext);
    if (suffix.value !== null && suffix.unit !== null && !suffix.name) {
      relay(nested, source.length - trailing[2].length);
      const name = trailing[1].trim();
      if (sourceSpans && name) sourceSpans.name = { start: sourceStart, end: sourceStart + name.length };
      return { ...suffix, name };
    }
  }
  // The governed term occupies the unit slot, not the food-identity slot.
  // Match whole words and longest aliases before the default counted "un" path.
  // A collision cannot silently choose a unit or change the food name.
  const countedPrefix = counted.exec(source);
  if (countedPrefix && governedUnits.length > 0) {
    const number = parseNumber(countedPrefix[1]);
    const remaining = source.slice(countedPrefix[0].length);
    const words = [...remaining.matchAll(/\S+/gu)];
    const matching = governedUnits.filter(alias => {
      const count = alias.term.split(/\s+/u).length;
      return words.length >= count &&
        foldFoodSurface(words.slice(0, count).map(match => match[0]).join(" ")) === alias.term;
    }).sort((a, b) => b.term.length - a.term.length);
    const alias = matching[0];
    if (alias) {
      const lastWord = words[alias.term.split(/\s+/u).length - 1];
      const unitEnd = (lastWord.index ?? 0) + lastWord[0].length;
      const afterUnit = remaining.slice(unitEnd);
      if (number === null || alias.unit === null) {
        if (sourceSpans && number !== null && !afterUnit && alias.candidates.length > 0) {
          sourceSpans.orphanedGovernedUnit = true;
        }
        // Only the same governed prefix can prove this boundary: a genuine
        // collision of usable meanings and an explicit, adjacent connector.
        // Keep the original parse and emit no quantity evidence for this slot.
        if (sourceSpans && number !== null &&
            new Set(alias.candidates.filter(candidate => !candidate.requiresClarification)
              .map(candidate => candidate.unit)).size > 1) {
          const connector = /^[ \t]+de[ \t]+/iu.exec(afterUnit);
          if (connector && connector[0].length < afterUnit.length) {
            sourceSpans.nameAfterConflictingUnit = {
              start: sourceStart + countedPrefix[0].length + unitEnd + connector[0].length,
              end: sourceStart + source.length,
            };
          }
        }
        return { value: null, unit: null, name: source, servingText: countedPrefix[0].trim(),
          uncertain: true, governedAlias: alias };
      }
      const rest = afterUnit.trim().replace(/^de\s+/iu, "");
      leading(countedPrefix[0].length + unitEnd, rest, false);
      return { value: number, unit: alias.unit, name: rest,
        servingText: source.slice(0, countedPrefix[0].length + unitEnd).trim(),
        uncertain: false, governedAlias: alias };
    }
  }
  // A-021: an ungoverned serving term cannot become an exact count of foods.
  // These are generic quantity/measure expressions, not a food identity list;
  // known S1 units and governed S2 unit aliases still retain their own path.
  // Counted containers/portions without an approved unit are *not* counts
  // of individual foods. This is quantity vocabulary, never a food-name list.
  const uncertainServing = new RegExp(
    "^(?:" + bounds + "\\s+(?:de\\s+)?)?(?:pouc[oa]s?|pouquinhos?|pouquinhas?|" +
      "tiquinhos?|bastante|punhados?|punhadinhos?|pedacos?|pedacinhos?|" +
      "pitadas?|goles?|garfadas?|colheradas?|canecas?|tigelas?|" +
      "cumbucas?|copinhos?|prat[aã]o|pratos?|marmitas?|potes?|" +
      "bandejas?|garrafas?|pacotes?|embalage(?:m|ns)|sach[eê]s?|" +
      "latas?|caixas?|frascos?|cartelas?|bisnagas?|" +
      "prato\\s+grande)(?=\\s|$)", "iu",
  );
  if (uncertainServing.test(foldFoodSurface(source)) ||
      /\b(tiquinho|punhado|prat[aã]o|prato grande|bastante)\b/iu.test(source)) {
    // Record a raw candidate only when the existing serving production
    // consumes a complete prefix and the original connector is explicit.
    // This does not establish a nominal role or change the quantity parse.
    const rawPrefix = sourceSpans ? uncertainServing.exec(source) : null;
    const tail = rawPrefix && /^[ \t]+de[ \t]+/iu.exec(source.slice(rawPrefix[0].length));
    if (rawPrefix && tail && sourceSpans) {
      const start = rawPrefix[0].length + tail[0].length;
      if (start < source.length) {
        sourceSpans.nameAfterUncertainServing = { start: sourceStart + start, end: sourceStart + source.length };
      }
    }
    return unresolved();
  }
  const halfAfterFood = new RegExp(
    "^(" + quantityPattern + ")\\s+(.+?)\\s+e\\s+mei[ao]\\s*$", "iu",
  ).exec(source);
  if (halfAfterFood && !requireExplicitUnit) {
    const value = parseNumber(halfAfterFood[1]);
    if (value !== null) return {
      value: value + 0.5, unit: "un", name: halfAfterFood[2].trim(),
      servingText: source, uncertain: false,
    };
  }
  const simple = counted.exec(source);
  if (simple && !requireExplicitUnit) {
    const value = parseNumber(simple[1]);
    if (value !== null) {
      const name = source.slice(simple[0].length).trim();
      leading(simple[0].length, name);
      return { value, unit: "un", name, servingText: simple[0].trim(), uncertain: false };
    }
    return { value: null, unit: null, name: source, servingText: simple[0].trim(), uncertain: true };
  }
  return { value: null, unit: null, name: source, servingText: null, uncertain: false };
}

export function trimSpan(text: string, start: number, end: number): Segment | null {
  while (start < end && /\s/u.test(text[start])) start++;
  while (end > start && /\s/u.test(text[end - 1])) end--;
  return end > start ? { text: text.slice(start, end), start, end } : null;
}

const protectedWords = (text: string) =>
  [...text.matchAll(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu)].map(match => ({
    start: match.index, folded: foldFoodSurface(match[0]),
  }));

function *matchingPhraseStarts(words: ReturnType<typeof protectedWords>, phrase: readonly string[]) {
  if (!phrase.length) return;
  for (let start = 0; start <= words.length - phrase.length; start++) {
    if (phrase.every((word, offset) => words[start + offset].folded === word)) yield start;
  }
}

function hasProtectedPhrase(surface: string, terms: readonly string[]): boolean {
  if (!terms.length) return false;
  const words = protectedWords(surface);
  return terms.some(term => !matchingPhraseStarts(words,
    protectedWords(term).map(word => word.folded)).next().done);
}

/** Find conjunction tokens INSIDE an authorized protected phrase. Match complete
 * Unicode words, not folded-string offsets: folding can change UTF-16 lengths.
 * The returned offsets always refer to the original, untouched segment.
 */
function protectedConjunctions(
  segment: Segment, protectedTerms: readonly string[], connector = "e", includePhraseEdges = false,
): Set<number> {
  const words = protectedWords(segment.text);
  const protectedOffsets = new Set<number>();
  for (const term of protectedTerms) {
    const phrase = protectedWords(term).map(word => word.folded);
    if (phrase.length < (includePhraseEdges ? 1 : 3) || !phrase.includes(connector)) continue;
    for (const start of matchingPhraseStarts(words, phrase)) {
      const edge = includePhraseEdges ? 0 : 1;
      for (let offset = edge; offset < phrase.length - edge; offset++) {
        if (phrase[offset] === connector) protectedOffsets.add(words[start + offset].start);
      }
    }
  }
  return protectedOffsets;
}

export type ExplicitIngredientMeasure = {
  owner: Segment;
  ingredient: Segment;
  measureSpan: Span;
  value: number;
  unit: string;
};

export type ExplicitIngredientNegation = {
  owner: Segment;
  ingredient: Segment;
  operator: Segment;
  conflictingGovernedOwner?: Span;
};

export type ExplicitIngredientAffirmation = Omit<ExplicitIngredientNegation, "conflictingGovernedOwner"> & {
  assertedPresent: true;
  conflictingGovernedOwner?: never;
};

const materialQualifier = /^(?:(?:sem|com|zero)\s+(?:a[cç][uú]car|lactose|gl[uú]ten|sal|gordura|cafe[ií]na)\b|(?:frit[ao]s?|cozid[ao]s?|desnatad[ao]s?|integral|diet|light|uht)\b)/iu;
const nominalWordPattern = "[\\p{L}][\\p{L}\\p{M}]*(?:['’\\p{Pd}][\\p{L}][\\p{L}\\p{M}]*)*";
const simpleName = new RegExp("^" + nominalWordPattern + "$", "u");
const literalMore = /^[Mm][Aa][Ii][Ss]$/u;
const littleAmount = /^[ \t]+[Uu][Mm][ \t]+[Pp][Oo][Uu][Cc][Oo]$/u;
const nonNominalWord = /^(?:o|a|os|as|e|ou|nem|com|sem|mais|por|para|mas|que|se|zero|nada|nao|nenhum[ao]?|qualquer|pouco|de|da|do|das|dos|uns|umas|mil|milhao|milhoes)$/u;
// Initial R4 lexical-role inventory, not a catalog, alias map or identity
// lookup. Being alphabetic (or absent from a denylist) is not proof. Only
// these explicit pt-BR spellings are supported; all other tokens abstain.
const clarificationNominalForms: ReadonlySet<string> = new Set([
  "açai", "açaí", "cacau", "café", "caju", "jaca", "leite",
]);

function isWrittenClarificationNominal(literal: string): boolean {
  return clarificationNominalForms.has(literal.normalize("NFC").toLocaleLowerCase("pt-BR"));
}
// Units here describe a literal shape, never food knowledge or a conversion.
export const WRITTEN_MEASURE_UNITS = ["ml", "g", "kg"] as const;
const metricDecimal = new RegExp("^([0-9]+(?:[,.][0-9]+)?)[ \t]+(" +
  WRITTEN_MEASURE_UNITS.join("|") + ")$", "iu");

/** The exact existing isolated metric witness is shared by both placements.
 * A finite JS number does not by itself prove a written fraction. */
function isLosslessTerminalLiteral(literal: string, value: number, spokenDecimal: boolean): boolean {
  const numeric = quantified.exec(literal)?.[1];
  if (numeric && /^[0-9]+(?:[,.][0-9]+)?$/u.test(numeric) &&
      !spokenDecimal && !isLosslessWrittenDecimal(numeric, value)) return false;
  if (!numeric?.includes("/")) return true;
  const [numerator, denominator] = numeric.split("/").map(Number);
  const rendered = String(value);
  if (!Number.isSafeInteger(numerator) || numerator <= 0 ||
      !Number.isSafeInteger(denominator) || denominator <= 1 ||
      !/^\d+(?:\.\d+)?$/u.test(rendered)) return false;
  const [whole, fractional = ""] = rendered.split(".");
  let a = BigInt(numerator), b = BigInt(denominator);
  while (b !== 0n) [a, b] = [b, a % b];
  const reducedNumerator = BigInt(numerator) / a;
  const reducedDenominator = BigInt(denominator) / a;
  return BigInt(whole + fractional) * reducedDenominator ===
    reducedNumerator * 10n ** BigInt(fractional.length);
}

function isLosslessWrittenDecimal(literal: string, amount: number): boolean {
  const [whole, decimal = ""] = literal.split(/[,.]/u);
  const integral = whole.replace(/^0+(?=\d)/u, "");
  const fraction = decimal.replace(/0+$/u, "");
  // Conservatively decline forms that need exponent notation or cannot
  // round-trip through the exact decimal representation of the wire number.
  return amount <= Number.MAX_SAFE_INTEGER &&
    String(amount) === (fraction ? `${integral}.${fraction}` : integral);
}

/** A syntactic competing-measure witness, not proof of two food identities.
 * The existing metric parser and literal slots establish both shorter clauses;
 * only the canonical splitter may subsequently prove a separate owner boundary.
 * A nominal-shaped token need not be a food or an eligible lexical role: this
 * guard only withholds a conflicting assignment and never creates a food.
 */
function hasCompetingMetricSentences(source: string, governedUnits: readonly GovernedUnitAlias[],
  spokenContext?: SpokenMetricContext, sourceSpans?: FoodQuantitySourceSpans): boolean {
  const boundaries = [...source.matchAll(/\.[ \t]+(?=\S)/gu)];
  if (!boundaries.length) return false;
  const clauses = boundaries.map((boundary, index) => source.slice(
    index ? boundaries[index - 1].index + boundaries[index - 1][0].length : 0, boundary.index));
  const last = boundaries[boundaries.length - 1];
  clauses.push(source.slice(last.index + last[0].length).replace(/\.$/u, ""));
  let hasSpoken = false, historicalComplete = true;
  const competing = clauses.every(clause => {
    const slots: FoodQuantitySourceSpans = {};
    const parsed = readQuantity(clause, governedUnits, true, slots, spokenContext);
    if (slots.spokenDecimalCandidate) hasSpoken = true;
    // An incomplete verbal decimal is an uncertain competing measure, not
    // evidence for transferring another clause's amount to the full name.
    if (slots.spokenDecimalCandidate && parsed.uncertain) return true;
    const quantity = slots.quantity;
    const name = slots.name;
    if (parsed.value === null || parsed.uncertain || parsed.governedAlias || !quantity || !name ||
        quantity.start !== 0 || name.end !== clause.length ||
        !/^[ \t]+[Dd][Ee][ \t]+$/u.test(clause.slice(quantity.end, name.start)) ||
        clause.slice(name.start, name.end) !== parsed.name) return false;
    // The verbal production itself has already bounded its complete nominal
    // remainder, which may have multiple words. With a verbal witness, an
    // exact competing literal metric prefix is sufficient for abstention,
    // not for establishing an additional food or punctuation authority.
    if (slots.spokenDecimalMetric) return true;
    if (!simpleName.test(parsed.name)) historicalComplete = false;
    const metric = metricDecimal.exec(clause.slice(quantity.start, quantity.end));
    return metric !== null && metric[2].toLowerCase() === parsed.unit &&
      isLosslessWrittenDecimal(metric[1], parsed.value);
  });
  // Preserve the historical two-clause and verbal-decimal guards. Only
  // a material projection may extend the same complete written witness
  // to more clauses; this still never establishes a new boundary or role.
  const materialExtension = competing && !hasSpoken && historicalComplete && boundaries.length > 1 &&
    spokenContext?.materialMetricPeriodGuard === true;
  if (materialExtension && sourceSpans) sourceSpans.materialMetricPeriodConflict = true;
  return competing && (hasSpoken || historicalComplete && (boundaries.length === 1 || materialExtension));
}

/** Explicit affected-only diagnostic; no owner/quantity claim. */
export const TERMINAL_CONSTITUENT_METRIC = Symbol("terminal-constituent-metric-v1");
export type PendingIncrementMode = {
  readonly allowUnquantified: boolean;
  readonly allowExplicitOwnerAlternatives?: true;
  readonly retainWrittenMeasure?: true;
  readonly proveTerminalNominal?: (observedLiteral: string) => boolean;
  readonly terminalConstituentMetric?: typeof TERMINAL_CONSTITUENT_METRIC;
  readonly proveNaturalNominal?: (literal: string) => boolean;
  readonly hasNaturalLexicalEntry?: (literal: string) => boolean;
};

export type WrittenClarificationPrefix = {
  measure: Segment & { value: number; unit: typeof WRITTEN_MEASURE_UNITS[number] };
  writtenNominal: Segment | null;
};

/** Project the original slots for an already isolated pending occurrence.
 * No search for a neighboring name, conversions, or lexical arbitration. */
export function readWrittenClarificationPrefix(
  surface: Segment, operator: Span, governedUnits: readonly GovernedUnitAlias[] = [],
): WrittenClarificationPrefix | null {
  const begin = operator.start - surface.start;
  const end = operator.end - surface.start;
  if (begin <= 0 || end > surface.text.length || !literalMore.test(surface.text.slice(begin, end)) ||
      !littleAmount.test(surface.text.slice(end).replace(/\.$/u, ""))) return null;
  const before = surface.text.slice(0, begin);
  const connector = /[ \t]+[Cc][Oo][Mm][ \t]+$/u.exec(before);
  if (!connector) return null;
  const prefix = before.slice(0, connector.index);
  return readWrittenMetricPhrase({ ...surface, end: surface.start + prefix.length, text: prefix }, governedUnits);
}

export function readWrittenMetricPhrase(
  surface: Segment, governedUnits: readonly GovernedUnitAlias[],
): WrittenClarificationPrefix | null {
  const prefix = surface.text;
  const slots: FoodQuantitySourceSpans = { checkWrittenNominal: true };
  const amount = readQuantity(prefix, governedUnits, true, slots);
  if (amount.value === null || !Number.isFinite(amount.value) || amount.value <= 0 ||
      amount.uncertain || amount.governedAlias || !slots.quantity || slots.quantity.start !== 0) return null;
  const literal = prefix.slice(0, slots.quantity.end);
  const metric = metricDecimal.exec(literal);
  if (literal.length > FOOD_CONTRACT_LIMITS.shortText || !metric ||
      !isLosslessWrittenDecimal(metric[1], amount.value)) return null;
  const unit = WRITTEN_MEASURE_UNITS.find(item => item === amount.unit && item === metric[2].toLowerCase());
  if (unit === undefined) return null;
  const nominal = slots.name;
  if (nominal) {
    if (nominal.end !== prefix.length || amount.name.length > FOOD_CONTRACT_LIMITS.shortText ||
        !slots.writtenNominalProven ||
        !/^[ \t]+[Dd][Ee][ \t]+$/u.test(prefix.slice(slots.quantity.end, nominal.start))) return null;
  } else if (slots.quantity.end !== prefix.length || amount.name) return null;
  return {
    measure: { start: surface.start, end: surface.start + slots.quantity.end,
      text: literal, value: amount.value, unit },
    writtenNominal: nominal ? {
      start: surface.start + nominal.start, end: surface.start + nominal.end, text: amount.name,
    } : null,
  };
}

/** Syntactic terminal metric slots, only for a separately proved nominal role.
 * No food vocabulary, unit inference, or role authority is established here. */
export function readTerminalMetricSlots(source: string, units: readonly GovernedUnitAlias[]) {
  const parts = /^([\p{L}][\p{L}\p{M}]*)[ \t]+(\S.*)$/u.exec(source);
  if (!parts || parseNumber(parts[1]) !== null || recognizedUnit(parts[1]) !== null) return null;
  const start = source.length - parts[2].length;
  const written = readWrittenMetricPhrase({ text: parts[2], start, end: source.length }, units);
  if (!written || written.writtenNominal !== null || written.measure.start !== start ||
      written.measure.end !== source.length || written.measure.text !== parts[2]) return null;
  return { name: { start: 0, end: parts[1].length }, measure: written.measure };
}

/** The leading token remains unclassified. Reuse the same literal metric
 * and guarded context grammar; this cannot establish a nominal or owner. */
export function readNeutralTerminalMetricSlots(source: string) {
  const slots = readTerminalMetricSlots(source, []);
  return slots && !indefiniteScopeBlocked({ text: source, start: 0, end: source.length },
    enclosingIndefiniteRanges(source)) ? { unclassifiedSpan: slots.name, measure: slots.measure } : null;
}


/** A structural partition of the original source: only one hard semicolon
 * between complete clauses, with optional horizontal ASCII spacing. This
 * validates the existing splitter result, without interpreting any word. */
export function isCompleteHardSemicolonPartition(raw: string, parts: readonly Segment[]): boolean {
  const SEMICOLON = 0x3b, SPACE = 0x20, HT = 0x09, LF = 0x0a, CR = 0x0d;
  const first = parts[0], last = parts.at(-1);
  if (parts.length < 2 || first.start !== raw.length - raw.trimStart().length ||
      last?.end !== raw.trimEnd().length) return false;
  for (const [i, part] of parts.entries()) {
    for (let offset = 0; offset < part.text.length; offset++) {
      const code = part.text.charCodeAt(offset);
      if (code === SEMICOLON || code === LF || code === CR) return false;
    }
    if (i === 0) continue;
    let separators = 0;
    for (let offset = parts[i - 1].end; offset < part.start; offset++) {
      const code = raw.charCodeAt(offset);
      if (code === SEMICOLON) separators++;
      else if (code !== SPACE && code !== HT) return false;
    }
    if (separators !== 1) return false;
  }
  return true;
}

/** Terminal physical occurrence, not a nominal or a food/ingredient binding.
 * Require the entire semicolon-bounded source clause, never a soft-split
 * fragment or a period-separated sentence. The last punctuation mark is
 * outside the metric anchor. No vocabulary of foods or roles is consulted. */
export function readTerminalUnboundMetricSlots(
  raw: string, scope: Span, units: readonly GovernedUnitAlias[] = [],
  protectedTerms: readonly string[] = [],
): TerminalUnboundMetricScope | null {
  if (scope.start < 0 || scope.end > raw.length || scope.end <= scope.start) return null;
  const hardStart = raw.lastIndexOf(";", scope.start - 1) + 1;
  const hardEndAt = raw.indexOf(";", scope.end);
  const clause = trimSpan(raw, hardStart, hardEndAt < 0 ? raw.length : hardEndAt);
  if (!clause || clause.start !== scope.start || clause.end !== scope.end ||
      /[;\r\n]/u.test(clause.text) || hasProtectedPhrase(clause.text, protectedTerms) ||
      indefiniteScopeBlocked(clause, enclosingIndefiniteRanges(raw))) return null;
  const slots: FoodQuantitySourceSpans = { readTerminalMetricScope: true };
  readQuantity(clause.text, units, true, slots);
  const scopeProof = slots.terminalMetricScope;
  if (!scopeProof?.literal) return scopeProof ?? null;
  const { prefix, unitLiteral, measure } = scopeProof.literal;
  const absolute = <S extends Segment>(segment: S): S => ({
    ...segment, start: clause.start + segment.start, end: clause.start + segment.end,
  });
  return { literal: { prefix: absolute(prefix), unitLiteral, measure: absolute(measure) } };
}

function enclosingIndefiniteRanges(text: string): Span[] {
  const enclosedRanges: Span[] = [];
  const starts = new Map<string, string>([['"', '"'], ["'", "'"], ["“", "”"], ["‘", "’"], ["«", "»"], ["(", ")"], ["[", "]"], ["{", "}"]]);
  const opens: { end: string; index: number }[] = [];
  for (const mark of text.matchAll(/(?<![\p{L}\p{M}\p{N}])['’]|['’](?![\p{L}\p{M}\p{N}])|["“”‘«»()[\]{}]/gu)) {
    if (opens.at(-1)?.end === mark[0]) {
      const closed = opens.pop()!;
      enclosedRanges.push({ start: closed.index, end: mark.index + 1 });
    } else {
      const end = starts.get(mark[0]);
      if (end) opens.push({ end, index: mark.index });
      else enclosedRanges.push({ start: mark.index, end: mark.index + 1 });
    }
  }
  for (const open of opens) enclosedRanges.push({ start: open.index, end: text.length });
  return enclosedRanges;
}
const explicitPendingBlockWords = new Set(["ou", "sem", "nao", "nem", "nunca"]);
function indefiniteScopeBlocked(scope: Segment, ranges: readonly Span[]): boolean {
  // Split normalized control words only, using the same Unicode token
  // boundaries as the previous predicate. Every source offset stays raw.
  return ranges.some(range => range.start < scope.end && range.end > scope.start) ||
    foldFoodSurface(scope.text).split(/[^\p{L}\p{M}\p{N}]+/u).some(token => explicitPendingBlockWords.has(token));
}

/** Check original coordination and guarded context without splitting or interpreting food. */
export function hasWrittenClarificationContext(source: string, span: Span): boolean {
  if (span.start <= 0 || span.end > source.length) return false;
  const before = source.slice(0, span.start);
  const start = Math.max(before.lastIndexOf(";"), before.lastIndexOf("\n")) + 1;
  const nextHard = source.slice(span.end).search(/[;\n]/u);
  const end = nextHard < 0 ? source.length : span.end + nextHard;
  const scope = trimSpan(source, start, end);
  return scope !== null && !/[;\n]/u.test(source.slice(span.start, span.end)) &&
    /[ \t]+e[ \t]+$/iu.test(source.slice(start, span.start)) &&
    (span.end === scope.end || !source.slice(span.start, span.end).endsWith(".") &&
      /^[ \t]+e[ \t]+/iu.test(source.slice(span.end, scope.end))) &&
    !indefiniteScopeBlocked(scope, enclosingIndefiniteRanges(source)) &&
    !/^[ \t\r]*\n[ \t\r\n]*de(?:[ \t]+|$)/iu.test(source.slice(scope.end));
}

export type PendingIncrementCue = {
  operator: Segment;
  writtenPrefix?: WrittenClarificationPrefix;
  ownerMentions?: readonly Segment[];
  ingredient?: Segment;
} & (
  | { measureSpan: Span; value: number; unit: string }
  | { measureSpan: null; value: null; unit: null }
);

/** Exact measured alternative destinations in one isolated clause only.
 * These source slots do not establish an owner until the final observed rows
 * prove every literal uniquely. No vocabulary or identity resolution. */
function readExplicitOwnerAlternatives(suffix: Segment, operator: Segment,
  units: readonly GovernedUnitAlias[], lexicalName: RegExp): PendingIncrementCue | undefined {
  const marker = /[ \t]+[Pp][Aa][Rr][Aa][ \t]+/u.exec(suffix.text);
  if (!marker) return undefined;
  const prefix = suffix.text.slice(0, marker.index);
  const slots: FoodQuantitySourceSpans = {};
  const measure = readQuantity(prefix, units, true, slots);
  if (measure.value === null || !Number.isFinite(measure.value) || measure.value <= 0 ||
      measure.unit === null || measure.name || measure.uncertain || measure.governedAlias ||
      slots.quantity?.start !== 0 || slots.quantity.end !== prefix.length) return undefined;
  const first = marker.index + marker[0].length;
  const rest = suffix.text.slice(first);
  const separators = [...rest.matchAll(/[ \t]+[Oo][Uu][ \t]+[Pp][Aa][Rr][Aa][ \t]+/gu)];
  if (!separators.length || separators.length >= FOOD_CONTRACT_LIMITS.observations) return undefined;
  const ownerMentions: Segment[] = [];
  let start = 0;
  for (const separator of [...separators, { index: rest.length, 0: "" }]) {
    const name = rest.slice(start, separator.index);
    if (name.length > FOOD_CONTRACT_LIMITS.nameText || !lexicalName.test(name) ||
        foldFoodSurface(name).split(/[^\p{L}\p{M}\p{N}]+/u).some(word =>
          ["e", "ou", "para", "com", "sem", "nao", "nem", "nunca", "mais"].includes(word))) return undefined;
    const at = suffix.start + first + start;
    ownerMentions.push({ text: name, start: at, end: at + name.length });
    start = separator.index + separator[0].length;
  }
  return { operator, ownerMentions, measureSpan: { start: suffix.start, end: suffix.start + prefix.length },
    value: measure.value, unit: measure.unit };
}

/** Internal slots of the same material splitter. Never an alternate wire. */
export type NaturalMaterialOwner = {
  scope: Segment;
  name: Segment;
  terminal?: NonNullable<TerminalUnboundMetricScope["literal"]>;
  amount?: WrittenClarificationPrefix["measure"];
};
export type NaturalMaterialConstituent = {
  operator: Segment;
  ingredient: Segment;
  measure?: WrittenClarificationPrefix["measure"];
  negated: boolean;
};
export type NaturalMaterialSlots =
  | { owner: NaturalMaterialOwner; constituents: NaturalMaterialConstituent[] }
  | { increment: PendingIncrementCue };

export type MaterialSegmentSyntax = {
  measure: ExplicitIngredientMeasure | null;
  negation: ExplicitIngredientNegation | null;
  affirmation?: ExplicitIngredientAffirmation;
  materialOperator: boolean;
  continuation: boolean;
  withheldScope?: Span;
  possibleLateVetoScope?: Span;
  pendingIncrement?: PendingIncrementCue;
  ambiguousCommaWritten?: WrittenClarificationPrefix;
  natural?: NaturalMaterialSlots;
  terminalConstituentMeasure?: { owner: Segment; constituent: Segment; operator: Segment; measure: WrittenClarificationPrefix["measure"]; unitLiteral: string };
};

/** Segmentação por offsets UTF-16 do ORIGINAL, sem split sobre vírgula decimal.
 * Protected phrases come exclusively from the already authorized S2 snapshot.
 */
export function splitFoodSurface(
  text: string, governedUnits: readonly GovernedUnitAlias[] = [],
  protectedTerms: readonly string[] = [],
  material?: MaterialSegmentSyntax[],
  pendingIncrementMode?: PendingIncrementMode,
  proveUnmeasuredAffirmation = false,
  context?: Pick<SpokenMetricContext, "hasExactWholeRole" | "boundarySurface">,
): Segment[] {
  // Keep the historical route predicates independent of material-only evidence.
  // The caller may carry a wider internal context at runtime than its Pick type.
  const spokenContext: SpokenMetricContext = { protectedTerms,
    hasExactWholeRole: context?.hasExactWholeRole, boundarySurface: context?.boundarySurface };
  const naturalRole = material && pendingIncrementMode?.proveNaturalNominal && !text.includes(";") &&
    !/[\r\n]/u.test(text) ? pendingIncrementMode.proveNaturalNominal : undefined;
  const mayHaveSpoken = new RegExp("(?:^|\\s)" + spokenDecimalMarker + spokenDecimalMarkerBoundary, "iu").test(text);
  const readScopedQuantity = (source: string, requireExplicitUnit = false, slots?: FoodQuantitySourceSpans) =>
    readQuantity(source, governedUnits, requireExplicitUnit, slots, spokenContext);
  // A comma before a recognized material attribute belongs to the prior food.
  // Restrict the grammar to qualifiers understood by this LCL; new unknown
  // tokens are not silently consumed as food identity or a modifier.
  // In the opt-in material grammar punctuation does not hide an operator.
  // Consult the same applicable S2 protected phrases with raw UTF-16 offsets.
  const rawOperators = material ? [...text.matchAll(
    /(?<![\p{L}\p{M}\p{N}])(?:(?<ingredient>com)|sem|(?<increment>mais))(?![\p{L}\p{M}\p{N}])/giu,
  )] : [];
  const operatorsIn = (part: Segment) => rawOperators.filter(match =>
    match.index >= part.start && match.index + match[0].length <= part.end &&
    !protectedConjunctions(part, protectedTerms, foldFoodSurface(match[0])).has(match.index - part.start));
  // A natural boundary is only a candidate until all neighboring original
  // scopes have independently complete nominal/metric/operator witnesses.
  // Reuse the exact quantity production; punctuation never supplies a role.
  const naturalOwner = (scope: Segment): NaturalMaterialOwner | null => {
    if (!naturalRole || hasProtectedPhrase(scope.text, protectedTerms)) return null;
    if (naturalRole(scope.text)) return { scope, name: scope };
    if (pendingIncrementMode?.hasNaturalLexicalEntry?.(scope.text)) return null;
    const slots: FoodQuantitySourceSpans = { readTerminalMetricScope: true };
    readQuantity(scope.text, governedUnits, true, slots, { ...spokenContext, naturalNominalRole: naturalRole });
    const terminal = slots.terminalMetricScope?.literal;
    if (terminal && naturalRole(terminal.prefix.text)) {
      const absolute = <T extends Segment>(part: T): T =>
        ({ ...part, start: scope.start + part.start, end: scope.start + part.end });
      return { scope, name: absolute(terminal.prefix), terminal, amount: absolute(terminal.measure) };
    }
    // Prefix measure and a complete original nominal, using the same
    // quantity reader and no reformatting. Only explicit physical units.
    const prefixSlots: FoodQuantitySourceSpans = {};
    const amount = readScopedQuantity(scope.text, true, prefixSlots);
    const { name, quantity } = prefixSlots;
    const unit = WRITTEN_MEASURE_UNITS.find(item => item === amount.unit);
    if (!name || !quantity || quantity.start !== 0 || name.end !== scope.text.length ||
        !unit || amount.value === null || !Number.isFinite(amount.value) || amount.value <= 0 || amount.uncertain || amount.governedAlias ||
        !naturalRole(scope.text.slice(name.start, name.end)) ||
        !/^[ \t]+(?:[Dd][Ee][ \t]+)?$/u.test(scope.text.slice(quantity.end, name.start))) return null;
    const metric = trimSpan(text, scope.start + quantity.start, scope.start + quantity.end);
    const nominal = trimSpan(text, scope.start + name.start, scope.start + name.end);
    const witness: FoodQuantitySourceSpans = { isolatedPhysicalMetric: true };
    const exact = metric && readQuantity(metric.text, governedUnits, true, witness);
    if (!metric || !nominal || !exact || exact.value !== amount.value || exact.unit !== unit ||
        exact.uncertain || exact.name || exact.governedAlias || witness.inexactPhysicalMetric ||
        witness.quantity?.start !== 0 || witness.quantity.end !== metric.text.length ||
        !isLosslessTerminalLiteral(metric.text, amount.value, witness.spokenDecimalMetric === true)) return null;
    return { scope, name: nominal, amount: { ...metric, value: amount.value, unit } };
  };
  const naturalSlots = (part: Segment): NaturalMaterialSlots | null => {
    if (!naturalRole || hasProtectedPhrase(part.text, protectedTerms) ||
        enclosingIndefiniteRanges(text).some(range => range.start < part.end && part.start < range.end)) return null;
    const ops = operatorsIn(part);
    if (!ops.length) {
      const owner = naturalOwner(part);
      return owner ? { owner, constituents: [] } : null;
    }
    if (ops.length !== 1 || pendingIncrementMode?.hasNaturalLexicalEntry?.(part.text)) return null;
    const op = ops[0], operator = { text: op[0], start: op.index, end: op.index + op[0].length };
    const suffix = trimSpan(text, operator.end, part.end);
    if (!suffix || !/^[ \t]+$/u.test(text.slice(operator.end, suffix.start))) return null;
    if (literalMore.test(operator.text)) {
      if (operator.start !== part.start || !naturalRole(suffix.text)) return null;
      return { increment: { operator, ingredient: suffix, measureSpan: null, value: null, unit: null } };
    }
    const ownerSurface = trimSpan(text, part.start, operator.start);
    if (!ownerSurface || !/^[ \t]+$/u.test(text.slice(ownerSurface.end, operator.start))) return null;
    const owner = naturalOwner(ownerSurface);
    if (!owner) return null;
    const negated = /^sem$/iu.test(operator.text);
    if (!negated && !/^com$/iu.test(operator.text)) return null;
    const single = naturalOwner(suffix);
    const separators = [...suffix.text.matchAll(/[ \t]+[Ee][ \t]+/gu)]
      .filter(match => !protectedConjunctions(suffix, protectedTerms).has(match.index + match[0].search(/\S/u)));
    const constituents: NaturalMaterialConstituent[] = [];
    let offset = 0, connector = operator;
    if (!negated && separators.length) {
      for (const mark of [...separators, { index: suffix.text.length, 0: "" }]) {
        const member = trimSpan(text, suffix.start + offset, suffix.start + mark.index);
        const ingredient = member && naturalOwner(member);
        if (!ingredient || ingredient.amount) { constituents.length = 0; break; }
        constituents.push({ operator: connector, ingredient: ingredient.name, negated: false });
        if (mark[0]) {
          const start = suffix.start + mark.index + mark[0].search(/\S/u);
          connector = { text: text.slice(start, start + 1), start, end: start + 1 };
          offset = mark.index + mark[0].length;
        }
      }
      // A complete whole governed suffix competing with its members is ambiguity.
      if (constituents.length && (single || pendingIncrementMode?.hasNaturalLexicalEntry?.(suffix.text))) return null;
    }
    if (constituents.length) return { owner, constituents };
    if (!single || (negated && single.amount)) return null;
    return { owner, constituents: [{ operator, ingredient: single.name, negated,
      ...(single.amount ? { measure: single.amount } : {}) }] };
  };
  const incompleteSpokenScope = (part: Segment) => {
    if (!mayHaveSpoken) return false;
    const checked = (surface: string) => {
      const slots: FoodQuantitySourceSpans = {};
      const raw = spokenContext.boundarySurface?.(surface) ?? surface;
      const parsed = readScopedQuantity(raw, false, slots);
      if (naturalRole && slots.spokenDecimalCandidate === true && parsed.uncertain) {
        const isolated: FoodQuantitySourceSpans = { isolatedPhysicalMetric: true };
        const exact = readQuantity(raw, governedUnits, true, isolated, spokenContext);
        if (exact.value !== null && !exact.uncertain && !exact.name &&
            isolated.quantity?.start === 0 && isolated.quantity.end === raw.length) return false;
      }
      return slots.spokenDecimalCandidate === true && parsed.uncertain;
    };
    if (checked(part.text)) return true;
    // The existing material operator's suffix may itself contain the
    // incomplete amount. Do not manufacture an independent sibling of it.
    const operators = operatorsIn(part);
    const op = operators.length === 1 ? operators[0] : undefined;
    if (!op?.groups?.ingredient) return false;
    const suffix = trimSpan(text, op.index + op[0].length, part.end);
    return suffix !== null && checked(suffix.text);
  };
  // Balanced source groups do not introduce an independent food boundary
  // in material mode. An inner separator cannot leak the tail as a sibling.
  const groupingDepthDelta = new Int32Array(rawOperators.length ? text.length + 1 : 0);
  if (groupingDepthDelta.length) {
    const groups: { at: number; pair: number }[] = [];
    for (const match of text.matchAll(/[()[\]{}]/gu)) {
      const openingPair = "([{".indexOf(match[0]);
      if (openingPair >= 0) groups.push({ at: match.index, pair: openingPair });
      else if (groups.at(-1)?.pair === ")]}".indexOf(match[0])) {
        const opening = groups.pop()!;
        groupingDepthDelta[opening.at + 1]++;
        groupingDepthDelta[match.index]--;
      } else groups.length = 0;
    }
    for (let i = 1; i < groupingDepthDelta.length; i++) groupingDepthDelta[i] += groupingDepthDelta[i - 1];
  }
  let materialScope = false;
  const segments: Segment[] = [];
  const hardStops: number[] = [];
  let start = 0;
  const cut = (end: number, next: number) => {
    const segment = trimSpan(text, start, end);
    if (segment) segments.push(segment);
    start = next;
  };
  for (let i = 0; i < text.length; i++) {
    if (groupingDepthDelta[i] > 0) continue;
    const char = text[i];
    const naturalPeriod = !!naturalRole && char === "." &&
      (i + 1 === text.length || /[ \t]/u.test(text[i + 1]));
    const hard = char === ";" || char === "\n";
    const soft = softListDelimiterCharacters.includes(char);
    if (hard && material) hardStops.push(i);
    const betweenDigits = (char === "," || char === "/") &&
      /\d/u.test(text[i - 1] ?? "") && /\d/u.test(text[i + 1] ?? "");
    // A soft punctuation boundary cannot rehabilitate the tail of an
    // incomplete spoken decimal as an independent amount.
    if (!hard && !betweenDigits && soft) {
      const left = trimSpan(text, start, i);
      if (left && incompleteSpokenScope(left)) continue;
    }
    if (material && soft && !betweenDigits) {
      const left = trimSpan(text, start, i);
      materialScope ||= left !== null && operatorsIn(left).length > 0;
    }
    // A slash or plus can continue a material clause, but never cuts a slash
    // fraction or restructures V2. Semicolon/newline end that scope.
    if (hard || naturalPeriod || !betweenDigits && soft && (char === "," || materialScope ||
        naturalRole !== undefined && char === "/")) {
      cut(i, i + 1);
      if (hard) materialScope = false;
    }
  }
  cut(text.length, text.length);
  const coalesced: Segment[] = [];
  for (const segment of segments) {
    const previous = coalesced.at(-1);
    const amount = readScopedQuantity(segment.text);
    const delimiter = text.slice(previous?.end ?? 0, segment.start);
    const comma = /^\s*,\s*$/u.test(delimiter);
    // Coordinators may follow comma, semicolon, CRLF or newline. Never infer
    // a delimiter from normalized text: all spans remain in the raw source.
    const listBoundary = /^[\s,;\r\n]+$/u.test(delimiter) && /[,;\r\n]/u.test(delimiter) ||
      Boolean(material && /^[ \t,\/+]+$/u.test(delimiter) && /[\/+]/u.test(delimiter));
    // A comma can delimit a meal destination, not necessarily a new food.
    // Preserve it in the original span; foodOnlySpan owns removing framing.
    const meal = "(?:caf[eé] da manh[aã]|almo[cç]o|jantar|lanche)";
    const mealFraming = new RegExp("^(?:no|na)\\s+" + meal + "$", "iu");
    // Comma-delimited command/destination framing must be joined to a real
    // quantity-led food before foodOnlySpan removes the command. Otherwise
    // "Registrar no almoco, 2 ovos" manufactures a phantom food.
    const commandFraming = new RegExp(
      "^(?:(?:adicionar|registrar|anotar|comi|consumi)(?:\\s+(?:(?:ao|no|na)\\s+" + meal + "))?" +
        "|(?:no|na)\\s+" + meal + "\\s+(?:comi|consumi))$", "iu",
    );
    const trailingMeal = new RegExp("^(?:(?:ao|no|na)\\s+|para\\s+(?:o|a)\\s+)" + meal + "$", "iu");
    const followingFood = amount.value !== null && amount.name.trim().length > 0;
    // With an explicit meal action, a counted quantity is not required to
    // know that the comma belongs to framing rather than to another food.
    const followingMealAction = /^(?:comi|consumi)\s+\S/iu.test(segment.text);
    const precedingFood = previous ? readScopedQuantity(previous.text) : null;
    const continuesMaterial = material && previous && operatorsIn(previous).length > 0;
    const attachment = naturalRole && previous && comma && naturalRole(previous.text)
      ? trimSpan(text, previous.start, segment.end) : null;
    const naturalAttachment = attachment !== null && naturalSlots(attachment) !== null;
    if (previous && comma && !continuesMaterial && (naturalAttachment ||
      // A-019: ", sem açúcar" / ", cozidos" extend the preceding food.
      // This never crosses a semicolon/newline, another actual food, or a bare
      // meal destination; the original comma stays inside the source span.
      (materialQualifier.test(segment.text) &&
        !mealFraming.test(previous.text) && !trailingMeal.test(previous.text) &&
        Boolean(precedingFood?.name.trim())) ||
      (amount.value !== null && amount.unit !== null && !amount.name &&
        precedingFood?.value === null) ||
      (mealFraming.test(previous.text) && (followingFood || followingMealAction)) ||
      (commandFraming.test(previous.text) && followingFood) ||
      (trailingMeal.test(segment.text) && precedingFood?.value !== null &&
        precedingFood?.value !== undefined && Boolean(precedingFood.name.trim()))
    )) {
      const merged = trimSpan(text, previous.start, segment.end);
      if (merged) coalesced[coalesced.length - 1] = merged;
    } else {
      // A standalone "e" after punctuation may coordinate the next food.
      // Its bytes stay in rawInput, but must not enter the next food's span.
      const coordinator = listBoundary && /^e\s+/iu.exec(segment.text);
      const following = coordinator
        ? trimSpan(text, segment.start + coordinator[0].length, segment.end)
        : null;
      const previousIsFood = previous && !mealFraming.test(previous.text) &&
        !trailingMeal.test(previous.text) && Boolean(precedingFood?.name.trim());
      if (previousIsFood && following) {
        if (materialQualifier.test(following.text)) {
          if (comma && !continuesMaterial) {
            // "iogurte, e sem lactose" is a qualifier continuation only
            // across comma, not a semicolon or line boundary.
            const merged = trimSpan(text, previous.start, segment.end);
            if (merged) coalesced[coalesced.length - 1] = merged;
          } else {
            coalesced.push(segment);
          }
        } else {
          coalesced.push(following);
        }
      } else {
        coalesced.push(segment);
      }
    }
  }
  const joined: Segment[] = [];
  for (const segment of coalesced) {
    if (naturalRole && naturalSlots(segment)) { joined.push(segment); continue; }
    // Protected brand/line phrases must be recognized before conjunction splitting.
    // A subsequent conjunction outside that phrase remains a list separator.
    const protectedOffsets = protectedConjunctions(segment, protectedTerms);
    // Do not split "fatia e meia", "um e meio" or phrases without a clear list boundary.
    const localMaterialScope = material && operatorsIn(segment).length > 0;
    const separator = /\s+e\s+(?=\S)/giu;
    // Both endpoints of an interval can be compound written numerals, so
    // connectors inside its quantitative prefix are not food separators.
    const intervalPrefix = new RegExp(
      "^(?:(?:de\\s+)?(?:" + quantityPattern + ")\\s+(?:a|ou|at[eé])\\s+(?:" + quantityPattern + ")" +
      "|entre\\s+(?:" + quantityPattern + ")\\s+e\\s+(?:" + quantityPattern + "))(?=\\s|$|\\p{L})", "iu",
    ).exec(segment.text);
    let offset = 0;
    let match: RegExpExecArray | null;
    while ((match = separator.exec(segment.text)) !== null) {
      if (intervalPrefix && separator.lastIndex <= intervalPrefix[0].length) continue;
      const conjunctionStart = match.index + match[0].search(/\S/u);
      if (groupingDepthDelta[segment.start + conjunctionStart] > 0 || protectedOffsets.has(conjunctionStart)) continue;
      const left = segment.text.slice(offset, match.index);
      const right = segment.text.slice(separator.lastIndex);
      const spokenScope = trimSpan(text, segment.start + offset, segment.start + match.index);
      if (spokenScope && incompleteSpokenScope(spokenScope)) continue;
      // Do not turn a second material qualifier into a new food.
      // The conjoined expression still belongs to the same observation.
      if (!localMaterialScope && materialQualifier.test(right)) continue;
      // "uma fatia e meia", "dois ovos e meio" and "um e meio copo"
      // are quantities; "2 ovos e meio copo de leite" has two food items.
      // In a chained list the first conjunction may be a terminal fraction:
      // "dois ovos e meio e banana" => ["dois ovos e meio", "banana"].
      // But "dois ovos e meio copo de leite" still contains two foods.
      const chainedHalf = /^(mei[ao])(?=\s+e\s+)/iu.exec(right);
      const isAttachedHalf = chainedHalf !== null &&
        readScopedQuantity(left + " e " + chainedHalf[1]).value !== null;
      // A composed written amount has an internal 'e' ("vinte e duas").
      const writtenTens = new RegExp("^(?:" + tensPattern + ")$", "iu");
      const writtenOnes = new RegExp("^(?:" + onesPattern + ")\\b", "iu");
      // Quantity may follow a command, meal framing or pictographic marker.
      // Read the terminal numeral words, not just the segment's first word.
      const composedAmount = new RegExp("(?:^|\\s)(?:" + tensPattern + ")$", "iu")
        .test(left.trim()) && writtenOnes.test(right);
      // Protect both connectors in 'cento e vinte e duas fatias', not just
      // the second one; a complete food-list conjunction remains splittable.
      const lowerNumber = new RegExp("^(?:" + underHundredPattern + ")\\b", "iu");
      const hundredsContinuation = new RegExp("(?:^|\\s)(?:" + hundredsPattern +
        ")(?:\\s+e\\s+(?:" + tensPattern + "))?$", "iu")
        .test(left.trim()) && lowerNumber.test(right);
      // A-022: "entre 2 e 3 ovos" is one uncertain quantity, not two foods.
      // Preserve the original UTF-16 span; do not protect an ordinary list.
      const rangeEnd = new RegExp("^(?:" + quantityPattern + ")(?=\\s|$|\\p{L})", "iu");
      const betweenBounds = new RegExp("(?:^|\\s)entre\\s+(?:" + quantityPattern + ")$", "iu")
        .test(left.trim()) && rangeEnd.test(right);
      // Written and numeric whole counts can take a following "e meio/meia".
      // Do not shield "2 ovos e meio copo": its left side is not a number.
      const leadingAmount = new RegExp("(?:^|\\s)(" + quantityPattern + ")$", "iu")
        .exec(left.trim());
      const leadingHalf = leadingAmount !== null &&
        Number.isInteger(parseNumber(leadingAmount[1])) && /^mei[ao]\b/iu.test(right);
      if (composedAmount || hundredsContinuation || isAttachedHalf || betweenBounds || leadingHalf ||
          /^mei[ao](?:\s+de\b|\s*$)/iu.test(right)) continue;
      const part = trimSpan(text, segment.start + offset, segment.start + match.index);
      if (part) joined.push(part);
      offset = separator.lastIndex;
    }
    const tail = trimSpan(text, segment.start + offset, segment.end);
    if (tail) joined.push(tail);
  }
  // The same splitter owns raw boundaries, constituents and any withheld tail.
  if (!material) return joined;
  if (naturalRole) {
    // Never treat punctuation alone as scope authority. A full partition
    // must have complete, independently proved members and original gaps.
    const slots = joined.map(naturalSlots);
    const edge = joined[0]?.start === text.length - text.trimStart().length &&
      /^[ \t.]*$/u.test(text.slice(joined.at(-1)?.end ?? 0)) &&
      text.slice(joined.at(-1)?.end ?? 0).trim().length <= 1;
    const gaps = joined.every((part, i) => {
      if (i === 0) return true;
      const gap = text.slice(joined[i - 1].end, part.start);
      if (!/^[ \t]*[,/.][ \t]*$/u.test(gap)) return false;
      const before = slots[i - 1], after = slots[i];
      if (!before || !after) return false;
      // A short nominal followed by a period may be an abbreviation; an
      // unmeasured comma-only pair may be apposition. Neither is authority.
      if (gap.includes(".") && "owner" in before && !before.owner.amount &&
          !before.constituents.length && /(?:^|\s)\p{L}{1,3}$/u.test(before.owner.name.text)) return false;
      if (gap.includes(",") && "owner" in before && "owner" in after &&
          !before.owner.amount && !after.owner.amount && !before.constituents.length &&
          !after.constituents.length) return false;
      return true;
    });
    if (joined.length >= 2 && edge && gaps && slots.every(slot => slot !== null)) {
      material.push(...slots.map(slot => ({ measure: null, negation: null,
        materialOperator: true, continuation: false, natural: slot! })));
      return joined;
    }
    // An ambiguous partition is retained whole, not reinterpreted as
    // independent foods or accepted through a historical soft split.
    if (segments.length < 2) return [];
    const scope = trimSpan(text, 0, text.length);
    if (!scope) return [];
    material.push({ measure: null, negation: null, materialOperator: true,
      continuation: false, withheldScope: { start: scope.start, end: scope.end } });
    return [scope];
  }

  // Delimitation remains historical above. Only material evidence may use
  // the new conflict witness; an adjacent bare measure cannot regain an
  // independent owner after that measured scope has been withheld.
  const materialContext: SpokenMetricContext = { ...spokenContext, materialMetricPeriodGuard: true };
  const readMaterialQuantity = (source: string, requireExplicitUnit = false, slots?: FoodQuantitySourceSpans) =>
    readQuantity(source, governedUnits, requireExplicitUnit, slots, materialContext);
  const withheldPeriodScopes = new Map<Segment, Span>();
  for (let i = 0; i + 1 < joined.length; i++) {
    const previous = joined[i], next = joined[i + 1];
    const gap = text.slice(previous.end, next.start);
    if (!/^[ \t]*,[ \t]*(?:e[ \t]+)?$/iu.test(gap) && !/^[ \t]+e[ \t]+$/iu.test(gap)) continue;
    const slots: FoodQuantitySourceSpans = {};
    const bare = readMaterialQuantity(next.text, true, slots);
    if (bare.value === null || bare.unit === null || bare.name || bare.uncertain || bare.governedAlias ||
        slots.quantity?.start !== 0 || slots.quantity.end !== next.text.length) continue;
    const previousSlots: FoodQuantitySourceSpans = {};
    readMaterialQuantity(spokenContext.boundarySurface?.(previous.text) ?? previous.text, false, previousSlots);
    if (!previousSlots.materialMetricPeriodConflict) continue;
    const scope = { start: previous.start, end: next.end };
    withheldPeriodScopes.set(previous, scope);
    withheldPeriodScopes.set(next, scope);
  }

  // Decide which *existing* hard blocks lack an independent observation
  // before a soft split or quantity alternative can manufacture one.
  const withheldBlocks = new Map<number, Span>();
  const terminalOrphans = new Set<number>();
  const overBudgetParts = new Set<Segment>();
  const hardBlocks = [...hardStops, text.length].map((end, i) =>
    trimSpan(text, i === 0 ? 0 : hardStops[i - 1] + 1, end));
  let blockIndex = 0;
  for (const part of joined) {
    while (part.start > (hardStops[blockIndex] ?? text.length)) blockIndex++;
    const block = hardBlocks[blockIndex];
    if (!block || part.start < block.start || part.end > block.end) continue;
    const slots: FoodQuantitySourceSpans = {};
    const parsed = readScopedQuantity(part.text, false, slots);
    if (parsed.governedAlias?.unit === null &&
        parsed.governedAlias.candidates.length > FOOD_CONTRACT_LIMITS.alternatives) {
      overBudgetParts.add(part); // Let the existing builder report its limit.
      continue;
    }
    if (slots.orphanedGovernedUnit) {
      withheldBlocks.set(blockIndex, { start: block.start, end: block.end });
      if (part.end === block.end) terminalOrphans.add(blockIndex);
    }
  }
  const deContinuationAfter = (i: number) => {
    const from = hardBlocks[i];
    let next = i + 1;
    while (next < hardBlocks.length && !hardBlocks[next]) next++;
    const to = hardBlocks[next];
    // Do not rejoin lines or promote their meaning. Only an explicit 'de'
    // at the start of the next nonempty line block can share the omission;
    // a semicolon in the original gap still establishes independence.
    return from && to && /^de(?:[ \t]+|$)/iu.test(to.text) &&
      /^[ \t\r]*\n[ \t\r\n]*$/u.test(text.slice(from.end, to.start)) ? next : null;
  };
  for (const i of terminalOrphans) {
    const next = deContinuationAfter(i);
    if (next !== null) {
      const to = hardBlocks[next]!;
      withheldBlocks.set(next, { start: to.start, end: to.end });
    }
  }

  // A hard cut inside speech or unbalanced grouping is not an authority boundary.
  // Keep this provenance scan local to the indefinite diagnostic. It does
  // not reinterpret segmentation, materialize speech, or alter v1.
  const enclosedRanges = pendingIncrementMode?.allowUnquantified || proveUnmeasuredAffirmation
    ? enclosingIndefiniteRanges(text) : [];
  const indefiniteBlockedBlocks = new Set<number>();
  if (pendingIncrementMode?.allowUnquantified) {
    for (const [i, scope] of hardBlocks.entries()) {
      if (!scope || indefiniteScopeBlocked(scope, enclosedRanges)) {
        indefiniteBlockedBlocks.add(i);
      }
    }
  }
  const parts: Segment[] = [];
  const ambiguousAffirmationBlocks = proveUnmeasuredAffirmation ? new Map<number, Span>() : null;
  // A label is not a catch-all for whatever follows a measured ingredient.
  // Accept only words joined by ordinary spacing or intra-word punctuation.
  const lexicalName = new RegExp("^" + nominalWordPattern + "(?:[ \\t]+" + nominalWordPattern + ")*$", "u");
  const startsWithNumber = new RegExp("^(?:[0-9¼½¾]|(?:" + writtenPattern + ")(?=\\s|$))", "iu");
  let stopIndex = 0;
  let block = trimSpan(text, 0, hardStops[0] ?? text.length);
  const negationOperator = /^sem$/iu;
  const hasNegationOperator = (scope: Segment | null) =>
    scope !== null && operatorsIn(scope).some(match => negationOperator.test(match[0]));
  let blockHasNegation = hasNegationOperator(block);
  const protectedDiagnosticOffsets = (scope: Segment | null) => pendingIncrementMode?.allowUnquantified && scope && protectedTerms.length
    ? { increment: protectedConjunctions(scope, protectedTerms, "mais", true),
        coordination: protectedConjunctions(scope, protectedTerms, "e", true) } : null;
  let indefiniteProtected = protectedDiagnosticOffsets(block);
  for (const part of joined) {
    while (part.start > (hardStops[stopIndex] ?? text.length)) {
      const start = hardStops[stopIndex++] + 1;
      block = trimSpan(text, start, hardStops[stopIndex] ?? text.length);
      blockHasNegation = hasNegationOperator(block);
      indefiniteProtected = protectedDiagnosticOffsets(block);
    }
    const operators = operatorsIn(part);
    const ingredientConnectors = operators.filter(match => /^com$/iu.test(match[0]));
    const previous = parts.at(-1);
    const gap = previous ? text.slice(previous.end, part.start) : "";
    const continuation = /^[ \t]+e[ \t]+$/iu.test(gap) ||
      /^[ \t,\/+]*(?:e[ \t]+)?$/iu.test(gap) && /[,\/+]/u.test(gap);
    // A soft split is not proof of the scope of a local operator.
    // Require one complete hard-bounded clause around "sem" or opt-in "com".
    let negation: ExplicitIngredientNegation | null = null;
    let affirmation: ExplicitIngredientAffirmation | undefined;
    const op = operators.length === 1 ? operators[0] : null;
    const affirmative = proveUnmeasuredAffirmation && op !== null && ingredientConnectors[0] === op;
    if (op && block?.start === part.start && block.end === part.end &&
        (negationOperator.test(op[0]) || affirmative) && !groupingDepthDelta[op.index] &&
        /[ \t]/u.test(text[op.index - 1] ?? "") &&
        /[ \t]/u.test(text[op.index + op[0].length] ?? "")) {
      const operator = { text: op[0], start: op.index, end: op.index + op[0].length };
      const owner = trimSpan(text, part.start, operator.start);
      const ingredient = trimSpan(text, operator.end, part.end);
      const ownerSlots: FoodQuantitySourceSpans = {};
      const parsedOwner = owner && readScopedQuantity(owner.text, false, ownerSlots);
      const pendingName = ownerSlots.nameAfterConflictingUnit;
      if (owner && parsedOwner && ingredient && ingredient.text.length <= FOOD_CONTRACT_LIMITS.nameText &&
          // The quantity reader already owns the exact measured prefix. What
          // remains must be one local nominal slot, not a command or a list.
          simpleName.test(pendingName ? owner.text.slice(pendingName.start, pendingName.end) : parsedOwner.name) &&
          !/[()[\]{}]/u.test(owner.text) &&
          !/(?<![\p{L}\p{M}\p{N}])ou(?![\p{L}\p{M}\p{N}])/iu.test(owner.text) &&
          simpleName.test(ingredient.text) && !startsWithNumber.test(ingredient.text.split(/\p{Pd}/u)[0]) &&
          !/^(?:e|ou|zero|nada|nenhum[ao]?|qualquer)$/iu.test(ingredient.text) &&
          recognizedUnit(ingredient.text) === null &&
          !readScopedQuantity(ingredient.text).uncertain &&
          !governedUnits.some(entry => foldFoodSurface(entry.term) === foldFoodSurface(ingredient.text))) {
        if (affirmative) {
          if (!pendingName && deContinuationAfter(stopIndex) === null &&
              !indefiniteScopeBlocked(part, enclosedRanges) &&
              !hasProtectedPhrase(part.text, protectedTerms)) {
            affirmation = { owner, ingredient, operator, assertedPresent: true };
          }
        } else {
          negation = { owner, ingredient, operator, ...(pendingName && { conflictingGovernedOwner: {
            start: owner.start + pendingName.start, end: owner.start + pendingName.end,
          } }) };
        }
      }
    }
    let found: { measure: ExplicitIngredientMeasure; remainder: Segment | null } | null = null;
    bindMeasure: {
      const connectors = ingredientConnectors.filter(match =>
        /\s/u.test(text[match.index - 1] ?? "") &&
        /\s/u.test(text[match.index + match[0].length] ?? ""));
      if (operators.length !== 1 || connectors.length !== 1) break bindMeasure;
      const connector = connectors[0].index;
      const owner = trimSpan(text, part.start, connector);
      const suffix = trimSpan(text, connector + 3, part.end);
      if (!owner || !suffix || /(?<![\p{L}\p{M}\p{N}])ou(?![\p{L}\p{M}\p{N}])/iu.test(owner.text)) break bindMeasure;

      const parsed = readMaterialQuantity(suffix.text, true);
      if (parsed.value === null || parsed.unit === null || parsed.uncertain ||
          !parsed.servingText || !parsed.name || !suffix.text.endsWith(parsed.name) ||
          !suffix.text.startsWith(parsed.servingText)) break bindMeasure;
      const ingredientStart = suffix.end - parsed.name.length;
      // Inspect the earliest candidate only. If the quantity grammar cannot
      // prove it exact, a later number must not be used to cut an interval or
      // leave an implicit quantity inside the first ingredient label.
      const nameSearch = parsed.name.slice(0, FOOD_CONTRACT_LIMITS.nameText + 2);
      const second = [...nameSearch.matchAll(/(?:^|\s)(?=\S)/gu)].find(match =>
        startsWithNumber.test(parsed.name.slice(match.index + match[0].length)));
      const remainder = second
        ? trimSpan(text, ingredientStart + second.index + second[0].length, suffix.end) : null;
      if (remainder) {
        const nested = readScopedQuantity(remainder.text, true);
        if (nested.value === null || nested.unit === null || nested.uncertain) break bindMeasure;
      }
      // R4-only: a letter before '.' alone cannot prove a nominal role.
      // Reuse the existing supported clarification nominal forms;
      // do not cut a protected terminal spelling or expression.
      let terminalPeriod = false;
      if (pendingIncrementMode?.retainWrittenMeasure && !second &&
          suffix.text.endsWith(".") && /^\s*$/u.test(text.slice(suffix.end)) &&
          (isWrittenClarificationNominal(parsed.name.slice(0, -1)) ||
            pendingIncrementMode.proveTerminalNominal?.(parsed.name.slice(0, -1)) === true)) {
        const terminalScope = foldFoodSurface(part.text);
        terminalPeriod = !protectedTerms.some(term => {
          const protectedSurface = foldFoodSurface(term);
          return protectedSurface.endsWith(".") &&
            (terminalScope === protectedSurface || terminalScope.endsWith(" " + protectedSurface));
        });
      }
      const ingredient = trimSpan(text, ingredientStart, second
        ? ingredientStart + second.index : suffix.end - (terminalPeriod ? 1 : 0));
      if (!ingredient || ingredient.text.length > FOOD_CONTRACT_LIMITS.nameText ||
          !lexicalName.test(ingredient.text) ||
          // An unpunctuated second amount only leaves an unambiguous boundary
          // after a single intact name token. Do not guess whether preceding
          // words belong to the term or introduce the next quantity.
          (second && !simpleName.test(ingredient.text)) ||
          /(?<![\p{L}\p{M}\p{N}])(?:e|ou|com|sem|mais)(?![\p{L}\p{M}\p{N}])/iu.test(ingredient.text)) break bindMeasure;
      const measureEnd = suffix.start + parsed.servingText.replace(/\s+de$/iu, "").length;
      if (measureEnd >= ingredient.start ||
          !/^\s+(?:de\s+)?$/iu.test(text.slice(measureEnd, ingredient.start))) break bindMeasure;
      found = {
        measure: { owner, ingredient, measureSpan: { start: suffix.start, end: measureEnd },
          value: parsed.value, unit: parsed.unit },
        remainder,
      };
    }
    // In the opt-in only, a split can expose a possible owner before an
    // unproved "com" clause. Retain the whole block unless the canonical
    // measured constituent above actually proved the clause.
    if (ambiguousAffirmationBlocks && block && !found &&
        (block.start !== part.start || block.end !== part.end) &&
        ingredientConnectors.length > 0) {
      ambiguousAffirmationBlocks.set(stopIndex, { start: block.start, end: block.end });
    }
    const withheldScope = overBudgetParts.has(part) ? undefined :
      withheldBlocks.get(stopIndex) ?? withheldPeriodScopes.get(part);
    let pendingIncrement: PendingIncrementCue | undefined;
    const incrementToken = op?.groups?.increment;
    if (pendingIncrementMode && !withheldScope && !found && !negation && op &&
        // The broad Unicode scanner can recognize case-folding lookalikes;
        // this profile promises the literal Portuguese operator only.
        incrementToken && /^[\x00-\x7f]+$/u.test(incrementToken) &&
        op.index === part.start && !groupingDepthDelta[op.index] &&
        block?.start === part.start && block.end === part.end &&
        deContinuationAfter(stopIndex) === null) {
      const operatorEnd = op.index + op[0].length;
      const suffix = trimSpan(text, operatorEnd, part.end);
      if (suffix && /^[ \t]+$/u.test(text.slice(operatorEnd, suffix.start))) {
        const slots: FoodQuantitySourceSpans = {};
        const amount = readScopedQuantity(suffix.text, true, slots);
        // The same reader must consume the whole explicit quantity: no
        // trailing 'de', name, interpreted owner, or fallback implicit unit.
        // This proof is text/transcription only: no promoted governed
        // unit alias whose canonical meaning would need separate evidence.
        if (amount.value !== null && amount.unit !== null && !amount.name && !amount.uncertain &&
            !amount.governedAlias &&
            slots.quantity?.start === 0 && slots.quantity.end === suffix.text.length) {
          pendingIncrement = {
            operator: { start: op.index, end: operatorEnd, text: op[0] },
            measureSpan: { start: suffix.start, end: suffix.end },
            value: amount.value, unit: amount.unit,
          };
        } else if (pendingIncrementMode.allowExplicitOwnerAlternatives &&
            !enclosedRanges.some(range => range.start < part.end && range.end > part.start) &&
            !hasProtectedPhrase(part.text, protectedTerms)) {
          pendingIncrement = readExplicitOwnerAlternatives(suffix,
            { start: op.index, end: operatorEnd, text: op[0] }, governedUnits, lexicalName);
        }
        if (!pendingIncrement && pendingIncrementMode?.allowUnquantified && !indefiniteBlockedBlocks.has(stopIndex) &&
            !indefiniteProtected?.increment.has(op.index - (block?.start ?? 0)) &&
            /^[Uu][Mm][ \t]+[Pp][Oo][Uu][Cc][Oo]$/u.test(suffix.text)) {
          // In this diagnostic dialect the isolated indefinite quantifier
          // establishes the operator, never a value, unit, target, or owner.
          pendingIncrement = {
            operator: { start: op.index, end: operatorEnd, text: op[0] },
            measureSpan: null, value: null, unit: null,
          };
        }
      }
    }
    if (pendingIncrementMode?.allowUnquantified && !indefiniteBlockedBlocks.has(stopIndex) && !pendingIncrement &&
        continuation && !withheldScope && !found && !negation && !blockHasNegation &&
        /^[ \t]+e[ \t]+$/iu.test(gap) && deContinuationAfter(stopIndex) === null) {
      // Only refine an existing coordinated residual. Neither a soft
      // separator nor the nominal prefix establishes an owner or measure.
      const more = operators.filter(m => m.groups?.increment && literalMore.test(m[0]));
      const cue = more.length === 1 ? more[0] : undefined;
      const eIndex = previous ? previous.end + gap.search(/[^ \t]/u) : -1;
      const contextualProtection = indefiniteProtected && block && cue &&
        (indefiniteProtected.increment.has(cue.index - block.start) ||
         indefiniteProtected.coordination.has(eIndex - block.start));
      if (cue && !groupingDepthDelta[cue.index] && !contextualProtection) {
        const end = cue.index + cue[0].length;
        const prefix = text.slice(part.start, cue.index);
        const connector = operators.length === 2 &&
          /^[Cc][Oo][Mm]$/u.test(operators[0][0]) &&
          operators[0].index + operators[0][0].length < cue.index &&
          /^[ \t]+$/u.test(text.slice(operators[0].index + operators[0][0].length, cue.index));
        const independentPrefix = !prefix && operators.length === 1;
        const localPrefix = connector && !/[()[\]{}"'“”]/u.test(prefix) &&
          !/(?<![\p{L}\p{M}\p{N}])(?:ou|sem)(?![\p{L}\p{M}\p{N}])/iu.test(prefix);
        const suffix = text.slice(end, part.end);
        const terminalPeriod = suffix.endsWith(".") && block?.end === part.end;
        const quantifier = terminalPeriod ? suffix.slice(0, -1) : suffix;
        if ((independentPrefix || localPrefix) && littleAmount.test(quantifier)) {
          const operator = { start: cue.index, end, text: cue[0] };
          const writtenPrefix = localPrefix && pendingIncrementMode.retainWrittenMeasure && hasWrittenClarificationContext(text, part) ?
            readWrittenClarificationPrefix(part, operator, governedUnits) : null;
          pendingIncrement = {
            operator, measureSpan: null, value: null, unit: null,
            ...(writtenPrefix ? { writtenPrefix } : {}),
          };
        }
      }
    }
    // This cue preserves original written slots; it cannot settle their owner.
    const scope = block?.text ?? part.text;
    const ambiguousCommaWritten = pendingIncrementMode?.retainWrittenMeasure &&
      /^[ \t]*,[ \t]*$/u.test(gap) && /^[ \t]*(?:;|$)/u.test(text.slice(part.end)) &&
      [...scope.matchAll(/(?<![0-9]),|,(?![0-9])/gu)].length === 1 &&
      operators.length === 0 && !withheldScope && !found && !blockHasNegation &&
      !indefiniteBlockedBlocks.has(stopIndex) && !groupingDepthDelta[part.start] &&
      deContinuationAfter(stopIndex) === null &&
      !hasProtectedPhrase(scope, protectedTerms) ? readWrittenMetricPhrase(part, governedUnits) : null;
    // P4 retains a physical occurrence only in a complete existing local
    // affirmative-constituent scope. The names below are syntax slots, not
    // assertions about either owner or ingredient. Legacy material vetoes
    // and the prefix-measured constituent retain precedence.
    let terminalConstituentMeasure: MaterialSegmentSyntax["terminalConstituentMeasure"];
    if (pendingIncrementMode?.terminalConstituentMetric === TERMINAL_CONSTITUENT_METRIC &&
        op && ingredientConnectors[0] === op && block?.start === part.start && block.end === part.end &&
        !found && !negation && !affirmation && !continuation && !withheldScope &&
        !pendingIncrement && !ambiguousCommaWritten && !blockHasNegation &&
        !indefiniteBlockedBlocks.has(stopIndex) && !groupingDepthDelta[op.index] &&
        deContinuationAfter(stopIndex) === null &&
        /[ \t]/u.test(text[op.index - 1] ?? "") &&
        /[ \t]/u.test(text[op.index + op[0].length] ?? "")) {
      const proof = readTerminalUnboundMetricSlots(text, part, governedUnits, protectedTerms)?.literal;
      const owner = trimSpan(text, part.start, op.index);
      const constituent = proof && trimSpan(text, op.index + op[0].length, proof.prefix.end);
      if (proof && owner && constituent && simpleName.test(owner.text) &&
          simpleName.test(constituent.text) &&
          !nonNominalWord.test(foldFoodSurface(owner.text)) &&
          !nonNominalWord.test(foldFoodSurface(constituent.text))) {
        terminalConstituentMeasure = { owner, constituent,
          operator: { text: op[0], start: op.index, end: op.index + op[0].length },
          measure: proof.measure, unitLiteral: proof.unitLiteral };
      }
    }
    const remainder = found?.remainder;
    const initial = remainder && found
      ? trimSpan(text, part.start, found.measure.ingredient.end) : part;
    if (!initial) continue;
    parts.push(initial);
    // Until the soft-scope case has typed candidates, don't present another
    // unproved fragment in the same negation block as an independent food.
    material.push({ measure: found?.measure ?? null, negation,
      ...(affirmation && !found ? { affirmation } : {}),
      materialOperator: operators.length > 0 || blockHasNegation, continuation, withheldScope, pendingIncrement,
      // Syntactic binding may still be vetoed by the governed lexicon. Keep
      // the hard-bounded source scope for the opt-in polarity diagnostic.
      ...(proveUnmeasuredAffirmation && found && block && !overBudgetParts.has(part)
        ? { possibleLateVetoScope: { start: block.start, end: block.end } } : {}),
      ...(ambiguousCommaWritten?.writtenNominal ? { ambiguousCommaWritten } : {}),
      ...(terminalConstituentMeasure ? { terminalConstituentMeasure } : {}) });
    if (remainder) {
      parts.push(remainder);
      material.push({ measure: null, negation: null, materialOperator: true, continuation: true, withheldScope });
    }
  }
  if (ambiguousAffirmationBlocks?.size) {
    let index = 0;
    for (const [i, part] of parts.entries()) {
      while (part.start > (hardStops[index] ?? text.length)) index++;
      const scope = ambiguousAffirmationBlocks.get(index);
      // Do not mask an explicit contract limit with a withheld observation.
      if (scope && !overBudgetParts.has(part)) material[i].withheldScope = scope;
    }
  }
  return parts;
}
