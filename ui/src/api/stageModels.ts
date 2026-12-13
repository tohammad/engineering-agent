import { request } from "./client";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface StageChoice {
  model?: string;
  effort?: Effort;
}

export interface StageModel {
  id: string;
  label: string;
  about: string;
  /** Whether the stage is a heavy one: it writes code, or reads a lot. */
  heavy: boolean;
  model: string | null;
  effort: Effort | null;
  modelSource: "console" | "agent.yaml" | "default";
  effortSource: "console" | "agent.yaml" | "default";
  suggested?: StageChoice;
}

export interface ModelRow { model: string; runs: number; costUsd: number; perRunUsd: number; failed: number }

export interface StageAdvice {
  id: string;
  runs: number;
  costUsd: number;
  byModel: ModelRow[];
  verdict: "switch" | "keep" | "fine" | "no-data";
  recommend?: StageChoice;
  reason: string;
  savingUsd?: number;
  comparison?: { from: ModelRow; to: ModelRow; perRunChange: number; note: string };
}

export interface StageModels {
  advice: { stages: StageAdvice[]; savingUsd: number; basis: string };
  stages: StageModel[];
  models: string[];
  efforts: Effort[];
  /** What a stage with nothing chosen runs with: CLAUDE_MODEL and CLAUDE_EFFORT. */
  installation: { model: string; effort: Effort };
}

export const loadStageModels = (token: string) => request<StageModels>("/api/stage-models", token);

/** Saves what is chosen for each stage. A stage with nothing chosen goes back to agent.yaml and the installation's default. */
export const saveStageModels = (token: string, stages: Record<string, StageChoice>) => request<StageModels>("/api/stage-models", token, { method: "PUT", body: JSON.stringify({ stages }) });

export interface StoryCost {
  runs: number;
  tokens: number;
  costUsd: number;
  byStage: Array<{ phase: string; runs: number; tokens: number; costUsd: number }>;
  shared: boolean;
  unmetered: number;
  billing: "api" | "subscription" | "mixed" | "unknown";
}

/** What the agent used on each story. An estimate, not a bill. Stories with nothing recorded are left out. */
export const loadStoryCosts = (token: string, keys: string[]) => request<{ stories: Record<string, StoryCost> }>(`/api/usage/stories?keys=${encodeURIComponent(keys.join(","))}`, token);
