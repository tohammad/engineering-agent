import fs from "node:fs";
import path from "node:path";

import { AgentPaths, impactAnalysisFile } from "../../platform/config/paths.js";
import { Approval, CliOptions, Gate, Story } from "../../types.js";
import { fileSha256 } from "../receipts/receipt.js";

/** Who passed a gate and when. For the implementation gate, also exactly which plan they approved. */
export function approvalOf(gate: Gate, options: Pick<CliOptions, "startedBy" | "source" | "approveAll">, paths: AgentPaths, stories: Pick<Story, "key">[]): Approval {
  const plans = gate === "gate_implementation" ? stories.map((story) => impactAnalysisFile(paths, story.key)).filter((file) => fs.existsSync(file)) : [];
  return {
    gate,
    by: options.startedBy ?? options.source ?? "command line",
    at: new Date().toISOString(),
    ...(options.approveAll ? { inAdvance: true } : {}),
    ...(plans.length ? { plans: plans.map((file) => ({ name: path.basename(file), sha256: fileSha256(file) })) } : {}),
  };
}
