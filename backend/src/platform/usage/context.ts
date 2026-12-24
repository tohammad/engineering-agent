import { AsyncLocalStorage } from "node:async_hooks";

/** What a call to an agent is for, so its use can be told apart: the story, the application, and the kind of work. */
export interface UsageContext {
  runKey?: string;
  applicationId?: string;
}

const storage = new AsyncLocalStorage<UsageContext>();

/** Runs fn with this context. Every agent call made inside it, however deep, is recorded against it. */
export function withUsageContext<T>(context: UsageContext, fn: () => T): T {
  return storage.run({ ...storage.getStore(), ...context }, fn);
}

export const currentUsageContext = (): UsageContext => storage.getStore() ?? {};
