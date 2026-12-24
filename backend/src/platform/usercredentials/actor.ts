import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Who the agent is acting as right now, and the keys it may use. The server sets it once for each request, and everything that request
 * starts (a run, a review, a check) goes on inheriting it, however long it takes. So the code that talks to Jira, Bitbucket, Jenkins and
 * the agents asks for "the current keys" instead of reading the shared process environment, and one person's work can never use
 * another person's keys.
 */
export interface Actor {
  /** The person's email, or "token" for the operator's own scripts. */
  userId: string;
  /** The environment to read keys from. */
  env: NodeJS.ProcessEnv;
  /**
   * True when the keys are the person's own and nothing falls back to the shared ones. A missing key is then an error that says where
   * to add it, never a silent use of someone else's.
   */
  isolated: boolean;
}

const storage = new AsyncLocalStorage<Actor>();
let fallback: Actor | undefined;

/** Runs `work` (and everything it starts) as this actor. With none, it runs as whoever is current. */
export const runAs = <T>(actor: Actor | undefined, work: () => T): T => (actor ? storage.run(actor, work) : work());

/** Who acts when a request did not set one: work the server starts on its own, such as polling Jira. */
export const setDefaultActor = (actor: Actor | undefined) => {
  fallback = actor;
};

export const currentActor = (): Actor | undefined => storage.getStore() ?? fallback;

/** The environment to read keys from: the current actor's, or the process's own when nothing is isolated (the command line, single sign-on off). */
export const actorEnv = (): NodeJS.ProcessEnv => currentActor()?.env ?? process.env;

/** Whether keys come only from the signed-in person's own saved ones. */
export const isIsolated = (): boolean => currentActor()?.isolated === true;

/** The error for a key a person has not saved, with where to add it. */
export const missingKey = (what: string) => Object.assign(new Error(`Add your own ${what} key under Settings > Your keys first. Everyone uses their own keys, so this one is not taken from anyone else.`), { status: 400 });
