# Guia de contribuição

Este projeto usa um gate de validação antes de merge para reduzir regressões em áreas sensíveis. A regra principal é: rode o menor conjunto suficiente para a mudança e use o gate completo quando a alteração tocar autenticação, segredos, banco, integrações ou fluxo nutricional.

## Gate mínimo por tipo de mudança

| Tipo de mudança | Validação obrigatória antes de pedir merge |
|---|---|
| Documentação comum, textos ou notas que não mudam contratos | `pnpm docs:check` quando a mudança afetar documentação gerada, links ou documentação operacional |
| Documentação operacional, `AGENTS.md`, este guia ou instruções usadas por agentes | `pnpm docs:check` e `pnpm agent:check` |
| Ajuste visual isolado no frontend, sem regra de negócio | `pnpm check` e `pnpm build`; execute testes relacionados quando houver lógica, estado ou componente testável |
| Backend, tRPC, serviços, schemas Zod ou regra de negócio | `pnpm check`, `pnpm test`, `pnpm architecture:check` e `pnpm build` |
| Schema, migrations, persistência ou contratos documentados | `pnpm check`, `pnpm test`, `pnpm docs:check`, `pnpm architecture:check`, `pnpm build` e validação de banco aplicável |
| Áreas sensíveis | `pnpm agent:check` e `pnpm build`, além de smoke/manual check específico da área afetada |

Áreas sensíveis incluem, no mínimo:

- autenticação e sessão;
- segredos e variáveis de ambiente;
- banco de dados, schema e migrations;
- WhatsApp e webhooks;
- OpenAI, IA e processamento de mensagens;
- Strava e integrações de saúde;
- cálculo nutricional, refeições e fluxo alimentar;
- billing ou assinaturas, quando existirem.

## Gate obrigatório de `main` e validação automática de `develop`

PRs contra `main` e `develop` devem aguardar o status check obrigatório `Agent-first gate`. Esse continua sendo o único nome que precisa permanecer configurado em branch protection ou ruleset. Internamente, o workflow usa a classificação determinística **CI local** para escolher o menor gate seguro para o diff.

Em PRs, a cadeia é:

1. `CI risk classification` lê somente a lista de arquivos alterados e classifica a mudança sem IA;
2. `Merge preview integration` valida compatibilidade TypeScript do merge preview quando há código, mas **não repete a suíte Vitest**;
3. `Agent-first gate` faz checkout explícito do `head_sha` da PR e executa o perfil efetivo;
4. o manifesto e o bundle de evidência continuam vinculados ao `head_sha` exato.

### Perfis de risco do CI

| Perfil | Quando | Gate da PR |
|---|---|---|
| **FAST** | mudança conhecida e localizada de baixo risco, como UI isolada ou documentação comum | `pnpm check` quando há código, testes explícitos/relacionados com `vitest related`, `pnpm build` quando há código e `pnpm docs:check` quando a documentação exigir |
| **STANDARD** | backend ou comportamento não sensível | `pnpm check`, suíte equivalente a `pnpm test` uma vez, `pnpm architecture:check`, `pnpm build` e docs quando aplicável |
| **CRITICAL** | workflow, auth, segurança, banco/migration, WhatsApp, IA, billing, nutrição/refeições, shared, lockfiles ou caminho desconhecido | gate completo atual no `head_sha`: suíte completa uma vez, arquitetura, docs, build, `pnpm agent:check` e banco quando disponível |

A classificação é fail-closed. Um perfil solicitado por configuração pode aumentar o rigor, mas nunca reduzir o risco observado. Caminhos desconhecidos viram `CRITICAL`. A variável opcional de repositório `CI_RISK_PROFILE` pode solicitar `auto`, `fast`, `standard` ou `critical`; `auto` é o comportamento padrão.

