import type { RoadmapIssue } from "../../connectors/trackers/types.js";

/**
 * The rules of an epic run, kept apart from Jira, Bitbucket and the intake so they can be read and changed in one place.
 *
 * An epic run delivers an epic's stories as a linear stack: one story at a time, in the order their "is blocked by" links give, each
 * branched from the story before it, so every pull request shows only its own change and no two stories conflict.
 */

/** Only these issue types are built. A task, test or sub-task under the epic is left out (it is not code the agent writes). */
export const BUILT_TYPES = ["story", "bug"];

/** Where a story stands in the run. */
export type StoryStatus = "pending" | "running" | "stuck" | "delivered" | "done";

/** The tracker statuses the intake uses, by meaning. Names are compared without case. */
export interface StatusNames {
  active: string[];
  stuck: string[];
  /** The intake's done status (AI Review). A story a person moved there, with its pull request open, is delivered. */
  delivered?: string[];
}

/** What is known about one story of the chain, gathered from the tracker, the intake and the story's saved run. */
export interface StoryFacts {
  key: string;
  summary: string;
  jiraStatus: string;
  category: RoadmapIssue["statusCategory"];
  /** The intake's record of it: queued, running, waiting, done, failed, needs-info. */
  intake?: string;
  /** The branch its run pushed. */
  branch?: string;
  pullRequests: string[];
  /** The branch it was handed over with, when the epic run released it. */
  released?: string;
  /** Every pull request of it is merged. */
  merged: boolean;
  /** Its pull requests were moved to the base after the story before it was merged. */
  retargeted: boolean;
}

export interface ChainStory extends StoryFacts {
  status: StoryStatus;
  /** Why it is stuck or running, for the console. */
  reason?: string;
}

export interface NextActions {
  /** The story to hand to the intake now, and the branch it starts from. */
  release?: { key: string; from: string };
  /** Pull requests to point at the base, because the story they were stacked on is merged. */
  retarget: Array<{ key: string; urls: string[]; to: string }>;
  /** The story the run waits for, and why. */
  waitingOn?: { key: string; reason: string };
  /** Every story is done or delivered into the base. */
  finished: boolean;
}

const lower = (names: string[]) => names.filter(Boolean).map((name) => name.toLowerCase());

/**
 * The stories to build, in the order to build them: an issue comes after everything that blocks it, and otherwise in key order.
 * Blockers outside the chain (a task, another epic's story) do not hold a story back. A cycle cannot be ordered and is an error.
 */
export function orderChain(issues: RoadmapIssue[], epicKey: string, exclude: string[] = []): { keys: string[]; leftOut: Array<{ key: string; reason: string }> } {
  const skip = new Set(exclude.map((key) => key.toUpperCase()));
  const leftOut: Array<{ key: string; reason: string }> = [];
  const chosen = new Map<string, RoadmapIssue>();
  for (const issue of issues) {
    if (issue.parentKey !== epicKey) continue;
    if (skip.has(issue.key.toUpperCase())) leftOut.push({ key: issue.key, reason: "excluded" });
    else if (!BUILT_TYPES.includes(issue.type.toLowerCase())) leftOut.push({ key: issue.key, reason: `${issue.type} is not built` });
    else chosen.set(issue.key, issue);
  }
  const number = (key: string) => Number(key.split("-").pop());
  const blockers = new Map([...chosen].map(([key, issue]) => [key, new Set(issue.blockedBy.filter((other) => chosen.has(other)))]));
  const keys: string[] = [];
  while (blockers.size > 0) {
    const ready = [...blockers].filter(([, waiting]) => waiting.size === 0).map(([key]) => key).sort((a, b) => number(a) - number(b));
    if (ready.length === 0) throw new Error(`The stories ${[...blockers.keys()].join(", ")} block each other, so they cannot be ordered. Fix the links in the tracker.`);
    const next = ready[0];
    keys.push(next);
    blockers.delete(next);
    for (const waiting of blockers.values()) waiting.delete(next);
  }
  return { keys, leftOut };
}

/** Where one story stands, from what the tracker, the intake and its run say. */
export function classify(facts: StoryFacts, names: StatusNames): { status: StoryStatus; reason?: string } {
  const status = facts.jiraStatus.toLowerCase();
  if (facts.category === "done") return { status: "done" };
  if (facts.intake === "queued" || facts.intake === "running" || (facts.released && lower(names.active).includes(status))) return { status: "running", reason: facts.jiraStatus };
  // The tracker wins over the intake's own record: a person who accepted a story whose run failed (for example on a review finding they
  // chose to leave open) moves it to the done status, and the chain goes on.
  if (facts.pullRequests.length > 0 && lower(names.delivered ?? []).includes(status)) return { status: "delivered" };
  if (lower(names.stuck).includes(status) || ["failed", "needs-info", "waiting"].includes(facts.intake ?? "")) return { status: "stuck", reason: facts.jiraStatus };
  if (facts.pullRequests.length > 0) return { status: "delivered" };
  // Handed over, but the intake has not taken it and it is not in one of its statuses: something refused it. Waiting is safer than handing it over again.
  if (facts.released) return { status: "stuck", reason: `handed over but not picked up (${facts.jiraStatus})` };
  return { status: "pending" };
}

/**
 * What to do next. Stories are built one at a time in chain order: the first pending story is released once the story before it is
 * delivered or done, and starts from that story's branch (the base when it is the first, or when the story before it is merged).
 * With prsIntoBase every pull request already goes to the base, so nothing is moved and nothing waits for a merge.
 */
export function nextActions(chain: ChainStory[], base: string, prsIntoBase = false): NextActions {
  const retarget: NextActions["retarget"] = [];
  if (!prsIntoBase) chain.forEach((story, index) => {
    const before = chain[index - 1];
    const stacked = story.released && story.released !== base;
    if (stacked && before?.merged && !story.retargeted && story.pullRequests.length > 0) retarget.push({ key: story.key, urls: story.pullRequests, to: base });
  });

  let previous: ChainStory | undefined;
  for (const story of chain) {
    if (story.status === "running" || story.status === "stuck") {
      return { retarget, waitingOn: { key: story.key, reason: story.reason ?? story.status }, finished: false };
    }
    if (story.status === "pending") {
      const from = previous && !previous.merged && previous.branch ? previous.branch : base;
      return { release: { key: story.key, from }, retarget, finished: false };
    }
    previous = story;
  }
  // Everything is built. The run is finished once no pull request is still stacked on another story's branch.
  if (prsIntoBase) return { retarget, finished: true };
  const stacked = chain.findIndex((story, index) => story.status === "delivered" && story.released && story.released !== base && !story.retargeted && !chain[index - 1]?.merged);
  if (stacked > 0) return { retarget, waitingOn: { key: chain[stacked - 1].key, reason: "its pull request is waiting to be merged" }, finished: false };
  return { retarget, finished: retarget.length === 0 };
}
