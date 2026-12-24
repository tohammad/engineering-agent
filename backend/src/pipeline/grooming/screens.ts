import fs from "node:fs";
import path from "node:path";

import { childEnvironment } from "../../platform/config/env.js";
import type { ScreenCatalogue } from "../../platform/policy/screens.js";
import type { IssueTracker } from "../../connectors/trackers/types.js";
import type { Application } from "../../types.js";
import { runCommand, workingDirectory } from "../integration/runner.js";
import { postComment } from "./refine.js";

export interface CapturedScreen {
  id: string;
  name: string;
  about: string;
  /** The PNG on disk. */
  file: string;
}

type Run = typeof runCommand;

/**
 * Takes a picture of each screen by running the application's own capture suite once per screen, with CAPTURE_SCREEN (the id) and CAPTURE_OUT
 * (where to write the PNG). The suite signs in and reads: nothing is created or changed. A screen that cannot be captured (the stack is not
 * answering, the sign-in was refused, the account has nothing to show) is skipped and logged; this never throws.
 */
export async function captureScreens(options: { app: Application; catalogue: ScreenCatalogue; ids: string[]; workspaceRoot: string; outDir: string; log: (message: string) => void; run?: Run }): Promise<CapturedScreen[]> {
  const { app, catalogue, log } = options;
  const run = options.run ?? runCommand;
  const suite = app.integration.suites.find((item) => item.name === catalogue.suite);
  if (!suite) {
    log(`Screens: the capture suite "${catalogue.suite}" is not in ${app.name}'s integration_testing.suites, so no picture was taken.`);
    return [];
  }
  const cwd = workingDirectory({ app, workspaceRoot: options.workspaceRoot }, suite.repository, suite.dir);
  fs.mkdirSync(options.outDir, { recursive: true });
  const shots: CapturedScreen[] = [];
  for (const id of options.ids) {
    const screen = catalogue.screens.find((item) => item.id === id);
    if (!screen) continue;
    const file = path.join(options.outDir, `${id}.png`);
    try {
      // A slow page now and then is not a reason to give up, so it is tried once more. A refused sign-in is never tried again: the accounts
      // are shared and lock after a few failed attempts.
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        fs.rmSync(file, { force: true });
        const result = await run(suite.command, { cwd, env: { ...childEnvironment(), ...suite.env, CAPTURE_SCREEN: id, CAPTURE_OUT: file, CI: "1" }, timeoutMs: Math.max(1, suite.timeoutMinutes) * 60_000 });
        if (fs.existsSync(file) && fs.statSync(file).size > 0) {
          shots.push({ id, name: screen.name, about: screen.about, file });
          break;
        }
        const refused = /not signing in|sign-?in (was )?refused|login failed|invalid credentials|account is locked|no more attempts/i.test(result.tail);
        const why = result.tail.split("\n").map((line) => line.trim()).filter(Boolean).slice(-8).join(" | ").slice(0, 900);
        log(`Screens: no picture of ${screen.name} (${result.timedOut ? "it timed out" : `exit ${result.exitCode}`}, attempt ${attempt}). ${why}`);
        if (refused) break;
      }
    } catch (error) {
      log(`Screens: could not capture ${screen.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return shots;
}

/** What the comment says about the pictures: which screen each is, and where it was taken. */
export function screensComment(shots: CapturedScreen[], catalogue: Pick<ScreenCatalogue, "environment">, key: string) {
  return [
    "### Screens this story changes",
    `Pictures of the screens as they are today on ${catalogue.environment}, attached to this story. They show the current screen, before the change.`,
    ...shots.map((shot) => `- **${shot.name}**${shot.about ? `: ${shot.about}` : ""} (attached as ${key}-${shot.id}.png)`),
  ].join("\n");
}

/** Attaches the pictures to the story and says so in one comment. Returns the names of the screens attached. A tracker that cannot attach files is skipped. */
export async function attachScreens(tracker: Partial<Pick<IssueTracker, "addAttachment" | "addComment" | "addRichComment">>, key: string, shots: CapturedScreen[], catalogue: Pick<ScreenCatalogue, "environment">, log: (message: string) => void): Promise<string[]> {
  if (shots.length === 0) return [];
  if (!tracker.addAttachment) {
    log(`Screens: this tracker cannot attach files, so the pictures for ${key} were not attached.`);
    return [];
  }
  const attached: CapturedScreen[] = [];
  for (const shot of shots) {
    try {
      await tracker.addAttachment(key, `${key}-${shot.id}.png`, fs.readFileSync(shot.file), "image/png");
      attached.push(shot);
    } catch (error) {
      log(`Screens: could not attach ${shot.name} to ${key}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (attached.length > 0) await postComment(tracker, key, screensComment(attached, catalogue, key)).catch((error) => log(`Screens: could not comment on ${key}: ${error instanceof Error ? error.message : String(error)}`));
  return attached.map((shot) => shot.name);
}

/** Which screens already have a picture on which story, so a story refined again does not collect the same picture every time. */
export class ScreenLog {
  private readonly file: string;

  constructor(stateDir: string) {
    this.file = path.join(stateDir, "screens-attached.json");
  }

  private read(): Record<string, string[]> {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return parsed && typeof parsed === "object" ? (parsed as Record<string, string[]>) : {};
    } catch {
      return {};
    }
  }

  has(key: string, id: string) {
    return (this.read()[key] ?? []).includes(id);
  }

  add(key: string, ids: string[]) {
    const all = this.read();
    all[key] = [...new Set([...(all[key] ?? []), ...ids])];
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(all, null, 1));
    } catch {
      // A convenience: nothing fails because this could not be written.
    }
  }
}
