# Calibração V2: comparabilidade da evidência pública (item 22)

- Rastreabilidade: #1306, épica #1297, ADR §8.7 e §25 item 22.
- Base examinada de `develop`: `17f2e60d8fca946198e6049591dd57ba4fd2b40b`.
- Estado: **OPEN**. Anexo diagnóstico, não altera a ADR, o corpus, o holdout, os gates nem o produto.

## Exemplo descritivo por 100 g

As fichas TBCA de pera Park (BRC0052C) e Williams (BRC0053C) descrevem alimento cru com casca. Park não é tratado como sinônimo de Packham. Este é um único exemplo de comparação, não um par governado que já possa ser usado para escolher tolerância.

| Componente | Park | Williams | Williams menos Park |
| --- | ---: | ---: | ---: |
| Energia (kcal) | 61 | 53 | −8 |
| Proteína (g) | 0,2 | 0,6 | +0,4 |
| Carboidrato total (CHOCDF, g) | 16,1 | 14,0 | −2,1 |
| Carboidrato disponível (CHOAVLDF, g; TBCA) | 13,1 | 11,0 | −2,1 |
| Lipídios (g) | 0,2 | 0,1 | −0,1 |

As fichas TBCA indicam a TACO 4ª edição de 2011 como referência de proteína, lipídios, umidade e fibra. Para esses componentes, são duas apresentações da mesma origem, não duas replicações. Não extrapolar esse vínculo para um componente cuja origem não foi verificada. Energia e macronutrientes também não são amostras independentes: na TACO, energia é calculada com fatores de Atwater específicos e o carboidrato total por diferença inclui fibra.

## Controles para um futuro relatório de evidência

- Compare apenas componentes de mesma definição, unidade, porção comestível e estado do alimento. Misturar total e disponível nestas fichas produziria deltas espúrios de −5,1 ou +0,9 g/100 g. A saída correta nesses cruzamentos é **incomparável**, não zero.
- Conte cada origem autenticada uma vez por componente. Site de apresentação não é origem; procedência desconhecida não conta como corroboração independente.
- Registre separadamente valores numéricos, traços, ausências e dados inválidos. Traço ou ausência não são zero; zero numérico publicado é representável.
- Mantenha denominadores por componente: pares propostos, pares elegíveis quanto à identidade/comparabilidade, pares efetivamente quantificados, e descartes por incompatibilidade ou falta de medida. Um par pode contribuir para um componente e não para outro.
- Famílias sem par ou pares que variam em mais de um atributo relevante não sustentam conclusão de imaterialidade. Não use o holdout para ajustar o limite que o próprio holdout deve avaliar.

O próximo insumo necessário é um conjunto governado de rótulos independentes e pares comparáveis em quantidade suficiente para avaliar também famílias pequenas. Este diagnóstico não decide valores de kcal, macros, arredondamento ou mínimo de pares.

## Fontes

- [TACO 4ª edição, tabela de composição](https://nepa.unicamp.br/wp-content/uploads/sites/27/2023/10/taco_4_edicao_ampliada_e_revisada.pdf#page=43) e [métodos](https://nepa.unicamp.br/wp-content/uploads/sites/27/2023/10/taco_4_edicao_ampliada_e_revisada.pdf#page=16).
- [TBCA, BRC0052C (Park)](https://www.tbca.net.br/base-dados/int_composicao_estatistica.php?n0REd3kv7e86D%2BViXWYUnQ%3D%3D=U6WVcaOZIOznifviwR6aew%3D%3D) e [BRC0053C (Williams)](https://www.tbca.net.br/base-dados/int_composicao_estatistica.php?n0REd3kv7e86D%2BViXWYUnQ%3D%3D=VVhx5%2BRJk0BjUz8cjCC%2B3Q%3D%3D).
