# Design técnico: ingestão WhatsApp


> **Baseline produtivo durante a migração.** Este documento descreve a composição HTTP, lifecycle, idempotência, mídia e os owners atualmente alcançáveis no runtime. Para resolução alimentar, a arquitetura alvo é `adr-food-intelligence-resolver-v2.md`. Os owners alimentares provisórios aqui documentados não devem ser ampliados nem tratados como arquitetura final; a migração deve convergir para evidências de canal + resolvedor único sem regredir lifecycle, privacidade ou idempotência.


## Responsabilidade

Receber payloads da Meta, identificar usuário por telefone de origem, processar conteúdo multimodal e responder pelo número oficial da solução.

## Componentes

- Webhook HTTP para validação e inbound.
- Serviço de WhatsApp em `server/modules/whatsapp/service.ts`.
- Interpretação de comandos de texto em `server/modules/whatsapp/intentActions.ts`.
- Clarificação persistente de registro alimentar em `server/modules/whatsapp/foodClarification.ts`, com gate de resolução antecipada em `foodClarificationGate.ts` e contrato detalhado em [whatsapp-food-registration-clarification.md](./whatsapp-food-registration-clarification.md).
- Formatação de respostas nutricionais em `server/modules/whatsapp/replyMessages.ts`.
- Contrato central de resposta em `server/modules/whatsapp/replyContract.ts` e transporte central em `server/modules/whatsapp/replyTransport.ts` (epic #779, issue #781) — ver seção "Contrato central de resposta" abaixo.
- Edição rápida pública em `server/modules/quickEdit/*`, com token opaco, hash persistido e rota web `/quick-edit/:token`.
- Wrapper de idempotência de imagens em `server/whatsappImageIdempotencyWebhook.ts`, responsável por absorver reentregas do mesmo `message.id` de imagem antes do processamento pesado.
- Wrapper do webhook real em `server/whatsappIntentWebhook.ts`, executado antes do fallback de inferência nutricional.
- Wrapper de imagens anotadas em `server/whatsappAnnotatedImageWebhook.ts`, responsável por devolver e persistir a imagem auxiliar gerada após a análise visual.
- Schemas em `server/modules/whatsapp/schemas.ts`.
- Normalização compartilhada de unidades em `shared/measurementUnits.ts`, aplicada antes da interpretação textual do WhatsApp.
- Configuração por variáveis `WHATSAPP_*`.
- Persistência de vínculo em `whatsappConnections`.
- Enriquecimento pós-download/transcrição em `server/modules/whatsapp/webhookMediaPipeline.ts`, que atualiza a mesma mensagem inbound pelo `message.id` da Meta.

## Invariantes

- O número oficial é configuração de ambiente, nunca dado do usuário final.
- O campo `from` identifica o contato do usuário final.
- Tokens e IDs de operação não podem aparecer em logs crus. Falhas de edição rápida registram somente etapa, categoria normalizada, usuário interno revalidado e refeição vinculada, sem SQL, parâmetros, token, telefone ou texto alimentar.
- Links de edição rápida enviados no WhatsApp devem conter somente token opaco e não devem expor IDs internos de usuário/refeição.
- Tokens de edição rápida devem ser armazenados como hash, vinculados a usuário e refeição, expirar inicialmente em 24 horas e falhar com resposta genérica quando inválidos ou expirados.
- A tela pública de edição rápida só pode ler ou alterar a refeição associada ao token validado.
- Falha ao gerar link de edição rápida deve gerar aviso operacional e não deve bloquear o registro da refeição nem a resposta nutricional principal.
- Simulações devem usar dados controlados e não depender de chamadas externas reais.
- Mensagens suportadas de texto, imagem e áudio devem ser marcadas como lidas no WhatsApp antes do processamento pesado.
- Texto não recebe acknowledgement. Imagem e áudio recebem no máximo um acknowledgement somente quando o processamento ultrapassa o limiar configurado; o caminho rápido envia diretamente a resposta final.
- Reentregas do mesmo `message.id` de imagem devem ser absorvidas antes do fluxo nutricional para evitar acknowledgements e refeições duplicadas enquanto a reserva de idempotência estiver ativa.
- Apenas mensagens de texto puro, sem imagem e sem áudio, podem ser tratadas pelo interpretador de ações antes do acknowledgement e antes do fluxo nutricional.
- Áudios sem imagem podem ser transcritos e, depois da resposta inicial de processamento, a transcrição pode ser tratada pelo mesmo interpretador de ações antes da inferência nutricional.
- Captions de imagem continuam no caminho multimodal normal e não devem ser interceptadas como intenção, para não perder a análise visual da foto.
- Depois do download ou da transcrição, a linha inbound já criada deve ser enriquecida pela chave idempotente `whatsapp:inbound:<message.id>` com transcrição sanitizada e referência opaca da mídia persistida; esse enriquecimento não cria um segundo turno.
- Quando o storage falhar, a transcrição válida ainda deve enriquecer a mensagem persistida. Falha no banco de contexto não bloqueia inferência ou domínio e não pode gerar confirmação falsa de persistência contextual.
- Textos recebidos pelo WhatsApp devem passar por normalização segura de unidades antes da interpretação estruturada, do interpretador determinístico e do fallback nutricional. Exemplos: `mo` com quantidade numérica pode ser corrigido para `ml`, `grs` para `g` e `kgs` para `kg`.
- Conversões massa-volume só devem ser automáticas quando houver densidade confiável para o alimento ou bebida. Exemplo: leite integral pode converter `g` para `ml` usando densidade documentada; alimentos sólidos sem densidade não devem ser convertidos silenciosamente.
- Textos que descrevem apenas consumo de água com quantidade explícita devem atualizar hidratação, não criar refeição ou item alimentar.
- Textos de hidratação com data relativa, como `ontem` ou `anteontem`, devem registrar o consumo no dia interpretado em `America/Sao_Paulo`.
- Textos de hidratação sem quantidade explícita devem pedir esclarecimento, não criar refeição.
- Itens identificados por análise de imagem como água potável (`água`, `água mineral`, com ou sem gás, com marca, `garrafa de água`) devem ser separados do resultado de `processMealInput` em `server/modules/whatsapp/waterItemClassification.ts` antes de `createPendingMealInference`/`confirmPendingMeal`, e registrados como hidratação via `createUserWaterLog` em vez de item de refeição. `água de coco`, `água tônica` e `água saborizada` não entram nessa classificação.
- A separação de água só ocorre quando o item tiver volume resolvível em `ml` (via `quantity`/`unit` ou `portionText`); água sem volume válido não gera hidratação, não é inventada como 0 ml e não é persistida como alimento — o usuário deve ser questionado sobre o volume consumido.
- Quando a imagem tiver apenas água com volume válido, nenhuma refeição ou rascunho é criado. Quando houver água e alimentos na mesma imagem, a água é registrada como hidratação e removida da lista de itens antes do recálculo dos totais e da criação da refeição com os itens restantes. Múltiplos recipientes de água na mesma mensagem são somados em um único registro de hidratação.
- Textos que pedem redução de gramas devem ajustar uma refeição existente quando houver contexto suficiente, preservando proporção nutricional do item ajustado.
- Textos que pedem incremento de gramas, como `somar 45 g ao arroz`, devem ajustar uma refeição existente quando houver contexto suficiente, preservando proporção nutricional do item ajustado.
- Quando o ajuste de gramas não citar alimento, o sistema pode usar o último item da refeição mais recente; quando citar alimento, deve buscar item compatível na última refeição.
- Textos que corrigem quantidade em contexto curto, como `Trocar 330ml por 600ml` ou `Não é 330ml é 600ml`, devem buscar item compatível na refeição mais recente e atualizar automaticamente quando houver apenas um candidato.
- Quando a correção curta de quantidade encontrar mais de um item compatível ou nenhum item compatível, o sistema deve pedir esclarecimento curto antes de alterar qualquer registro.
- Textos que adicionam alimento com quantidade em gramas a uma refeição indicada, como `Adicionar 300g de amendoim japonês Elma Chips ao jantar de ontem`, devem atualizar a refeição indicada no dia relativo em vez de criar nova refeição por fallback.
- Quando o pedido de adição de alimento em gramas indicar uma refeição que não existe no dia interpretado, o sistema deve pedir esclarecimento antes de alterar qualquer registro, exceto quando o rótulo corresponder a uma refeição habitual ativa configurada em `mealSchedules`: nesse caso a refeição é criada no dia pedido, no horário inicial configurado, com os itens resolvidos antes da mutação (#1271). Se a resolução dos itens exigir esclarecimento, nada é criado. Essa regra vive no handler compartilhado `handleFoodAdditionIntent` (`intent/foodAdditionHandlers.ts`), por onde passam o webhook de produção e o simulador, e não apenas em `datedFoodAdditionIntent.ts` (usado somente por `simulateWhatsappInbound`).
- Textos que adicionam café sem açúcar a uma refeição existente, como `Adicionar 3 xícaras de café sem açúcar a refeição café da manhã`, devem atualizar a refeição indicada e não criar uma nova refeição por fallback.
- O parser canônico de adição aceita os verbos `adicionar`, `incluir`, `colocar`, `acrescentar`, `registrar` e `lançar` com suas formas imperativas usuais; aceita destino antes ou depois do alimento, refeição antes do verbo e a forma `<verbo> <refeição>: <quantidade> <alimento>`. As preposições canônicas incluem `no`, `na`, `ao`, `à`, `para o`, `para a`, `a refeição`, `na refeição` e `à refeição`. `desjejum` normaliza para `café da manhã`; o alias curto `café` só representa `café da manhã` quando estiver inequivocamente na posição de destino, nunca quando for o próprio alimento.
- Quando a refeição indicada para adicionar café não existir, o sistema deve pedir esclarecimento antes de alterar qualquer registro. Se quantidade ou refeição já tiver sido reconhecida, a clarificação solicita somente o dado ausente e preserva o restante do comando.
- Pedidos de sugestão de lanche devem responder diretamente ao usuário com opções simples, sem criar refeição por fallback.
- Pedidos de resumo, relatório ou balanço devem exigir período explícito, aceitar períodos como `hoje`, `ontem`, `semana`, `mês`, `últimos 7 dias` ou intervalo `01/06 a 03/06`, e responder com totais do período.
- Quando um pedido de resumo vier sem período, o sistema deve manter contexto temporário para que a próxima mensagem textual curta, como `hoje`, `ontem` ou `semana`, complete o pedido em vez de cair no fluxo de registro de refeição.
- Relatórios por WhatsApp devem resumir quantidade de refeições, calorias e macronutrientes consumidos, além de comparação simples com a `Meta` do período quando ela estiver disponível.
- Quando um exercício novo for importado automaticamente do Strava para um usuário com WhatsApp vinculado, o usuário deve receber a resposta canônica de exercício com atividade, duração, calorias, data, indicação de estimativa quando aplicável e botão `Ver exercício`; quando o progresso canônico do dia estiver disponível, a mesma resposta inclui `Meta`, `Exercícios`, `Consumo` e exatamente um saldo entre `Superávit`, `Déficit` ou `Equilíbrio`. `Exercícios` permanece informativo e a mensagem não infere se ele alterou a meta efetiva.
- Quando o comando não tiver contexto suficiente, o sistema deve pedir esclarecimento em vez de criar ou alterar registro incorreto.
- Contagens alimentares só podem virar unidade quando o candidato resolvido possui porção canônica exata e estável; uma referência nutricional genérica de `100 g` nunca é uma porção implícita.
- Clarificações alimentares devem persistir texto original e candidato normalizado separadamente, expor classificação, tipo, ações/opções e instrução textual, e solicitar somente o dado ausente. Quando uma imagem contiver múltiplos alimentos sem porção, a pendência preserva o conjunto completo e solicita as quantidades sequencialmente antes de persistir a refeição.
- Respostas curtas só podem resolver pendências compatíveis; resposta incompatível não consome a pendência nem cria alimento.
- Mensagem formada apenas por comando operacional ou número isolado, sem pendência compatível, nunca pode alcançar LLM, `processMealInput`, `processMealDraft` ou persistência nutricional. Frases completas, como `registrar 100 g de arroz`, continuam válidas.
- Quando o interpretador de texto tratar a mensagem ou transcrição, o webhook real deve registrar evento de inferência com `origin: "whatsapp"`, responder com a mensagem interpretada e impedir que o mesmo conteúdo crie refeição por fallback.
- Respostas finais de refeição no WhatsApp devem usar linguagem simples, sem títulos técnicos como `Alimentos e macros`, e devem listar alimentos, porções, calorias, proteína, carboidratos e gorduras por item.
- Respostas finais de refeição devem mostrar o total da refeição e, quando houver meta disponível, um resumo curto de meta diária com calorias consumidas, meta e quanto falta ou excedeu.
- Respostas finais de refeição podem incluir um bloco curto `Editar: <url>` quando a refeição tiver link de edição rápida disponível.
- Falha ao carregar a meta diária não deve bloquear o registro da refeição nem a resposta nutricional principal.
- Falha ao marcar a mensagem como lida ou enviar a resposta inicial deve gerar aviso operacional, mas não deve bloquear o processamento principal.
- Falha ao enviar resposta de intenção interpretada deve gerar aviso operacional, mas não deve reprocessar a mensagem como refeição.
- Imagens recebidas pelo WhatsApp devem ser baixadas pelo backend e enviadas inline para a inferência nutricional, sem depender de URL pública ou assinada do storage para a IA ler a mídia.
- Quando uma refeição for registrada a partir de imagem e a preferência `whatsapp_annotated_image_enabled` for exatamente `true`, o WhatsApp deve enviar uma imagem auxiliar anotada com legendas dos alimentos, calorias e macronutrientes por item, baseada na foto original recebida.
- A preferência usa `userPreferences`, é autenticada por usuário, aceita booleano no contrato tRPC e persiste a representação canônica `true`/`false`. Ausência, valor diferente de `true` ou falha de leitura aplica o fallback desabilitado antes da geração.
- A imagem auxiliar anotada gerada para uma refeição habilitada deve ser salva no storage e vinculada à mesma refeição em `mealMedia`, junto com a imagem original, para deixar claro quais alimentos foram identificados a partir daquela imagem. Com a preferência desabilitada, somente a política vigente da mídia original é aplicada.
- Desativação intencional não produz warning de geração ou envio. Falha de leitura registra somente o evento sanitizado `whatsapp.annotated_image_preference_read_failed` e preserva o processamento nutricional.
- Falha ao gerar, persistir ou enviar a imagem auxiliar anotada deve gerar no máximo aviso operacional e não deve bloquear o registro da refeição nem a resposta textual com os macros.
- Áudios recebidos pelo WhatsApp devem ser baixados pelo backend e enviados inline para transcrição, sem depender de URL pública assinada do storage para o provider ler a mídia.
- A URL persistida da mídia deve continuar sendo a URL do storage quando o storage estiver disponível, não a data URL inline usada apenas durante inferência ou transcrição.
- Falha ao persistir mídia no storage deve gerar aviso operacional, mas não deve bloquear análise de imagem, transcrição de áudio ou registro de refeição quando a mídia já tiver sido baixada da Meta.
- Quando o processamento da mídia falhar, a resposta automática deve ser genérica e não deve expor token, URL assinada, telefone completo, conteúdo cru ou detalhe interno do provider.
- Refeições criadas por texto, imagem ou áudio no WhatsApp devem passar pela mesma consolidação lógica por usuário, dia, origem `whatsapp` e rótulo de refeição antes de serem tratadas como blocos separados.
- O wrapper de imagem anotada deve usar a mesma consolidação pós-salvamento do webhook principal para evitar que uma foto enviada depois de uma refeição abra bloco separado apenas pelo horário.
- Comandos destrutivos por alimento devem procurar no contexto lógico seguro do dia/refeição e considerar `foodName`, `canonicalName` e nomes originais/preservados quando existirem, pedindo confirmação quando houver múltiplos candidatos.
- Comandos destrutivos completos substituem de forma explícita pendências alimentares incompatíveis antes de qualquer parser alimentar, LLM ou fallback nutricional; respostas curtas compatíveis continuam resolvendo a pendência ativa.
- Uma resposta inválida a seleção ou confirmação destrutiva mantém `whatsappPendingOperations` ativa, reapresenta a interação e bloqueia inferência, criação de refeição e mutação sem confirmação.
- Resolução destrutiva de alimento e refeição segue cardinalidade 0/1/N: nenhum candidato gera esclarecimento específico, um candidato gera confirmação e múltiplos candidatos geram seleção determinística antes da confirmação.
- O campo `occurredAt` deve continuar disponível como metadado de ocorrência para horário exibido, ordenação, auditoria e interpretação temporal, mas não deve ser usado sozinho como identidade da refeição lógica.

## Contrato central de resposta

A epic #779 centraliza os envios funcionais em um contrato tipado e em um único transporte. Refeições, resumos, água, peso, exercícios, mídia, IA, onboarding e profissionais já usam essa infraestrutura; chamadas diretas à Cloud API ficam restritas aos adaptadores de transporte e acknowledgement.

### Dois níveis

- **Mensagem outbound** (`WhatsAppOutboundMessage`, em `replyContract.ts`): uma unidade física enviada à Cloud API — `text`, `cta_url` (link/CTA, inclusive edição rápida), `buttons` (até 3 botões de resposta), `list` (lista interativa por seções) ou imagem (`image_url`/`image_buffer`).
- **Resposta lógica** (`WhatsAppLogicalReply`): a sequência ordenada de mensagens físicas que pertence à mesma ação funcional, com um `kind`:
  - `functional`: resolve a mensagem do usuário; é a única gravada no `messageLifecycle`.
  - `acknowledgement`: "estou processando"; nunca é gravada como resposta funcional.

Builders de domínio (`replyMessages.ts`, `replyTemplates.ts`) continuam existindo e retornando `string`; `logicalReplyFromLegacyText` adapta esse texto para uma mensagem de texto do contrato sem exigir migração imediata dos fluxos que ainda os consomem diretamente.

### Transporte central

`replyTransport.sendWhatsAppLogicalReply(to, reply, lifecycle?)` é o único serializador de uma resposta lógica:

- Valida restrições do provedor (`validateWhatsAppOutboundMessage`, ex.: máximo de 3 botões, título de até 20 caracteres) antes de qualquer chamada de rede; uma mensagem rejeitada nunca chega à Cloud API e o detalhe de validação nunca é enviado ao usuário.
- Envia cada mensagem física na ordem definida pelo array `messages`, reutilizando as funções de envio já concentradas em `webhookUtils.ts` (`sendWhatsAppTextMessage`, `sendWhatsAppInteractiveUrlButtonMessage`, `sendWhatsAppInteractiveButtonsMessage`, `sendWhatsAppInteractiveListMessage`, `sendWhatsAppImageMessage`/`sendWhatsAppImageBufferMessage`) — não há nova chamada direta a `graph.facebook.com` fora desse módulo.
- Para `buttons`, `list` e `cta_url`, classifica falhas de validação, configuração, rede ou provedor e deriva da própria `WhatsAppOutboundMessage` um único fallback textual determinístico. O resultado separa sucesso original, tentativa/sucesso do fallback e sucesso efetivo; IDs de callback não são expostos.
- Falha efetiva da mensagem primária encerra a sequência. Depois do sucesso primário, a falha de um auxiliar não interrompe auxiliares posteriores independentes; por exemplo, em `texto -> CTA -> imagem`, a falha total do CTA ainda permite tentar a imagem.
- Grava a resposta funcional no `messageLifecycle` (`recordOutboundReply`) exatamente uma vez por resposta lógica, dependendo apenas do sucesso da mensagem primária (índice 0). Falha em mídia auxiliar (ex.: imagem anotada) não impede a gravação nem repete a mutação de domínio já concluída; falha na mensagem primária não grava outbound e o chamador não deve reexecutar a mutação de domínio nem desviar para outro intent.
- Quando chamado sem `lifecycle` (ex.: `simulateWhatsappInbound`, que apenas retorna `reply` ao chamador tRPC), não tenta gravar nada — o transporte não cria persistência paralela.

### Compatibilidade incremental

- Um fluxo não pode enviar simultaneamente pelo adapter antigo (`sendWhatsAppTextMessage`/`sendAndLogTextReply` chamados diretamente pelo handler) e pelo novo transporte para a mesma ação; a migração de cada domínio substitui o caminho por completo na subissue correspondente.
- Formatters de meta recebem o valor final calculado pelo domínio e não chamam `calculateAdjustedGoalCalories` nem recalculam a regra da #756; `buildWhatsAppGoalProgressLines` apenas apresenta `effectiveGoalCalories` (ou o alias legado já contendo a meta efetiva), exercícios informativos e o saldo canônico.
- Adapters legados (`logicalReplyFromLegacyText`, exports antigos de `replyMessages.ts`/`replyTemplates.ts`, funções de envio direto em `webhookUtils.ts`) só são removidos na #788, depois que todos os domínios migrarem.

### Botões, listas e callbacks idempotentes (issue #782)

A epic #779 estende o contrato central para perguntas interativas com botões e listas, resolvidas com a mesma persistência e idempotência já usadas para confirmação/seleção por texto — `whatsappPendingOperations` continua sendo a única fonte de verdade; não existe store paralelo para callbacks.

- **Reconhecimento inbound**: `server/modules/whatsapp/webhookUtils.ts` reconhece `interactive.button_reply`/`interactive.list_reply` e expõe `getWhatsAppInteractiveReplyId(message)`. Uma mensagem interativa nunca é reinterpretada como texto livre nem cai no fallback nutricional: `canInterpretTextIntent` em `whatsappIntentWebhook.ts` a admite mesmo sem `text.body`, e o gate de precedência resolve o callback antes de qualquer classificação de intenção.
- **ID opaco assinado**: `server/modules/whatsapp/interactiveCallback.ts` gera e valida IDs de callback (`buildWhatsAppCallbackId`/`parseWhatsAppCallbackId`) assinados por HMAC (chave derivada de `JWT_SECRET`). O ID carrega apenas o ID da pendência e a ação escolhida — nunca `userId`, `mealId`, `itemId` ou qualquer dado sensível — e uma assinatura adulterada é rejeitada antes de qualquer consulta ao banco.
- **Claim central**: `claimWhatsAppInteractiveCallback` valida usuário, telefone/canal ativo, tipo da pendência, ação permitida, estado e expiração antes do compare-and-set. Reentrega, clique duplo ou corrida resultam em no máximo um consumo bem-sucedido; rejeições anteriores ao claim não consomem a pendência.

### Retry após mutação

O inbound só é concluído depois que uma resposta funcional primária é entregue e persistida. Se a mutação de domínio terminou mas o envio falhou, os vínculos `mealId`, `waterLogId` e `weightEntryId` permitem reconstruir a resposta a partir do estado persistido, sem repetir a mutação. A chave de idempotência da resposta outbound é derivada do inbound, garantindo no máximo uma resposta funcional armazenada por mensagem.

No fluxo de imagem com água e alimentos, a sequência é compensável: o wrapper guarda os IDs criados, desfaz a hidratação e a refeição transitória (restaurando o snapshot anterior quando a consolidação já atualizou uma refeição existente) e remove os vínculos parciais antes de liberar o retry. A falha de entrega também libera o cache local da imagem; assim, a mesma `message.id` pode reexecutar a operação sem duplicar água, refeição ou itens. O efeito só é considerado concluído após a resposta primária ser entregue.

- **Despacho por domínio**: `server/modules/whatsapp/messageRouter.ts` reivindica o callback uma única vez e despacha pelo `type` persistido em `whatsappPendingOperations` para o resolvedor do domínio (exclusão, confirmação genérica de reclassificação, autorização profissional e clarificação alimentar), que revalida o recurso atual no banco antes de mutar e nunca consome a pendência de novo. Um recurso que não corresponde mais ao estado esperado recebe a mensagem central `⚠️ Registro não encontrado`.
- **Fluxos obrigatórios**: exclusão exibe `Confirmar`/`Cancelar` e nunca executa antes da confirmação; uma seleção ambígua com mais de uma opção usa lista interativa; autorização profissional exibe `Autorizar`/`Recusar`; clarificação alimentar fechada expõe ações canônicas e a aberta preserva a mesma instrução textual para resposta de quantidade.
- **Transporte**: `server/modules/whatsapp/webhookUtils.ts` fornece botões/listas; o envio efetivo passa por `replyTransport.sendWhatsAppLogicalReply`, que grava a resposta funcional no lifecycle exatamente uma vez por resposta lógica.

### Unificação de refeições e ações sobre alimentos (issue #783)

A epic #779 unifica todos os pontos que registram, atualizam, consultam ou excluem refeições/alimentos por WhatsApp para reutilizar os mesmos blocos de item e total (`buildWhatsAppFoodLines`/`buildWhatsAppMealTotalLines` em `replyTemplates.ts`), acessados via `buildWhatsAppMealActionReplyMessage`/`buildWhatsAppConsolidatedMealReplyMessage`/`buildWhatsAppMealReplyMessage` (`replyMessages.ts`).

- **Fonte de verdade pós-mutação**: `datedFoodAdditionIntent.ts`, `contextualFoodReplacementIntent.ts`, `gramsAdjustmentIntent.ts`, `gramsIncrementIntent.ts` e `deleteIntent.ts` recarregam a refeição (`listMeals`/`updateMeal`/`removeMeal`) antes de montar a resposta; nenhum desses fluxos monta a resposta a partir do payload anterior à mutação.
- **Builders locais removidos**: `buildMealFullSummary` e `formatMealSummary`/`formatTotalsLine` foram removidos; os fluxos agora produzem uma única seção com os blocos centrais.
- **Substituição e ajuste de quantidade diretos**: quando o alvo é inequívoco, a mutação é aplicada sem pedido de confirmação.
- **Segmentação de substituições contextuais**: `contextualFoodReplacementIntent.ts` trata `LF`, `CRLF`, linhas em branco e os separadores textuais já suportados como limites entre correções completas. A segmentação preserva a ordem e cada par origem → destino, remove apenas pontuação terminal e encaminha o lote inteiro ao mesmo plano de seleção, compensação e resposta canônica.
- **Validação fail-closed do lote**: quando ao menos um segmento iniciado como substituição não forma uma correção completa, o handler retorna esclarecimento antes de consultar refeições. Nenhuma ação clara é aplicada, nenhuma pendência parcial é criada e o texto não alcança LLM, parser alimentar ou criação de refeição.
- **Paridade de entrypoints**: webhook e `simulateWhatsappInbound` delegam ao mesmo handler canônico de substituição contextual; a mesma mensagem multiline produz o mesmo plano de domínio, respeitando a idempotência própria de cada entrada.
- **Ambiguidade por botões/lista**: `mealItemSelectionCallback.ts` generaliza o padrão de seleção ambígua da exclusão para ajuste de gramas, correção de quantidade e substituição.
- **Encadeamento completo e ordenado**: mensagens com ação clara e ações ambíguas não escrevem antes da última escolha.
- **Caminhos equivalentes**: `recordAdjustmentIntent.ts`, `gramsAdjustmentIntent.ts` e `gramsIncrementIntent.ts`, inclusive no simulador, delegam aos mesmos handlers canônicos.
- **Operações multirrefeição**: `mealBatchMutation.ts` aplica compensação em ordem inversa se qualquer atualização falhar.
- **Entrega lógica única**: `logicalReplyDelivery.ts` compõe texto, CTA opaco e imagem auxiliar em uma única `WhatsAppLogicalReply`.
- **CTA após callbacks**: resultados interativos preservam `data.mealId`; quando a refeição ainda existe, a resposta final mantém a edição rápida.
- **Exclusão de alimento/refeição**: respostas usam o estado recarregado ou confirmação textual quando o recurso deixa de existir.
- **Alimento estimado pela IA**: itens `heuristic` e `hybrid` continuam exibindo calorias e macros estimados nos blocos centrais, sem aviso visual individual; itens de catálogo seguem sem marcador adicional.

### Gate destrutivo antes do fallback nutricional (issue #856)

A causa raiz não estava no reconhecimento do verbo. A regressão estava na composição dos entrypoints e na política das pendências. A ordem canônica passou a ser segurança/idempotência → callback interativo → pergunta iniciada por `/` → resposta curta compatível com exclusão pendente → novo comando destrutivo completo → demais pendências e intents → fallback nutricional.

Um novo comando destrutivo marca pendências incompatíveis como `superseded`; resposta inválida mantém a pendência ativa e nunca chama parser alimentar, LLM ou persistência nutricional. Alimentos/refeições usam cardinalidade 0/1/N e a mutação continua protegida por claim compare-and-set e revalidação do estado atual.

### Clarificação persistente do registro alimentar (issue #855)

`foodClarification.ts` corrige a perda do alimento original durante perguntas intermediárias. O tipo `food_registration_clarification` reutiliza `whatsappPendingOperations` e persiste contrato versionado com texto original, candidato normalizado, contagem, qualificadores, candidatos, classificação `open`/`closed`, tipo `quantity`/`confirmation`/`selection`, ações/opções ordenadas, instrução textual, vínculo ao inbound e único efeito de domínio permitido.

A resolução antecipada em `foodClarificationGate.ts` consulta apenas pendência já existente ou bloqueia comando isolado. A criação de uma nova clarificação ocorre em `executeWhatsappTextIntent`, depois dos parsers especializados e antes do parser alimentar genérico. Assim `1 café lor` mantém seu parser específico, enquanto `1 iogurte natural desnatado` sem porção segura pergunta somente peso/tamanho.

Contagem vira unidade somente para candidato exato com porção canônica estável. `100 g`, candidato aproximado e produto semelhante não são porção implícita. Erros simples como `natual` → `natural` alteram apenas o candidato normalizado; o texto original permanece auditável. Uma resposta incompatível reapresenta a mesma pergunta sem claim; comando completo incompatível marca a pendência como `superseded` e retorna ao roteador central.

Confirmação/seleção usam claim compare-and-set; quantidade exige número e unidade compatíveis. Falha após claim recria a pendência com o texto original. Sucesso usa `processMealInput`, serviços canônicos de refeição, consolidação, recarga do estado e formatter central. O schema estruturado também rejeita `foodName` igual a comando operacional isolado.

A especificação detalhada e o contrato consumível pela #858 estão em [whatsapp-food-registration-clarification.md](./whatsapp-food-registration-clarification.md); cenários executáveis foram adicionados à [matriz de regressão](../testing/whatsapp-response-contract-regression.md).

## Capacidades de IA da ingestão (#922)

A extensão normativa [whatsapp-ingestion-ai-capabilities.md](./whatsapp-ingestion-ai-capabilities.md) faz parte deste contrato canônico. `WHATSAPP_INTENT` só é executada depois dos comandos determinísticos, callbacks e operações pendentes. Em `NODE_ENV=production`, fallback para provider diferente permanece bloqueado fail-closed, mesmo com `AI_WHATSAPP_INTENT_CROSS_PROVIDER_FALLBACK_ENABLED=true`; a #927 não aprovou cross-provider, e uma liberação futura exige nova evidência, revisão de privacidade/LGPD e autorização operacional por capacidade. Fallback same-provider continua independente e limitado pela política da capacidade.

## Testes obrigatórios

- Testar texto, imagem e áudio mockados.
- Testar que texto, imagem e áudio inbound são marcados como lidos e recebem resposta inicial de processamento quando seguem para o fluxo nutricional normal.
- Testar que imagem persistida e áudio transcrito enriquecem a mesma mensagem inbound identificada pelo `message.id`, sem criar nova mensagem ou vínculo de domínio.
- Testar que a transcrição enriquece o contexto mesmo quando o upload da mídia falha, sem persistir data URL ou token temporário.
- Testar que uma reentrega do mesmo `message.id` de imagem não reenvia acknowledgement nem delega novamente ao fluxo nutricional.
- Testar que resposta final de refeição pode incluir link de edição rápida opaco quando o token é gerado com sucesso.
- Testar que falha na geração do link de edição rápida não impede registro nem resposta principal.
- Testar leitura e salvamento da tela `/quick-edit/:token` com token válido, inválido e expirado.
- Testar que texto como `250ml de água` registra consumo de água sem chamar inferência nutricional nem criar refeição.
- Testar que texto como `300mo água` é normalizado para `300 ml de água` antes da interpretação e registra hidratação corretamente.
- Testar que texto como `500 ml de água ontem` registra o consumo no dia anterior em `America/Sao_Paulo`.
- Testar que texto como `adicionar água ontem` pede a quantidade antes de executar qualquer ação.
- Testar que imagem com apenas água e volume válido registra hidratação e não cria refeição.
- Testar que imagem com água e alimentos registra hidratação separadamente e recalcula os totais.
- Testar falha após persistir água, falha de consolidação/refeição e falha de entrega primária: os efeitos parciais devem ser compensados, os vínculos removidos e o replay do mesmo `message.id` deve executar uma única nova tentativa sem duplicação.
- Testar que imagem com água sem volume válido pede o volume.
- Testar que múltiplos recipientes de água somam os volumes em um único registro.
- Testar que `água de coco`, `água tônica` e `água saborizada` permanecem como alimento.
- Testar que uma foto posterior de rótulo nutricional correlaciona uma única pendência, atualiza apenas o item correlacionado e não cria refeição duplicada, inclusive quando a visão falha antes do resolvedor.
- Testar conversão massa-volume somente com densidade confiável.
- Testar redução, incremento e correção curta de quantidade sem criar refeição nova.
- Testar adição de alimento/café a refeição existente cobrindo matriz de verbos, preposições, ordens, aliases e clarificação apenas do dado ausente; quando a refeição não existir, não deve haver mutação.
- Testar sugestões e relatórios sem fallback nutricional.
- Testar que caption de imagem com texto parecido com comando continua no fluxo multimodal normal.
- Testar respostas finais simplificadas, imagem inline, preferência da anotação e consolidação.
- Testar que nomes específicos informados pelo usuário são preservados quando a referência nutricional é genérica.
- Testar mídia inline, storage opcional, tokens e número oficial.
- Testar contratos de transporte, callback opaco, exclusão, autorização e lifecycle exatamente uma vez.
- Testar `1 iogurte natual desnatado` preservando original/normalizado e criando pergunta específica.
- Testar alimento contável com e sem porção canônica segura; referência `100 g` nunca vira unidade.
- Testar `170 g` resolvendo quantidade e `registrar` não consumindo essa pendência.
- Testar confirmação, seleção, cancelamento, expiração, reentrega, callback repetido e isolamento entre usuários.
- Testar comando destrutivo durante pendência alimentar, comando operacional isolado sem pendência e frase completa `registrar 100 g de arroz`.
- Testar saída estruturada com `foodName: Registrar` rejeitada antes da persistência.
- Testar substituições múltiplas em `LF`, `CRLF`, com linhas em branco e separadores legados, incluindo lote totalmente claro, lote com ambiguidade e lote com segmento incompleto sem qualquer mutação ou fallback.
- Testar a mesma mensagem multiline pelo handler canônico, pelo simulador e pelo webhook, verificando equivalência do plano de domínio e uma única resposta funcional.

## Invariantes finais da epic #779

- Toda resposta funcional passa pelo contrato lógico e pelo delivery central; acknowledgement é operacional, cancelável e nunca substitui a resposta funcional.
- Valores de meta são calculados no domínio. Formatters não recalculam a regra da #756, não multiplicam a meta atual por dias e não transformam ausência em zero.
- Datas e períodos usam o timezone do perfil, com `America/Sao_Paulo` somente como fallback.
- Ambiguidades de ações estruturadas usam pendência persistente, callback opaco e revalidação do banco antes da mutação.
- Onboarding composto retoma apenas mensagens físicas ainda não entregues após falha parcial.
- Erros de mídia, conta não vinculada e indisponibilidade são sanitizados e não expõem provider, payload, telefone completo ou identificadores internos.
- O gate arquitetural impede novos payloads, envios e builders paralelos fora dos módulos autorizados.

## Timezone da operação

A entrada canônica cria um escopo temporal request-scoped. Após identificar o usuário e confirmar que a mensagem não é uma reentrega já processada, o sistema resolve o timezone efetivo uma vez e o propaga por todo o pipeline. O timestamp recebido permanece absoluto; data lógica, rótulo de refeição, água, peso, relatórios, perguntas com `/` e agrupamentos usam o timezone resolvido.

Falha técnica ao consultar o perfil interrompe a mensagem com erro recuperável e não aciona o fallback nutricional. A ordem de idempotência e os vínculos de domínio permanecem inalterados.

## Auditoria incremental da issue #1090 — Fase 0: baseline e mapa real

A Fase 0 da issue #1090 foi caracterizada contra a `develop` no SHA `34b210e8ed8a4f9169bc2cb11c1db5cecf367b5c`. Este registro é parte do contrato de ingestão e não substitui esta especificação por um documento paralelo. O objetivo desta fase é reconciliar o entrypoint descrito historicamente com a composição que realmente recebe o POST de produção, sem alterar ainda as responsabilidades funcionais antes dos golden flows.

### Entry point e composição efetiva

O entrypoint HTTP produtivo é `POST /api/whatsapp/webhook`, registrado em `server/_core/index.ts`. A cadeia observada na baseline é:

```text
server/_core/index.ts
  -> handleWhatsAppPersistentContextWebhook
     -> gateSuspendedWhatsAppWrites
     -> withStoragePersistenceCorrelations
     -> handleWhatsAppWebhookWithImageIdempotency
        -> claim persistente / onboarding / billing / água por imagem
        -> resolveGoalProgressContext
        -> handleWhatsAppWebhookWithTextIntent
           -> precedência de callbacks, pendências, comandos e intents
           -> prepareWhatsappCountableFoodRegistration (quando aplicável)
           -> handleWhatsAppWebhookWithAnnotatedImages
              -> processamento de imagem anotada e fallback visual
              -> handleWhatsAppWebhook (compatibilidade)
                 -> runWithQuestionLatencyContext
                 -> runWithImageAnnotationTelemetryContext
                 -> handleWhatsAppWebhookImplementation
                    -> prepareMessageInput / processMealInput
                    -> criação e confirmação da refeição
                    -> consolidação, lifecycle e resposta pelo transporte central
```

`server/whatsappWebhook.ts::handleWhatsAppWebhook` continua sendo uma exportação pública de compatibilidade e o ponto do fallback nutricional final. Entretanto, ele não é o primeiro handler chamado pela rota Express. A documentação anterior que o chamava isoladamente de “orquestrador HTTP do canal” estava incompleta; a responsabilidade de lifecycle, gate comercial, correlação de mídia e claim persistente pertence ao caminho anterior. A exportação deve ser preservada enquanto consumidores de teste e wrappers históricos existirem. A decisão de mover ou consolidar essa fachada fica deferida até a caracterização dos fluxos públicos.

| Etapa | Fonte canônica na baseline | Responsabilidade observada | Efeitos/boundaries | Estado da Fase 0 |
| --- | --- | --- | --- | --- |
| HTTP e verificação | `server/_core/index.ts`, `server/whatsappWebhook.ts` | Parser, rate limit, verificação do token e dispatch assíncrono | Meta/Express; nenhum dado nutricional | `keep`; contrato público preservado |
| Contexto persistente | `server/whatsappPersistentContextWebhook.ts` | Gate de escrita suspensa, escopo de lifecycle/timezone e correlação de mídia | Banco/contexto e storage | `keep`; owner real documentado |
| Idempotência externa | `server/whatsappImageIdempotencyWebhook.ts` | Claim persistente, onboarding, billing, hidratação de imagem e remoção de mensagens já tratadas | Banco, resposta WhatsApp | `keep`; regras de precedência devem ser caracterizadas |
| Intenção textual | `server/whatsappIntentWebhook.ts` | Pendências, callbacks, comandos, água/peso, adições e gate contável | Banco, `WHATSAPP_INTENT`, domínio nutricional | `defer` consolidação; manter precedência até golden flows |
| Medida contável | `server/countableFoodQuantity.ts` e `server/modules/whatsapp/countableFoodRegistrationGate.ts` | Parse, resolução de porção, pesquisa comercial, clarificação e passthrough | `countableFoodQuantity::prepareCountableFoodRegistrationResolved` é o owner provisório da decisão; o gate apenas orquestra/transporte | `defer` consolidação de implementação, sem owner concorrente |
| Imagem anotada | `server/whatsappAnnotatedImageWebhook.ts` e implementação | Mídia inline, análise visual, geração opcional e resposta auxiliar | Meta, storage, `MEAL_VISION`/`IMAGE_ANNOTATION` | `keep` até provar convergência |
| Inferência final | `server/whatsappWebhookImplementation.ts` | Montagem do resultado, persistência, consolidação e resposta | `processMealInput`, banco, transporte WhatsApp | `keep` como implementação atual; avaliar extração depois |
| Transporte | `server/modules/whatsapp/logicalReplyDelivery.ts` e contrato central | Serialização e envio da resposta lógica | WhatsApp Cloud API | `keep`; fora do escopo funcional da Fase 0 |

### Boundaries e invariantes preservados

As fronteiras externas da baseline são: payload/Meta e Cloud API do WhatsApp; banco e repositórios de lifecycle, pendências, catálogo e refeições; storage de mídia; capacidades `MEAL_TEXT`, `MEAL_VISION`, `WHATSAPP_INTENT`, `TRANSCRIPTION`, `NUTRITION_SEARCH` e `IMAGE_ANNOTATION`; além do relógio/timezone efetivo do usuário. O domínio não deve receber segredo, telefone completo em telemetria, payload cru, URL assinada, foto, áudio ou objeto bruto de SDK.

O domínio não recebe segredos, telefone completo em telemetria, payload cru, URL assinada indevida ou objeto bruto de SDK. Referências de mídia são exceção contratual controlada: `webhookMediaPipeline.ts`/`whatsappAnnotatedImageWebhookImplementation.ts` podem fornecer `imageUrl`/`audioUrl` de storage quando disponíveis e data URLs inline efêmeras para `processMealInput`/transcrição; essas referências não são evidência para logs e não substituem a mídia persistida original.

A Fase 0 não altera fail-closed para identidade comercial, source grounding, privacidade, atomicidade, idempotência ou transporte. A regra operacional de no máximo uma pesquisa nutricional específica por item continua canônica em `docs/RELIABILITY.md`; os testes existentes de #1072 registram uma chamada de `NUTRITION_SEARCH` no caso de catálogo vazio e rejeitam reprocessamento do produto já resolvido.

### Golden-flow baseline e lacunas para a Fase 1

A caracterização executada na baseline foi feita com doubles somente nos boundaries externos e cobriu o entrypoint público persistente para texto, imagem, água, clarificação, falha de envio e reentrega, além da regressão contável Panco e da pesquisa específica única. Os testes são `server/whatsappResponseBaseline.characterization.test.ts`, `server/whatsappWebhook.smoke.test.ts`, `server/countableFoodQuantity.issue1072.searchContext.test.ts` e `server/modules/whatsapp/countableFoodRegistrationGate.issue1072.test.ts`; o resultado foi 4 arquivos e 22 testes aprovados.

A matriz completa da issue 1090 permanece uma dependência explícita da Fase 1. Ela deverá atravessar a cadeia acima e registrar, para cada cenário, resultado, identidade, quantidade, gramas, proveniência, `processMealInput`, `NUTRITION_SEARCH`, round-trips estrutura-texto-estrutura, persistências intermediárias, idempotência e ausência de persistência parcial:

| Cenário obrigatório | Cobertura baseline | Próxima ação |
| --- | --- | --- |
| Panco Premium com medida contável | Coberto em helpers/gate e smoke de passthrough | Repetir no POST persistente com pesquisa instrumentada |
| Marca comercial não-Panco, como Wickbold | Não discriminado no entrypoint público | Adicionar golden flow parametrizado |
| Comercial não-pão contável | Não discriminado | Adicionar golden flow |
| Genérico com porção canônica | Parcial em testes de domínio | Atravessar o entrypoint público |
| Massa explícita | Parcial; não deve ganhar provenance contável | Adicionar assert de preservação |
| Variante divergente | Cobertura de compatibilidade existe fora do entrypoint | Atravessar clarificação pública |
| Grounding insuficiente | Cobertura de busca/engine existe | Atravessar fail-closed e ausência de mutação |
| `NUTRITION_SEARCH` indisponível | Cobertura de capacidade existe | Atravessar clarificação pública |
| Cache vazio/incompatível | Cobertura de search/gate existe | Registrar contadores no fluxo público |
| Refeição multi-item | Cobertura de #1072 existe | Parametrizar genérico, comercial e medidas |
| Clarificação e retomada | Cobertura de pendência existe | Provar irmãos preservados e decisões monotônicas |
| Áudio/transcrição e imagem | Smoke público existente | Verificar convergência para o mesmo contrato |

### Decisão de leitura documental

A rota de leitura para ingestão começa agora por este documento e por `ARCHITECTURE.md`, que descrevem a composição real. `server/whatsappWebhook.ts` permanece referência para a API pública compatível e para o último fallback, mas não deve voltar a ser descrito como único dono do lifecycle. Alterações futuras de ownership devem atualizar esta seção, os testes do entrypoint público e o contrato de produto somente se o comportamento observável mudar.
A existência da cobertura parcial não é autorização para remover testes atuais nem para declarar a matriz final verde. As lacunas acima são dependências de #1094 e devem falhar de forma discriminante quando identidade, quantidade, gramas ou proveniência forem degradadas.

### Mapa rastreável de símbolos e efeitos

A tabela abaixo é o nível mínimo de rastreabilidade para iniciar a Fase 1. “Owner” significa o módulo que pode decidir ou alterar o fato; wrappers podem transportar o fato, mas não reinterpretá-lo.

| Símbolo | Entrada/saída | Efeito e boundary | Owner canônico provisório | Disposição |
| --- | --- | --- | --- | --- |
| `server/_core/index.ts::observeWhatsAppIngress` | `Request` HTTP | Gera `ingressId` técnico e registra apenas metadados sanitizados antes do handler | Runtime HTTP | `keep` |
| `server/_core/index.ts::POST /api/whatsapp/webhook` | payload Meta | Rate limit, parser JSON/urlencoded e dispatch para o contexto persistente; erro assíncrono responde retryável | Runtime HTTP | `keep` |
| `whatsappPersistentContextWebhook::handleWhatsAppPersistentContextWebhook` | payload Meta | `gateSuspendedWhatsAppWrites`, escopos de lifecycle/timezone, correlação de mídia e delegação | Lifecycle/contexto persistente | `keep` |
| `buildMediaCorrelations` + `enrichInboundMessage` | `message.id` + mídia | Enriquecem a mesma mensagem inbound com referência opaca de storage e MIME; não criam segundo turno | `messageLifecycle` | `keep` |
| `whatsappImageIdempotencyWebhook::claimIndexedMessage` | mensagem indexada | Claim persistente, estados duplicate/inflight/unavailable e bloqueio de reprocessamento | `messageLifecycle`/processing-claim repository | `keep` |
| `handleWaterImageMessage` e `handleBillingAccessPending` | imagem/pagamento | Encerram casos de precedência sem inferência nutricional; podem criar hidratação ou resposta operacional | `whatsappImageIdempotencyWebhook` é owner da precedência de canal; serviços de água/billing são auxiliares de domínio | `keep`; testar precedência em #1094 |
| `resolveGoalProgressContext` | telefone/usuário | Carrega exercício/meta de contexto com falha degradável, sem decidir identidade nutricional | `goalProgressService` é owner do contexto; o wrapper apenas propaga | `keep` |
| `whatsappIntentWebhook::handleWhatsAppWebhookWithTextIntent` | texto/callback | Resolve callbacks, pendências, comandos e intents antes do fallback alimentar; pode filtrar/clonar payload | `messageRouter`/handlers de intent | `keep`; consolidação `defer` |
| `prepareWhatsappCountableFoodRegistration` | texto segmentado | Orquestra a decisão contável, clarificação e passthrough; pode persistir pendência | `countableFoodQuantity::prepareCountableFoodRegistrationResolved` decide; o gate é adaptador de canal | `defer` |
| `countableFoodQuantity::parseCountableFoodQuantitySegment` | segmento | Extrai quantidade/unidade e conserva `segment` original | `mealTextParsing` é owner do parsing; vocabulary é auxiliar | `consolidate` em #1095 |
| `resolveStructuredCommercialIdentity` / `recoverCanonicalCommercialIdentity` | request contável | O owner resolve marca/variante somente a partir dos fatos estruturados; o segundo símbolo permanece apenas como adaptador de compatibilidade externa e não chama `processMealInput` | `commercialFoodIdentityPreflight::resolveStructuredCommercialIdentity` é owner; `recoverCanonicalCommercialIdentity` é bridge histórico sem consumidor produtivo interno | `keep` para compatibilidade externa; remover após varredura externa confirmar zero consumidores |
| `resolveCommercialFoodIdentity`/`findCatalogFoodSemantic` | candidato comercial | Catálogo/cache/pesquisa específica com grounding, identidade e medida compatíveis | `nutritionEngine::resolveCommercialFoodIdentity` é owner; `catalogSemanticSearch` é boundary auxiliar | `keep` até #1095 |
| `resolveHouseholdMeasure` | alimento + count/unit | Decide gramas e `measureResolution` com origem, evidência e verificação | `householdMeasureResolution::resolveHouseholdMeasure` é owner | `keep` |
| `materializeResolvedCommercialMeal` | `CountableFoodResolvedMeasure` | Adapta `CatalogFood` já validado a `MealProcessingResult`/`semanticContract`, sem chamar `processMealInput`; não decide identidade, medida ou origem | `resolvedCommercialMealMaterialization` é owner de domínio; `countableFoodRegistrationGate` apenas transporta a decisão estruturada | `keep` |
| `handleWhatsAppWebhookWithAnnotatedImages` | imagem/caption | Faz download, mídia inline, análise visual, resolve continuação de rótulo e hidratação, compensa efeitos parciais em falha e gera imagem anotada opcional | Wrapper de mídia + `nutritionLabelCandidateService` + `waterItemClassification` + lifecycle | `keep`; convergência `defer` |
| `whatsappWebhookImplementation::processMealInput` | texto/transcrição/URL inline | Resolve identidade/nutrição multimodal; cria o contrato semântico final | `nutritionEngine` | `keep` |
| `createPendingMealInference` | `MealProcessingResult` | Cria rascunho/inferência pendente e mídia vinculada | `db`/meal persistence | `keep` |
| `confirmPendingMeal` | draft + itens | Confirma/persiste refeição e itens; deve ocorrer somente após todas as clarificações | `db`/meal persistence | `keep` |
| `consolidateWhatsAppMealAfterSave` | refeição salva | Recarrega/consolida refeição lógica por usuário/dia/origem/rótulo | `mealConsolidationService` | `keep` |
| `sendWhatsAppLogicalDomainReply` + `markMessageProcessed` | resposta/lifecycle | Entrega transporte central e marca inbound após resposta funcional | `logicalReplyDelivery` + lifecycle | `keep` |

O mapa identifica também uma duplicação de escopo: `whatsappPersistentContextWebhook` e `whatsappWebhook` aplicam `runWithQuestionLatencyContext` em níveis diferentes, enquanto `runWithImageAnnotationTelemetryContext` aparece na fachada e o caminho de imagem possui wrapper próprio. A caracterização da #1094 e a revalidação da #1096 confirmaram que os escopos são aninhados deliberadamente: cada helper é no-op quando já existe um contexto ativo, e a fachada continua protegendo consumidores diretos históricos. Nenhum contexto foi removido nesta fase. A matriz de reachability, owners, substitutos e condições de aposentadoria está em `docs/testing/issue-1096-bridge-reachability.md`.


## Validação final da issue #1097

A matriz final é reexecutada pelo `POST /api/whatsapp/webhook` através de `pnpm issue-1097:validate`, preservando a composição de lifecycle, claims, precedência, identidade comercial, medida e fallback descrita neste documento. A validação compara `processMealInput`, pesquisas `NUTRITION_SEARCH`, contratos semânticos, round-trips, persistências, pendências e links de domínio com a baseline registrada, exigindo que variante, medida ou source grounding incompatíveis permaneçam em clarificação sem persistência parcial.

O smoke pós-deploy usa `pnpm smoke:issue-1097:post-deploy` com Panco e uma marca comercial não-Panco e repete cada `message.id`. O cabeçalho `x-runtime-commit` é a correlação sanitizada do candidato publicado; sem correspondência com o SHA esperado, o smoke falha em vez de aceitar uma revisão diferente. O corpo e os logs do procedimento não carregam telefone, texto alimentar, query, URL, prompt, resposta de provider ou erro bruto.

### Re-baseline das métricas do golden flow (01/10/2026)

A baseline de métricas foi atualizada de `521b6451` (merge da #1150) para `1db5d6b0` (merge da #1269), com `roundTrips` de 29 para 28. A mudança é causal e isolada: o cenário `03-commercial-non-bread` passou de 3 para 2 round-trips mantendo o resultado `registered`, e nenhuma outra métrica ou cenário mudou. Evidência medida pela caracterização da #1094 nos commits `0c2b8a51` (29, com `03` em 3), `1db5d6b0` (28, com `03` em 2) e `b7a95e40` (28); a #1271 não altera nenhuma métrica do golden flow. As constantes correspondentes vivem em `scripts/issue-1097-final-validation.ts` (`BASELINE_SHA` e `baselineTotals.roundTrips`) e em `server/whatsappWebhook.issue1094.characterization.test.ts` (`METRICS_BASELINE_DEVELOP_SHA`); os demais invariantes — zero falhas de round-trip textual e semântico, zero violações de monotonicidade e de ordem de resposta, no máximo 1 outbound por item e cobertura Panco/não-Panco — permanecem inalterados e são reafirmados a cada execução.

### Admissão textual material V2 — preparação inativa (#1308)

O adaptador interno `materialAcquisitionWhatsApp.ts` não é registrado no
webhook ativo. Recebe bytes exatos e assinatura HMAC SHA-256 de uma fonte
sintética explícita; verifica a assinatura antes do decode UTF-8 e da leitura
de identidade e exige o canal esperado no envelope. Não usa o token GET como
prova de POST, assinatura de callback, configuração de produção nem credencial
real. A extração da hierarquia e a política de variantes telefônicas existentes
residem nos módulos puros `webhookEnvelope.ts` e `phoneIdentity.ts`; as
fachadas anteriores reexportam as mesmas funções. A separação evita importar
o motor nutricional legado pela preparação V2, sem mudar a composição da
rota nem a normalização.
A fronteira produtiva de entrega dos bytes autenticados e de vínculo
persistido com a conexão ainda precisa ser ligada sob autorização própria.
O entrypoint legado `whatsappWebhookImplementation.ts` chama
`beginInboundMessage` com `whatsappConnectionId: null`; o serviço
`messageLifecycle.ts` repassa esse argumento ao repositório de conversas.
Assim, nenhuma FK ausente é reconstituída a partir do telefone ou do histórico.
A composição inativa `withInactiveVerifiedWhatsAppText` agora permite criar uma
conversa e mensagem com a conexão unívoca comprovada pelo mesmo envelope
assinado, mediante o lifecycle e repositório existentes. Um grant interno
efêmero e de uso único é consumido pelo writer transacional, vinculado ao
readback do mesmo dono/conexão/conversa/mensagem e ao claim persistente
nativo; entrada estrutural sem grant não escreve. A consulta de identificador
externo precede criação; duplicata de outro escopo é recusada sem ler o texto,
assim como vínculo perdido, alteração observada e turno processado. O
repositório não reatribui uma conversa anterior de FK nula.

A política de privacidade vigente continua obrigatória: rawTextStored=false,
text/transcript nulos e persistência da projeção sanitizada oficial, sem hash
durável do conteúdo. O recorte aceita apenas projeção byte-idêntica ao texto
assinado e ainda retido no grant antes de escrever e no readback; isso não é
garantia de ausência de dados pessoais. Redação, alteração de projeção, versão
ou retenção incompatível interrompe o fluxo. O texto permanece efêmero; uma
nova entrega assinada pode conferir a linha idempotente, mas não recupera
originais de uma entrega anterior. Contexto anterior desta faixa é identificado
como projeção sanitizada, não fonte bruta/prova material.

A execução canônica permanece dentro da propriedade persistente nativa; perda
observada é fatal antes de nova consulta, extração ou resolução, inclusive
quando o leitor de contexto traduz erro em indisponibilidade. O dry-run libera
o próprio claim, não marca processado nem produz refeição, resposta ou vínculo
de domínio. A propriedade evita execução concorrente enquanto o lease válido
está ativo, não prova execução exatamente uma vez após liberação nem revogação
atômica diante de ação externa já iniciada. O teste TiDB sintético pertence ao
gate existente de restart ownership; nenhum teste local usa banco produtivo.
A rota padrão, a FK nula legada, flags e autoridade produtiva de mídia continuam
inalteradas. Não é backfill, homologação operacional nem aceite A3/H01/H06.

No recorte exclusivamente sintético de POST, o mesmo grant admite uma nova
mensagem de áudio quando o descritor canônico assinado vincula o identificador,
o MIME `audio/ogg; codecs=opus` e o SHA-256 em Base64 canônico (32 bytes com
padding) aos bytes locais de teste. A forma vem da
[referência oficial Meta de áudio](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/audio).
Ausência, formato alternativo, divergência de bytes/identificador/MIME,
ambiguidade ou vínculo inválido são recusados; a URL não é consultada.
O writer nativo registra apenas uma nova linha metadata-only com MIME e
retenção da política de referência de mídia (sem conteúdo, transcrição,
descritor, digest ou chave de armazenamento). Duplicatas e reinício não
recuperam mídia: sem prova durável do descritor, são recusados antes de novo
claim. Os bytes ficam no grant efêmero e no transporte sintético. A aquisição
R5 reutiliza o codec e executor TRANSCRIPTION nativos, com a propriedade
persistente revalidada antes e depois de awaits relevantes, e só segue para
MEAL_TEXT/C2 com transcrição útil. O teste não mede reconhecimento acústico,
não altera hooks/rotas produtivos, não chama provedor nem grava domínio.
O resultado não prova continuidade, H01–H06 integrais ou aceite A3.

O mesmo POST/grant/claim inativo admite também uma imagem nova JPEG ou PNG
com identificador, MIME e SHA-256 Base64 canônico no descritor assinado,
conforme [referência Meta de imagem](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/reference/messages/image).
A legenda opcional vem exclusivamente da mesma mensagem assinada, sem
normalização textual ou reconstrução do histórico. O registro é somente
metadata-only do tipo imagem; nem a legenda, nem bytes, digest, identificador
de mídia ou chave de armazenamento são persistidos. Reentrega e reinício não
recuperam a fonte. O codec estático existente valida/decode a imagem e
rejeita formato não comprovado, incluindo animação; a execução sintética
MEAL_VISION conserva a imagem e a legenda como fontes separadas no R5, retém
a quantidade sem prova e a colher não delimitada antes da extração. O
transporte não prova acurácia de OCR/visão, consumo, continuidade, nem
homologação de H01/H03 ou A3. Nenhum download, provider real, efeito de
refeição, resposta, rota padrão ou flag é introduzido.

A faixa de admissão somente leitura anterior usa conexões existentes: a política de variantes
serve apenas para descobrir conflitos de identidade, não para substituir o
telefone literal. Exige uma única conexão ativa exata e a FK de conexão da conversa não nula
e idêntica a ela (vínculo perdido não é substituído pelo telefone). O turno deriva de uma
linha inbound existente com dono, conversa, telefone, identificador externo,
chave idempotente, instante fornecido, texto bruto retido e correspondência
exata ao texto decodificado assinado. Não há normalização para produzir
autoridade. Falta de metadados, origem conflitante, retenção vencida ou linha
já processada bloqueiam a aquisição. O digest canônico R5 é calculado **após**
essa conferência; não autentica sozinho a origem ou constitui recibo durável.

O contexto de mensagem anterior consulta somente o dono e a conversa do
turno atual, com limite e cortes pelo evento anterior à mensagem atual e pelo
início persistido da conversa, respeitando a validade temporal do vínculo e
separando o relógio de evento do relógio de persistência, retenção vigente; nessa faixa exige texto bruto, enquanto a faixa de claim
verificado usa a projeção sanitizada identificada; conteúdo anterior continua orientação, não prova material do
turno atual. A porta preparada é consumível uma única vez e não entrega contexto antes do
consumo pelo C2. No consumo da fonte, valida o instante de operação pinado,
relê a linha/conexão antes e depois da leitura anterior e exige igualdade
antes de expor contexto. O tempo monotônico transcorrido avança os cortes de
retenção; a instância de Date devolvida ao chamador não altera o relógio pinado.
Nova aquisição requer nova preparação. Leituras separadas
não provam snapshot atômico do banco ou revogação global; não mantêm transação
no executor e não substituem a autorização/claim produtivos futuros. A aquisição/capacidade MEAL_TEXT e C2 existentes são executados
com transporte sintético de dados, sem V1, efeitos de domínio ou provedor real. Áudio e imagem históricos não são admitidos nesta faixa somente leitura: o
repositório não fixa revisão imutável de transcrição, confiança e bytes de mídia. Nenhuma suposição sobre
autenticação do deploy ou proxy, efeitos operacionais, replay entre processos,
consumo de reserva ou aceite H01/H06 integral é feita.
