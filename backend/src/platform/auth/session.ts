import crypto from "node:crypto";

/** Who is signed in. Kept in a signed cookie, so no server has to remember it. */
export interface Session {
  email: string;
  name: string;
  /** Seconds since 1970. */
  iat: number;
  exp: number;
  /** The application this person chose at sign-in. Absent until they choose one. */
  applicationId?: string;
}

export const sessionCookie = "ea_session";

const encode = (value: string) => Buffer.from(value, "utf8").toString("base64url");

function mac(payload: string, secret: string) {
  return crypto.createHmac("sha256", secret).update(payload).digest("base64url");
}

/** payload.signature. The payload is readable by the person; the signature is what makes it trustworthy. */
export function signSession(session: Session, secret: string) {
  const payload = encode(JSON.stringify(session));
  return `${payload}.${mac(payload, secret)}`;
}

/** The session in a cookie value, or null when it is forged, changed, malformed or expired. */
export function verifySession(value: string | undefined, secret: string, nowSeconds = Math.floor(Date.now() / 1000)): Session | null {
  if (!value) return null;
  const [payload, signature, extra] = value.split(".");
  if (!payload || !signature || extra !== undefined) return null;
  const expected = Buffer.from(mac(payload, secret));
  const given = Buffer.from(signature);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const session = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<Session>;
    if (typeof session.email !== "string" || !session.email || typeof session.exp !== "number" || typeof session.iat !== "number") return null;
    if (session.exp <= nowSeconds || session.iat > nowSeconds + 60) return null;
    const applicationId = typeof session.applicationId === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(session.applicationId) ? session.applicationId : "";
    return { email: session.email, name: typeof session.name === "string" ? session.name : "", iat: session.iat, exp: session.exp, ...(applicationId ? { applicationId } : {}) };
  } catch {
    return null;
  }
}

export function parseCookies(header: string | undefined) {
  const cookies: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const index = part.indexOf("=");
    if (index < 1) continue;
    cookies[part.slice(0, index).trim()] = part.slice(index + 1).trim();
  }
  return cookies;
}

/** A cookie the page's scripts cannot read, sent only to this site. Secure when the site is https. */
export function sessionCookieHeader(value: string, maxAgeSeconds: number, secure: boolean) {
  return `${sessionCookie}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`;
}

export function clearSessionCookieHeader(secure: boolean) {
  return `${sessionCookie}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;
}
