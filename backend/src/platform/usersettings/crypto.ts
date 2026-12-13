import crypto from "node:crypto";

/** The key that protects secrets kept in the database: 32 bytes, as 64 hex characters or base64. Null when it is not set. */
export function settingsKey(env: NodeJS.ProcessEnv = process.env): Buffer | null {
  const raw = (env.SETTINGS_ENCRYPTION_KEY ?? "").trim();
  if (!raw) return null;
  const key = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error("SETTINGS_ENCRYPTION_KEY must be 32 bytes: 64 hex characters (openssl rand -hex 32) or base64.");
  return key;
}

/**
 * AES-256-GCM, with a fresh random nonce each time. The result carries its own nonce and tag, so it can only be read with the same key.
 * With `context` (for example the person and the service a secret belongs to) the secret is also bound to it: a sealed value copied to another
 * row decrypts to nothing there. Without it the older "v1" form is made, which older records still use.
 */
export function seal(plain: string, key: Buffer, context?: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  if (context !== undefined) cipher.setAAD(Buffer.from(context, "utf8"));
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return `${context === undefined ? "v1" : "v2"}.${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${data.toString("base64url")}`;
}

/** The text that `seal` hid, or null if it was changed, was sealed with another key, or (for "v2") was sealed for another context. */
export function unseal(sealed: string, key: Buffer, context?: string): string | null {
  const [version, iv, tag, data] = sealed.split(".");
  if ((version !== "v1" && version !== "v2") || !iv || !tag || !data) return null;
  // A "v2" value is always read with its context; a "v1" value never has one.
  if (version === "v2" && context === undefined) return null;
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
    if (version === "v2") decipher.setAAD(Buffer.from(context as string, "utf8"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
