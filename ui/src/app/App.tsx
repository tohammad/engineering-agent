import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, Catalog, attachReference, fetchReferenceLink, keepInLibrary, loadReferences, RunBrief, SavedRun, ScheduledRun, WrittenStorySummary, clearApplication, clearToken, createLogBug, createSequence, deleteAttachment, loadCatalog, loadLog, loadMe, signOut, Me, loadRunEvents, loadRuns, loadSchedules, loadStories, loadAdhocList, cancelWork, pauseRun, previewRun, readApplication, readToken, resumeRun, saveApplication, saveToken, scanForSecrets, searchFiles, startRun, uploadAttachment } from "../api";
import type { ContextServices } from "../features/runs/form/context-types";
import { ApplicationGate, ConnectScreen } from "./ConnectScreen";
import { CostFlash } from "../features/costs/CostNotice";
import { PreferencesDialog } from "../features/preferences/PreferencesDialog";
import { usePreferences } from "../shared/preferences";
import { Settings } from "../features/settings/Settings";
import { RunTests } from "../features/qa/RunTests";
import { RefineStory } from "../features/refine/RefineStory";
import { Adhoc } from "../features/adhoc/Adhoc";
import { DataGuide } from "../features/data/DataGuide";
import { Privacy } from "../features/privacy/Privacy";
import { UiAudit } from "../features/uiaudit/UiAudit";
import { UiVerify } from "../features/uiverify/UiVerify";
import { DesignSystem } from "../features/design/DesignSystem";
import { Roadmap } from "../features/roadmap/Roadmap";
import { About } from "../features/about/About";
import { Policies } from "../features/policies/Policies";
import { Labels } from "../features/labels/Labels";
import { Services } from "../features/services/Services";
import { Commands } from "../features/commands/Commands";
import { Deploy } from "../features/deploy/Deploy";
import { Timesheet } from "../features/timesheet/Timesheet";
import { Traces } from "../features/traces/Traces";
import { Kafka } from "../features/kafka/Kafka";
import { Receipts } from "../features/receipts/Receipts";
import { TestKits } from "../features/testkits/TestKits";
import { Usage, UsageBanner, UsageDialog, UsageNotice, useUsageStatus } from "../features/usage/Usage";
import { SecretsDialog, SecurityBanner } from "../features/security/SecurityNotice";
import { Guide } from "../features/guide/Guide";
import { ScreenHelp } from "../features/guide/screens";
import { TestData } from "../features/testdata/TestData";
import { CostNote, runCostNotes, runSecurityNotes } from "../features/costs/costs";
import type { BranchChoice } from "../shared/ui/BranchFields";
import type { OnLogBug } from "../features/logs/BugActions";
import { Investigate } from "../features/logs/Investigate";
import { Epics } from "../features/epics/Epics";
import { VoiceLayer } from "../features/voice/VoiceLayer";
import { VoiceProvider } from "../features/voice/VoiceProvider";
import { PrReview } from "../features/review/PrReview";
import { Home, Mode } from "../features/home/Home";
import { MenuIcon, Spinner } from "../shared/ui/Icons";
import { Pending, RunDetail, RunsPanel } from "../features/runs/RunsPanel";
import { WorkBoard } from "../features/runs/WorkBoard";
import { QueueScene } from "../features/runs/QueueScene";
import { TaskRow, taskRows, useClock, useWork } from "../shared/work";
import { Schedules } from "../features/schedule/Schedules";
import { Sidebar, View } from "./Sidebar";
import { RunForm } from "../features/runs/form/RunForm";
import { Draft, draftBody, emptyDelivery, emptyDraft } from "../features/runs/form/draft";
import { RunView, accountForStory, applicationFor, cx, describeRun, invalidKeys, issueUrl, keyRegExp, parseKeys, runIdFor } from "../shared/lib";
import { Started, capitalize, hashForView, readStarted, startedKey, taskFromHash, viewFromHash } from "./routing";

