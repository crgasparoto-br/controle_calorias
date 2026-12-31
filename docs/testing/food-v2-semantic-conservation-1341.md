# Experimento C1b — conservação semântica (issue #1341)

**Natureza:** protocolo e diagnóstico técnico reproduzível, **não** autorização de
rollout, gate nutricional ou aprovação independente. Fonte normativa:
`docs/design-docs/adr-food-intelligence-resolver-v2.md` §§4.1.2–4.1.8, 16–18;
evidência atual do corpus em `server/modules/foodIntelligenceV2/corpus/`.

> **Revisão vigente após integração em develop — 31/12/2026:** a ADR `2026-12-31-revisao-1341-aceite-proporcional-1` (§20) rege o aceite futuro. As seções abaixo registram os métodos e resultados das versões originais; consulte a seção final "Aceite C1b proporcional — revisão 31/12/2026" para o procedimento atual. Nenhum resultado histórico é promovido a PASS.

## Primeiro recorte do produtor material inativo

`comprehendFoodMaterialLanguage` opta pela revisão 3 na **mesma LCL**
S1/S2. Reutiliza a segmentação, a gramática de quantidades e o léxico
governado; não chama S3. Neste recorte, a gramática
`alimento com medida explícita de ingrediente` em texto/transcrição
produz dono, ingrediente e medida com evidência separada por ocorrência.
Ele não converte medidas em gramas e não acrescenta macros ou decisão.
`comprehendFoodLanguage` e as pendências persistidas continuam na revisão 2.

O resultado `unproven-material` delimita por ID e span apenas os trechos
afetados e retém os irmãos como diagnóstico, sem autorizar persistência.
Uma medida implícita ou desconhecida, um incremento, uma negação ou uma
coordenação cuja ligação ainda não se prove não recebe uma ligação
arbitrária. Depois de uma relação material, vírgula, conjunção, barra
fora de fração e sinal de adição não bastam para inferir outro item ou
encerrar uma cadeia que já ficou pendente. Uma segunda medida sem dono
demonstrado não entra no nome do primeiro ingrediente. O produtor só
emite um nome lexical íntegro: se a pontuação estrutural ou a primeira
medida subsequente (por exemplo, faixa ou unidade implícita) impede
provar esse limite, o trecho inteiro fica pendente. Qualificadores
aparentemente benignos entre parênteses também ficam pendentes neste
recorte; separadores dentro de um grupo balanceado não criam itens
irmãos. Ponto e vírgula
ou quebra de linha preservam os alimentos irmãos em novo escopo; uma
nova relação textual completa pode provar seu próprio dono. Negação
não suportada, mesmo entre parênteses ou antes de dois pontos, não
vira aceitação. A ausência de vínculo nessa amostra não é aceitação.

`linguisticMaterial.test.ts` lê as referências C1b congeladas, incluindo o
holdout de quantidades de ingredientes e as continuações sem dono.
Valida dono, unidade, valor, fonte e spans, sem mudar partições/rótulos.
Este resultado é limitado à gramática inicial: outros vínculos, admissão
pública, acurácia, custo e latência continuam fora da demonstração.

## Comparação diagnóstica R3 sobre a regressão congelada

`c1b-r3-compare-v2` confronta o retorno do produtor material inativo com
as mesmas referências independentes C1b, sem derivar rótulos do parser.
Confere dono por ocorrência, ingrediente, valor, unidade, evidência
relacionada e âncoras UTF-16 da fonte. Distingue prova tipada de ingrediente,
prova por campo já existente (mesmo oráculo R2), abstenção explícita
ancorada, divergência semântica e fato ausente. Um retorno pendente pode
reter irmãos provados como diagnóstico, mas nunca completa o lote.
A matriz histórica R2 e seu caminho no CI continuam separados e intactos.
O relatório R3 também preserva avisos da projeção auxiliar R2: essa
projeção não contém a evidência material tipada, nem usa o percurso S1
limitado ao dono como prova R2 para a medida do ingrediente. A checagem
reversa reusa o oráculo de campos existentes no trecho do dono e nos fatos
alimentares locais já rotulados. Uma quantidade de ingrediente não
autoriza uma quantidade do alimento inteiro. Afirmações adicionais não
rotuladas ou contraditórias aparecem separadamente em
`sharedMaterialIssues`, por observação, e deixam o lote incompleto mesmo
quando as provas dos ingredientes estão corretas.

Reprodução somente local, com léxico sintético fixo, sem serviços externos:

```sh
VERIFICATION_HEAD_SHA="$(git rev-parse HEAD)" C1B_R3_DIAGNOSTIC_OUTPUT_DIR=/tmp/c1b-r3 \
  pnpm exec vitest run server/modules/foodIntelligenceV2/corpus/semanticConservation1341.test.ts -t 'R3: comparação'
```

O arquivo `c1b-1341-r3-diagnostic.json` tem esquema de relatório 2, revisão
de observação 3 e contadores por conjunto e partição. Linhagem congelada:
`c1b-cartesian-v2`, corpus `golden-2026-10-06.2`, SHA-256 da lista
ordenada de casos, partições e referências
`6dc8284dc939d072c54152eae5c2c540b4c1d4b6f863f3eb28e6670b0a1c1675`.

Leitura factual do produtor inativo na base `5edf51bc548dd49bbddfc674c6b4b9b1b01fee9b`,
usando este comparador:

| Conjunto / partição | Casos | Fatos | Ingrediente tipado | Outros campos provados | Abstenções | Casos com afirmação adicional não comprovada |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Autoral / calibração | 12 | 33 | 5 | 13 | 15 | 3 |
| Autoral / holdout | 12 | 25 | 18 | 3 | 4 | 7 |
| Gerado / holdout | 12 | 24 | 24 | 0 | 0 | 12 |
| **Total** | **36** | **82** | **47** | **16** | **19** | **22** |

Não houve divergência ou ausência entre os fatos rotulados. O produtor se
absteve em 9 dos 36 casos e somente 8 completaram o diagnóstico. As
22 ocorrências adicionais são medidas inteiras de `um pudim` sem rótulo
separado de quantidade do alimento no corpus. Falta prova independente:
isso não equivale a chamar a leitura do artigo de fabricada. Esses casos
podem também conter abstenções. Não há conjunto gerado de calibração. O
holdout desta regressão já é conhecido: não representa avaliação cega
nova. Abstenções não contam como êxito, e os números observados não são
limiar de teste. Os controles sintéticos verificam remoção, troca, âncora
truncada, dono sem âncora, afirmação extra sobre café, medidas do alimento e
do ingrediente com rótulos próprios, e recusa de lote parcial. Sem aprovação
semântica, autorização de escrita, ativação de flag, S3 ou cutover.

## Hipótese a refutar

A preservação de `rawInput` e de um span que inclui a frase inteira **não prova**
que a quantidade foi atribuída ao alimento e ingrediente corretos. A LCL pode
segmentar alimentos distintos e ainda perder a estrutura de medidas internas.
O diagnóstico precisa distinguir:

1. **Estruturado:** observação tipada representa quantidade/unidade e o dono
   do fato; negação possui qualificador do mesmo dono.
2. **Rastreável, mas não interpretado:** fato está dentro de uma âncora original
   e tem estado não resolvido; não pode autorizar mutação.
3. **Vínculo de componente ausente:** alimento, ingrediente e medida estão no
   texto, mas o contrato atual não declara a relação entre eles. Não preencher
   a lacuna apenas com um token/regex coincidente ou quantidade do alimento.
4. **Omissão silenciosa:** um fato rotulado não está em nenhum span observável;
   é falha do gate mesmo que os demais itens sejam reconhecidos.
5. **Vínculo errado / fechamento falso:** quantidade passou a outro alimento ou
   o sistema declarou resolvido algo sem a evidência estruturada requerida.
6. **Continuação indevidamente tratada como alimento:** `mais açúcar` tem dono
   indeterminado; criar candidato alimentar com esse texto não prova segurança.

## Como reproduzir

Base de implementação do experimento: `develop@abf7ff19c1c5927b6f79ed098534ebb74c9eea9f`.

```sh
pnpm exec vitest run server/modules/foodIntelligenceV2/corpus/semanticConservation1341.test.ts
pnpm check
pnpm agent:check
```

O teste chama `comprehendFoodLanguage` **real** com léxico governado vazio e
versão fixa, sem S3 nem chamadas externas. Ele reutiliza a pasta canônica do
Golden Food Corpus da #1299, com referência manual suplementar por fato
material e span; **não** cria resolvedor, endpoint ou corpus nutricional
concorrente. As referências independentes de saída do parser são declaradas
em `semanticConservation1341.test.fixture.ts`; o verificador tipado está em
`semanticConservation1341.test.support.fixture.ts`.

As entradas incluem duas porções de açúcar ligadas a alimentos diferentes,
ordem invertida, vírgula, ponto e vírgula, escrita por extenso/numeral,
conversão de unidade **não autorizada** (`g` versus colher), complemento
solto, negação local, termo `brigadeiro de colher`, quantidade simples de
alimentos, fração, texto e transcrição. O gerador é cartesiano e
**determinístico** (`c1b-cartesian-v2`): 2 grafias × 3 delimitadores × 2
ordens. Não usa aleatoriedade; semente: `not-applicable`. O contraexemplo
mínimo deve ser identificado pelo `caseId` e pelo fato da matriz, sem copiar
texto pessoal para telemetria.

O comando Vitest direto imprime `C1B_1341_AGGREGATE=` seguido de JSON,
mas o runner de shards suprime stdout dos testes aprovados no log público.
No CI, a matriz é preservada em `c1b-1341-semantic-conservation.json`
no artefato existente `food-v2-c3-calibration-<HEAD>`, com
`VERIFICATION_HEAD_SHA`, contagens por tipo, partição e modalidade, revisão
de léxico, classificação de vínculo, comparador **parcial** V1 e decisão.
O extrator V1 `extractExplicitSugarQuantity` apenas informa se encontra uma
medida numérica singular: **não** representa todo o fluxo público V1 e não
pode ser usado como oráculo da verdade.

## Leitura do resultado e limites

A aprovação do **teste diagnóstico** indica que o oráculo e seus detectores
foram exercitados, **não** que a LCL passou na conservação semântica. A
aprovação arquitetural exige `casesStructurallyComplete == cases` em conjunto
reservado independente, zero omissões silenciosas e zero vínculos falsos,
com revisão do contrato e evidência adversarial exact-SHA. Uma medida de
acurácia nutricional real não é fornecida aqui; meta >=95% da ADR só pode
ser julgada no denominador resolvível rotulado, incluindo abstenções, e não
pela proporção de spans preservados. Marcar S3, custo, latência, nutrição,
consistência multimodal visual e persistência real como **não avaliados**.

Os testes de mutação removem uma observação, trocam quantidades entre donos e
simulam tentativa de admitir lote incompleto **apenas no verificador**. A
prevenção de persistência parcial real exige controles positivos e negativos
nos entrypoints públicos da #1308, sem mock do resolvedor, e integração com o
lifecycle original. A #1307 segue responsável pelo shadow técnico inativo;
a #1335 é a dona exclusiva dos Gates A/B reais pós-deploy.

## Diagnóstico arquitetural inicial (não certificado)

A inspeção da `develop` mostra que `FoodObservation` tem **um único**
`quantityHints` por observação e não possui um vínculo tipado repetível entre
quantidade de ingrediente e alimento dono. Em frases como "café com uma
colher de chá de açúcar e um pudim com 2 g de açúcar", o segmentador S1
separa os dois escopos, mas a quantidade `2 g` é interna ao modificador de
pudim; no teste estrutural local de `splitFoodSurface/readQuantity`, ela não
se torna uma medição de açúcar atribuída ao pudim. A presença do texto
original impede concluir descarte total, mas **não prova vínculo**.

**Decisão proposta:** `ajustar contrato/ADR`, caso a execução exata da LCL
confirme essas lacunas. Não resolver com uma nova lista de frases V1. Abrir
recorte de mudança do contrato na #1298/ADR, evoluir a única LCL na #1304,
adicionar oráculos por fato ao Golden Food Corpus #1299 e somente então
liberar D1 #1308 para migração decisória. Nenhuma flag V2 deve ser ativada
por este diagnóstico; revisão independente é etapa separada.

## Remediação de auditoria #1342

- A referência inclui agora alimentos sem quantidade, como `brigadeiro de colher`.
- O split é feito por família semântica inteira; nenhum grupo atravessa
  calibração e holdout. O gerador usa `o café` para eliminar duplicata literal.
- O verificador distingue contradição material de owner/quantidade da ausência
  estrutural de vínculo tipado: nenhum dos dois autoriza gravar o lote.
- A comparação por grupos reaproveita a projeção canônica da #1299 e mede
  divergência de projeções observadas e colisões de controles negativos;
  um teste diagnóstico verde NÃO equivale a aprovação do gate semântico.
- A matriz de cada caso contém fatos esperados/observados e resultados por
  escopo do extrator V1, explicitamente parcial e sem autoridade de owner.
