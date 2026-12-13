import crypto from "node:crypto";

import type { GoogleSso } from "./settings.js";
import type { Identity } from "./saml.js";

const tokenUrl = "https://oauth2.googleapis.com/token";
const certsUrl = "https://www.googleapis.com/oauth2/v3/certs";
const loginUrl = "https://accounts.google.com/o/oauth2/v2/auth";
const issuers = new Set(["https://accounts.google.com", "accounts.google.com"]);

export interface GoogleClient {
  /** The address to send a person to. state and nonce come back inside the identity token. */
  loginUrl(state: string, nonce: string): string;
  /** Who the authorization code belongs to. Throws when Google, the signature, or the token's claims are wrong. */
  identify(code: string, nonce: string): Promise<Identity>;
}

/** A published RSA key. `kid` is how a token names the key that signed it. */
interface SigningKey {
  kty?: string;
  kid?: string;
  n?: string;
  e?: string;
  alg?: string;
  use?: string;
  [prop: string]: unknown;
}

interface TokenCheck {
  clientId: string;
  nonce: string;
  certs: SigningKey[];
  now?: number;
}

/** Checks a Google identity token against keys Google published. Exported so a test can sign one with its own key. */
export function verifyGoogleIdToken(token: string, options: TokenCheck): Identity {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("The identity token is not a JWT.");
  let header: { alg?: string; kid?: string };
  let payload: Record<string, unknown>;
  try {
    header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as { alg?: string; kid?: string };
    payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    throw new Error("The identity token could not be read.");
  }
  // Anything other than RS256 is refused before the signature is checked, so a token cannot pick its own algorithm.
  if (header.alg !== "RS256" || !header.kid) throw new Error("The identity token is not signed the way Google signs them.");
  const jwk = options.certs.find((item) => item.kid === header.kid && item.kty === "RSA");
  if (!jwk) throw new Error("The identity token was signed with a key Google did not publish.");
  const key = crypto.createPublicKey({ key: jwk as crypto.JsonWebKey, format: "jwk" });
  const signature = Buffer.from(parts[2], "base64url");
  if (!crypto.verify("sha256", Buffer.from(`${parts[0]}.${parts[1]}`), key, signature)) throw new Error("The identity token's signature is not valid.");

  const now = options.now ?? Math.floor(Date.now() / 1000);
  const exp = Number(payload.exp);
  const iat = Number(payload.iat);
  if (!Number.isFinite(exp) || exp < now - 60) throw new Error("The identity token has expired.");
  if (!Number.isFinite(iat) || iat > now + 60) throw new Error("The identity token is not valid yet.");
  if (!issuers.has(String(payload.iss ?? ""))) throw new Error("The identity token is not from Google.");
  const audience = payload.aud;
  const audiences = Array.isArray(audience) ? audience.map(String) : [String(audience ?? "")];
  if (!audiences.includes(options.clientId)) throw new Error("The identity token is for a different application.");
  if (String(payload.nonce ?? "") !== options.nonce) throw new Error("The identity token is for a different sign-in.");
  if (payload.email_verified !== true && payload.email_verified !== "true") throw new Error("The Google account's email is not verified.");
  const email = String(payload.email ?? "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("The Google account did not include an email address.");
  const name = String(payload.name ?? "").trim();
  return { email, name: name && name.toLowerCase() !== email ? name : email.split("@")[0] };
}

/** The Google sign-in. The authorization code is exchanged for an identity token, and that token is checked here. */
export function createGoogleClient(settings: GoogleSso): GoogleClient {
  let cached: { certs: SigningKey[]; until: number } | null = null;
  const certs = async () => {
    if (cached && cached.until > Date.now()) return cached.certs;
    const response = await fetch(certsUrl, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`Google's signing keys could not be read (${response.status}).`);
    const payload = (await response.json()) as { keys?: SigningKey[] };
    const keys = (payload.keys ?? []).filter((item) => item.kty === "RSA" && item.kid && item.n && item.e);
    if (keys.length === 0) throw new Error("Google's signing keys were empty.");
    cached = { certs: keys, until: Date.now() + 60 * 60_000 };
    return keys;
  };
  return {
    loginUrl(state, nonce) {
      const url = new URL(loginUrl);
      url.searchParams.set("client_id", settings.clientId);
      url.searchParams.set("redirect_uri", settings.callbackUrl);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("scope", "openid email profile");
      url.searchParams.set("state", state);
      url.searchParams.set("nonce", nonce);
      url.searchParams.set("prompt", "select_account");
      return url.toString();
    },
    async identify(code, nonce) {
      const response = await fetch(tokenUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams({ code, client_id: settings.clientId, client_secret: settings.clientSecret, redirect_uri: settings.callbackUrl, grant_type: "authorization_code" }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error(`Google refused the sign-in code (${response.status}).`);
      const payload = (await response.json()) as { id_token?: string };
      if (!payload.id_token) throw new Error("Google did not return an identity token.");
      return verifyGoogleIdToken(payload.id_token, { clientId: settings.clientId, nonce, certs: await certs() });
    },
  };
}
