import fs from "node:fs";
import path from "node:path";

/**
 * How long a run that left no process record can go without writing an event before it is taken to be gone. This is only a guess for runs
 * started before process records existed: a stage can run quietly for ten minutes, such as a browser test suite.
 */
export const quietMs = 15 * 60 * 1000;

function pidFile(stateDir: string, key: string) {
  return path.join(stateDir, `${key}.pid`);
}

/**
 * Records that this process is running the given runs, for as long as it lives. The console runs inside its own server and knows what it
 * started; a run started from a terminal is a separate process, and this record is how the console learns it is still going.
 */
export function recordRunProcess(stateDir: string, keys: string[], pid: number = process.pid): () => void {
  fs.mkdirSync(stateDir, { recursive: true });
  const files = keys.map((key) => pidFile(stateDir, key));
  for (const file of files) fs.writeFileSync(file, String(pid));
  let removed = false;
  const remove = () => {
    if (removed) return;
    removed = true;
    for (const file of files) {
      try {
        if (fs.readFileSync(file, "utf8").trim() === String(pid)) fs.rmSync(file, { force: true });
      } catch {
        // Already gone, or taken over by a newer process: leave it.
      }
    }
  };
  process.once("exit", remove);
  return remove;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The type of the last event in a run's log, or undefined when there is none. Only the end of the file is read. */
function lastEventType(file: string): string | undefined {
  const size = fs.statSync(file).size;
  const length = Math.min(size, 16 * 1024);
  const buffer = Buffer.alloc(length);
  const fd = fs.openSync(file, "r");
  try {
    fs.readSync(fd, buffer, 0, length, size - length);
  } finally {
    fs.closeSync(fd);
  }
  const lines = buffer.toString("utf8").split("\n").map((line) => line.trim()).filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      return String((JSON.parse(lines[index]) as { type?: unknown }).type ?? "");
    } catch {
      // The first line read may be cut in half; a line that is not JSON is skipped.
    }
  }
  return undefined;
}

/**
 * True when a saved run has a stage going that this server did not start, such as a run started from a terminal. The server cannot stop its
 * session, but that process reads the pause and cancel flags between stages, and a second process must not be started for the same story
 * while it goes. A run with a process record is going while that process lives. One without (started before records existed) is judged by
 * its event log: written to recently, and not ending with the run's own end.
 */
export function activeElsewhere(stateDir: string, key: string, now: number = Date.now()): boolean {
  try {
    const recorded = Number.parseInt(fs.readFileSync(pidFile(stateDir, key), "utf8"), 10);
    if (Number.isInteger(recorded) && recorded > 0) return processAlive(recorded);
  } catch {
    // No record: judge by the log below.
  }
  const file = path.join(stateDir, `${key}.events.jsonl`);
  try {
    if (now - fs.statSync(file).mtimeMs >= quietMs) return false;
    return lastEventType(file) !== "run_end";
  } catch {
    return false;
  }
}
