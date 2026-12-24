import fs from "node:fs";
import path from "node:path";
import { X509Certificate } from "node:crypto";

/** Which part of the identity provider's reply must carry its signature. Microsoft Entra signs the assertion unless told otherwise. */
export type SignedPart = "assertion" | "response" | "both";

/** Sign in with a Google account. The client secret stays in the environment and is never sent to the browser. */
export interface GoogleSso {
  clientId: string;
  clientSecret: string;
  callbackUrl: string;
  /** Domains that may sign in through Google, such as gmail.com. Lower case, without the @. */
  allowedDomains: string[];
}

export interface SsoSettings {
  enabled: boolean;
  /** Microsoft Entra (SAML) is configured. Google can be on without this. */
  saml: boolean;
  /** Sign in with Google. Null when that provider is off. */
  google: GoogleSso | null;
  /** This server's identifier at the identity provider (Entra: "Identifier (Entity ID)"). */
  entityId: string;
  /** Where the identity provider sends the signed reply (Entra: "Reply URL"). */
  callbackUrl: string;
  /** Who must have signed it (Entra: "Microsoft Entra Identifier", https://sts.windows.net/<tenant>/). */
  idpEntityId: string;
  /** Where to send a person to sign in (Entra: "Login URL"). */
  idpLoginUrl: string;
  /** The identity provider's signing certificates, as PEM. More than one is allowed, so a certificate can be replaced without a gap. */
  idpCerts: string[];
  signed: SignedPart;
  allowedDomains: string[];
  allowedEmails: string[];
  /** People who can see and manage everyone's records, not only their own. They need no entry in the allowed lists. Lower case. */
  admins: string[];
  /** Other sites that may make changes with the login cookie, such as the console's dev server (http://localhost:5174). The callback's own site is always allowed. */
  allowedOrigins: string[];
  sessionHours: number;
  sessionSecret: string;
  cookieSecure: boolean;
  /** Whether the bearer token (MOBILE_TRIGGER_TOKEN) still works, for the command line, scripts and the mobile trigger. */
  allowToken: boolean;
  /** Things worth saying at startup, such as a certificate that expires soon. */
  warnings: string[];
}

export const ssoOff: SsoSettings = {
  enabled: false,
  saml: false,
  google: null,
  entityId: "",
  callbackUrl: "",
  idpEntityId: "",
  idpLoginUrl: "",
  idpCerts: [],
  signed: "assertion",
  allowedDomains: [],
  allowedEmails: [],
  admins: [],
  allowedOrigins: [],
  sessionHours: 8,
  sessionSecret: "",
  cookieSecure: false,
  allowToken: true,
  warnings: [],
};

export const callbackPath = "/auth/saml/callback";
export const googleCallbackPath = "/auth/google/callback";

const text = (value: unknown) => String(value ?? "").trim();
// A list in the file, or a comma-separated one from an environment variable.
const list = (value: unknown) => (Array.isArray(value) ? value.map(text).filter(Boolean) : typeof value === "string" ? value.split(",").map(text).filter(Boolean) : []);
const isLoopback = (host: string) => host === "localhost" || host === "127.0.0.1" || host === "[::1]";

/**
 * Reads `server.sso` from agent.yaml. Every mistake is an error at startup, because a login that is quietly too open (or
 * too closed) is worse than one that does not start. Nothing is read when SSO is off.
 */
const turnedOn = (value: unknown) => value === true || String(value ?? "").trim().toLowerCase() === "true";