export function App() {
  const [token, setToken] = useState(readToken);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [needsToken, setNeedsToken] = useState(false);
  const [me, setMe] = useState<Me | null>(null);
  const [identityReady, setIdentityReady] = useState(false);
  const [applicationId, setApplicationId] = useState(readApplication);
  const [choosingApp, setChoosingApp] = useState(false);
  const [choiceError, setChoiceError] = useState("");
  const [connectError, setConnectError] = useState("");

  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [command, setCommand] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState("");
  const [approving, setApproving] = useState<{ key: string; gate: string; brief?: RunBrief | null } | null>(null);

  const [runs, setRuns] = useState<SavedRun[]>([]);
  const [writtenStories, setWrittenStories] = useState<WrittenStorySummary[]>([]);
  const [active, setActive] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [started, setStarted] = useState<Started[]>(readStarted);
  const [selected, setSelected] = useState(() => taskFromHash(window.location.hash));
  /** The assistant, and what it filled in for the pages that take a seed. Each seed has a counter, so the same words can be sent twice. */
  const [assistant, setAssistant] = useState({ open: false, listen: false });
  const [homeSeed, setHomeSeed] = useState<{ mode: Mode; text: string; nonce: number } | null>(null);
  const [reviewSeed, setReviewSeed] = useState<{ ref: string; nonce: number } | null>(null);
  const [log, setLog] = useState("");
  const [view, setView] = useState<View>(() => viewFromHash(window.location.hash));
  const [homeMode, setHomeMode] = useState<Mode>("story");
  const [logsSeed, setLogsSeed] = useState("");
  const [drawer, setDrawer] = useState(false);
  // On a wide screen the menu can shrink to its icons, to give the page more room. The choice is kept on this device.
  const [navCollapsed, setNavCollapsed] = useState(() => { try { return localStorage.getItem("engineering-agent-nav-collapsed") === "1"; } catch { return false; } });
  const toggleNav = useCallback(() => setNavCollapsed((value) => { const next = !value; try { localStorage.setItem("engineering-agent-nav-collapsed", next ? "1" : "0"); } catch { /* only a convenience */ } return next; }), []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "b") { event.preventDefault(); toggleNav(); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleNav]);
  const [flash, setFlash] = useState<{ costs: CostNote[]; security: CostNote[] }>({ costs: [], security: [] });
  /** A run stopped because its input looks like it holds a secret, and what the person chooses next. */
  const [secretsStop, setSecretsStop] = useState<{ error: ApiError; retry: () => void } | null>(null);
  const [usageStop, setUsageStop] = useState<{ error: ApiError; retry: () => void } | null>(null);
  const usage = useUsageStatus(token, true);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [scheduled, setScheduled] = useState<ScheduledRun[]>([]);
  // Ad hoc changes that need a person (waiting for approval) or are still going (being made, or being deployed).
  const [adhocWaiting, setAdhocWaiting] = useState({ waiting: 0, busy: 0 });
  // Moving to a screen adds a history entry, so the browser's Back and Forward buttons walk the same path the person took. The address names the
  // screen (and, for a task, the task), so it also works after a reload or from a pasted link.
  function showView(next: View, selectedId?: string) {
    setView(next);
    const hash = hashForView(next, next === "task" ? selectedId ?? selected : "");
    const here = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    const nextUrl = `${window.location.pathname}${window.location.search}${hash}`;
    if (here !== nextUrl) window.history.pushState({ view: next }, "", nextUrl);
  }
  function openScreenGuide(section: string) {
    try {
      sessionStorage.setItem("guide-tab", "screens");
      sessionStorage.setItem("guide-section", section);
    } catch {
      // The guide opens on its first tab.
    }
    showView("guide");
  }
  function openTask(id: string) {
    setSelected(id);
    showView("task", id);
  }
  const autoSelected = useRef(false);

  useEffect(() => {
    loadCatalog(token)
      .then((next) => {
        setCatalog(next);
        document.title = next.product.name;
        setNeedsToken(false);
        setConnectError("");
        const stored = readApplication();
        const known = next.applications.some((item) => item.id === stored) ? stored : "";
        const only = next.applications.length === 1 ? next.applications[0].id : "";
        const chosen = known || only;
        if (chosen) saveApplication(chosen);
        setApplicationId(chosen);
        setDraft((current) => ({
          ...current,
          account: current.account || next.defaultAccountId,
          applicationId: current.applicationId || chosen,
        }));
      })
      .catch((reason: Error) => {
        setCatalog(null);
        setNeedsToken(true);
        setConnectError(token ? reason.message : "");
      });
  }, [token]);

  const { setInstallationBrand } = usePreferences();
  useEffect(() => setInstallationBrand(catalog?.theme?.brand), [catalog?.theme?.brand, setInstallationBrand]);
  useEffect(() => {
    if (!catalog) return;
    let live = true;
    setIdentityReady(false);
    void loadMe(token).then(
      (person) => { if (live) { setMe(person); setIdentityReady(true); } },
      () => { if (live) { setMe(null); setIdentityReady(true); } }
    );
    return () => { live = false; };
  }, [token, catalog]);

  // A sign-in that already names an application wins over whatever this browser last used.
  useEffect(() => {
    if (!catalog || !me?.applicationId) return;
    if (!catalog.applications.some((item) => item.id === me.applicationId)) return;
    if (me.applicationId === applicationId) return;
    saveApplication(me.applicationId);
    setApplicationId(me.applicationId);
    setDraft((current) => (current.applicationId === me.applicationId ? current : { ...current, applicationId: me.applicationId! }));
  }, [catalog, me?.applicationId, applicationId]);

  useEffect(() => {
    if (!catalog) return;
    const refresh = () =>
      loadRuns(token)
        .then((payload) => {
          setRuns(payload.runs);
          setActive(payload.active);
          setLoaded(true);
        })
        .catch((reason: Error) => setFormError(reason.message));
    refresh();
    const timer = window.setInterval(refresh, 3000);
    return () => window.clearInterval(timer);
  }, [token, catalog]);

  useEffect(() => {
    if (!catalog) return;
    loadStories(token)
      .then((payload) => setWrittenStories(payload.stories))
      .catch(() => undefined);
  }, [token, catalog, runs]);

  // Back, Forward, a typed address or a link to a screen (such as #privacy, from a story comment) shows the screen the address names.
  useEffect(() => {
    const open = () => {
      setView(viewFromHash(window.location.hash));
      const task = taskFromHash(window.location.hash);
      if (task) setSelected(task);
    };
    window.addEventListener("popstate", open);
    window.addEventListener("hashchange", open);
    return () => {
      window.removeEventListener("popstate", open);
      window.removeEventListener("hashchange", open);
    };
  }, []);

  const refreshScheduled = useCallback(() => {
    loadSchedules(token)
      .then((payload) => setScheduled(payload.schedules.filter((item) => item.status === "scheduled")))
      .catch(() => undefined);
  }, [token]);

  useEffect(() => {
    if (!catalog) return;
    const read = () =>
      loadAdhocList(token)
        .then((payload) => setAdhocWaiting({ waiting: payload.items.filter((item) => item.status === "ready").length, busy: payload.items.filter((item) => item.status === "running" || item.deployment?.state === "running").length }))
        .catch(() => undefined);
    read();
    const timer = window.setInterval(read, 20_000);
    return () => window.clearInterval(timer);
  }, [token, catalog]);

  useEffect(() => {
    if (!catalog) return;
    refreshScheduled();
    const timer = window.setInterval(refreshScheduled, 20_000);
    return () => window.clearInterval(timer);
  }, [catalog, refreshScheduled]);

  const startedIds = started.map((item) => item.id);
  const logId = selected ? runIdFor(selected, active, startedIds) : "";

  useEffect(() => {
    if (!catalog || !logId) {
      setLog("");
      return;
    }
    const refresh = () =>
      loadLog(token, logId)
        .then((payload) => setLog(payload.log))
        .catch(() => undefined);
    refresh();
    const timer = window.setInterval(refresh, active.includes(logId) ? 1500 : 6000);
    return () => window.clearInterval(timer);
  }, [token, catalog, logId, active]);

  const keyPattern = useMemo(() => keyRegExp(catalog), [catalog]);

  // Upload progress changes the draft many times a second; the preview only depends on what is sent.
  const previewBody = useMemo(() => JSON.stringify(draftBody(draft)), [draft]);

  // What a run from the current settings may cost. Shown where it is started, and flashed when it starts.
  const costNotes = useMemo(
    () => (catalog ? runCostNotes(catalog, { accountId: draft.account, reviewLevel: draft.delivery.review, reviewAccount: draft.delivery.reviewAccount, deployEnv: draft.delivery.deployEnv }) : []),
    [catalog, draft.account, draft.delivery.review, draft.delivery.reviewAccount, draft.delivery.deployEnv]
  );
  const securityNotes = useMemo(
    () =>
      catalog
        ? runSecurityNotes(catalog, {
            hasNotes: draft.notes.trim().length > 0,
            attachments: draft.attachments.filter((item) => item.status === "ready").length,
            cloud: draft.runtime === "cloud" || catalog.applications.some((item) => item.id === draft.applicationId && item.execution === "cloud"),
            deployEnv: draft.delivery.deployEnv,
          })
        : [],
    [catalog, draft.notes, draft.attachments, draft.runtime, draft.applicationId, draft.delivery.deployEnv]
  );

  useEffect(() => {
    const writing = draft.intent === "write";
    const ready = writing
      ? Boolean(draft.applicationId && draft.requirement.trim())
      : Boolean(draft.fromStory) || Boolean(draft.stories.trim());
    if (!catalog || !ready || invalidKeys(writing || draft.fromStory ? "" : draft.stories, keyPattern).length || invalidKeys(draft.context, keyPattern).length) {
      setCommand("");
      return;
    }
    const timer = window.setTimeout(() => {
      previewRun(token, JSON.parse(previewBody))
        .then((payload) => {
          setCommand(payload.command);
          setFormError("");
        })
        .catch((reason: Error) => {
          setCommand("");
          setFormError(reason.message);
        });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [token, catalog, previewBody, keyPattern]);

  useEffect(() => {
    try {
      sessionStorage.setItem(startedKey, JSON.stringify(started.slice(0, 20)));
    } catch {
      // Not remembered across reloads.
    }
  }, [started]);

  // Account switch: Claude cannot run in Cursor's cloud.
  useEffect(() => {
    const account = catalog?.accounts.find((item) => item.id === draft.account);
    if (account?.engine === "claude" && draft.runtime === "cloud") setDraft((current) => ({ ...current, runtime: "auto" }));
  }, [catalog, draft.account, draft.runtime]);

  const views = useMemo<RunView[]>(
    () => (catalog ? runs.map((run) => describeRun(run, catalog, active, startedIds)) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [catalog, runs, active, started]
  );

  // Everything the agent is doing: runs and the rest, with a colour, progress and a time estimate each, read live from the queue.
  const { work, refresh: refreshWork } = useWork(token, Boolean(catalog));
  const busyNow = Boolean(work && (work.queue.running.length || work.queue.queued.length));
  const clock = useClock(busyNow);
  const rows = useMemo<TaskRow[]>(() => taskRows(views, work, clock, scheduled), [views, work, clock, scheduled]);
  const [timesheetJob, setTimesheetJob] = useState("");
  function openRow(row: TaskRow) {
    if ("run" in row.open) openTask(row.open.run);
    else {
      if (row.open.view === "timesheet" && row.open.ref) setTimesheetJob(row.open.ref);
      showView(row.open.view as View);
    }
  }
  async function removeQueued(row: TaskRow) {
    await cancelWork(token, row.id).catch(() => undefined);
    void refreshWork();
  }

  // Runs this tab started that have no saved state: still loading, a plan preview, or ended early.
  const pending = useMemo<Pending[]>(
    () =>
      started
        .filter((item) => !runs.some((run) => run.storyKey === item.id || item.id.split("+").includes(run.storyKey)))
        .map((item) => ({ id: item.id, kind: active.includes(item.id) ? "starting" : item.planOnly ? "plan" : "ended" })),
    [started, active, runs]
  );

  // Open the first running run once, so progress is visible straight away.
  useEffect(() => {
    if (autoSelected.current || !loaded) return;
    autoSelected.current = true;
    const first = views.find((view) => view.status === "running") ?? views.find((view) => view.status === "awaiting");
    if (first && !selected) setSelected(first.run.storyKey);
  }, [loaded, views, selected]);

  const update = useCallback(<K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
  }, []);

  const patch = useCallback((change: (current: Draft) => Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...change(current) }));
  }, []);

  const loadEvents = useCallback((key: string, after: number) => loadRunEvents(token, key, after), [token]);

  // Full-width run view on large screens; remembered per browser.
  const [expanded, setExpanded] = useState(() => {
    try {
      return localStorage.getItem("engineering-agent-expanded") === "1";
    } catch {
      return false;
    }
  });
  const toggleExpanded = useCallback(() => {
    setExpanded((value) => {
      try {
        localStorage.setItem("engineering-agent-expanded", value ? "0" : "1");
      } catch {
        // Not remembered.
      }
      return !value;
    });
  }, []);

  const services = useMemo<ContextServices>(
    () => ({
      search: (application, query, signal) => searchFiles(token, application, query, signal),
      upload: (file, onProgress) => uploadAttachment(token, file, onProgress),
      remove: (id) => deleteAttachment(token, id),
      scan: (text, application) => scanForSecrets(token, text, application),
      references: {
        list: (application) => loadReferences(token, application),
        attach: (application, name) => attachReference(token, application, name),
        fetchLink: (url) => fetchReferenceLink(token, url),
        keep: (application, attachmentId, title) => keepInLibrary(token, { app: application, attachmentId, title }),
      },
    }),
    [token]
  );

  if (!catalog && !needsToken) {
    return (
      <div className="flex min-h-dvh items-center justify-center gap-2 text-sm text-muted" role="status">
        <Spinner size={16} /> Connecting to the agent server…
      </div>
    );
  }

  if (!catalog) {
    return (
      <ConnectScreen
        error={connectError}
        onConnect={(value, chosen) => {
          if (chosen) saveApplication(chosen);
          saveToken(value);
          setToken(value);
          setApplicationId(chosen);
          setConnectError("");
        }}
      />
    );
  }

  /** The Home box: start these stories now with the settings the full form holds (review, deploy, account), never a write or a resume. */
  async function startStories(keys: string[], only = "full", branches?: BranchChoice, acknowledgeSecrets = false, acknowledgeUsage = false) {
    const account = catalog ? accountForStory(catalog, keys[0], draft.account) : draft.account;
    const quick = { ...draft, account, only, intent: "implement" as const, fromStory: "", stories: keys.join(","), context: "", approve: false, planOnly: false, fresh: false, steps: only === draft.only ? draft.steps : {}, ...branches };
    let result;
    try {
      result = await startRun(token, { ...draftBody(quick), stories: keys.join(","), context: "", acknowledgeSecrets, acknowledgeUsage });
    } catch (reason) {
      if (reason instanceof ApiError && reason.payload.usage) setUsageStop({ error: reason, retry: () => void startStories(keys, only, branches, acknowledgeSecrets, true).then(() => setFlash({ costs: costNotes, security: securityNotes })) });
      else if (reason instanceof ApiError && (reason.payload.needsConfirmation || reason.payload.blocked)) setSecretsStop({ error: reason, retry: () => void startStories(keys, only, branches, true).then(() => setFlash({ costs: costNotes, security: securityNotes })) });
      throw reason;
    }
    const ids = result.ids?.length ? result.ids : [result.id];
    setStarted((current) => [...ids.map((id) => ({ id, planOnly: false })), ...current.filter((item) => !ids.includes(item.id))]);
    setLog(`${result.command}\n`);
    openTask(ids[0]);
  }

  /** Starts a bug run with its own settings, so a merge or deploy left in the full form is never carried into it. */
  async function startBug(fields: Partial<Draft>, acknowledgeSecrets = false, acknowledgeUsage = false) {
    let result;
    try {
      result = await startRun(token, { ...draftBody({ ...emptyDraft, account: draft.account, ...fields }), acknowledgeSecrets, acknowledgeUsage });
    } catch (reason) {
      if (reason instanceof ApiError && reason.payload.usage) setUsageStop({ error: reason, retry: () => void startBug(fields, acknowledgeSecrets, true).catch(() => undefined) });
      else if (reason instanceof ApiError && (reason.payload.needsConfirmation || reason.payload.blocked)) setSecretsStop({ error: reason, retry: () => void startBug(fields, true, acknowledgeUsage).catch(() => undefined) });
      throw reason;
    }
    const { id, command: line } = result;
    setStarted((current) => [{ id, planOnly: false }, ...current.filter((item) => item.id !== id)]);
    setLog(`${line}\n`);
    openTask(id);
  }

  const workOnLogError: OnLogBug = async (bug, publish, branches) => {
    const saved = await createLogBug(token, bug);
    await startBug({ applicationId: bug.application, fromStory: saved.id, only: saved.only, notes: saved.notes, publish, ...branches });
  };

  /** Continues an investigated bug into its fix. The run keeps the root cause it found, so that is not looked for again. */
  function fixBug({ run }: RunView, branches: BranchChoice) {
    const local = run.storyKey.startsWith("draft-");
    return startBug({ applicationId: run.applicationId, fromStory: local ? run.storyKey : "", stories: local ? "" : run.storyKey, only: "resolve-bug", ...branches });
  }

  async function submit(acknowledgeSecrets = false, acknowledgeUsage = false) {
    setBusy(true);
    setFormError("");
    try {
      const payload = {
        ...draftBody(draft),
        stories: draft.intent === "write" || draft.fromStory ? "" : parseKeys(draft.stories).join(","),
        context: parseKeys(draft.context).join(","),
        acknowledgeSecrets,
        acknowledgeUsage,
      };
      if (draft.order === "stack" && !draft.planOnly && draft.intent === "implement" && !draft.fromStory && draft.pr !== "one" && parseKeys(draft.stories).length > 1) {
        await createSequence(token, { ...payload, stack: true });
        setFlash({ costs: costNotes, security: securityNotes });
        setDraft((current) => ({ ...current, stories: "", context: "", notes: "", attachments: [], files: [] }));
        showView("schedule");
        return;
      }
      const result = await startRun(token, payload);
      setFlash({ costs: costNotes, security: securityNotes });
      const ids = result.ids?.length ? result.ids : [result.id];
      setStarted((current) => [...ids.map((id) => ({ id, planOnly: draft.planOnly })), ...current.filter((item) => !ids.includes(item.id))]);
      setLog(`${result.command}\n`);
      setApproving(null);
      // Attachments now belong to the run, so they are cleared from the form without deleting them on the server.
      draft.attachments.forEach((item) => item.preview && URL.revokeObjectURL(item.preview));
      setDraft((current) => ({
        ...current,
        stories: "",
        context: "",
        branch: "",
        approve: false,
        planOnly: false,
        fresh: false,
        notes: "",
        requirement: "",
        fromStory: "",
        publish: false,
        implementAfter: false,
        attachments: [],
        files: [],
      }));
      openTask(ids[0]);
    } catch (reason) {
      if (reason instanceof ApiError && reason.payload.usage) setUsageStop({ error: reason, retry: () => void submit(acknowledgeSecrets, true) });
      else if (reason instanceof ApiError && (reason.payload.needsConfirmation || reason.payload.blocked)) setSecretsStop({ error: reason, retry: () => void submit(true, acknowledgeUsage) });
      setFormError(reason instanceof Error ? reason.message : "The run did not start.");
    } finally {
      setBusy(false);
    }
  }

  function approve(view: RunView) {
    const { run } = view;
    const batch = run.storyKey.includes("+");
    const local = run.storyKey.startsWith("draft-");
    setDraft((current) => ({
      ...current,
      intent: "implement",
      fromStory: local ? run.storyKey : "",
      stories: local ? "" : run.storyKeys.join(", "),
      context: "",
      only: run.mode || "full",
      pr: batch ? "one" : "separate",
      branch: batch ? run.branch : "",
      base: run.base,
      // Approving re-runs the same command, so it must carry the same review, merge, and deploy choices.
      delivery: run.delivery
        ? { ...emptyDelivery, ...run.delivery, reviewAccount: run.delivery.reviewAccount ?? "", mergeStrategy: run.delivery.mergeStrategy ?? "", deployEnv: run.delivery.deployEnv ?? "" }
        : emptyDelivery,
      approve: true,
      planOnly: false,
      fresh: false,
    }));
    setApproving({ key: run.storyKeys.join(", "), gate: catalog!.phaseLabels[run.pendingGate] ?? "an approval gate", brief: run.brief });
    showView("form");
  }

  async function controlRun(view: RunView, action: "pause" | "resume") {
    setFormError("");
    try {
      if (action === "pause") {
        await pauseRun(token, view.id);
        setLog(`Pause requested for ${view.run.storyKeys.join(", ")}. The current stage finishes, then the run stops.\n`);
      } else {
        const result = await resumeRun(token, view.id);
        setStarted((current) => [{ id: result.id, planOnly: false }, ...current.filter((item) => item.id !== result.id)]);
        setLog(`${result.command}\n`);
      }
      openTask(view.id);
    } catch (reason) {
      setLog(`${reason instanceof Error ? reason.message : "The run could not be changed."}\n`);
    }
  }

  const applications = catalog.applications;
  const sessionApp = me?.applicationId && applications.some((item) => item.id === me.applicationId) ? me.applicationId : "";
  const storedApp = applicationId && applications.some((item) => item.id === applicationId) ? applicationId : "";
  const onlyApp = applications.length === 1 ? applications[0].id : "";
  const workingApp = sessionApp || storedApp || onlyApp;
  const workingName = applications.find((item) => item.id === workingApp)?.name ?? "";
  async function chooseApplication(id: string) {
    const previous = readApplication();
    setChoosingApp(true);
    setChoiceError("");
    saveApplication(id);
    try {
      if (me?.via === "sso") {
        const response = await fetch("/auth/application", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ applicationId: id }) });
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        if (!response.ok) throw new Error(payload.error || "That application could not be saved on your sign-in.");
      }
      setApplicationId(id);
      setDraft((current) => ({ ...current, applicationId: id }));
      setMe((current) => (current ? { ...current, applicationId: id } : current));
    } catch (reason) {
      saveApplication(previous);
      setChoiceError(reason instanceof Error ? reason.message : "That application could not be chosen.");
    } finally {
      setChoosingApp(false);
    }
  }
  if (applications.length > 1 && !workingApp) {
    if (!identityReady) {
      return (
        <div className="flex min-h-dvh items-center justify-center gap-2 text-sm text-muted" role="status">
          <Spinner size={16} /> Connecting to the agent server…
        </div>
      );
    }
    return <ApplicationGate applications={applications.map((item) => ({ id: item.id, name: item.name }))} error={choiceError} busy={choosingApp} onChoose={(id) => void chooseApplication(id)} />;
  }
  const chosenStory = writtenStories.find((story) => story.id === draft.fromStory);
  // The application the form is aimed at, so its repositories and base branch are shown.
  const app =
    (draft.intent === "write"
      ? applications.find((item) => item.id === draft.applicationId)
      : chosenStory
        ? applications.find((item) => item.id === chosenStory.applicationId) ?? applicationFor(catalog, chosenStory.publishedKey)
        : parseKeys(draft.stories)[0]
          ? applicationFor(catalog, parseKeys(draft.stories)[0])
          : null) ?? (applications.length === 1 ? applications[0] : null);
  const startingIds = pending.filter((item) => item.kind === "starting").map((item) => item.id);
  const runningCount = views.filter((item) => item.status === "running").length + startingIds.length;
  const awaitingCount = views.filter((item) => item.status === "awaiting").length;
  const subtitle = applications.length === 0 ? "No application is enabled" : workingName || applications[0].name;
  const selectedView = views.find((item) => item.run.storyKey === selected) ?? views.find((item) => item.id === selected);
  const selectedPending = selectedView ? undefined : pending.find((item) => item.id === selected);

  const renderSidebar = (wide: boolean) => (
    <Sidebar
      collapsed={wide && navCollapsed}
      onCollapse={wide ? toggleNav : undefined}
      product={catalog.product.name}
      subtitle={subtitle}
      view={view}
      onView={(next) => {
        // "Start story" is the Home box in its story mode; the full form is "More options".
        if (next === "story" || next === "investigate" || next === "resolve") {
          setHomeMode(next);
          showView("home");
        } else showView(next);
      }}
      tasks={views}
      pendingStarting={startingIds}
      selectedId={selected}
      onTask={openTask}
      upcoming={scheduled}
      adhoc={adhocWaiting}
      rows={rows}
      onRow={openRow}
      usageLevel={usage.status?.level}
      onPreferences={() => showView("settings")}
      openAccess={!catalog.authRequired}
      me={me}
      applications={applications.map((item) => ({ id: item.id, name: item.name }))}
      applicationId={workingApp}
      showDeploy={Boolean(applications.find((item) => item.id === workingApp)?.deploy)}
      onDisconnect={() => {
        clearToken();
        clearApplication();
        setApplicationId("");
        setToken("");
        setCatalog(null);
        setNeedsToken(true);
        // A person signed in with single sign-on also loses the browser session.
        if (me?.via === "sso") void signOut().then(() => setMe(null));
      }}
      onAssistant={() => setAssistant({ open: true, listen: false })}
      onClose={() => setDrawer(false)}
    />
  );

  return (
    <VoiceProvider server={catalog.voice ?? { enabled: true, dictation: true, readAloud: true }}>
    <div className="flex h-dvh overflow-hidden bg-canvas">
      <VoiceLayer
        catalog={catalog}
        views={views}
        view={view}
        selectedId={selected}
        assistant={assistant}
        setAssistant={setAssistant}
        actions={{
          go: (next) => {
            if (next === "schedule") refreshScheduled();
            showView(next);
          },
          seed: (mode, keys) => {
            setHomeMode(mode);
            setHomeSeed({ mode, text: keys.join(", "), nonce: Date.now() });
            showView("home");
          },
          review: (ref) => {
            setReviewSeed({ ref, nonce: Date.now() });
            showView("review");
          },
          openTask,
        }}
      />
      <CostFlash costs={flash.costs} security={flash.security} onDone={() => setFlash({ costs: [], security: [] })} />
      {prefsOpen ? <PreferencesDialog installationBrand={catalog.theme?.brand} onClose={() => setPrefsOpen(false)} onMore={() => showView("settings")} /> : null}
      {usageStop ? <UsageDialog alerts={usageStop.error.payload.alerts ?? []} message={usageStop.error.message} onCancel={() => setUsageStop(null)} onGoOn={() => { const retry = usageStop.retry; setUsageStop(null); retry(); }} /> : null}
      <SecretsDialog error={secretsStop?.error ?? null} onCancel={() => setSecretsStop(null)} onSendAnyway={() => { const retry = secretsStop?.retry; setSecretsStop(null); retry?.(); }} />
      <aside className={cx("hidden shrink-0 border-e border-line bg-surface transition-[width] duration-200 lg:block", navCollapsed ? "w-14" : "w-72")}>{renderSidebar(true)}</aside>
      {drawer ? (
        <div className="fixed inset-0 z-40 lg:hidden">
          <button type="button" className="absolute inset-0 bg-black/40" aria-label="Close menu" onClick={() => setDrawer(false)} />
          <aside className="absolute inset-y-0 start-0 w-[19rem] max-w-[85vw] border-e border-line bg-surface shadow-xl">{renderSidebar(false)}</aside>
        </div>
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-surface px-2 lg:hidden">
          <button type="button" className="btn btn-ghost px-2" onClick={() => setDrawer(true)} aria-label="Open menu"><MenuIcon size={20} /></button>
          <p className="min-w-0 flex-1 truncate text-sm font-semibold">{catalog.product.name}</p>
          {runningCount + awaitingCount ? <span className="rounded-full bg-sky-500 px-2 py-0.5 text-[11px] font-semibold text-white">{runningCount + awaitingCount}</span> : null}
        </header>

        {catalog.security?.warnings.find((item) => item.level === "high") ? (
          <SecurityBanner
            title={catalog.security.warnings.find((item) => item.level === "high")!.title}
            detail={catalog.security.warnings.find((item) => item.level === "high")!.detail}
            onOpen={() => {
              try {
                sessionStorage.setItem("guide-tab", "security");
              } catch {
                // The guide opens on its first tab.
              }
              showView("guide");
            }}
          />
        ) : null}

        <UsageBanner status={usage.status} onOpen={() => showView("usage")} />

        <main className="min-h-0 flex-1 overflow-y-auto">
          {applications.length === 0 ? (
            <p className="m-4 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200 ring-inset dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900">
              No application is enabled. Add one under <code className="font-mono text-xs">backend/config/applications/</code>, then restart the server.
            </p>
          ) : null}

          {view === "form" ? <div className="mx-auto w-full max-w-4xl px-4 pt-4 empty:hidden"><UsageNotice status={usage.status} accountId={draft.account || catalog.defaultAccountId} onOpen={() => showView("usage")} /></div> : null}

          {view === "home" ? (
            <Home
              seed={homeSeed}
              catalog={catalog}
              token={token}
              mode={homeMode}
              onMode={(next) => {
                // Review, schedule, and logs have rooms of their own; the chip only changes what the box does.
                setHomeMode(next);
              }}
              tasks={views}
              onStartStories={startStories}
              onOpenTask={openTask}
              onGo={(next, text) => {
                if (next === "logs") setLogsSeed(text);
                if (next === "schedule") refreshScheduled();
                showView(next === "story" ? "form" : next);
              }}
              onMoreOptions={() => showView("form")}
              onHelp={() => openScreenGuide("home")}
              costNotes={costNotes}
              securityNotes={securityNotes}
              onStarted={() => setFlash({ costs: costNotes, security: securityNotes })}
            />
          ) : null}

          {view === "form" ? (
            <div className="mx-auto w-full max-w-2xl space-y-6 px-4 py-6">
              <ScreenHelp onOpen={() => openScreenGuide("form")} />
              <RunForm
                catalog={catalog}
                costNotes={costNotes}
                securityNotes={securityNotes}
                writtenStories={writtenStories}
                draft={draft}
                update={update}
                command={command}
                busy={busy}
                error={formError}
                approving={approving}
                services={services}
                patch={patch}
                onCancelApprove={() => {
                  setApproving(null);
                  setDraft((current) => ({ ...current, approve: false }));
                }}
                onSubmit={submit}
              />
              {app?.repositories.length ? (
                <section className="card px-5 py-4">
                  <p className="section-title">{applications.length > 1 ? `${app.name} repositories` : "Repositories the agent can change"}</p>
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {app.repositories.map((name) => <span key={name} className="chip font-mono">{name}</span>)}
                  </div>
                  <p className="mt-3 text-xs text-muted">
                    {app.integration.suites.length
                      ? `Integration suites: ${app.integration.suites.map((suite) => `${suite.name}${suite.type === "playwright" ? " (Playwright)" : ""}`).join(", ")}. Failures go back to the agent up to ${app.integration.maxFixAttempts} times.`
                      : "No integration suites are listed, so the agent finds and runs the repositories' own."}{" "}
                    {app.opensPullRequests
                      ? `${capitalize(app.requestNoun)}s open on ${app.providerLabel} (${app.location}).`
                      : `${app.providerLabel} credentials are not set. Branches are pushed and the ${app.requestNoun} description is written for you to open. ${app.credentialHint}`}{" "}
                    {catalog.tracker.label} comments are {catalog.tracker.addComments ? "posted" : "off"}.
                  </p>
                </section>
              ) : null}
            </div>
          ) : null}

          {view === "review" ? <div className="mx-auto w-full max-w-4xl px-4 py-6"><ScreenHelp onOpen={() => openScreenGuide("review")} /><PrReview catalog={catalog} token={token} seed={reviewSeed} /></div> : null}
          {view === "epics" ? <div className="mx-auto w-full max-w-4xl px-4 py-6"><ScreenHelp onOpen={() => openScreenGuide("epics")} /><Epics token={token} catalog={catalog} /></div> : null}
          {view === "scenarios" ? <div className="mx-auto w-full max-w-5xl px-4 py-6"><ScreenHelp onOpen={() => openScreenGuide("scenarios")} /><TestData token={token} catalog={catalog} /></div> : null}
          {view === "refine" ? <div className="mx-auto w-full max-w-6xl px-4 py-6"><ScreenHelp onOpen={() => openScreenGuide("refine")} /><RefineStory token={token} catalog={catalog} /></div> : null}
          {view === "adhoc" ? <div className="mx-auto w-full max-w-4xl px-4 py-6"><ScreenHelp onOpen={() => openScreenGuide("adhoc")} /><Adhoc token={token} catalog={catalog} /></div> : null}
          {view === "data" ? <div className="mx-auto w-full max-w-5xl px-4 py-6"><ScreenHelp onOpen={() => openScreenGuide("data")} /><DataGuide token={token} catalog={catalog} /></div> : null}
          {view === "privacy" ? <div className="mx-auto w-full max-w-5xl px-4 py-6"><ScreenHelp onOpen={() => openScreenGuide("privacy")} /><Privacy token={token} /></div> : null}
          {view === "uiaudit" ? <div className="mx-auto w-full max-w-6xl px-4 py-6"><ScreenHelp onOpen={() => openScreenGuide("uiaudit")} /><UiAudit token={token} /></div> : null}
          {view === "policies" ? <div className="mx-auto w-full max-w-6xl px-4 py-6"><ScreenHelp onOpen={() => openScreenGuide("policies")} /><Policies token={token} /></div> : null}
          {view === "labels" ? <div className="mx-auto w-full max-w-6xl px-4 py-6"><ScreenHelp onOpen={() => openScreenGuide("labels")} /><Labels token={token} /></div> : null}
          {view === "services" ? <div className="mx-auto w-full max-w-5xl px-4 py-6"><Services token={token} applicationId={workingApp} applicationName={workingName} /></div> : null}
          {view === "deploy" ? <div className="mx-auto w-full max-w-5xl px-4 py-6"><Deploy token={token} applicationId={workingApp} applicationName={workingName} /></div> : null}
          {view === "commands" ? <div className="mx-auto w-full max-w-5xl px-4 py-6"><Commands token={token} applicationId={workingApp} applicationName={workingName} /></div> : null}
          {view === "timesheet" ? <div className="mx-auto w-full max-w-5xl px-4 py-6"><ScreenHelp onOpen={() => openScreenGuide("timesheet")} /><Timesheet token={token} catalog={catalog} applicationId={workingApp} openedJobId={timesheetJob} onStarted={() => void refreshWork()} onOpenTasks={() => showView("tasks")} /></div> : null}
          {view === "kafka" ? <div className="mx-auto w-full max-w-7xl px-4 py-6"><Kafka token={token} applicationName={workingName} /></div> : null}
          {view === "receipts" ? <div className="mx-auto w-full max-w-5xl px-4 py-6"><Receipts token={token} /></div> : null}
          {view === "testkits" ? <div className="mx-auto w-full max-w-6xl px-4 py-6"><TestKits token={token} applicationId={workingApp} applicationName={workingName} /></div> : null}
          {view === "traces" ? <div className="mx-auto w-full max-w-6xl px-4 py-6"><Traces token={token} /></div> : null}
          {view === "about" ? <div className="mx-auto w-full max-w-6xl px-4 py-6"><ScreenHelp onOpen={() => openScreenGuide("about")} /><About token={token} /></div> : null}
          {view === "roadmap" ? <div className="mx-auto w-full max-w-6xl px-4 py-6"><ScreenHelp onOpen={() => openScreenGuide("roadmap")} /><Roadmap token={token} links={{ issue: (key) => issueUrl(catalog, key), run: (key) => views.find((item) => item.run.storyKeys.includes(key) || item.run.storyKey === key)?.id, openRun: openTask }} /></div> : null}
          {view === "uiverify" ? <div className="mx-auto w-full max-w-6xl px-4 py-6"><UiVerify token={token} /></div> : null}
          {view === "design" ? <div className="mx-auto w-full max-w-6xl px-4 py-6"><ScreenHelp onOpen={() => openScreenGuide("design")} /><DesignSystem token={token} onAudit={() => showView("uiaudit")} /></div> : null}
          {view === "qa" ? <div className="mx-auto w-full max-w-6xl px-4 py-6"><ScreenHelp onOpen={() => openScreenGuide("qa")} /><RunTests token={token} /></div> : null}
          {view === "settings" ? <div className="mx-auto w-full max-w-3xl px-4 py-6"><ScreenHelp onOpen={() => openScreenGuide("settings")} /><Settings token={token} onPreferences={() => setPrefsOpen(true)} isAdmin={me?.admin !== false} /></div> : null}
          {view === "usage" ? <div className="mx-auto w-full max-w-4xl px-4 py-6"><ScreenHelp onOpen={() => openScreenGuide("usage")} /><Usage token={token} /></div> : null}
          {view === "guide" ? <div className="mx-auto w-full max-w-4xl px-4 py-6"><Guide token={token} /></div> : null}
          {view === "logs" ? <div className="mx-auto w-full max-w-6xl px-4 py-6"><Investigate key={logsSeed} catalog={catalog} token={token} initialText={logsSeed} applicationId={workingApp} onOpenGuide={() => openScreenGuide("logs")} onBug={workOnLogError} /></div> : null}
          {view === "schedule" ? <Schedules catalog={catalog} token={token} onChanged={refreshScheduled} onOpenGuide={() => openScreenGuide("schedule")} /> : null}

          {view === "tasks" ? (
            <div className="mx-auto w-full max-w-4xl px-4 py-6">
              <ScreenHelp onOpen={() => openScreenGuide("tasks")} />
              <div className="mb-4">
                <h1 className="text-lg font-semibold">All tasks</h1>
                <p className="mt-1 text-sm text-muted">Everything the agent is doing for you, in one place: stories, bugs, PR reviews, refines, story plans and ad hoc changes. Only a few run at once; the rest wait their turn.</p>
              </div>
              <div className="mb-6"><QueueScene rows={rows} work={work} onOpen={openRow} /></div>
              <div className="mb-6"><WorkBoard rows={rows} work={work} now={clock} onOpen={openRow} onCancel={(row) => void removeQueued(row)} /></div>
              <RunsPanel
                catalog={catalog}
                views={views}
                pending={pending}
                onDismiss={(id) => {
                  setStarted((current) => current.filter((item) => item.id !== id));
                  if (selected === id) setSelected("");
                }}
                loaded={loaded}
                selectedId=""
                onSelect={openTask}
                log={log}
                onApprove={approve}
                onPause={(item) => void controlRun(item, "pause")}
                onResume={(item) => void controlRun(item, "resume")}
                onFix={fixBug}
                onNewRun={() => showView("home")}
                loadEvents={loadEvents}
                expanded={false}
                onToggleExpand={toggleExpanded}
              />
            </div>
          ) : null}

          {view === "task" ? (
            <div className="mx-auto w-full max-w-6xl px-4 py-6">
              <ScreenHelp onOpen={() => openScreenGuide("tasks")} />
              {selectedView || selectedPending ? (
                <RunDetail
                  catalog={catalog}
                  view={selectedView}
                  pending={selectedPending}
                  log={log}
                  loadEvents={loadEvents}
                  expanded={false}
                  onApprove={approve}
                  onPause={(item) => void controlRun(item, "pause")}
                  onResume={(item) => void controlRun(item, "resume")}
                onFix={fixBug}
                  onClose={() => showView("home")}
                />
              ) : (
                <p className="flex items-center gap-2 py-10 text-sm text-muted"><Spinner size={14} /> {loaded ? "That task is not in the list any more." : "Loading…"}</p>
              )}
            </div>
          ) : null}
        </main>
      </div>
    </div>
    </VoiceProvider>
  );
}
