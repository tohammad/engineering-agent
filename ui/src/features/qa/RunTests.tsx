import { useCallback, useEffect, useMemo, useState } from "react";

import { FoundStory, QaEnvironmentInfo, QaOverview, QaRoleInfo, QaRun, clearQaBlock, loadQaOverview, loadQaRun, startQaRun } from "../../api";
import { cx, whenText } from "../../shared/lib";
import { AlertIcon, CheckIcon, FlaskIcon, LockIcon, PlayIcon, Spinner } from "../../shared/ui/Icons";
import { AccountDialog } from "./AccountDialog";
import { CasesPanel } from "./CasesPanel";
import { RunResult } from "./RunResult";
import { StoryPicker } from "./StoryPicker";

const dot: Record<QaRun["status"], string> = { running: "bg-sky-500 animate-pulse-soft", passed: "bg-emerald-500", failed: "bg-red-500", error: "bg-red-500", blocked: "bg-amber-500", no_tests: "bg-slate-400" };
const word: Record<QaRun["status"], string> = { running: "Running", passed: "Passed", failed: "Failed", error: "Could not run", blocked: "Stopped", no_tests: "No tests" };

/**
 * Run the browser tests against local or a deployed environment, signed in as the person's own test accounts, for a story they search
 * for (or all tests). Environments are the installation's list; passwords are saved encrypted and never shown.
 */
