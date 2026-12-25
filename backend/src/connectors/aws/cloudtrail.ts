import crypto from "node:crypto";
import { ReadOnlyAws } from "./client.js";

export interface TrailEventFacts {
  time: string;
  event: string;
  /** A keyed hash of whoever made the call, the same within one report and meaningless outside it. */
  principal: string;
  /** IAM user, assumed role, AWS service, or a user's own Cognito token (Unknown). */
  identityType: string;
  userPoolId?: string;
  /** The app client the call was made through, when the event names one. Client ids are public. */
  clientId?: string;
  /** Attribute names that were changed. Values are never kept. */
  attributes: string[];
  error?: string;
  /** sdk, browser, console, cli or other, from the user agent. */
  client: string;
}

export interface TrailEventSummary {
  event: string;
  count: number;
  failed: number;
  principals: number;
  first?: string;
  last?: string;
  /** Whether the lookup stopped at its page limit, so there may be more. */
  truncated: boolean;
}

export interface TrailReport {
  days: number;
  region: string;
  summaries: TrailEventSummary[];
  samples: TrailEventFacts[];
}

const pageLimit = 10;
const sampleLimit = 25;

/**
 * Looks up the named events in CloudTrail's event history for the last `days`, one event name at a time. Event history
 * is per account and region, so several environments in one account see the same events: an event is kept when it
 * names one of the given pools, or else one of their app clients. An event that names neither is kept and shown as
 * of unknown pool.
 */
export async function lookupTrailEvents(
  aws: ReadOnlyAws,
  options: { region: string; days: number; events: string[]; userPools: string[]; clientIds?: string[]; now?: Date; key?: Buffer }
): Promise<TrailReport> {
  const now = options.now ?? new Date();
  const start = new Date(now.getTime() - options.days * 86_400_000);
  const key = options.key ?? crypto.randomBytes(32);
  const summaries: TrailEventSummary[] = [];
  const samples: TrailEventFacts[] = [];
  for (const event of options.events) {
    const found: TrailEventFacts[] = [];
    let next: string | undefined;
    let pages = 0;
    do {
      const page = await aws.send("cloudtrail", "LookupEvents", {
        LookupAttributes: [{ AttributeKey: "EventName", AttributeValue: event }],
        StartTime: start,
        EndTime: now,
        MaxResults: 50,
        ...(next ? { NextToken: next } : {}),
      });
      pages += 1;
      for (const item of (page.Events as Array<Record<string, unknown>>) ?? []) {
        const facts = trailEventFacts(item, key);
        if (facts && belongs(facts, options.userPools, options.clientIds ?? [])) found.push(facts);
      }
      next = page.NextToken ? String(page.NextToken) : undefined;
    } while (next && pages < pageLimit);
    summaries.push(summarize(event, found, Boolean(next)));
    samples.push(...found);
  }
  samples.sort((a, b) => b.time.localeCompare(a.time));
  return { days: options.days, region: options.region, summaries, samples: samples.slice(0, sampleLimit) };
}

/** Whether an event is about these pools: by the pool it names, else by the app client it names, else unknown and kept. */
export function belongs(facts: Pick<TrailEventFacts, "userPoolId" | "clientId">, userPools: string[], clientIds: string[]) {
  if (facts.userPoolId) return userPools.length === 0 || userPools.includes(facts.userPoolId);
  if (facts.clientId && clientIds.length) return clientIds.includes(facts.clientId);
  return true;
}

function summarize(event: string, found: TrailEventFacts[], truncated: boolean): TrailEventSummary {
  const times = found.map((item) => item.time).sort();
  return {
    event,
    count: found.length,
    failed: found.filter((item) => item.error).length,
    principals: new Set(found.map((item) => item.principal)).size,
    ...(times.length ? { first: times[0], last: times.at(-1) } : {}),
    truncated,
  };
}

/** Reduces one CloudTrail event to facts that carry no personal data: who becomes a keyed hash, values are dropped. */
export function trailEventFacts(item: Record<string, unknown>, key: Buffer): TrailEventFacts | undefined {
  let detail: Record<string, unknown> = {};
  try {
    detail = JSON.parse(String(item.CloudTrailEvent ?? "{}"));
  } catch {
    return undefined;
  }
  const identity = (detail.userIdentity ?? {}) as Record<string, unknown>;
  const request = (detail.requestParameters ?? {}) as Record<string, unknown>;
  const extra = (detail.additionalEventData ?? {}) as Record<string, unknown>;
  const who = [identity.arn, identity.principalId, identity.userName, extra.sub, request.username, request.userName].map((value) => String(value ?? "")).find((value) => value && !/HIDDEN/i.test(value)) ?? "unknown";
  const attributes = Array.isArray(request.userAttributes)
    ? (request.userAttributes as Array<Record<string, unknown>>).map((attribute) => String(attribute?.name ?? "")).filter(Boolean)
    : Array.isArray(request.userAttributeNames)
      ? (request.userAttributeNames as unknown[]).map(String)
      : [];
  // Calls made with a user's own token name their pool only in resources, as the user pool's ARN.
  const resources = Array.isArray(detail.resources) ? (detail.resources as Array<Record<string, unknown>>) : [];
  const poolArn = resources.map((resource) => String(resource?.ARN ?? "")).find((arn) => arn.includes(":userpool/"));
  const pool = String(request.userPoolId ?? extra.userPoolId ?? poolArn?.split(":userpool/")[1] ?? "").trim();
  const clientId = String(request.clientId ?? "").trim();
  return {
    time: new Date(String(item.EventTime ?? detail.eventTime ?? "")).toISOString(),
    event: String(item.EventName ?? detail.eventName ?? ""),
    principal: who === "unknown" ? "unknown" : `p-${crypto.createHmac("sha256", key).update(who).digest("hex").slice(0, 8)}`,
    identityType: String(identity.type ?? "Unknown"),
    ...(pool ? { userPoolId: pool } : {}),
    ...(/^[a-z0-9]{1,128}$/i.test(clientId) ? { clientId } : {}),
    attributes: [...new Set(attributes)].filter((name) => /^[\w:.-]{1,64}$/.test(name)),
    ...(detail.errorCode ? { error: String(detail.errorCode) } : {}),
    client: clientKind(String(detail.userAgent ?? "")),
  };
}

/** The kind of client, never the full user agent (which can carry versions and host names). */
function clientKind(agent: string) {
  if (/aws-cli/i.test(agent)) return "cli";
  if (/console\.amazonaws|signin\.amazonaws/i.test(agent)) return "console";
  if (/aws-sdk|aws-amplify|amplify/i.test(agent)) return "sdk";
  if (/mozilla|chrome|safari|firefox/i.test(agent)) return "browser";
  if (/amazonaws\.com$/i.test(agent)) return "aws service";
  return agent ? "other" : "unknown";
}
