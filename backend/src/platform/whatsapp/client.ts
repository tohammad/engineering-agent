import type { WhatsappSettings } from "./settings.js";

export interface Button {
  id: string;
  /** At most 20 characters: WhatsApp cuts it off. */
  title: string;
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export class WhatsappError extends Error {
  constructor(message: string, readonly status: number, readonly code?: number) {
    super(message);
  }
}

const graph = "https://graph.facebook.com/v21.0";

/** The few calls to the WhatsApp Cloud API this agent makes. `fetchFn` is replaced in tests. */
export class WhatsappClient {
  constructor(private readonly settings: Pick<WhatsappSettings, "accessToken" | "phoneNumberId">, private readonly fetchFn: Fetch = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(15_000) })) {}

  private async call(path: string, body: unknown): Promise<unknown> {
    const response = await this.fetchFn(`${graph}/${this.settings.phoneNumberId}/${path}`, { method: "POST", headers: { Authorization: `Bearer ${this.settings.accessToken}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const payload = (await response.json().catch(() => ({}))) as { error?: { message?: string; code?: number } };
    if (!response.ok) throw new WhatsappError(payload.error?.message ?? `WhatsApp answered HTTP ${response.status}`, response.status, payload.error?.code);
    return payload;
  }

  sendText(to: string, text: string) {
    return this.call("messages", { messaging_product: "whatsapp", to, type: "text", text: { body: text.slice(0, 4000), preview_url: false } });
  }

  /** A message with up to three reply buttons. The person's tap comes back as a button reply with the same id. */
  sendButtons(to: string, text: string, buttons: Button[]) {
    return this.call("messages", {
      messaging_product: "whatsapp",
      to,
      type: "interactive",
      interactive: { type: "button", body: { text: text.slice(0, 1000) }, action: { buttons: buttons.slice(0, 3).map((button) => ({ type: "reply", reply: { id: button.id.slice(0, 256), title: button.title.slice(0, 20) } })) } },
    });
  }

  sendTemplate(to: string, name: string, language: string, params: string[] = []) {
    return this.call("messages", { messaging_product: "whatsapp", to, type: "template", template: { name, language: { code: language }, ...(params.length ? { components: [{ type: "body", parameters: params.map((text) => ({ type: "text", text: text.slice(0, 1000) })) }] } : {}) } });
  }

  /** The bytes of a voice note or other media a person sent. */
  async download(mediaId: string): Promise<{ data: Uint8Array; mime: string }> {
    const headers = { Authorization: `Bearer ${this.settings.accessToken}` };
    const meta = await this.fetchFn(`${graph}/${mediaId}`, { headers });
    const info = (await meta.json().catch(() => ({}))) as { url?: string; mime_type?: string };
    if (!meta.ok || !info.url) throw new WhatsappError("The voice note could not be found.", meta.status);
    const file = await this.fetchFn(info.url, { headers });
    if (!file.ok) throw new WhatsappError("The voice note could not be downloaded.", file.status);
    return { data: new Uint8Array(await file.arrayBuffer()), mime: info.mime_type ?? "audio/ogg" };
  }
}

/** Errors that mean the 24-hour window is closed, so only an approved template can be sent. */
export const outsideWindow = (error: unknown) => error instanceof WhatsappError && (error.code === 131047 || error.code === 131026 || error.code === 131049);
