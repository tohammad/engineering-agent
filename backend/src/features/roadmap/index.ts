import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { IssueTracker } from "../../connectors/trackers/types.js";
import type { Application } from "../../types.js";
import { buildRoadmap, type Roadmap } from "./model.js";
import { roadmapComment, roadmapMarker, roadmapSummary, summaryMarker } from "./report.js";

export interface RoadmapDeps {
  stateDir: string;
  applications: () => Application[];
  trackerFor: (app: Application) => IssueTracker;
  productName: string;
  consoleUrl: string;
  /** How many stories the agent works on at once. */
  concurrency: () => number;
  settings: {
    enabled: boolean;
    /** The label that asks for a roadmap on an epic. */
    label: string;
    intervalMinutes: number;
    /** An epic in one of these statuses (lower case) gets a roadmap on its own. */
    statuses: string[];
    /** An epic with work in progress under it gets a roadmap on its own. */
    auto: boolean;
    /** Also keep a short summary at the top of the epic's description. */
    description: boolean;
    /** Only epics created after this time get a roadmap on their own. Absent: after the time this feature was first started. */
    createdAfter?: string;
  };
  now?: () => Date;
  log: (line: string) => void;
}

interface Saved {
  commentId?: string;
  /** What the comment said last, without the time, so a quiet epic is not rewritten. */
  signature?: string;
  lastAt?: string;
}

const epicKey = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;

/** The roadmap of an epic: read from the tracker, drawn in the console, and kept as one comment on the epic that edits itself. */
export class Roadmaps {
  private readonly folder: string;
  private running = false;

  constructor(private readonly deps: RoadmapDeps) {
    this.folder = path.join(deps.stateDir, "roadmap");
    fs.mkdirSync(this.folder, { recursive: true });
    // Epics that existed before this feature was switched on are left alone, unless a person labels one or it already has a roadmap.
    const marker = path.join(this.folder, "since.json");
    if (!fs.existsSync(marker)) fs.writeFileSync(marker, JSON.stringify({ at: new Date().toISOString() }));
    this.since = deps.settings.createdAfter ?? (JSON.parse(fs.readFileSync(marker, "utf8")) as { at: string }).at;
  }

  /** The time before which an epic is left alone unless it was asked for. */
  private readonly since: string;

  /** Whether an epic may get a roadmap on its own: it was made after the feature started, or it already has one. A label is always enough, and is checked by the caller. */
  private async eligible(tracker: IssueTracker, keys: string[]): Promise<Set<string>> {
    const ok = new Set(keys.filter((key) => this.saved(key).commentId));
    // A roadmap made before (by hand, or before the state was kept) is one to keep up to date.
    for (const key of keys) if (!ok.has(key) && tracker.findComment && (await tracker.findComment(key, roadmapMarker).catch(() => undefined))) ok.add(key);
    const rest = keys.filter((key) => !ok.has(key));
    if (rest.length === 0 || !tracker.createdDates) return ok;
    const created = await tracker.createdDates(rest);
    for (const key of rest) if (created[key] && created[key] >= this.since) ok.add(key);
    return ok;
  }

  /** A roadmap for an epic that just got stories, if it is one that may get it on its own (a new epic), without asking. */
  async publishIfNew(appId: string, key: string): Promise<void> {
    const tracker = this.deps.trackerFor(this.application(appId));
    if (!(await this.eligible(tracker, [key])).has(key)) return;
    await this.publish(appId, key, { skipEmpty: true });
  }

  private application(id: string) {
    const app = this.deps.applications().find((item) => item.id === id && item.enabled);
    if (!app) throw new Error(`Application ${id} is not enabled.`);
    return app;
  }

  private file(key: string) {
    if (!epicKey.test(key)) throw new Error(`"${key}" is not an issue key.`);
    return path.join(this.folder, `${key.toUpperCase()}.json`);
  }

  private saved(key: string): Saved {
    try {
      return JSON.parse(fs.readFileSync(this.file(key), "utf8")) as Saved;
    } catch {
      return {};
    }
  }

  private save(key: string, value: Saved) {
    fs.writeFileSync(this.file(key), JSON.stringify(value));
  }

  /** Open epics of the application's project, for choosing one. */
  async epics(appId: string, text = "") {
    const app = this.application(appId);
    const tracker = this.deps.trackerFor(app);
    if (!tracker.findEpics) return { supported: false, epics: [] as Array<{ key: string; summary: string; status: string }> };
    return { supported: true, epics: await tracker.findEpics(app.projects[0], text, 40) };
  }

