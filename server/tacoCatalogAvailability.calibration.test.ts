import { describe, expect, it } from "vitest";
import { getTacoCatalog } from "./tacoLookup";
import { parseNumber } from "../scripts/import-foods/csv";

// Diagnóstico da #1306, não é política de elegibilidade nem dados de produção.
// Fonte: TACO (NEPA/UNICAMP), 4ª edição, Tabela 1, números do alimento abaixo.
// https://nepa.unicamp.br/wp-content/uploads/sites/27/2023/10/taco_4_edicao_ampliada_e_revisada.pdf
// Os marcadores de fonte são observações independentes; não se inferem de zeros
// do JSON. Quando a fonte/catalogação mudar, revalidar esta correspondência.
const SOURCE_MARKERS = [
  { code: 450, slug: "taco-iogurte-sabor-abacaxi", raw: "*", meaning: "under-review" },
  { code: 457, slug: "taco-leite-de-vaca-desnatado-uht", raw: "*", meaning: "under-review" },
  { code: 458, slug: "taco-leite-de-vaca-integral", raw: "*", meaning: "under-review" },
  { code: 516, slug: "taco-sal-dietetico", raw: "NA", meaning: "not-applicable" },
  { code: 517, slug: "taco-sal-grosso", raw: "NA", meaning: "not-applicable" },
  { code: 591, slug: "taco-coco-verde-cru", raw: "*", meaning: "under-review" },
] as const;

const CORE_FIELDS = ["calories", "protein", "carbs", "fat"] as const;

describe("#1306: diagnóstico de disponibilidade na referência TACO", () => {
  it.each(SOURCE_MARKERS)("mantém o marcador $meaning da linha $code separado do zero", ({ slug, raw }) => {
    const rows = getTacoCatalog().filter((row) => row.slug === slug);
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row.source).toBe("taco");
    expect(CORE_FIELDS.map((field) => row[field])).toEqual([0, 0, 0, 0]);
    expect(parseNumber(raw)).toBeNaN();
  });

  it("detecta que o inventário de perfis com quatro zeros mudou", () => {
    const allZero = getTacoCatalog()
      .filter((row) => CORE_FIELDS.every((field) => row[field] === 0))
      .map((row) => row.slug)
      .sort();
    expect(allZero).toEqual(SOURCE_MARKERS.map(({ slug }) => slug).sort());
  });

  it("não confunde traço ou campo vazio com número no importador canônico", () => {
    expect(parseNumber("Tr")).toBeNaN();
    expect(parseNumber("")).toBeNaN();
  });

  it("preserva o zero medido de carboidrato da clara cozida (linha 486)", () => {
    const row = getTacoCatalog().find(
      (candidate) => candidate.slug === "taco-ovo-de-galinha-clara-cozida10minutos"
    );
    expect(row).toBeDefined();
    expect(row?.source).toBe("taco");
    expect(row?.carbs).toBe(parseNumber("0,0"));
    expect(row?.calories).toBeGreaterThan(0);
    expect(row?.protein).toBeGreaterThan(0);
  });
});
