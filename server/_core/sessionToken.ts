/** Canonical local-session codec shared with the SDK. The inactive native
 * Web admission reuses this verifier; no different authentication policy. */
import { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";
import { parse as parseCookieHeader } from "cookie";
import { SignJWT, jwtVerify } from "jose";
import { ENV } from "./env";

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

const isPositiveInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value > 0;

export type SessionPayload = {
  userId: number;
  email: string;
  name: string;
  role: "user" | "admin";
};

function parseCookies(cookieHeader: string | undefined) {
  if (!cookieHeader) {
    return new Map<string, string>();
  }

  const parsed = parseCookieHeader(cookieHeader);
  return new Map(Object.entries(parsed));
}

function getSessionSecret() {
  const secret = ENV.cookieSecret;
  if (!secret) {
    throw new Error("JWT_SECRET is required for local authentication sessions");
  }
  return new TextEncoder().encode(secret);
}

export async function signLocalSession(
  payload: SessionPayload,
  options: { expiresInMs?: number } = {}
): Promise<string> {
  const issuedAt = Date.now();
  const expiresInMs = options.expiresInMs ?? ONE_YEAR_MS;
  const expirationSeconds = Math.floor((issuedAt + expiresInMs) / 1000);
  const secretKey = getSessionSecret();

  return new SignJWT({
    userId: payload.userId,
    email: payload.email,
    name: payload.name,
    role: payload.role,
  })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuedAt(Math.floor(issuedAt / 1000))
    .setExpirationTime(expirationSeconds)
    .sign(secretKey);
}


export async function verifyLocalSession(
  cookieValue: string | undefined | null
): Promise<SessionPayload | null> {
  if (!cookieValue) {
    return null;
  }

  try {
    const secretKey = getSessionSecret();
    const { payload } = await jwtVerify(cookieValue, secretKey, {
      algorithms: ["HS256"],
    });
    const { userId, email, name, role } = payload as Record<string, unknown>;

    if (
      !isPositiveInteger(userId) ||
      !isNonEmptyString(email) ||
      !isNonEmptyString(name) ||
      (role !== "user" && role !== "admin")
    ) {
      console.warn("[Auth] Session payload missing required local user fields");
      return null;
    }

    return { userId, email, name, role };
  } catch {
    console.warn("[Auth] Session verification failed");
    return null;
  }
}

export function readLocalSessionCookie(cookieHeader: string | undefined) {
  const cookies = parseCookies(cookieHeader);
  return cookies.get(COOKIE_NAME);
}