  async get(appId: string, key: string, options: { includeAll?: boolean } = {}): Promise<Roadmap> {
    const app = this.application(appId);
    const tracker = this.deps.trackerFor(app);
    if (!tracker.listRoadmap) throw new Error(`${tracker.label} cannot list the issues of an epic with their dates.`);
    const [epic, issues] = await Promise.all([tracker.getStory(key), tracker.listRoadmap(key)]);
    return buildRoadmap({ epic: { key: epic.key, summary: epic.summary, status: (await tracker.getStatus(key).catch(() => "")) || "" }, issues, concurrency: this.deps.concurrency(), now: this.deps.now?.(), includeAll: options.includeAll });
  }

  /** Writes the roadmap as the epic's comment: the one made before is edited, never added to. */
  async publish(appId: string, key: string, options: { force?: boolean; skipEmpty?: boolean } = {}): Promise<{ commentId: string; changed: boolean; roadmap: Roadmap }> {
    const app = this.application(appId);
    const tracker = this.deps.trackerFor(app);
    if (!tracker.upsertRichComment) throw new Error(`${tracker.label} cannot post a rich comment.`);
    const roadmap = await this.get(appId, key);
    // An epic with no stories yet has nothing to draw. It gets its roadmap when the stories come.
    if (options.skipEmpty && roadmap.total === 0) return { commentId: "", changed: false, roadmap };
    const markdown = roadmapComment(roadmap, this.deps.productName, this.deps.consoleUrl);
    const summary = this.deps.settings.description && tracker.upsertDescriptionBlock ? roadmapSummary(roadmap, this.deps.productName, this.deps.consoleUrl) : "";
    const signature = crypto.createHash("sha1").update(`${markdown}\n${summary}`.replace(/Last update [^.]*\./, "").replace(/Updated \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/, "")).digest("hex");
    const before = this.saved(key);
    if (!options.force && before.commentId && before.signature === signature) {
      this.save(key, { ...before, lastAt: new Date().toISOString() });
      return { commentId: before.commentId, changed: false, roadmap };
    }
    const commentId = before.commentId ?? (tracker.findComment ? await tracker.findComment(key, roadmapMarker) : undefined);
    const id = await tracker.upsertRichComment(key, markdown, commentId);
    // The summary on the epic itself. A failure here (a description the person may not edit, for example) never stops the comment.
    if (summary) {
      try {
        await tracker.upsertDescriptionBlock!(key, summary, summaryMarker);
      } catch (error) {
        this.deps.log(`Roadmap ${key}: the summary in the description was not updated: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    this.save(key, { commentId: id, signature, lastAt: new Date().toISOString() });
    return { commentId: id, changed: true, roadmap };
  }

  /** The epics that should have a roadmap: those with the label, those in a status that means development has started, and those with work in progress. */
  private async wanted(app: Application, tracker: IssueTracker): Promise<Map<string, string>> {
    const { settings } = this.deps;
    const found = new Map<string, string>();
    for (const epic of tracker.findByLabel ? await tracker.findByLabel(app.projects, settings.label, 25) : []) found.set(epic.key, "it has the label");
    // The label is a request. The other ways are the agent's own idea, so they only apply to epics made after the feature started and to ones that already have a roadmap.
    const own = new Map<string, string>();
    if (settings.statuses.length && tracker.findEpics) {
      for (const epic of await tracker.findEpics(app.projects[0], "", 100)) if (settings.statuses.includes(epic.status.toLowerCase())) own.set(epic.key, `it is ${epic.status}`);
    }
    if (settings.auto && tracker.epicsWithActiveWork) for (const key of await tracker.epicsWithActiveWork(app.projects)) if (!own.has(key)) own.set(key, "work on it has started");
    const allowed = await this.eligible(tracker, [...own.keys()].filter((key) => !found.has(key)));
    for (const [key, why] of own) if (!found.has(key) && allowed.has(key)) found.set(key, why);
    return found;
  }

  /** Keeps the roadmap of every wanted epic up to date, at most once an interval for each. A roadmap that is not there yet is made. */
  async sweep(): Promise<void> {
    const { settings, log } = this.deps;
    if (!settings.enabled || this.running) return;
    this.running = true;
    try {
      for (const app of this.deps.applications().filter((item) => item.enabled)) {
        const tracker = this.deps.trackerFor(app);
        const epics = await this.wanted(app, tracker).catch((error) => (log(`Roadmap: ${error instanceof Error ? error.message : String(error)}`), new Map<string, string>()));
        for (const [key, why] of epics) {
          const last = this.saved(key).lastAt;
          if (last && Date.now() - new Date(last).getTime() < settings.intervalMinutes * 60_000) continue;
          try {
            const done = await this.publish(app.id, key, { skipEmpty: true });
            if (done.changed && !last) log(`Roadmap ${key}: made, because ${why}.`);
          } catch (error) {
            log(`Roadmap ${key}: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      }
    } finally {
      this.running = false;
    }
  }
}
