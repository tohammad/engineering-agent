import type { AgentConfig } from "../config/index.js";
import type { Actor } from "./actor.js";
import { personalEnv } from "./personal.js";
import { openCredential } from "./service.js";
import type { UserCredentialStore } from "./store.js";
import { credentialServices } from "./types.js";

/**
 * Builds who the agent acts as for one signed-in person, from their own saved keys. The keys are opened here, in the server, and used from
 * the environment this returns; they are never sent to the browser. A short cache spares the database on every request; saving or removing
 * a key forgets it at once.
 */
export class ActorResolver {
  private readonly cache = new Map<string, { at: number; actor: Actor }>();

  constructor(
    private readonly options: { config: Pick<AgentConfig, "applications" | "accounts">; store: UserCredentialStore; key: Buffer | null; ttlMs?: number; now?: () => number; base?: NodeJS.ProcessEnv }
  ) {}

  forget(userId: string) {
    this.cache.delete(userId.trim().toLowerCase());
  }

  async actorFor(userId: string): Promise<Actor> {
    const id = userId.trim().toLowerCase();
    const now = (this.options.now ?? Date.now)();
    const cached = this.cache.get(id);
    if (cached && now - cached.at < (this.options.ttlMs ?? 15_000)) return cached.actor;
    const opened = (await Promise.all(credentialServices.map((service) => openCredential(this.options.store, this.options.key, id, service)))).filter((item) => item !== null);
    const actor: Actor = { userId: id, env: personalEnv(this.options.config, opened, this.options.base, id), isolated: true };
    this.cache.set(id, { at: now, actor });
    return actor;
  }
}
