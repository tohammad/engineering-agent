import { writingStyle } from "../../platform/writing/style.js";
import { assessReadiness, ReadinessPolicy } from "../../pipeline/grooming/groom.js";

export type FlagKind = "cannot_show" | "assumption" | "question";

/** Something a person should know before the story is built: it cannot be shown, it was assumed, or it needs an answer. */
export interface PlanFlag {
  kind: FlagKind;
  text: string;
}

export interface PlannedStory {
  /** The agent's own handle for the story (S1, S2, ...), used by dependsOn. Not a Jira key. */
  ref: string;
  /** The part of the document it comes from, such as a screen or section name. */
  section: string;
  summary: string;
  /** Markdown, in the application's story format. */
  description: string;
  dependsOn: string[];
  flags: PlanFlag[];
  /** What the checklist (no agent) says about the story as written, so weak ones are seen before they are created. */
  readiness?: { score: number; ready: boolean; questions: string[] };
}

export interface EpicPlan {
  epic: { summary: string; description: string };
  stories: PlannedStory[];
  /** Things about the document as a whole: gaps, contradictions, what was left out. */
  notes: string[];
}

export interface PlanSource {
  /** The file name or a title, shown in the drafts list and written on each story. */
  name: string;
}

const flagKinds = new Set<FlagKind>(["cannot_show", "assumption", "question"]);

const text = (value: unknown) => String(value ?? "").trim();
const lines = (value: unknown) => (Array.isArray(value) ? value.map(text).filter(Boolean) : []);

export interface PromptInput {
  applicationName: string;
  productName: string;
  /** The application's story format (its jira-story.md), when it has one. */
  template?: string;
  /** Where the converted text of the document is. The agent reads it, so a long document does not have to fit here. */
  documentPath: string;
  documentName: string;
  maxStories: number;
  /** What the person asked for, in their words. */
  guidance?: string;
  /** Titles of the epic's stories that already exist, so the plan does not repeat them. */
  existing?: string[];
  epicSummary?: string;
}

/** What the agent is asked to do: turn a requirement document into a small, ordered set of stories. */
export function epicPrompt(input: PromptInput) {
  return `You are turning a requirement document into Jira stories for ${input.applicationName}, part of ${input.productName}. You only read and write a plan. Do not change any file, and do not create anything in the tracker.

${writingStyle("analyst")}

Document: ${input.documentName}
Read it completely at: ${input.documentPath}
If that file lists other unpacked files (a template and scripts), read those too. They hold the real screens, text and data.
${input.guidance ? `\nWhat the person asked for:\n${input.guidance}\n` : ""}${input.epicSummary ? `\nThe stories go under the epic "${input.epicSummary}".\n` : ""}${input.existing?.length ? `\nThese stories already exist in the epic. Do not repeat them:\n${input.existing.map((item) => `- ${item}`).join("\n")}\n` : ""}
How to split it:
- At most ${input.maxStories} stories, usually fewer. Go section by section, and merge parts too small to build on their own.
- Each story is one change a team can build, test and show alone. Put the earliest, most basic ones first, and say in dependsOn which story must be done before another.
- Every story says which section of the document it comes from.
- Write each story in the format below, with acceptance criteria that can be tested. No angle-bracket placeholders such as <id>: use a real example or leave the line out.
- Be honest. If the document shows something the product cannot provide yet (the data does not exist, an integration is missing, a number has no source), do not hide it in the story. Add a flag with kind "cannot_show" and say what is missing. Use "assumption" for what you assumed, and "question" for what someone must answer before building.
- Do not invent requirements. Say what is not in the document instead.

Story format:
${input.template?.trim() || "A one-line user story (As a ..., I want ..., so that ...), a short description, and acceptance criteria as a bulleted list. Add an Out of scope line."}

Reply with a short summary in plain words, then one json block in exactly this shape and nothing after it:

\`\`\`json
{
  "epic": { "summary": "a short name for the whole piece of work", "description": "two or three sentences, markdown" },
  "stories": [
    {
      "ref": "S1",
      "section": "the section or screen of the document",
      "summary": "the outcome, in under 100 characters",
      "description": "the story in the format above, markdown",
      "dependsOn": [],
      "flags": [{ "kind": "cannot_show | assumption | question", "text": "..." }]
    }
  ],
  "notes": ["anything about the document as a whole that the team should know"]
}
\`\`\``;
}