export function RunTests({ token }: { token: string }) {
  const [overview, setOverview] = useState<QaOverview | null>(null);
  const [error, setError] = useState("");
  const [appId, setAppId] = useState("");
  const [environmentId, setEnvironmentId] = useState("");
  const [story, setStory] = useState<FoundStory | null>(null);
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<QaRoleInfo | null>(null);
  const [starting, setStarting] = useState(false);
  const [runs, setRuns] = useState<QaRun[]>([]);
  const [openRun, setOpenRun] = useState("");
  const [postToJira, setPostToJira] = useState(false);

  const load = useCallback(() => {
    loadQaOverview(token).then(
      (loaded) => {
        setOverview(loaded);
        setRuns(loaded.runs);
        setAppId((current) => current || loaded.applications[0]?.id || "");
        setError("");
      },
      (reason) => setError(reason instanceof Error ? reason.message : "Could not load the test environments.")
    );
  }, [token]);
  useEffect(load, [load]);

  const app = overview?.applications.find((item) => item.id === appId);
  useEffect(() => {
    if (app && !app.environments.some((item) => item.id === environmentId)) setEnvironmentId(app.environments[0]?.id ?? "");
  }, [app, environmentId]);
  const environment: QaEnvironmentInfo | undefined = app?.environments.find((item) => item.id === environmentId);

  // A run in progress is looked at every two seconds until it ends; then the accounts are read again, because a failed sign-in stops one.
  const running = runs.find((run) => run.status === "running");
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      loadQaRun(token, running.id).then(({ run }) => {
        setRuns((current) => current.map((item) => (item.id === run.id ? run : item)));
        if (run.status !== "running") load();
      }, () => undefined);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [running?.id, token, load]);

  const chosenRoles = useMemo(() => environment?.roles.filter((role) => !skipped.has(role.id)) ?? [], [environment, skipped]);
  const problem = !environment ? "" : !environment.ready ? "The tests for this environment are not set up on the server." : chosenRoles.length === 0 ? "Choose who to sign in as." : chosenRoles.find((role) => !role.account) ? `Save a test account for ${chosenRoles.find((role) => !role.account)!.label} first.` : chosenRoles.find((role) => role.blocked) ? `Signing in as ${chosenRoles.find((role) => role.blocked)!.label} failed last time. Fix the account first.` : running ? "Another run is in progress." : "";

  async function run() {
    if (!environment || !app) return;
    setStarting(true);
    setError("");
    try {
      const { run: started } = await startQaRun(token, { app: app.id, environment: environment.id, roles: chosenRoles.map((role) => role.id), ...(story ? { story: story.key, storySummary: story.summary, postToJira } : {}) });
      setRuns((current) => [started, ...current]);
      setOpenRun(started.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The tests did not start.");
    } finally {
      setStarting(false);
    }
  }

  async function clear(role: QaRoleInfo) {
    if (!app || !environment) return;
    await clearQaBlock(token, app.id, environment.id, role.id).catch((reason) => setError(reason instanceof Error ? reason.message : "Could not lift the stop."));
    load();
  }

  if (!overview) return <p className="flex items-center gap-2 text-sm text-muted">{error ? <><AlertIcon size={14} />{error}</> : <><Spinner size={14} /> Loading…</>}</p>;
  if (overview.applications.length === 0) return (
    <div className="card p-6 text-center"><FlaskIcon size={22} className="mx-auto text-faint" /><h2 className="mt-2 text-base font-semibold">No test environments yet</h2><p className="mt-1 text-sm text-muted">Add <code className="font-mono">testing.qa</code> to an application's policy.yaml to list the environments tests can run against.</p></div>
  );

  const shown = runs.find((item) => item.id === openRun);
  return (
    <div className="space-y-5">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-semibold text-ink"><FlaskIcon size={18} />Run tests</h2>
        <p className="text-sm text-muted">Run the browser tests on this machine or on a deployed environment, signed in as your own test accounts. Pick a story to run only its tests.</p>
      </div>

      {overview.user.shared ? <p role="note" className="flex items-start gap-2 rounded-xl bg-amber-50 px-3.5 py-3 text-sm text-amber-900 ring-1 ring-amber-200 ring-inset dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900"><AlertIcon size={16} className="mt-0.5 shrink-0" />You are not signed in as a person, so everyone who opens this console shares the same test accounts. Sign in with Microsoft to have your own.</p> : null}
      {error ? <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800 ring-1 ring-red-200 ring-inset dark:bg-red-950/40 dark:text-red-200 dark:ring-red-900">{error}</p> : null}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="space-y-5">
          {overview.applications.length > 1 ? (
            <label className="block text-sm"><span className="field-label">Application</span>
              <select className="input" value={appId} onChange={(event) => { setAppId(event.target.value); setStory(null); }}>{overview.applications.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
            </label>
          ) : null}

          <section className="card space-y-3 p-4 sm:p-5" aria-labelledby="qa-step-story">
            <div className="flex items-baseline justify-between gap-2"><h3 id="qa-step-story" className="text-sm font-semibold text-ink"><span className="me-2 inline-flex size-5 items-center justify-center rounded-full bg-brand-600 text-[11px] text-[var(--color-on-brand)]">1</span>Which story?</h3><span className="text-xs text-muted">Optional</span></div>
            <StoryPicker token={token} app={appId} value={story} onChange={setStory} />
            {story && app ? <CasesPanel token={token} app={app.id} story={story} refreshKey={`${story.key}:${runs.filter((item) => item.status !== "running").map((item) => item.id).join(",")}`} /> : null}
            {!story ? <p className="text-xs text-muted">Without a story, every test of the environment runs. With one, only the tests that carry its key in their title (like <span className="font-mono">PROJ-123-TC1 …</span>) run.</p> : null}
          </section>

          <section className="card space-y-4 p-4 sm:p-5" aria-labelledby="qa-step-env">
            <h3 id="qa-step-env" className="text-sm font-semibold text-ink"><span className="me-2 inline-flex size-5 items-center justify-center rounded-full bg-brand-600 text-[11px] text-[var(--color-on-brand)]">2</span>Where, and as whom?</h3>
            <div role="radiogroup" aria-label="Environment" className="grid gap-2.5 sm:grid-cols-2">
              {app?.environments.map((item) => (
                <button key={item.id} type="button" role="radio" aria-checked={item.id === environmentId} onClick={() => { setEnvironmentId(item.id); setSkipped(new Set()); }} className={cx("rounded-xl border p-3.5 text-start transition", item.id === environmentId ? "border-brand-500 bg-brand-50 ring-1 ring-brand-500" : "border-line hover:border-line-strong")}>
                  <span className="flex items-center gap-2 text-sm font-semibold text-ink">{item.name}{item.shared ? <span className="rounded-full bg-amber-100 px-2 py-px text-[11px] font-medium text-amber-900 dark:bg-amber-950/60 dark:text-amber-200">shared</span> : null}</span>
                  <span className="mt-1 block text-xs text-muted">{item.description}</span>
                  <span className="mt-1.5 block text-[11px] text-faint">Sign-ins go only to {item.apiHosts.join(", ")}</span>
                </button>
              ))}
            </div>

            {environment ? (
              <ul className="divide-y divide-line rounded-xl border border-line" aria-label={`Accounts for ${environment.name}`}>
                {environment.roles.map((role) => (
                  <li key={role.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-3">
                    <label className="flex min-w-0 flex-1 items-start gap-2.5">
                      <input type="checkbox" className="mt-1" checked={!skipped.has(role.id)} onChange={() => setSkipped((current) => { const next = new Set(current); if (next.has(role.id)) next.delete(role.id); else next.add(role.id); return next; })} />
                      <span className="min-w-0">
                        <span className="block text-sm font-medium text-ink">{role.label}</span>
                        <span className="block truncate text-xs text-muted">{role.account ? <><CheckIcon size={12} className="me-1 inline text-emerald-600" />{role.account.email} · password saved</> : "No account saved yet"}</span>
                        {role.blocked ? <span className="mt-1 flex items-start gap-1 text-xs text-amber-800 dark:text-amber-300"><AlertIcon size={12} className="mt-0.5 shrink-0" />Stopped after a failed sign-in ({role.blocked.reason}). Fix the account, or lift the stop if it was something else.</span> : null}
                      </span>
                    </label>
                    <span className="flex shrink-0 gap-1.5">
                      {role.blocked ? <button type="button" className="btn btn-ghost px-2.5 py-1 text-xs" onClick={() => void clear(role)}>Lift the stop</button> : null}
                      <button type="button" className="btn btn-secondary px-2.5 py-1 text-xs" onClick={() => setDialog(role)}><LockIcon size={12} />{role.account ? "Change account" : "Add account"}</button>
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>

          {story ? (
            <label className="flex items-start gap-2.5 text-sm"><input type="checkbox" className="mt-1" checked={postToJira} onChange={(event) => setPostToJira(event.target.checked)} /><span>Post the result on {story.key} in Jira<span className="block text-xs text-muted">The same comment the agent writes when it runs the tests itself, listing every case and its result. Off unless you tick it.</span></span></label>
          ) : null}

          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className="btn btn-primary px-5 py-2.5 text-[15px]" disabled={starting || Boolean(problem) || !environment} onClick={() => void run()}>
              {starting ? <Spinner size={16} /> : <PlayIcon size={16} />}Run tests{environment ? ` on ${environment.name}` : ""}{story ? ` for ${story.key}` : ""}
            </button>
            {problem ? <span className="text-sm text-muted">{problem}</span> : null}
          </div>

          {shown ? <RunResult run={shown} onClose={() => setOpenRun("")} /> : null}
        </div>

        <aside className="space-y-2" aria-label="Your recent runs">
          <p className="section-title px-1">Your recent runs</p>
          {runs.length === 0 ? <p className="rounded-xl border border-dashed border-line-strong px-4 py-6 text-center text-sm text-muted">Nothing run yet.</p> : (
            <ul className="card divide-y divide-line overflow-hidden">
              {runs.slice(0, 12).map((item) => (
                <li key={item.id}>
                  <button type="button" onClick={() => setOpenRun(item.id)} className={cx("flex w-full items-center gap-3 px-3.5 py-2.5 text-start transition hover:bg-subtle", item.id === openRun && "bg-subtle")}>
                    <span className={cx("size-2.5 shrink-0 rounded-full", dot[item.status])} aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{item.storyKey ? <span className="font-mono">{item.storyKey}</span> : "All tests"} <span className="font-normal text-muted">· {item.environmentName}</span></span>
                      <span className="block truncate text-xs text-muted">{word[item.status]}{item.totals ? ` · ${item.totals.passed} passed${item.totals.failed ? `, ${item.totals.failed} failed` : ""}` : ""} · {whenText(item.startedAt)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>
      </div>

      {dialog && app && environment ? <AccountDialog token={token} app={app.id} environment={environment} role={dialog} canSave={overview.canSaveAccounts} onClose={() => setDialog(null)} onSaved={load} /> : null}
    </div>
  );
}
