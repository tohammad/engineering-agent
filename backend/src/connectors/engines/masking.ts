import { privacy } from "../../platform/privacy/index.js";
import type { AgentRunners } from "./index.js";

/**
 * The last step before text reaches an agent: every prompt and every follow-up is checked, and sensitive values (emails, phone numbers, bank
 * accounts, personal names, secrets and so on) are replaced by stand-ins. Everything the agent is asked goes through here, whatever started it:
 * a story, a bug, a pull request review, a refine, a data question. What was replaced is counted, never kept.
 */
export function masking(base: AgentRunners): AgentRunners {
  return {
    ...base,
    launch: (app, prompt, phase) => base.launch(app, privacy.protect("prompt", prompt), phase),
    followUp: (agentId, prompt, phase) => base.followUp(agentId, privacy.protect("prompt", prompt), phase),
  };
}
