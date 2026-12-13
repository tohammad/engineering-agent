import type { HistorySettings } from "../config/index.js";
import type { AgentRunSnapshot, AgentUsage } from "../../types.js";

import { UsageContext } from "./context.js";
import { emptyModel, openUsageStore, SessionTotals, UsageStore } from "./store.js";
import { UsageEvent, UsageModel } from "./types.js";
import { currentActor } from "../usercredentials/actor.js";

const positive = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0);

/** What a call used by itself: for a session that reports running totals, the totals minus what was already recorded for it. */
export function shareOf(usage: AgentUsage, previous?: SessionTotals) {
  const models: Record<string, UsageModel> = {};
  for (const [name, now] of Object.entries(usage.models)) {
    const before = usage.cumulative ? previous?.models[name] ?? emptyModel() : emptyModel();
    models[name] = {
      inputTokens: positive(now.inputTokens - before.inputTokens),
      outputTokens: positive(now.outputTokens - before.outputTokens),
      cacheReadTokens: positive(now.cacheReadTokens - before.cacheReadTokens),
      cacheWriteTokens: positive(now.cacheWriteTokens - before.cacheWriteTokens),
      costUsd: positive(now.costUsd - before.costUsd),
      webSearches: positive(now.webSearches - before.webSearches),
    };
  }
  const total = usage.costUsd ?? Object.values(usage.models).reduce((sum, model) => sum + model.costUsd, 0);
  return { models, costUsd: positive(total - (usage.cumulative ? previous?.costUsd ?? 0 : 0)) };
}

export interface EventMeta {
  runId: string;
  accountId: string;
  engine: string;
  phase?: string;
  context: UsageContext;
  at?: Date;
}

/** The event for one call. Pure: the clock, the account and the earlier totals are given. */
export function eventFrom(usage: AgentUsage, previous: SessionTotals | undefined, meta: EventMeta): UsageEvent {
  const { models, costUsd } = shareOf(usage, previous);
  const all = Object.values(models);
  const sum = (pick: (model: UsageModel) => number) => all.reduce((total, model) => total + pick(model), 0);
  return {
    id: meta.runId,
    at: (meta.at ?? new Date()).toISOString(),
    accountId: meta.accountId,
    engine: meta.engine,
    ...(usage.sessionId ? { sessionId: usage.sessionId } : {}),
    ...(meta.phase ? { phase: meta.phase } : {}),
    ...(meta.context.runKey ? { runKey: meta.context.runKey } : {}),
    ...(meta.context.applicationId ? { applicationId: meta.context.applicationId } : {}),
    models,
    inputTokens: sum((model) => model.inputTokens),
    outputTokens: sum((model) => model.outputTokens),
    cacheReadTokens: sum((model) => model.cacheReadTokens),
    cacheWriteTokens: sum((model) => model.cacheWriteTokens),
    costUsd,
    ...(usage.durationMs !== undefined ? { durationMs: usage.durationMs } : {}),
    ...(usage.unmetered ? { unmetered: true } : {}),
    ...(usage.failed ? { failed: true } : {}),
  };
}

export interface RecordInput extends Omit<EventMeta, "at"> {
  snapshot: AgentRunSnapshot;
}

/**
 * Records what agents used. It never gets in the way: a store that is down or a record that fails is logged and the run
 * carries on. The store opens when first needed, so a command line tool that never calls an agent never opens one.
 */
export class UsageRecorder {
  private opening?: Promise<UsageStore | undefined>;
  private settings?: { history: HistorySettings; stateDir: string; retainDays: number };
  private readonly seen = new Set<string>();
  log: (message: string) => void = (message) => console.error(message);

  configure(settings: { history: HistorySettings; stateDir: string; retainDays: number }) {
    this.settings = settings;
  }

  /** Uses this store instead of opening one, so the server and the recorder share it. */
  useStore(store: UsageStore) {
    this.opening = Promise.resolve(store);
  }

  private store() {
    if (!this.opening) {
      this.opening = (async () => {
        if (!this.settings) return undefined;
        try {
          const store = await openUsageStore(this.settings.history, this.settings.stateDir);
          await store.prune(new Date(Date.now() - this.settings.retainDays * 86_400_000)).catch(() => undefined);
          return store;
        } catch (error) {
          this.log(`Usage is not being recorded: ${error instanceof Error ? error.message : String(error)}`);
          return undefined;
        }
      })();
    }
    return this.opening;
  }

  async record(input: RecordInput): Promise<UsageEvent | undefined> {
    const usage = input.snapshot.usage;
    if (!usage || this.seen.has(input.runId)) return undefined;
    this.seen.add(input.runId);
    try {
      const store = await this.store();
      if (!store) return undefined;
      if (await store.has(input.runId)) return undefined;
      const previous = usage.cumulative && usage.sessionId ? await store.sessionTotals(usage.sessionId) : undefined;
      // Whose key paid for it: the person the call ran for. The operator's own scripts and unattended work have no owner.
      const actor = currentActor();
      const owner = actor && actor.isolated ? actor.userId : undefined;
      const event = { ...eventFrom(usage, previous, input), ...(owner ? { owner } : {}) };
      await store.add(event);
      if (usage.plan && usage.plan.windows.length > 0) await store.setPlan({ accountId: input.accountId, at: event.at, ...(usage.plan.subscription ? { subscription: usage.plan.subscription } : {}), windows: usage.plan.windows });
      return event;
    } catch (error) {
      this.log(`Could not record usage for ${input.runId}: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }

  async close() {
    const store = await this.opening;
    await store?.close();
    this.opening = undefined;
  }
}

/** The one recorder of this process. */
export const usageRecorder = new UsageRecorder();