O ganho de performance do piloto vem da remoção da suíte duplicada no merge preview, do escopo reduzido no perfil `FAST` e da execução integral dos 24 shards Vitest em pares simultâneos no gate `STANDARD`/`CRITICAL`. Cada shard mantém um worker (`--maxWorkers=1`) e seu log individual é agregado em `/tmp/vitest.log`; qualquer resultado diferente de zero reprova o gate. A concorrência inicial de 2 shards deve ser revisada após medir duração, consumo de memória e flakiness em execuções comparáveis.

O executor `scripts/run-vitest-shards.mjs` agenda dinamicamente os 24 shards em uma fila de dois processos (um worker cada): quando um termina, outro começa sem aguardar o seu par. O required check executa `node --test scripts/run-vitest-shards.test.mjs` antes da suíte e publica no GitHub Actions Summary duração total, resultado e duração/RSS amostrado por shard, perfil e SHA. A amostra de RSS soma o processo raiz e descendentes observados por `ps` a cada 250 ms, **não** representa pico exato do cgroup; quando indisponível exibe `unknown`, nunca zero. Logs individuais são agregados em `/tmp/vitest.log` e enviados como diagnóstico em falha. A implementação permanece fail-closed: qualquer falha ou interrupção reprova o gate.

Para homologar ganhos, comparar no mínimo três runs equivalentes da versão antiga e três da nova, no mesmo perfil de risco e runners comparáveis; registrar medianas, variabilidade, falhas, OOM e picos de memória sem estimar resultados ausentes. Não aumentar a concorrência enquanto esses dados não forem analisados.

Push para `main` ou `develop` é sempre tratado como regressão completa (`CRITICAL`), independentemente do perfil que uma PR tenha recebido. Assim, FAST e STANDARD mantêm uma rede de regressão pós-merge.

A proteção preferencial para `develop` é bloquear push direto por branch protection ou ruleset e exigir PR com `Agent-first gate` verde. Como essa configuração depende de permissão administrativa no GitHub e não é versionada neste repositório, a decisão implementada aqui é adicionar `develop` ao gatilho `push.branches` do workflow. Assim, push direto para `develop` executa o workflow `Agent-first gate`, mantendo cobertura automática verificável mesmo quando a proteção administrativa ainda não estiver aplicada.

Push direto para `develop` deve continuar sendo exceção operacional. Quando acontecer, a execução do workflow deve ser acompanhada e qualquer falha precisa ser corrigida antes de novas integrações nessa base.

Para áreas sensíveis, a PR deve registrar:

- classificação CI local (ou sua evidência oficial equivalente nos termos abaixo) e status do check `Agent-first gate`;
- comandos relevantes executados pelo workflow ou localmente;
- se `pnpm db:check-integrity` foi executado ou pulado;
- validação alternativa ou risco residual quando `DATABASE_URL` não estiver disponível;
- status do preview/deploy Vercel, quando existir.

Vercel preview/deploy é evidência complementar. Ele não substitui o `Agent-first gate`. Os comandos obrigatórios são determinados pelo perfil CI local e pela tabela de gate mínimo acima; áreas sensíveis continuam exigindo o gate completo.

## O que cada comando cobre

