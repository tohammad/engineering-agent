import { useEffect, useState } from "react";
import { ApiError, Catalog, readToken, restartRun, resumeRun } from "../../../api";
import { RunView } from "../../../shared/lib";
import { AlertIcon, NoteIcon, Spinner } from "../../../shared/ui/Icons";
import { defaultLimits } from "../form/context-types";
import { StepChecklist, modeSteps, savedRunSteps, stepChange, stepInfo, subtaskInfo } from "../../../shared/steps";

/**
 * Lets the person tell a run something more, or add and remove its steps. A run that is going is stopped in the middle of its step and that
 * step starts again with the change; a paused, stopped or waiting run continues from its unfinished step. Finished steps stay done either way.
 */
export function AddContextButton({ view, catalog, className = "btn shrink-0 text-xs" }: { view: RunView; catalog: Catalog; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={className} title="Give the agent more to go on, or add and remove steps, then continue this run." onClick={() => setOpen(true)}>
        <NoteIcon size={12} /> Change run
      </button>
      {open ? <AddContextDialog view={view} catalog={catalog} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function AddContextDialog({ view, catalog, onClose }: { view: RunView; catalog: Catalog; onClose: () => void }) {
  const running = view.status === "running";
  const existing = view.run.brief?.notes?.trim() ?? "";
  const limit = catalog.context?.maxNotesLength ?? defaultLimits.maxNotesLength;
  const [notes, setNotes] = useState("");
  const [mode, setMode] = useState<"append" | "replace">("append");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [needsConfirmation, setNeedsConfirmation] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  // The run's steps now, and the ones the person ticks. A finished step stays done and cannot be unticked.
  const defaults = modeSteps(catalog, view.run.mode);
  const current = savedRunSteps(catalog, view.run);
  const [steps, setSteps] = useState(current);
  const choosesSteps = Object.keys(defaults).length > 0 && view.run.mode !== "story" && view.run.mode !== "deploy";
  const finished = new Set(view.run.completedPhases);
  const done = new Set(
    [...stepInfo.filter((step) => finished.has(step.phase)), ...subtaskInfo.filter((item) => finished.has(stepInfo.find((step) => step.id === item.step)?.phase ?? ""))]
      .map((item) => item.id)
      .filter((id) => current[id])
  );
  const stepsChanged = Object.keys(steps).some((name) => Boolean(steps[name]) !== Boolean(current[name]));

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && !busy && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const text = notes.trim();
  const tooLong = mode === "replace" ? text.length > limit : existing.length + text.length > limit;

  async function submit() {
    setBusy(true);
    setError("");
    try {
      const context = { notes: text, notesMode: mode, acknowledgeSecrets: confirmed || undefined, ...(stepsChanged ? { steps: stepChange(defaults, steps) } : {}) };
      if (running) await restartRun(readToken(), view.id, context);
      else await resumeRun(readToken(), view.id, context);
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The run could not be changed.");
      setNeedsConfirmation(reason instanceof ApiError && Boolean(reason.payload.needsConfirmation));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onMouseDown={(event) => event.target === event.currentTarget && !busy && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby="add-context-title" className="flex max-h-[90vh] w-full max-w-2xl flex-col gap-3 overflow-y-auto rounded-2xl bg-surface p-5 shadow-2xl">
        <h2 id="add-context-title" className="text-base font-semibold text-ink">{running ? "Change this run and restart the step" : "Change this run and continue"}</h2>
        <p className="text-sm text-muted">
          {running
            ? `The agent stops now, in the middle of ${view.current || "its current step"}, and that step starts again from its beginning with your changes. Finished steps stay done. To keep the work of this step, close this, press Pause, and change the run when the step finishes.`
            : `Finished steps stay done. The run continues from ${view.current || "its next step"} with your changes. A step you add before finished ones runs next.`}
        </p>

        {existing ? (
          <details className="rounded-lg border border-line bg-subtle px-3 py-2 text-xs text-muted">
            <summary className="cursor-pointer font-medium text-ink">Notes the agent already has</summary>
            <pre className="mt-2 max-h-40 overflow-y-auto font-sans whitespace-pre-wrap">{existing}</pre>
          </details>
        ) : null}

        {choosesSteps ? (
          <details className="rounded-lg border border-line px-3 py-2" open={!running}>
            <summary className="cursor-pointer text-sm font-medium text-ink">Steps{stepsChanged ? <span className="ms-2 chip px-1.5 py-0 text-[10px]">changed</span> : null}</summary>
            <div className="mt-2">
              <StepChecklist
                catalog={catalog}
                steps={steps}
                done={done}
                onChange={(id, on) => setSteps((value) => ({ ...value, [id]: on }))}
                subtasksOff={view.run.steps?.skipSubtasks ? "This run writes them as local files." : ""}
              />
            </div>
          </details>
        ) : null}

        <label className="flex flex-col gap-1 text-sm font-medium text-ink">
          What should the agent know? <span className="font-normal text-faint">(optional when you only change steps)</span>
          <textarea
            className="input min-h-32 font-normal"
            value={notes}
            maxLength={limit}
            placeholder="A decision that changed, a constraint it missed, a file to look at, something to do differently."
            onChange={(event) => { setNotes(event.target.value); setNeedsConfirmation(false); setConfirmed(false); }}
          />
        </label>

        {existing ? (
          <fieldset className="flex flex-col gap-1 text-sm text-ink">
            <label className="flex items-center gap-2"><input type="radio" name="notes-mode" checked={mode === "append"} onChange={() => setMode("append")} /> Add to the notes the agent already has</label>
            <label className="flex items-center gap-2"><input type="radio" name="notes-mode" checked={mode === "replace"} onChange={() => setMode("replace")} /> Replace those notes with this</label>
          </fieldset>
        ) : null}

        {tooLong ? <p className="text-xs text-red-600 dark:text-red-400">Notes are limited to {limit.toLocaleString()} characters{mode === "append" && existing ? " together. Replace the old notes or shorten this." : "."}</p> : null}
        {error ? (
          <div className="flex gap-2 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">
            <AlertIcon size={14} className="mt-0.5 shrink-0" />
            <div className="space-y-1.5">
              <p>{error}</p>
              {needsConfirmation ? <label className="flex items-center gap-2 font-medium"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} /> Send it anyway</label> : null}
            </div>
          </div>
        ) : null}

        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="btn btn-primary" onClick={() => void submit()} disabled={busy || (!text && !stepsChanged) || tooLong || (needsConfirmation && !confirmed)}>
            {busy ? <Spinner size={14} /> : null} {running ? "Stop now and restart the step" : "Continue with these changes"}
          </button>
        </div>
      </div>
    </div>
  );
}
