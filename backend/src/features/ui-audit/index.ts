import { writingStyle } from "../../platform/writing/style.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { runFailure } from "../../connectors/engines/cursor-cloud.js";
import type { AgentRunners } from "../../connectors/engines/index.js";
import { childEnvironment } from "../../platform/config/env.js";
import { branchAllowed } from "../../pipeline/delivery/release.js";
import { runCommand, runIntegrationSuites, type IntegrationRunner } from "../../pipeline/integration/runner.js";
import { captureScreens } from "../../pipeline/grooming/screens.js";
import { validBranch } from "../../pipeline/intake/target-branch.js";
import { withUsageContext } from "../../platform/usage/context.js";
import { agentQueue } from "../../platform/work/queue.js";
import { git, gitOrThrow } from "../../platform/workspace/git.js";
import { prepareWorkspace } from "../../platform/workspace/worktrees.js";
import type { UiAuditPolicy } from "../../platform/policy/ui-audit.js";
import type { Application } from "../../types.js";
import { applyFixes, customPropertiesIn, scanStyle, summarize, type Finding } from "./detectors.js";
import { checkGates, defaultGuardrails, globToRegExp, violatingFiles, type ChangedFile, type GateResult, type Guardrails } from "./gates.js";
import { auditReport, checkVerdict, verdict, type AuditFacts, type ChangedSummary, type CheckRun, type FixRound, type Picture, type Revert } from "./report.js";
import { parseTokens, type Token } from "./tokens.js";

export type AuditStatus = "running" | "ready" | "report" | "pushed" | "nothing" | "failed" | "discarded";

export interface UiAuditRecord {
  id: string;
  applicationId: string;
  repository: string;
  base: string;
  branch: string;
  scope: string[];
  mode: "report" | "fix";
  guardrails: Guardrails;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  issueKey?: string;
  /** What has been said about it on the task: ready, pushed, failed. */
  reported?: string;
  readyAt?: string;
  status: AuditStatus;
  stage?: string;
  log: string[];
  facts?: AuditFacts;
  /** Where the report is, relative to the audit's folder. */
  reportFile?: string;
  commit?: string;
  pullRequest?: { url: string; existing?: boolean; manual?: boolean };
  pushedBy?: string;
  error?: string;
}

export interface UiAuditDeps {
  stateDir: string;
  workspaceRoot: string;
  applications: () => Application[];
  agentFor: (app: Application) => AgentRunners;
  /** The design system folder of an application, or undefined. */
  designFolder: (app: Application) => string | undefined;
  /** Opens the pull request for the pushed branch. Absent or failing: the link to open it by hand is given. */
  openPullRequest?: (app: Application, input: { repository: string; title: string; description: string; source: string; destination: string }) => Promise<{ url: string; existing?: boolean }>;
  newPullRequestUrl?: (app: Application, repository: string, source: string, destination: string) => string;
  notify?: (kind: "ready" | "pushed" | "failed", record: UiAuditRecord) => void;
  run?: typeof runCommand;
  /** Runs the integration suites (Playwright against the isolated test stack). */
  integration?: IntegrationRunner;
  capture?: typeof captureScreens;
  log?: (line: string) => void;
}

const maxFindingsInPrompt = 120;
const maxOpen = 400;

/**
 * An audit of an application's interface against its design system, on a branch of its own. A script finds the departures (colors, spacing,
 * type, radii, disabled and focus states) and fixes the ones that change nothing on screen; the agent fixes the rest in the files it is given.
 * Then the diff is checked: a change outside the allowed files, to a package, to behaviour or structure, or that removes something others use,
 * is put back, whatever the agent did. What is left is checked against the starting point (lint, build, tests, pictures) and written up. Nothing
 * reaches the remote until a person approves, and then only the audit's own new branch, never the one it started from.
 */
export class UiAuditRuns {
  private readonly folder: string;

  constructor(private readonly deps: UiAuditDeps) {
    this.folder = path.join(deps.stateDir, "ui-audit");
    fs.mkdirSync(this.folder, { recursive: true });
    for (const record of this.list(200)) {
      if (record.status === "running") this.save({ ...this.get(record.id)!, status: "failed", error: "The server stopped while this was running. Ask again.", updatedAt: new Date().toISOString() });
    }
  }

  private file(id: string) {
    if (!/^[0-9a-f]{12}$/.test(id)) throw new Error("That audit is not known.");
    return path.join(this.folder, id, "record.json");
  }

  /** Where the files of one audit (the report and the pictures) are kept. */
  dir(id: string) {
    this.file(id);
    return path.join(this.folder, id);
  }

  private save(record: UiAuditRecord) {
    fs.mkdirSync(path.dirname(this.file(record.id)), { recursive: true });
    fs.writeFileSync(this.file(record.id), JSON.stringify(record, null, 1));
    return record;
  }

