import { defineConfig } from "vitest/config";
import path from "path";

const templateRoot = path.resolve(import.meta.dirname);

export default defineConfig({
  root: templateRoot,
  resolve: {
    alias: {
      "@": path.resolve(templateRoot, "client", "src"),
      "@shared": path.resolve(templateRoot, "shared"),
      "@assets": path.resolve(templateRoot, "attached_assets"),
    },
  },
  test: {
    environment: "node",
    setupFiles: ["server/testSetupAiDefaults.ts"],
    testTimeout: 15_000,
    include: [
      "server/**/*.test.ts",
      "server/**/*.spec.ts",
      "client/**/*.test.ts",
      "client/**/*.test.tsx",
      "scripts/integration/recentDiarySearchHandoff.test.tsx",
      "scripts/import-foods/*.test.ts",
      "scripts/food-intelligence-architecture.test.ts",
      "scripts/food-architecture-*.test.ts",
      "scripts/issue-927-multi-provider-benchmark.test.ts",
      "scripts/issue-927-rollback-readiness.test.ts",
    ],
  },
});
