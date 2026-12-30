/** Native processDraft handoff. The registered handler remains unchanged;
 * only the isolated composition may admit a one-shot Web original sources.
 * No caller input chooses the inactive composition or an account/turn. */
import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import type { TrpcContext } from "../../_core/context";
import { getCurrentAiUsageScope } from "../../_core/ai/usageContext";
import { getAiUsageGate } from "../../_core/ai/usageGate";
import { readLocalSessionCookie, verifyLocalSession } from "../../_core/sessionToken";
import type { ProcessMealDraftInput } from "./schemas";

type AuthenticatedContext = TrpcContext & { user: NonNullable<TrpcContext["user"]> };
type NativeScope = NonNullable<ReturnType<typeof getCurrentAiUsageScope>>;
export type NativeWebDraftGrant = Readonly<{ kind: "native-web-draft-text" | "native-web-draft-audio" | "native-web-draft-image" | "native-web-draft-caption" | "native-web-draft-multimodal" }>;
type OriginalWebDraft = Readonly<{
  ownerUserId: number;
  requestRef: string;
  timeZone: string;
  receivedAtMs: number;
}> & (Readonly<{ modality: "text"; text: string }> | Readonly<{ modality: "audio"; audio: Readonly<NonNullable<ProcessMealDraftInput["audio"]>> }>
  | Readonly<{ modality: "image"; image: Readonly<NonNullable<ProcessMealDraftInput["image"]>> }>
  | Readonly<{ modality: "caption"; text: string; image: Readonly<NonNullable<ProcessMealDraftInput["image"]>> }>
  | Readonly<{ modality: "multimodal"; text: string;
      audio: Readonly<NonNullable<ProcessMealDraftInput["audio"]>>;
      image: Readonly<NonNullable<ProcessMealDraftInput["image"]>> }>);
type ActiveSource = {
  original: OriginalWebDraft;
  scope: NativeScope;
  contextProven: () => boolean;
  consumed: boolean;
  lost: boolean;
};

// The only mint is inside the protected native handler after both the SDK
// context proof and its signed cookie are independently checked. The
// construction-time context verifier is a trusted server composition
// dependency, never an argument from the request or a source-reader callback.
const sources = new WeakMap<NativeWebDraftGrant, ActiveSource>();
const currentByScope = new WeakMap<NativeScope, NativeWebDraftGrant>();

function isActive(grant: NativeWebDraftGrant, ownerUserId: number) {
  const active = sources.get(grant);
  if (!active || active.lost) return false;
  try {
    const allowed = !getAiUsageGate() && active.original.ownerUserId === ownerUserId &&
      active.scope === getCurrentAiUsageScope() && active.scope.userId === ownerUserId &&
      currentByScope.get(active.scope) === grant && active.contextProven();
    if (!allowed) active.lost = true;
    return allowed;
  } catch {
    active.lost = true;
    return false;
  }
}

export function readNativeWebDraftGrant(grant: NativeWebDraftGrant): OriginalWebDraft | null {
  const active = sources.get(grant);
  if (!active || active.consumed || !isActive(grant, active.original.ownerUserId)) return null;
  active.consumed = true;
  return active.original;
}

export function isNativeWebDraftGrantActive(grant: NativeWebDraftGrant, ownerUserId: number) {
  return isActive(grant, ownerUserId) && sources.get(grant)?.consumed === true;
}

export function isNativeWebDraftScopeActive() {
  const scope = getCurrentAiUsageScope();
  return scope !== null && currentByScope.has(scope);
}

function deny(): never {
  throw new TRPCError({ code: "FORBIDDEN", message: "Web source admission unavailable." });
}

