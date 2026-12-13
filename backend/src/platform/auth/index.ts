import crypto from "node:crypto";
import type http from "node:http";

import { createGoogleClient, type GoogleClient } from "./google.js";
import { createSamlClient, isAllowed, type Identity, type SamlClient } from "./saml.js";
import { clearSessionCookieHeader, parseCookies, sessionCookie, sessionCookieHeader, signSession, verifySession, type Session } from "./session.js";
import { callbackPath, ssoOff, type SsoSettings } from "./settings.js";

export { callbackPath, normalizeSso, ssoOff, type SsoSettings } from "./settings.js";

/** An application a person can choose to work in. Only the id and the name are shown before anyone is signed in. */
export interface AuthApplication {
  id: string;
  name: string;
}

/** Who a request is from. Used to say who started a run, accepted a scenario, or published a draft. */
export interface Principal {
  /** An email address for a person who signed in; "token" for a caller using the bearer token; "console" when the server is open. */
  id: string;
  name: string;
  via: "sso" | "token" | "open";
  /** Whether this caller can see and manage everyone's records. A person is an admin only when listed in server.sso.admins; the bearer token and an open server (one shared identity) are admins, since nobody can be told apart there. */
  admin: boolean;
  /** The application this person is working in. What they start is kept against them, for this application. Absent until they choose one. */
  applicationId?: string;
}

export type Authorization = { principal: Principal } | { status: 401 | 403; error: string };

const loginCookie = "ea_login";
const loginMinutes = 10;
const unsafeMethods = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const same = (a: string, b: string) => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
};

/** A page for the browser. Everything shown is escaped, and the page may not load anything or run anything. */
function page(response: http.ServerResponse, status: number, title: string, body: string, headers: Record<string, string | string[]> = {}) {
  response.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    ...headers,
  });
  response.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;color:#1b2430}a{color:#0b5fff}</style>${body}`);
}

export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

/** A place to go after signing in: a path on this site and nothing else, so a link cannot send a person elsewhere. */
export function safeNext(value: string | null | undefined) {
  const next = String(value ?? "").trim();
  if (!next.startsWith("/") || next.startsWith("//") || next.includes("\\") || /[\r\n\0]/.test(next) || next.length > 300) return "/";
  try {
    const parsed = new URL(next, "http://placeholder.invalid");
    if (parsed.origin !== "http://placeholder.invalid") return "/";
  } catch {
    return "/";
  }
  return next.startsWith("/auth/") ? "/" : next;
}

function readJson(request: http.IncomingMessage, limit = 32_768) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("The request is too large."));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text) return resolve({});
      try {
        const value = JSON.parse(text) as unknown;
        if (!value || typeof value !== "object" || Array.isArray(value)) reject(new Error("The request was not understood."));
        else resolve(value as Record<string, unknown>);
      } catch {
        reject(new Error("The request was not understood."));
      }
    });
    request.on("error", reject);
  });
}

function readForm(request: http.IncomingMessage, limit = 512 * 1024) {
  return new Promise<Record<string, string>>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("The sign-in reply is too large."));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString("utf8")))));
    request.on("error", reject);
  });
}

/**
 * Who may use the agent. Without single sign-on it is what it always was: the bearer token, or open when none is set.
 * With it, a person signs in at Microsoft and gets a signed cookie; the token still works for scripts if allowed.
 */
export class Auth {
  private readonly pending = new Map<string, { next: string; expires: number; applicationId: string; nonce: string }>();
  private readonly origin: string;
  private readonly origins: Set<string>;

  constructor(
    readonly settings: SsoSettings,
    private readonly token: string,
    private readonly saml: SamlClient | undefined,
    private readonly log: (line: string) => void = () => {},
    private readonly applications: AuthApplication[] = [],
    private readonly google: GoogleClient | undefined = undefined
  ) {
    const callback = settings.saml ? settings.callbackUrl : settings.google?.callbackUrl ?? "";
    this.origin = settings.enabled && callback ? new URL(callback).origin : "";
    const origins = settings.enabled ? [this.origin, ...settings.allowedOrigins] : [];
    if (settings.google) origins.push(new URL(settings.google.callbackUrl).origin);
    this.origins = new Set(origins.filter(Boolean));
  }

  static create(settings: SsoSettings, token: string, log?: (line: string) => void, applications: AuthApplication[] = []) {
    return new Auth(settings, token, settings.saml ? createSamlClient(settings) : undefined, log, applications, settings.google ? createGoogleClient(settings.google) : undefined);
  }

