/** Canonical transport hierarchy extraction, without configuration, storage or provider lookup. */
export type WhatsAppWebhookMessage = {
  id?: string;
  from?: string;
  channelPhoneNumberId?: string;
  channelDisplayPhoneNumber?: string;
  timestamp?: string;
  type?: string;
  text?: { body?: string };
  image?: { id?: string; mime_type?: string; caption?: string };
  audio?: { id?: string; mime_type?: string };
  interactive?: {
    type?: "button_reply" | "list_reply";
    button_reply?: { id?: string; title?: string };
    list_reply?: { id?: string; title?: string; description?: string };
  };
};

export type ExtractedWhatsAppWebhookMessage = WhatsAppWebhookMessage & {
  entryIndex: number;
  changeIndex: number;
  messageIndex: number;
};

export type IndexedWhatsAppWebhookMessage = {
  key: string;
  message: ExtractedWhatsAppWebhookMessage;
};

export function extractWhatsAppWebhookMessages(payload: unknown): ExtractedWhatsAppWebhookMessage[] {
  const entries = Array.isArray((payload as any)?.entry) ? (payload as any).entry : [];
  return entries.flatMap((entry: any, entryIndex: number) =>
    Array.isArray(entry?.changes)
      ? entry.changes.flatMap((change: any, changeIndex: number) => {
          const messages = Array.isArray(change?.value?.messages) ? change.value.messages : [];
          return messages.map((message: WhatsAppWebhookMessage, messageIndex: number) => ({
            ...message,
            entryIndex,
            changeIndex,
            messageIndex,
            channelPhoneNumberId: change?.value?.metadata?.phone_number_id,
            channelDisplayPhoneNumber: change?.value?.metadata?.display_phone_number,
          }));
        })
      : [],
  );
}

export function extractIndexedWhatsAppWebhookMessages(payload: unknown): IndexedWhatsAppWebhookMessage[] {
  return extractWhatsAppWebhookMessages(payload).map(message => ({
    key: getExtractedWhatsAppMessageKey(message),
    message,
  }));
}

export function getExtractedWhatsAppMessageKey(message: Pick<ExtractedWhatsAppWebhookMessage, "entryIndex" | "changeIndex" | "messageIndex">) {
  return `${message.entryIndex}:${message.changeIndex}:${message.messageIndex}`;
}
