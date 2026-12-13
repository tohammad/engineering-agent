import type { OpenCredential } from "./service.js";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** The answer to "does the service accept this key?". ok is null when there is no way to ask without using the key for real work. */
export interface CheckResult {
  ok: boolean | null;
  message: string;
}

/** Where the installation's services are. A check only ever calls these hosts, never an address a person typed. */
export interface CheckTargets {
  jiraBaseUrl: string;
  jiraCloudId?: string;
  jenkinsBaseUrl?: string;
}

const basic = (user: string, secret: string) => `Basic ${Buffer.from(`${user}:${secret}`).toString("base64")}`;
const timeout = () => AbortSignal.timeout(10_000);

async function ask(fetchImpl: FetchLike, url: string, headers: Record<string, string>) {
  try {
    return await fetchImpl(url, { headers: { Accept: "application/json", ...headers }, signal: timeout() });
  } catch (error) {
    throw new Error(`Could not reach ${new URL(url).host}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Tries the key against the service with a read that changes nothing. Never returns or logs the key. */
export async function checkCredential(credential: OpenCredential, targets: CheckTargets, fetchImpl: FetchLike = fetch): Promise<CheckResult> {
  try {
    switch (credential.service) {
      case "jira": {
        const { email, token } = { email: credential.meta.email, token: credential.secrets.token };
        if (!targets.jiraBaseUrl && !targets.jiraCloudId) return { ok: null, message: "The installation has no Jira address set, so the key cannot be tried." };
        const header = { Authorization: basic(email, token) };
        // A token made "with scopes" works only through Atlassian's gateway for the site; an ordinary one works on the site itself.
        const direct = targets.jiraBaseUrl ? await ask(fetchImpl, `${targets.jiraBaseUrl.replace(/\/$/, "")}/rest/api/3/myself`, header) : null;
        if (direct?.ok) return { ok: true, message: `Jira accepted the token for ${email}.` };
        if (targets.jiraCloudId) {
          const gateway = await ask(fetchImpl, `https://api.atlassian.com/ex/jira/${targets.jiraCloudId}/rest/api/3/myself`, header);
          if (gateway.ok) return { ok: true, message: `Jira accepted the token for ${email}.` };
        }
        return { ok: false, message: `Jira did not accept this token for ${email} (HTTP ${direct?.status ?? "none"}). Check the email is the account that owns the token.` };
      }
      case "bitbucket": {
        const response = await ask(fetchImpl, "https://api.bitbucket.org/2.0/user", { Authorization: basic(credential.meta.username, credential.secrets.token) });
        return response.ok ? { ok: true, message: "Bitbucket accepted the token." } : { ok: false, message: `Bitbucket did not accept this token (HTTP ${response.status}).` };
      }
      case "jenkins": {
        if (!targets.jenkinsBaseUrl) return { ok: null, message: "The installation has no Jenkins address set, so the key cannot be tried." };
        const response = await ask(fetchImpl, `${targets.jenkinsBaseUrl.replace(/\/$/, "")}/me/api/json?tree=id,fullName`, { Authorization: basic(credential.meta.user, credential.secrets.token) });
        return response.ok ? { ok: true, message: "Jenkins accepted the token." } : { ok: false, message: `Jenkins did not accept this token (HTTP ${response.status}).` };
      }
      case "claude": {
        if (!credential.secrets.apiKey) return { ok: null, message: "A Claude subscription token is saved. It can only be tried by starting a real session, so it is not checked here." };
        const response = await ask(fetchImpl, "https://api.anthropic.com/v1/models?limit=1", { "x-api-key": credential.secrets.apiKey, "anthropic-version": "2023-06-01" });
        return response.ok ? { ok: true, message: "Anthropic accepted the API key." } : { ok: false, message: `Anthropic did not accept this API key (HTTP ${response.status}).` };
      }
      case "cursor":
        return { ok: null, message: "The Cursor key is saved. Cursor has no call that checks a key without starting an agent, so it is tried on your first run." };
    }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}
