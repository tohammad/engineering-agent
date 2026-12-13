import crypto from "node:crypto";

export interface Jwk {
  kid: string;
  kty: string;
  n: string;
  e: string;
}

type Fetch = (url: string) => Promise<Response>;

const keysUrl = "https://login.botframework.com/v1/.well-known/keys";
let cache: { at: number; keys: Jwk[] } | undefined;

async function signingKeys(fetchFn: Fetch, now: number, fresh = false): Promise<Jwk[]> {
  if (!fresh && cache && now - cache.at < 24 * 3_600_000) return cache.keys;
  const response = await fetchFn(keysUrl);
  if (!response.ok) throw new Error(`The Bot Framework signing keys could not be fetched (HTTP ${response.status}).`);
  const keys = ((await response.json()) as { keys?: Jwk[] }).keys ?? [];
  cache = { at: now, keys };
  return keys;
}

const decode = (part: string) => Buffer.from(part, "base64url");

/**
 * Checks the token Microsoft's Bot Service puts on every message it sends us: a JWT signed by the Bot Framework's keys, for our app
 * id, from the Bot Framework as issuer, not expired, and for the same service address the message names. Anything else is refused.
 * Returns why it was refused, or null when it is good.
 */
export async function botTokenProblem(authorization: string | undefined, appId: string, serviceUrl: string, fetchFn: Fetch = fetch, now = Date.now()): Promise<string | null> {
  if (!appId) return "The bot has no app id.";
  const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : "";
  const parts = token.split(".");
  if (parts.length !== 3) return "No bearer token.";
  let header: { alg?: string; kid?: string };
  let claims: { iss?: string; aud?: string; exp?: number; nbf?: number; serviceurl?: string };
  try {
    header = JSON.parse(decode(parts[0]).toString("utf8"));
    claims = JSON.parse(decode(parts[1]).toString("utf8"));
  } catch {
    return "The token is not readable.";
  }
  if (header.alg !== "RS256" || !header.kid) return "The token is not signed with RS256.";
  let key = (await signingKeys(fetchFn, now)).find((item) => item.kid === header.kid);
  if (!key) key = (await signingKeys(fetchFn, now, true)).find((item) => item.kid === header.kid);
  if (!key) return "The token's key is not one of the Bot Framework's.";
  const verified = crypto.verify("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), crypto.createPublicKey({ key: { kty: key.kty, n: key.n, e: key.e }, format: "jwk" }), decode(parts[2]));
  if (!verified) return "The token's signature is wrong.";
  const seconds = now / 1000;
  if (claims.iss !== "https://api.botframework.com") return "The token was not issued by the Bot Framework.";
  if (claims.aud !== appId) return "The token is for a different app.";
  if (typeof claims.exp !== "number" || claims.exp + 300 < seconds) return "The token has expired.";
  if (typeof claims.nbf === "number" && claims.nbf - 300 > seconds) return "The token is not valid yet.";
  if (claims.serviceurl && serviceUrl && claims.serviceurl.replace(/\/+$/, "") !== serviceUrl.replace(/\/+$/, "")) return "The token is for a different service address.";
  return null;
}

/** For tests: forget the cached keys. */
export const forgetKeys = () => {
  cache = undefined;
};

/**
 * The address replies are sent to comes from the message, and the bot's token goes with every reply, so it must be one of
 * Microsoft's: https, on a Bot Framework or Teams host. (The token's own `serviceurl` claim is also matched to the message.)
 */
export function trustedServiceUrl(url: string, extraHosts: string[] = []): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    return /(^|\.)(botframework\.(com|us)|trafficmanager\.net|teams\.microsoft\.(com|us)|skype\.com|azure\.us)$/.test(host) || extraHosts.includes(host);
  } catch {
    return false;
  }
}