  get enabled() {
    return this.settings.enabled;
  }

  /** What the sign-in screen needs to know before anyone is signed in. */
  publicConfig() {
    const tokenAllowed = Boolean(this.token) && (!this.settings.enabled || this.settings.allowToken);
    return {
      sso: this.settings.saml,
      google: Boolean(this.settings.google),
      token: tokenAllowed,
      open: !this.settings.enabled && !this.token,
      applications: this.applications.map((app) => ({ id: app.id, name: app.name })),
    };
  }

  /** A known application id, or "" when none was named. Unknown ids are refused by the caller. */
  private knownApplication(value: string) {
    const id = value.trim();
    if (!id) return "";
    return this.applications.some((app) => app.id === id) ? id : "";
  }

  private bearer(request: http.IncomingMessage) {
    const header = request.headers.authorization ?? "";
    return header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
  }

  /** The person or caller behind a request, or a reason it is refused. */
  authorize(request: http.IncomingMessage): Authorization {
    const given = this.bearer(request);
    if (this.token && given && same(given, this.token) && (!this.settings.enabled || this.settings.allowToken)) return { principal: { id: "token", name: "API token", via: "token", admin: true } };
    if (this.settings.enabled) {
      const session = verifySession(parseCookies(request.headers.cookie)[sessionCookie], this.settings.sessionSecret);
      if (!session) return { status: 401, error: "Unauthorized" };
      // The login can be taken away: a person who is no longer on the list loses access at once, not when the cookie runs out.
      if (!this.stillAllowed(session.email)) return { status: 403, error: "You are not allowed to use this agent." };
      // A cookie is sent by the browser on its own, so a page on another site could use it. Reading is harmless; a change is only accepted from this site.
      if (unsafeMethods.has(request.method ?? "GET") && !this.origins.has(String(request.headers.origin ?? ""))) return { status: 403, error: "Cross-site request refused." };
      const applicationId = session.applicationId && this.knownApplication(session.applicationId) ? session.applicationId : "";
      return { principal: { id: session.email, name: session.name, via: "sso", admin: this.settings.admins.includes(session.email.trim().toLowerCase()), ...(applicationId ? { applicationId } : {}) } };
    }
    if (!this.token) return { principal: { id: "console", name: "Console", via: "open", admin: true } };
    return { status: 401, error: "Unauthorized" };
  }

  private sweep(now = Date.now()) {
    for (const [state, item] of this.pending) if (item.expires < now) this.pending.delete(state);
    // A flood of sign-in starts cannot grow this without limit.
    while (this.pending.size > 2000) this.pending.delete(this.pending.keys().next().value as string);
  }

  /** Microsoft's list, or a domain Google sign-in allows (a Gmail address). */
  private stillAllowed(email: string) {
    if (isAllowed(email, this.settings)) return true;
    const domain = email.trim().toLowerCase().split("@")[1] ?? "";
    return Boolean(domain && this.settings.google?.allowedDomains.includes(domain));
  }

  /** The application named on a sign-in, or a reason it cannot be used. An empty choice is allowed; the console asks afterwards. */
  private chosenApplication(value: string | null): { id: string } | { error: string } {
    const raw = String(value ?? "").trim();
    if (!raw) return { id: "" };
    if (!this.knownApplication(raw)) return { error: "That application is not on this agent." };
    return { id: raw };
  }

  private loginBind(state: string) {
    if (!this.settings.cookieSecure) return {};
    // The cookie must be sent when the identity provider calls back from another site, which is why it is SameSite=None.
    return { "Set-Cookie": `${loginCookie}=${state}; Path=/auth; HttpOnly; Secure; SameSite=None; Max-Age=${loginMinutes * 60}` };
  }

  /** Starts a sign-in and remembers where to come back, and which application was chosen. */
  private remember(url: URL) {
    const chosen = this.chosenApplication(url.searchParams.get("app"));
    if ("error" in chosen) return chosen;
    const state = crypto.randomBytes(16).toString("hex");
    const nonce = crypto.randomBytes(16).toString("hex");
    this.sweep();
    this.pending.set(state, { next: safeNext(url.searchParams.get("next")), expires: Date.now() + loginMinutes * 60_000, applicationId: chosen.id, nonce });
    return { state, nonce };
  }

