import { seal, unseal } from "../usersettings/crypto.js";
import type { UserCredentialStore } from "./store.js";
import { credentialFields, credentialServices, isCredentialService, type CredentialService, type PublicCredential, type StoredCredential } from "./types.js";

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

/** A secret is bound to the person and the service it was saved for, so a sealed value copied to another row is useless. */
const contextOf = (userId: string, service: CredentialService) => `${userId.trim().toLowerCase()}|${service}`;

/** What a service's secrets look like once opened. Only the server ever has this. */
export interface OpenCredential {
  service: CredentialService;
  /** The fields that are not secret, such as the Jira email. */
  meta: Record<string, string>;
  secrets: Record<string, string>;
}

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** Keeps a pasted key honest: one line, not absurdly long. A key with a space or a line break in it was copied wrongly. */
function checkShape(label: string, value: string) {
  if (value.length > 4096) throw fail(400, `${label} is too long to be a key.`);
  if (/\s/.test(value)) throw fail(400, `${label} has a space or a line break in it. Paste just the key.`);
}

export function publicCredential(service: CredentialService, stored?: StoredCredential): PublicCredential {
  const names = new Set(stored?.secretNames ?? []);
  return {
    service,
    label: credentialFields[service].label,
    fields: credentialFields[service].fields,
    oneOf: Boolean(credentialFields[service].oneOf),
    saved: Boolean(stored),
    meta: stored?.meta ?? {},
    secretsSaved: Object.fromEntries(credentialFields[service].fields.filter((field) => field.secret).map((field) => [field.name, names.has(field.name)])),
    ...(stored?.updatedAt ? { updatedAt: stored.updatedAt } : {}),
    ...(stored?.lastCheckAt && stored.lastOk !== undefined ? { lastCheck: { at: stored.lastCheckAt, ok: stored.lastOk } } : {}),
  };
}

/** Every service, saved or not, in the order the page shows them. Never carries a secret. */
export async function publicCredentials(store: UserCredentialStore, userId: string): Promise<PublicCredential[]> {
  const byService = new Map((await store.list(userId)).map((item) => [item.service, item]));
  return credentialServices.map((service) => publicCredential(service, byService.get(service)));
}

/** Opens one saved credential, for the server's own use. Null when none is saved, or it cannot be opened with this key. */
export async function openCredential(store: UserCredentialStore, key: Buffer | null, userId: string, service: CredentialService): Promise<OpenCredential | null> {
  const stored = await store.get(userId, service);
  if (!stored || !key) return null;
  const plain = unseal(stored.sealed, key, contextOf(userId, service));
  if (plain === null) return null;
  try {
    return { service, meta: stored.meta, secrets: JSON.parse(plain) as Record<string, string> };
  } catch {
    return null;
  }
}

/**
 * Saves what a person typed for one service. A field left blank keeps what is saved, so someone can change the Jira email without
 * pasting the token again. The secret fields are sealed for this person and service; the others are kept readable.
 */
export async function saveCredential(options: { store: UserCredentialStore; key: Buffer | null; userId: string; service: unknown; input: Record<string, unknown>; now?: Date }): Promise<PublicCredential> {
  const { store, key, userId, input } = options;
  if (!isCredentialService(options.service)) throw fail(404, "That is not a service you can save a key for.");
  const service = options.service;
  if (!key) throw fail(400, "Keys cannot be saved: the server has no SETTINGS_ENCRYPTION_KEY, so it has nothing to protect them with.");
  const definition = credentialFields[service];
  const known = new Set(definition.fields.map((field) => field.name));
  for (const name of Object.keys(input)) if (!known.has(name)) throw fail(400, `${definition.label} has no field "${name}".`);

  const existing = await store.get(userId, service);
  const opened = existing ? await openCredential(store, key, userId, service) : null;
  const meta: Record<string, string> = { ...(existing?.meta ?? {}) };
  const secrets: Record<string, string> = { ...(opened?.secrets ?? {}) };
  for (const field of definition.fields) {
    const value = text(input[field.name]);
    if (!value) continue;
    checkShape(field.label, value);
    if (field.secret) secrets[field.name] = value;
    else meta[field.name] = value;
  }

  const missing = definition.fields.filter((field) => (field.secret ? !secrets[field.name] : !meta[field.name]));
  if (definition.oneOf ? definition.fields.every((field) => !secrets[field.name]) : missing.length > 0) {
    throw fail(400, definition.oneOf ? `Give ${definition.fields.map((field) => field.label).join(" or ")}.` : `${definition.label} needs ${missing.map((field) => field.label).join(" and ")}.`);
  }

  const now = (options.now ?? new Date()).toISOString();
  const stored: StoredCredential = {
    userId: userId.trim().toLowerCase(),
    service,
    meta,
    secretNames: Object.keys(secrets),
    sealed: seal(JSON.stringify(secrets), key, contextOf(userId, service)),
    updatedAt: now,
  };
  await store.set(stored);
  return publicCredential(service, stored);
}

/** Remembers whether a service accepted a person's key the last time it was tried. */
export async function recordCheck(store: UserCredentialStore, userId: string, service: CredentialService, ok: boolean, now = new Date()): Promise<void> {
  const stored = await store.get(userId, service);
  if (stored) await store.set({ ...stored, lastCheckAt: now.toISOString(), lastOk: ok });
}