- Além do console `C1B_1341_AGGREGATE`, a CI salva
  `c1b-1341-semantic-conservation.json` no artefato já existente
  `food-v2-c3-calibration-<HEAD>` via `C3_EVIDENCE_OUTPUT_DIR`,
  sem editar workflows. Essa evidência C1b não é calibração C3.
- Persistência real, clarificação pública, S3, nutrição e acurácia em produção
  continuam `not-measured` e dependentes das respectivas issues.

## Fechamento técnico da rodada A-1342-07…11 (13/11/2026)

**Regra de evidência:** estes ajustes ampliam o diagnóstico, não modificam a LCL
produtiva ou aprovam o gate semântico. A matriz continua registrando falhas
materiais e não deve ser convertida em PASS semântico apenas porque o Vitest
termina verde. O corpus A2 permanece governado pelo seu contrato e partições.

| Achado | Controle material implementado |
| --- | --- |
| A-1342-07 | O diagnóstico executa casos textuais/transcritos reais de `goldenFoodCorpusCases`, com `caseId`, versão, split, classe, controles negativos, expectativas projetadas por `projectExpectedDecision` e observações projetadas por `projectObservation`. Registra cobertura por ID e compara indícios pré-resolução sem equiparar a decisão final ao extrator S1. Os casos da mortadela possuem correspondência literal demonstrável com a anotação C1b. |
| A-1342-08 | Há agora grades distintos para ingrediente não materializado (`ingredient-quantity-unobserved`), número/unidade incompatíveis (`ingredient-quantity-mismatch`) e número observado sem vínculo tipado (`missing-component-binding`). Troca de dono ou de quantidades entre irmãos permanece `misbound`. Testes mutacionais exercitam as três diferenças; preservar span não substitui nenhum valor. |
| A-1342-09 | Fatos de continuação ambígua declaram dois donos possíveis, razão, obrigação de abstenção e quantidade quando observada. O validador rejeita referências sem alternativas; o relatório confronta as alternativas observadas da LCL com os candidatos esperados. Ausência de alternativas em estado não resolvido é `owner-alternatives-missing`, não êxito. |
| A-1342-10 | O baseline V1 recebe a **frase inteira** e executa `splitFoodTextSegments`, `parseFoodText`, `extractExplicitSugarQuantity` em cada segmento resultante e `normalizeSweetenedCoffeeDraftItems`. Registra os segmentos do V1, seus offsets e tentativas de reconhecer açúcar, preservando a identidade do fato esperado apenas como anotação. Não passa `fact.scope` ao V1 nem usa seu resultado como oráculo; o pipeline público completo e efeitos persistidos continuam `not-measured`. |
| A-1342-11 | `attemptDiagnosticBatchAdmission` recebe explicitamente IDs selecionados de observações e computa novamente cada fato rotulado sobre o subconjunto. Refuta tentativa parcial quando há item irmão ou continuação ambígua, mas admite o controle simples integral. É **simulação** que jamais escreve refeição; o teste real de mutação pública pertence à #1308. |

**Reprodução:**

```sh
pnpm exec vitest run server/modules/foodIntelligenceV2/corpus/semanticConservation1341.test.ts
pnpm check
pnpm agent:check
```

A matriz do Vitest é publicada como `c1b-1341-semantic-conservation.json`
no artefato oficial do CI `food-v2-c3-calibration-<HEAD>`. Os blocos
`canonicalBaseline`, `legacy.caseResults`, `grades`, `metamorphic`,
`negativeControls` e `caseResults` permitem auditoria por ID e por SHA, sem
promover equivalência em subclasses ainda não representadas. Não confundir
projeção de decisão A2 e observação LCL; os campos de nutrição, S3, latência,
clarificação pública e persistência real permanecem `not-measured`.

## Remediação A-1342-12–14 — rastreabilidade, negação e admissão

- **A-1342-12 — proveniência:** antes de classificar um fato como estruturado, o
  diagnóstico exige `rawInput`, modalidade, `surfaceSpan.sourceRef` e âncoras de
  `evidence`/`normalizationPath` coerentes com o `c1b:<caseId>` e com o span
  UTF-16 original. Uma âncora de outro caso é `invalid-provenance`, não
  cobertura válida nem mera omissão silenciosa. O controle altera cada classe de
  âncora separadamente e prova rejeição por caso.
- **A-1342-13 — negação local:** `sem açúcar` só é `structured` quando o mesmo
  objeto identifica o alimento rotulado como dono; uma negação do café
  atribuída ao pudim, ou vice-versa, recebe `misbound`. O teste preserva um
  controle positivo de cada direção e refuta a troca de proprietário.
- **A-1342-14 — admissão simulada:** `structurallyComplete` mede a presença de
  fatos estruturados, não a resolução da identidade. A simulação de admissão
  rejeita toda observação selecionada com `unresolvedReason` não nulo, mesmo
  com `structured` para todos os fatos. O controle de aprovação usa apenas
  observações **sinteticamente resolvidas** para testar o verificador; não é
  prova de decisão nutricional, autorização de escrita ou comportamento do
  entrypoint público, que permanece responsabilidade da #1308.

A matriz CI inclui `remediationControls`, com resultados negativos de origem,
âncoras, associação da negação e admissão; o Vitest exige resultados
adversariais explícitos, não apenas a presença das linhas no relatório.
Nenhuma mudança foi feita no parser, runtime de produção, flags ou persistência.

## Remediação A-1342-15–16 — completude bidirecional e evidências

**Escopo:** somente o verificador C1b, seus testes e a matriz de diagnóstico;
nenhuma alteração nos parsers, na LCL, no schema de `FoodObservation` ou na
persistência pública. Os fatos rotulados continuam sendo a referência independente.

- **A-1342-15 — observações sem fato:** a matriz agora confere cada observação
  contra os fatos independentes por span e owner, além da checagem tradicional
  fato → observação. Observações extras e observações duplicadas para o mesmo
  fato recebem, respectivamente, `unexpected-observation` e
  `duplicate-observation`; ambas bloqueiam `structurallyComplete` e a admissão
  diagnóstica. Uma seleção que omita observações do lote original também é
  recusada, mesmo que todos os fatos esperados estejam cobertos no subconjunto.
- **A-1342-16 — coerência da evidência:** `invalid-evidence` distingue uma
  observação sem comprovação material de uma origem incorreta
  (`invalid-provenance`). Para fatos estruturáveis, o controle exige evidência
  de identidade compatível com a observação e com o texto de sua âncora,
  quantidade/unidade consistente com `quantityHints`, qualificadores cobertos
  e caminho S1 ancorado no fato. O span da observação e suas evidências
  precisam pertencer ao escopo independente do owner, sem englobar outro
  alimento da mesma frase. A falta de evidência ou de trilha também falha.
  Esses controles não atribuem vínculos de ingrediente ausentes no contrato.

O relatório C1b utiliza `schemaVersion: 3`. `grades` permanece com denominador
**fatos esperados**; a nova seção `observationIssues` e
`casesWithObservationIssues` medem separadamente retornos não justificados,
duplicados, com origem incompatível ou sem prova material. Cada `caseResults`
carrega `observationIssues` por `observationId` e índice. O bloco
`remediationControls.reverseCoverageAndEvidence` registra o controle positivo
sintético e os ataques negativos de alimento fabricado, duplicação, evidência
identitária contraditória, âncora apenas numérica, evidência que engloba o
alimento vizinho, evidência vazia, evidência de quantidade omitida/adulterada
e caminho de normalização incoerente.

A admissão continua uma **simulação de diagnóstico**, sem substituição do gate
de escrita pública da #1308. CI verde comprova execução do detector, e não
aprovação de conservação semântica produtiva nem autorização de S3/cutover.

## Remediação A-1342-17–18 — quantidades repetidas e continuação ambígua

- **A-1342-17:** uma observação representa apenas um `quantityHints` material.
  O diagnóstico agora vincula cada fato de quantidade estruturado a uma
  observação distinta por pareamento máximo determinístico. Duas menções do
  mesmo alimento com a mesma quantidade são fatos separados; uma observação
  ampla que cobre ambas recebe `shared-quantity-observation` e impede
  `structurallyComplete`/admissão. Há dois casos novos no split de calibração (regressões conhecidas; holdout preservado):
  `2 ovos e mais dois ovos` e `2 ovos e mais 3 ovos`. O índice de owner
  escolhe a ocorrência ligada ao span do fato, não a primeira na frase.
- **A-1342-18:** em continuação com alternativas de owner e abstenção, uma
  quantidade explicitamente rotulada mas não capturada recebe
  `unbound-quantity-unobserved`; valor/unidade divergente recebe
  `unbound-quantity-mismatch`. São resultados diagnósticos que não
  inventam owner nem autorizam escrita.
- A matriz `schemaVersion: 4` preserva `remediationControls` anteriores
  e registra `remediationControls.quantityConservation` com negativos
  (uma observação ampla, valor/unidade alterados, quantidade ausente) e
  positivos sintéticos (observações distintas e abstenção explícita).
  As referências do corpus continuam autorais e independentes da saída LCL.
  CI verde comprova apenas o teste do diagnóstico; S3, nutrição e persistência
  pública permanecem não avaliadas.

## Remediação A-1342-19–20 — quantidade sem fonte e ocorrências literais

- **A-1342-19:** um fato `food-mention` rotulado sem quantidade não admite
  `quantityHints.value`, `quantityHints.unit` ou evidência `quantity.value`
  adicionais como prova de conservação. Os controles sintéticos exercitam
  `brigadeiro de colher` sem quantidade (positivo), com `99 g` e `1 colher`
  inventados e com unidade órfã (negativos); a mutação também é comparada
  contra o caso preexistente `measure-word-food-name` sem alterar seu holdout.
  Completude e admissão **diagnóstica** são recusadas para as alegações extras.
- **A-1342-20:** `C1bFact` pode anotar `surfaceStart` e `scopeStart` em
  offsets UTF-16 explícitos quando o literal se repete no input. Sem offset,
  literais ambíguos seguem rejeitados; offsets inválidos, substrings que não
  correspondem à referência e dois fatos da mesma classe no mesmo span
  falham antes de consultar o parser. A fixture de calibração
  `food-repeated-literal` cobre `2 ovos e mais 2 ovos` com spans distintos
  `[0, 6]` e `[14, 20]`. Testes comprovam duas observações independentes
  aceitas, observação ausente rejeitada e uma única observação que tenta
  reivindicar ambas rejeitada. A comparação observacional V1 utiliza os
  offsets rotulados, não `indexOf` da primeira ocorrência.
- A matriz exact-SHA `schemaVersion: 5` preserva os controles existentes e
  acrescenta `remediationControls.postAuditLiteralAndMention`. Não há
  alteração em runtime produtivo, schema, léxico, S3, flags, entrypoints,
  persistência, workflows ou rulesets. O sucesso do diagnóstico não comprova
  conservação semântica da LCL, aprovação independente ou autorização de merge.

## Remediacao A-1342-21/22 - hypotheses and secondary quantity hints

- **A-1342-21:** C1b now checks *every* `FoodObservation.alternatives[]`
  against the independently labelled owner and quantity, including units and
  provenance of an explicit `quantity.value` claim. Unexpected or repeated
  owner hypotheses, unsupported amounts, changed units, and unsourced
  `servingText` fail as `invalid-evidence`, even when the primary observation
  correctly abstains. A benign equivalent hypothesis remains admissible in
  the isolated diagnostic simulation; ambiguity still blocks admission.
- **A-1342-22:** `quantityHints.servingText` must be present within the
  independently labelled fact surface; borrowing a sibling's quantity is
  rejected. `visiblePackageQuantity` and `visiblePackageUnit` are **not**
  consumed-portion facts: they are allowed only when the human-authored
  reference explicitly labels a package value, unit and source surface.
  Missing, invented, orphaned and contradictory package fields fail closed.
  The distinct package calibration control uses the raw input
  `iogurte, embalagem de 170 g`, a source-labelled package claim of `170 g`,
  and no consumed portion. A valid source-backed package is accepted by the
  *diagnostic* oracle; incorrect amounts and units are rejected. The existing
  canonical holdout is not edited or supplied to S2/S3.
- The `C1bFact.packageClaim` annotation belongs only to the test oracle.
  The current production `FoodEvidence` vocabulary has no distinct typed
  package-evidence field, so this test proves source-labelled coverage, **not**
  production package provenance or nutritional intake. No schema, LCL runtime,
  persistence, S3, public entrypoint or flag was changed.
- Exact-SHA diagnostic output uses `schemaVersion: 6` and records
  `remediationControls.postAuditLiteralAndMention.alternativeAndSecondaryQuantities`,
  including positive/negative control outcomes and explicit `not-measured`
  persistence. The per-fact report also exposes secondary quantity hints and
  independently labelled package expectations for later review. CI success
  does not certify V2 semantic conservation or authorize merge/cutover.

## Remediação A-1342-23/24 — prova da ocorrência e das hipóteses alternativas

