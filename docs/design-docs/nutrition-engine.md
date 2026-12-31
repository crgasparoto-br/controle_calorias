# Design técnico: motor nutricional

## Responsabilidade

Converter entradas de refeição em rascunhos revisáveis e, após confirmação, persistir refeições e itens com totais nutricionais consistentes.

## Contrato de alto nível

```text
entrada multimodal -> contrato semântico canônico -> resolução de identidade/nutrição -> revisão/clarificação -> confirmação -> refeição persistida
```

## Direção arquitetural em evolução — Food Intelligence Resolver V2

A arquitetura alvo para a próxima consolidação do domínio alimentar está registrada em `docs/design-docs/adr-food-intelligence-resolver-v2.md`.

Esse ADR está em estado **PROPOSED / EM EVOLUÇÃO**. Ele define a direção futura — observação pré-resolução, resolvedor único, banco de conhecimento governado, decisão monotônica e aprovação em três níveis — mas **não declara que o código atual já implementa essa arquitetura**.

Enquanto a migração não estiver concluída:

- este documento continua descrevendo o comportamento produtivo atual;
- novas implementações que alterem ownership de identidade, quantidade, nutrição, memória, rótulo ou multimodalidade devem consultar também o ADR;
- uma issue não pode considerar a unificação concluída apenas por reutilizar `semanticContract`, `processMealInput`, `foodItemResolution` ou nomenclatura de "owner canônico";
- divergências entre a arquitetura alvo e o baseline atual devem ser tratadas explicitamente como migração, com golden flows e gate arquitetural.

O núcleo C2 da #1305 vive em `server/modules/foodIntelligenceV2/resolver.ts` e produz decisões V2 revisáveis, sem executar operação de refeição. Na continuidade, a resposta pode completar a quantidade ausente usando a identidade aceita; evidências fortes contraditórias impedem proposta nutricional. A reutilização de uma proposta depende de `knowledgeValidity`, produzido pela leitura governada e validado junto de usuário, versões e revisão do conhecimento. Sem metadado de validade ou após seu vencimento, o núcleo reconsulta as fontes; essa regra não recalcula refeições históricas. Os entrypoints produtivos descritos a seguir registram o baseline V1 da implementação anterior ao cutover. A ADR §20 (`2026-12-29-revisao-1297-v2-unica-1`) define V2 como único destino operacional, sem obrigação de manter V1 ativa. Esta revisão não altera runtime nem autoriza ativação; preservar snapshots e tratar pendências com segurança.

A preparação inativa de aquisição R5 (materialAcquisition.ts) admite fontes originais vinculadas ao proprietário/conversa/turno apenas após confronto dos bytes e digest fornecidos por leitor confiável independente do pedido e lê contexto em materialAcquisitionContext.ts por repositórios de leitura, sem promover hábitos ou memória a ocorrências da refeição. A fonte de transcrição pode carregar confiança observacional fornecida pelo adaptador; o produtor R4 e a prova escalar exata usam o mesmo valor e snapshot lexical. As quatro modalidades passam pelo executor de capacidade existente quando a admissão permite, exclusivamente com transporte sintético de dados local sem SDK ou credencial neste recorte: os retornos de MEAL_TEXT/MEAL_VISION reportam escopos textuais, OCR literal e regiões/contagem visual, não macros ou autoridade de vínculo. A quantidade de embalagem fica separada da consumida; R5 preserva fontes e fatos, e o C2 mantém mídia sem prova independente em clarificação. Uma colher sem tipo delimitado é retida antes de extração. Fonte ausente, resultado vazio, incompatível ou inválido não aciona V1 nem o fallback nutricional. Esta preparação não inclui endpoint produtivo, persistência, uso de credencial, homologação, aprovação semântica ou calibração de busca #1306. O callback provisório local sintético do C2 é distinto da busca semântica histórica; a ligação de canais que realmente comprovem os bytes de admissão e o leitor de contexto autenticado permanece necessária. O teste HTTP isolado reutiliza a rota existente com um handoff sintético; não certifica autenticação Meta ou comportamento operacional. A preparação textual adicional em `materialAcquisitionWhatsApp.ts` verifica os bytes assinados sintéticos e o turno persistido por consultas de leitura com escopo real; não registra uma rota produtiva, não autentica retroativamente o histórico, não comprova replay entre processos e mantém mídia histórica sem autoridade fora da admissão. O mesmo POST/claim inativo admite áudio sintético novo por descritor Meta assinado e confronto do SHA-256 em Base64 dos bytes locais, com readback estritamente metadata-only e recusa de qualquer reentrega de mídia sem prova durável. Reutiliza TRANSCRIPTION, MEAL_TEXT e C2 sem provedor real, sem armazenamento de bytes/transcrição e sem afirmar continuidade ou acurácia ASR. O mesmo fluxo inativo de POST admite imagem JPEG/PNG de primeira entrega com descritor assinado e bytes sintéticos locais, incluindo eventual legenda literal assinada. Reutiliza o codec estático e MEAL_VISION, retém imagem/legenda separadamente no R5 sem crédito de consumo e aplica a guarda de colher antes da extração. Só metadados de imagem são persistidos; reentregas são recusadas, sem download, armazenamento, provedor real ou declaração de H01/H03 integral. A composição HTTP inativa reutiliza o POST existente com preservação dos bytes no verify do parser JSON, assinatura sintética e seleção de uma única mensagem canônica do canal nos bytes assinados. Reutiliza o mesmo native grant/lifecycle/C2, sem reconstruir a fonte a partir de req.body, sem efeitos de refeição ou armazenamento bruto; a composição padrão não captura nem ativa V2. Mensagens ambíguas, fora da hierarquia/canal ou sem autoridade são recusadas. Trata-se de preparação parcial H06, não continuidade ou autenticação Meta produtiva. A composição inativa adicional usa o lifecycle e repositório nativos com grant de origem assinada e claim persistente, preserva a projeção sanitizada oficial sem guardar texto bruto e condiciona o C2 à propriedade ainda válida. Não marca processado, não grava refeição ou emite resposta, não habilita canal produtivo nem comprova replay exatamente uma vez após liberação. Ver [ingestão WhatsApp](whatsapp-ingestion.md).

A preparação lexical R6 é uma extensão opt-in e exclusivamente textual do mesmo C2/LCL, não um novo entrypoint ativo. Conserva a observação R4 original como R6, com IDs de vínculo entre evidência literal e lexical S2, snapshot e relógio fixados e reexecução exata antes da consulta governada. R5/r4-source-exact permanece estrito. Termo canônico selecionado, medida física comprovada e retorno C2 exato são necessários; targets de variante opacos, conflitos, lacunas, porções vagas ou qualificadores e resultados parciais permanecem retidos. A composição interna de aquisição admite explicitamente R6 somente em fonte única Web autenticada pelo grant nativo stand-alone: texto original ou transcrição derivada internamente do áudio inline admitido. Preserva bytes/digests na preparação efêmera, a origem e as âncoras da transcrição sem inventar confiança; usa a mesma fonte/contexto/snapshot, relatório MEAL_TEXT de ocorrências exatas e C2. O modo não vem do input, não altera a procedure padrão R5 e recusa transcrição fornecida pelo chamador, imagem, misto ou WhatsApp. A prova sintética não mede reconhecimento acústico. Falhas pré-prova preservam o diagnóstico original, sem decisões; após validação R6, falhas de cobertura preservam a observação R6 sem decisão. Nenhum callback externo, armazenamento, alteração de dívida/flags, homologação ou crédito A3. Ver ADR §4.

A aquisição inativa também conserva a projeção R4 `writtenMeasureForClarification` de uma ocorrência afetada sem observação pendente, em descritor diagnóstico interno vinculado ao mesmo ID e span, sem transformá-la em quantidade, identidade ou autoridade de incremento. O placeholder R5, os irmãos e a disposição/decisão existentes não mudam; o descritor não alimenta C2 nem a resposta, operação ou persistência produtivas.

