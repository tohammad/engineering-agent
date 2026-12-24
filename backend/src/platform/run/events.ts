import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import path from "node:path";
import type { Phase } from "../../types.js";

/**
 * A structured timeline of one run, for the console: stages, what the agent reads, edits, and runs,
 * test results, its plan, and its reports. Saved as JSON lines beside the run state so it outlives the server.
 */

export type ToolKind = "read" | "edit" | "write" | "command" | "test" | "search" | "plan" | "web" | "task" | "other";

export interface TestSummary {
  passed: number;
  failed: number;
  skipped: number;
  total: number;
  framework: string;
}

export interface PlanItem {
  text: string;
  status: "pending" | "in_progress" | "completed";
}

export type RunEventBody =
  | { type: "run_start"; attempt: number; mode: string; engine: string; auth?: string; storyKeys: string[]; branch: string; base: string }
  | { type: "run_end"; status: "completed" | "waiting" | "failed"; message?: string }
  | { type: "phase_start" }
  | { type: "phase_end"; status: "done" | "failed"; durationMs: number; message?: string }
  | { type: "gate"; message: string }
  | { type: "log"; text: string; level: "info" | "warn" | "error" }
  | { type: "message"; text: string }
  | { type: "tool_start"; id: string; tool: string; kind: ToolKind; title: string; target?: string; command?: string; added?: number; removed?: number }
  | { type: "tool_end"; id: string; ok: boolean; durationMs: number; test?: TestSummary & { scope: "unit" | "integration"; command: string }; output?: string }
  | { type: "plan"; items: PlanItem[] }
  | { type: "subtask"; key: string; title: string }
  | {
      type: "report";
      summary: string;
      filesChanged: string[];
      testsExecuted: string[];
      testsAdded: string[];
      testResults: string;
      risks: string[];
      integrationResults: Array<{ suite: string; command: string; passed: number; failed: number; status: string }>;
    }
  | {
      type: "integration";
      attempt: number;
      passed: boolean;
      verifiedBy: "orchestrator" | "agent";
      suites: Array<{ name: string; status: string; passed: number; failed: number; skipped: number; flaky: number }>;
    };

export type RunEvent = RunEventBody & { seq: number; at: string; phase?: Phase };

interface OpenTool {
  kind: ToolKind;
  command?: string;
  started: number;
}

const maxText = 6000;
const maxOutput = 1500;

export class RunEventLog {
  private seq: number;
  private text = "";
  private timer: NodeJS.Timeout | undefined;
  private tools = new Map<string, OpenTool>();
  phase: Phase | undefined;
  private listeners: Array<(event: RunEvent) => void> = [];

  /** Calls fn with every event as it is written, such as to keep a live view current. A listener's error is ignored. */
  subscribe(fn: (event: RunEvent) => void) {
    this.listeners.push(fn);
  }

  constructor(readonly file: string, readonly workspaceRoot: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.seq = fs.existsSync(file) ? lastSeq(file) : 0;
  }

  /** The number of earlier runs in this log, so the next run_start can say which attempt it is. */
  attempts() {
    if (!fs.existsSync(this.file)) return 0;
    return fs.readFileSync(this.file, "utf8").split("\n").filter((line) => line.includes('"type":"run_start"')).length;
  }

  emit(body: RunEventBody) {
    if (body.type !== "message") this.flushText();
    this.write(body);
  }