- **A-1342-23 — `servingText` por ocorrência:** o oráculo localiza cada
  afirmação de porção em offsets UTF-16 do texto original, dentro do
  `surfaceSpan` e das âncoras de prova da observação, além do escopo autoral.
  Uma mesma superfície pode ocorrer em dois fatos, mas não se permite usar a
  ocorrência do irmão como prova; se a afirmação corresponder a qualquer fato
  irmão dentro do span observado, o resultado é `invalid-evidence`. O teste
  `food-repeated-literal` mantém o positivo com duas observações independentes
  de `2 ovos` e refuta a primeira observação alterada para `mais 2 ovos` com
  `structurallyComplete=false` e admissão diagnóstica recusada.
- **A-1342-24 — qualificadores de alternativas:** cada hipótese
  `alternatives[]` que reivindica uma negação deve corresponder a um fato
  `negation` independente do mesmo dono, no seu span original, sustentado por
  evidência vinculada à própria hipótese. Qualificadores sem rótulo semântico
  no C1b não recebem aprovação por coincidência textual; `sem açúcar` e
  `assado` inventados em alternativa de `brigadeiro de colher` são rejeitados.
  O positivo com `sem açúcar` realmente rotulado e evidenciado continua
  `structured`, assim como a hipótese benigna sem novos qualificadores.
- A matriz `schemaVersion: 7` acrescenta
  `remediationControls.postAuditLiteralAndMention.alternativeAndSecondaryQuantities`
  com `sameScopeBorrowedServing`, `supportedNegationAlternative` e as variantes
  `mentionWithInventedNegation`/`mentionWithInventedPreparation` em
  `unsupportedSecondaryFields`. O teste afirma os resultados esperados;
  revisão externa deve confrontar o JSON e o CI no novo SHA exato.
- Esta remediação é exclusiva do **oráculo diagnóstico**, sem editar parser,
  schema `FoodObservation`, fluxo público, banco, flags, S3 ou rulesets.
  Testes verdes e admissão sintética não certificam conservação semântica
  produtiva, nutrição, persistência nem autorização de release ou merge.


## Remediação A-1342-25/26 — atributos de identidade e papel semântico

- O oráculo C1b agora exige **rótulos manuais independentes por fato/owner**
  (`C1bFact.identityClaims`) para marca, variante, preparo, código de barras e
  qualificadores não representados por negação já rotulada. Cada afirmação deve
  corresponder ao valor do rótulo, ao trecho original da ocorrência, à âncora
  e à evidência **do campo específico** (`identity.brand`, `identity.variant`,
  `identity.preparation`, `identity.barcode`). Alternativas precisam referenciar
  a evidência pelo próprio `evidenceIds`. Sem rótulo, o atributo **não** é
  considerado `structured` por coincidência lexical ou por ausência de prova.
- Qualificadores **primários e alternativos** percorrem a mesma verificação de
  `value`, `role`, `attributeCode`, owner e fonte original. Negação rotulada
  `sem açúcar` conserva o papel `sweetening` somente para o alimento dono;
  `de colher` no nome do alimento não autoriza `sweetening`, e alterar o papel
  para `preparation` ou forjar `attributeCode` também é rejeitado.
- O controle positivo independente usa um alimento com marca, variante,
  preparo, código de barras e qualificador explicitamente rotulados e
  evidenciados. Controles negativos incluem os ataques originais do auditor
  (atributos primários/alternativos inventados e falsa classificação de
  `de colher`), mutações de todos os campos rotulados, troca de papel/código,
  ausência de prova em `alternatives.evidenceIds` e campo de evidência errado.
  Todas as negações e quantidades anteriormente rotuladas continuam cobertas.
- `schemaVersion: 8` da matriz do CI expõe os controles em
  `remediationControls.postAuditLiteralAndMention.alternativeAndSecondaryQuantities.identityAndQualifierGrounding`,
  associados ao `sampleSha` exato. A admissão continua **sintética e
  diagnóstica**. Nenhum parser/runtime produtivo, contrato V2, flag, gate de
  persistência, workflow ou ruleset foi alterado. CI verde não comprova
  conservação semântica V2 nem autoriza merge, S3 ou cutover.

## Remediação A-1342-27 — evidências materiais bidirecionais

- A auditoria independente do HEAD `38096db0240012a3b4bcd4448b37a704f1b2972b`
  reproduziu quatro falsos positivos: evidências extras `identity.brand`,
  `identity.qualifiers`, `quantity.unit` e `quantity.grams` não rotuladas eram
  ignoradas mesmo quando o fato principal permanecia `structured`.
- O verificador C1b passa a conferir **toda** `FoodEvidence` contra o fato
  rotulado, seu owner, campo, valor, unidade, span de origem e hipótese que a
  reivindica. Evidências de identidade exigem atributo independente; quantidades
  físicas só são aceitas quando o fato tem valor e unidade exatos, sem conversão
  implícita. Campos de decisão/variante/nutrição não têm rótulo pré-resolução
  no C1b e não podem servir como prova da observação de entrada.
- O novo `semanticConservation1341.evidence.test.ts` executa controles negativos
  dos quatro ataques originais e de campos irmãos, além de positivas com marca,
  qualificador e medidas rotuladas, hipótese alternativa e ocorrência irmã.
  Os testes exigem `invalid-evidence`, incompletude e recusa da admissão
  simulada para provas falsas, sem esconder as falhas reais da LCL.
- O CI publica `c1b-1341-evidence-reversal.json` no mesmo artefato
  `food-v2-c3-calibration-<HEAD>` já existente, com `sampleSha`, resultados
  positivos e negativos, e fronteira explícita de persistência não medida.
- **Recomendação RISK-001:** para uma afirmação textual S1, `ai_estimate` não
  substitui evidência proveniente do texto/transcrição; `verified=false` por si
  só não é falha (a LCL observacional não certifica identidade/nutrição).
  Uma origem `catalog` só é aceita no controle diagnóstico quando vinculada a
  etapa S2 rastreável. Essa regra **não** homologa a confiança de S3/C2 nem
  autoriza decisão de persistência; as issues #1298/#1308 governam tais gates.

A referência independente, a matriz C1b preexistente, o corpus canônico e os
controles A-1342-01…26 permanecem preservados. O CI verde comprova somente a
execução do diagnóstico, nunca a aprovação semântica da LCL produtiva, S3,
shadow, cutover ou gravação real de refeições.

### Correção de compatibilidade com regressões canônicas (CI #43557788103)

- A refutação inversa exige verificar a **totalidade** das evidências, mas não
  deve limitar toda evidência ao fato corrente: uma observação pode ancorar
  duas alegações legitimamente rotuladas do **mesmo proprietário**, mesmo que
  não possa provar dois fatos de quantidade com um único `quantityHints`.
  O pareamento injetivo de fatos e observações permanece obrigatório.
- `identity.foodName` é ancorada na ocorrência original do *proprietário*;
  sua prova não precisa sobrepor a negação que aparece depois do nome.
  Em `um pudim sem açúcar`, a referência manual ganhou a quantidade explícita
  de **um pudim**, distinta da negação local. O texto, a partição holdout e
  as expectativas de outros casos não foram modificados.
- A rodada de CI revelou estes dois contraexemplos e exigiu ajustes positivos
  e negativos adicionais no teste focado, sem remover a validação bidirecional
  nem transformar diagnóstico verde em aprovação da conservação produtiva.

### Verificação da hipótese contra evidência emprestada

- Um identificador de `FoodEvidence` listado em `alternatives[].evidenceIds`
  precisa sustentar **aquela hipótese**; evidência verdadeira apenas para a
  observação primária não basta para a alternativa. O controle sintético usa
  a negação de um pudim com quantidade explícita: uma hipótese que não declara
  a porção pode citar o nome/negação, mas não o ID de prova da porção primária.
- O Vitest compara ambos os controles e publica o resultado no artefato
  `c1b-1341-hypothesis-evidence.json` do HEAD exato. Essa prova continua
  diagnóstica, sem alterar contrato público nem autorizar gravação.

## Remediação A-1342-28–31 — fonte de alegações materiais (14/11/2026)

- **A-1342-28:** a inspeção reversa deixa de usar dicionário literal de modalidade
  e conjuntos literais de classes de fato/qualificador em funções decisórias.
  As condições tipadas permanecem explícitas, preservando seus resultados.
  O gate `pnpm architecture:check` continua obrigatório e não foi alterado.
- **A-1342-29:** `servingText` só pode ser a expressão completa ou prefixo
  de token da superfície `food-quantity` rotulada manualmente, pertencente
  ao mesmo owner, quantidade, unidade e ocorrência original, com span de prova.
  Conectivos como `e mais` são negativos para porções, enquanto `2 ovos`,
  `2` e a porção explícita `um` do pudim são positivos. Menções sem quantidade,
  como `brigadeiro de colher`, podem conservar exatamente o nome autoral em
  `servingText` como rastro textual, nunca como quantidade consumida.
  Isso usa referência independente, sem criar um segundo parser de quantidades.
- **A-1342-30:** hipótese alternativa que reivindica apenas identidade e
  não referencia IDs de evidência quantitativa pode abster-se da contagem
  primária corretamente rotulada. Uma hipótese que reivindica quantidade
  divergente ou toma emprestado o ID de prova da porção continua inválida.
  O caso `um pudim sem açúcar` verifica as duas faces no mesmo harness.
- **A-1342-31:** no recorte C1b com S2 governado vazio, `normalizedInput`
  deve ser uma projeção reversível da entrada íntegra, da superfície de
  observação ou da identidade observada validada por evidência. O teste adversarial
  altera somente esse campo para `ovos sem açúcar` e `banana` e exige
  `invalid-evidence`, enquanto `ovos` e o texto original permanecem válidos.
  Reescritas governadas em S2 e interpretação S3 requerem prova separada
  com o léxico/versionamento autorizado; o teste C1b não as certifica.

O Vitest `semanticConservation1341.evidence.test.ts` executa as regressões
e publica `c1b-1341-material-source-claims.json` no artifact já existente do
runner oficial, além das matrizes C1b anteriores. Os controles são diagnósticos
e a admissão positiva é exclusivamente **sintética**, sem persistência pública.
As métricas de produção, custos, latência, nutrição e S3 permanecem
`not-measured`/`not-evaluated`. A publicação de código e o CI exact-SHA
devem ser confirmados separadamente antes de solicitar nova auditoria;
nenhuma aprovação independente ou autorização de merge é inferida.

### Isolamento dos módulos C1b em tempo de teste

O verificador de fatos, spans e evidências `semanticConservation1341.test.support.fixture.ts`
e seu auxiliar `semanticConservation1341.evidence.fixture.ts` são implementações
**exclusivamente do experimento Vitest**, importadas pelos testes, nunca pelo
runtime alimentar produtivo. Os nomes `.fixture.ts` seguem a classificação
canônica de `isProductionFoodSource` do gate arquitetural: código de teste
isolado não é normalizador nem dicionário lexical governado de produção.
A lógica e seus controles negativos permanecem inalterados nesta mudança
estrutural; módulos importados pelo runtime continuam sujeitos a todos os gates.

## Remediação A-1342-32/33 — procedência S2 e quantidade de hipóteses

- **A-1342-32:** o experimento C1b executa com léxico governado vazio
  (`c1b-empty-s2`). O oráculo rejeita evidência `origin=catalog`, revisão
  incompatível e qualquer passo de normalização S2 inventado nesse recorte,
  mesmo quando o próprio objeto declara `lexiconEntryId`. A presença da etapa
  no payload não comprova que uma entrada de léxico foi realmente carregada.
  O Vitest mantém o positivo de evidência original S1 e refuta catálogo
  com/sem passo S2, passo S2 com fonte textual e revisão fictícia.
  A validação de um **léxico não vazio** exige nova fonte independente
  de `lexiconEntryId`/revisão e teste calibrado próprio; não foi autorizada
  ou simulada como prova real nesta issue.
- **A-1342-33:** toda hipótese alternativa que declara quantidade/unidade deve
  incluir em `evidenceIds` a prova `quantity.value` pertencente ao mesmo
  fato material, valor, unidade e span de origem. A prova da observação
  principal não pode suprir o ID omitido na hipótese. Controles negativos
  cobrem conjunto vazio e somente identidade; positivos preservam a hipótese
  com referência quantitativa e a abstenção explícita (`value/unit=null`)
  com referência apenas de identidade. No caso de continuação ambígua,
  múltiplos owners alternativos podem compartilhar a **mesma** evidência
  da quantidade original, sem inventar atribuição definitiva.
- **Evidências exact-SHA:** o workflow existente publica, junto da matriz
  `c1b-1341-semantic-conservation.json`, os arquivos
  `c1b-1341-audit-escape-32.json` e `c1b-1341-audit-escape-33.json` com
  `sampleSha`, positivos, negativos, `invalid-evidence` e resultado da
  admissão simulada. O teste diagnóstico verde não certifica conservação
  produtiva, IA S3, precisão nutricional, persistência pública ou cutover.

## Remediação A-1342-34 — identidade alimentar integral rotulada

