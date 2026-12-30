import { ForbiddenError } from "@shared/_core/errors";
import type { Request } from "express";
import type { User } from "../../drizzle/schema";
import { getLocalUserById } from "./localAuth";

import { readLocalSessionCookie, signLocalSession, verifyLocalSession, type SessionPayload } from "./sessionToken";
export type { SessionPayload } from "./sessionToken";

class SDKServer {
  async signSession(
    payload: SessionPayload,
    options: { expiresInMs?: number } = {}
  ): Promise<string> {
    return signLocalSession(payload, options);
  }

  async verifySession(
    cookieValue: string | undefined | null
  ): Promise<SessionPayload | null> {
    return verifyLocalSession(cookieValue);
  }

  async authenticateRequest(req: Request): Promise<User> {
    const sessionCookie = readLocalSessionCookie(req.headers.cookie);
    const session = await this.verifySession(sessionCookie);

    if (!session) {
      throw ForbiddenError("Invalid session cookie");
    }

    const user = await getLocalUserById(session.userId);
    if (!user) {
      throw ForbiddenError("User not found");
    }

    return user;
  }
}

export const sdk = new SDKServer();
