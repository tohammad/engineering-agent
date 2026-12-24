import { seal, unseal } from "./crypto.js";
import type { UserSettingsStore } from "./store.js";
import { defaultAlerts, type QaAccount, type UserSettings } from "./types.js";

const slot = (environment: string, role: string) => `${environment}:${role}`;
const emailPattern = /^[^@\s]{1,100}@[^@\s]{1,200}\.[^@\s]{2,}$/;

/** What the browser may see of a person's test accounts: the email, and whether a password is saved, never the password. */
export type PublicQaAccounts = Record<string, { email: string; passwordSaved: boolean; totpSaved: boolean }>;

export function publicQaAccounts(settings: UserSettings | undefined): PublicQaAccounts {
  return Object.fromEntries(Object.entries(settings?.qa?.accounts ?? {}).map(([name, account]) => [name, { email: account.email, passwordSaved: Boolean(account.passwordSealed), totpSaved: Boolean(account.totpSecretSealed) }]));
}

/**
 * Saves the account a person signs in as for one role in one environment. The password is sealed with the server's key before it is
 * stored; leave it out to change only the email and keep the saved password. Only the signed-in person's own record is touched.
 */
export async function saveQaAccount(store: UserSettingsStore, userId: string, environment: string, role: string, input: { email?: unknown; password?: unknown; totpSecret?: unknown; clearTotpSecret?: unknown }, options: { key: Buffer | null; now?: Date }): Promise<PublicQaAccounts> {
  const current: UserSettings = (await store.get(userId)) ?? { userId, updatedAt: "", alerts: defaultAlerts };
  const name = slot(environment, role);
  const existing = current.qa?.accounts[name];
  const email = String(input.email ?? existing?.email ?? "").trim();
  if (!emailPattern.test(email)) throw new Error("Enter the email address of the test account.");
  const password = input.password === undefined || input.password === null ? "" : String(input.password);
  if (password.length > 300) throw new Error("That password is too long.");
  if (!password && !existing?.passwordSealed) throw new Error("Enter the password of the test account.");
  if (password && !options.key) throw new Error("This server has no key to keep a password safely (SETTINGS_ENCRYPTION_KEY), so it will not store one. Ask whoever runs the agent to set it.");
  // The authenticator secret of an account that asks for a one-time code. Left out: the saved one is kept; cleared on request.
  const totpSecret = input.totpSecret === undefined || input.totpSecret === null ? "" : String(input.totpSecret).replace(/[\s=-]/g, "");
  if (totpSecret && !/^[A-Za-z2-7]{16,128}$/.test(totpSecret)) throw new Error("The authenticator secret is the key shown when the account was enrolled (letters and the digits 2 to 7, 16 or more of them).");
  if (totpSecret && !options.key) throw new Error("This server has no key to keep a secret safely (SETTINGS_ENCRYPTION_KEY), so it will not store one. Ask whoever runs the agent to set it.");
  const totpSecretSealed = input.clearTotpSecret === true ? undefined : totpSecret ? seal(totpSecret.toUpperCase(), options.key!) : existing?.totpSecretSealed;
  const now = (options.now ?? new Date()).toISOString();
  const account: QaAccount = { email, passwordSealed: password ? seal(password, options.key!) : existing!.passwordSealed, ...(totpSecretSealed ? { totpSecretSealed } : {}), updatedAt: now };
  const saved: UserSettings = { ...current, updatedAt: now, qa: { accounts: { ...(current.qa?.accounts ?? {}), [name]: account } } };
  await store.set(saved);
  return publicQaAccounts(saved);
}

export async function removeQaAccount(store: UserSettingsStore, userId: string, environment: string, role: string): Promise<PublicQaAccounts> {
  const current = await store.get(userId);
  if (!current?.qa?.accounts[slot(environment, role)]) return publicQaAccounts(current);
  const { [slot(environment, role)]: _removed, ...rest } = current.qa.accounts;
  const saved: UserSettings = { ...current, updatedAt: new Date().toISOString(), qa: { accounts: rest } };
  await store.set(saved);
  return publicQaAccounts(saved);
}

/** The email and password to sign in with, for the run itself. Null if none is saved, or if it cannot be read with this key. */
export function qaCredentials(settings: UserSettings | undefined, environment: string, role: string, key: Buffer | null): { email: string; password: string; totpSecret?: string } | null {
  const account = settings?.qa?.accounts[slot(environment, role)];
  if (!account || !key) return null;
  const password = unseal(account.passwordSealed, key);
  if (password === null) return null;
  const totpSecret = account.totpSecretSealed ? unseal(account.totpSecretSealed, key) : null;
  return { email: account.email, password, ...(totpSecret ? { totpSecret } : {}) };
}