- **Escape reproduzido:** a validação anterior aceitava qualquer `identity.foodName`
  iniciado pelo owner. Em `2 ovos e mais 2 ovos`, a primeira observação podia
  afirmar `ovos e mais`; em `2 ovos e 1 banana`, podia afirmar `ovos e 1 banana`.
  Bastava ancorar esse valor no texto amplo para obter `structured` e admissão
  diagnóstica, embora o nome incorporasse conector ou outro alimento não rotulado.
- **Contrato de refutação:** `hasSupportedIdentityAssertions` agora exige que o
  nome inteiro corresponda ao owner independente, ou que todo material adicional
  esteja contido em rótulos independentes do **mesmo owner e scope**: marca,
  variante, preparo, qualificadores ou negação. Somente espaços entre os trechos
  rotulados são tolerados; substring/prefixo ou evidência autoafirmada não
  tornam uma concatenação válida. Nenhum regex alimentar, alias ou schema
  produtivo foi adicionado.
- **Controles adversariais:** `semanticConservation1341.evidence.test.ts`
  preserva dois positivos com quantidades independentes e rejeita os dois
  falsos positivos, exigindo `invalid-evidence`, `structurallyComplete=false`
  e `attemptDiagnosticBatchAdmission.admitted=false`. Positivos distintos
  asseguram que `brigadeiro de colher` continue como nome integral rotulado,
  `pudim sem açúcar` preserve sua negação local, e `ovos cozidos` permaneça
  aceitável apenas com preparo explicitamente rotulado e evidenciado. O
  controle negativo sem rótulo de preparo também é rejeitado.
- **Evidência da execução:** com `C3_EVIDENCE_OUTPUT_DIR` definido pelo
  workflow existente, o teste exporta `c1b-1341-audit-escape-34.json`,
  contendo `sampleSha` do novo HEAD, positivos, negativos e resultados da
  admissão simulada. Essa prova é do **oráculo diagnóstico**, não de gravação
  pública, S3, nutrição ou aprovação da LCL. Verificar o CI no SHA novo e
  submeter o candidato a auditoria realmente independente antes de encerrar
  #1341, converter a PR em Ready ou liberar integração.


## Remediação A-1342-35 — pontuação não material de preparo rotulado

- **Escape reproduzido:** a prova de `2 ovos cozidos` era `structured`, mas
  `2 ovos (cozidos)` e `2 ovos, cozidos`, com o mesmo preparo independente,
  eram falsamente `invalid-evidence`. O oráculo não reconhecia os delimitadores
  na composição do nome e nas duas conferências da evidência de identidade.
- **Correção limitada:** somente vírgula e parênteses são normalizados como
  separadores não materiais durante a comparação de `identity.foodName`;
  os spans UTF-16, a evidência original, a identidade do owner e a exigência
  de rótulos e provas específicas de preparo continuam intactos. Conectores,
  numerais de outros alimentos e conteúdo não rotulado continuam proibidos;
  essa equivalência não constitui regra alimentar nova nem modifica S1/S2/S3.
- **Provas adversariais:** o Vitest `semanticConservation1341.evidence.test.ts`
  contém quatro positivos equivalentes e quatro negativos (preparo sem rótulo,
  evidência de preparo ausente, conector e alimento irmão). Cada negativo
  exige `invalid-evidence`, incompletude estrutural e admissão simulada
  recusada; os positivos exigem `structured` e admissão apenas diagnóstica.
- **Evidência:** `c1b-1341-audit-escape-35.json` é produzido no artefato
  `food-v2-c3-calibration-<HEAD>` pelo workflow existente, com `sampleSha`
  exato, resultados por variante e limites `not-measured`/`not-evaluated`.
  Nenhum runtime produtivo, schema, endpoint, persistência, flag ou regra de
  CI foi alterado. CI verde e execução desses controles **não substituem**
  auditoria independente nem autorizam merge, S3, migração, canário ou cutover.

## Remediação A-1342-36/37 — identidade pontuada e hipóteses alternativas

- **A-1342-36:** a comparação owner↔`identity.foodName` usa agora a
  mesma equivalência limitada de vírgulas e parênteses empregada pelo
  conferidor de nomes integralmente rotulados. Assim `ovos, cozidos` e
  `ovos (cozidos)` podem manter o owner `ovos` sem dispensar spans,
  preparo autoral nem evidência de origem. Conectores e alimento irmão
  continuam material adicional, nunca normalizados como pontuação.
- **A-1342-37:** hipóteses alternativas de um owner inequívoco podem
  carregar o preparo rotulado completo. A verificação exige origem
  independente do nome e `evidenceIds` para preparo e quantidade;
  nomes com sufixo sem rótulo não são admitidos. Duplicatas que apenas
  variam pontuação continuam representando o mesmo owner e são rejeitadas.
  Para continuidades sem owner (`unbound`), a lista de owners permitidos
  permanece estrita e a admissão ambígua segue bloqueada.
- **Regressões no SHA novo:** o teste `semanticConservation1341.evidence.test.ts`
  exerce quatro versões de `identity.foodName` (simples, parênteses,
  vírgula e ambos), cada qual com e sem hipótese alternativa, e rejeita
  preparo sem evidência, duplicata do mesmo owner, preparo sem rótulo
  e hipótese que incorpora conector/alimento irmão. Cada negativo exige
  `invalid-evidence`, `structurallyComplete=false` e admissão
  diagnóstica recusada.
- **Evidência:** o workflow existente publica
  `c1b-1341-audit-escape-36-37.json` junto à matriz C1b, com SHA
  exact-HEAD, resultados positivos/negativos e limites explícitos.
  Admissão positiva é exclusivamente sintética. Não foram alterados
  runtime alimentar produtivo, schema, IA, persistência ou gates de CI.
  CI verde exige reauditoria realmente independente para eventual merge;
  não comprova conservação semântica produtiva, cutover ou S3.


## Remediação A-1342-38 — autoridade do valor de evidência identitária

O valor de `evidence` com campo `identity.foodName` é também uma afirmação de
identidade material e deve passar pelo **mesmo oráculo independente** aplicado a
`identityHints.foodName`: owner da ocorrência, span original e rótulos
explícitos de preparação, marca, variante, qualificadores ou negação. A
simples presença do `foodName` dentro de uma evidência maior **não** é prova
de que conectores, incrementos ou alimentos irmãos pertençam à identidade.
O verificador exige que a ocorrência rotulada esteja dentro do próprio
`evidence.anchor.span`, evitando obter prova de outro trecho do mesmo escopo.

O controle adversarial altera **somente** `identity.foodName` em `evidence`,
mantendo a identidade e a quantidade tipadas intactas: `ovos e` e
`ovos e mais`, extraídos de `2 ovos e mais 2 ovos`, precisam produzir
`invalid-evidence`, incompletude e admissão diagnóstica recusada. Os
positivos mantêm as duas ocorrências de ovos com quantidades separadas e
aceitam `2 ovos, (cozidos)` com preparação rotulada, inclusive em hipótese
alternativa com `evidenceIds` válidos. A matriz reproduzível é
`c1b-1341-audit-escape-38.json`, exportada no artefato oficial do CI pelo
runner existente e vinculada a `VERIFICATION_HEAD_SHA`.

A mudança é exclusiva do **oráculo de teste** e não modifica LCL produtiva,
`FoodObservation`, parser V1, S3, nutrição, persistência, workflows ou rulesets.
CI verde prova a execução do diagnóstico; **não aprova a conservação semântica
V2 nem substitui revisão independente**.


## Remediação A-1342-39 — menções materiais e negações repetidas

- **Contraexemplos independentes:** `banana e banana` com duas referências
  `food-mention` e apenas uma observação de banana; `café sem açúcar e café sem
  açúcar` com duas referências `negation` e apenas um qualificador evidenciado
  numa observação ampla. Antes da correção, ambos eram falsamente
  `structured`/`structurallyComplete=true` e admitidos no simulador.
- **Regra do oráculo:** cada menção alimentar sem quantidade consome um slot
  distinto de identidade observada; cada negação consome um slot distinto de
  qualificador, acompanhado de prova no span **da própria ocorrência**. Uma
  evidência ampla cobrindo duas negações não equivale a duas provas. Falhas
  ficam em `shared-material-observation` (ou `silent-omission` quando não há
  observação). O pareamento usa fatos humanos rotulados, jamais o retorno
  de outro parser.
- **Compatibilidade:** a observação que representa `um pudim sem açúcar`
  continua podendo conservar a quantidade e a negação do mesmo alimento,
  porque são *tipos diferentes de afirmação*. Duas negações idênticas não
  podem ser representadas pela repetição de um qualificador na mesma observação:
  o próprio schema canônico rejeita duplicatas. Devem ser observadas e
  evidenciadas como ocorrências independentes.
- **Controles:** `semanticConservation1341.evidence.test.ts` exercita os dois
  negativos originais, repetição de evidência ou qualificador, ausência da
  segunda observação e positivos com cobertura independente. O teste escreve
  `c1b-1341-audit-escape-39.json` no artefato oficial já existente quando
  `C3_EVIDENCE_OUTPUT_DIR` está definido, incluindo SHA exato, esperados,
  observados e os limites da admissão diagnóstica.
- **Limites:** nenhuma alteração em parser/runtime produtivo, schema,
  persistência, S3, entrypoints ou CI. A matriz é um diagnóstico da LCL,
  não um gate semântico de produção aprovado; a auditoria independente do
  novo HEAD permanece necessária antes de Ready, merge ou encerramento #1341.

## Remediacao A-1342-40 - incremento material independente

- **Falha anterior:** os controles sinteticos `2 ovos e mais dois ovos`,
  `2 ovos e mais 2 ovos` e `2 ovos e mais 3 ovos` comprovavam duas medidas,
  mas admitiam o lote sem uma referencia ou prova separada do operador
  material `mais`. O texto em `rawInput` por si so nao demonstra a relacao.
- **Oraculo autoral:** a classe `increment` tem span UTF-16 proprio de `mais`,
  scope da segunda ocorrencia e `incrementTargetIndex` apontando para o fato
  independente de quantidade a que o acrescimo se refere. A referencia e
  validada antes de executar o parser. A assinatura metamorfica inclui a
  relacao e seu alvo (owner/valor/unidade), nao apenas as duas quantidades.
- **Classificacao fail-closed:** sem observacao da origem, `silent-omission`;
  com span amplo mas sem pendencia sustentada, `increment-unproven`; com span
  e caminho S1 incluindo a origem do operador, o alvo e
  `unresolvedReason` nao nulo, `traceable-unresolved` (nunca `structured`).
  Mesmo a pendencia correta bloqueia `structurallyComplete` e a admissao
  simulada. O contrato produtivo `FoodObservation` nao representa relacao
  aditiva tipada; nenhuma evidencia textual e promovida a vinculo aprovado.
- **Controles independentes:** duas quantidades com o mesmo alimento e
  sem `mais` (`2 ovos e 2 ovos`) permanecem `structured` e admissiveis
  somente no simulador. O par com `mais` e uma referencia materialmente
  diferente (sem inferir diferenca de macros); falsos positivos com operador
  omitido, apenas capturado no span, ou resolvido sem prova sao rejeitados.
  Testes irmaos cobrem quantidade igual escrita por extenso e quantidade
  distinta, alem de referencia malformada/target errado.
- **Prova CI:** `semanticConservation1341.evidence.test.ts` exporta
  `c1b-1341-audit-escape-40.json` no artifact existente
  `food-v2-c3-calibration-<HEAD>`, incluindo resultados por controle,
  `sampleSha` e limites. A matriz principal passa a contar a relacao como
  fato adicional, mas mantem teste diagnostico verde diferente de aprovacao
  semantica V2. Apenas os casos de calibracao foram estendidos; holdout
  permaneceu intocado. Nao ha alteracao de parser, schema publico, S3,
  persistencia, workflows, flags ou rulesets.

## Remediação A-1342-41 — identidade de ocorrência do alvo aditivo

- **Contraexemplo independente:** `2 ovos e mais 2 ovos e mais 2 ovos`, com
  três quantidades iguais e dois operadores `mais`. Uma referência adulterada
  podia apontar ambos ao terceiro `2 ovos`; o verificador anterior a aceitava
  e emitia assinatura igual à correta, ocultando uma troca de vínculo.
- **Regra:** um incremento só pode referenciar a próxima ocorrência rotulada de
  quantidade alimentar dentro do seu escopo, com correspondência injetiva
  operador–destino. Referências com alvo existente porém saltado, compartilhado
  ou em ordem incompatível falham antes de qualquer observação do parser.
- **Projeção:** a assinatura metamórfica inclui a posição ordinal do operador
  e do alvo entre ocorrências do mesmo alimento; offsets absolutos UTF-16
  continuam usados para validar origem, mas não para comparar reformulações
  equivalentes ou reordenações de alimentos independentes.
- **Controles:** dois casos de calibração, literal e numeral por extenso, são
  equivalentes; dois conjuntos válidos de quatro menções com destinos 2+3
  versus 2+4 precisam ter assinaturas diferentes; mutantes de reutilização,
  salto e inversão de alvos são rejeitados. Três observações estruturadas de
  quantidade sem prova aditiva permanecem com dois `silent-omission`, lote
  diagnóstico incompleto e admissão `false`.