export interface ParseOptions {
  maxStories: number;
  source: PlanSource;
  /** Written on every story that does not name a target branch itself. */
  targetBranch?: string;
}

/** The plan in a reply, checked and cleaned. Null when the reply has no readable plan. */
export function parseEpicPlan(reply: string, options: ParseOptions): EpicPlan | null {
  const blocks = [...reply.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((match) => match[1]);
  const candidates = blocks.length ? blocks.reverse() : [reply.slice(reply.indexOf("{"), reply.lastIndexOf("}") + 1)];
  for (const candidate of candidates) {
    let body: Record<string, any>;
    try {
      body = JSON.parse(candidate);
    } catch {
      continue;
    }
    if (!body || typeof body !== "object" || !Array.isArray(body.stories)) continue;
    const stories: PlannedStory[] = [];
    const used = new Set<string>();
    for (const item of body.stories as Array<Record<string, any>>) {
      const summary = text(item?.summary).replace(/\s+/g, " ").slice(0, 200);
      const description = text(item?.description);
      if (!summary || !description) continue;
      let ref = text(item.ref).replace(/[^A-Za-z0-9_-]/g, "");
      if (!ref || used.has(ref)) ref = `S${stories.length + 1}`;
      while (used.has(ref)) ref = `${ref}x`;
      used.add(ref);
      const flags: PlanFlag[] = [];
      for (const flag of Array.isArray(item.flags) ? (item.flags as Array<Record<string, unknown>>) : []) {
        const kind = text(flag?.kind).toLowerCase() as FlagKind;
        const detail = text(flag?.text);
        if (flagKinds.has(kind) && detail) flags.push({ kind, text: detail });
      }
      const section = text(item.section) || "Whole document";
      const branch = options.targetBranch && !/^\s*target branch\s*:/im.test(description) ? `\n\nTarget branch: ${options.targetBranch}` : "";
      stories.push({
        ref,
        section,
        summary,
        description: `${description}${branch}\n\nSource: ${options.source.name}, ${section}.`,
        dependsOn: lines(item.dependsOn),
        flags,
      });
    }
    if (stories.length === 0) continue;
    // A dependency on a story that is not in the plan (or on itself) is dropped, so publishing never waits on nothing.
    for (const story of stories) story.dependsOn = [...new Set(story.dependsOn)].filter((ref) => ref !== story.ref && used.has(ref));
    const epic = (body.epic ?? {}) as Record<string, unknown>;
    return {
      epic: { summary: text(epic.summary).slice(0, 200) || options.source.name, description: text(epic.description) },
      stories: stories.slice(0, options.maxStories),
      notes: lines(body.notes),
    };
  }
  return null;
}

/** Adds the checklist verdict to each story. It needs no agent, so it is cheap and always runs. */
export function withReadiness(plan: EpicPlan, policy: ReadinessPolicy): EpicPlan {
  return {
    ...plan,
    stories: plan.stories.map((story) => {
      const report = assessReadiness({ key: story.ref, summary: story.summary, description: story.description }, undefined, [], policy);
      return { ...story, readiness: { score: report.score, ready: report.ready, questions: report.questions } };
    }),
  };
}

/** Puts the stories in an order that builds on itself: a story comes after the ones it depends on. */
export function inBuildOrder(stories: PlannedStory[]): PlannedStory[] {
  const byRef = new Map(stories.map((story) => [story.ref, story]));
  const ordered: PlannedStory[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (story: PlannedStory) => {
    if (state.get(story.ref) === "done") return;
    // A loop in the dependencies is cut where it is found, so the order is always complete.
    if (state.get(story.ref) === "visiting") return;
    state.set(story.ref, "visiting");
    for (const ref of story.dependsOn) {
      const dependency = byRef.get(ref);
      if (dependency) visit(dependency);
    }
    state.set(story.ref, "done");
    ordered.push(story);
  };
  stories.forEach(visit);
  return ordered;
}