/** Reads `server.sso.google`. Null when Google sign-in is off. A mistake is an error at startup, the same as for Microsoft. */
function normalizeGoogle(raw: Record<string, any> | undefined, env: NodeJS.ProcessEnv): GoogleSso | null {
  if (!raw || !turnedOn(raw.enabled)) return null;
  const where = "agent.yaml server.sso.google";
  const clientId = text(raw.client_id);
  if (!clientId) throw new Error(`${where}.client_id is empty. Google sign-in is on, so it needs the OAuth client id.`);
  const secretName = text(raw.client_secret_env) || "GOOGLE_CLIENT_SECRET";
  const clientSecret = text(env[secretName]);
  if (clientSecret.length < 8) throw new Error(`Google sign-in needs ${secretName} in backend/.env: the OAuth client secret from Google Cloud.`);
  const callbackUrl = text(raw.callback_url);
  if (!callbackUrl) throw new Error(`${where}.callback_url is empty. Set it to the redirect URI registered for the OAuth client, ending with ${googleCallbackPath}.`);
  let callback: URL;
  try {
    callback = new URL(callbackUrl);
  } catch {
    throw new Error(`${where}.callback_url "${callbackUrl}" is not a web address.`);
  }
  if (callback.pathname !== googleCallbackPath) throw new Error(`${where}.callback_url must end with ${googleCallbackPath} (it is ${callback.pathname}). That is the path this server answers on.`);
  if (callback.protocol !== "https:" && !(callback.protocol === "http:" && isLoopback(callback.hostname))) throw new Error(`${where}.callback_url must be https. Plain http is allowed only for localhost.`);
  // Left out, a Gmail address may sign in. An empty list means only allowed_emails and admins, so one address can be named.
  const allowedDomains = (raw.allowed_domains === undefined ? ["gmail.com", "googlemail.com"] : list(raw.allowed_domains)).map((item) => item.toLowerCase().replace(/^@/, ""));
  for (const domain of allowedDomains) if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) throw new Error(`${where}.allowed_domains has "${domain}", which is not a domain such as gmail.com.`);
  return { clientId, clientSecret, callbackUrl, allowedDomains };
}