  private finish(response: http.ServerResponse, identity: Identity, started: { next: string; applicationId: string }, provider: string) {
    if (!this.stillAllowed(identity.email)) {
      this.log(`SSO: ${identity.email} signed in at ${provider} but is not on the allowed list. Refused.`);
      page(response, 403, "Not allowed", `<h1>You are not allowed in</h1><p>${escapeHtml(identity.email)} signed in correctly, but is not allowed to use this agent. Ask an administrator to add you.</p><p><a href="/">Back</a></p>`, { "Set-Cookie": [clearSessionCookieHeader(this.settings.cookieSecure)] });
      return;
    }
    const now = Math.floor(Date.now() / 1000);
    const maxAge = Math.round(this.settings.sessionHours * 3600);
    const applicationId = started.applicationId && this.knownApplication(started.applicationId) ? started.applicationId : "";
    const value = signSession({ email: identity.email, name: identity.name, iat: now, exp: now + maxAge, ...(applicationId ? { applicationId } : {}) }, this.settings.sessionSecret);
    const appName = this.applications.find((app) => app.id === applicationId)?.name;
    this.log(`SSO: ${identity.email} signed in with ${provider}${appName ? ` for ${appName}` : ""}.`);
    // A page that moves on by itself, not a redirect: the browser treats a redirect after a post from another site as still
    // coming from that site, and would not send the new cookie on it.
    const next = escapeHtml(started.next);
    const who = appName ? `${identity.email}, working in ${appName}` : identity.email;
    page(response, 200, "Signed in", `<meta http-equiv="refresh" content="0;url=${next}"><p>Signed in as ${escapeHtml(who)}. <a href="${next}">Continue</a></p>`, { "Set-Cookie": [sessionCookieHeader(value, maxAge, this.settings.cookieSecure), `${loginCookie}=; Path=/auth; HttpOnly; Secure; SameSite=None; Max-Age=0`] });
  }

  private takePending(state: string, request: http.IncomingMessage) {
    const started = this.pending.get(state);
    this.pending.delete(state);
    if (!started || started.expires < Date.now()) throw new Error("The sign-in was not started here, or it took too long.");
    if (this.settings.cookieSecure && parseCookies(request.headers.cookie)[loginCookie] !== state) throw new Error("The sign-in was started in a different browser.");
    return started;
  }

