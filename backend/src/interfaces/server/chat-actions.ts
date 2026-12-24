import fs from "node:fs";
import type http from "node:http";
import path from "node:path";

import type { AgentConfig } from "../../platform/config/index.js";
import type { UsageReport } from "../../platform/usage/service.js";
import type { BotActions, RunSummary } from "../chat/bot.js";
import { RateLimiter } from "../../platform/security/ratelimit.js";
import { buildDigest, digestDue } from "../chat/digest.js";

/** What the server lets any chat bot do. Each one is the same thing the console does. */
export interface ChatHooks {
  config: AgentConfig;
  keyPattern: RegExp;
  runs: () => RunSummary[];
  startStories: (keys: string[], by: string) => Promise<string[]>;
  resume: (id: string, approve: boolean, by: string) => Promise<string[]>;
  pause: (id: string) => boolean;
  startReview: (ref: string, by: string) => { id: string };
  reviewResult: (id: string) => { done: boolean; text: string } | undefined;
  usageReport: (fresh?: boolean) => Promise<UsageReport>;
  readRaw: (request: http.IncomingMessage, limit: number) => Promise<Buffer>;
  send: (response: http.ServerResponse, status: number, payload: unknown) => void;
}

export const usageLine = (report: UsageReport) => (report.alerts.length ? `Quota: ${report.alerts[0].detail}` : "Quota: no warnings.");

/** The bot's actions, in terms of the server's hooks. `via` names the service in the record of who started a run. */
export function chatActions(hooks: ChatHooks, via: string): BotActions {
  return {
    runs: async () => hooks.runs(),
    usage: async () => usageLine(await hooks.usageReport()),
    start: async (keys, by) => {
      const ids = await hooks.startStories(keys, `${via}:${by}`);
      return `Started ${ids.join(", ")}. I will message you when it needs you or is done.`;
    },
    approve: async (id, by) => `Approved. ${(await hooks.resume(id, true, `${via}:${by}`)).join(", ")} is continuing.`,
    pause: async (id) => (hooks.pause(id) ? `Pausing ${id} before its next step.` : `${id} is not running, so there is nothing to pause.`),
    review: async (ref, by, later) => {
      const started = hooks.startReview(ref, `${via}:${by}`);
      // The review takes a few minutes; the result is sent when it is done, to the person who asked.
      const deadline = Date.now() + 20 * 60_000;
      const timer = setInterval(() => {
        const result = hooks.reviewResult(started.id);
        if (result?.done) {
          clearInterval(timer);
          void later(result.text).catch(() => undefined);
        } else if (Date.now() > deadline) clearInterval(timer);
      }, 10_000);
      timer.unref();
      return "Reviewing. I will send the rating and the main findings here when it is done.";
    },
  };
}

/**
 * The morning summary: once a day, from the chosen time, in the usage time zone. `send` delivers it to everyone the chat service
 * should tell. The date it was last sent is kept in a file so a restart does not send it twice.
 */
export function scheduleDigest(options: { hooks: ChatHooks; at: string | null; consoleUrl: string; stateFile: string; send: (text: string) => Promise<void>; label: string }) {
  if (!options.at) return;
  const { hooks, stateFile } = options;
  const last = () => {
    try {
      return (JSON.parse(fs.readFileSync(stateFile, "utf8")) as { digestDate?: string }).digestDate;
    } catch {
      return undefined;
    }
  };
  const tick = async () => {
    const now = new Date();
    const zone = hooks.config.usage.timeZone;
    if (!digestDue(now, zone, options.at, last())) return;
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify({ digestDate: new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(now) }), { mode: 0o600 });
    await options.send(buildDigest(hooks.runs(), usageLine(await hooks.usageReport()), now, options.consoleUrl));
  };
  setInterval(() => void tick().catch((error) => console.error(`${options.label} digest:`, error)), 60_000).unref();
}

const webhookLimiter = new RateLimiter(240, 60_000);
const webhookBodyLimit = 1024 * 1024;

/**
 * Checked before a webhook body is read: not too large, and not too many requests from one address (and not too many in all).
 * Returns true to go on; otherwise it has already answered.
 */
export function webhookAllowed(hooks: Pick<ChatHooks, "send">, request: http.IncomingMessage, response: http.ServerResponse): boolean {
  if (Number(request.headers["content-length"] ?? 0) > webhookBodyLimit) {
    hooks.send(response, 413, { error: "Too large" });
    return false;
  }
  if (!webhookLimiter.allow(`ip:${request.socket.remoteAddress ?? "?"}`) || !webhookLimiter.allow("all")) {
    hooks.send(response, 429, { error: "Too many requests" });
    return false;
  }
  return true;
}
