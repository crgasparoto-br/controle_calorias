import { describe, expect, it, vi } from "vitest";

describe("wired account deletion in memory-only mode", () => {
  it("invalidates the deleted identity and its email index without touching another account", async () => {
    vi.resetModules();
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("DATABASE_URL", "");
    try {
      const db = await import("../../db");
      const implementation = await import("../../dbImplementation");
      const auth = await import("../../_core/localAuth");
      // No configured or cached database and no billing override.
      expect(await implementation.getDb()).toBeNull();
      expect(await db.getDb()).toBeNull();
      const target = { name: "Synthetic target", email: "target@example.invalid", password: "SyntheticFixture123!" };
      const other = { name: "Synthetic control", email: "control@example.invalid", password: "SyntheticControl123!" };
      const deleted = await auth.registerLocalUser(target);
      const preserved = await auth.registerLocalUser(other);
      expect(await auth.authenticateLocalUser(target)).toMatchObject({ id: deleted.id });
      expect(await auth.authenticateLocalUser(other)).toMatchObject({ id: preserved.id });
      // Same real service wiring used by nutritionRouter privacy.requestAccountDeletion.
      expect(await db.requestUserAccountDeletion(deleted.id)).toMatchObject({ success: true });
      // The same lookup is used by SDK.authenticateRequest for existing session claims.
      expect(await auth.getLocalUserById(deleted.id)).toBeUndefined();
      await expect(auth.authenticateLocalUser(target)).rejects.toThrow("INVALID_CREDENTIALS");
      expect(await auth.getLocalUserById(preserved.id)).toMatchObject({ id: preserved.id });
      expect(await auth.authenticateLocalUser(other)).toMatchObject({ id: preserved.id });
      const replacement = await auth.registerLocalUser(target);
      expect(replacement.id).not.toBe(deleted.id);
      expect(await auth.getLocalUserById(deleted.id)).toBeUndefined();
      expect(await auth.authenticateLocalUser(target)).toMatchObject({ id: replacement.id });
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
