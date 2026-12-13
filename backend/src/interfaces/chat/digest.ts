import type { RunSummary } from "./bot.js";

const pad = (n: number) => String(n).padStart(2, "0");

/** The local date and time in a zone, for deciding whether the morning summary is due. */
export function localParts(now: Date, timeZone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now).map((part) => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${pad(Number(parts.hour))}:${parts.minute}` };
}

/** Due once a day, from the chosen time on, and not again once it has been sent for that date. */
export function digestDue(now: Date, timeZone: string, at: string | null, lastSent: string | undefined): boolean {
  if (!at) return false;
  const local = localParts(now, timeZone);
  return local.time >= at && lastSent !== local.date;
}

/** The morning summary: what finished in the last day, what waits for a person, what is running, and the quota. */
export function buildDigest(runs: RunSummary[], usageLine: string, now: Date, consoleUrl = ""): string {
  const day = now.getTime() - 86_400_000;
  const finished = runs.filter((run) => run.status === "completed" && Date.parse(run.updatedAt) >= day);
  const waiting = runs.filter((run) => run.status === "awaiting" || run.status === "stopped");
  const running = runs.filter((run) => run.status === "running" || run.status === "starting");
  const line = (run: RunSummary) => `• ${run.keys.join(", ")}${run.summary ? `: ${run.summary.slice(0, 60)}` : ""}${run.status === "stopped" ? " (failed)" : ""}`;
  return [
    "*Good morning. Here is where things stand.*",
    `${finished.length} finished in the last day, ${waiting.length} need you, ${running.length} running.`,
    ...(waiting.length ? ["", "*Needs you*", ...waiting.slice(0, 5).map(line)] : []),
    ...(running.length ? ["", "*Running*", ...running.slice(0, 5).map(line)] : []),
    ...(usageLine ? ["", usageLine] : []),
    ...(consoleUrl ? ["", consoleUrl] : []),
  ].join("\n");
}
