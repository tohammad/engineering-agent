import { useCallback, useEffect, useState } from "react";

import { WorkspaceApplication, loadWorkspaces, purgeWorkspaces } from "../../api";
import { cx } from "../../shared/lib";
import { CheckIcon, Spinner, XIcon } from "../../shared/ui/Icons";

function size(bytes: number) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function age(iso: string) {
  const days = Math.floor((Date.now() - Date.parse(iso)) / 86_400_000);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
}

/** The disk each run's worktrees take. A run that is clean and fully pushed can be removed here; one that holds work is shown with why, and cannot be. */
export function Workspaces({ token }: { token: string }) {
  const [apps, setApps] = useState<WorkspaceApplication[] | null>(null);
  const [chosen, setChosen] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  const load = useCallback(() => {
    loadWorkspaces(token).then(
      (loaded) => {
        setApps(loaded.applications);
        setChosen({});
      },
      (reason) => setError(reason instanceof Error ? reason.message : "The list did not load.")
    );
  }, [token]);
  useEffect(load, [load]);

  if (!apps) return <section className="card p-4 sm:p-5"><p className="flex items-center gap-2 text-sm text-muted"><Spinner size={14} />{error || "Reading the worktrees…"}</p></section>;
  if (apps.length === 0) return null;

  async function remove(app: WorkspaceApplication, runs: string[]) {
    setBusy(app.id);
    setError("");
    setNote("");
    try {
      const done = await purgeWorkspaces(token, app.id, runs);
      const removed = done.results.filter((item) => item.action === "removed").length;
      const kept = done.results.filter((item) => item.action === "kept");
      setNote(`Removed ${removed} run${removed === 1 ? "" : "s"} and freed ${size(done.freedBytes)}.${kept.length ? ` ${kept.length} kept: ${kept.map((item) => `${item.run} (${item.why})`).join("; ")}.` : ""} Branches are not deleted.`);
      load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That did not work.");
    } finally {
      setBusy("");
    }
  }

  return (
    <section className="card space-y-4 p-4 sm:p-5" aria-labelledby="workspaces-title">
      <div>
        <h3 id="workspaces-title" className="text-sm font-semibold text-ink">Disk space: runs' worktrees</h3>
        <p className="text-xs text-muted">Each run works in its own copy of the code. Old copies can be removed. One is removed only when nothing in it would be lost: no uncommitted files, every commit pushed, and the run not working. Branches always stay.</p>
      </div>
      {apps.map((app) => {
        const picked = chosen[app.id] ?? [];
        const removable = app.runs.filter((run) => run.removable);
        const toggle = (run: string) => setChosen({ ...chosen, [app.id]: picked.includes(run) ? picked.filter((item) => item !== run) : [...picked, run] });
        return (
          <div key={app.id} className="space-y-2">
            <p className="text-sm text-ink"><span className="font-medium">{app.name}</span> <span className="text-muted">· {app.runs.length} run{app.runs.length === 1 ? "" : "s"} · {size(app.totalBytes)}</span></p>
            {app.runs.length === 0 ? <p className="text-sm text-muted">Nothing is kept. All clean.</p> : (
              <ul className="divide-y divide-line rounded-xl ring-1 ring-line ring-inset">
                {app.runs.map((run) => (
                  <li key={run.run} className="flex items-start gap-3 px-3 py-2.5 text-sm">
                    <input type="checkbox" className="mt-1" aria-label={`Select ${run.run}`} disabled={!run.removable || busy !== ""} checked={picked.includes(run.run)} onChange={() => toggle(run.run)} />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2"><span className="font-mono font-medium text-ink">{run.run}</span><span className="text-xs text-muted">{size(run.sizeBytes)} · {age(run.modifiedAt)}{run.repositories.length ? ` · ${run.repositories.join(", ")}` : ""}</span></span>
                      {run.removable ? <span className="mt-0.5 flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-400"><CheckIcon size={12} />Safe to remove: everything is pushed.</span> : <span className="mt-0.5 flex items-start gap-1 text-xs text-amber-800 dark:text-amber-300"><XIcon size={12} className="mt-0.5 shrink-0" />Kept: {run.active ? "the run is working or was used in the last two hours" : run.why}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {removable.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className={cx("btn btn-secondary", picked.length === 0 && "opacity-60")} disabled={busy !== "" || picked.length === 0} onClick={() => void remove(app, picked)}>{busy === app.id ? <Spinner size={14} /> : null}Remove selected ({picked.length})</button>
                <button type="button" className="btn btn-secondary" disabled={busy !== ""} onClick={() => setChosen({ ...chosen, [app.id]: picked.length === removable.length ? [] : removable.map((run) => run.run) })}>{picked.length === removable.length ? "Clear" : `Select all safe (${removable.length})`}</button>
              </div>
            ) : null}
          </div>
        );
      })}
      {error ? <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800 ring-1 ring-red-200 ring-inset dark:bg-red-950/40 dark:text-red-200 dark:ring-red-900">{error}</p> : null}
      {note ? <p role="status" className="text-sm text-emerald-700 dark:text-emerald-400">{note}</p> : null}
    </section>
  );
}
