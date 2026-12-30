import { useState } from "react";

import { Catalog, Sequence, SequenceStep, actOnSequence } from "../../api";
import { cx, whenText } from "../../shared/lib";

const stateText: Record<Sequence["state"], string> = { active: "Running", paused: "Paused", finished: "Finished", stopped: "Stopped" };
const stepText: Record<SequenceStep["status"], string> = { waiting: "Waiting its turn", running: "Running", stuck: "Needs you", done: "Done", skipped: "Skipped" };
const stepTone: Record<SequenceStep["status"], string> = { waiting: "text-faint", running: "text-sky-700 dark:text-sky-300", stuck: "text-amber-800 dark:text-amber-300", done: "text-emerald-700 dark:text-emerald-400", skipped: "text-faint" };

/** The stories being built one after another, with where each stands and what a person can do about it. */
export function SequenceList({ catalog, token, items, onChanged }: { catalog: Catalog; token: string; items: Sequence[]; onChanged: () => void }) {
  const [error, setError] = useState("");
  const act = async (id: string, action: Parameters<typeof actOnSequence>[2], key?: string) => {
    setError("");
    try {
      await actOnSequence(token, id, action, key);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That did not work.");
    }
    onChanged();
  };
  if (!items.length) return null;
  return (
    <section>
      <p className="section-title mb-2">In sequence</p>
      {error ? <p role="alert" className="mb-2 text-sm text-red-700 dark:text-red-400">{error}</p> : null}
      <ul className="space-y-3">
        {items.map((item) => {
          const later = item.state === "active" && item.startAt && Date.parse(item.startAt) > Date.now();
          const open = item.state === "active" || item.state === "paused";
          return (
            <li key={item.id} className="card p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm">
                  <span className="font-medium">{later ? `Starts ${whenText(item.startAt!)}` : stateText[item.state]}</span>
                  <span className="text-muted"> · {catalog.modes.find((mode) => mode.id === item.only)?.label ?? item.only}{item.base ? ` · into ${item.base}` : ""} · {item.stack ? "each on the one before" : "each from the base"}</span>
                </p>
                {open ? (
                  <span className="flex gap-1.5">
                    <button type="button" className="btn btn-secondary px-2 py-1 text-xs" onClick={() => void act(item.id, item.state === "paused" ? "resume" : "pause")}>{item.state === "paused" ? "Resume" : "Pause"}</button>
                    <button type="button" className="btn btn-ghost px-2 py-1 text-xs" title="Starts no more stories. One that is running carries on." onClick={() => void act(item.id, "stop")}>Stop</button>
                  </span>
                ) : null}
              </div>
              <ol className="mt-3 divide-y divide-line">
                {item.steps.map((step, index) => (
                  <li key={step.key} className="flex items-start gap-3 py-2 text-sm">
                    <span className="w-4 shrink-0 text-end text-xs leading-5 text-faint">{index + 1}</span>
                    <span className="min-w-0 flex-1">
                      <a className="font-mono font-medium hover:underline" href={`#task/${encodeURIComponent(step.key)}`}>{step.key}</a>
                      {step.startedFrom ? <span className="ms-2 text-xs text-muted">from <span className="font-mono">{step.startedFrom}</span></span> : null}
                      {step.reason ? <span className="block text-xs break-words text-muted">{step.reason}</span> : null}
                      {step.pullRequests.map((url) => <a key={url} className="block truncate text-xs text-brand-600 hover:underline" href={url} target="_blank" rel="noreferrer">{url}</a>)}
                    </span>
                    <span className={cx("shrink-0 text-xs leading-5 font-medium", stepTone[step.status])}>{stepText[step.status]}</span>
                    {open && (step.status === "stuck" || step.status === "waiting") ? <button type="button" className="btn btn-ghost -my-0.5 px-2 py-0.5 text-xs" aria-label={`Skip ${step.key}`} onClick={() => void act(item.id, "skip", step.key)}>Skip</button> : null}
                  </li>
                ))}
              </ol>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