  agentText(text: string) {
    this.text += text;
    if (this.text.length > maxText) return this.flushText();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flushText(), 800);
  }

  toolStart(id: string, name: string, input: unknown) {
    const described = describeTool(name, input, this.workspaceRoot, this.phase);
    this.tools.set(id, { kind: described.kind, command: described.command, started: Date.now() });
    if (described.kind === "plan") {
      const items = planItems(input);
      if (items.length) this.emit({ type: "plan", items });
    }
    this.emit({ type: "tool_start", id, tool: name, ...described });
  }

  toolEnd(id: string, ok: boolean, result: unknown) {
    const open = this.tools.get(id);
    if (!open) return;
    this.tools.delete(id);
    const text = resultText(result);
    const summary = open.kind === "test" || open.kind === "command" ? parseTestSummary(text) : null;
    const test = summary && open.command ? { ...summary, scope: testScope(open.command, this.phase), command: open.command } : undefined;
    const output = open.kind === "command" || open.kind === "test" ? tail(text) : !ok ? tail(text) : undefined;
    this.emit({ type: "tool_end", id, ok: ok && !(test && test.failed > 0), durationMs: Date.now() - open.started, ...(test ? { test } : {}), ...(output ? { output } : {}) });
  }

  flushText() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const text = this.text.trim();
    this.text = "";
    if (text) this.write({ type: "message", text: text.length > maxText ? `${text.slice(0, maxText)}…` : text });
  }

  private write(body: RunEventBody) {
    this.seq += 1;
    const event = { seq: this.seq, at: new Date().toISOString(), ...(this.phase ? { phase: this.phase } : {}), ...body };
    fs.appendFileSync(this.file, `${JSON.stringify(event)}\n`);
    for (const listener of this.listeners) {
      try {
        listener(event as RunEvent);
      } catch {
        // A view of the run must never stop the run.
      }
    }
  }
}

const store = new AsyncLocalStorage<RunEventLog>();

export function eventsFile(stateDir: string, key: string) {
  return path.join(stateDir, `${key}.events.jsonl`);
}

export function withRunEvents<T>(log: RunEventLog, fn: () => Promise<T>) {
  return store.run(log, fn);
}

/** The event log of the run in progress, if any. Engines and the orchestrator write through it. */
export function runEvents() {
  return store.getStore();
}

export function emitRunEvent(body: RunEventBody) {
  store.getStore()?.emit(body);
}

function lastSeq(file: string) {
  const lines = fs.readFileSync(file, "utf8").trimEnd().split("\n");
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      return (JSON.parse(lines[index]) as RunEvent).seq ?? 0;
    } catch {
      continue;
    }
  }
  return 0;
}

const readCache = new Map<string, { size: number; events: RunEvent[] }>();

/** Events after a sequence number. Only the bytes appended since the last read are parsed. */
export function readRunEvents(stateDir: string, key: string, after = 0, limit = 1500) {
  const file = eventsFile(stateDir, key);
  if (!fs.existsSync(file)) return { events: [] as RunEvent[], last: 0 };
  const size = fs.statSync(file).size;
  let cached = readCache.get(file);
  if (!cached || size < cached.size) cached = { size: 0, events: [] };
  if (size > cached.size) {
    const handle = fs.openSync(file, "r");
    const buffer = Buffer.alloc(size - cached.size);
    fs.readSync(handle, buffer, 0, buffer.length, cached.size);
    fs.closeSync(handle);
    const text = buffer.toString("utf8");
    const complete = text.lastIndexOf("\n") + 1;
    for (const line of text.slice(0, complete).split("\n")) {
      if (!line.trim()) continue;
      try {
        cached.events.push(JSON.parse(line) as RunEvent);
      } catch {
        // A damaged line is skipped rather than hiding the rest of the timeline.
      }
    }
    cached.size += Buffer.byteLength(text.slice(0, complete));
  }
  readCache.set(file, cached);
  const events = cached.events.filter((event) => event.seq > after).slice(0, limit);
  return { events, last: cached.events.at(-1)?.seq ?? 0 };
}

// ---- Tool calls → readable actions ----

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function text(value: unknown) {
  return typeof value === "string" ? value : "";
}

function lineCount(value: string) {
  if (!value) return 0;
  return value.replace(/\n$/, "").split("\n").length;
}