  /** The /auth/* routes. Returns false for a path that is not one of them. */
  async handle(request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
    if (!url.pathname.startsWith("/auth/")) return false;
    const json = (status: number, payload: unknown, headers: Record<string, string | string[]> = {}) => {
      response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers });
      response.end(JSON.stringify(payload));
    };
    if (request.method === "GET" && url.pathname === "/auth/config") {
      json(200, this.publicConfig());
      return true;
    }
    if (!this.settings.enabled) {
      json(404, { error: "Single sign-on is not turned on." });
      return true;
    }

    if (request.method === "GET" && url.pathname === "/auth/login") {
      if (!this.saml) {
        page(response, 404, "Sign-in unavailable", "<h1>Microsoft sign-in is not turned on</h1><p>Use Google, or ask an administrator to turn Microsoft sign-in on.</p>");
        return true;
      }
      const started = this.remember(url);
      if ("error" in started) {
        page(response, 400, "Choose an application", `<h1>${escapeHtml(started.error)}</h1><p><a href="/">Back</a></p>`);
        return true;
      }
      try {
        const target = await this.saml.loginUrl(started.state);
        response.writeHead(302, { Location: target, "Cache-Control": "no-store", ...this.loginBind(started.state) });
        response.end();
      } catch (error) {
        this.pending.delete(started.state);
        this.log(`SSO: could not start a sign-in: ${error instanceof Error ? error.message : String(error)}`);
        page(response, 500, "Sign-in unavailable", "<h1>Sign-in is not available</h1><p>The agent could not start the sign-in. An administrator can see why in the server log.</p>");
      }
      return true;
    }

    if (request.method === "GET" && url.pathname === "/auth/google/login") {
      if (!this.google) {
        page(response, 404, "Sign-in unavailable", "<h1>Google sign-in is not turned on</h1><p>Ask an administrator to set the Google client id and secret.</p>");
        return true;
      }
      const started = this.remember(url);
      if ("error" in started) {
        page(response, 400, "Choose an application", `<h1>${escapeHtml(started.error)}</h1><p><a href="/">Back</a></p>`);
        return true;
      }
      response.writeHead(302, { Location: this.google.loginUrl(started.state, started.nonce), "Cache-Control": "no-store", ...this.loginBind(started.state) });
      response.end();
      return true;
    }

    if (request.method === "POST" && url.pathname === callbackPath) {
      if (!this.saml) {
        json(404, { error: "Microsoft sign-in is not turned on." });
        return true;
      }
      try {
        const form = await readForm(request);
        const started = this.takePending(String(form.RelayState ?? ""), request);
        const identity = await this.saml.identify({ SAMLResponse: String(form.SAMLResponse ?? ""), RelayState: String(form.RelayState ?? "") });
        this.finish(response, identity, started, "Microsoft");
      } catch (error) {
        // What went wrong goes to the log, not to the page: it can name the certificate or the issuer.
        this.log(`SSO: sign-in refused: ${error instanceof Error ? error.message : String(error)}`);
        page(response, 401, "Sign-in failed", `<h1>Sign-in failed</h1><p>The reply from Microsoft could not be accepted. <a href="/auth/login">Try again</a>. If it keeps happening, an administrator can see why in the server log.</p>`);
      }
      return true;
    }

    if (request.method === "GET" && url.pathname === "/auth/google/callback") {
      if (!this.google) {
        json(404, { error: "Google sign-in is not turned on." });
        return true;
      }
      try {
        if (url.searchParams.get("error")) throw new Error(`Google returned ${url.searchParams.get("error")}.`);
        const started = this.takePending(url.searchParams.get("state") ?? "", request);
        const code = url.searchParams.get("code") ?? "";
        if (!code) throw new Error("Google did not return a sign-in code.");
        const identity = await this.google.identify(code, started.nonce);
        this.finish(response, identity, started, "Google");
      } catch (error) {
        this.log(`SSO: Google sign-in refused: ${error instanceof Error ? error.message : String(error)}`);
        page(response, 401, "Sign-in failed", `<h1>Sign-in failed</h1><p>The reply from Google could not be accepted. <a href="/auth/google/login">Try again</a>. If it keeps happening, an administrator can see why in the server log.</p>`);
      }
      return true;
    }

    if (request.method === "POST" && url.pathname === "/auth/application") {
      if (!this.origins.has(String(request.headers.origin ?? ""))) {
        json(403, { error: "Cross-site request refused." });
        return true;
      }
      const session = verifySession(parseCookies(request.headers.cookie)[sessionCookie], this.settings.sessionSecret);
      if (!session || !this.stillAllowed(session.email)) {
        json(401, { error: "Sign in to continue." });
        return true;
      }
      try {
        const body = await readJson(request);
        const chosen = this.chosenApplication(typeof body.applicationId === "string" ? body.applicationId : "");
        if ("error" in chosen || !chosen.id) {
          json(400, { error: "error" in chosen ? chosen.error : "Choose an application." });
          return true;
        }
        // The application is chosen once per sign-in and kept until sign-out, so everything in a session works on one application.
        if (session.applicationId && this.knownApplication(session.applicationId) && session.applicationId !== chosen.id) {
          json(409, { error: "This sign-in is for another application. Sign out and choose the application when you sign in again." });
          return true;
        }
        const now = Math.floor(Date.now() / 1000);
        const maxAge = Math.max(1, session.exp - now);
        const next: Session = { email: session.email, name: session.name, iat: session.iat, exp: session.exp, applicationId: chosen.id };
        json(200, { applicationId: chosen.id }, { "Set-Cookie": sessionCookieHeader(signSession(next, this.settings.sessionSecret), maxAge, this.settings.cookieSecure) });
      } catch (error) {
        json(400, { error: error instanceof Error ? error.message : "That application could not be saved." });
      }
      return true;
    }

    if (request.method === "POST" && url.pathname === "/auth/logout") {
      if (!this.origins.has(String(request.headers.origin ?? ""))) {
        json(403, { error: "Cross-site request refused." });
        return true;
      }
      json(200, { ok: true }, { "Set-Cookie": clearSessionCookieHeader(this.settings.cookieSecure) });
      return true;
    }

    json(404, { error: "Not found" });
    return true;
  }
}

/** The auth for a configuration. */
export function createAuth(settings: SsoSettings | undefined, token: string, log?: (line: string) => void, applications: AuthApplication[] = []) {
  return Auth.create(settings ?? ssoOff, token, log, applications);
}
