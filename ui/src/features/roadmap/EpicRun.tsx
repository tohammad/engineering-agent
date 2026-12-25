import { useCallback, useEffect, useState } from "react";

import { ApiError, loadEpicRun, setEpicRunState, startEpicRun, type EpicRunStory, type EpicRunView } from "../../api";
import { BranchIcon, Spinner } from "../../shared/ui/Icons";

const look: Record<EpicRunStory["status"], { icon: string; label: string }> = {
  pending: { icon: "⬜", label: "Waiting its turn" },
  running: { icon: "⏳", label: "Being built" },
  stuck: { icon: "🙋", label: "Needs a person" },
  delivered: { icon: "📬", label: "Pull request open" },
  done: { icon: "✅", label: "Done" },
};

/**
 * The epic run of an epic: start it, pause or resume it, and see each story in the order it is built, the branch it started from
 * and its pull request. The agent builds one story at a time, each on the branch of the one before.
 */
export function EpicRun({ token, application, epic }: { token: string; application: string; epic: string }) {
  const [view, setView] = useState<EpicRunView | null>(null);
  const [base, setBase] = useState("master");
  const [exclude, setExclude] = useState("");
  const [deploy, setDeploy] = useState(false);
  const [prInto, setPrInto] = useState<"base" | "previous">("base");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      setView(await loadEpicRun(token, epic));
    } catch (reason) {
      // No run for this epic yet is the normal start, not an error.
      if (reason instanceof ApiError && reason.status === 404) setView(null);
      else setError(reason instanceof Error ? reason.message : "The epic run could not be read.");
    }
  }, [token, epic]);

  useEffect(() => { void load(); const timer = setInterval(() => void load(), 60_000); return () => clearInterval(timer); }, [load]);

  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await work();
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That did not work.");
    } finally {
      setBusy(false);
    }
  };

  const run = view?.run;
  return (
    <section className="space-y-3 rounded-xl border border-line bg-surface p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">🚚 Epic run</h3>
          <p className="text-xs text-muted">Builds the stories one after another, each starting from the branch of the story before it, with one pull request each. Merge them in this order.</p>
        </div>
        {run && run.state !== "finished" ? (
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void act(() => setEpicRunState(token, epic, run.state === "active" ? "pause" : "resume"))}>
            {busy ? <Spinner /> : run.state === "active" ? "Pause" : "Resume"}
          </button>
        ) : null}
      </div>

      {!run || run.state === "finished" ? (
        <form className="flex flex-wrap items-center gap-2" onSubmit={(event) => { event.preventDefault(); void act(() => startEpicRun(token, application, epic, base, exclude, deploy, prInto)); }}>
          <label className="flex items-center gap-1.5 text-xs text-muted">Start from <input className="input w-40 font-mono" value={base} onChange={(event) => setBase(event.target.value)} aria-label="Base branch" /></label>
          <label className="flex items-center gap-1.5 text-xs text-muted" title="The previous story's branch: each pull request shows only its own story's changes, and moves to the start branch once the one before it is merged.">Pull requests into
            <select className="input" value={prInto} onChange={(event) => setPrInto(event.target.value === "previous" ? "previous" : "base")} aria-label="Pull requests into">
              <option value="base">the start branch</option>
              <option value="previous">the previous story's branch</option>
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-xs text-muted">Leave out <input className="input w-56 font-mono" value={exclude} onChange={(event) => setExclude(event.target.value)} placeholder="KEY-1, KEY-2" aria-label="Stories to leave out" /></label>
          <label className="flex items-center gap-1.5 text-xs text-muted" title="Off: each story is labelled no-deploy, and you deploy the finished branch yourself at the end."><input type="checkbox" checked={deploy} onChange={(event) => setDeploy(event.target.checked)} /> Deploy each story</label>
          <button type="submit" className="btn btn-primary" disabled={busy || !base.trim()}>{busy ? <Spinner /> : run ? "Start again" : "Start epic run"}</button>
        </form>
      ) : null}

      {error ? <p role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 p-2 text-sm text-red-300">{error}</p> : null}
      {run?.message ? <p role="status" className="text-sm"><span className="text-muted">{run.state === "paused" ? "Paused · " : run.state === "finished" ? "Finished · " : ""}{run.deploy ? "Deploys each story · " : "No deploys · "}{run.prInto === "previous" ? "Pull requests into the previous story's branch · " : ""}</span>{run.message}</p> : null}

      {view?.chain.length ? (
        <ol className="space-y-1 text-sm">
          {view.chain.map((story, index) => (
            <li key={story.key} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 rounded-lg bg-subtle/40 px-2 py-1">
              <span className="w-5 text-right text-xs text-muted">{index + 1}.</span>
              <span className="font-mono font-semibold">{story.key}</span>
              <span className="min-w-0 flex-1 truncate text-muted" title={story.summary}>{story.summary}</span>
              <span title={story.reason ?? story.jiraStatus}>{look[story.status].icon} {look[story.status].label}{story.reason && story.status !== "running" ? ` (${story.reason})` : ""}</span>
              {story.branch ? <span className="inline-flex max-w-xs items-center gap-1 font-mono text-xs" title="The story's branch"><BranchIcon size={11} /><span className="truncate">{story.branch}</span></span> : null}
              {story.released ? <span className="font-mono text-xs text-muted">from {story.retargeted ? run?.base : story.released}</span> : null}
              {story.pullRequests.map((url) => <a key={url} className="text-xs underline" href={url} target="_blank" rel="noreferrer">{story.merged ? "merged" : "pull request"}</a>)}
            </li>
          ))}
        </ol>
      ) : null}
      {view?.leftOut.length ? <p className="text-xs text-muted">Left out: {view.leftOut.map((item) => `${item.key} (${item.reason})`).join(", ")}</p> : null}
    </section>
  );
}
