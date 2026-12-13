import type { AgentRunners } from "./index.js";

import { currentUsageContext, UsageContext } from "../../platform/usage/context.js";
import { usageRecorder } from "../../platform/usage/recorder.js";

/**
 * The same agent, with each call it finishes recorded against its account: which account, which kind of work, and which story
 * (from the context the orchestrator set). Recording never changes what the agent returns and never fails a run.
 */
export function recording(base: AgentRunners, account: { id: string; engine: string }): AgentRunners {
  const meta = new Map<string, { phase?: string; context: UsageContext }>();
  const remember = (runId: string, phase: string | undefined, extra: UsageContext = {}) => meta.set(runId, { phase, context: { ...currentUsageContext(), ...extra } });
  return {
    ...base,
    launch: async (app, prompt, phase) => {
      const launched = await base.launch(app, prompt, phase);
      remember(launched.runId, phase, { applicationId: currentUsageContext().applicationId ?? app.id });
      return launched;
    },
    followUp: async (agentId, prompt, phase) => {
      const launched = await base.followUp(agentId, prompt, phase);
      remember(launched.runId, phase);
      return launched;
    },
    waitForRun: async (agentId, runId) => {
      const snapshot = await base.waitForRun(agentId, runId);
      const known = meta.get(runId);
      await usageRecorder.record({ runId, accountId: account.id, engine: account.engine, phase: known?.phase, context: known?.context ?? currentUsageContext(), snapshot });
      return snapshot;
    },
  };
}
