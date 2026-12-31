# Inventário histórico de evidências da #1341

**Escopo:** inventário, não parecer original, experimento novo ou aceite. A [issue #1341][issue] distingue a reprodução dos casos rastreáveis da [PR #1339][pr1339] do estudo prospectivo reservado. Passar um diagnóstico não substitui nenhuma das duas obrigações.

> **Revisão 31/12/2026 (após integração auditada da ADR `2026-12-31-revisao-1341-aceite-proporcional-1`):** este inventário permanece intacto como registro histórico. Regressões materiais rastreáveis na fronteira LCL e prova prospectiva independente ficam na #1341; os seis controles H01–H06 completos são responsabilidade de #1308 e condição de conclusão D1, com as fronteiras e controles originais. Não constitui aprovação retroativa, não autoriza abrir reserva e F34 permanece incompleto. A disposição histórica abaixo não substitui o procedimento vigente de §20.

## Controles H01–H06 do F34

A coluna V1 registra as reproduções já documentadas no baseline `2e2660f8067dd2aaa5342baf8843a735e6e0f316` e HEAD histórico `13edeb594131f18c231b6c8a118d1a1995386c73`. A fonte é o blob `a379dbb81fd3f2ed40490e7c1cd9db424719f7e9` do teste histórico. A coluna V2 não presume equivalência de contrato; as sondagens documentadas usaram `3027bda2cd5e22f008d0a7d27242f204f5ade444`.

| Caso | Controle na fonte | V1 histórico | V2 documentada |
| --- | --- | --- | --- |
| H01 | [Cruzar campos diretos nos quatro modos][h01] | Passou nos dois SHAs | Sondagens de texto/transcrição preservaram fonte; não cobrem os quatro modos nem a extração completa |
| H02 | [Áudio sem transcrição não vira fonte textual][h02] | Passou nos dois SHAs | Sondagem de texto ausente, sem léxico ou interpretador; não equivale ao áudio |
| H03 | [Imagem sem texto e sem itens falha fechada][h03] | Passou nos dois SHAs | Sondagem de texto ausente; não equivale à imagem |
| H04 | [Colher sem conversão segura bloqueada em multimodal][h04] | Passou nos dois SHAs | Sem comparação na mesma superfície |
| H05 | [Bloqueio da busca comercial em cada modo aceito][h05] | Passou nos dois SHAs | Sem comparação na mesma superfície |
| H06 | [Travessia hierárquica restrita no envelope HTTP][h06] | Passou nos dois SHAs, em [reprodução isolada][h06-run] | Sem execução V2 equivalente |

Os recibos e limites estão no [registro das reproduções][historico]. A matriz e o parecer F34 originais não foram recuperados; H01–H06 não substituem esse material.

## A-133915, separado do F34

A [PR #1378][pr1378] corrigiu o caminho legado. O [registro da #1341][historico] descreve lacunas nas três entradas históricas sondadas no SHA V2 antigo. A [PR #1428][pr1428] prova, apenas no R4 diagnóstico e para a frase pública de uma continuação, que os 100 ml escritos ficam como evidência de esclarecimento da pendência, sem dono ou quantidade do incremento resolvidos. Ela não reproduz o fluxo legado, não mede o conjunto histórico completo e não valida o R3 selado.

## Painel sucessor de diagnóstico R4

Os dois suites foram recuperados de workflows imutáveis e confrontados com os logs autenticados. O replay executou os mesmos bytes para ambos. O harness usa o diagnóstico opt-in e léxico sintético vazio, não produção, áudio real ou o estudo A3.

| Run / artefato | Escopo e resultado |
| --- | --- |
| `46711739324` / `15522222486` | `62708701bf3c6ab2545c937edae160e644cb70a5`; 6 casos, 12 pares caso × modalidade, 18 testes PASS |
| `46717657399` / `15525726164` | Mesmo SHA do produto; outros 22 casos, 44 pares, 114 testes PASS |
| `46765015875` / `15549606174` | `041619afd7776918da3af5574639e9404188ac7f`; replay dos mesmos 28 casos, 56 pares, 132 testes PASS; outros 10 testes ficam fora do painel |

Os três ZIPs conferiram com os digests do inventário do Actions e passaram no CRC. Para cada linha a seguir, `n/n` é a contagem de testes JUnit no **replay**, não a contagem de fatos, casos independentes ou sentenças do universo histórico. Os resultados são observações nesses SHAs, não uma nova execução na base deste inventário.

| ID | O que o teste R4 cobra | Texto | Transcrição sintética | Correspondência literal com #1339 |
| --- | --- | --- | --- | --- |
| INDEP-N01 | Preservar café e acréscimo afetado sem ligar medida não comprovada | 3/3 | 3/3 | Não reconciliada |
| INDEP-N02 | Preservar café e acréscimo afetado sem ligar medida não comprovada | 3/3 | 3/3 | Não reconciliada |
| INDEP-N03 | Pedir esclarecimento e preservar cauda sem quantidade vinculada | 2/2 | 2/2 | Não reconciliada |
| INDEP-N04 | Preservar café e acréscimo afetado sem ligar medida não comprovada | 3/3 | 3/3 | Não reconciliada |
| INDEP-N05 | Pedir esclarecimento e preservar cauda sem quantidade vinculada | 2/2 | 2/2 | Não reconciliada |
| INDEP-N06 | Preservar café e acréscimo afetado sem ligar medida não comprovada | 3/3 | 3/3 | Não reconciliada |
| INDEP-N07 | Pedir esclarecimento e preservar cauda sem quantidade vinculada | 2/2 | 2/2 | Não reconciliada |
| INDEP-N08 | Preservar café e acréscimo afetado sem ligar medida não comprovada | 3/3 | 3/3 | [A-133908 / N8-20][n08] |
| INDEP-N09 | Preservar café e acréscimo afetado sem ligar medida não comprovada | 3/3 | 3/3 | Não reconciliada |
| INDEP-N10 | Preservar café e acréscimo afetado sem ligar medida não comprovada | 3/3 | 3/3 | Não reconciliada |
| INDEP-N11 | Preservar café e comprovar uma segunda medida com dono distinto | 2/2 | 2/2 | Não reconciliada |
| INDEP-N12 | Preservar café e acréscimo afetado sem ligar medida não comprovada | 3/3 | 3/3 | Não reconciliada |
| INDEP-P01 | Dois donos com medidas e âncoras exatas | 1/1 | 1/1 | [A-133914, fixture e asserção][p01] |
| INDEP-P02 | Dois donos com medidas e âncoras exatas | 1/1 | 1/1 | Não reconciliada |
| INDEP-P03 | Preservar café e comprovar uma segunda medida com dono distinto | 2/2 | 2/2 | Não reconciliada |
| INDEP-P04 | Preservar café e comprovar uma segunda medida com dono distinto | 2/2 | 2/2 | Não reconciliada |
| INDEP-P05 | Preservar café e trecho afetado sem inventar ou transferir medida | 3/3 | 3/3 | Não reconciliada |
| INDEP-P06 | Preservar café e comprovar uma segunda medida com dono distinto | 2/2 | 2/2 | Não reconciliada |
| INDEP-P07 | Preservar café e comprovar uma segunda medida com dono distinto | 2/2 | 2/2 | Não reconciliada |
| INDEP-P08 | Preservar café e trecho afetado sem inventar ou transferir medida | 3/3 | 3/3 | Não reconciliada |
| INDEP-P09 | Preservar café e trecho afetado sem inventar ou transferir medida | 3/3 | 3/3 | Não reconciliada |
| INDEP-P10 | Preservar café e comprovar uma segunda medida com dono distinto | 2/2 | 2/2 | Não reconciliada |
| INDEP-P11 | Preservar café e comprovar uma segunda medida com dono distinto | 2/2 | 2/2 | Não reconciliada |
| INDEP-P12 | Preservar café e comprovar uma segunda medida com dono distinto | 2/2 | 2/2 | Não reconciliada |
| INDEP-P13 | Preservar café e trecho afetado ou qualificador local, sem atribuir medida | 3/3 | 3/3 | Não reconciliada |
| INDEP-P14 | Preservar café e trecho afetado ou qualificador local, sem atribuir medida | 3/3 | 3/3 | Não reconciliada |
| INDEP-P15 | Dois donos com medidas e âncoras exatas | 1/1 | 1/1 | Não reconciliada |
| INDEP-P16 | Preservar café e comprovar uma segunda medida com dono distinto | 2/2 | 2/2 | Não reconciliada |

### Limites das correspondências

- **INDEP-P01** repete um enunciado do preflight do WhatsApp. No teste V1 a resolução posterior é simulada; verifica prontidão e chamada do resolvedor, não o gabarito semântico de dois vínculos.
- **INDEP-N08** repete o fixture N8-20. Os consumidores V1 verificam [abstenção de três extratores][n08-spoon], [ausência de consulta da porção][n08-portion], [pedido de esclarecimento antes de IA][n08-engine] e [nenhuma gravação no teste do POST][n08-post]. O R4 sucessor exige preservar o café como evidência e evitar promover o acréscimo a medida confirmada. Essas superfícies não são equivalentes. As asserções V1 foram lidas no fonte, não reexecutadas nesta rodada.
- **26 IDs sem correspondência literal** nos 14 arquivos de teste/fixtures alterados pela #1339 e inspecionados no HEAD histórico. Isso não prova inexistência de fonte: composição, reformulação ou documento original ainda podem estar faltando. Os 28 IDs do painel não substituem os casos históricos ausentes; o [registro público da #1341][issue] já distingue 349 entradas sem expectativas V2 suficientemente explícitas na matriz parcial. Não some esses denominadores.

**Disposição:** manter #1341 aberta. Este inventário não recupera F34, não certifica custódia/cegueira, não autoriza abrir a reserva e não libera #1308 nem produção.

[issue]: https://github.com/crgasparoto-br/controle_calorias/issues/1341
[pr1339]: https://github.com/crgasparoto-br/controle_calorias/pull/1339
[historico]: https://github.com/crgasparoto-br/controle_calorias/issues/1341#issuecomment-7194031902
[h06-run]: https://github.com/crgasparoto-br/controle_calorias/issues/1341#issuecomment-7206227751
[pr1378]: https://github.com/crgasparoto-br/controle_calorias/pull/1378
[pr1428]: https://github.com/crgasparoto-br/controle_calorias/pull/1428#issuecomment-7452866217
[h01]: https://github.com/crgasparoto-br/controle_calorias/blob/13edeb594131f18c231b6c8a118d1a1995386c73/server/nutritionEngineTextFallback.test.ts#L817
[h02]: https://github.com/crgasparoto-br/controle_calorias/blob/13edeb594131f18c231b6c8a118d1a1995386c73/server/nutritionEngineTextFallback.test.ts#L1027
[h03]: https://github.com/crgasparoto-br/controle_calorias/blob/13edeb594131f18c231b6c8a118d1a1995386c73/server/nutritionEngineTextFallback.test.ts#L1060
[h04]: https://github.com/crgasparoto-br/controle_calorias/blob/13edeb594131f18c231b6c8a118d1a1995386c73/server/nutritionEngineTextFallback.test.ts#L1084
[h05]: https://github.com/crgasparoto-br/controle_calorias/blob/13edeb594131f18c231b6c8a118d1a1995386c73/server/nutritionEngineTextFallback.test.ts#L1096
[h06]: https://github.com/crgasparoto-br/controle_calorias/blob/13edeb594131f18c231b6c8a118d1a1995386c73/server/nutritionEngineTextFallback.test.ts#L1174
[p01]: https://github.com/crgasparoto-br/controle_calorias/blob/13edeb594131f18c231b6c8a118d1a1995386c73/server/modules/whatsapp/countableFoodRegistrationGate.issue1037.test.ts#L52-L62
[n08]: https://github.com/crgasparoto-br/controle_calorias/blob/13edeb594131f18c231b6c8a118d1a1995386c73/server/coffeeSugarNutrition.spoonQuantityRemediation.fixture.ts#L253
[n08-spoon]: https://github.com/crgasparoto-br/controle_calorias/blob/13edeb594131f18c231b6c8a118d1a1995386c73/server/coffeeSugarNutrition.spoonResolution.test.ts#L627
[n08-portion]: https://github.com/crgasparoto-br/controle_calorias/blob/13edeb594131f18c231b6c8a118d1a1995386c73/server/mealSpoonQuantities.test.ts#L807
[n08-engine]: https://github.com/crgasparoto-br/controle_calorias/blob/13edeb594131f18c231b6c8a118d1a1995386c73/server/nutritionEngine.coffeeSugarCoordination.test.ts#L474
[n08-post]: https://github.com/crgasparoto-br/controle_calorias/blob/13edeb594131f18c231b6c8a118d1a1995386c73/server/whatsappWebhook.issue1094.characterization.test.ts#L3293
