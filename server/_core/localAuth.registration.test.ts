import { beforeEach, describe, expect, it, vi } from "vitest";

const getDbMock = vi.hoisted(() => vi.fn());
const hashPasswordMock = vi.hoisted(() => vi.fn(async () => "hashed-password"));
const verifyPasswordMock = vi.hoisted(() => vi.fn(async () => false));
const memoryFallbackMock = vi.hoisted(() => vi.fn(() => false));

vi.mock("../db", () => ({
  getDb: getDbMock,
}));

vi.mock("./passwords", () => ({
  hashPassword: hashPasswordMock,
  passwordHashNeedsUpgrade: vi.fn(() => false),
  verifyPassword: verifyPasswordMock,
}));

vi.mock("../repositories/memoryFallback", () => ({
  canUseMemoryPersistenceFallback: memoryFallbackMock,
}));

const { registerLocalUser, authenticateLocalUser } = await import("./localAuth");
const { purgeMemoryLocalUser } = await import("../repositories/localAuthMemoryStore");

function databaseWithFindResults(findResults: unknown[][], insert?: () => Promise<unknown>) {
  const results = [...findResults];
  const insertValues = vi.fn(insert ?? (async () => undefined));
  const database = {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          limit: vi.fn(async () => results.shift() ?? []),
        })),
      })),
    })),
    insert: vi.fn(() => ({ values: insertValues })),
  };
  return { database, insertValues };
}

const existingPasswordlessUser = {
  id: 44,
  openId: "oauth:44",
  name: "Conta existente",
  email: "existing@example.com",
  loginMethod: "oauth",
  passwordHash: null,
  role: "user",
  createdAt: new Date(),
  updatedAt: new Date(),
  lastSignedIn: new Date(),
};

describe("registerLocalUser existing-account protection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    memoryFallbackMock.mockReturnValue(false);
    verifyPasswordMock.mockReset().mockResolvedValue(false);
  });

  it("does not adopt a passwordless existing identity through public registration", async () => {
    const { database, insertValues } = databaseWithFindResults([
      [existingPasswordlessUser],
    ]);
    getDbMock.mockResolvedValue(database);

    await expect(
      registerLocalUser({
        name: "Novo nome",
        email: "existing@example.com",
        password: "SenhaForte123",
      })
    ).rejects.toThrow("EMAIL_ALREADY_REGISTERED");
    expect(insertValues).not.toHaveBeenCalled();
  });

  it("normalizes a concurrent duplicate insert to the same safe conflict", async () => {
    const { database, insertValues } = databaseWithFindResults(
      [[], [existingPasswordlessUser]],
      async () => {
        throw new Error("ER_DUP_ENTRY");
      }
    );
    getDbMock.mockResolvedValue(database);

    await expect(
      registerLocalUser({
        name: "Concorrente",
        email: "existing@example.com",
        password: "SenhaForte123",
      })
    ).rejects.toThrow("EMAIL_ALREADY_REGISTERED");
    expect(insertValues).toHaveBeenCalledTimes(1);
  });

  it("refuses an in-flight memory login after deletion and replacement of the same email", async () => {
    getDbMock.mockResolvedValue(null);
    memoryFallbackMock.mockReturnValue(true);
    const input = { name: "Fixture", email: "race@example.invalid", password: "SyntheticFixture123!" };
    const original = await registerLocalUser(input);

    let entered!: () => void;
    let release!: (value: boolean) => void;
    const checking = new Promise<void>(resolve => { entered = resolve; });
    const verification = new Promise<boolean>(resolve => { release = resolve; });
    verifyPasswordMock.mockImplementationOnce(async () => {
      entered();
      return verification;
    });
    const login = authenticateLocalUser(input);
    const rejected = expect(login).rejects.toThrow("INVALID_CREDENTIALS");
    let replacement: Awaited<ReturnType<typeof registerLocalUser>> | undefined;
    try {
      await checking;
      purgeMemoryLocalUser(original.id);
      replacement = await registerLocalUser(input);
      expect(replacement.id).not.toBe(original.id);
    } finally {
      release(true);
      try {
        await rejected;
      } finally {
        purgeMemoryLocalUser(original.id);
        if (replacement) purgeMemoryLocalUser(replacement.id);
      }
    }
  });
});
