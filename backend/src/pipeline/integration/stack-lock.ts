/**
 * The test stack (the services on fixed ports, and the test database) is one thing shared by every run on this server.
 * Two runs that start it together would fail on the busy port or test each other's data, so they take turns, in the
 * order they asked, and say in the run's log that they are waiting. Runs that need no service are not held.
 */
const tails = new Map<string, Promise<void>>();
const waiting = new Map<string, number>();

export async function withLock<T>(name: string, log: (message: string) => void, work: () => Promise<T>, describe = "the test stack"): Promise<T> {
  const ahead = waiting.get(name) ?? 0;
  waiting.set(name, ahead + 1);
  const previous = tails.get(name) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((resolve) => (release = resolve));
  tails.set(name, previous.then(() => mine));
  if (ahead > 0) log(`Waiting for ${describe}: ${ahead} other run${ahead === 1 ? " is" : "s are"} using it or queued ahead of this one.`);
  const started = Date.now();
  await previous;
  if (ahead > 0) log(`Got ${describe} after waiting ${Math.round((Date.now() - started) / 1000)} seconds.`);
  try {
    return await work();
  } finally {
    waiting.set(name, (waiting.get(name) ?? 1) - 1);
    release();
  }
}

/** How many runs hold or wait for the lock. For tests and status. */
export function queued(name: string) {
  return waiting.get(name) ?? 0;
}
