import { useCallback, useEffect, useRef, useState } from "react";

import { ApiError, Catalog, EpicChild, EpicChoice, EpicDraft, EpicDraftSummary, EpicPublishResult, PlannedStory, UploadedFile, createEpic, loadEpicChildren, loadEpicDraft, loadEpicDrafts, loadEpics, planEpic, publishEpic, uploadAttachment } from "../../api";
import { cx, whenText } from "../../shared/lib";
import { Markdown } from "../../shared/ui/Markdown";
import { Spinner } from "../../shared/ui/Icons";
import { SecretsDialog } from "../security/SecurityNotice";
import { MicButton } from "../voice/MicButton";
import { joinText } from "../voice/text";

const flagStyle: Record<string, { label: string; style: string }> = {
  cannot_show: { label: "Cannot show", style: "bg-red-50 text-red-700 ring-red-200 dark:bg-red-950/50 dark:text-red-300 dark:ring-red-900" },
  assumption: { label: "Assumed", style: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-900" },
  question: { label: "Question", style: "bg-sky-50 text-sky-700 ring-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:ring-sky-900" },
};

const message = (reason: unknown, fallback: string) => (reason instanceof Error ? reason.message : fallback);

/**
 * Turns a requirement document into stories under an epic. The agent reads the document and drafts the stories; nothing
 * reaches the tracker until the person has looked at them and pressed Create. Also shows everything under an epic, so a
 * pilot can be followed, and removed as one piece when it is over.
 */
export function Epics({ token, catalog }: { token: string; catalog: Catalog }) {
  const [application, setApplication] = useState(catalog.applications[0]?.id ?? "");
  const [info, setInfo] = useState<{ labels: string[]; targetBranch: string; maxStories: number; supported: boolean; projectKey: string } | null>(null);
  const [epics, setEpics] = useState<EpicChoice[]>([]);
  const [error, setError] = useState("");

  const [mode, setMode] = useState<"new" | "existing">("new");
  const [epicKey, setEpicKey] = useState("");
  const [newName, setNewName] = useState("");

  const [file, setFile] = useState<UploadedFile | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [text, setText] = useState("");
  const [guidance, setGuidance] = useState("");
  const [secretsStop, setSecretsStop] = useState<{ error: ApiError; retry: () => void } | null>(null);

  const [draft, setDraft] = useState<EpicDraft | null>(null);
  const [drafts, setDrafts] = useState<EpicDraftSummary[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<EpicPublishResult | null>(null);

  const [watch, setWatch] = useState("");
  const [children, setChildren] = useState<{ key: string; url: string; items: EpicChild[] } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const refreshEpics = useCallback(() => {
    if (!application) return;
    loadEpics(token, application).then(
      (loaded) => {
        setInfo({ labels: loaded.labels, targetBranch: loaded.targetBranch, maxStories: loaded.maxStories, supported: loaded.supported, projectKey: loaded.projectKey });
        setEpics(loaded.epics);
      },
      (reason) => setError(message(reason, "The epics could not be loaded."))
    );
  }, [token, application]);
  useEffect(refreshEpics, [refreshEpics]);

  const refreshDrafts = useCallback(() => void loadEpicDrafts(token).then((loaded) => setDrafts(loaded.drafts), () => undefined), [token]);
  useEffect(refreshDrafts, [refreshDrafts]);

  // The agent takes a few minutes to read a document, so the draft is checked until it is ready.
  useEffect(() => {
    if (draft?.status !== "planning") return;
    const timer = window.setInterval(() => {
      loadEpicDraft(token, draft.id).then(
        (next) => {
          if (next.status !== "planning") {
            setDraft(next);
            setPicked(new Set((next.plan?.stories ?? []).filter((story) => !next.created[story.ref]).map((story) => story.ref)));
            if (next.plan && !newName) setNewName(next.plan.epic.summary);
            refreshDrafts();
          }
        },
        () => undefined
      );
    }, 3000);
    return () => window.clearInterval(timer);
  }, [draft?.id, draft?.status, token, newName, refreshDrafts]);

  function upload(chosen: File | undefined) {
    if (!chosen) return;
    setError("");
    setProgress(0);
    uploadAttachment(token, chosen, setProgress).done.then(
      (uploaded) => {
        setFile(uploaded);
        setProgress(null);
      },
      (reason) => {
        setProgress(null);
        setError(message(reason, "The upload failed."));
      }
    );
  }

  async function plan(acknowledgeSecrets = false) {
    setError("");
    setResult(null);
    setBusy(true);
    try {
      const started = await planEpic(token, { app: application, ...(file ? { attachmentId: file.id, name: file.name } : { text }), guidance, ...(mode === "existing" && epicKey ? { epicKey } : {}), acknowledgeSecrets });
      setDraft(await loadEpicDraft(token, started.id));
      refreshDrafts();
    } catch (reason) {
      if (reason instanceof ApiError && (reason.payload.needsConfirmation || reason.payload.blocked)) setSecretsStop({ error: reason, retry: () => void plan(true) });
      else setError(message(reason, "The plan could not be started."));
    } finally {
      setBusy(false);
    }
  }

  async function open(id: string) {
    setError("");
    setResult(null);
    try {
      const loaded = await loadEpicDraft(token, id);
      setDraft(loaded);
      setPicked(new Set((loaded.plan?.stories ?? []).filter((story) => !loaded.created[story.ref]).map((story) => story.ref)));
      if (loaded.plan) setNewName(loaded.plan.epic.summary);
      if (loaded.epic) {
        setMode("existing");
        setEpicKey(loaded.epic.key);
      }
    } catch (reason) {
      setError(message(reason, "That draft could not be opened."));
    }
  }

  async function publish() {
    if (!draft) return;
    setError("");
    setBusy(true);
    try {
      const made = await publishEpic(token, {
        id: draft.id,
        refs: [...picked],
        ...(draft.epic ? {} : mode === "existing" ? { epicKey } : { newEpic: { summary: newName, description: draft.plan?.epic.description } }),
      });
      setResult(made);
      setDraft(await loadEpicDraft(token, draft.id));
      setPicked(new Set());
      setWatch(made.epic.key);
      refreshEpics();
      refreshDrafts();
    } catch (reason) {
      setError(message(reason, "Publishing failed."));
    } finally {
      setBusy(false);
    }
  }

  async function makeEpicOnly() {
    setError("");
    try {
      const made = await createEpic(token, { app: application, summary: newName });
      setMode("existing");
      setEpicKey(made.key);
      refreshEpics();
    } catch (reason) {
      setError(message(reason, "The epic could not be created."));
    }
  }

  async function track(key: string) {
    setError("");
    setChildren(null);
    try {
      const loaded = await loadEpicChildren(token, application, key);
      setChildren({ key: loaded.key, url: loaded.url, items: loaded.children });
    } catch (reason) {
      setError(message(reason, "That epic could not be read."));
    }
  }
  useEffect(() => {
    if (watch) void track(watch);
    // Only when the person picks an epic to follow.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watch]);

  const stories = draft?.plan?.stories ?? [];
  const ready = draft?.status === "ready" || draft?.status === "published";
  const canPlan = Boolean(application) && (Boolean(file) || text.trim().length > 20) && progress === null && !busy;
  const canPublish = ready && picked.size > 0 && !busy && (draft?.epic || (mode === "existing" ? Boolean(epicKey) : newName.trim().length > 0));
  const unmade = stories.filter((story) => !draft?.created[story.ref]).length;

  return (
    <div className="space-y-6">
      <SecretsDialog error={secretsStop?.error ?? null} onCancel={() => setSecretsStop(null)} onSendAnyway={() => { const retry = secretsStop?.retry; setSecretsStop(null); retry?.(); }} />
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Epics and stories from a document</h1>
        <p className="mt-1 text-sm text-muted">Give the agent a requirement: a page, a document, a deck, a spreadsheet or plain text. It reads it and drafts the stories, section by section, and says what the product cannot show yet. You look at the draft, then it creates the epic and the stories in {info?.projectKey ?? "the tracker"}. Every story, bug and test the agent makes for them stays under that epic, so you can follow the work and remove it all together.</p>
      </div>

      {error ? <p role="alert" className="text-sm text-red-700 dark:text-red-400">{error}</p> : null}

      <section className="card space-y-4 p-4">
        <h2 className="section-title">1 · Where the stories go</h2>
        {catalog.applications.length > 1 ? (
          <select className="input w-auto" value={application} onChange={(event) => { setApplication(event.target.value); setEpicKey(""); }} aria-label="Application">
            {catalog.applications.map((app) => <option key={app.id} value={app.id}>{app.name}</option>)}
          </select>
        ) : null}
        <div className="flex flex-wrap gap-4 text-sm">
          <label className="flex items-center gap-2"><input type="radio" name="epic-mode" checked={mode === "new"} onChange={() => setMode("new")} />A new epic</label>
          <label className="flex items-center gap-2"><input type="radio" name="epic-mode" checked={mode === "existing"} onChange={() => setMode("existing")} />An epic that exists</label>
        </div>
        {mode === "new" ? (
          <div className="flex flex-wrap gap-2">
            <input className="input min-w-0 flex-1" value={newName} onChange={(event) => setNewName(event.target.value)} placeholder="Name of the epic, for example Checkout redesign" aria-label="New epic name" />
            <button type="button" className="btn btn-secondary" disabled={!newName.trim()} onClick={() => void makeEpicOnly()}>Create it now</button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <select className="input min-w-0 flex-1" value={epicKey} onChange={(event) => setEpicKey(event.target.value)} aria-label="Epic">
              <option value="">Choose an epic</option>
              {epics.map((epic) => <option key={epic.key} value={epic.key}>{epic.key} · {epic.summary}</option>)}
            </select>
            <button type="button" className="btn btn-ghost" onClick={refreshEpics}>Refresh</button>
          </div>
        )}
        {info?.supported === false ? <p className="text-xs text-amber-700 dark:text-amber-400">This tracker cannot list epics. Type the epic key into the draft instead.</p> : null}
        {info ? <p className="text-xs text-faint">{info.labels.length ? `Everything made here is labelled ${info.labels.join(", ")}.` : "No labels are added by policy."}{info.targetBranch ? ` Stories name the branch ${info.targetBranch}.` : ""} Up to {info.maxStories} stories from one document.</p> : null}
      </section>

      <section className="card space-y-3 p-4">
        <h2 className="section-title">2 · The requirement</h2>
        <div className="flex flex-wrap items-center gap-2">
          <input ref={fileInput} type="file" className="hidden" onChange={(event) => upload(event.target.files?.[0])} accept=".html,.htm,.md,.txt,.docx,.pdf,.pptx,.xlsx,.csv,.json" aria-label="Requirement document" />
          <button type="button" className="btn btn-secondary" onClick={() => fileInput.current?.click()} disabled={progress !== null}>{file ? "Choose another file" : "Upload a document"}</button>
          {progress !== null ? <span className="flex items-center gap-2 text-sm text-muted"><Spinner size={14} />{Math.round(progress * 100)}%</span> : null}
          {file ? <span className="text-sm">{file.name} <button type="button" className="text-xs text-faint hover:text-ink" onClick={() => setFile(null)}>remove</button></span> : <span className="text-xs text-faint">HTML, Word, PDF, PowerPoint, Excel, Markdown or text</span>}
        </div>
        {!file ? (
          <div className="flex items-start gap-2">
            <textarea className="input" rows={4} value={text} onChange={(event) => setText(event.target.value)} placeholder="Or paste the requirement here" aria-label="Requirement text" />
            <MicButton label="Dictate the requirement" onText={(spoken) => setText((current) => joinText(current, spoken))} />
          </div>
        ) : null}
        <div className="flex items-start gap-2">
          <textarea className="input" rows={2} value={guidance} onChange={(event) => setGuidance(event.target.value)} placeholder="Optional: what to focus on, what to leave out, how small the stories should be" aria-label="Guidance" />
          <MicButton label="Dictate guidance" onText={(spoken) => setGuidance((current) => joinText(current, spoken))} />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="btn btn-primary" disabled={!canPlan} onClick={() => void plan()}>{busy && !draft ? "Starting…" : "Plan the stories"}</button>
          <p className="text-xs text-faint">One agent session reads the document, usually a few minutes. It uses your model subscription or API credit. Nothing is created in {info?.projectKey ?? "the tracker"} yet.</p>
        </div>
      </section>

      {draft ? (
        <section className="space-y-3">
          <h2 className="section-title">3 · The draft</h2>
          {draft.status === "planning" ? <p className="card flex items-center gap-2 p-4 text-sm text-muted"><Spinner size={16} />The agent is reading {draft.source.name}. You can leave this page; the draft is saved and listed below.</p> : null}
          {draft.status === "failed" ? <p role="alert" className="card border-red-300 p-4 text-sm text-red-700 dark:border-red-900 dark:text-red-400">{draft.error || "The plan failed."} <button type="button" className="underline" onClick={() => void plan()}>Plan again</button></p> : null}
          {draft.plan?.notes.length ? (
            <div className="card border-amber-300 p-4 text-sm dark:border-amber-800">
              <p className="font-medium">About the document</p>
              <ul className="mt-1 list-disc space-y-0.5 ps-5 text-muted">{draft.plan.notes.map((note) => <li key={note}>{note}</li>)}</ul>
            </div>
          ) : null}
          {draft.epic ? <p className="text-sm">Epic: <a className="font-mono underline" href={draft.epicUrl} target="_blank" rel="noreferrer">{draft.epic.key}</a>{draft.epic.created ? " (created from this draft)" : ""}</p> : null}
          {ready ? (
            <>
              <ul className="space-y-3">
                {stories.map((story) => <StoryCard key={story.ref} story={story} made={draft.created[story.ref]} url={draft.urls?.[draft.created[story.ref]]} checked={picked.has(story.ref)} onToggle={() => setPicked((current) => { const next = new Set(current); if (next.has(story.ref)) next.delete(story.ref); else next.add(story.ref); return next; })} />)}
              </ul>
              <div className="flex flex-wrap items-center gap-3">
                <button type="button" className="btn btn-primary" disabled={!canPublish} onClick={() => void publish()}>{busy ? "Creating…" : `Create ${draft.epic ? "" : mode === "new" ? "the epic and " : ""}${picked.size} stor${picked.size === 1 ? "y" : "ies"} in ${info?.projectKey ?? "the tracker"}`}</button>
                {mode === "existing" && !epicKey && !draft.epic ? <span className="text-xs text-amber-700 dark:text-amber-400">Choose the epic in step 1.</span> : null}
                {draft.status === "published" ? <span className="text-xs text-emerald-700 dark:text-emerald-400">All {stories.length} are created.</span> : unmade ? <span className="text-xs text-faint">{unmade} not created yet. A story already created is never made twice.</span> : null}
              </div>
            </>
          ) : null}
          {result ? (
            <div className="card space-y-1 p-4 text-sm">
              <p className="font-medium">Created in <a className="underline" href={result.epicUrl} target="_blank" rel="noreferrer">{result.epic.key}</a></p>
              <ul className="space-y-0.5">{result.created.map((item) => <li key={item.key}><a className="font-mono underline" href={item.url} target="_blank" rel="noreferrer">{item.key}</a> {item.summary}</li>)}</ul>
              {result.failed.map((item) => <p key={item.ref} role="alert" className="text-red-700 dark:text-red-400">Not created: {item.summary}. {item.error} Press Create again to retry only what is missing.</p>)}
              {result.linkProblems.map((item) => <p key={item} className="text-amber-700 dark:text-amber-400">Link not made: {item}</p>)}
            </div>
          ) : null}
        </section>
      ) : null}

      <section className="space-y-3">
        <h2 className="section-title">Follow an epic</h2>
        <div className="flex flex-wrap items-center gap-2">
          <select className="input min-w-0 flex-1 sm:flex-none sm:w-96" value={watch} onChange={(event) => setWatch(event.target.value)} aria-label="Epic to follow">
            <option value="">Choose an epic</option>
            {epics.map((epic) => <option key={epic.key} value={epic.key}>{epic.key} · {epic.summary}</option>)}
          </select>
          {watch ? <button type="button" className="btn btn-ghost" onClick={() => void track(watch)}>Refresh</button> : null}
        </div>
        {children ? (
          <div className="card p-4 text-sm">
            <p className="font-medium"><a className="underline" href={children.url} target="_blank" rel="noreferrer">{children.key}</a> · {children.items.length} issue{children.items.length === 1 ? "" : "s"} under it</p>
            <ul className="mt-2 space-y-1">
              {children.items.map((item) => (
                <li key={item.key} className={cx("flex flex-wrap items-baseline gap-2", item.parentKey !== children.key && "ps-6")}>
                  <a className="font-mono underline" href={item.url} target="_blank" rel="noreferrer">{item.key}</a>
                  <span className="rounded-md bg-subtle px-1.5 py-0.5 text-[11px] ring-1 ring-line">{item.type}</span>
                  <span className="text-[11px] text-faint">{item.status}</span>
                  <span className="min-w-0 flex-1 truncate text-muted">{item.summary}</span>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-faint">When a pilot is over, this is everything to remove with the epic. Delete it in Jira: choose the epic, then Delete, and tick "delete the issues in it". The agent does not delete anything in Jira.</p>
          </div>
        ) : null}
      </section>

      {drafts.length ? (
        <section className="space-y-2">
          <h2 className="section-title">Earlier drafts</h2>
          <ul className="space-y-1.5">
            {drafts.slice(0, 8).map((item) => (
              <li key={item.id}>
                <button type="button" className="flex w-full flex-wrap items-baseline gap-2 rounded-lg px-2 py-1.5 text-start text-sm hover:bg-subtle" onClick={() => void open(item.id)}>
                  <span className="font-medium">{item.source}</span>
                  <span className="text-xs text-faint">{item.status === "ready" ? `${item.stories} stories, ${item.created} created` : item.status === "published" ? `${item.stories} stories, all created` : item.status}</span>
                  {item.epicKey ? <span className="font-mono text-xs text-faint">{item.epicKey}</span> : null}
                  <span className="ms-auto text-xs text-faint">{whenText(item.createdAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function StoryCard({ story, checked, onToggle, made, url }: { story: PlannedStory; checked: boolean; onToggle: () => void; made?: string; url?: string }) {
  const [open, setOpen] = useState(false);
  const score = story.readiness;
  return (
    <li className={cx("card px-4 py-3", made && "opacity-70")}>
      <div className="flex flex-wrap items-start gap-3">
        <input type="checkbox" className="mt-1" checked={checked} disabled={Boolean(made)} onChange={onToggle} aria-label={`Create ${story.summary}`} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs text-faint">{story.ref}</span>
            <span className="text-sm font-semibold">{story.summary}</span>
            {made ? <a className="font-mono text-xs underline" href={url} target="_blank" rel="noreferrer">{made}</a> : null}
          </div>
          <p className="mt-0.5 text-xs text-faint">From: {story.section}{story.dependsOn.length ? ` · after ${story.dependsOn.join(", ")}` : ""}{score ? ` · ${score.ready ? "ready to build" : "would be held by the readiness check"} (${score.score}/100)` : ""}</p>
          {story.flags.length ? (
            <ul className="mt-2 space-y-1">
              {story.flags.map((flag, index) => (
                <li key={index} className="flex items-start gap-2 text-[13px]">
                  <span className={cx("mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1", flagStyle[flag.kind].style)}>{flagStyle[flag.kind].label}</span>
                  <span>{flag.text}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {score && !score.ready && score.questions.length ? <p className="mt-2 text-[13px] text-amber-800 dark:text-amber-300">The checklist would ask: {score.questions.slice(0, 2).join(" ")}</p> : null}
          <button type="button" className="mt-2 text-xs font-medium text-faint hover:text-ink" onClick={() => setOpen((value) => !value)}>{open ? "Hide the story" : "Read the story"}</button>
          {open ? <Markdown className="mt-2 rounded-xl bg-subtle p-3" text={story.description} /> : null}
        </div>
      </div>
    </li>
  );
}
