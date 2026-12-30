import { Catalog, SavedRun } from "../api";
import { cx } from "./lib";

/** The steps a person can tick or untick for a run, by the names the server takes in --with and --skip. */
export const stepInfo: Array<{ id: string; label: string; summary: string; phase: string }> = [
  { id: "impact-analysis", label: "Impact analysis", summary: "Reads the code and writes down what the change touches. Changes no code.", phase: "impact_analysis" },
  { id: "test-design", label: "Design test cases", summary: "Positive and negative cases for each acceptance criterion, before the code.", phase: "test_design" },
  { id: "development", label: "Code changes", summary: "Writes the change, keeping it small.", phase: "development" },
  { id: "unit-tests", label: "Unit tests", summary: "Adds and runs unit tests for the change.", phase: "development" },
  { id: "developer-testing", label: "Developer testing", summary: "Runs and checks the change the way a developer would before handing it over.", phase: "developer_testing" },
  { id: "integration-testing", label: "Integration tests", summary: "Adds end-to-end and integration tests, then runs every suite.", phase: "integration_testing" },
  { id: "test-kit", label: "Test kit", summary: "Writes the messages to send and the log lines that prove each step, runs them on the local services, and puts the results in the pull request.", phase: "test_kit" },
  { id: "pr", label: "Pull request", summary: "Pushes the branch and opens a pull request.", phase: "pull_request" },
];

/** The tracker sub-task of each step, with the key of its title in catalog.tracker.subtaskTitles. */
export const subtaskInfo: Array<{ id: string; step: string; title: "impact" | "development" | "testing" | "integration" }> = [
  { id: "impact-analysis-subtask", step: "impact-analysis", title: "impact" },
  { id: "development-subtask", step: "development", title: "development" },
  { id: "developer-testing-subtask", step: "developer-testing", title: "testing" },
  { id: "integration-testing-subtask", step: "integration-testing", title: "integration" },
];

/** What else a run writes to the tracker. */
const trackerInfo = [
  { id: "tracker-comments", label: "Comments", summary: "Progress, results and questions, as this installation posts them." },
  { id: "tracker-updates", label: "Status, dates and fields", summary: "Kept up to date on the story as the run goes." },
];
const allIds = [...stepInfo, ...subtaskInfo, ...trackerInfo].map((item) => item.id);

/** Just the code, its unit tests and a pull request: no analysis, no extra testing, nothing written to the tracker. */
export const quickSteps: Record<string, boolean> = Object.fromEntries(allIds.map((id) => [id, id === "development" || id === "unit-tests" || id === "pr"]));

/** Every step, every sub-task and every tracker update on. */
export const allSteps: Record<string, boolean> = Object.fromEntries(allIds.map((id) => [id, true]));

export function modeSteps(catalog: Catalog, mode: string) {
  return catalog.modes.find((item) => item.id === (mode || "full"))?.steps ?? {};
}

/** The steps a saved run has now: its mode's, with what it switched on and left out. */
export function savedRunSteps(catalog: Catalog, run: Pick<SavedRun, "mode" | "steps">) {
  const steps = { ...modeSteps(catalog, run.mode) };
  for (const name of run.steps?.with ?? []) steps[name] = true;
  for (const name of run.steps?.skip ?? []) steps[name] = false;
  if (run.steps?.skipSubtasks) for (const item of subtaskInfo) steps[item.id] = false;
  return steps;
}

/** What to send for the chosen steps: the names switched on and left out compared with the mode. */
export function stepChange(defaults: Record<string, boolean>, chosen: Record<string, boolean>) {
  const names = Object.keys(chosen);
  return {
    with: names.filter((name) => chosen[name] && !defaults[name]),
    skip: names.filter((name) => !chosen[name] && defaults[name]),
  };
}

/** Only the steps that differ from the mode, so a draft keeps what the person changed and nothing else. */
export function stepOverrides(defaults: Record<string, boolean>, chosen: Record<string, boolean>) {
  return Object.fromEntries(Object.entries(chosen).filter(([name, on]) => Boolean(defaults[name]) !== on));
}

