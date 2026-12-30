import type { CreateExpressContextOptions } from "@trpc/server/adapters/express";
import type { User } from "../../drizzle/schema";
import * as db from "../db";
import { ENV } from "./env";
import { sdk } from "./sdk";

export type TrpcContext = {
  req: CreateExpressContextOptions["req"];
  res: CreateExpressContextOptions["res"];
  user: User | null;
};

// The native request proof is issued only by the SDK-backed context
// constructor after successful current-user lookup. A fabricated createCaller
// context (even with a signed cookie) has no entry. No input field grants it.
const authenticatedRequests = new WeakMap<TrpcContext["req"], {
  response: TrpcContext["res"]; user: User; ownerUserId: number;
}>();

/** Read-only native proof; never a generic structural mint. */
export function hasSdkAuthenticatedRequest(ctx: TrpcContext): boolean {
  const proof = authenticatedRequests.get(ctx.req);
  return !!proof && proof.response === ctx.res && proof.user === ctx.user && ctx.user !== null &&
    proof.ownerUserId === ctx.user.id && !ctx.req.aborted &&
    !ctx.res.writableEnded && !ctx.res.destroyed;
}

export async function createContext(
  opts: CreateExpressContextOptions
): Promise<TrpcContext> {
  let user: User | null = null;
  authenticatedRequests.delete(opts.req);

  try {
    user = await sdk.authenticateRequest(opts.req);
    if (user && Number.isSafeInteger(user.id) && user.id > 0 && user.loginMethod !== "dev-bypass") {
      authenticatedRequests.set(opts.req, { response: opts.res, user, ownerUserId: user.id });
    }
  } catch (error) {
    // Authentication is optional for public procedures.
    user = null;
  }

  const shouldUseDevBypass =
    !user &&
    !ENV.isProduction &&
    process.env.DEV_AUTH_BYPASS === "true";

  if (shouldUseDevBypass) {
    const openId = process.env.DEV_AUTH_OPEN_ID ?? "local-dev-user";
    const name = process.env.DEV_AUTH_NAME ?? "Local Dev";
    const role = process.env.DEV_AUTH_ROLE === "user" ? "user" : "admin";

    try {
      await db.upsertUser({
        openId,
        name,
        role,
        lastSignedIn: new Date(),
      });

      user =
        (await db.getUserByOpenId(openId)) ?? {
          id: -1,
          openId,
          name,
          email: null,
          loginMethod: "dev-bypass",
          role,
          createdAt: new Date(),
          updatedAt: new Date(),
          lastSignedIn: new Date(),
        };
    } catch {
      user = {
        id: -1,
        openId,
        name,
        email: null,
        loginMethod: "dev-bypass",
        role,
        createdAt: new Date(),
        updatedAt: new Date(),
        lastSignedIn: new Date(),
      };
    }
  }

  return {
    req: opts.req,
    res: opts.res,
    user,
  };
}
