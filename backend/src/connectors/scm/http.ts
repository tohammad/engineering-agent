export interface HttpResult {
  ok: boolean;
  status: number;
  text: string;
  json: any;
}

export async function requestJson(url: string, init: RequestInit = {}): Promise<HttpResult> {
  const response = await fetch(url, {
    ...init,
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  const text = await response.text();
  let json: any = {};
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = {};
    }
  }
  return { ok: response.ok, status: response.status, text, json };
}

/** The first credential variable that is set, from an application override and then the provider defaults. */
export function firstEnv(env: NodeJS.ProcessEnv, names: Array<string | undefined>) {
  for (const name of names) {
    const value = name ? env[name]?.trim() : "";
    if (value) return value;
  }
  return "";
}
