import { AsyncLocalStorage } from "node:async_hooks";

/** What stops one run. The server triggers it; an agent session that is working on the run registers how to interrupt itself. */
export class RunStop {
  stopped = false;
  private readonly listeners = new Set<() => void>();

  /** Registers an interruption. Called at once when the run was already stopped. Returns how to take it back. */
  onStop(listener: () => void): () => void {
    if (this.stopped) {
      listener();
      return () => undefined;
    }
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  trigger() {
    this.stopped = true;
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // An interruption that fails leaves the run to stop at the next stage.
      }
    }
  }
}

/** Thrown into a run whose session was interrupted because a person cancelled it. */
export class RunCancelled extends Error {
  constructor() {
    super("The run was cancelled.");
    this.name = "RunCancelled";
  }
}

const output = new AsyncLocalStorage<{ append: (text: string) => void; stop?: RunStop }>();

export function withRunOutput<T>(append: (text: string) => void, fn: () => Promise<T>, stop?: RunStop) {
  return output.run({ append, stop }, fn);
}

/** The stop of the run this code is working for, when there is one. */
export const currentRunStop = () => output.getStore()?.stop;

export function writeRunOutput(text: string) {
  output.getStore()?.append(text);
  process.stdout.write(text);
}
