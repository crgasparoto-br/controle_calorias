/** Existing exact signed ingress proof, shared by the inactive reader
 * and native verified-origin persistence. Pure channel authority: no DB
 * defaults, credentials, resolver, provider dispatch, or active route.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { TextDecoder } from "node:util";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { extractIndexedWhatsAppWebhookMessages } from "./webhookEnvelope";
import type { WhatsAppMaterialConnectionRepository } from "../../repositories/whatsappRepository";
import type { AppendMessageResult, VerifiedWhatsAppInboundOrigin } from "../../repositories/whatsappConversationRepository";

const MAX_SIGNED_BODY_BYTES = 1_000_000;
type SignedBody = { rawBody: Uint8Array; signature: string | null };
export type SignedTextIngressInput = SignedBody & { messageId: string };

/** Explicit isolated HTTP composition. The actual JSON parser owns the
 * request-byte capture; neither a parsed body nor a caller-supplied id is
 * original-source authority. No default production route uses this handle. */
export type InactiveVerifiedHttpIngress = Readonly<{ kind: "inactive-verified-http-ingress" }>;
type HttpIngressState = {
  bound: boolean;
  seen: WeakSet<IncomingMessage>;
  requests: WeakMap<IncomingMessage, SignedBody>;
};
const httpIngress = new WeakMap<InactiveVerifiedHttpIngress, HttpIngressState>();
export function createInactiveVerifiedHttpIngress(): InactiveVerifiedHttpIngress {
  const handle: InactiveVerifiedHttpIngress = Object.freeze({ kind: "inactive-verified-http-ingress" });
  httpIngress.set(handle, { bound: false, seen: new WeakSet(), requests: new WeakMap() });
  return handle;
}

/** Bound once by registerWhatsAppPublicPostRoute's opt-in express.json
 * verify hook, with inflate:false. Capture is private, request-bound,
 * exact bytes, and consumed before any native verifier or repository call. */
export function bindInactiveVerifiedHttpIngress(handle: InactiveVerifiedHttpIngress) {
  const state = httpIngress.get(handle);
  if (!state || state.bound) throw new TypeError("inactive HTTP ingress unavailable");
  state.bound = true;
  return (req: IncomingMessage, _res: ServerResponse, raw: Buffer, encoding: string) => {
    if (state.seen.has(req)) {
      state.requests.delete(req);
      throw new TypeError("inactive HTTP ingress repeated");
    }
    state.seen.add(req);
    if (req.headers["content-encoding"] !== undefined && req.headers["content-encoding"] !== "identity" ||
        encoding.toLowerCase() !== "utf-8" || raw.length < 1 || raw.length > MAX_SIGNED_BODY_BYTES)
      throw new TypeError("inactive HTTP ingress invalid");
    const signatures: string[] = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      if (req.rawHeaders[i]?.toLowerCase() === "x-hub-signature-256")
        signatures.push(req.rawHeaders[i + 1] ?? "");
    }
    if (signatures.length !== 1) return;
    state.requests.set(req, { rawBody: Buffer.from(raw), signature: signatures[0] });
  };
}
function consumeInactiveHttpIngress(handle: InactiveVerifiedHttpIngress, req: IncomingMessage): SignedBody | null {
  const state = httpIngress.get(handle);
  if (!state?.bound) return null;
  const captured = state.requests.get(req);
  state.requests.delete(req);
  return captured ?? null;
}
type IngressBlocked = { status: "blocked"; reason: "invalid_ingress" | "media_authority_unavailable" | "connection_unavailable" };
const fail = (reason: IngressBlocked["reason"]): IngressBlocked => ({ status: "blocked", reason });
export type VerifiedInboundOriginGrant = Readonly<{ kind: "verified-wa-inbound-origin" }>;
type OriginState = {
  phase: "fresh" | "writing" | "written" | "reading";
  read: () => VerifiedWhatsAppInboundOrigin;
  binding?: { messageId: number; conversationId: number };
  readerBound?: boolean;
};
const verifiedOrigins = new WeakMap<VerifiedInboundOriginGrant, OriginState>();
const verifiedReaders = new WeakMap<object, VerifiedInboundOriginGrant>();
export function consumeVerifiedInboundOrigin(grant: VerifiedInboundOriginGrant): VerifiedWhatsAppInboundOrigin | null {
  const state = verifiedOrigins.get(grant);
  if (!state || state.phase !== "fresh") return null;
  state.phase = "writing";
  return state.read();
}
/** Bind the very same grant to the canonical persisted projection. The
 * repository has already checked the transaction and verified FK. No raw
 * source is recovered from the stored row. */