  get(id: string): UiAuditRecord | null {
    try {
      return JSON.parse(fs.readFileSync(this.file(id), "utf8")) as UiAuditRecord;
    } catch {
      return null;
    }
  }

  /** Newest first, without the findings' detail. */
  list(limit = 30, owner?: string): UiAuditRecord[] {
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.folder).filter((name) => /^[0-9a-f]{12}$/.test(name));
    } catch {
      return [];
    }
    return names
      .map((name) => this.get(name))
      .filter((record): record is UiAuditRecord => Boolean(record))
    .filter((record) => !owner || String(record.createdBy ?? "").trim().toLowerCase() === owner.trim().toLowerCase())
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  patch(id: string, fields: Partial<Pick<UiAuditRecord, "reported" | "issueKey">>) {
    const record = this.get(id);
    return record ? this.save({ ...record, ...fields, updatedAt: new Date().toISOString() }) : null;
  }

  private application(id: string) {
    const app = this.deps.applications().find((item) => item.id === id && item.enabled);
    if (!app) throw new Error(`Application ${id} is not enabled.`);
    if (!app.policy?.uiAudit) throw new Error(`${app.name} has no ui_audit section in its policy.yaml, so its interface cannot be audited.`);
    return { app, policy: app.policy.uiAudit };
  }

  private note(id: string, line: string, stage?: string) {
    this.deps.log?.(`UI audit ${id}: ${line}`);
    const record = this.get(id);
    if (record) this.save({ ...record, log: [...record.log, line].slice(-150), ...(stage ? { stage } : {}), updatedAt: new Date().toISOString() });
  }

  private fail(id: string, error: unknown) {
    const record = this.get(id);
    if (!record) return;
    const failed = this.save({ ...record, status: "failed", stage: undefined, error: error instanceof Error ? error.message : String(error), updatedAt: new Date().toISOString() });
    this.tell("failed", failed);
  }

  private tell(kind: "ready" | "pushed" | "failed", record: UiAuditRecord) {
    try {
      this.deps.notify?.(kind, record);
    } catch (error) {
      this.deps.log?.(`UI audit ${record.id}: could not send an alert: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** The branches the audit may start from, as the remote has them. */
  async bases(applicationId: string): Promise<{ branches: string[]; patterns: string[]; repository: string; scopes: string[] }> {
    const { app, policy } = this.application(applicationId);
    const repo = app.repositories.find((item) => item.name === policy.repository);
    if (!repo) throw new Error(`${policy.repository} is not a repository of ${app.name}.`);
    const result = await git(path.join(this.deps.workspaceRoot, repo.path), ["ls-remote", "--heads", "origin"]);
    if (result.code !== 0) throw new Error(`Could not list the branches of ${policy.repository}: ${result.stderr || `git exited ${result.code}`}`);
    const names = result.stdout.split("\n").map((line) => line.split("\t")[1]?.replace(/^refs\/heads\//, "")).filter((name): name is string => Boolean(name) && validBranch(name!));
    return { branches: names.filter((name) => branchAllowed(name, policy.baseBranches)).sort(), patterns: policy.baseBranches, repository: policy.repository, scopes: [] };
  }

  /** Checks the request and starts the audit. The record comes back at once, in status running. */
  async start(by: string, input: { applicationId: string; base: string; scope: string[]; mode?: "report" | "fix"; markup?: boolean; relax?: string[]; issueKey?: string }): Promise<UiAuditRecord> {
    const { app, policy } = this.application(input.applicationId);
    const repo = app.repositories.find((item) => item.name === policy.repository);
    if (!repo) throw new Error(`${policy.repository} is not a repository of ${app.name}.`);
    const base = input.base.trim().replace(/^(?:refs\/heads\/|origin\/)/, "");
    if (!base || !validBranch(base)) throw new Error("Choose the branch to start from.");
    if (!branchAllowed(base, policy.baseBranches)) throw new Error(`${base} is not a branch an audit may start from. Allowed: ${policy.baseBranches.join(", ")}.`);
    const issueKey = (input.issueKey ?? "").trim().toUpperCase();
    // Every commit starts with the Jira task it is for, so a fix audit cannot start without one. Nothing here supplies a default.
    if (issueKey && !/^[A-Z][A-Z0-9]+-\d+$/.test(issueKey)) throw new Error(`"${input.issueKey}" is not a Jira key. Use the form PROJ-123.`);
    if (input.mode !== "report" && !issueKey) throw new Error("A fix audit commits its change, and every commit starts with the Jira task it is for. Give the Jira key, for example PROJ-123, or run a report only.");
    const scope = input.scope.map((item) => item.trim().replace(/^\.?\/+/, "")).filter(Boolean);
    if (scope.length === 0) throw new Error("Say which part of the interface to audit, for example ui/src/components/customer/Dashboard.");
    for (const item of scope) {
      if (item.includes("..") || /[\0\n]/.test(item)) throw new Error(`"${item}" is not a path inside the repository.`);
      if (!item.startsWith(`${policy.uiRoot}/`) && item !== policy.uiRoot) throw new Error(`"${item}" is outside ${policy.uiRoot}/. An audit covers the interface only.`);
    }
    const guardrails: Guardrails = { ...defaultGuardrails, markup: input.markup === true };
    const relax = new Set(input.relax ?? []);
    if (relax.size) {
      if (!policy.allowRelax) throw new Error("Guardrails cannot be turned off for this application. They are always on (ui_audit.allow_relax in policy.yaml).");
      if (relax.has("library")) guardrails.noLibraryChanges = false;
      if (relax.has("functional")) guardrails.noFunctionalChanges = false;
      if (relax.has("breaking")) guardrails.noBreakingChanges = false;
    }
    const now = new Date().toISOString();
    const id = crypto.randomBytes(6).toString("hex");
    const record = this.save({ id, applicationId: app.id, repository: repo.name, base, branch: `${policy.branchPrefix}${issueKey ? `${issueKey}-` : ""}${id}`, scope, mode: input.mode === "report" ? "report" : "fix", guardrails, createdBy: by, createdAt: now, updatedAt: now, ...(issueKey ? { issueKey } : {}), status: "running", stage: "Waiting for a free agent slot", log: [] });
    void this.work(record.id).catch((error) => this.fail(record.id, error));
    return record;
  }

  private root(app: Application, id: string) {
    return path.resolve(this.deps.workspaceRoot, app.isolation.root, `uiaudit-${id}`);
  }

  private repoDir(app: Application, record: UiAuditRecord) {
    const repo = app.repositories.find((item) => item.name === record.repository)!;
    return path.join(this.root(app, record.id), repo.path);
  }

  /** The stylesheets (and, when allowed, component files) under the scope. */
  private filesInScope(dir: string, policy: UiAuditPolicy, scope: string[], markup: boolean): string[] {
    const extensions = new Set([...policy.styleExtensions, ...(markup ? policy.markupExtensions : [])]);
    const patterns = scope.map((item) => (/[*?]/.test(item) ? globToRegExp(item) : new RegExp(`^${item.replace(/[.+^${}()|[\]\\]/g, "\\$&")}(?:/.*)?$`)));
    const found: string[] = [];
    const walk = (folder: string, relative: string) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(folder, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.name === "node_modules" || entry.name.startsWith(".git") || entry.name === "build") continue;
        const rel = relative ? `${relative}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walk(path.join(folder, entry.name), rel);
        else if (entry.isFile() && extensions.has(path.extname(entry.name).toLowerCase()) && patterns.some((pattern) => pattern.test(rel)) && found.length < 600) found.push(rel);
      }
    };
    walk(path.join(dir, policy.uiRoot), policy.uiRoot);
    return found.sort();
  }

  /** The custom properties the application's own stylesheets define: the tokens a script may use. */
  private definedInApp(dir: string, policy: UiAuditPolicy) {
    const defined = new Set<string>();
    const walk = (folder: string) => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(folder, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.name === "node_modules" || entry.name.startsWith(".git") || entry.name === "build") continue;
        const full = path.join(folder, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(s?css|sass)$/i.test(entry.name)) for (const name of customPropertiesIn(fs.readFileSync(full, "utf8"))) defined.add(name);
      }
    };
    walk(path.join(dir, policy.uiRoot, "src"));
    return defined;
  }

  private async runChecks(id: string, dir: string, policy: UiAuditPolicy, label: string, files: string[] = [], only: "checks" | "all" = "checks"): Promise<CheckRun[]> {
    const run = this.deps.run ?? runCommand;
    const out: CheckRun[] = [];
    for (const check of only === "all" ? [...policy.checks, ...policy.tests] : policy.checks) {
      this.note(id, `${label}: running ${check.label}.`, `${label}: ${check.label}`);
      const began = Date.now();
      // {files}: the files the tests are about, relative to where the command runs, written so a space or quote in a name cannot split the command.
      const relative = files.map((file) => path.posix.relative(check.cwd === "." ? "" : check.cwd, file)).filter((file) => !file.startsWith(".."));
      if (check.command.includes("{files}") && relative.length === 0) {
        out.push({ id: check.id, label: check.label, ok: true, exitCode: 0, seconds: 0, tail: "No file in the change for this to run on." });
        continue;
      }
      const command = check.command.replaceAll("{files}", relative.map((file) => `'${file.replaceAll("'", `'\\''`)}'`).join(" "));
      const result = await run(command, { cwd: path.join(dir, check.cwd), env: { ...childEnvironment(), CI: "1" }, timeoutMs: check.timeoutMinutes * 60_000 });
      out.push({ id: check.id, label: check.label, ok: result.exitCode === 0 && !result.timedOut, exitCode: result.exitCode, seconds: Math.round((Date.now() - began) / 1000), ...(result.timedOut ? { timedOut: true } : {}), tail: result.tail.split("\n").slice(-20).join("\n") });
    }
    return out;
  }

  /** The application's own end-to-end suites (a login and the screens, in a browser) against this copy, on the isolated test stack. */
  private async runE2e(id: string, app: Application, policy: UiAuditPolicy, root: string, branch: string, files: string[], label: string): Promise<CheckRun[]> {
    if (policy.e2eSuites.length === 0) return [];
    const chosen = app.integration.suites.filter((suite) => policy.e2eSuites.includes(suite.name));
    const missing = policy.e2eSuites.filter((name) => !chosen.some((suite) => suite.name === name));
    const out: CheckRun[] = missing.map((name) => ({ id: `e2e-${name}`, label: name, ok: false, exitCode: null, seconds: 0, tail: `The suite ${name} is not in this application's testing.yaml.` }));
    if (chosen.length === 0) return out;
    this.note(id, `${label}: running ${chosen.map((suite) => suite.name).join(", ")} on the test stack.`, `${label}: ${chosen.map((suite) => suite.name).join(", ")}`);
    const attempt = await (this.deps.integration ?? runIntegrationSuites)(
      { ...app.integration, suites: chosen },
      { app, workspaceRoot: root, reportDir: path.join(this.dir(id), `e2e-${label.toLowerCase()}`), branch, attempt: 1, log: (line) => this.note(id, line), changedFiles: { [policy.repository]: files } }
    );
    for (const suite of attempt.suites) {
      const ok = suite.status === "passed" || suite.status === "pre-existing";
      const titles = (suite.failures ?? []).map((failure) => `- ${failure.title ?? ""}${failure.message ? `: ${String(failure.message).split("\n")[0]}` : ""}`).join("\n");
      out.push({ id: `e2e-${suite.name}`, label: suite.name, ok, exitCode: suite.exitCode, seconds: Math.round(suite.durationMs / 1000), tail: ok ? `${suite.passed} passed` : [`${suite.passed} passed, ${suite.failed} failed${suite.status === "error" ? " (the suite could not run)" : ""}`, titles, suite.outputTail.split("\n").slice(-12).join("\n")].filter(Boolean).join("\n") });
    }
    for (const name of attempt.skipped ?? []) out.push({ id: `e2e-${name}`, label: name, ok: true, exitCode: 0, seconds: 0, tail: "Skipped: no changed file matches it." });
    return out;
  }

  private async pictures(id: string, app: Application, policy: UiAuditPolicy, root: string, which: "before" | "after"): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (!policy.capture || policy.capture.screens.length === 0) return out;
    this.note(id, `Taking pictures ${which}.`, `Pictures ${which}`);
    const outDir = path.join(this.dir(id), which);
    const shots = await (this.deps.capture ?? captureScreens)({ app, catalogue: { suite: policy.capture.suite, environment: policy.capture.environment, screens: policy.capture.screens }, ids: policy.capture.screens.map((screen) => screen.id), workspaceRoot: root, outDir, log: (line) => this.note(id, line) });
    for (const shot of shots) out.set(shot.id, shot.file);
    return out;
  }

  private async changedFiles(dir: string): Promise<{ files: ChangedFile[]; summary: ChangedSummary[] }> {
    await gitOrThrow(dir, ["add", "-A"], "Collecting the change");
    const status = await gitOrThrow(dir, ["diff", "--cached", "--name-status", "-M"], "Listing the change");
    const numbers = new Map<string, { added: number; removed: number }>();
    for (const row of (await gitOrThrow(dir, ["diff", "--cached", "--numstat", "-M"], "Counting the change")).split("\n").filter(Boolean)) {
      const [added, removed, ...rest] = row.split("\t");
      numbers.set(rest.join("\t").replace(/^.*=> /, "").replace(/[{}]/g, ""), { added: Number(added) || 0, removed: Number(removed) || 0 });
    }
    const files: ChangedFile[] = [];
    const summary: ChangedSummary[] = [];
    for (const row of status.split("\n").filter(Boolean)) {
      const [code, first, second] = row.split("\t");
      const kind = code[0] === "A" ? "A" : code[0] === "D" ? "D" : code[0] === "R" ? "R" : "M";
      const target = second ?? first;
      const before = kind === "A" ? "" : (await git(dir, ["show", `HEAD:${first}`])).stdout;
      const after = kind === "D" ? "" : fs.readFileSync(path.join(dir, target), "utf8");
      files.push({ path: target, status: kind, before, after });
      const count = numbers.get(target) ?? { added: 0, removed: 0 };
      summary.push({ path: target, status: kind, ...count });
    }
    return { files, summary };
  }

  /** The tests and the test stack write files into the copy (an environment file, reports). They are not part of the change: whatever appeared or changed since `kept` was taken goes. */
  private async dropTestResidue(dir: string, kept: Set<string>) {
    const now = await this.changedFiles(dir);
    for (const file of now.files) {
      if (kept.has(file.path)) continue;
      if (file.status === "A") {
        await git(dir, ["rm", "-f", "--cached", "--", file.path]);
        fs.rmSync(path.join(dir, file.path), { force: true });
      } else {
        await git(dir, ["reset", "-q", "HEAD", "--", file.path]);
        await git(dir, ["checkout", "HEAD", "--", file.path]);
      }
    }
  }

  /** Puts files back as they were before the agent: the starting point, or, for a file the script had already fixed, the script's own safe result. */
  private async putBack(dir: string, files: ChangedFile[], back: Map<string, string[]>, scripted: Map<string, string>): Promise<Revert[]> {
    const reverted: Revert[] = [];
    for (const [file, reasons] of back) {
      const changed = files.find((item) => item.path === file);
      if (!changed) continue;
      if (changed.status === "A") {
        await git(dir, ["rm", "-f", "--cached", "--", file]);
        fs.rmSync(path.join(dir, file), { force: true });
      } else if (scripted.has(file)) {
        fs.writeFileSync(path.join(dir, file), scripted.get(file)!);
        await git(dir, ["add", "--", file]);
      } else {
        await git(dir, ["reset", "-q", "HEAD", "--", file]);
        await git(dir, ["checkout", "HEAD", "--", file]);
      }
      reverted.push({ path: file, reasons });
    }
    return reverted;
  }

  private prompt(app: Application, record: UiAuditRecord, policy: UiAuditPolicy, design: string | undefined, tokens: Token[], defined: Set<string>, open: Finding[], files: string[]) {
    const usable = tokens.filter((token) => defined.has(token.name) && (token.group === "color" || token.group === "spacing" || token.group === "radius" || token.group === "font")).map((token) => token.name);
    const recipes = design && fs.existsSync(design) ? fs.readdirSync(design).filter((name) => /Claude Code prompt\.md$/i.test(name)).sort() : [];
    const g = record.guardrails;
    return [
      `You are aligning part of the ${app.name} interface with its design system, in this folder (a copy of ${record.base} on a work branch). The files are ${policy.repository}/${policy.uiRoot}.`,
      "",
      writingStyle("developer"),
      "",
      `Scope: ${record.scope.join(", ")}.`,
      design ? `Design system, read first: ${path.join(design, "README.md")} (its rules, type, spacing, colors, components), and ${path.join(design, "colors_and_type.css")} (the tokens).${recipes.length ? ` Exact recipes for single components are in ${design}: ${recipes.join("; ")}. Follow a recipe whenever you touch that component.` : ""}` : "",
      "",
      "What you may change:",
      g.markup ? "- Stylesheets, and component files only to change className, style and aria-label. Nothing else in a component." : "- Stylesheets only (.scss, .css). Do not edit any .js or .jsx file.",
      "",
      "Rules that are checked after you finish. A file that breaks one is put back automatically, so do not try:",
      ...(g.noLibraryChanges ? ["- No library changes: do not touch package.json or any lockfile or configuration, and do not add, remove or swap an import of any package, in styles (@import, @use) or code."] : []),
      ...(g.noFunctionalChanges ? ["- No functional changes: do not change what is shown, hidden, positioned or clickable. In stylesheets that means never adding, removing or changing display, visibility, pointer-events, position, overflow, z-index, content or opacity: 0. In components, no logic, props, state, handlers, text, tags or attributes."] : []),
      ...(g.noBreakingChanges ? ["- No breaking changes: do not remove or rename any class, id, Sass variable, mixin, function or keyframes, any export, or any file. Add a new class if you need one; keep the old."] : []),
      "- Do not touch tests, snapshots, anything outside the scope, or add any dependency or CSS framework. Do not use !important.",
      "",
      `Do: replace colors, spacing, type sizes and weights, radii and shadows with the design system's values, using only these custom properties (they exist in the application): ${usable.slice(0, 120).join(", ")}. Fix disabled states with the fill and label color of the design system, never with opacity; keep the focus ring. Keep every change small and the look of the screen faithful to the design system.`,
      "",
      `These departures are left for you (a script has already fixed the ones it could without changing how anything looks). ${open.length > maxFindingsInPrompt ? `${maxFindingsInPrompt} of ${open.length} are shown; take the files with the most first.` : ""}`,
      ...open.slice(0, maxFindingsInPrompt).map((finding) => `- ${finding.file}:${finding.line} ${finding.selector} { ${finding.property}: ${finding.value} } ${finding.message}${finding.suggestion ? ` Use ${finding.suggestion}.` : ""}`),
      "",
      `Files in scope: ${files.length}.`,
      "Do not commit, push, create branches or touch any folder but this one. If something cannot be done within the rules, leave it and say so.",
      "Reply in plain words: what you changed, what you left alone and why. Keep it short.",
    ]
      .filter((line) => line !== "")
      .join("\n");
  }

  private async work(id: string) {
    const record = this.get(id)!;
    const { app, policy } = this.application(record.applicationId);
    const repo = app.repositories.find((item) => item.name === record.repository)!;
    const root = this.root(app, id);
    this.note(id, "Preparing a copy of the branch.", "Preparing a copy of the branch");
    await prepareWorkspace({ app: { repositories: [{ ...repo, baseBranch: record.base }] }, workspaceRoot: this.deps.workspaceRoot, root, repositories: [repo.name], branch: record.branch, base: record.base, ready: [], log: (line) => this.note(id, line) });
    const dir = this.repoDir(app, record);
    const designDir = this.deps.designFolder(app);
    const cssFile = designDir ? ["colors_and_type.css", "tokens.css"].map((name) => path.join(designDir, name)).find((candidate) => fs.existsSync(candidate)) : undefined;
    if (!cssFile) throw new Error("The design system has no colors_and_type.css (or tokens.css), so there are no tokens to check against. Put the design system in the application's design folder.");
    const tokens = parseTokens(fs.readFileSync(cssFile, "utf8"));
    const defined = this.definedInApp(dir, policy);
    const designName = designDir ? (/^#\s+(.+)$/m.exec(fs.existsSync(path.join(designDir, "README.md")) ? fs.readFileSync(path.join(designDir, "README.md"), "utf8") : "")?.[1]?.trim() ?? path.basename(designDir)) : "(none)";

    this.note(id, "Reading the stylesheets.", "Reading the stylesheets");
    const files = this.filesInScope(dir, policy, record.scope, false);
    if (files.length === 0) throw new Error(`Nothing in the scope (${record.scope.join(", ")}) is a stylesheet. Check the path.`);
    const scanAll = () => files.flatMap((file) => (fs.existsSync(path.join(dir, file)) ? scanStyle(file, fs.readFileSync(path.join(dir, file), "utf8"), { tokens, definedInApp: defined }) : []));
    const before = scanAll();
    const facts: AuditFacts = { id, applicationName: app.name, repository: record.repository, base: record.base, branch: record.branch, scope: record.scope, mode: record.mode, guardrails: record.guardrails, filesScanned: files.length, findingsBefore: summarize(before), findingsAfter: summarize(before), scripted: 0, open: before.filter((finding) => !finding.fix).slice(0, maxOpen), files: [], reverted: [], gates: [], baseline: [], after: [], pictures: [], designName };
    this.save({ ...this.get(id)!, facts });
    const writeReport = (status: AuditStatus) => {
      const text = auditReport(facts);
      fs.mkdirSync(this.dir(id), { recursive: true });
      fs.writeFileSync(path.join(this.dir(id), "REPORT.md"), text);
      const current = this.get(id)!;
      return this.save({ ...current, status, stage: undefined, facts, reportFile: "REPORT.md", ...(status === "ready" ? { readyAt: new Date().toISOString() } : {}), updatedAt: new Date().toISOString() });
    };

    if (record.mode === "report") {
      this.note(id, `${before.length} findings in ${files.length} stylesheets. Report only: nothing is changed.`);
      writeReport("report");
      return;
    }

    // The starting point's own results, so a failure that was already there is not blamed on the change. The tests are run on the files in scope.
    facts.baseline = [...(await this.runChecks(id, dir, policy, "Before", files, "all")), ...(await this.runE2e(id, app, policy, root, record.base, files, "Before"))];
    const beforePictures = await this.pictures(id, app, policy, root, "before");
    this.save({ ...this.get(id)!, facts });

    // Scripted fixes: the colors that are exactly a token's color, where the token exists, written plainly. Nothing on screen changes.
    this.note(id, "Applying the fixes that change nothing on screen.", "Applying scripted fixes");
    const scriptedText = new Map<string, string>();
    for (const file of files) {
      const full = path.join(dir, file);
      const text = fs.readFileSync(full, "utf8");
      const applied = applyFixes(text, scanStyle(file, text, { tokens, definedInApp: defined }));
      if (applied.applied > 0) {
        fs.writeFileSync(full, applied.text);
        scriptedText.set(file, applied.text);
        facts.scripted += applied.applied;
      }
    }
    const open = scanAll().filter((finding) => !finding.fix && finding.rule !== "important");

    // One agent conversation for the whole audit: it starts with the departures and goes on with whatever the tests then show.
    let session: { worker: AgentRunners; agentId: string } | undefined;
    const ask = async (prompt: string, title: string) => {
      const agent = this.deps.agentFor(app);
      if (!agent.inWorkspace) throw new Error("This agent cannot work in another folder, so an audit cannot be made safely.");
      const worker = session?.worker ?? agent.inWorkspace(root, designDir ? [designDir] : []);
      return agentQueue.run(
        { id: `audit:${id}`, kind: "audit", title, owner: record.createdBy },
        () =>
          withUsageContext({ runKey: `audit:${id}`, applicationId: app.id }, async () => {
            const launched = session ? await worker.followUp(session.agentId, prompt, "development") : await worker.launch(app, prompt, "development");
            session = { worker, agentId: launched.agentId };
            const snapshot = await worker.waitForRun(launched.agentId, launched.runId);
            if (snapshot.status !== "FINISHED") throw new Error(runFailure(snapshot, launched.agentId));
            return (snapshot.result ?? "").trim();
          }),
        (position) => this.note(id, `Waiting for a free agent slot (${position} ahead).`)
      );
    };
    if (open.length > 0) {
      this.note(id, `${open.length} departures are left for the agent.`, "The agent is fixing the rest");
      facts.agentSaid = await ask(this.prompt(app, record, policy, designDir, tokens, defined, open, files), `UI audit: ${record.scope[0]}`);
    }

    // Fix, check, test; when something that passed before now fails, tell the agent and go round again, up to policy.fixRounds times.
    facts.rounds = [];
    let changed = await this.changedFiles(dir);
    for (let round = 0; ; round += 1) {
      // The guardrails look at what is actually in the diff.
      this.note(id, "Checking the change against the guardrails.", "Checking the guardrails");
      let gates = checkGates({ policy, guardrails: record.guardrails, files: changed.files, scope: record.scope });
      const back = violatingFiles(gates);
      if (back.size) {
        facts.reverted.push(...(await this.putBack(dir, changed.files, back, scriptedText)));
        changed = await this.changedFiles(dir);
        gates = checkGates({ policy, guardrails: record.guardrails, files: changed.files, scope: record.scope });
      }
      facts.gates = gates;
      facts.files = changed.summary;
      facts.findingsAfter = summarize(scanAll());
      facts.open = scanAll().filter((finding) => !finding.fix).slice(0, maxOpen);
      if (changed.files.length === 0) break;

      const paths = changed.files.filter((file) => file.status !== "D").map((file) => file.path);
      const kept = new Set(changed.files.map((file) => file.path));
      facts.after = [...(await this.runChecks(id, dir, policy, `After${round ? ` (round ${round + 1})` : ""}`, paths, "all")), ...(await this.runE2e(id, app, policy, root, record.branch, paths, `After${round ? `-${round + 1}` : ""}`))];
      await this.dropTestResidue(dir, kept);
      changed = await this.changedFiles(dir);
      const failing = facts.after.filter((check) => checkVerdict(facts.baseline.find((item) => item.id === check.id), check) === "worse");
      facts.rounds.push({ number: round + 1, failing: failing.map((check) => check.label), files: changed.files.length });
      this.save({ ...this.get(id)!, facts });
      if (failing.length === 0) break;
      if (round >= policy.fixRounds) {
        this.note(id, `Still failing after ${round} ${round === 1 ? "round" : "rounds"} of fixes: ${failing.map((check) => check.label).join(", ")}.`);
        break;
      }
      this.note(id, `${failing.map((check) => check.label).join(", ")} failed. Asking the agent to fix it (round ${round + 1} of ${policy.fixRounds}).`, "The agent is fixing what the tests found");
      await ask(this.fixPrompt(record, failing), `UI audit: fixing test failures (${round + 1})`);
      changed = await this.changedFiles(dir);
    }

    if (changed.files.length > 0) {
      const afterPictures = await this.pictures(id, app, policy, root, "after");
      facts.pictures = (policy.capture?.screens ?? []).map((screen): Picture => ({ id: screen.id, name: screen.name, ...(beforePictures.has(screen.id) ? { before: `before/${screen.id}.png` } : {}), ...(afterPictures.has(screen.id) ? { after: `after/${screen.id}.png` } : {}) }));
    }
    const status: AuditStatus = changed.files.length === 0 ? "nothing" : "ready";
    const saved = writeReport(status);
    this.note(id, verdict(facts).line);
    if (status === "ready") this.tell("ready", saved);
  }

  private fixPrompt(record: UiAuditRecord, failing: CheckRun[]) {
    return [
      "The change you made was checked and these now fail, and they passed on the starting branch, so the change caused them. Fix them in the files you already changed, with the same rules as before (styles only unless component files were allowed, no library, functional or breaking change, no tests edited). If a stylesheet change broke a test, undo or adjust that change instead of touching the test.",
      "",
      ...failing.flatMap((check) => [`## ${check.label}`, "```", check.tail.slice(-2500), "```", ""]),
      "Do not commit or push. Reply in a few plain words: what you changed.",
    ].join("\n");
  }

  /** The text of the report. */
  report(id: string): string | null {
    try {
      return fs.readFileSync(path.join(this.dir(id), "REPORT.md"), "utf8");
    } catch {
      return null;
    }
  }

  /** A picture of an audit, by screen. Only what the audit itself saved is ever read. */
  picture(id: string, which: "before" | "after", screen: string): string | null {
    if (!/^[a-z][a-z0-9-]*$/.test(screen)) return null;
    const file = path.join(this.dir(id), which, `${screen}.png`);
    return fs.existsSync(file) ? file : null;
  }

  /** The diff of the files the audit kept, for reading in the console. */
  async diff(id: string): Promise<string> {
    const record = this.get(id);
    if (!record) throw new Error("That audit is not known.");
    const { app } = this.application(record.applicationId);
    const dir = this.repoDir(app, record);
    if (!fs.existsSync(dir)) return "";
    const text = await gitOrThrow(dir, ["diff", "--cached"], "Reading the change");
    return text.length > 400_000 ? `${text.slice(0, 400_000)}\n… cut` : text;
  }

  /** Commits what was kept and pushes it to the audit's own branch, then opens the pull request into the branch it started from. */
  async approve(id: string, by: string): Promise<UiAuditRecord> {
    const record = this.get(id);
    if (!record) throw new Error("That audit is not known.");
    if (record.status !== "ready") throw new Error(`This audit is ${record.status}, so there is nothing to push.`);
    const { app, policy } = this.application(record.applicationId);
    const dir = this.repoDir(app, record);
    if (!fs.existsSync(dir)) throw new Error("The working copy is gone. Run the audit again.");
    // Pushed again only if it is still inside the guardrails: the diff is read once more.
    const changed = await this.changedFiles(dir);
    const gates = checkGates({ policy, guardrails: record.guardrails, files: changed.files, scope: record.scope });
    const bad = gates.filter((gate) => gate.enabled && !gate.passed);
    if (bad.length) throw new Error(`The change no longer passes ${bad.map((gate) => gate.title).join(", ")}, so it was not pushed.`);
    if (record.branch === record.base || !record.branch.startsWith(policy.branchPrefix)) throw new Error("Only the audit's own branch can be pushed, never the branch it started from.");
    const exists = await git(dir, ["ls-remote", "--exit-code", "--heads", "origin", `refs/heads/${record.branch}`]);
    if (exists.code === 0) throw new Error(`${record.branch} already exists on the remote. Nothing was pushed.`);
    // The commit starts with the Jira task the audit was run for. There is no other source: nothing is hardcoded.
    const taskId = record.issueKey;
    if (!taskId) throw new Error("This audit has no Jira key, and every commit starts with one. Run it again with the Jira key.");
    const subject = `Align ${record.scope[0].replace(/^ui\/src\//, "")} with the design system`;
    const facts = record.facts!;
    const message = `${taskId}: ${subject}\n\nUI design audit ${id}, approved by ${by}.\nFiles changed: ${facts.files.length}. Findings: ${Object.values(facts.findingsBefore).reduce((s, n) => s + n, 0)} before, ${Object.values(facts.findingsAfter).reduce((s, n) => s + n, 0)} after.\nStyles only: no library, functional or breaking change (checked on the diff).`;
    await gitOrThrow(dir, ["commit", "-m", message], "Committing");
    await gitOrThrow(dir, ["push", "origin", `HEAD:refs/heads/${record.branch}`], `Pushing ${record.branch}`);
    const commit = await gitOrThrow(dir, ["rev-parse", "HEAD"], "Reading the commit");
    let pullRequest: UiAuditRecord["pullRequest"];
    const description = this.report(id) ?? "";
    try {
      if (this.deps.openPullRequest) pullRequest = await this.deps.openPullRequest(app, { repository: record.repository, title: `${taskId}: ${subject}`, description, source: record.branch, destination: record.base });
    } catch (error) {
      this.deps.log?.(`UI audit ${id}: could not open the pull request: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!pullRequest && this.deps.newPullRequestUrl) pullRequest = { url: this.deps.newPullRequestUrl(app, record.repository, record.branch, record.base), manual: true };
    const done = this.save({ ...record, status: "pushed", commit, pushedBy: by, ...(pullRequest ? { pullRequest } : {}), updatedAt: new Date().toISOString() });
    this.tell("pushed", done);
    return done;
  }

  /** Throws the audit away: the working copy and its branch go. Nothing was pushed. */
  async discard(id: string): Promise<UiAuditRecord> {
    const record = this.get(id);
    if (!record) throw new Error("That audit is not known.");
    if (record.status === "pushed" || record.status === "running") throw new Error(`This audit is ${record.status}, so it cannot be discarded.`);
    const { app } = this.application(record.applicationId);
    const repo = app.repositories.find((item) => item.name === record.repository)!;
    const main = path.join(this.deps.workspaceRoot, repo.path);
    const dir = this.repoDir(app, record);
    if (fs.existsSync(dir)) await git(main, ["worktree", "remove", "--force", dir]);
    await git(main, ["branch", "-D", record.branch]);
    try {
      fs.rmdirSync(this.root(app, id));
    } catch {
      // Not empty or already gone.
    }
    return this.save({ ...record, status: "discarded", updatedAt: new Date().toISOString() });
  }
}

export { checkVerdict };
