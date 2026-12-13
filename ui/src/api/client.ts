import type { SecretFinding } from "./runs";
import type { UsageAlert } from "./usage";

export const tokenKey = "engineering-agent-token";
/** The application this browser is working in. Sent with each request so local services and commands know which one. */
export const applicationKey = "engineering-agent-application";

// Storage can throw in private windows or locked-down browsers; the console still works without it.
export function readToken() {
  try {
    return sessionStorage.getItem(tokenKey) ?? "";
  } catch {
    return "";
  }
}

export function saveToken(token: string) {
  try {
    sessionStorage.setItem(tokenKey, token);
  } catch {
    // Kept in memory for this page only.
  }
}

export function clearToken() {
  try {
    sessionStorage.removeItem(tokenKey);
  } catch {
    // Nothing stored.
  }
}

export function readApplication() {
  try {
    return sessionStorage.getItem(applicationKey) ?? "";
  } catch {
    return "";
  }
}

export function saveApplication(id: string) {
  try {
    if (id) sessionStorage.setItem(applicationKey, id);
    else sessionStorage.removeItem(applicationKey);
  } catch {
    // Kept in memory for this page only.
  }
}

export function clearApplication() {
  saveApplication("");
}

/** Adds the working application to a path that does not already name one. */
export function withApplication(path: string) {
  const id = readApplication();
  if (!id || /(?:\?|&)application=/.test(path)) return path;
  return `${path}${path.includes("?") ? "&" : "?"}application=${encodeURIComponent(id)}`;
}

export async function request<T>(path: string, token: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      // With single sign-on there may be no token: the browser's session cookie is what identifies the person.
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(readApplication() ? { "X-Agent-Application": readApplication() } : {}),
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  const payload = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (response.status === 401) {
    clearToken();
    throw new Error(token ? "The trigger token was not accepted." : "Sign in to continue.");
  }
  if (!response.ok) throw new ApiError(payload.error || `Request failed (${response.status})`, response.status, payload as never);
  return payload;
}

/** A request the server refused, with what it said. A run stopped for a secret carries what was found. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly payload: { needsConfirmation?: boolean; blocked?: boolean; findings?: SecretFinding[]; usage?: boolean; alerts?: UsageAlert[] } = {}) {
    super(message);
  }
}