export function isTestCommand(command: string) {
  // Runner names count only as whole command words, so "cat jest.config.js" is not a test run.
  const runner = /(^|[\s/;&|(])(jest|vitest|mocha|pytest|phpunit|rspec)(?=\s|$)/;
  const subcommand = /\b(playwright\s+test|cypress\s+run|go\s+test|cargo\s+test|dotnet\s+test)\b|\bmvn\b.*\btest\b|\bgradlew?\b.*\btest\b/;
  const script = /\b(npm|pnpm|yarn|bun)\s+(run\s+)?(test|t)(?=[\s:]|$)|(^|\s)node\s+--test\b|(^|\s)--test(\s|$)/;
  return runner.test(command) || subcommand.test(command) || script.test(command);
}

function testScope(command: string, phase?: Phase): "unit" | "integration" {
  if (phase === "integration_testing") return "integration";
  return /playwright|cypress|e2e|integration/i.test(command) ? "integration" : "unit";
}

function shortPath(file: string, workspaceRoot: string) {
  if (!file) return "";
  const relative = path.isAbsolute(file) ? path.relative(workspaceRoot, file) : file;
  return relative.startsWith("..") ? file : relative;
}

/** Turns an engine's tool call into a kind, a short title, and its target, for both Claude and Cursor tool names. */
export function describeTool(name: string, input: unknown, workspaceRoot: string, phase?: Phase) {
  const args = record(input);
  const lower = name.toLowerCase();
  const file = shortPath(text(args.file_path) || text(args.path) || text(args.target_file) || text(args.filePath) || text(args.notebook_path), workspaceRoot);
  const base = path.basename(file);
  const command = text(args.command) || text(args.cmd);

  if (/^(bash|shell|run_terminal_cmd|terminal|run_command|execute_command)$/.test(lower) || (command && !file)) {
    const test = isTestCommand(command);
    const description = text(args.description);
    return {
      kind: (test ? "test" : "command") as ToolKind,
      title: test ? `Running tests${testScope(command, phase) === "integration" ? " (integration)" : ""}` : description || "Running a command",
      command: command.length > 400 ? `${command.slice(0, 400)}…` : command,
    };
  }
  if (/todo/.test(lower)) return { kind: "plan" as ToolKind, title: "Updating the plan" };
  if (/^(multiedit|edit|str_replace|str_replace_editor|search_replace|edit_file|apply_patch|replace)$/.test(lower) || /edit/.test(lower)) {
    const edits = Array.isArray(args.edits) ? args.edits.map(record) : [args];
    const added = edits.reduce((sum, edit) => sum + lineCount(text(edit.new_string) || text(edit.newText) || text(edit.code_edit) || text(edit.replacement)), 0);
    const removed = edits.reduce((sum, edit) => sum + lineCount(text(edit.old_string) || text(edit.oldText)), 0);
    return { kind: "edit" as ToolKind, title: `Editing ${base || "a file"}`, target: file || undefined, added, removed };
  }
  if (/^(write|write_file|create_file|notebookedit)$/.test(lower) || /write|create/.test(lower)) {
    return { kind: "write" as ToolKind, title: `Writing ${base || "a file"}`, target: file || undefined, added: lineCount(text(args.content) || text(args.contents) || text(args.file_text)) };
  }
  if (/^(read|read_file|view|open_file|cat)$/.test(lower) || /read/.test(lower)) {
    return { kind: "read" as ToolKind, title: `Reading ${base || "a file"}`, target: file || undefined };
  }
  if (/grep|glob|search|find|^list|^ls$/.test(lower)) {
    const pattern = text(args.pattern) || text(args.query) || text(args.glob_pattern) || text(args.regex);
    return { kind: "search" as ToolKind, title: pattern ? `Searching for ${pattern.length > 60 ? `${pattern.slice(0, 60)}…` : pattern}` : "Searching the code", target: file || undefined };
  }
  if (/web|fetch|url/.test(lower)) {
    return { kind: "web" as ToolKind, title: text(args.url) ? `Fetching ${text(args.url)}` : `Searching the web${text(args.query) ? ` for ${text(args.query)}` : ""}` };
  }
  if (/^(task|agent)$/.test(lower)) {
    return { kind: "task" as ToolKind, title: text(args.description) || "Delegating to a sub-agent" };
  }
  return { kind: "other" as ToolKind, title: name };
}

function planItems(input: unknown): PlanItem[] {
  const args = record(input);
  const list = Array.isArray(args.todos) ? args.todos : Array.isArray(args.items) ? args.items : [];
  return list.map(record).map((item) => {
    const status = text(item.status);
    return {
      text: text(item.content) || text(item.title) || text(item.text),
      status: status === "completed" || status === "in_progress" ? status : status === "done" ? "completed" : "pending",
    } as PlanItem;
  }).filter((item) => item.text);
}

function resultText(result: unknown): string {
  if (typeof result === "string") return result;
  if (Array.isArray(result)) return result.map((item) => (typeof item === "string" ? item : text(record(item).text))).join("\n");
  if (result && typeof result === "object") {
    const value = record(result);
    for (const key of ["output", "stdout", "content", "text", "result"]) {
      if (key in value) return resultText(value[key]) + (text(value.stderr) ? `\n${text(value.stderr)}` : "");
    }
    return JSON.stringify(result);
  }
  return result == null ? "" : String(result);
}

function tail(value: string) {
  const clean = stripAnsi(value).trimEnd();
  if (!clean) return undefined;
  const lines = clean.split("\n").slice(-14).join("\n");
  return lines.length > maxOutput ? `…${lines.slice(-maxOutput)}` : lines;
}

function stripAnsi(value: string) {
  return value.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "");
}

