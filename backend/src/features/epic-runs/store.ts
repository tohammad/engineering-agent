import fs from "node:fs";
import path from "node:path";

/** One epic run, saved as a small file so a restart continues where it was. Everything else is read again from the tracker each time. */
export interface EpicRun {
  epicKey: string;
  applicationId: string;
  /** Who started it. The stories run as this person, with their keys. */
  owner?: string;
  /** The branch the first story starts from, and where every pull request ends up. */
  base: string;
  exclude: string[];
  /** Deploy each story as the application normally does. Off (or missing) means each story is labelled to skip its deploy, so a person deploys the
   * finished feature branch once, at the end. */
  deploy?: boolean;
  /**
   * Where each story's pull request goes. base (new runs): every pull request goes to the run's base, and each story starts from the branch of
   * the story before it. previous (chosen when the run is started, and the mode of runs started before this existed): each pull request goes to
   * the branch of the story before it, and is moved to the base once that one is merged.
   */
  prInto?: "base" | "previous";
  state: "active" | "paused" | "finished";
  /** The branch each story started from when it was handed over. */
  released: Record<string, string>;
  /** Stories whose pull requests were moved to the base. */
  retargeted: string[];
  /** Stories whose pull requests are all merged. Merged stays merged, so Bitbucket is asked only until then. */
  merged: string[];
  /** What the run is doing or waiting for, for the console. */
  message?: string;
  startedAt: string;
  updatedAt: string;
}

const issueKey = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;

export class EpicRunStore {
  private readonly folder: string;

  constructor(stateDir: string) {
    this.folder = path.join(stateDir, "epic-runs");
  }

  private file(key: string) {
    if (!issueKey.test(key)) throw new Error(`"${key}" is not an issue key.`);
    return path.join(this.folder, `${key.toUpperCase()}.json`);
  }

  get(key: string): EpicRun | undefined {
    try {
      return JSON.parse(fs.readFileSync(this.file(key), "utf8")) as EpicRun;
    } catch {
      return undefined;
    }
  }

  save(run: EpicRun) {
    fs.mkdirSync(this.folder, { recursive: true });
    fs.writeFileSync(this.file(run.epicKey), JSON.stringify({ ...run, updatedAt: new Date().toISOString() }, null, 2));
  }

  list(): EpicRun[] {
    if (!fs.existsSync(this.folder)) return [];
    return fs
      .readdirSync(this.folder)
      .filter((name) => name.endsWith(".json"))
      .map((name) => this.get(name.replace(/\.json$/, "")))
      .filter((run): run is EpicRun => Boolean(run));
  }
}