- **Evidência:** o teste `semanticConservation1341.evidence.test.ts` publica
  `c1b-1341-audit-escape-41.json` no artefato do CI exact-SHA existente.
  Todos os controles pertencem ao split de calibração. Holdout, parser,
  contrato público, nutrição, S3, persistência, workflows e rulesets não
  mudaram. O CI verde do experimento não aprova a LCL para cutover.

## Remediation A-1342-42 - complete lexical owner identity

- **Failure class:** the diagnostic reference validator previously accepted
  `owner="ov"` inside the source name `ovos`, even if a forged observation and
  its evidence used the same fragment. That is a false positive for authored
  source material, not a failure of productive LCL extraction.
- **Correction:** `sourceOwnerOccurrences` now requires exact original-text
  matching with Unicode lexical boundaries (letters, combining marks, numbers,
  connectors, hyphens and apostrophes). The same source rule protects declared
  owner alternatives. It does not infer synonyms, nutrition or pluralization.
- **Adversarial controls:** reject prefix, interior, suffix, accented-word and
  hyphenated-name fragments, including a schema-valid forged observation and
  ambiguous owner alternatives; accept complete names, punctuation delimiters,
  and an independent later `ovo` despite an earlier `ovos`.
- **Proof:** the existing Vitest runner writes
  `c1b-1341-audit-escape-42.json` into the C3 calibration artifact with
  exact-HEAD `sampleSha`, positive/negative results, and the boundaries of the
  claim. Mutations are calibration-only; the authored holdout remains intact.
- **Boundaries:** diagnostic oracle only, with no changes to the productive
  parser, `FoodObservation` schema, S3, flags, entrypoints or persistence. A
  green diagnostic is not a V2 semantic approval, independent audit or merge.

## Remediação A-1342-43 — proprietário da quantidade na ocorrência correta

- **Falha demonstrada:** o oráculo podia validar `2 ovos` como quantidade de
  `banana`, ou `1 banana` como quantidade de `ovos`, quando a referência e a
  observação falsificadas usavam um escopo amplo. A identidade localizada em
  outra parte da frase não comprova o vínculo desta quantidade.
- **Invariante do oráculo:** cada `food-quantity` ou `food-mention` precisa
  conter exatamente uma ocorrência lexical íntegra do proprietário no próprio
  `surface` rotulado. Uma referência alimentar não pode englobar o fato
  alimentar independente de um irmão. Modificadores, negações e incrementos
  continuam podendo apontar para o proprietário dentro de `scope` sem exigir
  que o nome apareça no modificador.
- **Refutação:** o Vitest existente `semanticConservation1341.evidence.test.ts`
  rejeita as duas atribuições trocadas, duas superfícies amplas que englobam
  alimento irmão e uma menção emprestada. Confere também
  `validateC1bReference`, `evaluateC1b` e `attemptDiagnosticBatchAdmission`.
  Controles positivos preservam a frase simples com escopo amplo e claims
  locais, ordem inversa, quantidades repetidas e fração escrita por extenso.
- **Evidência exact-SHA:** arquivo `c1b-1341-audit-escape-43.json` no artefato
  já publicado pelo runner existente (`food-v2-c3-calibration-<HEAD>`), com
  casos esperados/observados e `sampleSha`. Sem mudanças no parser, no
  contrato público `FoodObservation`, nutrição, S3, gravação ou workflows.
  Um teste diagnóstico verde não certifica a conservação semântica produtiva;
  manter `adjust-ADR-contract-before-D1-semantic-cutover` e exigir auditoria
  independente no novo HEAD antes de Ready, merge ou fechamento da #1341.

## Diagnóstico versionado de incremento com quantidade indefinida

`r3-pending-increment-v2` e o verificador de teste `r3-material-proof-v2`
permitem conferir evidência do operador de um incremento cujo valor não foi
escrito. Não substituem os perfis v1, o comparador amplo, a observação pública
ou a projeção produtiva. O filho tipado fica exclusivamente no item
`affected`, aponta para o operador na fonte UTF-16 e contém
`unresolvedAmount: null`, sem quantidade, alvo, identidade ou unidade
inventados. Nenhuma cláusula fica apta a resolver ou gravar por isso.

O recorte cobre o quantificador literal indefinido `um pouco` depois
de `mais`: uma cláusula inteira ou um residual já retido por coordenação
`e`. No caso coordenado, uma medida anterior com prova permanece independente;
o gabarito precisa cobrir cada cauda dessa cláusula, com ocorrências e âncoras
distintas. Vírgula isolada, alternativa `ou`, retomada por `de`, negação,
termo protegido ou alvo não provado não servem de autorização. Uma alternativa
ou negação no mesmo bloco impede a prova, mesmo antes de uma divisão por `e`.
Pontuação dentro de fala citada ou grupo delimitado não restabelece a
autoridade do bloco. Um bloco separado depois do fechamento ainda pode
trazer evidência. O operador e a coordenação não podem pertencer a uma
expressão que o léxico protege, inclusive quando ficam em sua primeira ou
última palavra. A prova valida o snapshot léxico fixado tanto no gabarito
quanto no resultado antes de ler os rótulos. Um papel de identidade exato
ou em conflito, ou uma proteção relevante que dependa de relógio não fixado,
não admite a reivindicação neste perfil. Entradas inativas não bloqueiam.
O produtor e o verificador inspecionam esse contexto diretamente no original;
concordar sobre os offsets locais não substitui a prova do escopo. O recorte
não prova uma segunda medida dentro do próprio residual retido, como leite
quantificado antes do incremento. Um escopo afetado sem filho tipado é falta
de evidência no verificador, não confirmação da pendência.

O perfil é conferido nos manifestos/recibos e na saída antes de ler o
gabarito. Use `prepareUnquantifiedMaterialProofInputs`,
`preflightUnquantifiedMaterialProofReference` e
`compareSealedUnquantifiedMaterialProof` somente com o mesmo perfil. Os
controles existentes são fixtures conhecidas, não amostra reservada nem
prova de generalização. Não altera o estado do F34, a ativação V2 ou qualquer
porta de persistência.

## Evidência de esclarecimento na revisão opt-in R4

`diagnoseFoodMaterialClarificationEvidence` e
`parseFoodMaterialClarificationObservationBatch` exercitam a decisão de
27/11/2026 na ADR. A revisão 4 mantém o mesmo formato de observação e acrescenta
um papel lexical interno. O novo campo fica nulo nas observações que não carregam
essa prova. Ele nunca confere identidade, porção, vínculo nutricional ou registro.
Um decodificador estrutural não prova generalização ou autorização de consumo.
O recorte inicial é uma continuação coordenada que o contrato pendente já
tipa. Para a prova literal usa medida métrica decimal (`ml`, `g`, `kg`) e,
quando escrito, um único núcleo nominal introduzido por `de` e confirmado
pelo inventário positivo inicial do R4 (`açai`, `açaí`, `cacau`, `café`, `caju`,
`jaca`, `leite`). O inventário só confirma o papel da palavra escrita,
não a identidade do alimento. Um termo fora dele, duvidoso ou em conflito
não recebe prova: as duas pendências são preservadas, sem reclassificar o
trecho como “sem nome”. A abstenção não conta como cobertura da família.

- Controle nomeado: açúcar medido em item independente; `100 ml de leite` no
  trecho retido antes de dois “mais um pouco”. O primeiro pendente tem a medida
  literal e o nome escrito, associados somente ao próprio operador; os dois
  incrementos têm âncoras distintas e continuam sem alvo e sem medida.
- Controle A-133915 com uma única continuação: no fixture público de café com
  açúcar e `100 ml de leite com mais um pouco`, em texto e transcrição sintética,
  o campo legado `writtenMeasureForClarification` continua ausente. No R4
  opt-in, só a observação pendente conserva a medida literal e o nome escrito,
  com âncoras de fonte e vínculo ao próprio operador. O incremento permanece
  sem dono e sem quantidade resolvidos. É caracterização focal do R4,
  não reexecução do fluxo V1, prova do R3 selado ou aceite de A3.
- Controle sem nome: `100 ml com mais um pouco e mais um pouco` preserva o volume
  como escrito e não atribui o volume a um alimento vizinho. Decimal e origem
  Unicode são avaliados em texto e transcrição sintética.
- Refutações: nome, medida, unidade, operador e fonte trocados, escopo negado,
  alternativa, aspas e fragmentos fora da observação; rejeitar a promoção para
  `quantityHints`, `unresolvedAmount` ou leitura R2/R3. O resolvedor vigente
  deve recusar a revisão nova antes de ler conhecimento ou preparar dado pendente.
- As observações independentes preservam seus fatos. Não mudar o resultado
  padrão, os dois perfis diagnósticos anteriores, nem o verificador selado R3.
  A rotina ou teste não cria lote elegível, efeito de gravação ou migração.

Este recorte não abre a reserva, não congela o P0, não encerra F34, #1341 ou
#1297 e não autoriza a integração dos entrypoints de #1308. Os testes
`linguisticClarificationEvidence.test.ts` e
`corpus/semanticConservation1341.clarification-evidence.test.ts` são fixtures
autoriais públicas do repositório, sem provedor de IA, base ou dados reais.

### Comparação selada de pares (diagnóstico R3 V2)

O diagnóstico por pares reutiliza a captura e o comparador de escopos do
perfil `r3-material-proof-v2`. O avaliador recebe o plano e um alinhamento
de ocorrências com compromissos independentes do pré-registro. O alinhamento
vincula o SHA-256 do plano e identifica os fatos pelos índices da referência
fixada, não pelos IDs do parser nem por offsets idênticos em frases
diferentes. Plano, recibo, projeção e alinhamento são confrontados antes de
ler a referência; o formato do recibo não muda. Pré-voo e avaliação usam
a mesma validação de exclusões, células, famílias e pares. O avaliador
recebe os pisos e as exclusões históricos do protocolo independente, não
do plano avaliado. Índices que se repetem ou não formam correspondência
um a um são recusados antes dos rótulos. O mesmo caso precisa ter o
mesmo número de ocorrências em todos os pares, independentemente do lado;
pares que não compartilham casos podem ter tamanhos diferentes. A contagem de famílias com fatos
do tipo declarado só pode ser decidida com a referência e antecede a
pontuação.

Cada membro deve comprovar todos os fatos declarados no escopo avaliado,
incluindo os irmãos. Omissão, duplicata, evidência estranha ao escopo
rotulado ou fato incompatível impedem um resultado favorável. O comparador
reporta por estrato e ordinal, sem despejar conteúdo, rótulos ou IDs. O
contraste compara a mudança de valor de uma única medida explícita de
ingrediente ou de um incremento com quantidade literal e sem atribuição.
Nesse segundo caso, as duas ocorrências permanecem pendentes e sem dono,
e a unidade não muda. Um incremento indefinido pode ser preservado sem
quantidade, mas não recebe crédito como contraste de valor. As duas
formas não devem ser somadas como se fossem a mesma evidência no estudo.
A direção é conferida contra as duas referências; duas
saídas igualmente erradas não demonstram preservação. Donos e ingredientes
são comparados a partir do literal de origem em NFC, sem distinguir
maiúsculas, mas preservando diacríticos. Equivalências que exijam aliases
ou troca de grafia não são inferidas por este diagnóstico. A comparação atual
é entre casos da mesma modalidade, partição e família. Não evidencia
equivalência texto/transcrição, persistência, custódia oficial, autorização
da reserva ou aceite do A3. Contagem de declarações no pré-voo não é
contagem de resultados.

O pré-voo lista em `unsupportedValueContrastKinds` os tipos declarados para
mudança de valor que o alinhamento atual não aceita. Essa lista é diagnóstica:
negação local e irmão independente ainda podem ser fatos acompanhados em
pares válidos, mas não ganham crédito como contrastes autônomos de valor.
Uma lista vazia não valida o alinhamento, as referências individuais ou os
resultados. Os pisos do pré-registro permanecem inalterados.

### Transferência explícita de vínculo entre dois alimentos (diagnóstico)

As frases públicas de café e pudim exercitam o produtor R3 V2 e o oráculo
selado em texto e em transcrição sintética. A reordenação preserva o dono
do açúcar; a transferência literal de 2 g de açúcar do café para o pudim
preserva a quantidade e é inválida como contraste de valor.

O auxiliar isolado de projeções compara a transferência por papéis: o fato
com ingrediente e o irmão sem ingrediente trocam os dois donos originais,
sem mudar ingrediente, valor, unidade, estado ou os demais fatos. A medida
do alimento inteiro segue o dono original, não o papel no par. Cada membro
observado precisa coincidir com sua própria referência.

