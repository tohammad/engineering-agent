import { useState } from "react";
import { LogBug, LogBugMode } from "../../api";
import { cx } from "../../shared/lib";
import { BranchChoice, BranchFields, branchProblem, noBranchChoice, useBranches } from "../../shared/ui/BranchFields";
import { BugIcon, SearchIcon, Spinner, WrenchIcon } from "../../shared/ui/Icons";
import { ErrorGroup } from "./present";

/** Starts a run on a failure. Rejects with the reason when it did not start. */
export type OnLogBug = (bug: LogBug, publish: boolean, branches: BranchChoice) => Promise<void>;
export type OnFoundBug = (bug: Omit<LogBug, "application">, publish: boolean, branches: BranchChoice) => Promise<void>;

const modes: Array<{ id: LogBugMode; label: string; icon: typeof BugIcon; summary: string; start: string }> = [
  { id: "investigate", label: "Investigate", icon: SearchIcon, summary: "Reads the code and its history, and writes the root cause. It changes no code.", start: "Start investigating" },
  { id: "debug", label: "Debug", icon: BugIcon, summary: "Also reproduces the failure on this machine and follows the values to where they go wrong. It changes no code.", start: "Start debugging" },
  { id: "fix", label: "Fix", icon: WrenchIcon, summary: "Finds the root cause, fixes it on a new branch with a regression test, runs the tests, and opens a pull request.", start: "Find the cause and fix it" },
];

/** What can be done with one failure from the logs: find the cause in the code, debug it, or fix it. */
export function BugActions({ applicationId, group, environment, provider, trackerLabel, onBug }: { applicationId: string; group: ErrorGroup; environment: string; provider: string; trackerLabel: string; onBug: OnFoundBug }) {
  const [mode, setMode] = useState<LogBugMode | null>(null);
  const [note, setNote] = useState("");
  const [publish, setPublish] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [branches, setBranches] = useState(noBranchChoice);
  const fixing = mode === "fix";
  const repositories = useBranches(applicationId, fixing);
  const chosen = modes.find((item) => item.id === mode);

  async function start() {
    if (!chosen) return;
    setBusy(true);
    setError("");
    try {
      await onBug(
        {
          mode: chosen.id,
          title: group.title,
          environment,
          provider,
          count: group.count,
          firstSeen: group.firstSeen,
          lastSeen: group.lastSeen,
          services: group.services.map((item) => item.label),
          codes: group.codes,
          lines: group.events.slice(0, 20).map((event) => [event.timestamp, event.service, event.pod, event.message].filter(Boolean).join(" ")),
          note: note.trim(),
        },
        publish,
        fixing ? branches : noBranchChoice
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "It did not start.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Work on this error">
        {modes.map((item) => (
          <button key={item.id} type="button" title={item.summary} aria-expanded={mode === item.id} disabled={busy} onClick={() => setMode(mode === item.id ? null : item.id)} className={cx("chip cursor-pointer px-2.5 py-1", mode === item.id && "chip-on")}>
            <item.icon size={12} />
            {item.label}
          </button>
        ))}
      </div>
      {chosen ? (
        <div className="mt-2 space-y-2.5 rounded-xl border border-line bg-surface p-3">
          <p className="text-sm text-muted">{chosen.summary}</p>
          <label className="block text-xs font-medium text-muted">
            Anything the agent should know (optional)
            <textarea className="input mt-1 min-h-16 w-full" value={note} maxLength={4000} onChange={(event) => setNote(event.target.value)} placeholder="When it started, what changed, the branch that is deployed there" />
          </label>
          {fixing ? <BranchFields value={branches} onChange={setBranches} repositories={repositories} branchDefault={publish ? `The ${trackerLabel} key` : "Named after the error"} /> : null}
          <label className="flex items-center gap-2 text-sm text-ink">
            <input type="checkbox" checked={publish} onChange={(event) => setPublish(event.target.checked)} />
            Create the bug in {trackerLabel}
          </label>
          {error ? <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p> : null}
          <button type="button" className="btn btn-primary text-xs" disabled={busy || (fixing && Boolean(branchProblem(branches, repositories)))} onClick={() => void start()}>
            {busy ? <Spinner size={13} /> : <chosen.icon size={13} />}
            {busy ? "Starting" : chosen.start}
          </button>
        </div>
      ) : null}
    </div>
  );
}