A faixa inativa Web reutiliza a mesma definição protegida de `meals.processDraft`
em composição isolada do router, mantendo a composição padrão e a assinatura
produtiva. A autenticação real do SDK liga a sessão ao usuário atual; o handler
inativo revalida o mesmo codec, a prova privada do contexto e o escopo nativo
antes de admitir texto exato, áudio inline, imagem inline, legenda com imagem ou conjunto texto/áudio/imagem, com referências efêmeras do servidor. O leitor
e seu contexto são ligados ao grant de uso único até o fim do handler. Não
existe histórico de conversa Web demonstrado nessa submissão; não consulta
memória global do dono como mensagem anterior. A execução R5/MEAL_TEXT/MEAL_VISION/C2
já existente aceita, somente nessa faixa, o escopo nativo autenticado com
transporte sintético de dados e ausência de gate, sem limpar/recriar escopo.
O escopo arbitrário, gate ativo, leitor substituído/reutilizado ou origem
incompatível continuam recusados. Não cria upload, rascunho, decisão
confirmada, refeição ou chamada de provider real. Para áudio inline, o grant
vincula bytes/MIME e digest do turno antes de qualquer extração. Reutiliza o
decoder Base64 e as validações de MIME/tamanho existentes (não inspecionam
assinatura mágica, contêiner físico ou conteúdo acústico), passa pelo executor TRANSCRIPTION
com transporte exclusivamente sintético e sink nulo, assim como pela aquisição
MEAL_TEXT/R5 se houver transcrição útil. O resultado derivado é ligado à
fonte de áudio admitida, preserva texto Unicode representável e não inventa
confiança observacional. Entrada inválida,
capacidade indisponível ou transcrição ausente encerra sem extração de refeição.
Na imagem inline, isolada ou admitida no mesmo conjunto, o mesmo grant vincula base64 original, MIME, nome
opcional e digest antes de derivar a cópia de análise pelo codec existente.
O decoder estrito, o limite de entrada, o tipo físico e a inspeção estrutural
de PNG recusam formato inválido, animação e fallback não normalizado; nenhum
upload ou mídia é persistido. A cópia de análise tem digest separado do
original. MEAL_VISION só recebe essa derivação com transporte sintético de
dados: retorno vazio encerra sem inventar itens; relato visual ancorado fica
retido (HELD), sem crédito nutricional ou busca externa. As demais combinações de fontes Web permanecem fora desta admissão.
O grant único vincula simultaneamente as fontes admitidas e seus digests antes
da derivação: legenda/imagem ou texto/áudio/imagem. A transcrição é derivada
uma vez, texto e transcrição passam por R4 separadamente, e MEAL_VISION recebe
ambos os escopos sem concatenar/provar associação. Falha em qualquer mídia
retém todas as origens com disposição explícita, sem extração de refeição nem
decisão. Colher ambígua na legenda também bloqueia MEAL_VISION antes da
extração. A cadeia Web isolada não inventa contexto de operação/continuação
ou autoridade de memória. Trata-se de preparação parcial H01/H02/H03/H04
(bytes e cadeia técnica, não acurácia de ASR ou reconhecimento visual), sem
extrapolação sobre H01–H06 integrais, homologação ou critérios de aceite A3.

A #1306 acrescenta um **comparador experimental e não produtivo** em `server/modules/foodIntelligenceV2/corpus/calibration.test.support.ts`, reutilizando o Golden Food Corpus/harness da #1299. Para cada parâmetro, o responsável deve pré-registrar objetivo, unidade, escopo (por fonte/campo, família/atributo ou nutriente), candidatos, revisão da política, código, corpus, fonte independente de rótulos, orçamento externo zero e critério de comparação antes da primeira medição. O comparador só seleciona por evidências do split `calibration`, bloqueia regressões por caso, segmento e classe, e exige congelamento anterior à medição do `holdout`. Mesmo com holdout aprovado tecnicamente, retorna `awaiting_independent_approval` e `approved=false`; **não publica thresholds, estimativas, materialidade ou política de S3**. A prova de integração em `resolver.golden.test.ts` mede o resolvedor real contra o corpus, mas com uma loja governada de fixture deliberadamente limitada; seus resultados não equivalem à acurácia de produção nem à calibração de busca semântica. Os itens 2/7/8/17/19/22/30 da ADR permanecem `OPEN` sem experimentos comparativos independentes, valores aprovados e responsável nominal. O teste focado usa `pnpm exec vitest run server/modules/foodIntelligenceV2/corpus/calibration.test.ts server/modules/foodIntelligenceV2/resolver.golden.test.ts`.

A avaliação experimental transporta o veredito original do gate do Golden Food Corpus e rederiva totais, classes de falha e segmentos a partir dos casos rotulados por partição. Alteração de contadores, classe, universo de casos ou fonte de gate é rejeitada; na etapa reservada, qualquer gate `blocked`, `failed` ou `sample_missing` impede até mesmo o estado `awaiting_independent_approval` e preserva as causas. O gate global não participa do ranking nem do hash do lock de calibração, porque pode refletir respostas do holdout que não podem influenciar a escolha do candidato. Esses controles corrigem a aceitação de evidências contraditórias identificada na auditoria da PR #1332, mas **não representam uma campanha C3 medida ou uma homologação dos valores `OPEN`**.

A campanha empírica pré-registrada da #1306 está em `server/modules/foodIntelligenceV2/corpus/calibration.empirical.test.ts`. Ela mede o arredondamento no resolvedor real com perfis TACO separados entre calibração e holdout e, para os demais itens, produz um inventário executável das evidências independentes ausentes. Nenhum resultado desse teste promove automaticamente um threshold: a promoção exige medição no SHA pré-registrado, responsável nominal, atualização da ADR e nova execução exact-SHA.

## Diretrizes

