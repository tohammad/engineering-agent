/**
 * What an application says about epics: the labels its stories carry when they are created from a document, the
 * branch they target, and how many the agent may propose at once. Written in the application's policy.yaml.
 */
export interface EpicPolicy {
  /** Put on every story and epic made from a document, so they can be found, or removed, together. */
  labels: string[];
  /** The "Target branch" the created stories name, when the application keeps a field for it. */
  targetBranch?: string;
  /** The most stories one document may produce. */
  maxStories: number;
}

export const defaultEpics: EpicPolicy = { labels: [], maxStories: 12 };

const text = (value: unknown) => String(value ?? "").trim();

/** Reads the `epics:` part of policy.yaml. Mistakes are errors, so a typo cannot silently change what gets created. */
export function normalizeEpics(raw: Record<string, any> | undefined, source = "policy.yaml"): EpicPolicy {
  if (!raw) return defaultEpics;
  const labels = (Array.isArray(raw.labels) ? raw.labels : []).map(text).filter(Boolean);
  for (const label of labels) if (/\s/.test(label)) throw new Error(`${source} epics.labels has "${label}", which contains a space. Jira labels cannot.`);
  const maxStories = raw.max_stories === undefined ? defaultEpics.maxStories : Number(raw.max_stories);
  if (!Number.isInteger(maxStories) || maxStories < 1 || maxStories > 40) throw new Error(`${source} epics.max_stories is "${raw.max_stories}". Use a whole number from 1 to 40.`);
  const targetBranch = text(raw.target_branch);
  return { labels: [...new Set(labels)], ...(targetBranch ? { targetBranch } : {}), maxStories };
}
