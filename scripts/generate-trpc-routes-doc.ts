import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const sourcePaths = [
  path.join(root, "server/nutritionRouter.ts"),
  path.join(root, "server/modules/professionals/recordRouter.ts"),
  path.join(root, "server/modules/professionals/messageRouter.ts"),
  path.join(root, "server/modules/professionals/operationalAlertsRouter.ts"),
  path.join(root, "server/modules/professionals/aiRouter.ts"),
  path.join(root, "server/modules/professionals/settingsRouter.ts"),
  path.join(root, "server/modules/professionals/legacyEntitlementPolicy.ts"),
  path.join(root, "server/modules/billing/router.ts"),
  path.join(root, "server/modules/usageGovernance/router.ts"),
];
const outputPath = path.join(root, "docs/generated/trpc-routes.md");
const checkOnly = process.argv.includes("--check");

type ProcedureInfo = {
  name: string;
  scope: string;
  operation: string;
};

type GroupInfo = {
  name: string;
  procedures: ProcedureInfo[];
};

const groupDescriptions: Record<string, string> = {
  privacy: "Exportação de dados e solicitação de exclusão",
  assistant: "Sugestões alimentares assistidas",
  foodPhotoAnalysis: "Análise, consulta, rejeição e confirmação de fotos",
  healthIntegrations:
    "Conexão, desconexão e sincronização de integrações de saúde",
  professionals:
    "Perfil profissional, acessos, pacientes, comentários e sugestões",
  onboarding: "Conclusão de onboarding nutricional",
  dashboard: "Visão consolidada diária",
  goals: "Leitura e atualização de metas",
  gamification: "Configurações e estado de gamificação",
  foods: "Catálogo, favoritos e busca de alimentos",
  meals: "CRUD, rascunho, confirmação, favoritos e totais de refeições",
  exercises: "Registro de exercícios",
  water: "Meta e registros de água",
  reports: "Relatórios semanais e insights",
  admin: "Visão operacional administrativa",
  whatsapp: "Status, vínculo e simulação inbound",
  professionalRecord: "Prontuário, ciclo e metas profissionais oficiais",
  "professionalRecord.messages":
    "Mensagens profissionais e histórico do paciente",
  "professionalRecord.operationalAlerts":
    "Alertas e solicitações operacionais profissionais",
  "professionalRecord.ai": "Assistência profissional por IA",
  "professionalRecord.settings": "Configurações profissionais e entitlements",
  billing: "Elegibilidade própria e administração comercial de billing",
  usageGovernance: "Medição, economia gerencial, fair use, recurso e retenção",
};

let legacyProfessionalEntitledProcedures = new Set<string>();

function readRequiredFile(filePath: string) {
  if (!existsSync(filePath))
    throw new Error(`Arquivo não encontrado: ${path.relative(root, filePath)}`);
  return readFileSync(filePath, "utf8");
}

function findMatchingBrace(source: string, start: number, open = "{", close = "}") {
  let depth = 0;
  let quote: string | null = null;
  let escaped = false;

  for (let index = start; index < source.length; index += 1) {
    const char = source[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      continue;
    }
    if (char === open) depth += 1;
    if (char === close) depth -= 1;
    if (depth === 0 && char === close) return index;
  }

  throw new Error(`Bloco sem fechamento em ${start}.`);
}

function parseLegacyProfessionalEntitledProcedures(source: string) {
  const marker = "const LEGACY_PROFESSIONAL_RESOURCES";
  const start = source.indexOf(marker);
  if (start < 0) {
    throw new Error("Mapa LEGACY_PROFESSIONAL_RESOURCES não encontrado.");
  }
  const braceStart = source.indexOf("{", start);
  const braceEnd = findMatchingBrace(source, braceStart);
  const mappingSource = source.slice(braceStart + 1, braceEnd);
  return new Set(
    Array.from(
      mappingSource.matchAll(/"nutrition\.professionals\.(\w+)"\s*:/g),
      match => match[1]
    )
  );
}

function parseOperation(source: string) {
  if (source.includes(".mutation(")) return "mutation";
  if (source.includes(".query(")) return "query";
  return "unknown";
}

function normalizeProcedureScope(
  groupName: string,
  procedureName: string,
  procedureFactory: string
) {
  if (
    groupName === "professionals" &&
    legacyProfessionalEntitledProcedures.has(procedureName)
  ) {
    return "professional-entitled";
  }
  if (procedureFactory === "protectedProcedure") return "protected";
  if (procedureFactory === "adminProcedure") return "admin";
  if (/^professional\w+Procedure$/.test(procedureFactory)) {
    return "professional-entitled";
  }
  return "unknown";
}

