import { writingStyle } from "../../platform/writing/style.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { runFailure } from "../../connectors/engines/cursor-cloud.js";
import type { AgentRunners } from "../../connectors/engines/index.js";
import { branchAllowed } from "../../pipeline/delivery/release.js";
import { validBranch } from "../../pipeline/intake/target-branch.js";
import { git, gitOrThrow } from "../../platform/workspace/git.js";
import { prepareWorkspace } from "../../platform/workspace/worktrees.js";
import { withUsageContext } from "../../platform/usage/context.js";
import { refusesSecrets } from "../../platform/security/settings.js";
import { agentQueue } from "../../platform/work/queue.js";
import { scanInput } from "../../platform/security/enforce.js";
import { describeFindings } from "../../platform/security/secrets.js";
import type { SecuritySettings } from "../../platform/security/settings.js";
import type { Application } from "../../types.js";
import type { AdhocNotice } from "./notice.js";

/** ready: the change is made and waits for a person. pushed: it is on the branch. nothing: the agent changed no file. */
export type AdhocStatus = "running" | "ready" | "pushed" | "nothing" | "failed" | "discarded";

export interface AdhocRecord {
  id: string;
  applicationId: string;
  repository: string;
  /** The branch the change is made on and, once approved, pushed to. */
  branch: string;
  request: string;
  status: AdhocStatus;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  /** What the agent said it did. */
  summary?: string;
  diffStat?: string;
  diff?: string;
  diffCut?: boolean;
  commit?: string;
  pushedBy?: string;
  error?: string;
  /** The Jira task that asked for this, when it came from Jira. */
  issueKey?: string;
  /** What has been said about it on that task, so each step is said once: ready, pushed, deployed, nothing, failed. */
  reported?: string;
  /** When the change became ready to read. Comments before it are not an answer. */
  readyAt?: string;
  /** The build after the push, when the application deploys ad hoc changes. */
  deployment?: AdhocDeployment;
  log: string[];
}

export interface AdhocDeployment {
  environment: string;
  state: "running" | "done" | "failed";
  /** One line per build or note. */
  lines: string[];
  error?: string;
}

export interface AdhocDeps {
  stateDir: string;
  workspaceRoot: string;
  applications: () => Application[];
  /** The agent that makes the change. It must be able to work in another folder. */
  agentFor: (app: Application) => AgentRunners;
  security: (app: Application) => SecuritySettings;
  /** Builds the pushed branch in the environment. Returns what to show. Absent: nothing is deployed. */
  deploy?: (app: Application, record: AdhocRecord, environment: string) => Promise<string[]>;
  /** Told when something happens that a person should hear about. */
  notify?: (kind: AdhocNotice, record: AdhocRecord) => void;
  log?: (line: string) => void;
}

const maxRequest = 4000;
const maxDiff = 200_000;
const workBranch = (id: string) => `adhoc/${id}`;

/**
 * An ad hoc request: "add the Order Summary tab back in Sandbox", with a repository and a branch chosen. The agent makes the change in its own
 * worktree of that branch and stops. A person reads the diff and approves, and only then is it committed and pushed to the branch, as a fast
 * forward: never forced, and only to a branch listed in the application's delivery.adhoc.push_branches. Nothing else changes: no story, no
 * pull request, no tracker.
 */
export class AdhocRuns {
  private readonly folder: string;

  constructor(private readonly deps: AdhocDeps) {
    this.folder = path.join(deps.stateDir, "adhoc");
    fs.mkdirSync(this.folder, { recursive: true });
    // A request that was being made when the server stopped will not finish by itself.
    for (const record of this.list()) {
      if (record.status === "running") this.save({ ...record, status: "failed", error: "The server stopped while this was running. Ask again.", updatedAt: new Date().toISOString() });
    }
  }

  private file(id: string) {
    if (!/^[0-9a-f]{12}$/.test(id)) throw new Error("That request is not known.");
    return path.join(this.folder, `${id}.json`);
  }

  private save(record: AdhocRecord) {
    fs.writeFileSync(this.file(record.id), JSON.stringify(record, null, 1));
    return record;
  }

  get(id: string): AdhocRecord | null {
    try {
      return JSON.parse(fs.readFileSync(this.file(id), "utf8")) as AdhocRecord;
    } catch {
      return null;
    }
  }

  /** Updates fields of a record. Used by the Jira side to remember what it has said. */
  patch(id: string, fields: Partial<Pick<AdhocRecord, "reported" | "issueKey">>) {
    const record = this.get(id);
    return record ? this.save({ ...record, ...fields, updatedAt: new Date().toISOString() }) : null;
  }

