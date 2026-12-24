import type { UserWithPasswordHash } from "../../drizzle/schema";

type MemoryUser = UserWithPasswordHash;

// The local-auth fallback owns this process-local identity namespace. It is
// separate from persisted user IDs and from the other domain memory stores.
const memoryUsersById = new Map<number, MemoryUser>();
const memoryUserIdsByEmail = new Map<string, number>();
let memoryUserSequence = 1;

export function createMemoryLocalUser(input: {
  name: string;
  email: string;
  passwordHash: string;
}, buildOpenId: () => string): MemoryUser {
  if (memoryUserIdsByEmail.has(input.email)) {
    throw new Error("EMAIL_ALREADY_REGISTERED");
  }

  const now = new Date();
  const id = memoryUserSequence++;
  const user: MemoryUser = {
    id,
    openId: buildOpenId(),
    name: input.name,
    email: input.email,
    loginMethod: "password",
    passwordHash: input.passwordHash,
    role: "user",
    createdAt: now,
    updatedAt: now,
    lastSignedIn: now,
  };

  memoryUsersById.set(id, user);
  memoryUserIdsByEmail.set(input.email, id);
  return user;
}

export function getMemoryLocalUserById(userId: number): MemoryUser | undefined {
  return memoryUsersById.get(userId);
}

export function getMemoryLocalUserByEmail(email: string): MemoryUser | undefined {
  const id = memoryUserIdsByEmail.get(email);
  return id ? memoryUsersById.get(id) : undefined;
}

export function purgeMemoryLocalUser(userId: number): void {
  const user = memoryUsersById.get(userId);
  if (!user) return;

  memoryUsersById.delete(userId);
  if (typeof user.email === "string" && memoryUserIdsByEmail.get(user.email) === userId) {
    memoryUserIdsByEmail.delete(user.email);
  }
}