export function bindVerifiedInboundOrigin(grant: VerifiedInboundOriginGrant, persisted: AppendMessageResult): boolean {
  const state = verifiedOrigins.get(grant);
  if (!state || state.phase !== "writing") return false;
  const origin = state.read(), row = persisted.message;
  if (!positive(row.id) || !positive(row.conversationId) ||
      row.userId !== origin.userId || row.externalMessageId !== origin.externalMessageId ||
      row.rawTextStored !== false || row.text !== null || row.sanitizedText !== origin.text ||
      (origin.audioMimeType ? !persisted.wasNewInsert || row.contentType !== "audio" ||
        row.mediaMimeType !== origin.audioMimeType || row.mediaStorageKey !== null || row.transcript !== null ||
        row.sanitizedTranscript !== null || row.captionText !== null : origin.imageMimeType ? !persisted.wasNewInsert || row.contentType !== "image" ||
        row.mediaMimeType !== origin.imageMimeType || row.mediaStorageKey !== null || row.transcript !== null ||
        row.sanitizedTranscript !== null || row.captionText !== null : row.contentType !== "text") ||
      row.occurredAt?.getTime() !== origin.occurredAtMs) return false;
  state.binding = { messageId: row.id, conversationId: row.conversationId };
  state.phase = "written";
  return true;
}
export function consumeVerifiedSourceBinding(grant: VerifiedInboundOriginGrant, expected: {
  messageId: number; conversationId: number; ownerUserId: number; connectionId: number;
}): boolean {
  const state = verifiedOrigins.get(grant);
  if (!state || state.phase !== "written" || !state.binding) return false;
  const origin = state.read();
  if (expected.messageId !== state.binding.messageId || expected.conversationId !== state.binding.conversationId ||
      expected.ownerUserId !== origin.userId || expected.connectionId !== origin.connectionId) return false;
  state.phase = "reading";
  return true;
}
export function bindVerifiedSourceReader(grant: VerifiedInboundOriginGrant, reader: object): boolean {
  const state = verifiedOrigins.get(grant);
  if (state?.phase !== "reading" || state.readerBound || verifiedReaders.has(reader)) return false;
  state.readerBound = true;
  verifiedReaders.set(reader, grant);
  return true;
}
export function verifiedGrantForSourceReader(reader: object) {
  // The marker survives invalidation while this reader is retained; it must
  // not fall back to the unclaimed path after release or failure.
  return verifiedReaders.get(reader) ?? null;
}
/** The existing reader marker also carries the admitted source kind. No new grant is minted. */
export function verifiedReaderAdmitsOriginalText(reader: object, grant: VerifiedInboundOriginGrant): boolean {
  const state = verifiedReaders.get(reader) === grant ? verifiedOrigins.get(grant) : undefined;
  if (state?.phase !== "reading") return false;
  const origin = state.read();
  return typeof origin.text === "string" && !origin.audioMimeType && !origin.imageMimeType;
}
export function verifiedReaderAdmitsInlineAudio(reader: object): boolean {
  const grant = verifiedReaders.get(reader);
  const state = grant && verifiedOrigins.get(grant);
  return Boolean(state?.phase === "reading" && state.read().audioMimeType);
}
export function verifiedReaderAdmitsInlineImage(reader: object): boolean {
  const grant = verifiedReaders.get(reader);
  const state = grant && verifiedOrigins.get(grant);
  return Boolean(state?.phase === "reading" && state.read().imageMimeType);
}
export function invalidateVerifiedInboundOrigin(grant: VerifiedInboundOriginGrant) {
  verifiedOrigins.delete(grant);
}

