export interface Button {
  id: string;
  title: string;
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface ConversationRef {
  serviceUrl: string;
  conversationId: string;
}

export class TeamsError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** The bot's messages are markdown: WhatsApp-style *bold* becomes **bold**, and a line break needs a blank line to show. */
export function toTeamsMarkdown(text: string): string {
  return text.replace(/(?<![*\w])\*(?=\S)([^*\n]*\S)\*(?![*\w])/g, "**$1**").replace(/\n/g, "\n\n").replace(/\n{3,}/g, "\n\n");
}

export const adaptiveCard = (text: string, buttons: Button[]) => ({
  type: "message",
  attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: { $schema: "http://adaptivecards.io/schemas/adaptive-card.json", type: "AdaptiveCard", version: "1.4", body: [{ type: "TextBlock", text: toTeamsMarkdown(text), wrap: true }], actions: buttons.map((button) => ({ type: "Action.Submit", title: button.title, data: { id: button.id } })) } }],
});

/** The few Bot Framework calls this agent makes: get a token, send a message, look up who someone is. */
export class TeamsClient {
  private token: { value: string; expires: number } | undefined;

  constructor(private readonly settings: { appId: string; appSecret: string; tenantId: string }, private readonly fetchFn: Fetch = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(15_000) }), private readonly clock: () => number = Date.now) {}

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expires - 60_000 > this.clock()) return this.token.value;
    const response = await this.fetchFn(`https://login.microsoftonline.com/${this.settings.tenantId}/oauth2/v2.0/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: this.settings.appId, client_secret: this.settings.appSecret, scope: "https://api.botframework.com/.default" }).toString(),
    });
    const payload = (await response.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string };
    if (!response.ok || !payload.access_token) throw new TeamsError(`Microsoft did not give the bot a token: ${payload.error_description?.split("\r")[0] ?? `HTTP ${response.status}`}`, response.status);
    this.token = { value: payload.access_token, expires: this.clock() + (payload.expires_in ?? 3000) * 1000 };
    return this.token.value;
  }

  private async call(ref: ConversationRef, path: string, init: { method: string; body?: unknown }): Promise<any> {
    const base = ref.serviceUrl.replace(/\/+$/, "");
    const response = await this.fetchFn(`${base}/v3/conversations/${encodeURIComponent(ref.conversationId)}${path}`, { method: init.method, headers: { Authorization: `Bearer ${await this.accessToken()}`, "Content-Type": "application/json" }, ...(init.body ? { body: JSON.stringify(init.body) } : {}) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new TeamsError(`Teams answered HTTP ${response.status}${payload?.error?.message ? `: ${payload.error.message}` : ""}`, response.status);
    return payload;
  }

  send(ref: ConversationRef, activity: Record<string, unknown>) {
    return this.call(ref, "/activities", { method: "POST", body: activity });
  }

  sendText(ref: ConversationRef, text: string) {
    return this.send(ref, { type: "message", textFormat: "markdown", text: toTeamsMarkdown(text) });
  }

  sendButtons(ref: ConversationRef, text: string, buttons: Button[]) {
    return this.send(ref, adaptiveCard(text, buttons));
  }

  /** Who a user is: the email and Entra object id of a member of a conversation. Activities carry only an opaque Teams id. */
  async member(ref: ConversationRef, userId: string): Promise<{ email: string; aadId: string; name: string }> {
    const member = await this.call(ref, `/members/${encodeURIComponent(userId)}`, { method: "GET" });
    return { email: String(member.email ?? member.userPrincipalName ?? "").toLowerCase(), aadId: String(member.objectId ?? "").toLowerCase(), name: String(member.name ?? "") };
  }
}
