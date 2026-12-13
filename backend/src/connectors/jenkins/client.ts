import { JenkinsSettings } from "../../types.js";
import { actorEnv, isIsolated } from "../../platform/usercredentials/actor.js";

export interface JenkinsParameter {
  name: string;
  type: string;
  defaultValue?: string;
  choices?: string[];
}

export interface JenkinsJobInfo {
  url: string;
  name: string;
  buildable: boolean;
  parameters: JenkinsParameter[];
}

export interface JenkinsBuild {
  number: number;
  url: string;
  building: boolean;
  /** SUCCESS, FAILURE, UNSTABLE, ABORTED, NOT_BUILT, or empty while it runs. */
  result: string;
  durationMs: number;
}

/** What the deploy stage needs from Jenkins. Tests supply a fake. */
export interface Jenkins {
  /** Who the credentials sign in as. Throws when they are rejected. */
  whoAmI(): Promise<string>;
  describeJob(job: string): Promise<JenkinsJobInfo>;
  /** Queues a build and returns the queue item URL. */
  trigger(job: string, params: Record<string, string>): Promise<string>;
  waitForStart(queueUrl: string, timeoutMs: number): Promise<{ number: number; url: string }>;
  getBuild(job: string, number: number): Promise<JenkinsBuild>;
  consoleTail(job: string, number: number, maxChars?: number): Promise<string>;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export function jenkinsCredentials(settings: Pick<JenkinsSettings, "userEnv" | "tokenEnv">, env: NodeJS.ProcessEnv = actorEnv()) {
  const user = env[settings.userEnv]?.trim() ?? "";
  const token = env[settings.tokenEnv]?.trim() ?? "";
  return user && token ? { user, token } : null;
}

export function jenkinsCredentialHint(settings: Pick<JenkinsSettings, "userEnv" | "tokenEnv">) {
  if (isIsolated()) return "Add your own Jenkins user and API token under Settings > Your keys.";
  return `Set ${settings.userEnv} (the Jenkins user) and ${settings.tokenEnv} (an API token from that user's Jenkins profile) in backend/.env.`;
}

/**
 * A job URL under the Jenkins base URL, without a trailing slash. Accepts the full URL (view URLs included),
 * or a path such as job/folder/job/name. A URL on another host is refused, so credentials never leave Jenkins.
 */
export function jobUrl(baseUrl: string, job: string) {
  const base = new URL(baseUrl.replace(/\/+$/, "") + "/");
  const text = job.trim();
  const url = /^https?:\/\//i.test(text) ? new URL(text) : new URL(text.replace(/^\/+/, ""), base);
  if (url.origin !== base.origin) throw new Error(`Jenkins job ${job} is on ${url.origin}, not ${base.origin}. Credentials are only sent to the configured Jenkins.`);
  const path = url.pathname.replace(/\/+$/, "").replace(/\/(build|buildWithParameters|api\/json|configure)$/i, "");
  if (!/\/job\/[^/]+$/.test(path)) throw new Error(`Jenkins job ${job} does not end in /job/<name>.`);
  return `${url.origin}${path}`;
}

export function createJenkins(settings: JenkinsSettings, env: NodeJS.ProcessEnv = actorEnv(), fetchImpl: FetchLike = fetch): Jenkins {
  let crumb: { field: string; value: string } | null | undefined;

  const credentials = () => {
    const found = jenkinsCredentials(settings, env);
    if (!found) throw new Error(`Jenkins credentials are missing. ${jenkinsCredentialHint(settings)}`);
    return found;
  };

  async function request(url: string, init: RequestInit = {}, retried = false): Promise<Response> {
    const { user, token } = credentials();
    const headers: Record<string, string> = {
      Authorization: `Basic ${Buffer.from(`${user}:${token}`).toString("base64")}`,
      ...(init.headers as Record<string, string> | undefined),
    };
    const writes = init.method && init.method !== "GET";
    if (writes && crumb) headers[crumb.field] = crumb.value;
    const response = await fetchImpl(url, { ...init, headers, redirect: "manual" });
    if (response.status === 403 && writes && !retried) {
      const text = await response.text();
      if (/crumb/i.test(text) && (await loadCrumb())) return request(url, init, true);
      throw new Error(`Jenkins refused the request (403). ${text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200)}`);
    }
    return response;
  }

  async function loadCrumb() {
    const response = await request(`${settings.baseUrl}/crumbIssuer/api/json`);
    if (!response.ok) {
      crumb = null;
      return false;
    }
    const body = (await response.json()) as { crumbRequestField?: string; crumb?: string };
    crumb = body.crumbRequestField && body.crumb ? { field: body.crumbRequestField, value: body.crumb } : null;
    return crumb !== null;
  }

  async function json<T>(url: string, what: string): Promise<T> {
    const response = await request(url);
    if (response.status === 401) throw new Error(`Jenkins rejected the credentials while ${what}. ${jenkinsCredentialHint(settings)}`);
    if (response.status === 403) throw new Error(`Jenkins user has no permission for ${what} (403). Ask for Job Read and Build on this job.`);
    if (response.status === 404) throw new Error(`Jenkins has no ${what} at ${url}.`);
    if (!response.ok) throw new Error(`Jenkins ${response.status} while ${what}.`);
    return (await response.json()) as T;
  }

  return {
    async whoAmI() {
      const body = await json<{ id?: string; fullName?: string }>(`${settings.baseUrl}/me/api/json?tree=id,fullName`, "checking the sign-in");
      return body.fullName || body.id || "(anonymous)";
    },

    async describeJob(job) {
      const url = jobUrl(settings.baseUrl, job);
      const body = await json<{
        name?: string;
        buildable?: boolean;
        property?: Array<{ parameterDefinitions?: Array<{ name: string; type?: string; defaultParameterValue?: { value?: unknown }; choices?: string[] }> }>;
      }>(
        `${url}/api/json?tree=name,buildable,property[parameterDefinitions[name,type,defaultParameterValue[value],choices]]`,
        `reading job ${job}`
      );
      const parameters = (body.property ?? [])
        .flatMap((property) => property.parameterDefinitions ?? [])
        .map((definition) => ({
          name: definition.name,
          type: (definition.type ?? "").replace(/ParameterDefinition$/, "") || "String",
          defaultValue: definition.defaultParameterValue?.value === undefined ? undefined : String(definition.defaultParameterValue.value),
          choices: definition.choices,
        }));
      return { url, name: body.name ?? url.split("/").pop() ?? "", buildable: body.buildable !== false, parameters };
    },

    async trigger(job, params) {
      const url = jobUrl(settings.baseUrl, job);
      const names = Object.keys(params);
      const response = await request(names.length ? `${url}/buildWithParameters` : `${url}/build`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(params).toString(),
      });
      if (response.status === 401) throw new Error(`Jenkins rejected the credentials. ${jenkinsCredentialHint(settings)}`);
      if (response.status === 403) throw new Error(`Jenkins user may not build ${job} (403). Ask for Job Build on it.`);
      if (response.status === 404) throw new Error(`Jenkins job ${job} was not found. Check the job URL in application.yaml.`);
      if (response.status !== 201 && response.status !== 200 && response.status !== 302) {
        throw new Error(`Jenkins did not queue ${job} (${response.status}).`);
      }
      const location = response.headers.get("location");
      if (!location) throw new Error(`Jenkins queued ${job} but did not say where. Check the job in Jenkins.`);
      return location.replace(/\/+$/, "");
    },

    async waitForStart(queueUrl, timeoutMs) {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const item = await json<{ cancelled?: boolean; why?: string; executable?: { number: number; url: string } }>(`${queueUrl}/api/json`, "reading the build queue");
        if (item.cancelled) throw new Error("The Jenkins build was cancelled in the queue.");
        if (item.executable) return { number: item.executable.number, url: item.executable.url.replace(/\/+$/, "") };
        if (Date.now() > deadline) throw new Error(`The Jenkins build did not leave the queue in time.${item.why ? ` Jenkins says: ${item.why}` : ""}`);
        await sleep(2000);
      }
    },

    async getBuild(job, number) {
      const url = jobUrl(settings.baseUrl, job);
      const body = await json<{ building?: boolean; result?: string | null; duration?: number; url?: string }>(
        `${url}/${number}/api/json?tree=building,result,duration,url`,
        `reading build #${number}`
      );
      return { number, url: (body.url ?? `${url}/${number}/`).replace(/\/+$/, ""), building: Boolean(body.building), result: body.result ?? "", durationMs: body.duration ?? 0 };
    },

    async consoleTail(job, number, maxChars = 4000) {
      const url = jobUrl(settings.baseUrl, job);
      const response = await request(`${url}/${number}/consoleText`);
      if (!response.ok) return "";
      const text = await response.text();
      return text.length > maxChars ? text.slice(-maxChars) : text;
    },
  };
}

export function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