  /** Newest first, without the diffs. */
  list(limit = 30, owner?: string): Array<Omit<AdhocRecord, "diff">> {
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.folder).filter((name) => name.endsWith(".json"));
    } catch {
      return [];
    }
    return names
      .map((name) => this.get(name.slice(0, -5)))
      .filter((record): record is AdhocRecord => Boolean(record))
      // One person's list is cut before the limit, so everyone else's newer requests cannot push it out of the page.
    .filter((record) => !owner || String(record.createdBy ?? "").trim().toLowerCase() === owner.trim().toLowerCase())
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map(({ diff, ...rest }) => rest);
  }

  private application(id: string) {
    const app = this.deps.applications().find((item) => item.id === id && item.enabled);
    if (!app) throw new Error(`Application ${id} is not enabled.`);
    return app;
  }

  /** The branches of a repository on its remote, and which of them a change may be pushed to. */
  async branches(applicationId: string, repository: string): Promise<{ branches: Array<{ name: string; pushAllowed: boolean }>; pushBranches: string[] }> {
    const app = this.application(applicationId);
    const repo = app.repositories.find((item) => item.name === repository);
    if (!repo) throw new Error(`${repository} is not a repository of ${app.name}.`);
    const allowed = app.delivery.adhoc?.pushBranches ?? [];
    const result = await git(path.join(this.deps.workspaceRoot, repo.path), ["ls-remote", "--heads", "origin"]);
    if (result.code !== 0) throw new Error(`Could not list the branches of ${repository}: ${result.stderr || `git exited ${result.code}`}`);
    const names = result.stdout
      .split("\n")
      .map((line) => line.split("\t")[1]?.replace(/^refs\/heads\//, ""))
      .filter((name): name is string => Boolean(name) && validBranch(name));
    const branches = names.map((name) => ({ name, pushAllowed: branchAllowed(name, allowed) })).sort((a, b) => Number(b.pushAllowed) - Number(a.pushAllowed) || a.name.localeCompare(b.name));
    return { branches: branches.slice(0, 500), pushBranches: allowed };
  }

  /** Checks the request and starts it. The record comes back at once, in status running. */
  async start(by: string, input: { applicationId: string; repository: string; branch: string; request: string; issueKey?: string }): Promise<AdhocRecord> {
    const app = this.application(input.applicationId);
    const repo = app.repositories.find((item) => item.name === input.repository);
    if (!repo) throw new Error(`${input.repository} is not a repository of ${app.name}.`);
    const branch = input.branch.trim().replace(/^(?:refs\/heads\/|origin\/)/, "");
    if (!branch || !validBranch(branch)) throw new Error("Choose a branch.");
    const allowed = app.delivery.adhoc?.pushBranches ?? [];
    if (!branchAllowed(branch, allowed)) {
      throw new Error(`${branch} is not a branch ad hoc changes may be pushed to. ${allowed.length ? `Allowed: ${allowed.join(", ")}.` : "None is set."} They are listed under adhoc.push_branches in the application's delivery.yaml.`);
    }
    const request = input.request.trim();
    if (!request) throw new Error("Write what to change.");
    if (request.length > maxRequest) throw new Error(`Keep the request under ${maxRequest} characters.`);
    const security = this.deps.security(app);
    if (refusesSecrets(security.secrets)) {
      const findings = scanInput({ texts: [{ where: "the request", text: request }] }, security.extraPatterns);
      if (findings.length) throw new Error(`The request looks like it contains ${describeFindings(findings)}. Take it out, then ask again.`);
    }
    const now = new Date().toISOString();
    const record = this.save({ id: crypto.randomBytes(6).toString("hex"), applicationId: app.id, repository: repo.name, branch, request, status: "running", createdBy: by, createdAt: now, updatedAt: now, ...(input.issueKey ? { issueKey: input.issueKey } : {}), log: [] });
    void this.work(record.id).catch((error) => this.fail(record.id, error));
    return record;
  }

  private note(id: string, line: string) {
    this.deps.log?.(`Ad hoc ${id}: ${line}`);
    const record = this.get(id);
    if (record) this.save({ ...record, log: [...record.log, line].slice(-100), updatedAt: new Date().toISOString() });
  }

  private fail(id: string, error: unknown) {
    const record = this.get(id);
    if (record) {
      const failed = this.save({ ...record, status: "failed", error: error instanceof Error ? error.message : String(error), updatedAt: new Date().toISOString() });
      this.tell("failed", failed);
    }
  }

  /** A notice that cannot be sent never stops the change. */
  private tell(kind: AdhocNotice, record: AdhocRecord) {
    try {
      this.deps.notify?.(kind, record);
    } catch (error) {
      this.deps.log?.(`Ad hoc ${record.id}: could not send an alert: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private root(app: Application, id: string) {
    return path.resolve(this.deps.workspaceRoot, app.isolation.root, `adhoc-${id}`);
  }

  private dirOf(app: Application, record: AdhocRecord) {
    const repo = app.repositories.find((item) => item.name === record.repository)!;
    return path.join(this.root(app, record.id), repo.path);
  }

  private async work(id: string) {
    const record = this.get(id)!;
    const app = this.application(record.applicationId);
    const repo = app.repositories.find((item) => item.name === record.repository)!;
    const root = this.root(app, id);
    await prepareWorkspace({
      app: { repositories: [{ ...repo, baseBranch: record.branch }] },
      workspaceRoot: this.deps.workspaceRoot,
      root,
      repositories: [repo.name],
      branch: workBranch(id),
      base: record.branch,
      ready: [],
      log: (line) => this.note(id, line),
    });
    const runners = this.deps.agentFor(app);
    if (!runners.inWorkspace) throw new Error("This agent cannot work in another folder, so an ad hoc change cannot be made safely.");
    const agent = runners.inWorkspace(root, []);
    const prompt = [
      `You are making one small change to ${repo.name}, part of ${app.name}. It is checked out for you on a work branch that starts from "${record.branch}". Work only in this folder.`,
      "",
      writingStyle("developer"),
      "",
      "The request:",
      record.request,
      "",
      "Rules:",
      "- Make only the change asked for. Do not refactor, reformat or fix anything else.",
      "- Look at how the code is built today, and follow it. If the request is about something that was removed, check the git history (git log -S, git show) for how it was done before.",
      "- Run the tests or the build that cover what you changed, if they are quick, and say what you ran and what it showed.",
      "- Do not commit, push, create branches or touch any other folder. A person reads your change first.",
      "- If the request cannot be done as written, change nothing and say why.",
      "",
      "Reply in plain words: first line a short summary of what you changed (under 100 characters), then anything the person should know.",
    ].join("\n");
    // Making the change is the agent's work, so it waits for a free slot like every other agent session. Its worktree is already set up.
    const { snapshot, agentId } = await agentQueue.run(
      { id: `adhoc:${id}`, kind: "adhoc", title: `Ad hoc: ${record.request.split("\n")[0].slice(0, 80)}`, owner: record.createdBy },
      () => withUsageContext({ runKey: `adhoc:${id}`, applicationId: app.id }, async () => {
        this.note(id, "The agent is making the change.");
        const launched = await agent.launch(app, prompt, "development");
        return { snapshot: await agent.waitForRun(launched.agentId, launched.runId), agentId: launched.agentId };
      }),
      (position) => this.note(id, `Waiting for a free agent slot (${position} ahead).`)
    );
    if (snapshot.status !== "FINISHED") throw new Error(runFailure(snapshot, agentId));
    const said = (snapshot.result ?? "").trim();

    const dir = this.dirOf(app, record);
    await gitOrThrow(dir, ["add", "-A"], "Collecting the change");
    const changed = await gitOrThrow(dir, ["diff", "--cached", "--name-only"], "Listing the change");
    const current = this.get(id)!;
    if (!changed) {
      this.save({ ...current, status: "nothing", summary: said, updatedAt: new Date().toISOString() });
      return;
    }
    const diffStat = await gitOrThrow(dir, ["diff", "--cached", "--stat"], "Summarising the change");
    const diff = await gitOrThrow(dir, ["diff", "--cached"], "Reading the change");
    this.tell("ready", this.save({ ...current, status: "ready", readyAt: new Date().toISOString(), summary: said, diffStat, diff: diff.slice(0, maxDiff), diffCut: diff.length > maxDiff, updatedAt: new Date().toISOString() }));
  }

  /** Commits what was read and pushes it to the branch, as a fast forward. A branch that moved since is refused: nothing is forced. */
  async approve(id: string, by: string): Promise<AdhocRecord> {
    const record = this.get(id);
    if (!record) throw new Error("That request is not known.");
    if (record.status !== "ready") throw new Error(`This request is ${record.status}, so there is nothing to push.`);
    const app = this.application(record.applicationId);
    // The list may have changed since it was asked for.
    if (!branchAllowed(record.branch, app.delivery.adhoc?.pushBranches ?? [])) throw new Error(`${record.branch} is no longer a branch ad hoc changes may be pushed to.`);
    const dir = this.dirOf(app, record);
    if (!fs.existsSync(dir)) throw new Error("The worktree is gone. Ask again.");
    const first = (record.summary ?? "").split("\n")[0].trim().slice(0, 100) || record.request.split("\n")[0].slice(0, 100);
    // Some repositories refuse a commit whose message has no task id. The hook is never skipped: the message
    // starts with the Jira task that asked for it, else the task id the branch name starts with, else the application's commit_prefix.
    const taskId = record.issueKey ?? /^[A-Za-z][A-Za-z0-9]*-\d+/.exec(record.branch)?.[0] ?? app.delivery.adhoc?.commitPrefix;
    const message = `${taskId ? `${taskId}: ` : ""}${first}\n\nAd hoc request by ${record.createdBy}, approved by ${by}:\n${record.request}`;
    await gitOrThrow(dir, ["add", "-A"], "Collecting the change");
    await gitOrThrow(dir, ["commit", "-m", message], "Committing");
    // Everything on the branch now must already be in this commit, or the push would drop someone's work.
    await gitOrThrow(dir, ["fetch", "origin", `+refs/heads/${record.branch}:refs/remotes/origin/${record.branch}`], `Fetching ${record.branch}`);
    const behind = await git(dir, ["merge-base", "--is-ancestor", `refs/remotes/origin/${record.branch}`, "HEAD"]);
    if (behind.code !== 0) {
      this.tell("failed", this.save({ ...record, status: "failed", error: `${record.branch} has new commits since the change was made, so it was not pushed. Ask again to make it on the latest.`, updatedAt: new Date().toISOString() }));
      throw new Error(`${record.branch} has new commits since the change was made, so nothing was pushed. Ask again.`);
    }
    await gitOrThrow(dir, ["push", "origin", `HEAD:refs/heads/${record.branch}`], `Pushing to ${record.branch}`);
    const commit = await gitOrThrow(dir, ["rev-parse", "HEAD"], "Reading the commit");
    const environment = app.delivery.adhoc?.deployEnvironment;
    const done = this.save({ ...record, status: "pushed", commit, pushedBy: by, ...(environment && this.deps.deploy ? { deployment: { environment, state: "running" as const, lines: [] } } : {}), updatedAt: new Date().toISOString() });
    await this.clean(app, done);
    if (environment && this.deps.deploy) void this.build(app, done, environment);
    else this.tell("pushed", done);
    return done;
  }

  /** Builds the branch that was just pushed. It takes minutes, so it runs on its own and the record says how it is going. */
  private async build(app: Application, record: AdhocRecord, environment: string) {
    try {
      const lines = await this.deps.deploy!(app, record, environment);
      const current = this.get(record.id) ?? record;
      this.tell("deployed", this.save({ ...current, deployment: { environment, state: "done", lines }, updatedAt: new Date().toISOString() }));
    } catch (error) {
      const current = this.get(record.id) ?? record;
      this.tell("deploy_failed", this.save({ ...current, deployment: { environment, state: "failed", lines: current.deployment?.lines ?? [], error: error instanceof Error ? error.message : String(error) }, updatedAt: new Date().toISOString() }));
    }
  }

  /** Throws the change away. Nothing was pushed, and the worktree and its work branch go. */
  async discard(id: string): Promise<AdhocRecord> {
    const record = this.get(id);
    if (!record) throw new Error("That request is not known.");
    if (record.status === "pushed" || record.status === "running") throw new Error(`This request is ${record.status}, so it cannot be discarded.`);
    await this.clean(this.application(record.applicationId), record);
    return this.save({ ...record, status: "discarded", diff: undefined, updatedAt: new Date().toISOString() });
  }

  /** Removes the worktree this request made and its work branch. The branch it pushed to is never touched. */
  private async clean(app: Application, record: AdhocRecord) {
    const repo = app.repositories.find((item) => item.name === record.repository)!;
    const main = path.join(this.deps.workspaceRoot, repo.path);
    const dir = this.dirOf(app, record);
    if (fs.existsSync(dir)) await git(main, ["worktree", "remove", "--force", dir]);
    await git(main, ["branch", "-D", workBranch(record.id)]);
    try {
      fs.rmdirSync(this.root(app, record.id));
    } catch {
      // Not empty or already gone.
    }
  }
}
