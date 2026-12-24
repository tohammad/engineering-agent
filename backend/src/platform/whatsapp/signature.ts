import crypto from "node:crypto";

/** Meta signs every webhook body with the app secret: `X-Hub-Signature-256: sha256=<hex>`. */
export function validSignature(raw: Buffer, header: string | undefined, appSecret: string): boolean {
  if (!appSecret || !header?.startsWith("sha256=")) return false;
  const expected = crypto.createHmac("sha256", appSecret).update(raw).digest();
  const given = Buffer.from(header.slice(7), "hex");
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

/** The one-time handshake when the webhook is set up in Meta's dashboard: answer with hub.challenge if the token is ours. */
export function challengeAnswer(query: URLSearchParams, verifyToken: string): string | null {
  const given = Buffer.from(query.get("hub.verify_token") ?? "");
  const expected = Buffer.from(verifyToken);
  if (!verifyToken || query.get("hub.mode") !== "subscribe" || given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  return query.get("hub.challenge");
}
