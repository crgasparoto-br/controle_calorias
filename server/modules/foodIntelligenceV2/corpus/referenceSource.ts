import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { GoldenCorpus } from "./contracts";

/**
 * Verificação da **referência independente** de §4.1.8 e §17 contra a fonte
 * canônica real.
 *
 * Uma declaração de equivalência que só aponta uma string governada continua
 * sendo auto-atestada: o próprio corpus poderia inventar a seção. Aqui a
 * declaração é confrontada com os **bytes** da ADR canônica: cada `adrSection`
 * precisa existir como título no documento, e a versão do documento é fixada
 * por hash, de modo que qualquer mudança da fonte exige revalidação explícita.
 *
 * Este módulo lê arquivos e por isso é usado apenas pela verificação do corpus
 * (testes), nunca pelo runtime de medição.
 */

/** Caminho da fonte canônica, relativo à raiz do repositório. */
export const CANONICAL_REFERENCE_SOURCE = "adr-food-intelligence-resolver-v2";

export const CANONICAL_ADR_PATH =
  "docs/design-docs/adr-food-intelligence-resolver-v2.md";

/**
 * Hash SHA-256 da versão da ADR contra a qual as equivalências foram
 * declaradas. Alterar a ADR sem atualizar este pino **reprova** a verificação:
 * a referência precisa ser reexaminada, não herdada.
 */
// #1297: controlled V2-only migration (product decision 2026-12-29).
// Rechecked against prior pin 5c258410add8fa61326fce0b53fe49e6c10264214022d086d2068f421c6e8e1b:
// all 121 numbered headings retained; all 172 declared section references
// (20 distinct) exist. Only §9.3 among referenced sections changes, replacing
// the legacy comparison with direct independent evidence; the failure class,
// oracle, thresholds and cases are unchanged. Independent source audit also
// confirmed that §8.12.2 clarifies all four existing Gate A blockers without
// changing any of the 20 declared corpus sections in the corrected edition.
// CI remains required before integration.
// #1308/#1313: opt-in R6 lexical extension, only specification header and
// new unnumbered §4 subsection. Previous edition:
// ed482aba87929d96f3b0a258669ad213e23ff6fff1f1099ac59ec459e255e3f5.
// Explicit independent reference-source review is required before integration;
// no historic evidence, labels, declared references or criteria are changed.
// #1341/#1308/#1297: proportional technical acceptance, 2026-12-31.
// All numbered headings retained; changes limited to specification header,
// R5 ownership note and §20. No corpus labels, reference sections or
// learning/calibration holdout rules changed. Independent source review and
// CI are required before integration; this pin is not an acceptance result.
// #1341/#1298: opt-in terminal unbound metric conservation, 2027-01-01.
// Previous edition: 2cbc1bfece5da3be0c9430324bb4cc0c1f859a62f42d6ea7b2b288bd99bc8a5f.
// Rechecked 121 numbered headings and 172 declarations (20 distinct):
// all headings and the full text of every declared section are unchanged.
// The sole new subsection under unreferenced §4 uses exact literal evidence
// without owner attribution. No historical labels, sections, fixtures,
// outputs, or criteria are changed. Independent reference-source review and
// CI are required before integration; this pin is not an acceptance result.
// #1341/#1298: inactive canonical R4 composition, 2027-01-02.
// Previous edition: e8750f1dde65219e2bf53558414ef6804a401aeecf0df26b4cc0faf5c47730d6.
// Rechecked 121 numbered headings and 172 declarations (20 distinct);
// all headings and complete declared sections unchanged. The forward
// unnumbered §4 subsection records only the authorized inactive diagnostic.
// No historical corpus label, declared reference or acceptance changes.
// Independent reference-source review and CI remain required.
// #1341/#1298: synthetic transcript/material-relation complement, 2027-01-02.
// Previous edition: c86ecba2265101d1818e1dd957cdb6f0569996476ab9fe9dec4629648ee4ae58.
// All 121 numbered headings and full text of 20 sections in the unchanged
// 172 reference declarations retain exact bytes. Only the forward
// unnumbered §4 diagnostic subsection extends; no historic corpus credit.
// #1341/#1298: natural R4 composition complement, 2027-01-02.
// Previous edition: df964a1a7f8b633830eed7e01f896cc63eca6e6c74067e1c6d0516d947d24caa.
// 121 headings and all 20 sections of 172 declarations retain exact bytes.
// The forward unnumbered §4 diagnostic complement is not historic credit.
export const CANONICAL_ADR_SHA256 =
  "983bf21c021136fe6033ce9dfbc02fd0f8f27db95b7da44270e520e0c1bf6f6a";

export interface CanonicalReference {
  readonly path: string;
  readonly hash: string;
  /** Números de seção existentes como título, sem o símbolo `§`. */
  readonly sections: readonly string[];
}

function repositoryRoot(): string {
  // .../server/modules/foodIntelligenceV2/corpus/referenceSource.ts
  return resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
}

/** Lê a ADR canônica e extrai hash e títulos de seção. */
export function readCanonicalReference(rootDir?: string): CanonicalReference {
  const path = resolve(rootDir ?? repositoryRoot(), CANONICAL_ADR_PATH);
  const bytes = readFileSync(path);
  const text = bytes.toString("utf8");
  const sections = [
    ...new Set(
      [...text.matchAll(/^#{2,6}\s+(\d+(?:\.\d+)*)/gm)].map(match => match[1])
    ),
  ];
  return {
    path,
    hash: createHash("sha256").update(bytes).digest("hex"),
    sections,
  };
}

/** Seções declaradas pelo corpus, com o dono da declaração. */
export function declaredReferenceSections(
  corpus: GoldenCorpus
): { ownerId: string; declaredBy: string; section: string }[] {
  const declared: { ownerId: string; declaredBy: string; section: string }[] =
    [];
  for (const entry of corpus.cases) {
    if (!entry.equivalenceReference) continue;
    declared.push({
      ownerId: entry.caseId,
      declaredBy: entry.equivalenceReference.declaredBy,
      section: entry.equivalenceReference.adrSection.replace(/^§/, ""),
    });
  }
  for (const scenario of corpus.learningScenarios) {
    declared.push({
      ownerId: scenario.scenarioId,
      declaredBy: scenario.reference.declaredBy,
      section: scenario.reference.adrSection.replace(/^§/, ""),
    });
    // `adrSections` é declaração normativa como qualquer outra: apontar para
    // seção inexistente é drift, não nota livre.
    for (const section of scenario.adrSections) {
      declared.push({
        ownerId: scenario.scenarioId,
        declaredBy: "scenario.adrSections",
        section: section.replace(/^§/, ""),
      });
    }
  }
  for (const entry of corpus.cases) {
    for (const section of entry.adrSections) {
      declared.push({
        ownerId: entry.caseId,
        declaredBy: "case.adrSections",
        section: section.replace(/^§/, ""),
      });
    }
  }
  return declared;
}

/**
 * Seções declaradas que **não existem** na fonte canônica. Lista vazia é
 * ausência de divergência; qualquer item é declaração inventada.
 */
export function missingReferenceSections(
  corpus: GoldenCorpus,
  reference: CanonicalReference
): { ownerId: string; section: string }[] {
  const known = new Set(reference.sections);
  return declaredReferenceSections(corpus)
    .filter(item => !known.has(item.section))
    .map(item => ({ ownerId: item.ownerId, section: item.section }));
}