function count(line: string, word: RegExp) {
  const match = new RegExp(`(\\d+)\\s+${word.source}`, "i").exec(line);
  return match ? Number(match[1]) : 0;
}

/** Reads the last test summary in command output: Jest, Vitest, node:test, pytest, Playwright, Mocha, or a generic "N passed". */
export function parseTestSummary(output: string): TestSummary | null {
  const value = stripAnsi(output);
  const last = <T,>(matches: IterableIterator<T>) => [...matches].at(-1);

  const jest = last(value.matchAll(/^\s*Tests:\s+(.+?\d+ total)\s*$/gm));
  if (jest) {
    const line = jest[1];
    const total = count(line, /total/);
    const failed = count(line, /failed/);
    const skipped = count(line, /skipped/) + count(line, /todo/);
    return { passed: count(line, /passed/), failed, skipped, total, framework: "jest" };
  }
  const vitest = last(value.matchAll(/^\s*Tests\s+(.+?)\((\d+)\)\s*$/gm));
  if (vitest) {
    const line = vitest[1];
    return { passed: count(line, /passed/), failed: count(line, /failed/), skipped: count(line, /skipped/) + count(line, /todo/), total: Number(vitest[2]), framework: "vitest" };
  }
  const nodePass = last(value.matchAll(/^#\s*pass\s+(\d+)\s*$/gm));
  if (nodePass) {
    const failed = Number(last(value.matchAll(/^#\s*fail\s+(\d+)\s*$/gm))?.[1] ?? 0);
    const skipped = Number(last(value.matchAll(/^#\s*skipped\s+(\d+)\s*$/gm))?.[1] ?? 0);
    const passed = Number(nodePass[1]);
    return { passed, failed, skipped, total: passed + failed + skipped, framework: "node" };
  }
  const pytest = last(value.matchAll(/^=+\s*(.*\b(?:passed|failed|error)\b.*?)\s+in\s+[\d.]+s.*=+\s*$/gm));
  if (pytest) {
    const line = pytest[1];
    const passed = count(line, /passed/);
    const failed = count(line, /failed/) + count(line, /errors?/);
    const skipped = count(line, /skipped/);
    return { passed, failed, skipped, total: passed + failed + skipped, framework: "pytest" };
  }
  const mocha = last(value.matchAll(/^\s*(\d+)\s+passing\b/gm));
  if (mocha) {
    const passed = Number(mocha[1]);
    const failed = Number(last(value.matchAll(/^\s*(\d+)\s+failing\b/gm))?.[1] ?? 0);
    const skipped = Number(last(value.matchAll(/^\s*(\d+)\s+pending\b/gm))?.[1] ?? 0);
    return { passed, failed, skipped, total: passed + failed + skipped, framework: "mocha" };
  }
  const playwrightPassed = last(value.matchAll(/^\s*(\d+)\s+passed\s+\([\d.]+m?s\)\s*$/gm));
  if (playwrightPassed) {
    const passed = Number(playwrightPassed[1]);
    const failed = Number(last(value.matchAll(/^\s*(\d+)\s+failed\s*$/gm))?.[1] ?? 0);
    const skipped = Number(last(value.matchAll(/^\s*(\d+)\s+skipped\s*$/gm))?.[1] ?? 0);
    return { passed, failed, skipped, total: passed + failed + skipped, framework: "playwright" };
  }
  return null;
}
