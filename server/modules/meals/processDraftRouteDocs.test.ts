import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const generator = path.join(root, "scripts/generate-trpc-routes-doc.ts");
// CI runs Node 20. The repository's locked tsx loader must resolve from
// this checkout, not from the temporary fixture working directory.
const tsxLoader = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const routerPath = "server/nutritionRouter.ts";
const original = readFileSync(path.join(root, routerPath), "utf8");
const docSources = [
  routerPath,
  "server/modules/professionals/recordRouter.ts",
  "server/modules/professionals/messageRouter.ts",
  "server/modules/professionals/operationalAlertsRouter.ts",
  "server/modules/professionals/aiRouter.ts",
  "server/modules/professionals/settingsRouter.ts",
  "server/modules/professionals/legacyEntitlementPolicy.ts",
  "server/modules/billing/router.ts",
  "server/modules/usageGovernance/router.ts",
  "docs/generated/trpc-routes.md",
];

function checkDocs(source: string) {
  const cwd = mkdtempSync(path.join(tmpdir(), "native-draft-docs-"));
  try {
    for (const relative of docSources) {
      const file = path.join(cwd, relative);
      mkdirSync(path.dirname(file), { recursive: true });
      copyFileSync(path.join(root, relative), file);
    }
    writeFileSync(path.join(cwd, routerPath), source, "utf8");
    return spawnSync(process.execPath, ["--import", tsxLoader, generator, "--check"], { cwd, encoding: "utf8" });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

describe("native processDraft route documentation", () => {
  it("preserves the exact existing generated route inventory", () => {
    const checked = checkDocs(original);
    expect(checked.status, checked.stderr).toBe(0);
  });

  it.each([
    ["wrong guard", "return protectedProcedure", "return adminProcedure"],
    ["wrong operation", ".mutation(createProcessMealDraftHandler(", ".query(createProcessMealDraftHandler("],
    ["comment claiming mutation", ".mutation(createProcessMealDraftHandler(", ".query(/* .mutation( */ createProcessMealDraftHandler("],
  ])("rejects a malformed factory (%s)", (_description, target, replacement) => {
    const source = original.replace(target, replacement);
    expect(source).not.toBe(original);
    const checked = checkDocs(source);
    expect(checked.status).not.toBe(0);
    expect(checked.stderr).toContain("Factory processDraft não é mutation protegida com input.");
  });

  it("does not credit an unknown factory or a registration with arguments", () => {
    for (const replacement of ["processDraft: unknownProcedureFactory(),", "processDraft: createProcessDraftProcedure(other),"]) {
      const source = original.replace("processDraft: createProcessDraftProcedure(),", replacement);
      expect(source).not.toBe(original);
      const checked = checkDocs(source);
      expect(checked.status).not.toBe(0);
      expect(checked.stderr).toContain("desatualizado");
    }
  });
});