Planos e alinhamentos na versão 1 continuam a pontuar somente preservação
e mudança de valor. Na versão 2, a transferência tem declaração, seleção
e mínimo de famílias próprios (`transferOwner`), além de resultado em
`transfer-owner`. A seleção exige índices distintos para o ingrediente
medido e o irmão independente; trocar o tipo de seleção, ou fornecer dois
seletores no mesmo par, falha antes de ler os rótulos. Os fatos e as
medidas integrais são conferidos no oráculo após essa validação. O
contraste de valor e a transferência não contam um para o piso do outro.
Além das contagens de pares, o relatório v2 traz `pairFamilyStrata`
por divisão, modalidade, tipo de fato e relação. Ele distingue famílias
declaradas, famílias com todos os pares daquele estrato aprovados e
famílias com pelo menos um par não aprovado, sem expor identificadores.
Vários pares aprovados da mesma família contam uma vez; um par não
aprovado impede o crédito da família naquele estrato. O relatório v1
não muda. Isso não mede famílias aprovadas no estudo A3 nem demonstra
custódia.

### Diagnóstico público: mesmo ingrediente em dois alimentos

Por modalidade (texto e transcrição sintética), três enunciados contêm
duas ocorrências locais de canela ligadas a pão e mingau, respectivamente.
Uma inversão da ordem preserva as duas medidas; alterar apenas a medida
do pão não altera a do mingau. As referências foram escritas a partir dos
trechos originais, antes da captura, e o comparador exige prova de ambas
as ocorrências para aprovar o par. Alinhamento entre donos diferentes ou
seleção da medida que não mudou invalida a referência; omissão ou troca
de valores na saída desqualifica o par. Duplicar a mesma ocorrência de
medida sob outro ID é recusado no contrato antes da leitura do gabarito.
A evidência descreve o perfil atual, sem mudança de parser, equivalência
entre modalidades, custódia ou crédito no estudo A3.

### Equivalência entre texto e transcrição sintética (diagnóstico público)

Um diagnóstico test-only separado compara exatamente um caso de texto
e um de transcrição sintética, da mesma família e partição. A declaração
fixa o manifesto, a projeção e a bijeção de ocorrências antes da leitura
do gabarito. Cada captura deve provar seus próprios fatos, incluindo
origem, escopo, dono e medida. Os offsets podem diferir; não se aceita
uma equivalência por duas saídas igualmente erradas.

O resultado é separado dos pares da mesma modalidade e não entra em
seus pisos ou contagens de famílias. Não avalia áudio, reconhecimento
de fala, equivalência populacional, custódia ou estudo oficial A3.

### Perfil individual adicional de avaliação A3 (test-only)

A avaliação individual `a3-individual-material-proof-v1` é uma extensão
isolada de suporte aos testes da #1341. A referência continua independente
do produtor: declara fatos, donos, medidas, operadores, ingredientes e
âncoras UTF-16 no texto original. O pré-voo valida a estrutura e as
ocorrências, incluindo coberturas por âncoras atômicas, sem aceitar o
escopo amplo como prova de materialidade, reutilizar uma quantidade para
dois papéis ou cruzar donos. Formas escritas e decimais são expectativas
autorais; a validação estrutural não comprova a correção semântica da
referência nem sua autoria. O avaliador exige evidência da observação,
valor, unidade, dono e vínculo; não infere quantidade nem proprietário
para uma pendência. Âncoras nominais são conservadoras e nomes compostos
exigem autoridade léxica exata e inequívoca; operandos nomeados sem prova
tipada não são representáveis. Omissões, duplicidades, incompatibilidades, escopo
ou afirmações adicionais não constituem sucesso de caso.

Manifesto, relógio léxico, projeção, recibo e resultado têm vínculo exato;
a projeção cega não inclui rótulos. O perfil rejeita referências não
representáveis, inclusive formas sem prova tipada de material, e não as
converte em casos aprovados. O formato do recibo deste perfil inclui o
relógio fixado, portanto não é intercambiável com a rota de captura
anterior. Os perfis R3/R4, parser, contratos produtivos, flags e
persistência permanecem inalterados.

Os testes públicos discriminam cobertura de âncoras, donos, quantidades
e pendências, além da comparação de múltiplas afirmações em um wire
sintético construído, que não demonstra capacidade do produtor de gerar
tais afirmações. Não há acesso à coorte reservada nem evidência de
representabilidade integral da coorte. O estudo prospectivo A3 individual
continua condicionado ao pré-registro de suas quatro classes, custódia,
validação oficial integral, aprovação da rota de captura e autorizações
específicas antes da captura e antes da abertura da referência. AC5 e F34
histórico permanecem separados; não se contabiliza pré-voo ou teste
sintético como homologação A3 ou liberação da migração de canais.


### Perfil individual adicional v2 (somente referência e avaliação test-only)

`a3-individual-material-proof-v2` possui manifesto e recibo próprios,
com os mesmos pinos de entrada, léxico, relógio, ADR, lockfile, parser e
comparador. Os três pontos de entrada com sufixo `V2` não aceitam selos
v1; os pontos de entrada anteriores continuam no perfil v1. Nenhuma
alteração de formato ou produtor R3/R4, captura oficial ou regra de AC5.

Cada linha de referência v2 declara `facts`, `outsideFood` e
`nominalAuthorities` (arrays explícitos, ainda que vazios). A cobertura
é dos spans atômicos UTF-16 do original, incluindo os trechos declarados
fora do escopo alimentar, sem sobreposição e sem esconder material em
escopos largos. Um trecho `politeness` exige literal exato e testemunho
restrito de cortesia isolada na extremidade, sem conflito léxico, inclusive
quando o termo governado literal atravessa a fronteira do span, com
pontuação e variação de caixa; frase
desconhecida, unidade, medida, negação, qualificador ou comando não é
aceito por mera classificação autoral. `operation-clue-unmeasured` admite
somente a categoria fechada de verbos de consumo na primeira pessoa,
pretérito (comi, almocei, jantei, lanchei, tomei, bebi, consumi, com
pronome eu opcional), em prefixo delimitado; a operação
continua significativa segundo a ADR §7, registrada separadamente como
não medida e impede declarar caso completo. Data, destino, comando ou
ambiguidade fora do recorte continuam recusados; não criar parser de operação.

Nominal composto/hifenizado exige span/literal, ID e variante da entrada
governada exata no snapshot independente já fixado. Verificar átomos,
papéis, conflitos e o termo literal da entrada, sem adicionar aliases
por caso; qualificador material separado não é encoberto pelo nominal.
A identidade composta do dono exige também seu vínculo léxico declarado.
A referência não autentica autoria/custódia pela mera presença desses
campos; a decisão independente e o pré-registro permanecem necessários.

`pending-increment-extended` declara `operatorLiteral` e
`operatorKind: additive` no span exato, limitados às expressões aditivas
mais, a mais, acréscimo de (com ou sem acento). Admite uma medida canônica
numericamente verificável no literal, uma indefinição de porção via
`indefinite` (span, literal exato, `kind: uncertain-portion`, da categoria
fechada definida no helper), OU `unresolvedUnitMeasure` com medida,
numeral e unidade ancorados separadamente, valor numeral exato e ID/alvo
de uma única entrada governada do tipo unit_term ou portion_term; o motivo
é `governed-unit-without-canonical-proof`. Essa unidade não pode já ser
canonicamente reconhecida. Não inferir conversão nem valor de palavras
numerais não comprovadas. Os três modos de medida são mutuamente
exclusivos. O marcador e a indefinição não podem encobrir termo governado
que intersecte os spans. Literal desconhecido, marcadores não aditivos,
unidade não governada, numeral não verificável ou quantidade qualificada
fora da gramática continuam recusados; nenhuma aceitação irrestrita por
classificação autoral. O recorte não é um parser de operações nem de
medidas. Cada extensão ainda exige cobertura atômica local, operandos
quando presentes, e vínculo `owner_unknown` ou
`owner_ambiguous` com alternativas por spans distintos de donos já
inventariados no caso. Não inventar observation IDs, escolher alternativa,
converter porção em gramas ou aceitar um escopo retido como prova do fato.
O R3 atualmente validado não comprova essas formas estendidas: permanecem
no denominador (`unsupportedReferenceFacts`), ausência é missing e wire
inadequado é mismatch/recusa, nunca abstention credit ou caso completo.
`operationUnmeasured` é contabilizado separadamente das expectativas
alimentares. A comparação continua apenas diagnóstico, sem autorização de
persistência, decisão de produto, equivalência retroativa ou aceite A3.

Os controles são públicos e fictícios. Os wires explicitamente construídos
para provar um oráculo não demonstram capacidade de produção do parser.
Não acessar coorte, gabarito, reserva, captura, R2/R3/R4 produtivos ou
dados reais para ajustar estes critérios; se a representação independente
não for comprovada pela saída, manter a lacuna e o denominador.

## Diagnóstico versionado de alternativas explícitas de dono (AC4/AC7)

`r3-pending-owner-alternatives-v1` é um opt-in inativo separado. Usa o
mesmo schema R3, sem alterar a projeção ordinária, R2, R4 ou os perfis v1/v2.
Conserva somente a cláusula inteira de incremento com medida explícita
e destinos literais alternativos (*para* nominal, *ou para* nominal). Cada
destino precisa denotar exatamente uma ocorrência nominal anterior,
observada e não vetada na mesma fonte, modalidade e texto original, com
evidência de nome literal e span UTF-16. Não infere por proximidade, variantes,
sinônimos, ordem ou lista de alimentos; alternativa faltante, repetida,
homônima ou contexto protegido/negado/ambíguo preserva `affected` sem filho
tipado. Por conservadorismo, um escopo anterior retido impede confirmar a
unicidade do conjunto. Uma continuação sem destinos explícitos mantém os
controles históricos de `owner_unknown`. Somente um conjunto integral
com pelo menos dois IDs distintos pode usar `owner_ambiguous`, com quantidade
material ancorada e sem materializar identidade, ingrediente ou alvo.
O wire não representa a âncora individual da menção de destino: a prova
do conjunto de ocorrências não certifica essa âncora nem uma identidade
nutricional.

`a3-generic-reference-v3` é o sucessor do mesmo comparador genérico para
esse wire exclusivo, com manifesto, recibo e pins próprios. Não reutilizar
selos anteriores. A capacidade adicional exige referência independente
com alternativas distintas, alvo nulo, quantidade exata e donos suportados,
cujo escopo e âncora de nome sejam anteriores ao incremento (a observação
vinculada no wire também deve anteceder a pendência);
o comparador reconcilia cada dono/medida e inversa antes de vincular o
conjunto exato de IDs às alternativas autorais. Ausência, candidato extra,
âncora trocada ou referência suportada não provada não recebe crédito.
Classes não mensuráveis continuam no denominador; o contexto/menção de
destino não codificado permanece não mensurado. A autoridade da
classificação autoral continua dependente de revisão independente.

O retorno `privateTrace` apenas deste sucessor reúne fatos, disposições e
ocorrências consideradas com IDs/âncoras, separando vínculo provado de
observação examinada; filhos ausentes preservam a identidade da ocorrência
afetada. Inclui duplicidades, extras e pares e reconcilia os agregados do
mesmo comparador. Não é outro oráculo. Manter a trilha e o relatório
individual exclusivamente na custódia privada; usar somente a projeção
`summarizeGenericReferenceV3` para obter os agregados sem IDs/âncoras; compartilhar somente
agregados autorizados, nunca IDs, spans, rótulos ou saídas individuais em
logs, issues ou chats públicos. As fixtures públicas demonstram apenas
este recorte estrutural/diagnóstico; não medem generalização, efeitos
operacionais, AC3/AC5/AC9, F34, homologação ou acurácia privada.

## Emenda prospectiva A3 — adjudicação direta de evidência canônica selada (v1)

