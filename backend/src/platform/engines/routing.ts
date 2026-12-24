import fs from "node:fs";
import path from "node:path";
import type { EffortLevel, Phase } from "../../types.js";

/** The stages that start an agent session, with what each does. The model and effort of each can be chosen. */
export const routedStages: Array<{ id: Phase; label: string; about: string; heavy: boolean }> = [
  { id: "grooming", label: "Readiness check", about: "Scores a story before it starts. Reads, never edits.", heavy: false },
  { id: "story_writing", label: "Story writing and refine", about: "Rewrites a story in the application's format.", heavy: false },
  { id: "bug_investigation", label: "Bug investigation", about: "Finds the root cause of a bug. Reads, never edits.", heavy: true },
  { id: "impact_analysis", label: "Impact analysis", about: "Works out what a change touches. Reads, never edits.", heavy: true },
  { id: "test_design", label: "Test design", about: "Plans the tests for a story. Reads, never edits.", heavy: false },
  { id: "development", label: "Development", about: "Writes the code.", heavy: true },
  { id: "developer_testing", label: "Developer testing", about: "Writes and runs the story's own tests.", heavy: true },
  { id: "integration_testing", label: "Integration testing", about: "Writes and runs integration tests.", heavy: true },
  { id: "test_kit", label: "Test kit", about: "Writes the story's test kit and fixes what its local run finds.", heavy: false },
  { id: "pull_request", label: "Pull request description", about: "Writes the pull request title and description.", heavy: false },
  { id: "pr_review", label: "Pull request review", about: "Reviews a pull request. Reads, never edits.", heavy: true },
  { id: "pr_report", label: "Pull request report", about: "Summarises a pull request for a report.", heavy: false },
];

export const efforts: EffortLevel[] = ["low", "medium", "high", "xhigh", "max"];

/** Models offered in the console. Any other id can still be typed. */
export const knownModels = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"];

/** What the suggested setting is: the small model for scoring and text work, the middle one for reading, the installation's own for code. */
export const suggested: Record<string, { model?: string; effort?: EffortLevel }> = {
  grooming: { model: "claude-haiku-5-5", effort: "low" },
  story_writing: { model: "claude-haiku-5-5", effort: "low" },
  pull_request: { model: "claude-haiku-5-5", effort: "low" },
  pr_report: { model: "claude-haiku-5-5", effort: "low" },
  test_design: { model: "claude-sonnet-5-5", effort: "medium" },
  test_kit: { model: "claude-sonnet-5-5", effort: "medium" },
  bug_investigation: { model: "claude-sonnet-5-5", effort: "medium" },
  impact_analysis: { model: "claude-sonnet-5-5", effort: "medium" },
  pr_review: { model: "claude-sonnet-5-5", effort: "medium" },
};

export interface StageChoice {
  model?: string;
  effort?: EffortLevel;
}

const stageIds = new Set<string>(routedStages.map((stage) => stage.id));
const modelPattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]{1,80}$/;

/** Checks one stage's choice and drops what is not valid, so a bad file or request never reaches a session. */
export function cleanChoice(value: unknown): StageChoice {
  const raw = (value ?? {}) as { model?: unknown; effort?: unknown };
  const model = typeof raw.model === "string" ? raw.model.trim() : "";
  const effort = typeof raw.effort === "string" ? raw.effort.trim().toLowerCase() : "";
  return { ...(modelPattern.test(model) ? { model } : {}), ...(efforts.includes(effort as EffortLevel) ? { effort: effort as EffortLevel } : {}) };
}

export function cleanChoices(value: unknown): Record<string, StageChoice> {
  const out: Record<string, StageChoice> = {};
  for (const [id, choice] of Object.entries((value ?? {}) as Record<string, unknown>)) {
    if (!stageIds.has(id)) continue;
    const clean = cleanChoice(choice);
    if (clean.model || clean.effort) out[id] = clean;
  }
  return out;
}

/**
 * Which model and effort each stage runs with. Three layers, the last one that says something wins: the installation's own (CLAUDE_MODEL and
 * CLAUDE_EFFORT), then agent.yaml (claude.stages), then what a person chose in the console, kept in the state folder. A run that names its own
 * effort (--effort, or a label such as urgent) still wins over the stage's.
 */
class StageRouting {
  private defaults: Record<string, StageChoice> = {};
  private file: string | undefined;
  private saved: Record<string, StageChoice> = {};

  configure(options: { defaults?: Record<string, StageChoice>; stateDir?: string }) {
    this.defaults = options.defaults ?? {};
    if (options.stateDir) {
      this.file = path.join(options.stateDir, "stage-models.json");
      try {
        this.saved = cleanChoices(JSON.parse(fs.readFileSync(this.file, "utf8")));
      } catch {
        this.saved = {};
      }
    }
  }

  modelFor(phase: Phase): string | undefined {
    return this.saved[phase]?.model ?? this.defaults[phase]?.model;
  }

  effortFor(phase: Phase): EffortLevel | undefined {
    return this.saved[phase]?.effort ?? this.defaults[phase]?.effort;
  }

  /** What each stage has and where it came from, for the console. */
  view() {
    return routedStages.map((stage) => ({
      ...stage,
      model: this.saved[stage.id]?.model ?? this.defaults[stage.id]?.model ?? null,
      effort: this.saved[stage.id]?.effort ?? this.defaults[stage.id]?.effort ?? null,
      modelSource: this.saved[stage.id]?.model ? "console" : this.defaults[stage.id]?.model ? "agent.yaml" : "default",
      effortSource: this.saved[stage.id]?.effort ? "console" : this.defaults[stage.id]?.effort ? "agent.yaml" : "default",
      ...(suggested[stage.id] ? { suggested: suggested[stage.id] } : {}),
    }));
  }

  /** Replaces what was chosen in the console. A stage left out, or with nothing chosen, goes back to agent.yaml and the installation's default. */
  save(choices: Record<string, StageChoice>) {
    this.saved = cleanChoices(choices);
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.saved, null, 2));
  }
}

export const stageRouting = new StageRouting();
