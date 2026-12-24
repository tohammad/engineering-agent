import { Catalog, CatalogApplication, SavedRun } from "../api";

const fallbackKeyPattern = "[A-Z][A-Z0-9]+-\\d+";

/** Anchored pattern for one issue key, from tracker.key_pattern on the server. */
export function keyRegExp(catalog: Catalog | null) {
  try {
    return new RegExp(`^(?:${catalog?.tracker.keyPattern || fallbackKeyPattern})$`);
  } catch {
    return new RegExp(`^(?:${fallbackKeyPattern})$`);
  }
}

export function parseKeys(text: string) {
  return text
    .split(/[\s,]+/)
    .map((item) => item.trim().toUpperCase())
    .filter(Boolean);
}

export function invalidKeys(text: string, pattern: RegExp) {
  return parseKeys(text).filter((key) => !pattern.test(key));
}

/**
 * The account a story should run on. A choice other than the installation default is kept.
 * Otherwise the story uses the account its application names.
 */
export function accountForStory(catalog: Catalog, key: string | undefined, chosen: string): string {
  const named = applicationFor(catalog, key)?.accountId;
  const known = named && catalog.accounts.some((item) => item.id === named) ? named : "";
  if (!known) return chosen || catalog.defaultAccountId;
  if (chosen && chosen !== catalog.defaultAccountId) return chosen;
  return known;
}

/** The application that owns a key's project prefix, as the server resolves it. Unknown prefixes fall back to the first application. */
export function applicationFor(catalog: Catalog, key?: string): CatalogApplication | null {
  const project = key?.replace(/-[^-]*$/, "").toUpperCase();
  const owner = project ? catalog.applications.find((app) => app.projects.some((item) => item.toUpperCase() === project)) : undefined;
  return owner ?? catalog.applications[0] ?? null;
}

/** "PROJ-123, SHOP-123": one example key per configured project. */
export function keyExamples(catalog: Catalog, first = 123) {
  const projects = catalog.applications.flatMap((app) => app.projects).slice(0, 2);
  if (projects.length === 0) return catalog.tracker.keyExample;
  if (projects.length === 1) return `${projects[0]}-${first}, ${projects[0]}-${first + 1}`;
  return projects.map((project, index) => `${project}-${first + index}`).join(", ");
}

export type RunStatus = "starting" | "running" | "awaiting" | "stopped" | "completed" | "paused";