**Estado: preparação, autorizada em 30/12/2026; não congelada nem executada.**
Identificador do procedimento: `a3-sealed-evidence-adjudication-v1`. Não é
um perfil de wire, um comparador, uma nova coorte ou versão da ADR.
A autoridade normativa continua sendo a [#1341, AC3/4/5/6/7/9](https://github.com/crgasparoto-br/controle_calorias/issues/1341)
e a ADR §§4, 7, 16, 17 e 20. A emenda trata somente a forma de
medir a evidência prospectiva quando os formatos restritos de referência
dos comparadores não admitem uma declaração autoral fiel. Não dispensa
a validação dos produtores, o oráculo independente, os controles negativos
ou a demonstração histórica. O congelamento, a captura e a abertura do
gabarito para avaliação seguem decisões separadas. Esta seção não
autoriza essas ações, acesso à reserva pelo implementador, nem release.

### Unidade de estudo e decisão antes da captura

Preservar os quatro originais custodiados, suas versões e hashes, inclusive
autoria e complemento, e a coorte já definida: 23 casos, 16 famílias,
38 fatos materiais e sete pares; A (12 casos/18 fatos), B (9/16), C (2/4).
Nenhum caso, fato, membro de par, família, split ou modalidade é excluído,
duplicado, transferido ou substituído. Verificar, na custódia, as quatro
classes obrigatórias e as duas modalidades (oito células), separação
calibração/reserva, e o alinhamento e contraste de todos os sete pares.
Os números não comprovam cobertura por si. O autor e o revisor não recebem
saídas do produtor antes do congelamento. O operador não recebe originais
de referência, gabarito, alinhamento, contraste, nonce, famílias ou splits.

A pré-validação anterior de A/B rejeitou 21/21 referências **antes** de
qualquer captura, não 21 erros do produtor. Preservar os resultados,
relatórios e selos anteriores. Não repetir a mesma pré-validação nem
corrigir a referência para fazê-la caber na gramática de um comparador:
o oráculo nesta emenda é o conteúdo autoral original, não seus derivados
recusados nem o wire. Não se reaproveitam selos de um procedimento
anterior como se pertencessem a este. O painel público da #1587 continua
somente prova condicional da viabilidade do método, incluindo 14 fatos
`UNSUPPORTED` e dois pares `NOT_MEASURED` do perfil B; não é parte
da reserva nem uma demonstração de sua admissibilidade.

Em **uma única revisão independente pré-congelamento**, confrontar a
documentação original já existente com a capacidade explícita de cada
rota abaixo, sem rodar produtor nem pré-voo oficial. Conservar a
especificação autoral e registrar, apenas sob custódia, para cada
expectativa: fonte/modalidade, span(s) UTF-16 e literal(es) original(is),
escopo, dono e papel material, quantidade/unidade e sua vinculação ou
motivo/alternativas de incerto, e a evidência tipada necessária no wire
(forma, campo/relação e critério de aceitação). Para cada par, conservar
a bijeção de ocorrências/fatos e a relação autoral, com exatamente os
campos que devem mudar ou permanecer. Não preencher lacunas do
original com novas expectativas, exemplos, normalizações, aliases ou
rótulos a partir da saída. Um envelope grande não substitui âncoras
materiais. Delimitadores, palavras de ligação, discurso e contexto
devem manter classificação explícita e justificativa independente;
não esconder material em categorias inertes.

Essa revisão decide **antes** da captura se existe prova tipada e
transportável para cada expectativa e contraste, e se todos os controles
requeridos têm fronteira real observável. O escore formal anterior
continua inalterado. Um fato que o comparador estreito não consegue
pontuar pode ser mensurável pelo procedimento direto **somente** se
o revisor pré-declarar o testemunho positivo explícito do contrato
canônico já existente, sem adivinhar seu valor futuro. O fato
realmente sem campo/relação/âncora no wire não tem testemunho;
`UNSUPPORTED` ou `NOT_MEASURED` não conta como êxito. A revisão não
afirma resultado observado nem permite tirar o fato do denominador.

Decisão única: **preparável** apenas se 23/38/7 estiverem intactos,
a cobertura e a representabilidade de todas as expectativas/contrastes
obrigatórios estiverem justificadas antes de ver a saída e as rotas de
transporte/validação abaixo forem utilizáveis com segregação verificada.
Caso contrário, **bloquear** com uma causa concreta (autoria/fidelidade,
campo/âncora/relação canônica ausente, rota/envelope/validação de
transporte indisponível ou independência impossível). A falta de acesso
aos originais também bloqueia; não reconstruir, remapear automaticamente
ou gerar coorte substituta. Não repetir a revisão sob os mesmos pinos e
mesmo impedimento. Lacuna real de contrato segue #1298/ADR, sujeita a
decisão explícita do proprietário.

### Reuso das rotas, integridade do transporte e pinos

Base desta preparação: `develop@8be6c2ab04a31ae5f5fa98a5daf0777c35fe1e2c`,
árvore `5abb4a5961913701c1100286a560135d3ea40caf`; ADR SHA-256
`ed482aba87929d96f3b0a258669ad213e23ff6fff1f1099ac59ec459e255e3f5`;
lockfile SHA-256 `13e818f9072e4836c7cc0557c393a60cca3471c9b6b79398275dced4b95969d2`.
No eventual congelamento pinem-se a versão/hash desta emenda, o
commit/árvore exatos do checkout autorizado, ADR, lockfile, produtor,
contratos, comparadores, driver/envelope existente, runtime e dependências,
revisões de conhecimento/política/léxico e relógio lexical, hashes de
snapshot, quatro originais, entradas, projeções cegas, referência/pareamento
independente com alinhamento, manifestos por rota e identidade de estudo.
Se outro checkout for selecionado, é necessária conferência explícita de
todos os pinos, não migração automática de selos nem novo estudo.

| Rota original preservada | Produtor e preparação existentes no checkout de referência | Validação existente e limite |
| --- | --- | --- |
| A / `r3-material-proof-v2` | `diagnoseFoodMaterialUnquantifiedIncrements` e `prepareUnquantifiedMaterialProofInputs` (wire `r3-pending-increment-v2`) | `compareSealedUnquantifiedMaterialPairs`; suporte material blob `15d5625ed5c89276a5c4ce28cffbd6e4c7e6d8a4`. Escopos estritos, observações normais e pendências ancoradas; filho ausente não prova fato. |
| B / `a3-generic-reference-v3` | `diagnoseFoodMaterialOwnerAlternatives` e `prepareGenericReferenceInputsV3` (wire `r3-pending-owner-alternatives-v1`) | `compareGenericReferenceV3`; suporte blob `ca69c1a948a7dd2b1e4108accbe69ab4cb859541`. Alternativas explícitas de dono, não âncoras de menções de destino; conectores/contexto/qualificadores etc. podem não ter prova tipada. |
| C / envelope local de polaridade já qualificado | `inspectLocalIngredientPolarity`; pin de produtor, relógio, snapshot, modalidade, confiança de transcrição quando aplicável e envelope local existente | `parseFoodMaterialObservationBatch` e correspondência da cadeia de recibo/saídas; controles públicos `assertScopedPolarity` (fixture blob `b0e84ba1ce6d78219f0d159d82ac6813eb5acef7`). As expectativas públicas da fixture não são gabarito da reserva. |

O produtor `linguisticComprehension.ts` tem blob
`b3e9a4b9dda8d2eef1711bda582b6f20e3385729` e `schemas.ts` blob
`4af111ec00974917bd31293a960674163c2eca12`. A execução pública #1587
(`semanticConservation1341.public-viability.test.ts`, blob
`5d0be7633ab56233f477db20a17bc603be69e260`) documenta a ordem real
manifestos/projeções → produtores → recibos/saídas → comparação; não
se executa esse teste com a reserva nem se reutilizam seus labels,
léxico, relógio ou resultados como autoridade privada.

A/B conservam os formatos e discriminantes de manifesto/recibo dos
perfis existentes. `labelsSha256` compromete os bytes de referência
da rota sob custódia; na emenda, o compromisso externo com os quatro
originais e o alinhamento autoral é adicional e obrigatório. Se
derivados formais anteriormente recusados estiverem associados ao
manifesto da rota, conservam-se os bytes e seu estado de rejeição;
nenhum novo label é inventado para passar. O manifesto serve à
identidade do transporte por esta emenda, não atesta a admissibilidade
formal dos labels. Não transformar a projeção cega em pré-validação
da referência.

Depois da autorização de captura, o custodiante usa exclusivamente os
projetores e mecanismos de captura existentes a partir dos pinos
congelados; o operador recebe somente projeção cega e parâmetros
autorizados. Uma vez, sem abertura de referência, selar a ordem completa
de saídas reais de cada rota, manifesto e recibo, com SHA-256 individual
dos bytes e registro exclusivo de início/conclusão. Recibo deve vincular
estudo, rota, run/attempt, checkout/árvore, manifesto, entrada/projeção,
relógio e saídas; onde campos forem ausentes do wire de recibo existente,
preservar o wire e vincular os digests no registro externo já utilizado
pelo mecanismo de captura. Hash local sozinho não autentica execução,
identidade do operador ou independência. Falha técnica/saída ausente
permanece registrada; uma nova tentativa não pode selecionar resultados
nem ocorrer após acesso ao gabarito. Sem autorização separada e causa
operacional prevista antes do congelamento, não há retentativa.

Antes de liberar qualquer referência ao avaliador, conferir de volta
os selos, a identidade 23/23, 18+16+4 expectativas comprometidas e a
conclusão real da captura. Em A/B, reutilizar a fronteira integral
pré-label dos próprios comparadores acima, **sem executar sua avaliação**:
eles validam pinos, recibo, cardinalidade/identidade, wire/versão,
`parseFoodMaterialObservationBatch`, proveniência, ordem pai/filho
das pendências e, em A, o plano/alinhamento formal quando aplicável,
antes de chamar `readLabels`. Quando a revisão pré-congelamento demonstrar que o plano formal A não é
admissível, conservar sua rejeição e fixar, antes da captura, o uso de
`compareSealedUnquantifiedMaterialProof` (mesma validação de captura
sem scoring por par), com alinhamento autoral mantido no compromisso
externo; nenhuma conclusão de par formal é inferida. Não se escolhe a variante
após ver resultados. O chamador
custodiado pode fornecer a `readLabels` exclusivamente um callback
que incrementa um contador local e lança **um objeto sentinela
criado apenas para essa invocação**, sem abrir qualquer arquivo ou
referência. Aceitar somente a mesma identidade de objeto capturada e
uma única chamada, nunca o texto da exceção, retorno normal ou
qualquer outro erro. Atingir essa fronteira prova apenas transporte
e validação pré-label, não aprovação do comparador, pré-voo da
referência ou medida. O sentinela é a própria exceção devolvida na cadeia
de chamadas; nunca se transforma em PASS ou relatório de comparação. A
comparação formal existente só recebe
labels se já admissíveis e após autorização de avaliação; seus
resultados continuam separados. Em C, conferir os recibos/digests
do envelope já qualificado e a validação canônica de todas as
observações, com as mesmas exigências de identidade, modalidade,
fonte, faixa UTF-16, unicidade e proveniência; nenhum label é lido.
A ausência de uma rota/envelope vigente que satisfaça essas
verificações é um bloqueio anterior à captura, não permissão para
inventar driver, fixture ou substituição.

A ordem de chamadas é verificável no código já pinado: no suporte
material, `compareSealedMaterialProofFor` (L1179–1209) conclui
`validated`/proveniência e a estrutura do plano antes de `readLabels`;
no suporte genérico, `compareGenericReferenceFor` (L600–612) conclui
`captured`, recibo, relógio e snapshot antes de `readLabels`.
As funções exportadas acima delegam diretamente, sem capturar a
exceção do callback. O controle negativo reutiliza os testes
`semanticConservation1341.material-proof-reference.test.ts`
(verificação de recibo antes de abrir labels) e
`semanticConservation1341.generic-reference.test.ts` C16
(pins/run/saída adulterados e callback não chamado), além dos controles
V3 de origem, dono, dupla utilização, extras e pares. Não se registra
como validação executada uma leitura estática desses testes. A
qualificação futura do mecanismo label-blind, se requerida, é uma
verificação de integridade da rota existente, não outro estudo
semântico nem nova pré-validação da referência.

### Adjudicação independente após o selo

O revisor do resultado, em contexto segregado, recebe referência
original comprometida, captura íntegra e declaração de capacidade
prévia **somente após** a autorização separada e readback do selo.
Não é o implementador nem o operador; não pode corrigir labels,
selecionar outra captura, estender léxico, reinterpretar a entrada
como outro parser ou validar sua própria autoria. A independência
informacional/técnica/administrativa deve ser demonstrada antes da
transferência; se não demonstrável, não declarar estudo oficial.
Reutilizar o harness e seus relatórios formais onde admitidos e
contrastar diretamente os campos tipados remanescentes, de forma
auditável, sem criar novo programa de avaliação, schema ou score.

Para cada fato esperado, exigir testemunho individual: IDs da
observação/reivindicação/evidência ligados entre si, literal e span
half-open UTF-16 exatos da fonte, modalidade, escopo local, dono
inequívoco ou conjunto/motivo de alternativas explicitamente retido,
valor/unidade/medida e seu papel distinguindo quantidade principal,
ingrediente e incremento. Conservar multiplicidade e proveniência.
Negação exige papel tipado e operador/alvo corretos; item irmão
independente exige sua própria prova, não ausência de erro em outro
item. Quantidade ambígua exige pendência tipada com valor ausente,
alternativas/motivos esperados e nenhuma atribuição/consumo falso.
Não inferir por nome igual, proximidade, confiança, números iguais,
`rawInput`, `normalizedInput`, texto reproduzido ou um span amplo.
Evidência de observação não prova identidade nutricional, memória,
resolução ou gravação. `held` só prova a retenção explícita em sua
fronteira; não comprova um fato ausente, nem é sucesso operacional.

Inspeção inversa obrigatória: cada observação, claim e evidência
material emitidos deve ser reconciliado com expectativa própria ou
explicitamente identificado como extra/não justificado. Detectar
owner trocado, quantidade reutilizada, medida secundária omitida,
escopo/origem transplantados, duplicidade, negativação falsa e
aceite parcial inseguro, inclusive irmãos ocultados. Não inferir
acerto do silêncio. Para cada par, ambos os membros precisam provar
os próprios fatos e os contrastes/alinhamentos predeclarados; duas
saídas erradas iguais, contradição em identidade, medida, negação
ou vínculo, ou campo obrigatório não medido impedem o passe.
Os controles de refutação AC6 existentes devem ser reconciliados
com o alcance de cada fronteira: medida no dono errado, medida
secundária apagada, aceitação/gravação parcial. Se a superfície
executada não observa efeitos, não lhes atribuir aprovação.

Registrar por fato e par, sob custódia, a expectativa prévia, o
testemunho literal/tipado ou sua ausência, resultado e razão verificável.
Manter as disposições originais dos comparadores; uma prova positiva
direta, quando existente e pré-declarada, é evidência nova deste
procedimento, não conversão de `UNSUPPORTED` ou `NOT_MEASURED` em
êxito formal. Omissão, divergência, duplicata/extra material, falha
técnica, retenção sem testemunho, relação não demonstrada ou falta de
evidência obrigatória permanecem falha/não medida, no denominador.
Não aceitar parcialmente caso/par obrigatório. Relatar 23 casos,
38 fatos e sete pares completos, inclusive ausentes, por rota, classe,
modalidade, split e família; oito células obrigatórias, sem misturar
modalidades de uma família como unidades independentes. Extras e
erros inversos são reportados separadamente, não reduzem contagens.
Nenhuma taxa é deduzida apenas dos resolvidos. Clarificações
necessárias/desnecessárias, custo, latência e efeitos só são medidos
quando de fato observados. Publicar apenas agregados autorizados,
pinos/receipts e parecer; IDs, raw, offsets, labels, nonce, traço
individual e evidências por caso permanecem exclusivamente privados.

### Parada de capacidade: R5 e aceites históricos

R5, mesmo após #1588/#1590/#1591/#1593, não é wire admitido nos
comparadores A/B. Não migrar automaticamente, converter R5 para R3,
inventar transporte de captura R5 nem considerar as disposições de
contexto prova de conteúdo semântico discursivo/operacional. R5
conserva observações/claims e fontes, mas não comprova por si todos
os 38 fatos/sete pares, a aquisição autenticada de áudio/imagem ou
os efeitos da cadeia. Se a revisão identificar expectativa que não
pode ser expressa ou selada nas rotas atuais, parar com essa
capacidade concreta pendente, sem reduzir denominador.

H01–H06 são prova histórica independente do estudo prospectivo.
Para H05, em
`resolver.ts` blob `f8ec217e2563c889ff8eb621e8b8e4f6f51c8afd`,
L874–883 e L1029–1056, o inventário com fonte indisponível ou não
textual/transcrita, associação ou escopo multissource impede prova
escalar do lote e mantém todas as decisões HELD antes de lookup.
Logo, dois braços com zero lookup em visão/misto são **não medidos**,
não evidência de supressão comercial (inclusive irmã textual válida).
O teste de texto/transcrição em `materialAcquisition.preview.test.ts`
blob `1d44a735aacf04cbe704660c1c8190abee60609c`, L413–430, comprova
zero/um somente do callback provisório externo V2, com leituras
locais/pending iguais, não a pesquisa semântica histórica de #1306.
H05 só ganha crédito ao observar a extração real nas quatro modalidades,
um limite comercial nomeado e legitimamente alcançável e o controle
habilitado não vacuamente positivo nessa mesma fronteira (no mínimo
o texto histórico), separando supressão de falta de autoridade HELD.
Revisitar apenas com capacidade real de admissão/adjacência e
eligibilidade de mídia e pesquisa governada aprovadas, sem pular
a retenção, relabelar o callback ou reexecutar V1.

F34 permanece incompleto, sem parecer original. Preservar A-133915,
resultados históricos V1 e todos os critérios #1341. A emenda,
sua aprovação documental e qualquer CI verde não liberam AC3/4/5/7/9,
#1308 decisória, Gate A/B, homologação, dados reais ou V2 produtiva.

### Qualificação pública automática do runtime da rota C (preparação)

**Estado: procedimento proposto, antes da execução; não congelado, não capturado, não avaliado.** Autorização do proprietário de 30/12/2026, 14h39 BRT, para eliminar Windows/ZIP/PowerShell e qualificar somente o mecanismo público em GitHub Actions. A tentativa local anterior (confirmação de modo offline) não comprova resultado; não é reaproveitada como aprovação, run ou recibo. O parecer privado anterior continua BLOQUEADO até a comprovação e a revisão focal independente; nenhuma nova revisão global ou acesso à reserva pelo implementador.

O recorte reutiliza byte a byte o driver prospectivo e o probe público revisados: `scripts/a3-c-public-runtime/driver.mjs` SHA-256 `7dc129cd3d449bd80e72e6ad299652400a5f1a95a9eb1c9ec1ffe4ec9bf04c2c`; `runtime-public-only.mjs` SHA-256 `f9fcd3d87eeb329c9c5252bdf88b1cf7987e5c95c96b54a406725812cac7ac65`; `source-pins.json` SHA-256 `7246e73df823f19622abf70c3e047d38c665207fa42f8f4195baf67421ad04e5`. O checkout do **produtor público e dependências**, separado do candidato desta entrega, é exclusivamente `a30296c64ac17da6c6b90103c233adb6974a9c11`, árvore `571f349d9a5a6dfef349abc61dca6c076efd2a26` (28 pinos, lockfile `13e818f9072e4836c7cc0557c393a60cca3471c9b6b79398275dced4b95969d2`). Não se adapta o commit escolhido, não se atualizam dependências ou pinos automaticamente.

O workflow público isolado `.github/workflows/food-v2-a3-c-public-runtime.yml` do GitHub Actions roda apenas o recorte exato de cinco caminhos numa PR do próprio repositório para develop (eventos opened/synchronize, tentativa 1); reabertura não dispara, não se autoriza reverter/reabrir ou repetir o mesmo HEAD para nova execução. O primeiro passo exige explicitamente runner_environment=github-hosted antes de checkout/qualificação; não altera o Agent-first gate, suas regras ou o fluxo normal de entrega. Os workflows vigentes não têm uma entrada para executar esse probe no checkout e runtime fixados; o gate padrão permanece Node 20. O workflow novo complementa, não substitui, a CI obrigatória. O candidato é verificado pelo HEAD real e pela lista exata de caminhos, antes de rodar. O runtime é Node v24.24.0, pnpm 10.4.1, tsx 4.20.6 e zod 4.1.12; instalação nova por lockfile congelado e sem scripts de dependências, sem cache externo. Actions fixadas por SHA, checkouts sem persistir credenciais (permissão GitHub de leitura somente no transporte da Action), nenhum secret do produto nem token encaminhado ao probe, nenhuma API/provedor externo. Após a instalação pública, a execução é por usuário não root em namespace de rede distinto, com ambiente mínimo sem token; falha de isolamento, identidade, versão ou dependência interrompe a qualificação sem fallback. Essa separação não é alegação de isolamento absoluto da infraestrutura GitHub.

A única entrada executada é o probe `--public-only`. Duas fixtures públicas existentes (texto e transcrição sintética) são processadas somente em memória, usando `inspectLocalIngredientPolarity`, seu reader canônico, `parseFoodMaterialObservationBatch` e os limites estruturais de manifesto/`outputIdentity` do mesmo driver; não se invoca a comparação semântica nem os modes de captura ou conferência de uma captura. Não há estudo, manifesto oficial, registro de captura, recibo ou resultados de um caso privado. Não inclui paths de originais/derivados, labels ou autorização de produção. O marcador técnico de início do probe registra somente que a fronteira de execução pública foi alcançada, nunca início da A3. A aprovação técnica requer agregado real `RUNTIME_QUALIFICATION_PUBLIC_ONLY`, 28 pinos, 2 fixtures, 2/2 validações canônicas e 2/2 identidades de driver, versões exatas, `labelsRead=0`, `privateInputsRead=0`, `receiptsWritten=0`, `capture=NOT_RUN` e `officialEvaluation=NOT_RUN`. A ausência de execução, qualquer falha ou resultado incerto é STOP, não êxito semântico nem autorização de retentativa. Não repetir execução do mesmo HEAD por reopen, revert, rerun ou tentativa cega.

Preservar apenas o agregado UTF-8 validado e o manifesto técnico com SHA-256 dos bytes do agregado, identidade de repositório/PR/base/HEAD/prévia/árvore, pino do produtor público, workflow SHA/blob, run/tentativa/job e ambiente de runner; não publicar saídas de observações ou stderr bruto. A falha deve permanecer explícita no check e, quando o workflow chega à finalização, no agregado STOP e indicador técnico de início/exit. O artifact é evidência de GitHub CI, não atestado independente: o revisor focal confirma na origem a PR, todos os pinos e o job/etapa realmente executados, conclusão success e bytes autenticados do artifact, sem executar código na custódia privada. Só então decide o impedimento de runtime da rota C, preservando a decisão separada de capacidade semântica privada e os denominadores 23/16/38/7. Nenhum crédito AC3/AC4/AC5/AC7/AC9, F FINAL, autorização de congelamento/captura/avaliação ou produção decorre da qualificação pública.

## Aceite C1b proporcional — revisão 31/12/2026

Aplicar a ADR §20, versão `2026-12-31-revisao-1341-aceite-proporcional-1`, a partir de sua integração auditada. Esta seção substitui **somente** as exigências anteriores de forma de comprovação de AC3, AC7 e AC9; AC1/2/4/5/6/8 e todos os requisitos de segurança, qualidade e auditoria permanecem. Nenhuma execução ou aceite decorre desta emenda.

- **AC3, LCL inativa (#1341):** inventariar regressões materiais rastreáveis da #1339 e executar contra expectativa independente na fronteira LCL/contrato canônico. Rastrear A-133915 e F34 em separado, com lacunas explicitadas; F34 continua incompleto, sem parecer original. Não exigir igualdade ou reexecução V1. O inventário [histórico](food-v2-semantic-conservation-1341-historical-inventory.md) é o ponto de partida. H01–H06 são obrigatórios na cadeia integrada da #1308, não no aceite isolado C1b; não há dispensa nem crédito antecipado para D1.
- **Prova prospectiva:** fixar candidato (SHA/configuração/revisões) antes da autoria/seleção independente de famílias inéditas. Sem acesso às saídas do candidato ou à reserva anterior; definir cobertura e seleção antes dos resultados e congelar entradas, gabarito por fato/span/vínculo/quantidade/unidade/pendência, pares preserve/change e controles. Cobrir café/pudim, ingrediente em donos distintos, incremento não atribuído, medida inequívoca positiva, reformulações equivalentes e negativos de quantidade/vínculo/negação. Publicar a nova referência sintética e registrar sua identidade antes de executar no candidato fixado, mantendo a separação temporal/autoral verificável. Reutilizar produtor, Golden Food Corpus, harness e testes já disponíveis. Não alterar o candidato, gabarito ou denominador durante a avaliação; caso o candidato seja alterado após exposição, o painel vira regressão no recorte afetado e requer prova prospectiva nova independente nesse recorte. Não selecionar retentativas por resultado.
- **AC7:** uma matriz de evidência, com identidade exata do candidato e referência, CI/run e status por caso/fato/par/classe/modalidade; entradas sintéticas, esperado/observado, spans/donos, omissões/vínculos falsos, clarificação necessária/desnecessária, negativos, mutações, limites e denominadores. Zero omissão silenciosa, zero vínculo falso, nenhum aceite parcial inseguro nas superfícies medidas, nenhuma classe obrigatória sem execução válida. `UNSUPPORTED`, `NOT_MEASURED` e falhas têm status próprio e não contam como sucesso. Custo/latência só quando mensurados; manter a meta da ADR ≥95% no universo apropriado, não confundir resolução com acurácia.
- **AC9:** revisão independente em contexto segregado da implementação, baseada nas referências imutáveis e na CI exact-SHA; verificar separação temporal/autoral, independência do oráculo, cobertura/controles, execução real, matriz e conclusão AC1–AC9. Auditor não autoatesta sua implementação; CI verde sozinho não basta. Não exigir pessoa nominal terceira, provedores distintos, conta/máquina privada permanente, ZIPs/PowerShell manuais ou aprovações intermediárias se a independência e integridade forem verificáveis. Um executor automático pode usar GitHub Actions com somente entradas sintéticas novas; não acessar reserva privada, dados reais ou credenciais de produto.

**Preservação:** todos os conjuntos, denominadores e registros anteriores (inclusive 48 casos/16 famílias/32 pares, e 23 casos/16 famílias/38 fatos/7 pares) continuam históricos em seus próprios protocolos; manter reserva antiga fechada e não reconstruir, relabelar ou recalcular universos para ganhar aprovação. Diagnósticos públicos, preparação R3/R4/R5 e qualificação de runtime não são provas prospectivas nem integrada H01–H06. Não há equivalência retroativa ou crédito AC3/AC4/AC5/AC7/AC9 automático. O protocolo técnico novo não altera holdout de aprendizado/calibração da ADR §16.1–§16.2 nem os Gate A/B, homologação real #1335, flags, persistência e autorização de produção.
