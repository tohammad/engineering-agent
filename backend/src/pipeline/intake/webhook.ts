import { timingSafeEqual } from "node:crypto";

/** True when the caller sent the shared secret, in X-Webhook-Secret or ?secret=. An empty configured secret refuses everyone. */
export function webhookAuthorized(expected: string, header: string | string[] | undefined, query: string | null) {
  if (!expected) return false;
  const given = String((Array.isArray(header) ? header[0] : header) ?? query ?? "");
  const left = Buffer.from(given);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Issue keys named by a webhook body. Reads a Jira webhook ({ issue: { key } }), a Jira Automation rule that sends
 * { "issues": ["PROJ-1"] } or { "key": "PROJ-1" }, and ignores anything that is not an issue key.
 */
export function keysFromWebhook(body: unknown, keyPattern: RegExp): string[] {
  const found: unknown[] = [];
  if (body && typeof body === "object") {
    const record = body as Record<string, unknown>;
    found.push(record.key, (record.issue as Record<string, unknown> | undefined)?.key);
    if (Array.isArray(record.issues)) {
      for (const item of record.issues) found.push(typeof item === "object" && item ? (item as Record<string, unknown>).key : item);
    }
  }
  const keys = found.filter((value): value is string => typeof value === "string" && keyPattern.test(value));
  return keys.filter((key, index) => keys.indexOf(key) === index);
}

/**
 * The person a Jira event is about, as an email: the assignee of the issue, else its reporter, else whoever made the change. The work
 * that follows runs as them, with their own keys. Jira can leave addresses out of its events, in which case there is nobody to run as.
 */
export function personFromWebhook(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const record = body as Record<string, any>;
  const candidates = [record.issue?.fields?.assignee?.emailAddress, record.issue?.fields?.reporter?.emailAddress, record.user?.emailAddress];
  const email = candidates.find((value) => typeof value === "string" && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value.trim()));
  return email ? String(email).trim().toLowerCase() : undefined;
}