export const statusMeta: Record<RunStatus, { label: string; tone: string; dot: string }> = {
  starting: { label: "Starting", tone: "bg-sky-50 text-sky-700 ring-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:ring-sky-900", dot: "bg-sky-500 animate-pulse-soft" },
  running: { label: "Running", tone: "bg-sky-50 text-sky-700 ring-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:ring-sky-900", dot: "bg-sky-500 animate-pulse-soft" },
  awaiting: { label: "Awaiting approval", tone: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-900", dot: "bg-amber-500" },
  stopped: { label: "Stopped", tone: "bg-red-50 text-red-700 ring-red-200 dark:bg-red-950/50 dark:text-red-300 dark:ring-red-900", dot: "bg-red-500" },
  completed: { label: "Completed", tone: "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-900", dot: "bg-emerald-500" },
  paused: { label: "Paused", tone: "bg-slate-100 text-slate-700 ring-slate-200 dark:bg-slate-800/60 dark:text-slate-300 dark:ring-slate-700", dot: "bg-slate-400" },
};

export type StepState = "done" | "active" | "failed" | "waiting" | "pending";

export interface RunView {
  id: string;
  run: SavedRun;
  status: RunStatus;
  phases: Array<{ id: string; label: string; state: StepState }>;
  done: number;
  total: number;
  percent: number;
  current: string;
}

/** The id the server keys logs and in-flight runs by: the story key, or keys joined with "+" for a batch. */
export function runIdFor(storyKey: string, active: string[], started: string[]) {
  const matches = (id: string) => id === storyKey || id.split("+").includes(storyKey);
  return active.find(matches) ?? started.find(matches) ?? storyKey;
}

export function describeRun(run: SavedRun, catalog: Catalog, active: string[], started: string[]): RunView {
  const id = runIdFor(run.storyKey, active, started);
  const running = active.includes(id);
  const fallback = catalog.modes.find((mode) => mode.id === (run.mode || "full"))?.phases.map((phase) => phase.id) ?? [];
  const planned = run.plannedPhases.length ? run.plannedPhases : fallback;
  const ids = [...planned, ...run.completedPhases.filter((phase) => !planned.includes(phase))];

  const phases = ids.map((phase) => {
    let state: StepState = "pending";
    if (run.completedPhases.includes(phase)) state = "done";
    else if (run.pendingGate === phase) state = "waiting";
    else if (run.activePhase === phase) state = running ? "active" : "failed";
    return { id: phase, label: catalog.phaseLabels[phase] ?? phase, state };
  });
  if (running && !phases.some((phase) => phase.state === "active" || phase.state === "waiting")) {
    const next = phases.find((phase) => phase.state === "pending");
    if (next) next.state = "active";
  }

  const done = phases.filter((phase) => phase.state === "done").length;
  const total = phases.length;
  let status: RunStatus;
  if (running) status = "running";
  else if (run.pendingGate) status = "awaiting";
  else if (run.hold === "paused") status = "paused";
  else if (run.activePhase || run.error || run.hold === "cancelled") status = "stopped";
  else if (total > 0 && done === total) status = "completed";
  else status = "paused";

  const highlighted = phases.find((phase) => phase.state === "active" || phase.state === "waiting" || phase.state === "failed");
  const current =
    status === "completed"
      ? "All stages finished"
      : highlighted
        ? highlighted.label
        : phases.find((phase) => phase.state === "pending")?.label ?? "Not started";

  return { id, run, status, phases, done, total, percent: total ? Math.round((done / total) * 100) : 0, current };
}

export function relativeTime(iso: string, now = Date.now(), tag = "en") {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const seconds = Math.round((now - then) / 1000);
  if (tag !== "en" && tag.split("-")[0] !== "en") {
    const format = new Intl.RelativeTimeFormat(tag, { numeric: "auto" });
    if (seconds < 45) return format.format(0, "second");
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return format.format(-minutes, "minute");
    const hours = Math.round(minutes / 60);
    if (hours < 24) return format.format(-hours, "hour");
    return format.format(-Math.round(hours / 24), "day");
  }
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days} d ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

export function issueUrl(catalog: Catalog, key: string) {
  const project = key.slice(0, key.lastIndexOf("-")).toUpperCase();
  const owner = catalog.applications.find((app) => app.projects.some((item) => item.toUpperCase() === project));
  const template = owner?.browseUrlTemplate || catalog.tracker.browseUrlTemplate;
  return template.replaceAll("{key}", key);
}

export function cx(...names: Array<string | false | null | undefined>) {
  return names.filter(Boolean).join(" ");
}

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** "Today 14:30", "Tomorrow 09:00", or "Wed 29 Oct 09:00", in the viewer's own time. */
export function whenText(iso: string, now = new Date()) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const day = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const diff = Math.round((day(date) - day(now)) / 86_400_000);
  if (diff === 0) return `Today ${time}`;
  if (diff === 1) return `Tomorrow ${time}`;
  if (diff === -1) return `Yesterday ${time}`;
  return `${date.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })} ${time}`;
}

/** The value a datetime-local input takes, for a time in the viewer's own zone. */
export function localInputValue(date: Date) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** What the person typed in a "start" or "schedule" box: keys, or a message about what is wrong. */
export function readKeys(text: string, pattern: RegExp): { keys: string[]; problem: string } {
  const keys = [...new Set(parseKeys(text))];
  if (keys.length === 0) return { keys, problem: "Enter at least one story key." };
  const bad = keys.filter((key) => !pattern.test(key));
  return { keys, problem: bad.length ? `${bad.join(", ")} ${bad.length === 1 ? "is" : "are"} not a story key.` : "" };
}