/** The one shared native processDraft procedure is registered with no
 * arguments. Recognize that explicit registration only after inspecting its
 * local definition, rather than inferring scope/operation from a name. */
function parseNativeDraftProcedure(source: string): ProcedureInfo {
  const declarations = Array.from(source.matchAll(/^export function createProcessDraftProcedure\b/gm));
  if (declarations.length !== 1) throw new Error("Factory processDraft ausente ou ambígua.");
  const braceStart = source.indexOf("{", declarations[0].index ?? 0);
  const braceEnd = findMatchingBrace(source, braceStart);
  const body = source.slice(braceStart + 1, braceEnd);
  const invalid = () => new Error("Factory processDraft não é mutation protegida com input.");
  const input = /^\s*return protectedProcedure\s*\.input\(/.exec(body);
  if (!input) throw invalid();
  const inputEnd = findMatchingBrace(body, input[0].length - 1, "(", ")");
  const remaining = body.slice(inputEnd + 1);
  const mutation = /^\s*\.mutation\(/.exec(remaining);
  if (!mutation) throw invalid();
  const mutationEnd = findMatchingBrace(remaining, mutation[0].length - 1, "(", ")");
  if (!/^\s*;\s*$/.test(remaining.slice(mutationEnd + 1))) throw invalid();
  return { name: "processDraft", scope: "protected", operation: "mutation" };
}

function parseProcedures(
  groupName: string,
  groupSource: string,
  localSource?: string
): ProcedureInfo[] {
  const procedureRegex =
    /^\s{2,6}(\w+):\s*(protectedProcedure|adminProcedure|professional\w+Procedure|createProcessDraftProcedure\(\)(?=,?\s*$))/gm;
  const matches = Array.from(groupSource.matchAll(procedureRegex));

  return matches.map((match, index) => {
    if (match[2] === "createProcessDraftProcedure()") {
      if (!localSource || groupName !== "meals" || match[1] !== "processDraft") {
        throw new Error("Registro inesperado da factory processDraft.");
      }
      return parseNativeDraftProcedure(localSource);
    }
    const start = match.index ?? 0;
    const end =
      index + 1 < matches.length
        ? (matches[index + 1].index ?? groupSource.length)
        : groupSource.length;
    const procedureSource = groupSource.slice(start, end);
    return {
      name: match[1],
      scope: normalizeProcedureScope(groupName, match[1], match[2]),
      operation: parseOperation(procedureSource),
    };
  });
}

function parseGroups(source: string): GroupInfo[] {
  const groups: GroupInfo[] = [];
  const groupRegex = /^\s{2}(\w+): router\(\{/gm;

  for (const match of source.matchAll(groupRegex)) {
    const name = match[1];
    const braceStart = source.indexOf("{", match.index ?? 0);
    const braceEnd = findMatchingBrace(source, braceStart);
    const groupSource = source.slice(braceStart + 1, braceEnd);
    groups.push({ name, procedures: parseProcedures(name, groupSource, source) });
  }

  return groups;
}

function parseTopLevelRouter(
  source: string,
  exportName: string,
  groupName: string
): GroupInfo {
  const marker = `export const ${exportName} = router({`;
  const start = source.indexOf(marker);
  if (start < 0) throw new Error(`Router ${exportName} não encontrado.`);
  const braceStart = source.indexOf("{", start);
  const braceEnd = findMatchingBrace(source, braceStart);
  return {
    name: groupName,
    procedures: parseProcedures(
      groupName,
      source.slice(braceStart + 1, braceEnd)
    ),
  };
}

function dominantScope(group: GroupInfo) {
  const counts = new Map<string, number>();
  for (const procedure of group.procedures) {
    counts.set(procedure.scope, (counts.get(procedure.scope) ?? 0) + 1);
  }

  return (
    Array.from(counts.entries()).sort(
      (left, right) => right[1] - left[1]
    )[0]?.[0] ?? "unknown"
  );
}

function countByOperation(group: GroupInfo, operation: string) {
  return group.procedures.filter(procedure => procedure.operation === operation)
    .length;
}

function descriptionFor(group: GroupInfo) {
  return groupDescriptions[group.name] ?? "Grupo de procedures tRPC";
}

function generateMarkdown(groups: GroupInfo[]) {
  const lines: string[] = [
    "# Documentação gerada: rotas tRPC",
    "",
    "> Arquivo gerado automaticamente por `pnpm docs:generate:trpc`. Não edite manualmente.",
    "",
    "Fontes: `server/nutritionRouter.ts`, routers em `server/modules/professionals/*Router.ts`, `server/modules/professionals/legacyEntitlementPolicy.ts`, `server/modules/billing/router.ts` e `server/modules/usageGovernance/router.ts`.",
    "",
    "## Grupos",
    "",
    "| Grupo | Procedures | Queries | Mutations | Escopo predominante | Responsabilidade |",
    "|---|---:|---:|---:|---|---|",
  ];

  for (const group of groups) {
    lines.push(
      `| \`${group.name}\` | ${group.procedures.length} | ${countByOperation(group, "query")} | ${countByOperation(group, "mutation")} | ${dominantScope(group)} | ${descriptionFor(group)} |`
    );
  }

  lines.push("", "## Procedures por grupo", "");

  for (const group of groups) {
    lines.push(`### ${group.name}`, "");
    lines.push("| Procedure | Operação | Escopo |");
    lines.push("|---|---|---|");
    for (const procedure of group.procedures) {
      lines.push(
        `| \`${procedure.name}\` | ${procedure.operation} | ${procedure.scope} |`
      );
    }
    lines.push("");
  }

  lines.push("## Regras para novas procedures", "");
  lines.push("- Use `protectedProcedure` por padrão.");
  lines.push(
    "- Use uma `professional*Procedure` quando a operação exigir perfil profissional ativo e entitlement válido."
  );
  lines.push(
    "- Procedures profissionais legadas em `nutrition.professionals` devem constar no mapa central `LEGACY_PROFESSIONAL_RESOURCES`; o gerador lê esse mapa diretamente."
  );
  lines.push(
    "- Use `adminProcedure` apenas para operação administrativa real."
  );
  lines.push(
    "- Toda input deve ter schema Zod em `server/modules/<dominio>/schemas.ts`."
  );
  lines.push(
    "- Erros conhecidos devem ser traduzidos para `TRPCError` com mensagem segura."
  );
  lines.push(
    "- Eventos de analytics devem conter categorias e contadores, nunca dados crus de saúde."
  );

  return `${lines.join("\n")}\n`;
}

const nutritionSource = readRequiredFile(sourcePaths[0]);
const professionalRecordSource = readRequiredFile(sourcePaths[1]);
const professionalMessageSource = readRequiredFile(sourcePaths[2]);
const professionalOperationalAlertsSource = readRequiredFile(sourcePaths[3]);
const professionalAiSource = readRequiredFile(sourcePaths[4]);
const professionalSettingsSource = readRequiredFile(sourcePaths[5]);
const legacyEntitlementPolicySource = readRequiredFile(sourcePaths[6]);
const billingSource = readRequiredFile(sourcePaths[7]);
const usageGovernanceSource = readRequiredFile(sourcePaths[8]);
legacyProfessionalEntitledProcedures =
  parseLegacyProfessionalEntitledProcedures(legacyEntitlementPolicySource);
const generated = generateMarkdown([
  ...parseGroups(nutritionSource),
  parseTopLevelRouter(
    professionalRecordSource,
    "professionalRecordRouter",
    "professionalRecord"
  ),
  parseTopLevelRouter(
    professionalMessageSource,
    "professionalMessageRouter",
    "professionalRecord.messages"
  ),
  parseTopLevelRouter(
    professionalOperationalAlertsSource,
    "professionalOperationalAlertsRouter",
    "professionalRecord.operationalAlerts"
  ),
  parseTopLevelRouter(
    professionalAiSource,
    "professionalAiRouter",
    "professionalRecord.ai"
  ),
  parseTopLevelRouter(
    professionalSettingsSource,
    "professionalSettingsRouter",
    "professionalRecord.settings"
  ),
  parseTopLevelRouter(billingSource, "billingRouter", "billing"),
  parseTopLevelRouter(usageGovernanceSource, "usageGovernanceRouter", "usageGovernance"),
]);

if (checkOnly) {
  const current = readRequiredFile(outputPath);
  if (current !== generated) {
    console.error(
      "docs/generated/trpc-routes.md está desatualizado. Rode `pnpm docs:generate:trpc` e commit as mudanças."
    );
    process.exit(1);
  }
  console.log("docs/generated/trpc-routes.md está atualizado.");
} else {
  writeFileSync(outputPath, generated, "utf8");
  console.log("docs/generated/trpc-routes.md atualizado.");
}