export function normalizeSso(raw: Record<string, any> | undefined, configDir: string, env: NodeJS.ProcessEnv = process.env, now = Date.now()): SsoSettings {
  // enabled may come from an environment variable (SSO_ENABLED=true), which arrives as text.
  const samlOn = Boolean(raw) && turnedOn(raw?.enabled);
  const google = normalizeGoogle(raw?.google, env);
  if (!samlOn && !google) return ssoOff;
  const where = "agent.yaml server.sso";
  const need = (key: string, value: string) => {
    if (!value) throw new Error(`${where}.${key} is empty. Single sign-on is on, so it needs this.`);
    return value;
  };

  const entityId = samlOn ? need("entity_id", text(raw?.entity_id)) : "";
  const idpEntityId = samlOn ? need("idp_entity_id", text(raw?.idp_entity_id)) : "";

  const callbackUrl = samlOn ? need("callback_url", text(raw?.callback_url)) : "";
  let callback: URL | undefined;
  if (samlOn) {
    try {
      callback = new URL(callbackUrl);
    } catch {
      throw new Error(`${where}.callback_url "${callbackUrl}" is not a web address.`);
    }
    if (callback.pathname !== callbackPath) throw new Error(`${where}.callback_url must end with ${callbackPath} (it is ${callback.pathname}). That is the path this server answers on.`);
    if (callback.protocol !== "https:" && !(callback.protocol === "http:" && isLoopback(callback.hostname))) throw new Error(`${where}.callback_url must be https. Plain http is allowed only for localhost.`);
  }

  const idpLoginUrl = samlOn ? need("idp_login_url", text(raw?.idp_login_url)) : "";
  if (samlOn && !/^https:\/\//i.test(idpLoginUrl)) throw new Error(`${where}.idp_login_url must be an https address.`);

  const signed = text(raw?.signed || "assertion").toLowerCase();
  if (samlOn && signed !== "assertion" && signed !== "response" && signed !== "both") throw new Error(`${where}.signed is "${signed}". Use assertion, response, or both.`);

  const certFiles = samlOn ? list(raw?.idp_certs) : [];
  if (samlOn && certFiles.length === 0) throw new Error(`${where}.idp_certs is empty. List the identity provider's signing certificate file (a .cer or .pem, relative to the config folder).`);
  const idpCerts: string[] = [];
  const warnings: string[] = [];
  for (const item of certFiles) {
    const file = path.resolve(configDir, item);
    let certificate: X509Certificate;
    try {
      // PEM or DER (Entra's "Raw" download is DER). A private key does not parse as a certificate, so one cannot be used by mistake.
      certificate = new X509Certificate(fs.readFileSync(file));
    } catch (error) {
      throw new Error(`${where}.idp_certs: ${file} is not a readable certificate (${error instanceof Error ? error.message.split("\n")[0] : String(error)}).`);
    }
    const expires = Date.parse(certificate.validTo);
    if (expires < now) throw new Error(`${where}.idp_certs: ${path.basename(file)} expired on ${certificate.validTo}. Download the current certificate from the identity provider.`);
    if (Date.parse(certificate.validFrom) > now) throw new Error(`${where}.idp_certs: ${path.basename(file)} is not valid until ${certificate.validFrom}.`);
    if (expires - now < 30 * 86_400_000) warnings.push(`The SSO signing certificate ${path.basename(file)} expires on ${certificate.validTo}. Add the new one to idp_certs before then.`);
    idpCerts.push(certificate.toString());
  }

  const allowedDomains = list(raw?.allowed_domains).map((item) => item.toLowerCase().replace(/^@/, ""));
  const allowedEmails = list(raw?.allowed_emails).map((item) => item.toLowerCase());
  const admins = list(raw?.admins).map((item) => item.toLowerCase());
  for (const email of admins) if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error(`${where}.admins has "${email}", which is not an email address.`);
  const googleDomains = google?.allowedDomains.length ?? 0;
  if (samlOn && allowedDomains.length === 0 && allowedEmails.length === 0 && admins.length === 0) throw new Error(`${where} needs allowed_domains or allowed_emails. With neither, nobody could sign in, and an open list is not a safe default.`);
  if (!samlOn && googleDomains === 0 && allowedEmails.length === 0 && admins.length === 0) throw new Error(`${where}.google needs allowed_domains, or server.sso needs allowed_emails. With neither, nobody could sign in.`);
  for (const domain of allowedDomains) if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) throw new Error(`${where}.allowed_domains has "${domain}", which is not a domain such as example.com.`);
  for (const email of allowedEmails) if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error(`${where}.allowed_emails has "${email}", which is not an email address.`);

  const allowedOrigins = list(raw?.allowed_origins).map((item) => {
    let origin: URL;
    try {
      origin = new URL(item);
    } catch {
      throw new Error(`${where}.allowed_origins has "${item}", which is not a web address such as http://localhost:5174.`);
    }
    if (origin.protocol !== "https:" && !(origin.protocol === "http:" && isLoopback(origin.hostname))) throw new Error(`${where}.allowed_origins "${item}" must be https. Plain http is allowed only for localhost.`);
    return origin.origin;
  });

  const sessionHours = raw?.session_hours === undefined ? 8 : Number(raw.session_hours);
  if (!Number.isFinite(sessionHours) || sessionHours < 1 || sessionHours > 72) throw new Error(`${where}.session_hours is "${raw?.session_hours}". Use 1 to 72.`);

  const secretName = text(raw?.session_secret_env) || "SSO_SESSION_SECRET";
  const sessionSecret = text(env[secretName]);
  if (sessionSecret.length < 32) throw new Error(`Single sign-on needs ${secretName} in backend/.env: a random string of at least 32 characters, used to sign the login cookie. Make one with: openssl rand -hex 32`);

  const googleCallback = google ? new URL(google.callbackUrl) : undefined;
  const httpsCallback = callback?.protocol === "https:" || googleCallback?.protocol === "https:";
  const secure = raw?.cookie_secure === undefined || raw?.cookie_secure === "auto" ? httpsCallback : raw?.cookie_secure === true;
  if ((callback?.protocol === "http:") || (googleCallback?.protocol === "http:")) warnings.push("Single sign-on is using plain http on localhost. That is fine to try it; use https anywhere else.");

  return {
    enabled: true,
    saml: samlOn,
    google,
    entityId,
    callbackUrl,
    idpEntityId,
    idpLoginUrl,
    idpCerts,
    signed: signed === "response" || signed === "both" ? signed : "assertion",
    allowedDomains,
    allowedEmails,
    admins,
    allowedOrigins,
    sessionHours,
    sessionSecret,
    cookieSecure: secure,
    allowToken: raw?.allow_token !== false,
    warnings,
  };
}
