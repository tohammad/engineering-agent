import fs from "node:fs";
import path from "node:path";

function pauseFile(stateDir: string, storyKey: string) {
  return path.join(stateDir, `${storyKey}.pause`);
}

/** Asks the running orchestrator to stop before the next stage. The stage already in progress finishes first. */
export function requestPause(stateDir: string, storyKey: string) {
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(pauseFile(stateDir, storyKey), new Date().toISOString());
}

export function pauseRequested(stateDir: string, storyKey: string) {
  return fs.existsSync(pauseFile(stateDir, storyKey));
}

export function clearPause(stateDir: string, storyKey: string) {
  fs.rmSync(pauseFile(stateDir, storyKey), { force: true });
}

function cancelFile(stateDir: string, storyKey: string) {
  return path.join(stateDir, `${storyKey}.cancel`);
}

/** Asks the running orchestrator to stop for good. It is checked before each stage, and a Claude session in the middle of one is interrupted. */
export function requestCancel(stateDir: string, storyKey: string) {
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(cancelFile(stateDir, storyKey), new Date().toISOString());
}

export function cancelRequested(stateDir: string, storyKey: string) {
  return fs.existsSync(cancelFile(stateDir, storyKey));
}

export function clearCancel(stateDir: string, storyKey: string) {
  fs.rmSync(cancelFile(stateDir, storyKey), { force: true });
}