- Inferência é sugestão, não verdade final.
- Cálculos de totais devem ser centralizados e reutilizados entre web e WhatsApp.
- Persistência deve separar refeição (`meals`), itens (`mealItems`), mídia (`mealMedia`) e rascunho/inferência (`mealInferences`).
- Campos `sourceText`, `transcript`, `reasoning` e `mediaJson` devem ser tratados como sensíveis.
- Novos modelos de saída de IA devem ser validados com Zod antes de persistir.
- Fotos sem alimento ou bebida consumível identificado com segurança devem gerar falha controlada e pedir nova mídia ou descrição textual; o sistema não deve criar itens de fallback nem registrar refeição automaticamente.
- Em fotos de embalagem, rótulo, etiqueta ou balança, texto legível com nome do produto deve ser tratado como identidade principal do alimento (por exemplo, "pão de cenoura"), sem converter ingredientes do rótulo em itens separados.
- Quando peso líquido, porção declarada ou etiqueta de balança estiver visível, a inferência deve usar esse valor como porção estimada quando compatível com o item identificado.
- Alimentos consumíveis **sem marca/variante explícita** reconhecidos com segurança, mas sem tabela nutricional, correspondência exata de catálogo ou macros confiáveis, podem usar fallback nutricional estimado. Produto com marca ou variante explícita não pode usar esse fallback para fechar a composição nutricional comercial; a única exceção é a estimativa `provisional_estimate` não verificada decidida por `decideCommercialNutritionPolicy` (#1244), que nunca é apresentada como composição oficial da marca.
- Presença de embalagem transparente, brilho ou reflexo não é evidência suficiente para classificar automaticamente como água; água só deve ser sugerida com evidência explícita.
- Em entradas textuais com quantidade explícita, o texto original do segmento alimentar deve ser usado como candidato de busca nutricional antes do nome canônico retornado pela IA. Isso preserva e prioriza marca, linha, versão e tipo/qualificador, por exemplo `requeijão catupiry light`, `leite piracanjuba zero lactose` ou `iogurte grego light danone`.
- A busca nutricional deve preferir a referência mais específica disponível. Para alimento genérico, referências menos específicas podem continuar sendo usadas como estimativa transparente. Para produto com marca/variante explícita, uma referência menos específica não autoriza composição nutricional: catálogo/pesquisa precisa comprovar a mesma identidade comercial ou o fluxo entra em clarificação.
- Para imagem sem texto-fonte, o motor recompõe a identidade exibida a partir de `foodName` + `brand` estruturada, sem duplicar a marca quando ela já estiver no nome. Os candidatos locais usam primeiro produto + marca + variante + porção; depois de miss local, produtos com marca fazem uma tentativa canônica de `NUTRITION_SEARCH`. Miss ou incompatibilidade não cai em macros genéricos de marca.
- A pesquisa específica não é restrita a chocolates ou biscoitos: qualquer alimento ou bebida industrializada com marca estruturada pode usar o mesmo contrato. A aceitação continua fail-closed para incompatibilidade de produto, marca, variante ou medida, inclusive entre versões regulares, `Zero`, `Light` e equivalentes.
- Imagem com variante explícita só pode promover macros do próprio rótulo a fonte `nutrition_label` quando a extração transportar evidência numérica da porção-base (kcal, proteína, carboidratos e gorduras) e o motor comprovar coerência proporcional com a porção consumida. Mera menção no `reasoning`, evidência incompleta ou valores divergentes permanecem não verificados e seguem fail-closed; sem variante legível, a imagem também não pode escolher silenciosamente uma variante da marca.
- O cleanup de nomes com recipientes deve distinguir a posição semântica do recipiente: `bolo de pote` não é objeto, enquanto `pote`, `pote vazio` e equivalentes flexionados/plurais continuam sendo ruído.
- Em `recipiente + de/com + conteúdo`, alimento conhecido é evidência positiva, mas homônimos genéricos como `água`, `óleo`, `pasta`, `creme`, `gel`, `líquido` e `fluido` não podem neutralizar contexto inequivocamente não alimentar (`água sanitária`, `óleo de motor`, `pasta de dente`, por exemplo).
- A fronteira é de mundo aberto: preparações culinárias ausentes do catálogo continuam revisáveis. A decisão não pode usar ausência em allowlist alimentar nem ausência em denylist de objetos como evidência semântica; descarte exige evidência negativa afirmativa por família/contexto, e regressões devem incluir positivos e negativos inéditos fora das frases codificadas em produção.

## Contrato semântico canônico (#1051)

`processMealInput` retorna `CanonicalMealProcessingResult`, que exige `semanticContract` para toda nova execução. `MealProcessingResult.semanticContract` permanece opcional apenas para compatibilidade de leitura com snapshots históricos criados antes da #1051.

O contrato é construído depois da resolução nutricional e antes de qualquer mutação do chamador. Ele contém:

- `originalText`, `normalizedText`, `inputType` e intenção;
- por item: nome comercial, categoria, marca, variante, quantidade, unidade, porção e gramas estimados;
- confiança separada de identidade, quantidade e fonte;
- evidência por campo com `origin`, `confidence` e `verified`;
- composição nutricional com URLs/evidência/data quando disponíveis;
- alternativas plausíveis, `needsClarification` e motivo estruturado;
- `barcode: null` enquanto o pipeline não possuir leitura estruturada e confiável desse campo — ausência não é preenchida por inferência.

As origens atualmente normalizadas são `text`, `transcription`, `ocr`, `vision`, `memory`, `catalog`, `web_research`, `nutrition_label`, `ai_estimate`, `heuristic` e `unavailable`. Texto, transcrição e imagem compartilham o mesmo resolvedor; `inputType` descreve a combinação de canais, enquanto cada campo mantém sua própria procedência. Em entrada multimodal, a simples presença de imagem não transforma quantidade digitada em `vision`: identidade/marca/variante, quantidade e gramas estimados são resolvidos separadamente. Produtores que já conhecem uma origem mais específica, como OCR estruturado ou memória pessoal, podem fornecê-la em `semanticEvidenceOrigins`; na ausência desse hint, o contrato deriva a origem a partir do canal que realmente sustenta o valor e da fonte nutricional final.

Quando o contrato contém `brand_variant_unresolved`, `commercial_identity_unverified` ou `commercial_nutrition_unverified`, `processMealInput` lança `food_identity_clarification_required` antes de retornar um rascunho mutável. O erro leva o próprio `semanticContract`, identidade, marca, alternativas e razão estruturada. No registro confirmado do WhatsApp, `confirmedMealRegistration` transforma esse erro em `details_needed` antes de `createDraft`/`confirmMeal`; `mealIntentDecisionInteraction` reutiliza a continuação persistente de detalhes existente para guardar o texto original antes da pergunta ao usuário. Em uma foto posterior com pendência ativa de rótulo, o chamador deve resolver primeiro `nutrition_label_photo_request` e só usar a clarificação visual genérica quando nenhuma continuação de rótulo for aplicável. Não existe fila paralela específica da #1051.

## Fronteira canônica de resolução de item alimentar (#1244)

`server/foodItemResolution.ts` é o owner único das decisões de **quantidade**, **especificidade comercial** e do contrato de paridade de um item. Entrypoints (registro textual/transcrição, adição a refeição existente, imagem/multimodal e simulador, que chama `processMealInput`) são adapters: traduzem entrada e saída, mas não redefinem identidade, gramatura, compatibilidade comercial, fallback nutricional ou motivo de clarificação.

```text
evidência explícita do usuário/imagem
-> identidade canônica
-> quantidade canônica           (resolveCanonicalFoodQuantity)
-> composição nutricional compatível
-> estimativa provisória permitida e marcada   (decideCommercialNutritionPolicy)
-> clarificação somente da dimensão ainda não resolvida
```

- **Quantidade.** `resolveCanonicalFoodQuantity` aplica a precedência `massa/volume explícitos -> porção canônica local -> resolveHouseholdMeasure -> clarificação`. A porção canônica local (catálogo, porções curadas e a base de unidade de preparos de ovo) também pertence a este módulo; `countableFoodQuantity` apenas a reexporta. O registro (`prepareCountableFoodRegistrationResolved`) e a adição (`resolveCanonicalFoodAdditionItems`) chamam a mesma função, portanto `1 ovo frito` resolve `50 g` e `2 ovos fritos` resolve `100 g` nos dois fluxos, preservando `frito` na identidade nutricional. Massa/volume explícitos nunca são reabertos.
- **Especificidade comercial.** Para produto com marca sem fonte comercial verificada, `decideCommercialNutritionPolicy` é a única decisão sobre a dimensão pendente, usada por `buildItemsFromInference` para todos os canais. `resolveCommercialFoodIdentity` (medida contável de produto com marca) mantém o motivo de identidade/variante, porque a gramatura da unidade depende da porção do produto exato:
  1. alternativas concorrentes ou alegação de rótulo não verificada → clarificação de identidade/variante;
  2. caminho provisório histórico (#1158/#1088) → `provisional_estimate` com macros inferidos;
  3. confiança abaixo de `0.5` → clarificação de identidade/variante;
  4. categoria ampla (linhas nutricionalmente distintas) sem variante explícita → `brand_variant_unresolved`;
  5. identidade suficiente com referência genérica compatível com **todos** os tokens da identidade sem marca (descritores neutros de embalagem/processo, como `UHT`, são ignorados) → `provisional_estimate`, `nutritionVerified = false`, evidência explicitamente genérica;
  6. identidade suficiente sem composição disponível → `commercial_nutrition_unverified`.
     A presença da marca, isoladamente, não cria necessidade de variante. Não há allowlist por marca/produto; a lista de categorias amplas e de descritores neutros é regra de categoria do domínio.
- **Paridade.** `projectFoodResolution` projeta qualquer item resolvido em `FoodResolutionResult` (`identity`, `quantity`, `nutrition`, `clarification` com `missingField` `identity`/`variant`/`nutrition`/`quantity`). Testes de paridade comparam essa projeção entre entrypoints; resposta textual, IDs, timestamps e persistência ficam fora da comparação.
- **Monotonicidade.** Um fato estruturado aceito (produto comercial, porção canônica, massa explícita) prevalece sobre re-inferência a partir de texto formatado. A gramatura reescrita (`50 g de ovo frito`) transporta a decisão de quantidade sem remover o preparo.

No escopo específico de medidas contáveis da issue #997, a conversão para gramas aceita somente massa/volume explícitos ou porção canônica segura; as estimativas `researched_exact`, `user_learned`, `usual_average` e `contextual_estimate` não substituem uma porção `fatia`/`unidade` ausente. Esse recorte mantém a precedência explícita dos ACs #997-04/#997-06 e não altera a política geral de estimativas para as demais interações.

## Compatibilidade semântica de variantes

- Todo candidato final deve passar pelo mesmo guard semântico, independentemente de vir do catálogo estático ou persistido, alias pessoal, TACO, busca semântica, busca web ou fluxo do WhatsApp.
- O nome canônico tem precedência sobre aliases. Um alias genérico não pode neutralizar qualificadores críticos do nome canônico.
- Variantes contraditórias não são equivalentes: `com açúcar`, `adoçado`, `sem açúcar`, `zero`, `diet`, `puro`, `com leite`, `com mel`, `com creme` e `com leite condensado` devem permanecer semanticamente distintas. Para bebidas, o qualificador explícito do segmento original também governa a validação de candidatos TACO quando a IA simplificar o nome inferido.
- Para produtos com marca, `isPersistedProductIdentityCompatible` também governa candidatos locais/persistidos no resolvedor principal. Uma consulta genérica da marca não aceita uma variante específica só porque a marca coincide.
- Quando a marca estiver explícita e a variante não estiver, o cache do catálogo pode ser usado somente para listar alternativas plausíveis da mesma família/mesma marca; essas alternativas não são automaticamente promovidas a escolha nutricional.
- A assinatura `150 kcal / 100 g`, `6 g` de proteína, `15 g` de carboidratos e `5 g` de gorduras é um placeholder de inferência, não uma evidência nutricional. O motor deve tentar a referência local/TACO ou pesquisa verificada antes de escalar esse perfil; se a identidade comercial estiver explícita e a fonte não for verificável, deve manter o fluxo fail-closed de clarificação.
- Qualificador de cultivar/variedade após uma base de produto natural (`melão dino`, `abacaxi pérola`) não impede a referência local: sem marca conhecida, o motor usa a mesma base canônica de `findNaturalProduceCatalogFood` já aplicada pelo preflight de identidade, escalada para a quantidade informada, antes de pesquisa web ou placeholder. Se o extrator preencher como `brand` exatamente o token residual que essa mesma cadeia identifica como cultivar, o motor remove somente essa marca espúria antes da resolução; marca comercial real permanece fail-closed. Para servir como referência nutricional (`findNaturalProduceNutritionReference`), a base precisa ser o termo inicial do alimento informado; um match em token secundário (`manteiga de alho` → couve manteiga) não vale. Classificação explícita do extrator como processado/ultraprocessado mantém o fluxo fail-closed de identidade comercial.
- Para unidades contáveis, a referência canônica pode fornecer apenas a gramatura da unidade (`1 ovo` = `50 g`); o texto reescrito deve manter o preparo (`ovo frito`) para que a composição nutricional final continue sendo resolvida pela referência específica do preparo, sem substituir o TACO por macros genéricos.
- Consumidores síncronos que não executam o pipeline completo (substituição de alimento no WhatsApp, inclusive o executor legado) reutilizam `findLocalNutritionReference` (catálogo → TACO → base de produto natural) e só usam o placeholder quando nenhuma referência local existir.
- O fallback heurístico de bebida zero deve ser ativado por evidência positiva de que a descrição tem uma bebida como núcleo (família de bebida ou marca gaseificada em contexto compatível). Termos como `refrigerante`, `tônica`, `soda`, `cola` ou `guaraná` usados apenas como sabor, tipo, ingrediente ou referência dentro de outro alimento não podem ser suficientes; a regra não deve depender de uma blacklist fechada de alimentos sólidos. Se houver marca/variante explícita pendente, a política comercial fail-closed prevalece sobre o fallback heurístico.
- Referências qualificadas como `Café sem açúcar` não podem ser usadas para `café`, `café com açúcar` ou qualquer preparação com complemento calórico.
- Fuzzy matching e aliases aprendidos não podem remover, inverter ou inventar qualificadores nutricionais.
- Quantidades e unidades de porção, como `1 xícara`, participam do cálculo, mas não impedem a identificação lexical do alimento.

## Política de estimativas transparentes

A ausência de um valor exato não deve transformar a clarificação ao usuário no primeiro fallback quando o domínio possui base suficiente para produzir uma estimativa útil e defensável. Essa política aplica-se a alimentos genéricos e à resolução de **quantidade**; ela não autoriza preencher composição nutricional de produto com marca/variante sem evidência comercial compatível.

Para quantidade/medida caseira, a precedência é:

```text
massa/volume explícitos
-> porção canônica local
-> referência exata verificável da medida
-> referência pessoal anterior da mesma identidade/medida
-> média usual coerente
-> estimativa contextual verificável
-> clarificação
```

Regras:

- `canonical_portion` e `researched_exact` são fontes específicas e têm precedência sobre referências pessoais ou estimadas;
- `user_learned` é uma referência pessoal da mesma identidade, marca/variante quando aplicável e medida, criada somente após correção explícita bem-sucedida; nunca atravessa usuários ou identidades diferentes;
- `usual_average` continua vinculada ao alimento/tipo/preparo e à medida física; não existe peso universal de `fatia`, `unidade`, `colher` ou `xícara`;
- uma fonte que declare explicitamente média/usual/típica pode sustentar `usual_average`; duas ou mais referências independentes e coerentes também podem produzir o valor central;
- uma única referência verificável que não se declare típica pode produzir `contextual_estimate` somente para o mesmo alimento/tipo/preparo, com relação quantidade-unidade-gramas verificável e medida fisicamente definida;
- medidas vagas como `porção`, `pedaço`, `pacote` e `punhado` não são promovidas automaticamente a `contextual_estimate` por uma referência isolada;
- duas ou mais referências verificadas que divirjam materialmente obrigam clarificação; não é permitido escolher uma delas arbitrariamente;
- uma referência explícita da mesma marca/variante tem precedência sobre média de categoria;
- uma referência de alimento genérico compatível pode estimar **quantidade** somente quando não houver identidade comercial explícita pendente; para produto com marca/variante explícita, a medida deve ser comprovada para a mesma identidade comercial antes de qualquer média ou fallback de categoria;
- gramatura estimada e composição nutricional são decisões separadas e devem ter compatibilidade semântica independente;
- toda estimativa utilizada deve manter procedência suficiente para distinguir valor exato/canônico, medida exata pesquisada, referência pessoal aprendida, média usual, estimativa contextual e fallback nutricional;
- resoluções pesquisadas reutilizáveis são persistidas com validade temporal; registro expirado volta a ser miss e pode ser verificado novamente;
- o armazenamento durável de resolução/aprendizado é por usuário e identidade; memória de processo não é fonte de verdade para reuse após restart ou múltiplas instâncias;
- `usual_average`, `contextual_estimate` e `user_learned` devem ser marcados como aproximações na resposta, preservando a medida original e os gramas efetivamente usados;
- correção explícita só pode gerar aprendizado depois que a mutação canônica da refeição concluir; falha, cancelamento, ambiguidade ou stale não ensinam;
- handlers de canal não devem manter tabelas/constantes paralelas de médias; a política pertence ao domínio nutricional e deve ser reutilizada por web e WhatsApp.

## Componentes calóricos sem quantidade

- Quando a preparação contém açúcar e a quantidade está explícita, o motor incorpora o açúcar uma única vez aos macros e calorias do café.
- A heurística determinística de café-base mais açúcar só é válida quando açúcar é o único complemento calórico do segmento. Preparações também qualificadas por leite, mel, creme, leite condensado ou outro complemento devem preservar uma estimativa coerente da preparação completa ou usar fallback baseado no segmento completo; nunca podem ser reduzidas a `Café com açúcar` com os demais macros zerados.
- A porção-base do café adoçado deve vir da referência canônica `cafe-sem-acucar`; atualmente `1 xícara` equivale a `200 ml` e `2 kcal`. Não é permitido manter outra constante local para o tamanho da xícara.
- A energia do açúcar continua usando `4 kcal/g` no cálculo determinístico vigente.
- Quantidade explícita de açúcar sempre tem precedência. Por isso, `1 xícara de café com 5 g de açúcar` e `200 ml de café com 5 g de açúcar` são nutricionalmente equivalentes: aproximadamente `205 g`, `22 kcal` e `5 g` de carboidratos.
- Para **café com açúcar simples** sem quantidade explícita de açúcar, a média operacional canônica inicial do produto é **5 g de açúcar por xícara de 200 ml**. Essa é uma regra operacional para permitir registro sem interrupção, não uma afirmação de que todos os usuários adoçam o café dessa forma.
- A média escala proporcionalmente ao volume ou ao número de xícaras reconhecido. Exemplo: `100 ml de café com açúcar` usa aproximadamente `2,5 g` de açúcar; `2 xícaras` usam aproximadamente `10 g`.
- Se o usuário não informar volume, o motor usa a porção canônica de uma xícara (`200 ml`) e, portanto, estima aproximadamente `22 kcal` e `5 g` de carboidratos para `café com açúcar` simples.
- Quando uma estimativa utilizável da IA já representa a preparação adoçada, ela pode ser preservada desde que passe pelo guard semântico e seja coerente com a preparação. Se houver quantidade explícita de açúcar, a estimativa também deve cobrir ao menos as calorias e os carboidratos desse açúcar.
- Para o caso simples sem açúcar explícito, `food_component_quantity_required` **não** deve ser retornado apenas porque faltaram os gramas de açúcar. O motor deve registrar usando a média operacional, marcar o açúcar como estimado e informar o usuário de que a estimativa pode ser corrigida depois pelo WhatsApp ou pela tela de ajuste.
- `food_component_quantity_required` continua válido quando houver complemento calórico cuja quantidade não possa ser resolvida nem estimada com segurança suficiente, especialmente em preparações compostas nas quais aplicar a média simples produziria composição enganosa.
- O WhatsApp só transforma esse erro em `food_clarification.quantity` quando a estimativa realmente não for possível pelo contrato acima; não deve criar pendência para `café com açúcar` simples.
- A resposta pode usar massa ou medidas domésticas suportadas pelo contrato (`g`, colher de chá, colher de sopa, sachê ou pacote). A unidade anunciada ao usuário deve ser aceita pelo parser e convertida uma única vez pelo cálculo do complemento.
- A média operacional de `5 g/200 ml` deve existir em uma única fonte canônica do domínio. Não deve ser duplicada em prompts, parsers, handlers ou código específico do WhatsApp.

Exemplo de resposta conceitual para ausência de quantidade explícita:

```text
Café com açúcar — 1 xícara (200 ml)
≈ 22 kcal | C 5 g
Açúcar estimado: 5 g (média operacional). Você pode ajustar depois pelo WhatsApp ou na tela da refeição.
```

## Pontos de atenção para agentes

- Antes de alterar confirmação de refeição, conferir impactos em dashboard, relatórios, favoritos e hábitos.
- Antes de alterar cálculo nutricional, adicionar teste de regressão.
- Antes de alterar prompts ou parsing de IA, revisar `docs/PRIVACY_LGPD.md`.

## Execução por capacidade de refeição (#922)

`extractWithAi` seleciona `MEAL_TEXT` sem imagem e `MEAL_VISION` com imagem. Ambas usam `executeResolvedCapability`, propagam `AbortSignal`, preservam o schema real e aplicam Zod após qualquer tentativa primária ou fallback. A fronteira `_core/ai/domainTextResponse.ts` remove respostas `raw` dos SDKs antes de entregar dados ao domínio.

A classificação NOVA permanece no objeto `foodClassification` da mesma resposta. Não há classificador separado, chamada por item ou consumidor de `FOOD_CLASSIFICATION`. Classificações históricas sem correspondência determinística ficam para revisão/curadoria, sem reclassificação externa automática. Escalonamento de qualidade não está ativo nesta entrega e, se evoluir, pertence somente a `MEAL_VISION` com configuração explícita e separado do fallback operacional.

## Pesquisa nutricional e embedding por capacidade (#923)

`findPackagedSnackByWebSearch` (`server/catalogSemanticSearch.ts`) é a fronteira histórica, agora reutilizada para pesquisa específica de produtos industrializados com marca. Ela resolve `NUTRITION_SEARCH` via `resolveCapabilityConfig` e executa através de `executeResolvedCapability`, com a ferramenta `{ type: "web_search" }` oferecida ao provider e Structured Output estrito no schema de resultado. Se `policy.state` for `disabled` ou `invalid`, ou o primário não puder ser resolvido, a função retorna `null` imediatamente, sem chamar rede. Para produto genérico, o chamador pode seguir para estimativa canônica; para produto com marca/variante explícita, `null` mantém identidade pendente e conduz a clarificação, em vez de autorizar macros genéricos ou estimativa da LLM.

- Fonte insuficiente: o prompt instrui o provider a retornar `found=false` quando houver dúvida sobre SKU, sabor, peso ou marca. A aceitação exige `webSearch.executed=true`, identidade compatível e uma fonte vinculada pelo provider cujo `title`/`supportingText` contenha a porção e os valores numéricos usados para kcal, proteína, carboidratos e gorduras. O campo estruturado `result.evidence` é apenas resumo produzido pelo modelo e **não participa da comprovação numérica**; ele não pode preencher número ausente na fonte. A evidência persistida em `sourceEvidence` é derivada do próprio material sustentado pela fonte aceita. OpenAI pode validar a URL citada diretamente; Gemini pode fornecer URI opaca de redirecionamento, então o adapter normaliza `groundingSupports` e associa os segmentos sustentados aos respectivos `groundingChunks`. Uma URL escrita pelo modelo que não aparece nas citações não é confiável; quando a URI é opaca, a evidência precisa estar ligada ao chunk pelo grounding. O texto livre de uma chamada adicional de recuperação nunca é convertido em `supportingText`: somente segmentos ligados nativamente a `url_citation` ou `groundingSupports` estabelecem procedência. URLs sem esse vínculo permanecem insuficientes e degradam para o comportamento fail-closed aplicável à identidade.
- Identidade comercial: antes de aceitar o candidato, a busca compara termos significativos, qualificadores e medidas nas duas direções. Termo de sabor/SKU ou medida presente apenas no candidato torna a entrada genérica ambígua e retorna `null`; portanto `Trento` não pode selecionar silenciosamente `Trento Chocolate Branco Dark 32 g`. O texto consultado só vira alias depois da validação. Divergência ou informação comercial não identificada retorna `null` mesmo com confiança alta e fonte válida; o guard semântico compartilhado ainda é aplicado em seguida.
- O resolvedor principal reaplica compatibilidade comercial a candidatos locais/persistidos e não aceita uma variante específica para consulta genérica de marca. Candidatos da mesma marca podem ser expostos apenas como alternativas de clarificação.
- Compatibilidade Gemini: `QUESTION` pode usar Gemini 2.5 com Google Search. `NUTRITION_SEARCH` combina Google Search e Structured Output na mesma chamada e, por isso, requer modelo Gemini 3 explicitamente configurado. `gemini-2.5-flash` é recusado pelo resolvedor antes da rede; a #927 preservou OpenAI como default por falta de comparação live suficiente.
- JSON inválido ou payload estruturalmente inválido é rejeitado dentro da callback entregue a `executeResolvedCapability`, portanto segue a taxonomia operacional comum e pode consumir retry/fallback único quando explicitamente habilitado. Já `found=false`, confiança insuficiente, fonte ausente/não citada, evidência vazia ou identidade comercial incompatível são resultados funcionais processados depois do executor: retornam `null` e degradam diretamente para a política do resolvedor, sem nova consulta externa.
- Para identidade comercial explícita, `null` ou miss após a tentativa segura não inventa dado nem libera `hybrid`: o contrato semântico marca a pendência e o motor exige clarificação antes de mutação. Para alimento sem marca/variante, os fallbacks transparentes existentes continuam disponíveis.

A busca semântica de catálogo usa a capacidade `EMBEDDING` (default OpenAI `text-embedding-3-small`) para gerar o vetor da consulta e comparar por similaridade de cosseno com o catálogo pré-embebido. O cache registra o provider/modelo efetivamente usado pelo executor; se a consulta vier de outro modelo efetivo, o cache é invalidado e a chamada degrada para a busca textual/canônica, sem comparar espaços vetoriais diferentes. Quando `EMBEDDING` está `disabled`/`invalid`, a busca semântica é pulada sem chamar rede — mesma política de "nunca substituir geração de texto por embeddings ausentes" coberta em `catalogSemanticSearch.test.ts`.

## Auditoria incremental da issue #1090 — ownership nutricional e baseline

A baseline auditável desta fase é a `develop` no SHA `34b210e8ed8a4f9169bc2cb11c1db5cecf367b5c`. O fluxo alimentar deve transportar decisões estruturadas e manter evidência original separada de fatos derivados. Esta seção registra o inventário inicial e as disposições obrigatórias da Fase 0; não autoriza uma refatoração funcional ampla antes dos golden flows da Fase 1.

### Inventário mínimo de informação e ownership

| Informação                     | Origem na entrada                             | Owner atual                                                                              | Transformações permitidas                                                        | Verificação/imutabilidade                                                             | Destino                                                            |
| ------------------------------ | --------------------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Texto/segmento original        | WhatsApp/web/transcrição/OCR                  | `whatsappPersistentContextWebhook`, `processMealInput` e `semanticContract.originalText` | Normalização para matching sem sobrescrever o original                           | Imutável como evidência do turno; conteúdo sensível                                   | Lifecycle, contrato semântico, `sourceText`/notes quando aplicável |
| Nome/candidato do alimento     | Extração e parser                             | `processMealInput` + `mealTextParsing`                                                   | Canonicalização e alias somente após validação                                   | Candidato não é fato verificado por si                                                | Item e `semanticContract.commercialName`                           |
| Marca                          | Texto/IA/OCR/catalog/search                   | `processMealInput` e resolvedor comercial                                                | Normalização; não inventar quando ausente                                        | Verificada somente com identidade comercial aceita                                    | Item, contrato, identidade de pesquisa                             |
| Variante                       | Texto/IA/OCR/catalog/search                   | `commercialProductIdentity` + guard semântico do engine                                  | Extrair tokens e comparar em ambas as direções                                   | Divergência mantém fail-closed/clarificação                                           | `item.resolution.productVariant`, contrato e catálogo              |
| Quantidade/unidade originais   | Parser do segmento/IA                         | `mealTextParsing` + `countableFoodQuantity`                                              | Normalizar unidade; não converter massa-volume sem densidade                     | Preservar expressão original; decisão derivada separada                               | Item, pendência ou resolução de medida                             |
| Gramatura resolvida            | Porção canônica, pesquisa ou medida doméstica | `householdMeasureResolution` e `countableFoodQuantity`                                   | Converter para gramas com fonte e relação verificáveis                           | `measureResolution.verified` e origem explícita                                       | Item, contrato e persistência nutricional                          |
| Origem/tipo da gramatura       | Catálogo, pesquisa, média ou usuário          | `householdMeasureResolution`/contrato semântico                                          | Apenas classificação canônica de origem                                          | Não reduzir `researched_exact`, `usual_average` e `contextual_estimate` ao mesmo tipo | `measureResolution.kind`, evidência e resposta                     |
| Identidade comercial aceita    | Catálogo/cache/pesquisa                       | `resolveCommercialFoodIdentity` e guard compartilhado                                    | Transporte estruturado downstream; sem reconstrução textual para nova inferência | Aceita somente compatibilidade de produto, marca, variante e medida                   | `CatalogFood`, `MealProcessingResult`, contrato e item persistido  |
| Calorias/macros                | Catálogo, rótulo ou pesquisa grounding        | `nutritionEngine`/builders                                                               | Escala proporcional à gramatura; sem macros genéricos para marca pendente        | `nutritionVerified`, origem e evidência                                               | Item, totais e snapshot persistido                                 |
| URLs/evidência/data/confiança  | Boundary de catálogo/pesquisa                 | `CatalogFood` e `MealItemResolutionMetadata`                                             | Copiar sem ampliar ou fabricar grounding                                         | Evidência vinculada à fonte aceita                                                    | Contrato, item e auditoria operacional permitida                   |
| Estado de verificação          | Guard de identidade e fonte                   | `nutritionEngine` + `buildMealSemanticContract`                                          | Derivar somente de decisões comprovadas                                          | `verified`/clarificação antes da mutação                                              | Contrato e persistência                                            |
| Razão de clarificação/rejeição | Guard, `MealInferenceError`, pendência        | Engine e repositório de operações WhatsApp                                               | Mapear para reason code estruturado                                              | Pendência deve bloquear mutação até resolução                                         | Usuário via mensagem canônica e lifecycle                          |
| Correlação técnica sanitizada  | Inbound/lifecycle/telemetria                  | `messageLifecycle` e observabilidade                                                     | Somente identificadores técnicos permitidos                                      | Nunca incluir conteúdo, segredo, URL assinada ou telefone completo                    | Logs/telemetria de baixa cardinalidade                             |

### Findings com disposição obrigatória

Cada finding abaixo possui uma única disposição, conforme o contrato da issue. A disposição se refere ao próximo trabalho autorizado, não a uma afirmação de que a remoção já ocorreu.

| ID    | Finding e evidência                                                                                                                                                                                                           | Categoria                        | Disposição    | Owner/condição de encerramento                                                                                                                                     |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F0-01 | `isPersistedProductIdentityCompatible` e `isCommercialProductIdentityCompatible` compartilham normalização, tokens, variantes e medida, mas têm invariantes diferentes para identidade persistida e candidato comercial novo. | Duplicação aparente              | `keep`        | `commercialProductIdentity.ts` continua owner temporário; Fase 2 deve extrair predicados comuns somente com testes bidirecionais e preservar os guardas distintos. |
| F0-02 | `prepareCountableFoodRegistration` e `prepareCountableFoodRegistrationResolved` duplicam segmentação/parsing e reescrita, enquanto a segunda adiciona pesquisa, medida e proveniência.                                        | Duplicação/intermediação         | `consolidate` | Fase 2 deve definir uma função canônica de preparação; a função histórica só pode permanecer como adaptador compatível se consumidores forem comprovados.          |
| F0-03 | A resolução contável produz estrutura validada e o gate materializa novamente um `MealProcessingResult`/`semanticContract` a partir de `CatalogFood`.                                                                         | Responsabilidade no lugar errado | `defer`       | Fase 1 deve medir o contrato do passthrough; Fase 2 deve escolher builder canônico de domínio ou justificar o builder de canal sem perder proveniência.            |
| F0-04 | `recoverCanonicalCommercialIdentity` executa `processMealInput` com `skipCommercialNutritionSearch` para recuperar marca antes de outra resolução.                                                                            | Intermediação/re-resolução       | `defer`       | Fase 1 deve contar chamadas por item; Fase 2 só pode eliminar o preflight quando a marca/variante estruturada puder ser transportada com segurança.                |
| F0-05 | `server/whatsappWebhook.ts` é fachada fina, mas a rota Express passa por quatro wrappers anteriores e duas implementações de mídia/fallback.                                                                                  | Drift de código/documentação     | `keep`        | A composição real foi documentada em `ARCHITECTURE.md` e `whatsapp-ingestion.md`; consolidação fica para subissue específica após caracterização.                  |
| F0-06 | Há implementações paralelas `whatsappWebhook*`, `whatsappIntentWebhook*`, `whatsappAnnotatedImageWebhook*` e `whatsappImageIdempotencyWebhook*`, com precedência e lifecycle distintos.                                       | Responsabilidade/wrappers        | `defer`       | Fase 1 deve cobrir o POST real; Fase 3 poderá remover bridges apenas com prova de reachability e regressão equivalente.                                            |
| F0-07 | Testes de #1072 cobrem Panco, catálogo vazio, limite de pesquisa e passthrough; a cobertura do entrypoint público ainda não é uma matriz completa e não deve depender apenas de Panco.                                        | Teste frágil/incompleto          | `consolidate` | Fase 1 adiciona golden flows parametrizados para Wickbold, comercial não-pão, genérico, massa, variante, grounding, cache, clarificação, áudio e imagem.           |
| F0-08 | Código morto ou bridge seguro não foi removido nesta fase porque a reachability dos wrappers e consumidores não está fechada somente por inspeção textual.                                                                    | Código morto/obsoleto            | `defer`       | Fase 3 deve anexar consumidores migrados, substituto e teste de regressão antes de cada remoção.                                                                   |

### Invariantes de transporte

A partir desta baseline, a decisão de identidade comercial aceita e a decisão de medida resolvida são fatos derivados imutáveis para as etapas downstream. O texto, quantidade e unidade originais permanecem disponíveis como evidência. Um consumidor não pode transformar um `CatalogFood` já validado novamente em texto para que outro pipeline redescubra identidade, porção ou marca. Se a etapa seguinte exigir `MealProcessingResult`, a construção deverá receber a decisão estruturada e a proveniência como entrada, nunca inferi-las novamente.

A preparação contável deve preservar o limite canônico: no máximo uma operação específica de `NUTRITION_SEARCH` por item, sem segunda tentativa oculta para outra representação textual. `NUTRITION_SEARCH` indisponível, grounding insuficiente, identidade incompatível ou cache incompatível devem permanecer fail-closed para produtos comerciais. Código compartilhado não pode relaxar privacidade, atomicidade, idempotência, source grounding ou a política de estimativa genérica.

### Owners canônicos provisórios por decisão

Para evitar que “owner atual” seja interpretado como múltiplos decisores concorrentes, a Fase 0 fixa a seguinte leitura até a Fase 2. Módulos de transporte podem carregar os valores, mas não podem tomar a decisão novamente.

| Decisão                                       | Owner canônico provisório                                                                                  | Componentes auxiliares permitidos                                                                                                            | Não pertence a                                                                            |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Preservação da evidência original do inbound  | `messageLifecycle` para o turno e `processMealInput`/`buildMealSemanticContract` para o contrato semântico | `whatsappPersistentContextWebhook`, builders de persistência e pendências podem copiar sem sobrescrever                                      | `countableFoodRegistrationGate` não pode substituir o texto original pelo texto reescrito |
| Parsing de quantidade/unidade                 | `mealTextParsing` e vocabulário compartilhado                                                              | `countableFoodQuantity` pode selecionar o segmento contável e normalizar a unidade                                                           | handlers WhatsApp não mantêm parser ou tabela de unidade concorrente                      |
| Identidade comercial aceita                   | `resolveCommercialFoodIdentity` dentro do `nutritionEngine`                                                | catálogo/cache/search e `commercialProductIdentity` apenas fornecem candidatos/predicados de compatibilidade; preflight é bridge transitório | `processMealInput` no preflight e canal não podem re-resolver identidade já aceita        |
| Compatibilidade de produto, variante e medida | guard compartilhado de identidade comercial, atualmente exposto por `commercialProductIdentity.ts`         | resolvers podem chamar o guard com o contrato completo                                                                                       | não manter dois validadores materialmente iguais sincronizados manualmente                |
| Gramatura/porção resolvida                    | `resolveCanonicalFoodQuantity` (`foodItemResolution`, #1244) sobre `resolveHouseholdMeasure`               | `countableFoodQuantity` transporta request, origem e resultado; catálogos fornecem referências                                               | WhatsApp não define médias, densidades ou fallback de medida próprio                      |
| Contrato semântico                            | `buildMealSemanticContract` no domínio nutricional                                                         | `materializeResolvedCommercialMeal` pode construir um resultado transitório a partir de decisão estruturada                                  | o gate não pode inferir novamente marca, variante, quantidade ou origem                   |
| Construção de item persistível e totais       | `mealItemBuilders` + `calculateMealTotals`                                                                 | gate contável pode adaptar o contrato enquanto F0-03 estiver `defer`                                                                         | wrappers de canal não podem criar fórmulas ou totals paralelos                            |
| Clarificação e retomada                       | `MealInferenceError` + repositório de operações/continuação WhatsApp                                       | handlers apenas traduzem o reason code e retomam o contrato persistido                                                                       | registro inicial parcial não autoriza ajuste composto parcial nem fallback comercial      |
| Pesquisa nutricional externa                  | `catalogSemanticSearch` via capacidade `NUTRITION_SEARCH`                                                  | `createNutritionSearchTrace` e telemetria sanitizada                                                                                         | preflight/fallback não pode emitir segunda pesquisa por representação alternativa         |

Esses owners são uma decisão de leitura da baseline, não uma mudança de implementação. Findings F0-01 a F0-04 permanecem abertos para a Fase 2 porque a consolidação deve provar equivalência e preservar os invariantes antes de transformar o owner provisório em uma API única.

### Persistência parcial no registro inicial e atomicidade do ajuste (#997)

A decisão B da #997 separa dois efeitos. No **registro textual inicial** de uma refeição mista, podem ser persistidos os segmentos cuja identidade, quantidade e composição nutricional estejam resolvidas com segurança; o usuário deve ser informado explicitamente de quais itens foram omitidos, e a continuação de quantidade pendente deve permanecer durável. Se a continuação falhar ao ser criada depois do save seguro, a resposta deve dizer que ela não ficou persistida e orientar o reenvio explícito dos itens omitidos; não se afirma que existe retomada. Identidade ou nutrição comercial não resolvida continua bloqueada: não se pode substituir o produto por macros genéricos nem afirmar que o item foi registrado. Se nenhum segmento puder ser salvo com segurança, persiste-se somente a pendência, sem refeição ou rascunho vazio.

Essa exceção não se estende a **ajustes compostos** de refeições existentes. Nenhuma operação do ajuste pode ser aplicada até que todas as operações sejam resolvidas e os alvos revalidados na escrita final; falha ou estado stale não pode deixar alterações parciais. Essa distinção substitui a proibição absoluta de qualquer persistência parcial na etapa inicial, sem relaxar o bloqueio comercial, a segurança de cada segmento ou a atomicidade dos ajustes.

Para manter a atomicidade também após interrupção do processo, um comando composto da #997 só pode alterar uma refeição por operação transacional. Se os alvos resolvidos pertencerem a refeições diferentes, o comando é bloqueado antes da primeira escrita e o usuário deve indicar uma única refeição; não se tenta compensação sequencial entre transações independentes.

## Consolidação da Fase 2 — issue #1095

A Fase 2 confirmou e tornou executáveis os owners provisórios da baseline. `commercialProductIdentity.ts` possui um comparador lexical compartilhado para normalização, tokens, variantes e medidas; os guards de identidade persistida e de candidato comercial novo permanecem separados porque suas políticas de aceitação não são equivalentes.

A preparação de medidas contáveis tem um único owner assíncrono em `prepareCountableFoodRegistrationResolved`. O export histórico `prepareCountableFoodRegistration` é apenas um adaptador local síncrono para a suíte de compatibilidade #997 e eventuais consumidores externos; não há consumidor produtivo interno e ele não contém uma segunda decisão de parsing/porção. Sua condição objetiva de aposentadoria é uma varredura de consumidores do repositório/package com zero chamadas síncronas restantes, seguida da remoção do export e da suíte de compatibilidade migrada.

A identidade textual estruturada tem como owner `resolveStructuredCommercialIdentity`. O único consumidor produtivo interno da API anterior `recoverCanonicalCommercialIdentity` foi migrado para esse owner na resolução canônica de adição; o adaptador assíncrono permanece somente para integrações externas que dependam da assinatura histórica. Sua condição objetiva de aposentadoria é confirmar zero consumidores fora deste repositório/package, remover o segundo parâmetro legado e retirar o export após executar a matriz #1094/#1016.

A materialização de uma decisão comercial aceita pertence ao domínio: `buildItemFromResolvedCommercialFood` constrói o item preservando identidade, variante, macros e proveniência do `CatalogFood`, enquanto `materializeResolvedCommercialMeal` constrói o resultado, o contrato semântico e os totais. O gate WhatsApp e a adição canônica transportam essa estrutura; não convertem um produto aceito em texto para redescobrir a mesma decisão. A expressão original e sua quantidade/unidade permanecem separadas da gramatura derivada e da relação física usada no cálculo.

A matriz da #1094 continua sendo o controle operacional: nenhum produto comercial emite mais de uma operação outbound de `NUTRITION_SEARCH` por item, as decisões aceitas são monotônicas até persistência e falhas de variante, grounding ou medida permanecem fail-closed. A evidência de baseline e comparação está em `docs/testing/issue-1095-ownership-consolidation.md`.

## Revalidação da Fase 3 — issue #1096

A Fase 3 foi iniciada sobre o SHA-base de `develop` `b3156bcf28cf854b14a657f4750a3f78b2a5ac67` e o commit de implementação auditado é `24cac382d9aa9e5b0c7a5f79dd94c70f10d56728`, com follow-up documental `a95a5c54c290f7a6aeffe7bb3b1bb892b5b560c3`; a referência da Fase 0 é o SHA `4d86cb814ff57164ff16cd7626ea21be46719fce`. A revalidação independente foi executada contra `develop@394337d1166c4d12df3c78010246f65a63037eee`, capturado em `2026-09-17T13:51:57Z` por `git rev-parse origin/develop` antes desta correção. Antes da decisão, a composição do POST público foi revalidada com a caracterização da #1094, testes runtime de delegação e a auditoria de reachability verificou a cadeia `registerWhatsAppPublicPostRoute -> handleWhatsAppPersistentContextWebhook -> handleWhatsAppWebhookWithImageIdempotency -> handleWhatsAppWebhookWithTextIntent -> handleWhatsAppWebhookWithAnnotatedImages -> handleWhatsAppWebhook -> handleWhatsAppWebhookImplementation`.

Os findings foram mantidos com as seguintes disposições: **F0-05 = `keep`**, porque `server/whatsappWebhook.ts` continua sendo fachada de compatibilidade, verificação pública e fallback produtivo; **F0-06 = `defer`**, porque os wrappers ainda preservam gates distintos de lifecycle, precedência, idempotência, intenção e mídia; e **F0-08 = `defer`**, porque os candidatos restantes possuem reachability ou consumidores históricos comprovados. Nenhuma fachada ou bridge foi removido por similaridade textual.

O inventário de owners, consumidores, substitutos, golden flows e condições objetivas de aposentadoria está em `docs/testing/issue-1096-bridge-reachability.md`. A Fase 3 não alterou código de produção; portanto, seu delta operacional é zero para `processMealInput`, `NUTRITION_SEARCH`, persistências, claims e round-trips. A caracterização pública pós-implementação permaneceu verde, e a regressão explícita de #1072 foi reexecutada com 30/30 testes aprovados. Os valores por cenário e a comparação operacional before/after estão em `docs/testing/issue-1096-metrics.md`, e o parecer independente está em `docs/testing/issue-1096-independent-audit.md`. A documentação não autoriza a remoção dos adaptadores históricos `recoverCanonicalCommercialIdentity` e `prepareCountableFoodRegistration` enquanto as condições de aposentadoria registradas não forem satisfeitas.

## Validação final da Fase 4 — issue #1097

A validação final é executada por `pnpm issue-1097:validate`. O runner reexecuta a caracterização pública da #1094, valida schema, issue, entrypoint, baselines e todos os cenários obrigatórios, confirma a ancestralidade das fases #1094/#1095/#1096 e executa as regressões específicas e os gates `check`, `test`, `architecture:check`, `docs:check`, `agent:check` e `build`; as suítes unitárias/in-memory recebem `DATABASE_URL` vazio para não acessar a base externa, e `db:check-integrity` é executado separadamente quando `DATABASE_URL` está disponível. Sem `DATABASE_URL`, o relatório registra `skipped-no-database-url` e permanece **não aprovado**, nunca sendo tratado como sucesso. A caracterização deve preservar os limites da baseline: no máximo uma tentativa e uma operação outbound de `NUTRITION_SEARCH` por item comercial, sem falhas de round-trip, violações de monotonicidade ou mutações parciais.

O smoke publicado é `pnpm smoke:issue-1097:post-deploy`. Ele exige uma identidade de teste já autorizada, não altera catálogo ou cache e envia os casos Panco e comercial não-Panco pelo `POST /api/whatsapp/webhook`, exigindo `processed=1` e o outcome fixo `meal_registered` na primeira chamada, e repetindo a mesma `message.id` para exigir `processed=0`, `deduplicated=true` e `duplicate_ignored` no replay. O runtime fornece `x-runtime-commit` somente quando `RENDER_GIT_COMMIT` contém o SHA hexadecimal completo de 40 caracteres, e o smoke compara esse valor por igualdade exata com o candidato; `x-whatsapp-processing-outcome` usa somente uma enumeração fixa. Nenhum dos headers inclui conteúdo alimentar, telefone, URL, prompt, resposta de provider ou erro bruto. O workflow `.github/workflows/issue-1097-validation.yml` vincula os gates ao SHA do workflow, publica os relatórios JSON e oferece execução manual do smoke pós-deploy.

A revalidação da #1097 também confirmou o snapshot corrente `develop@99686ce218745b34e347d44240711e1d51a4d4fd`, capturado em `2026-09-17T19:04:12Z` por `git rev-parse origin/develop`; a referência histórica da Fase 3 permanece preservada e não altera os owners ou as disposições de reachability.

## Memória, feedback e observabilidade governados (#1153)

A memória pessoal de alimentos e medidas usa os owners existentes e persiste seus artefatos em `whatsappLearningArtifacts`, com escopo `user` ou `global`. A chave inclui a identidade alimentar completa; portanto, nome, marca, variante, contexto e porção não são colapsados em um alias simples. O resolvedor lê a fonte persistente antes da decisão e falha fechado quando ela está indisponível. A entrada explícita atual tem precedência sobre qualquer memória aplicável.

Histórico de mensagens, feedback, review queue, candidatos e relatórios de métricas carregam referências sanitizadas ao histórico e ao item alimentar. Observações de itens separam marca, variante, quantidade/medida, fonte, confiança, ambiguidade, correção posterior, fallback e procedência de OCR/transcrição. A ocorrência de fallback (`fallbackRate`) é distinta de segurança classificada do fallback (`fallbackSafeRate`); na ausência de classificação, o denominador de segurança permanece explícito e não representa aprovação automática.

Candidatos globais continuam com `directGlobalPromotionAllowed: false`. Quando o sinal é marcado para promoção governada, o candidato registra contagem de usuários distintos, conflito material, replay/reprocessing, cobertura positiva/negativa e casos aplicáveis, além dos resultados recebidos dos quality gates e da promoção gradual canônicos. Sem esses resultados, ou com qualquer bloqueio, o candidato permanece em revisão. Repetições do mesmo usuário aumentam frequência, mas nunca substituem evidência de dois usuários distintos.

A tabela é criada pela migração `0051_whatsapp_learning_artifacts`. O fallback em memória só é permitido em teste/desenvolvimento; em produção, indisponibilidade de persistência não é reportada como aprendizado bem-sucedido. A escrita de memória é auxiliar à refeição: uma falha de aprendizado não desfaz uma refeição já registrada, mas gera o estado de falha operacional para impedir uma falsa confirmação.

## Proveniência de mídia por item de refeição (#1251)

`mealMedia` continua representando mídias pertencentes à refeição como um todo. A presença de uma imagem nessa coleção, isoladamente, não significa que todos os `mealItems` tenham sido originados por ela.

A associação canônica de origem fotográfica é o campo opcional `mealItems.sourceMediaStorageKey`. Para novas inclusões derivadas de foto, o produtor do fluxo grava explicitamente a chave da mídia original no item. Vários itens podem compartilhar a mesma chave. O frontend resolve a miniatura somente quando essa chave encontra uma mídia de imagem da própria refeição; na ausência da associação, o item não recebe fallback de `meal.imageUrl`, `supportingImageUrl`, `photoUrl` ou da primeira entrada de `mealMedia`.

Registros históricos sem `sourceMediaStorageKey` permanecem sem miniatura no nível do item, ainda que mantenham mídia no nível da refeição. Cópia, favorito/reuso e movimentação para outra refeição removem a proveniência fotográfica para não transportar implicitamente uma associação que pertence ao registro original.