export function createProcessMealDraftHandler<Legacy, Inactive = never>(deps: {
  readTimeZone: (ownerUserId: number) => Promise<string>;
  legacy: (ownerUserId: number, input: ProcessMealDraftInput, timeZone: string) => Promise<Legacy>;
  hasNativeContext: (ctx: TrpcContext) => boolean;
}, consumeInactive?: (grant: NativeWebDraftGrant) => Promise<Inactive>) {
  const readTimeZone = deps.readTimeZone;
  const legacy = deps.legacy;
  const hasNativeContext = deps.hasNativeContext;
  return async ({ ctx, input }: { ctx: AuthenticatedContext; input: ProcessMealDraftInput }) => {
    if (!consumeInactive) {
      // The existing public route's default behavior and arguments.
      const timeZone = await readTimeZone(ctx.user.id);
      return legacy(ctx.user.id, input, timeZone);
    }
    const ownerUserId = ctx.user.id;
    const scope = getCurrentAiUsageScope();
    // The context and scope are owned by the real protected procedure, not
    // by a body field. Copy the exact allowed source set before the first suspension.
    const text = input.text;
    const audio = input.audio === undefined ? undefined : Object.freeze({
      base64: input.audio.base64, mimeType: input.audio.mimeType,
      ...(input.audio.fileName !== undefined ? { fileName: input.audio.fileName } : {}),
    });
    const image = input.image === undefined ? undefined : Object.freeze({
      base64: input.image.base64, mimeType: input.image.mimeType,
      ...(input.image.fileName !== undefined ? { fileName: input.image.fileName } : {}),
    });
    const source = typeof text === "string" && !!text.trim() && Buffer.from(text, "utf8").toString("utf8") === text
      ? image !== undefined ? (audio !== undefined
        ? { modality: "multimodal" as const, text, audio, image }
        : { modality: "caption" as const, text, image })
        : audio === undefined ? { modality: "text" as const, text } : null
      : text === undefined && audio !== undefined && image === undefined
        ? { modality: "audio" as const, audio }
        : text === undefined && audio === undefined && image !== undefined
          ? { modality: "image" as const, image }
          : null;
    if (getAiUsageGate() || !Number.isSafeInteger(ownerUserId) || ownerUserId <= 0 ||
        scope === null || scope.userId !== ownerUserId || scope.conversationId !== null ||
        !hasNativeContext(ctx) || currentByScope.has(scope) ||
        input.source !== "web" ||
        source === null) deny();
    const receivedAtMs = Date.now();
    const requestRef = randomUUID();
    // Reuse the SDK's exact session codec independently of the composition
    // verifier. An arbitrary verifier alone cannot grant an unsigned,
    // expired or other-owner context. The real composer additionally requires
    // the private SDK-backed context proof (including current user lookup).
    const session = await verifyLocalSession(readLocalSessionCookie(ctx.req.headers.cookie));
    if (getAiUsageGate() || !session || session.userId !== ownerUserId || !hasNativeContext(ctx) ||
        scope !== getCurrentAiUsageScope() || scope.userId !== ownerUserId) deny();
    const timeZone = await readTimeZone(ownerUserId);
    const contextProven = () => !getAiUsageGate() && hasNativeContext(ctx) && ctx.user.id === ownerUserId &&
      scope === getCurrentAiUsageScope() && scope.userId === ownerUserId && scope.conversationId === null;
    if (!contextProven() || currentByScope.has(scope)) deny();
    const grant: NativeWebDraftGrant = Object.freeze({ kind: source.modality === "audio" ? "native-web-draft-audio" :
      source.modality === "image" ? "native-web-draft-image" :
        source.modality === "caption" ? "native-web-draft-caption" :
          source.modality === "multimodal" ? "native-web-draft-multimodal" : "native-web-draft-text" });
    const original: OriginalWebDraft = Object.freeze({ ownerUserId, requestRef, ...source, timeZone, receivedAtMs });
    sources.set(grant, { original, scope, contextProven, consumed: false, lost: false });
    currentByScope.set(scope, grant);
    try {
      const result = await consumeInactive(grant);
      if (!isActive(grant, ownerUserId)) deny();
      return result;
    } finally {
      sources.delete(grant);
      if (currentByScope.get(scope) === grant) currentByScope.delete(scope);
    }
  };
}