| Comando | Quando usar | Observação |
|---|---|---|
| `pnpm check` | Mudanças em TypeScript, backend, frontend, scripts ou testes | Verifica tipos sem gerar build |
| `pnpm test` | Mudanças de comportamento, domínio, integrações, hooks ou componentes com lógica | Inclua testes novos quando o risco da mudança justificar; FAST pode executar apenas testes relacionados |
| `pnpm architecture:check` | Mudanças em camadas, módulos, imports ou organização de backend/frontend | Protege fronteiras arquiteturais do monólito |
| `pnpm docs:check` | Mudanças em schema, tRPC, documentação gerada/manualizada ou instruções operacionais | Confirma que docs geradas continuam sincronizadas |
| `pnpm build` | Mudanças que podem afetar empacotamento, frontend, backend de produção ou dependências | Deve passar antes de merge em PRs de produto com código |
| `pnpm agent:check` | Gate completo para áreas sensíveis e mudanças operacionais usadas por agentes | Combina TypeScript, testes, arquitetura, checks operacionais e documentação; no CI CRITICAL a suíte Vitest anterior é sinalizada por `CI_SHARDED_TESTS_COMPLETE=1` para não ser repetida |
| `pnpm exec tsx scripts/check-ci-gate-docs.ts` | Mudanças em workflow, guia de contribuição ou template de PR | Garante alinhamento entre documentação, template e workflow `Agent-first gate`; o CI executa no perfil CRITICAL |
| `pnpm db:check-integrity` | Mudanças de persistência ou dados quando houver `DATABASE_URL` disponível para validação | Se o ambiente não tiver banco configurado, registre isso na PR |

Não documente nem exija comando novo como obrigatório sem adicioná-lo ao `package.json` ou explicar qual comando existente é equivalente.

### Credenciais para testes reais de IA no GitHub Actions

Todo teste ou smoke versionado que faça chamadas reais a OpenAI ou Gemini deve usar os secrets de repositório já padronizados `OPENAI_API_KEY` e `GEMINI_API_KEY`. Não crie aliases específicos por issue ou workflow, como `AI_SMOKE_OPENAI_API_KEY` ou `AI_SMOKE_GEMINI_API_KEY`.

As credenciais devem ser referenciadas somente no `env` do passo que executa a chamada externa. Checkout, setup, instalação de dependências, variáveis no nível do job e artefatos não podem receber esses secrets. O workflow deve falhar de forma explícita quando a chave necessária estiver ausente. Em execução local, use os mesmos nomes de ambiente.

## Validação local, manual e CI

A validação local, quando executada, deve ser registrada na PR com os comandos e seus resultados. Se for inviável executá-la com segurança, registre a limitação e use somente evidência oficial que cumpra a regra de equivalência abaixo. Quando uma validação depender de serviço externo, credencial, banco ou webhook indisponível, registre a limitação e descreva o impacto. Falha por dependência externa não deve ser tratada como sucesso silencioso.

Além dos comandos automatizados, use smoke tests manuais quando a mudança tocar fluxos de usuário ou integrações externas. Exemplos: login/logout para autenticação, envio e recebimento de webhook para WhatsApp, OAuth/callback para Strava, inferência de refeição para OpenAI ou cálculo de metas/refeições para o fluxo nutricional.

O CI executa o workflow `Agent-first gate` em PRs, em push para `main` e em push para `develop`. Em PRs, `CI risk classification` determina `FAST`, `STANDARD` ou `CRITICAL`; `Merge preview integration` verifica compatibilidade do merge preview sem executar Vitest; e o required status `Agent-first gate` valida o `head_sha` exato com o conjunto correspondente ao risco. O manifesto registra `checkoutSha`, `headSha` e `riskProfile` e falha se o checkout divergir do head. O projeto também usa Vercel para preview/deploy check. A validação `pnpm db:check-integrity` permanece obrigatória para o caminho CRITICAL quando `DATABASE_URL` estiver disponível; quando o CI pular esse passo, a PR deve informar validação alternativa ou risco residual quando aplicável.

Em push para `develop/main`, a regressão completa permanece obrigatória. Portanto, reduzir o custo de uma PR FAST não elimina a verificação integral do branch integrado.

Se algum gate crítico deixar de existir no CI ou não cobrir um comando obrigatório, registre a lacuna na PR e abra uma issue separada para automatizar o check antes de tratar a automação como garantida.

## Antes de abrir PR, propor Ready ou aprovar

