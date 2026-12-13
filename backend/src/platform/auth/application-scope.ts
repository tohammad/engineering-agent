import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The application a signed-in person chose when they signed in. Everything a console request does is limited to it until they sign out, so a
 * page can never fall back to another application (and send their keys to another Jira site). Work no request started (the intake, epic runs,
 * schedules, sweeps) has no scope and sees every application.
 */
const scope = new AsyncLocalStorage<string>();

export function withApplicationScope<T>(applicationId: string | undefined, work: () => T): T {
  return applicationId ? scope.run(applicationId, work) : work();
}

/** The session's application, when the current request has one. */
export const scopedApplicationId = (): string | undefined => scope.getStore();

/** The applications the current request may use: only the session's one, or all of them outside a request. */
export function scopedApplications<T extends { id: string }>(applications: T[]): T[] {
  const id = scope.getStore();
  return id ? applications.filter((app) => app.id === id) : applications;
}
