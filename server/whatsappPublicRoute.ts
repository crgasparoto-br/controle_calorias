import express, { type Express, type RequestHandler } from "express";
import { randomUUID } from "node:crypto";
import { PAYLOAD_LIMITS } from "./_core/rateLimit";
import { resolveWhatsAppWebhookCorrelation } from "./modules/whatsapp/webhookCorrelation";
import { safeLogDetail } from "./privacy";
import { handleWhatsAppPersistentContextWebhook } from "./whatsappPersistentContextWebhook";
import { bindInactiveVerifiedHttpIngress, type InactiveVerifiedHttpIngress } from "./modules/whatsapp/verifiedTextIngress";

export type WhatsAppPublicRouteOptions = {
  observeIngress?: RequestHandler;
  webhookRateLimit: RequestHandler;
  runtimeBootId: string;
  runtimeCommit?: string | null;
  /** Only the explicit isolated handler composition captures signed raw
   * JSON. Production registration omits this one-shot handle. */
  inactiveVerifiedIngress?: InactiveVerifiedHttpIngress;
  handle?: (
    req: express.Request,
    res: express.Response
  ) => Promise<unknown> | unknown;
};

export function createWhatsAppIngressObserver(
  runtimeBootId: string
): RequestHandler {
  return (req, res, next) => {
    const ingressId = randomUUID();
    res.locals.whatsappIngressId = ingressId;
    console.info("[WhatsAppWebhook] ingress_received", {
      bootId: runtimeBootId,
      ingressId,
      state: "request_reached_runtime",
      method: req.method,
      contentLength: req.get("content-length") ?? null,
    });
    next();
  };
}

export function registerWhatsAppPublicPostRoute(
  app: Express,
  options: WhatsAppPublicRouteOptions
) {
  const observeIngress =
    options.observeIngress ??
    createWhatsAppIngressObserver(options.runtimeBootId);
  const handle = options.handle ?? handleWhatsAppPersistentContextWebhook;
  if (options.inactiveVerifiedIngress && !options.handle)
    throw new TypeError("inactive HTTP ingress requires explicit isolated handler");
  const parseJson = options.inactiveVerifiedIngress ?
    express.json({ limit: PAYLOAD_LIMITS.webhookJson, inflate: false,
      verify: bindInactiveVerifiedHttpIngress(options.inactiveVerifiedIngress) }) :
    express.json({ limit: PAYLOAD_LIMITS.webhookJson });

  app.post(
    "/api/whatsapp/webhook",
    observeIngress,
    options.webhookRateLimit,
    parseJson,
    express.urlencoded({
      limit: PAYLOAD_LIMITS.webhookJson,
      extended: true,
    }),
    (req, res) => {
      const runtimeCommit =
        options.runtimeCommit?.match(/^[0-9a-f]{40}$/iu)?.[0];
      res.setHeader("x-runtime-commit", runtimeCommit ?? "unavailable");
      const originalInboundTextByMessageId = new Map<string, string>();
      for (const entry of Array.isArray(req.body?.entry)
        ? req.body.entry
        : []) {
        for (const change of Array.isArray(entry?.changes)
          ? entry.changes
          : []) {
          for (const message of Array.isArray(change?.value?.messages)
            ? change.value.messages
            : []) {
            if (typeof message?.id !== "string") continue;
            const originalText =
              message.text?.body?.trim() || message.image?.caption?.trim();
            if (originalText)
              originalInboundTextByMessageId.set(message.id, originalText);
          }
        }
      }
      (req as any).__originalInboundTextByMessageId =
        originalInboundTextByMessageId;
      const correlation = resolveWhatsAppWebhookCorrelation(req.body);
      console.info("[WhatsAppWebhook] lifecycle_dispatch", {
        bootId: options.runtimeBootId,
        ingressId: res.locals.whatsappIngressId ?? null,
        state: "request_entering_lifecycle",
        ...correlation,
      });
      void Promise.resolve(handle(req, res)).catch(error => {
        console.error("[WhatsAppWebhook] Request failed", {
          bootId: options.runtimeBootId,
          ingressId: res.locals.whatsappIngressId ?? null,
          state: "lifecycle_failed_retryable",
          ...correlation,
          error: safeLogDetail(error),
        });
        if (!res.headersSent) {
          res.status(503).json({ ok: false, retry: true });
        }
      });
    }
  );
}