1. Confirme se a mudança toca alguma área sensível.
2. Confira a classificação CI local e rode localmente o gate correspondente à tabela acima em ambiente seguro e autorizado. Quando isso não for possível, mantenha a PR em rascunho até cumprir a regra de equivalência de CI abaixo.
3. Atualize documentação gerada/manualizada quando alterar schema, router, contratos ou comportamento operacional.
4. Registre na PR os comandos executados, checks de CI observados, smoke tests manuais e limitações.
5. Não faça merge com comando obrigatório falhando sem explicitar causa, impacto e plano de correção.

### Equivalência do gate do executor no CI oficial

Em caso de impedimento documentado à execução local segura, a prova equivalente
é o `Agent-first gate` oficial. Exija a mesma classificação (sem rebaixar o
risco), os mesmos comandos e controles obrigatórios do perfil, e o sucesso
explícito dos jobs/etapas aplicáveis. Verifique o workflow efetivo, emissor
esperado, evento, run, tentativa, jobs, HEAD exato e integração da prévia
corrente conforme o escopo de cada job. Registre essa origem e o resultado na
PR, sem descrever como local o que rodou no CI.

Etapa obrigatória pulada, evidência ausente ou de outra tupla não comprova o
gate. Etapas genuinamente inaplicáveis devem ser justificadas. No perfil
CRITICAL, manter a suíte completa, os checks de arquitetura, documentação,
build, `pnpm agent:check` e a validação de banco quando aplicável. Se o CI não
cobrir algum comando obrigatório, mantenha o bloqueio correspondente. Não
estenda acesso a dados reais ou credenciais para obter evidências.

A equivalência substitui apenas a execução duplicada na máquina do executor.
Não substitui auditoria técnica independente, proteção de branch, autorização
de Ready ou decisão do proprietário sobre merge. Só produz efeito depois de
publicada no ramo protegido; texto de PR ou candidato não tem efeito
retroativo nem autoriza aprovação própria.

## Independência do CI (#1317)

A classificação FAST/STANDARD/CRITICAL reside em `.ci/policy.json`, `.ci/risk-profile.mjs` e `scripts/ci-classifier.mjs`. É determinística, local e não consulta nem executa delivery-orchestrator, skills ou IA. `CI_RISK_PROFILE` aceita `auto|fast|standard|critical`; o nome legado `DELIVERY_V2_RISK_PROFILE` é aceito apenas como fallback temporário de configuração, sem reduzir o risco observado. Migre a variável do repositório para `CI_RISK_PROFILE` antes de remover o alias.

O nome do required status `Agent-first gate` permanece inalterado para preservar o ruleset atual. A renomeação do status, se desejada, exige atualização coordenada de branch protection sem janela sem proteção. O merge preview verifica compatibilidade de tipos; o gate final verifica o head exato e conserva 24 shards Vitest (2 simultâneos, 1 worker por shard), docs, arquitetura, build, validação TiDB e artefatos. O bundle de repositório é retido temporariamente até confirmação de consumidores e decisão de descontinuação. Os arquivos históricos `.delivery-v2/` não participam mais do CI e só devem ser removidos após conferência dos consumidores.

Para mudanças operacionais, preserve a execução de `node --test scripts/ci-classifier.test.mjs` e `pnpm exec tsx scripts/check-ci-gate-docs.ts`. Prefira executá-los localmente antes de enviar a mudança. Se inviável, a equivalência acima só vale quando o CI oficial comprovar explicitamente esses dois controles no SHA exato antes de Ready ou aprovação.

### Homologação do scheduler (#1322)

O scheduler encerra grupos com SIGTERM e escalona para SIGKILL após 2000 ms; se o filho continuar sem fechar, o gate falha explicitamente. Para comprovar performance, executar três full gates equivalentes com o scheduler anterior e três com o scheduler novo, na mesma classe de runner, dependências e perfil CRITICAL. Registrar SHA, run ID, duração, mediana, RSS amostrado, falhas e OOM. Runs de um único cenário não demonstram melhoria. A comparação 3x/3x permanece pendente até haver seis execuções mensuradas; não tratar esta documentação como evidência de ganho.
