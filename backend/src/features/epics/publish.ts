import type { EpicPolicy } from "../../platform/policy/epics.js";
import type { IssueTracker } from "../../connectors/trackers/types.js";

import type { EpicDraft } from "./drafts.js";
import type { DraftStore } from "./store.js";
import { inBuildOrder } from "./plan.js";

export interface PublishRequest {
  /** An existing epic to put the stories in. */
  epicKey?: string;
  /** Or make a new one. */
  newEpic?: { summary: string; description?: string };
  /** Which of the plan's stories to create. All of them when empty. */
  refs?: string[];
  /** Extra labels, on top of the application's own. */
  labels?: string[];
}

export interface PublishResult {
  epic: { key: string; created: boolean };
  created: Array<{ ref: string; key: string; summary: string }>;
  /** Already created by an earlier publish, so left alone. */
  kept: Array<{ ref: string; key: string }>;
  failed: Array<{ ref: string; summary: string; error: string }>;
  /** Links between stories that could not be made. The stories exist; only the link is missing. */
  linkProblems: string[];
}

const labelPattern = /^[^\s,]+$/;

/** Labels for what is created: the application's, the person's, and nothing twice. */
export function labelsFor(policy: EpicPolicy, extra: string[] = []) {
  const labels = [...policy.labels, ...extra].map((label) => label.trim()).filter(Boolean);
  for (const label of labels) if (!labelPattern.test(label)) throw new Error(`The label "${label}" has a space or a comma. Jira labels cannot.`);
  return [...new Set(labels)];
}

/**
 * Creates the epic (if asked) and the selected stories under it, in the order they depend on each other. Every key is
 * saved in the draft as soon as it exists, so a publish that stops halfway can be run again and only makes what is
 * missing. It never creates a second epic for the same draft.
 */
export async function publishDraft(deps: { tracker: IssueTracker; policy: EpicPolicy; store: DraftStore; log?: (message: string) => void }, draft: EpicDraft, request: PublishRequest): Promise<PublishResult> {
  const { tracker, policy } = deps;
  const log = deps.log ?? (() => {});
  if (!draft.plan) throw new Error("This draft has no plan yet.");
  const labels = labelsFor(policy, request.labels);

  // The epic: the one this draft already made, else a chosen one, else a new one.
  if (!draft.epic) {
    if (request.epicKey) {
      const epic = await tracker.getStory(request.epicKey);
      if (!/^epic$/i.test(epic.issueType ?? "")) throw new Error(`${request.epicKey} is a ${epic.issueType || "issue"}, not an epic.`);
      if (epic.projectKey !== draft.projectKey) throw new Error(`${request.epicKey} is in ${epic.projectKey}, and these stories belong in ${draft.projectKey}.`);
      draft.epic = { key: request.epicKey, created: false };
    } else {
      const spec = request.newEpic ?? draft.plan.epic;
      const summary = spec.summary.trim();
      if (!summary) throw new Error("Give the new epic a name.");
      const made = await tracker.createIssue(draft.projectKey, summary, (spec.description ?? "").trim() || summary, ["Epic"], { markdown: true, epic: true, labels });
      draft.epic = { key: made.key, created: true };
      log(`Created epic ${made.key}: ${summary}`);
    }
    await deps.store.save(draft);
  }
  const epicKey = draft.epic.key;

  const wanted = new Set(request.refs?.length ? request.refs : draft.plan.stories.map((story) => story.ref));
  const known = new Set(draft.plan.stories.map((story) => story.ref));
  for (const ref of wanted) if (!known.has(ref)) throw new Error(`The plan has no story "${ref}".`);

  const result: PublishResult = { epic: draft.epic, created: [], kept: [], failed: [], linkProblems: [] };
  for (const story of inBuildOrder(draft.plan.stories).filter((item) => wanted.has(item.ref))) {
    const existing = draft.created[story.ref];
    if (existing) {
      result.kept.push({ ref: story.ref, key: existing });
      continue;
    }
    try {
      const made = await tracker.createIssue(draft.projectKey, story.summary, story.description, ["Story"], { parentKey: epicKey, labels, markdown: true });
      draft.created[story.ref] = made.key;
      await deps.store.save(draft);
      result.created.push({ ref: story.ref, key: made.key, summary: story.summary });
      log(`Created ${made.key} under ${epicKey}: ${story.summary}`);
      // The branch the agent builds on is a field, not only a line of text, so the intake can read it.
      if (policy.targetBranch && tracker.setFields) await tracker.setFields(made.key, { "Target branch": policy.targetBranch }).catch((error) => log(`Could not set Target branch on ${made.key}: ${error instanceof Error ? error.message : String(error)}`));
    } catch (error) {
      result.failed.push({ ref: story.ref, summary: story.summary, error: error instanceof Error ? error.message : String(error) });
    }
  }

  // "S2 depends on S1" becomes "S1 blocks S2" in the tracker. A link is made when either story was created just now, so a
  // story that was made earlier while its blocker failed still gets its link once the blocker exists.
  if (tracker.linkIssues) {
    const fresh = new Set(result.created.map((item) => item.ref));
    for (const story of draft.plan.stories) {
      const blocked = draft.created[story.ref];
      if (!blocked) continue;
      for (const dependency of story.dependsOn) {
        const blocker = draft.created[dependency];
        if (!blocker || !(fresh.has(story.ref) || fresh.has(dependency))) continue;
        await tracker.linkIssues("Blocks", blocker, blocked).catch((error) => result.linkProblems.push(`${blocker} blocks ${blocked}: ${error instanceof Error ? error.message : String(error)}`));
      }
    }
  }

  const allMade = draft.plan.stories.every((story) => draft.created[story.ref]);
  if (allMade) {
    draft.status = "published";
    draft.publishedAt = new Date().toISOString();
  }
  await deps.store.save(draft);
  return result;
}