const stageOrder = ["story_writing", "bug_investigation", "impact_analysis", "gate_implementation", "test_design", "development", "developer_testing", "integration_testing", "test_kit", "gate_pr", "pull_request"];

/** The mode's stages with the chosen steps added or taken out, for the preview. The server plans the real list when the run starts. */
export function stagesFor(phases: Array<{ id: string; label: string }>, chosen: Record<string, boolean>, labels: Record<string, string>) {
  const off = new Set(stepInfo.filter((step) => step.id !== "unit-tests" && chosen[step.id] === false).map((step) => step.phase));
  if (off.has("pull_request")) off.add("gate_pr");
  if (chosen["tracker-updates"] === false) off.add("tracker_closeout");
  const list = phases.filter((phase) => !off.has(phase.id));
  for (const step of stepInfo) {
    if (step.id !== "unit-tests" && chosen[step.id] && !list.some((phase) => phase.id === step.phase)) list.push({ id: step.phase, label: labels[step.phase] ?? step.phase });
  }
  const rank = (id: string, index: number) => (stageOrder.includes(id) ? stageOrder.indexOf(id) : stageOrder.length + index);
  return list.map((phase, index) => ({ phase, at: rank(phase.id, index) })).sort((left, right) => left.at - right.at).map((item) => item.phase);
}

interface ChecklistProps {
  catalog: Catalog;
  steps: Record<string, boolean>;
  onChange: (id: string, on: boolean) => void;
  /** Steps already finished in this run: shown ticked, and cannot be changed. */
  done?: Set<string>;
  /** Sub-tasks are written as local files instead, or the tracker is off: they cannot be chosen. */
  subtasksOff?: string;
  /** The run uses no tracker, so it writes nothing there. */
  trackerOff?: boolean;
}

/** Ticks for each step of a run and for each tracker sub-task. */
export function StepChecklist({ catalog, steps, onChange, done = new Set(), subtasksOff = "", trackerOff = false }: ChecklistProps) {
  const tracker = catalog.tracker.label;
  const titles = catalog.tracker.subtaskTitles as Record<string, string>;
  const box = (id: string, title: string, summary: string, disabled: boolean, finished: boolean) => (
    <label key={id} className={cx("flex items-start gap-2.5 rounded-lg px-2 py-1.5", disabled ? "opacity-60" : "cursor-pointer hover:bg-subtle")}>
      <input type="checkbox" className="mt-0.5" checked={finished || Boolean(steps[id])} disabled={disabled || finished} onChange={(event) => onChange(id, event.target.checked)} />
      <span className="min-w-0">
        <span className="block text-sm text-ink">{title}{finished ? <span className="ms-1.5 text-xs text-emerald-700 dark:text-emerald-400">done</span> : null}</span>
        <span className="block text-xs text-muted">{summary}</span>
      </span>
    </label>
  );
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <fieldset>
        <legend className="field-label mb-1">Steps</legend>
        {stepInfo.map((step) => box(step.id, step.label, step.summary, step.id === "unit-tests" && !steps.development, done.has(step.id)))}
      </fieldset>
      <fieldset>
        <legend className="field-label mb-1">{tracker} sub-tasks</legend>
        {subtasksOff ? <p className="px-2 pb-1 text-xs text-muted">{subtasksOff}</p> : null}
        {subtaskInfo.map((item) => box(item.id, titles[item.title] ?? item.title, `Created when ${stepInfo.find((step) => step.id === item.step)?.label.toLowerCase()} runs.`, Boolean(subtasksOff) || !steps[item.step], done.has(item.id)))}
        <p className="field-label mt-3 mb-1">Also written to {tracker}</p>
        {trackerInfo.map((item) => box(item.id, item.label, item.summary, trackerOff, false))}
      </fieldset>
    </div>
  );
}
