# Guia para agentes

Este repositorio deve ser tratado como uma base de produto versionada para humanos e agentes. Antes de alterar codigo, leia os documentos de dominio correspondentes e mantenha documentacao, testes e checks sincronizados com a mudanca.

## Fluxo obrigatorio

1. Leia `docs/README.md` para identificar a documentacao canonica da area afetada.
2. Leia `docs/product-specs/product-experience-model.md` quando a mudanca envolver posicionamento, paciente, profissional, billing ou classificacao de backlog.
3. Leia `ARCHITECTURE.md` para entender camadas, fronteiras e convencoes.
4. Leia a especificacao de produto afetada em `docs/product-specs/`.
5. Leia o design tecnico afetado em `docs/design-docs/` quando a mudanca tocar backend, banco, IA, WhatsApp, privacidade ou persistencia.
6. Implemente a menor mudanca coerente com a arquitetura atual.
7. Atualize docs gerados/manualizadas em `docs/generated/` quando alterar schema, router ou contratos.
8. Siga o gate minimo por tipo de mudanca definido em `CONTRIBUTING.md`.
9. Comprove `pnpm agent:check` antes de propor Ready ou merge em area sensivel, documentacao operacional ou instrucoes usadas por agentes. Prefira a execucao local segura; use evidencias do CI oficial somente quando satisfizerem a regra de equivalencia em `CONTRIBUTING.md`.
10. Quando a mudanca depender de banco, migration ou dados, aplique o fluxo do projeto com `pnpm db:push` quando necessario e valide integridade com `pnpm db:check-integrity` quando houver `DATABASE_URL` disponivel.

## Mapas rapidos