// Deliberately narrow text wire shape: undeclared media, quote/context,
// interactive operations or format changes may not be silently dropped.
const plainTextMessage = z.strictObject({
  id: z.string(), from: z.string(), timestamp: z.string(), type: z.literal("text"),
  text: z.strictObject({ body: z.string() }),
});
// The current Cloud API audio reference documents canonical base64 SHA-256,
// and a voice MIME of audio/ogg; codecs=opus. This bounded fixture lane accepts
// only that exact format. A URL is never fetched or returned.
const plainAudioMessage = z.strictObject({
  id: z.string(), from: z.string(), timestamp: z.string(), type: z.literal("audio"),
  audio: z.strictObject({ id: z.string(), mime_type: z.literal("audio/ogg; codecs=opus"),
    sha256: z.string().regex(/^[A-Za-z0-9+/]{43}=$/u), voice: z.boolean().optional(), url: z.string().optional() }),
});
export type SyntheticAudioAsset = Readonly<{ mediaId: string; mimeType: string; bytes: Uint8Array }>;
const MAX_FIXTURE_AUDIO_BYTES = 1_000_000;
function admittedAudio(rawMessage: unknown, asset: SyntheticAudioAsset | undefined) {
  const parsed = plainAudioMessage.safeParse(rawMessage);
  if (!parsed.success || !asset || !(asset.bytes instanceof Uint8Array) ||
      asset.bytes.byteLength < 1 || asset.bytes.byteLength > MAX_FIXTURE_AUDIO_BYTES) return null;
  const media = parsed.data.audio;
  if (!safeId(media.id) || asset.mediaId !== media.id || asset.mimeType !== media.mime_type) return null;
  const bytes = Buffer.from(asset.bytes), digest = createHash("sha256").update(bytes).digest();
  // Require the exact documented representation, including padding; no
  // alternative digest encodings or self-selected hash from the fixture.
  if (digest.toString("base64") !== media.sha256) return null;
  return Object.freeze({ sourceRef: "wa-audio:" + createHash("sha256").update(media.id).digest("hex"),
    inline: Object.freeze({ base64: bytes.toString("base64"), mimeType: media.mime_type }) });
}
// Cloud API image descriptor: canonical base64 SHA-256; optional caption
// is authenticated in the same signed message. No URL is ever retrieved.
const plainImageMessage = z.strictObject({
  id: z.string(), from: z.string(), timestamp: z.string(), type: z.literal("image"),
  image: z.strictObject({ id: z.string(), mime_type: z.enum(["image/jpeg", "image/png"]),
    sha256: z.string().regex(/^[A-Za-z0-9+/]{43}=$/u), caption: z.string().optional(), url: z.string().optional() }),
});
export type SyntheticImageAsset = Readonly<{ mediaId: string; mimeType: string; bytes: Uint8Array }>;
function admittedImage(rawMessage: unknown, asset: SyntheticImageAsset | undefined) {
  const parsed = plainImageMessage.safeParse(rawMessage);
  if (!parsed.success || !asset || !(asset.bytes instanceof Uint8Array) ||
      asset.bytes.byteLength < 1 || asset.bytes.byteLength > 1_000_000) return null;
  const media = parsed.data.image;
  if (!safeId(media.id) || asset.mediaId !== media.id || asset.mimeType !== media.mime_type) return null;
  const bytes = Buffer.from(asset.bytes);
  if (createHash("sha256").update(bytes).digest("base64") !== media.sha256) return null;
  return Object.freeze({ sourceRef: "wa-image:" + createHash("sha256").update(media.id).digest("hex"),
    inline: Object.freeze({ base64: bytes.toString("base64"), mimeType: media.mime_type }),
    caption: media.caption ?? null });
}
function safeId(value: unknown, limit = 128): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= limit &&
    value.trim() === value && !/[\x00-\x1f\x7f]/u.test(value);
}
function positive(value: number) { return Number.isSafeInteger(value) && value > 0; }
function verifiedPayload(raw: Uint8Array, signature: string | null, key: Uint8Array) {
  if (!(raw instanceof Uint8Array) || raw.byteLength < 1 || raw.byteLength > MAX_SIGNED_BODY_BYTES ||
    !(key instanceof Uint8Array) || key.byteLength < 32 || key.byteLength > 128 ||
    typeof signature !== "string" || !/^sha256=[a-f0-9]{64}$/u.test(signature)) return null;
  const bytes = Buffer.from(raw), signingKey = Buffer.from(key);
  const digest = createHmac("sha256", signingKey).update(bytes).digest();
  if (!timingSafeEqual(digest, Buffer.from(signature.slice(7), "hex"))) return null;
  try {
    // Snapshot verified bytes; reject invalid UTF-8 (including a BOM).
    const decoded = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return JSON.parse(decoded) as unknown;
  } catch { return null; }
}
function validAt(value: Date, at: number) {
  return value instanceof Date && value.getTime() <= at;
}
type TextIngressDependencies = {
  now: Date; expectedChannelId: string; syntheticSigningKey: Uint8Array; maximumTextLength: number;
  findConnections: WhatsAppMaterialConnectionRepository["findMaterialActiveConnections"];
};
type MessageSelection = { mode: "explicit"; messageId: string } | { mode: "single_channel" };
export async function verifySignedWhatsAppText(input: SignedTextIngressInput, deps: TextIngressDependencies) {
  return verifySignedText(input, deps, { mode: "explicit", messageId: input.messageId });
}
export async function verifyCapturedWhatsAppText(handle: InactiveVerifiedHttpIngress, request: IncomingMessage, deps: TextIngressDependencies, syntheticAudio?: SyntheticAudioAsset, syntheticImage?: SyntheticImageAsset) {
  const captured = consumeInactiveHttpIngress(handle, request);
  if (!captured) return fail("invalid_ingress");
  return verifySignedText(captured, deps, { mode: "single_channel" }, syntheticAudio, syntheticImage);
}

