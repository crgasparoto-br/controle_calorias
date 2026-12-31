# Segurança

## Superfícies críticas

- Autenticação e sessão.
- Banco MySQL/TiDB e migrações.
- WhatsApp Business Cloud API.
- Storage de mídia.
- IA, transcrição e geração de imagem.
- Administração de tokens e segredos.
- Billing, webhooks de pagamento e exceções administrativas.

## Regras

- Segredos devem vir do ambiente ou de armazenamento criptografado; nunca commitar tokens.
- Mensagens de erro públicas não devem expor stack, SQL, token, URL assinada ou payload bruto.
- Webhooks devem validar token e tratar payload inválido com segurança. Webhooks de billing autenticam o corpo bruto, mas persistem somente evento e metadata normalizados; cartão, CVV, token e segredo do provider são proibidos.
- Histórico persistido do WhatsApp é entrada não confiável: consumidores LLM devem reinspecionar turnos inbound, excluir conteúdo bloqueado e delimitar conteúdo permitido; respostas outbound anteriores também devem ser delimitadas e ter marcadores forjados neutralizados, pois podem refletir conteúdo do usuário ou de fontes externas. Essa proteção é transitiva: o LLM resumidor recebe inbound e outbound delimitados, e todo resumo persistido é novamente delimitado antes de entrar nas instruções de outro consumidor.
- Rotas administrativas devem usar `adminProcedure`. Concessões e revogações comerciais derivam autoria da sessão e preservam histórico. Mutações de catálogo e cupom revalidam `users.role = admin` dentro da própria transação e mantêm a linha de autoridade bloqueada até o commit, evitando TOCTOU entre middleware e persistência.
- Catálogo e cupons seguem a mesma fronteira: criação, publicação, desativação e revisão recebem o ator somente de `ctx.user.id`, exigem motivo persistido e nunca aceitam `catalog_range_review_required` ou automação como substituto de uma ação administrativa.
- A futura revisão global de conhecimento alimentar do Food Intelligence V2 deve permanecer em fronteira administrativa autenticada, com autoria derivada da sessão, isolamento entre conhecimento pessoal e global e trilha de aprovação/rejeição/revogação. Enquanto papéis específicos estiverem `OPEN` no ADR, nenhuma rota nova pode relaxar a proteção administrativa existente.
- Capacidades de pagamento não são input do cliente. `billing.catalog` calcula no backend a interseção entre a política versionada e o provider registrado; erro de banco em consulta pública retorna mensagem genérica sem SQL, host ou detalhe de schema.
- Trial exige prova provider-neutral de cartão cadastrado vinculada ao pagador e ao provider (`BillingVerifiedPaymentInstrument`); número, CVV, token e identificador de registro não são persistidos pelo domínio de lifecycle, e a prova só pode ser construída por backend/adapter confiável.
- Em `read_only_access`, o gate do WhatsApp roda antes de correlação de mídia e do pipeline nutricional: texto, legenda, áudio e mídia não são persistidos como conteúdo bruto e nenhuma mutação nutricional é executada.
- Na web, `read_only_access` bloqueia mutations protegidas por padrão. As únicas exceções profissionais de escrita são uma allowlist exata para `professionalRecord.settings.updateIdentity`, `professionalRecord.settings.updatePreferences` e `professionalRecord.settings.setActive`; nesta última, somente a desativação (`active=false`) permanece disponível durante suspensão, enquanto reativação, ações clínicas, carteira, pacientes e demais recursos pagos continuam negados pelo guard de domínio.
- Logs devem ser úteis para operação, mas sanitizados para dados sensíveis.
- Rotas públicas de governança de uso, inclusive aliases em billing, passam pelo mesmo tradutor de erro; SQL, host, schema, payload, stack e mensagem interna nunca atravessam a fronteira tRPC.
- Telemetria de custo e uso aceita somente unidades, valores, enums e correlações opacas ou hasheadas. Chaves de storage, identificadores de mídia, conteúdo, telefone, prompt, transcrição e resposta de provider não podem compor o ledger.
- Ativação/revisão de meta profissional valida no backend perfil ativo, autorização aprovada, acompanhamento ativo, ator e paciente. A chave única por paciente protege também contra corrida entre profissionais.
- Retry de notificação de meta só pode ser executado pelo profissional autor e nunca retorna ou registra a justificativa privada.
- O resolvedor de configuração de IA por capacidade (`server/_core/ai/configResolver.ts`, #921/#960) nunca inclui valor de segredo, payload, prompt ou mídia em seus diagnósticos — apenas identificadores de capacidade/provider e a razão do estado (`ready`/`degraded`/`disabled`/`invalid`).
- Provider, modelo, timeout, tentativas e fallback de IA são selecionados apenas por `AI_<CAPABILITY>_*` e defaults versionados da capacidade. Seletores globais/modelos aposentados na #960 não devem ser reintroduzidos em runtime, configuração operacional ou documentação normativa.
- `OPENAI_API_KEY`, `GEMINI_API_KEY` e `OPENAI_BASE_URL` continuam válidos como credenciais/endpoint de adapters; não são seletores de capacidade e não devem ser removidos junto com aliases aposentados.
- `OPENAI_BASE_URL` não vazio é tratado automaticamente como endpoint `openai-compatible`; nenhuma operação é considerada disponível até ser listada em `AI_OPENAI_COMPATIBLE_OPERATIONS`.
- Fallback entre providers de uma mesma capacidade nunca envia dados ao segundo provider sem que `AI_<CAPABILITY>_CROSS_PROVIDER_FALLBACK_ENABLED=true` esteja explicitamente configurado para aquela capacidade. Em `NODE_ENV=production`, essa flag não libera o segundo envio: a #927 não aprovou cross-provider, que permanece bloqueado fail-closed até nova evidência, revisão de privacidade e autorização operacional específicas.
- O executor comum fornece `AbortSignal` a cada chamada. Depois de timeout, retry ou fallback só pode começar após a chamada anterior confirmar encerramento. Provider que ignora o cancelamento encerra a execução em modo fail-closed, sem segundo envio.
- Erros concretos de SDK/HTTP são classificados pela fronteira comum. Erros desconhecidos são não recuperáveis por padrão e não acionam fallback.
- Código mutável de uma PR não pode receber secrets permanentes do repositório para executar smoke ou benchmark de provider. Validação em PR usa testes herméticos, fake server, contract tests, replay sanitizado ou doubles. Uma coleta real deve ocorrer em contexto confiável que execute código já revisado.
- A conclusão pública do onboarding pelo WhatsApp não confirma se e-mail, telefone ou conta existem. Conflitos de conta usam resposta genérica e preservam o token somente enquanto ele continuar válido.
- Registro público nunca adiciona senha local nem adota identidade preexistente somente pelo conhecimento do e-mail. Conta existente exige login ou recuperação antes de receber novos vínculos.
- Vincular um lead do WhatsApp a uma conta existente exige sessão autenticada e o token opaco recebido no próprio canal. Claim do lead, verificação de conflito, associação da conta e vínculo do telefone devem ocorrer transacionalmente e não podem trocar um usuário já convertido.
- Somente um vínculo ativo pode possuir cada telefone normalizado. A migration preserva históricos desativados, mantém o registro ativo mais recente em duplicidades legadas e instala índice único sobre a chave virtual dos vínculos ativos.
- `completion_error_code` usa vocabulário fechado. Mensagens de exceção, e-mail, telefone, senha, token e detalhes de banco não podem ser persistidos nesse campo.
- Retornos após login aceitam somente caminhos internos da aplicação; URLs absolutas, protocol-relative ou normalizadas para outro origin devem ser rejeitadas.

**Food Intelligence V2 — preparação R5 (#1298/#1308).** O inventário de fontes originais, associações e independências é uma entrada interna do adaptador confiável, separada da resposta do extrator. O contrato não autentica uma declaração do cliente/provedor como memória, fonte ou vínculo provado; a identidade do proprietário e o trace devem corresponder ao envelope autorizado. R5 e a decisão material inativa contêm conteúdo observado/ref de origem: mantê-los apenas no processamento experimental autorizado; não registrar nem persistir payload, OCR, região, texto, prompt, URLs, digests de conteúdo ou resposta em telemetria. Nenhum endpoint, chamada real de provider, retenção ou flag é habilitado por esta preparação.

O opt-in lexical R6 exige fonte textual única autorizada, proprietário/trace/revisão/relógio correspondentes e reexecução da LCL original no mesmo snapshot lexical; os vínculos de evidência não autenticam o chamador nem transformam `targetRef` de variante em identidade governada. C2 consulta somente o conhecimento local; discrepância, hipótese, fonte/entrada inválida ou resultado não integral não autorizam proposta. O modo interno R6 de aquisição é aceito apenas com o grant Web único de texto ou áudio inline, escopo/proprietário/turno originais ainda válidos, fonte exata e transporte sintético sem callback externo; no áudio a transcrição deve ser derivada no próprio fluxo com bytes/digests vinculados. Rejeita transcrição fornecida pelo chamador, imagem, fontes mistas, WhatsApp, origem não marcada, replay ou política diferente. A qualificação não comprova reconhecimento acústico. R2–R5 e consumidores padrão permanecem inalterados. Nenhum novo endpoint, persistência, log de texto/IDs, provider real ou ativação.

O descritor de esclarecimento escrito já produzido e validado pelo R4 permanece somente no resultado interno inativo, com o ID e escopo afetados; não autoriza atribuição, lookup, envio, gravação ou reuso como memória. Não serializar esse descritor em respostas produtivas ou telemetria.
- A aquisição R5 inativa aceita exclusivamente transporte sintético local de dados (sem callback externo, SDK padrão ou credencial fornecida pelo chamador), usa a configuração/executor de capacidade existente e recusa execução quando o gate de uso está ativo ou o escopo é arbitrário; não altera o gate nem persiste telemetria do experimento. A exceção estritamente inativa permite escopo nativo Web somente para o leitor de origem textual, áudio inline, imagem inline ou conjunto de legenda/imagem ou texto/áudio/imagem emitido pela procedure protegida autenticada, limitado ao transporte sintético de dados, com gate nulo e proprietário/escopo exatos por todo o processamento. Não limpa o escopo nem permite credencial de provider, callback externo ou execução produtiva. Exige leitor confiável independente do pedido com admissão registrada do turno, proprietário, conversa, fontes/bytes e digest conferido antes de consulta, extração ou decisão; isso não demonstra que um canal produtivo já fornece tal admissão. Contexto anterior exige leitura vinculada à conversa/turno, nunca histórico efêmero apenas por proprietário; conteúdo de contexto expirado, indisponível ou de outra conta não segue para aquisição. O retorno de OCR/visão é observação não verificada ancorada na mídia original, sem converter rótulo em consumo. Nenhum dado cru ou resposta de provider é gravado ou enviado a produtor externo nesta preparação/testes sintéticos.

## Checklist para mudanças

- [ ] A procedure correta foi usada (`protectedProcedure` ou `adminProcedure`)?
- [ ] Há validação Zod para input externo?
- [ ] Erros conhecidos são traduzidos para mensagens seguras?
- [ ] Fronteiras públicas evitam enumeração de conta, telefone ou tenant?
- [ ] Retornos de autenticação foram validados contra redirecionamento externo?
- [ ] Não há segredo em código, teste ou documentação?
- [ ] Tokens e telefones não aparecem completos em logs?
- [ ] Nenhum workflow de PR entrega credencial real a código alterável pelo próprio head?

### Fronteira dos consumidores #922

Refeição e intenção do WhatsApp recebem respostas por `_core/ai/domainTextResponse.ts`, que remove `raw` do SDK e `usage.raw`. O executor preserva a taxonomia fail-closed: autenticação, modelo inexistente, operação incompatível, bloqueio de segurança e configuração inválida não podem provocar reenvio ao mesmo provider nem a fallback.

### Fronteira dos consumidores #923

`QUESTION` (assistente de perguntas do WhatsApp) e `NUTRITION_SEARCH` (`findPackagedSnackByWebSearch`) também recebem respostas por `_core/ai/domainTextResponse.ts`, com a mesma remoção de `raw`/`usage.raw` e a mesma taxonomia fail-closed. Cada tentativa dessa fronteira executa exatamente uma chamada ao provider; recuperação, retry e fallback pertencem exclusivamente a `executeResolvedCapability`. Fonte ausente, URL-only ou evidência nutricional insuficiente degrada localmente sem probe oculto. `EMBEDDING` continua inelegível no Gemini por ausência do método `embeddings` no adapter, o que torna cross-provider fallback indisponível para essa capacidade independentemente de opt-in.

### Fronteira de transcrição #924

`TRANSCRIPTION` aceita somente áudio validado antes da rede. Data URL sem marcador `;base64`, base64 não canônico, MIME não permitido, payload vazio, arquivo acima de 16 MiB ou configuração inválida falham antes de instanciar o adapter. O domínio exige texto útil e recebe provider/modelo efetivos; `language`, `duration`, `segments` e `usage` são opcionais, e `raw` do SDK não atravessa `_core`.

Áudio, transcrição, prompt, base64 e URL de mídia não podem compor diagnóstico, telemetria ou resultado de benchmark. O callback duplicado do WhatsApp é descartado antes do download e da transcrição. Fallback de `TRANSCRIPTION` permanece desabilitado por padrão; a #927 não aprovou cross-provider, que continua bloqueado em produção até nova evidência, revisão LGPD e autorização operacional específicas.

### Fronteira de anotação de imagem #925/#960

`IMAGE_ANNOTATION` é independente de `MEAL_VISION`. O modo `local` é o default e compõe uma camada determinística sobre uma cópia auto-orientada da foto original, sem chamada externa. O modo `external` exige configuração executável específica da capacidade (`AI_IMAGE_ANNOTATION_*`) e representa um novo envio da foto ao provider de imagem. O helper de resumo visual `imageGeneration.ts` também resolve `IMAGE_ANNOTATION` para qualquer execução externa e mantém seu fallback PNG local quando a capacidade estiver indisponível ou falhar.
Para OpenAI nativa, somente modelos de imagem explicitamente aprovados pela matriz são aceitos. Em endpoint `openai-compatible`, além de `image_generation,image_edit` em `AI_OPENAI_COMPATIBLE_OPERATIONS`, o ID exato do modelo deve constar em `AI_OPENAI_COMPATIBLE_IMAGE_MODELS`; configuração incompatível falha antes da criação do adapter e do envio da foto.

A foto original e o derivado usam buffers e chaves de storage distintos. Falha local, externa, de upload ou de envio do derivado não remove o original, não altera a resposta textual e não bloqueia o registro da refeição. Um cartão-resumo sem a foto original é outro artefato e nunca pode ser apresentado como anotação.

Fallback externo permanece desabilitado por padrão. Provider diferente exige opt-in explícito por capacidade e continua bloqueado em produção; a #927 preservou o modo local e não autorizou novo compartilhamento. A degradação `external -> local` só ocorre com `AI_IMAGE_ANNOTATION_EXTERNAL_FAILURE_MODE=local`; ela não é fallback de provider e não cria novo compartilhamento externo.

Entradas base64 são validadas quanto a forma canônica e tamanho estimado antes da alocação do buffer decodificado. Logs e telemetria registram somente modo, degradação, origem normalizada, tentativas, tipo do artefato e código de falha sanitizado; foto, base64, URL assinada, prompt, conteúdo nutricional, resposta bruta, segredo e mensagem do SDK são proibidos.

### Smokes e benchmarks com providers externos

O workflow temporário da issue #922 foi aposentado depois da validação daquela entrega. Testes versionados não devem depender de workflows temporários já removidos.

O harness `scripts/issue-923-live-provider-smoke.ts` e o benchmark `scripts/issue-924-transcription-benchmark.ts` podem ser executados somente em contexto confiável. Restringir repositório, proprietário, branch ou SHA não torna seguro entregar um secret a código ainda controlado pela PR: o próprio head pode ler ou exfiltrar a credencial. Portanto, workflows de `pull_request` não devem executar esses harnesses com `OPENAI_API_KEY` ou `GEMINI_API_KEY`.

Para PRs, provar comportamento com testes herméticos, adapters determinísticos, fake server, replay sanitizado e controles de contagem de chamadas. Quando uma comparação real for necessária, executá-la localmente ou em infraestrutura protegida sobre código imutável e revisado, disponibilizando a chave somente no processo externo. O resultado deve ser sanitizado, vinculado ao SHA testado, hasheado e versionado antes de ser usado como evidência durável.

Os resultados de `751c3c7096748c16a1546b2ab8161e512ecf133a` e `7758bbdafc0b80f6b0ac37338eff4bd2005450e9` permanecem versionados apenas como histórico não canônico. O primeiro foi produzido por workflow de `pull_request` que disponibilizou `OPENAI_API_KEY` ao código mutável da PR; o segundo não possui atestação de execução confiável suficiente. Hash e sanitização comprovam integridade do arquivo, não a custódia do segredo nem a confiabilidade do executor. A execução canônica confiável está registrada no `evidence-manifest.json`, vinculada ao SHA testado, ao run, ao artifact e aos respectivos hashes; sua reutilização exige que runtime, harness e fixtures permaneçam inalterados.

### Telemetria técnica de IA (#926)

A fronteira `providerBoundary` deve remover `raw`, `usage.raw` e mensagens/causas nativas do SDK antes de entregar a resposta ao domínio ou à observabilidade. O evento persistido contém somente enums e números normalizados, identificadores de provider/modelo limitados e correlação técnica sanitizada.

- É proibido serializar exceção completa, request, headers, token, prompt, texto, transcrição, foto, base64, URL assinada, resposta completa ou reasoning textual.
- Chaves de correlação relacionadas a conteúdo, mídia, erro, segredo, autenticação, cookie, header, token ou URL são descartadas; objetos e arrays arbitrários não são aceitos.
- Cross-provider pode ser identificado por metadados de política, sem registrar o conteúdo reenviado.
- O sink usa `logInferenceEvent` e deve falhar isoladamente. Erro do sink não pode alterar retry, fallback ou retorno funcional.
- Testes de PR permanecem herméticos e sem credenciais. Nenhum workflow ou aprovação manual foi adicionado por #926.

A preparação inativa de admissão textual WhatsApp em
`materialAcquisitionWhatsApp.ts` exige HMAC SHA-256 dos bytes originais,
canal, conexão ativa unívoca e correspondência literal com turno inbound
retido, antes de enviar qualquer contexto à aquisição V2. A chave é fornecida
apenas ao ensaio sintético; a composição padrão da rota ativa permanece
inalterada, sem novo consumidor. Falta ou divergência de autoridade interrompe a cadeia, não usa
a V1. A leitura de turnos anteriores é limitada ao dono/conversa e ao corte
anterior, sem consulta global do dono ou gravação. A ligação futura da
autenticação/controle de replay produtivos e da autoridade de áudio/imagem
permanece pendente e não é substituída por hash ou fixture.


A composição inativa do lifecycle de origem verificada usa o mesmo grant
efêmero assinado no writer, readback e claim persistente nativo. Não permite
persistir origem fornecida como objeto estrutural sem grant. A política
oficial de anonimização permanece vigente (rawTextStored=false,
text/transcript nulos); apenas sua projeção byte-idêntica permite este ensaio
e não implica ausência comprovada de dados pessoais. Nenhum hash de conteúdo
é persistido e a perda do grant não permite reconstrução do original.
Contexto sanitizado do mesmo escopo é marcado como tal e não é prova
material. Perda observada de propriedade interrompe aquisição/consultas
subsequentes e nenhum dry-run marca processado ou grava efeitos de refeição
ou envio. A liberação do lease não garante unicidade permanente de execução.
Nenhuma credencial, integração produtiva, política de retenção ou flag mudou.

O POST existente pode ser composto exclusivamente no ensaio inativo com um
handler explícito e captura efêmera de uso único no `verify` do parser JSON
(limitado e sem descompressão). Captura ligada à identidade do request,
assinatura única, bytes sem reserialização; nenhum corpo bruto é registrado ou
persistido. O mesmo verificador HMAC seleciona uma única mensagem canônica do
canal configurado nos bytes assinados; múltiplos candidatos, ID ambíguo,
hierarquia ou autoridade incompatíveis não chegam ao repositório/extrator.
O handler padrão não usa a captura, não é um novo endpoint e não ativa Meta/V2.
A composição prova somente o recorte técnico H06, sem unicidade durável após
liberação de claim, continuidade de operação ou aceite A3.
No experimento de áudio do mesmo POST, o SHA-256 Base64 documentado pela Meta
vincula o descritor assinado aos bytes sintéticos locais, sem URL ou download.
O grant/claim nativo exige conexão, dono, turno e retenção; persiste apenas
uma linha nova com metadados mínimos e expiração de media_reference, sem áudio,
texto, transcrição, ID de mídia, digest ou chave de armazenamento. Reentrega
ou restart não pode reconstituir a prova efêmera, sendo recusado. A propriedade
é revalidada no executor e não autoriza provider real, telemetria ou efeitos.
O mesmo grant no ensaio de imagem JPEG/PNG exige descritor assinado e confronto
literal de SHA-256 Base64, MIME, ID e bytes sintéticos; eventual legenda é
admitida exclusivamente nos bytes assinados. Preserva apenas metadados de
imagem com a mesma política de retenção; legenda, bytes, digest e identificador
não são duráveis. Codec estático e fence são revalidados antes da extração,
sem provedor real, recuperação de mídia, armazenamento ou efeitos.

A preparação Web de texto, áudio, imagem inline ou conjuntos autorizados (#1308) reutiliza a própria procedure protegida
`nutrition.meals.processDraft` em composição isolada, sem registrar um endpoint
V2. O SDK mantém o mesmo codec de sessão e a consulta ao usuário atual; a
prova privada do contexto existe apenas após essa autenticação, não no bypass
de desenvolvimento ou em contexto criado pelo chamador. O handler inativo
revalida o mesmo cookie assinado, a prova do dono e a identidade do escopo
nativo antes de emitir uma origem efêmera de uso único. Referências de aquisição
são criadas no servidor para essa submissão isolada, não representam uma
conversa ou rascunho persistidos. A origem preserva a cadeia de texto decodificado ou mídia inline exata
(base64, MIME, nome opcional) e o digest da operação; não afirma autenticação
dos bytes HTTP por assinatura do corpo. O áudio só é preparado pelo decoder Base64 e a validação de
MIME/tamanho existentes (não validam fisicamente o contêiner/codec) e pela
capacidade TRANSCRIPTION no grant ativo e transporte sintético
único, sem callback externo, URL, credencial ou telemetria. A transcrição é
derivada e ligada à fonte admitida; uma sequência UTF-16 não representável em
UTF-8 é recusada antes de R4/R5, e a ausência de confiança não é preenchida.
A imagem isolada ou no mesmo conjunto exige o mesmo grant, base64 estrito, MIME e formato físico
compatíveis, limite de bytes/pixels, contêiner estático (inclusive sem chunks
de animação PNG) e normalização bem-sucedida. A cópia de análise derivada e
seu digest são separados do original; os dois permanecem efêmeros. Resultado
MEAL_VISION vazio não formula refeição, e evidência visual ancorada é retida
sem crédito nutricional. Somente transporte sintético de dados, sem upload,
chamada real ou armazenamento. A composição aceita somente legenda/imagem ou
texto/áudio/imagem no mesmo grant: o inventário admite as fontes conjuntamente
e conserva as respectivas âncoras; ausência ou falha de uma mídia encerra
com pendência explícita das origens, sem MEAL_VISION ou decisão. Contexto
anterior não é inferido por dono e nenhuma operação/continuação é inventada.
As demais combinações continuam recusadas; colher ambígua em legenda para
antes da extração de refeição. Não se prova reconhecimento visual nem H01–H06
integral. A composição interna é confiável, não uma garantia contra código
servidor arbitrário com acesso a credenciais ou à construção de procedures.
Leitor envolvido/substituído, escopo diferente, origem consumida ou propriedade
perdida são recusados; perda observada é terminal. Não guardar texto/digest
durável, upload, mídia, rascunho, refeição, telemetria experimental ou resposta
de provider real. O fluxo produtivo padrão de `processDraft` não é alterado;
não há ativação, homologação, H01–H06 integral ou aceite A3.