| Mudanca                                                              | Leia primeiro                                                                                                                        |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Posicionamento, areas do produto ou classificacao de issues          | `docs/product-specs/product-experience-model.md`                                                                                     |
| Registro de refeicao, rascunho, confirmacao ou resolucao alimentar   | `docs/product-specs/meal-registration.md`, `docs/design-docs/nutrition-engine.md`, `docs/design-docs/adr-food-intelligence-resolver-v2.md` |
| WhatsApp, webhook ou resposta conversacional                         | `docs/product-specs/whatsapp-flow.md`, `docs/design-docs/whatsapp-ingestion.md`                                                      |
| IA multi-provider, benchmark, rollout e fallback por capacidade (#917/#927/#960) | `docs/benchmarks/multi-provider/README.md`, `docs/runbooks/multi-provider-rollout.md`, `docs/runbooks/ai-legacy-config-removal-960.md`, `ARCHITECTURE.md` (seção "Fundação multi-provider de IA"), `docs/design-docs/nutrition-engine.md`, `docs/PRIVACY_LGPD.md`, `docs/SECURITY.md`, `docs/RELIABILITY.md` |
| Metas, dashboard ou relatorios do paciente                           | `docs/product-specs/goals-and-reports.md`, `docs/product-specs/product-experience-model.md`                                          |
| Area Profissional, pacientes, prontuario ou comunicacao profissional | `docs/product-specs/product-experience-model.md`, `docs/product-specs/professionals.md`                                              |
| Billing, planos, assinatura ou elegibilidade                         | `docs/product-specs/product-experience-model.md`, issue/epica de billing vigente                                                     |
| Exportacao, exclusao, logs, midia ou IA                              | `docs/product-specs/privacy-export-deletion.md`, `docs/PRIVACY_LGPD.md`, `docs/SECURITY.md`                                          |
| Strava, OAuth ou integracoes de saude                                | `docs/product-specs/health-integrations.md`, `docs/PRIVACY_LGPD.md`, `docs/SECURITY.md`                                              |
| Schema, migrations ou persistencia                                   | `docs/design-docs/database-persistence.md`, `docs/generated/db-schema.md`                                                            |
| tRPC e contratos de API                                              | `docs/generated/trpc-routes.md`                                                                                                      |

## Fronteiras das areas de experiencia

- A Area do Paciente corresponde a experiencia atual e deve funcionar com ou sem profissional.
- A Area Profissional e um ambiente separado de trabalho para o nutricionista, integrado aos mesmos servicos de dominio.
- Profissional continua sendo uma capacidade adicional da mesma conta; nao criar um segundo tipo de identidade.
- A Area Profissional nao pode usar impersonacao nem importar paginas pessoais para simular a conta do paciente.
- Toda operacao profissional deve validar perfil, vinculo, consentimento, ator e paciente no backend.
- A experiência profissional legada com abas foi aposentada na issue #815; não reintroduza a página, os adapters JSON, a migração lazy ou o dual-write removidos. URLs antigas devem permanecer apenas como redirecionamentos seguros para a Área Profissional atual.

## Classificacao de issues

Antes de ampliar o escopo de uma issue, classifique-a em um unico fluxo principal:

1. **Experiencia atual do paciente**: Hoje, Registrar, Registros, Relatorios, Metas, alimentos, peso, exercicios e uso pessoal do WhatsApp.
2. **Plataforma compartilhada**: autenticacao, timezone, persistencia, privacidade, transporte do WhatsApp, IA e contratos de dominio usados pelas duas areas.
3. **Programa da Area Profissional**: navegacao, dashboard de carteira, pacientes, prontuario, acompanhamento, metas profissionais, orientacoes, mensagens e relatorios da carteira.
4. **Comercial e billing**: planos, checkout, assinatura, elegibilidade, limites e administracao comercial.

Regras:

- nao adicionar dashboard, prontuario ou gestao profissional a uma issue corretiva do produto atual;
- nao mover issue preexistente para a epica profissional apenas porque menciona profissional ou paciente;
- quando a mesma fundacao atender as duas areas, manter a issue compartilhada e criar subissue separada para a interface profissional;
- billing e experiencia profissional devem permanecer em epicas distintas, com dependencias explicitas;
- preservar o escopo e os criterios de aceite ja aprovados, salvo conflito real com decisao de produto documentada.

## Regras de implementacao

- Preserve o monolito React + Express + tRPC + Drizzle; nao introduza microservicos sem plano aprovado em `docs/exec-plans/active/`.
- Nao coloque regra de negocio em paginas React. Regra de negocio deve viver em `server/modules/<dominio>/service.ts` ou em helpers compartilhados.
- Validacao de entrada deve ficar em `server/modules/<dominio>/schemas.ts`.
- O router tRPC deve apenas compor autenticacao, schema, chamada de servico e eventos analiticos seguros.
- Dados de saude, textos crus, transcricoes, midia e prompts sao sensiveis. Nao registrar valores crus em logs, analytics ou mensagens de erro.
- Toda alteracao em IA, WhatsApp, storage, privacidade, banco ou autenticacao deve atualizar documentacao e avaliar riscos em `docs/RELIABILITY.md`, `docs/SECURITY.md` ou `docs/PRIVACY_LGPD.md`.
- Em testes e workflows do GitHub Actions que executem chamadas reais a provedores de IA, reutilize exclusivamente os secrets padronizados `OPENAI_API_KEY` e `GEMINI_API_KEY`; nao crie aliases como `AI_SMOKE_*`. Injete essas variaveis somente no passo que realiza a chamada externa, nunca no nivel do job, checkout, setup ou instalacao.
- A selecao de provider, modelo, timeout, tentativas e fallback de IA e feita exclusivamente por capacidade em `server/_core/ai/`, usando `AI_<CAPABILITY>_*` e os defaults versionados do resolvedor. Nao reintroduza seletores globais ou aliases de modelo aposentados na #960. Novas capacidades ou adapters devem ser declarados na fundacao comum e consumidores devem reutilizar `resolveCapabilityConfig` + `executeResolvedCapability`, sem selector helper paralelo.
- `OPENAI_API_KEY`, `GEMINI_API_KEY` e `OPENAI_BASE_URL` sao credencial/endpoint dos adapters e nao devem ser confundidos com os seletores aposentados.
- Nao crie documentos paralelos de planejamento quando a informacao puder ser incorporada a uma especificacao canonica, design doc, runbook ou plano ativo existente. Planos temporarios devem ser removidos ou arquivados quando forem implementados.
- Novas telas profissionais devem consumir servicos e contratos compartilhados sem duplicar calculos de metas, relatorios, timezone ou autorizacao.
- Alteracoes profissionais relevantes devem preservar autoria e historico auditavel.

## Comando de validacao para agentes

```bash
pnpm agent:check
```

Esse comando combina TypeScript, testes, checks de arquitetura e checks de documentacao. Ele e obrigatorio para areas sensiveis e para mudancas que alterem documentacao operacional usada por agentes. Siga a mesma regra de equivalencia de `CONTRIBUTING.md` quando a execucao local segura nao for possivel. Para os demais tipos de mudanca, use o gate minimo definido no mesmo guia. Registre separadamente os comandos locais, os resultados de CI, as verificacoes manuais e as limitacoes.