async function verifySignedText(input: SignedBody, deps: TextIngressDependencies, selection: MessageSelection, syntheticAudio?: SyntheticAudioAsset, syntheticImage?: SyntheticImageAsset) {
  const at = deps.now.getTime();
  if (!positive(deps.maximumTextLength) || deps.maximumTextLength > 1_000_000) return fail("invalid_ingress");
  const monotonicNow = performance.now.bind(performance);
  const preparedAt = monotonicNow();
  const currentAt = () => at + Math.max(0, Math.floor(monotonicNow() - preparedAt));
  const channel = deps.expectedChannelId;
  const payload = verifiedPayload(input.rawBody, input.signature, deps.syntheticSigningKey);
  if (!payload || !safeId(channel) || !Number.isFinite(at) ||
      selection.mode === "explicit" && !safeId(selection.messageId)) return fail("invalid_ingress");
  const envelope = payload as { object?: unknown; entry?: Array<{ changes?: Array<{ field?: unknown; value?: { messages?: unknown[] } }> }> };
  if (envelope.object !== "whatsapp_business_account" || !Array.isArray(envelope.entry)) return fail("invalid_ingress");
  const indexed = extractIndexedWhatsAppWebhookMessages(payload);
  // The isolated HTTP lane admits exactly one canonical candidate for its
  // configured channel, selected only from authenticated bytes. It is not
  // a multi-message processing/replay policy.
  const inChannel = selection.mode === "single_channel" ?
    indexed.filter(item => item.message.channelPhoneNumberId === channel) : [];
  const messageId = selection.mode === "explicit" ? selection.messageId :
    inChannel.length === 1 ? inChannel[0].message.id : null;
  if (!safeId(messageId)) return fail("invalid_ingress");
  const selected = indexed.filter(item => item.message.id === messageId);
  // Duplicate provider ids anywhere in the actual hierarchy are ambiguous.
  if (selected.length !== 1) return fail("invalid_ingress");
  const message = selected[0].message;
  const change = envelope.entry[message.entryIndex]?.changes?.[message.changeIndex];
  if (change?.field !== "messages")
    return fail("invalid_ingress");
  if (message.channelPhoneNumberId !== channel || typeof message.from !== "string" ||
      !/^[1-9][0-9]{9,15}$/u.test(message.from) ||
      typeof message.timestamp !== "string" || !/^[1-9][0-9]{9}$/u.test(message.timestamp))
    return fail("invalid_ingress");
  const phone = message.from, occurredAt = Number(message.timestamp) * 1000;
  if (occurredAt > at) return fail("invalid_ingress");
  const rawMessage = change.value?.messages?.[message.messageIndex];
  const parsed = plainTextMessage.safeParse(rawMessage);
  const audio = parsed.success ? null : admittedAudio(rawMessage, syntheticAudio);
  const image = parsed.success ? null : admittedImage(rawMessage, syntheticImage);
  if (syntheticAudio && syntheticImage || !parsed.success && !audio && !image ||
      parsed.success && (syntheticAudio || syntheticImage)) return fail("media_authority_unavailable");
  const text = parsed.success ? parsed.data.text.body : null;
  const caption = image?.caption ?? null;
  if (caption !== null && (!caption.trim() || caption.length > deps.maximumTextLength ||
      Buffer.from(caption, "utf8").toString("utf8") !== caption)) return fail("invalid_ingress");
  if (text !== null && (!text.trim() || text.length > deps.maximumTextLength ||
      Buffer.from(text, "utf8").toString("utf8") !== text))
    return fail("invalid_ingress");

  const findConnections = deps.findConnections;
  let active: Awaited<ReturnType<WhatsAppMaterialConnectionRepository["findMaterialActiveConnections"]>>;
  try { active = structuredClone(await findConnections(phone)); }
  catch { return fail("connection_unavailable"); }
  // Legacy phone normalization may produce aliases but cannot establish
  // independent ownership. Require one active, exact registered number.
  if (!active || active.length !== 1 || !active[0] || active[0].phoneNumber !== phone ||
      active[0].status !== "active" || !positive(active[0].userId) || !positive(active[0].id) ||
      !validAt(active[0].createdAt, occurredAt) || !validAt(active[0].updatedAt, occurredAt))
    return fail("connection_unavailable");
  const ownerUserId = active[0].userId, connectionId = active[0].id;
  const grant: VerifiedInboundOriginGrant = Object.freeze({ kind: "verified-wa-inbound-origin" });
  const origin = Object.freeze({ userId: ownerUserId, connectionId, phoneNumber: phone, externalMessageId: messageId,
    text, ...(audio ? { audioMimeType: audio.inline.mimeType } : {}), ...(image ? { imageMimeType: image.inline.mimeType } : {}), occurredAtMs: occurredAt, connectionCreatedAtMs: active[0].createdAt.getTime(),
    connectionUpdatedAtMs: active[0].updatedAt.getTime() });
  // Only the signed-byte verifier can issue this one-shot in-process handle.
  // Never use a caller's plaintext/ids as a substitute for this authority.
  verifiedOrigins.set(grant, { phase: "fresh", read: () => Object.freeze({ ...origin, observedAtMs: currentAt() }) });
  return { status: "verified" as const, snapshot: Object.freeze({
    at, currentAt, channel, messageId, phone, occurredAt, text, audio, image, active, ownerUserId, connectionId, grant,
  }) };
}
