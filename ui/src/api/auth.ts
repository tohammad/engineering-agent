import { request } from "./client";

/** How this server lets people in. Answered before anyone is signed in. */
export interface AuthApplication {
  id: string;
  name: string;
}

export interface AuthConfig {
  /** Sign in with the organisation's Microsoft account. */
  sso: boolean;
  /** Sign in with a Google account, including Gmail. */
  google: boolean;
  /** A trigger token is accepted. */
  token: boolean;
  /** Neither is needed. */
  open: boolean;
  /** Applications a person chooses at sign-in. Empty on a server that does not offer the choice. */
  applications: AuthApplication[];
}

export async function loadAuthConfig(): Promise<AuthConfig> {
  try {
    const response = await fetch("/auth/config");
    if (response.ok) {
      const body = (await response.json()) as Partial<AuthConfig>;
      const applications = Array.isArray(body.applications) ? body.applications.filter((item) => item && typeof item.id === "string" && typeof item.name === "string") : [];
      return { sso: Boolean(body.sso), google: Boolean(body.google), token: body.token !== false, open: Boolean(body.open), applications };
    }
  } catch {
    // An older server has no such route; it uses a token.
  }
  return { sso: false, google: false, token: true, open: false, applications: [] };
}

export interface Me {
  id: string;
  name: string;
  via: "sso" | "token" | "open";
  /** Whether this person can see and manage everyone's records, and the machine-level pages. */
  admin: boolean;
  sso: boolean;
  /** The application kept on this person's sign-in. Empty until they choose one. */
  applicationId?: string;
}

export function loadMe(token: string) {
  return request<Me>("/api/me", token);
}

/** Ends the browser session. The identity provider's own session is not touched. */
export async function signOut() {
  await fetch("/auth/logout", { method: "POST", credentials: "same-origin" }).catch(() => undefined);
}
