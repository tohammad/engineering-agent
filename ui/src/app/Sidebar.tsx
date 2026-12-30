import { useState, type ReactNode } from "react";
import type { MessageKey } from "../i18n/locales/en";
import { Me, ScheduledRun, type AuthApplication } from "../api";
import { RunView, cx, statusMeta, whenText } from "../shared/lib";
import { TaskRow, etaText, healthDot } from "../shared/work";
import { assistantShortcut } from "../features/voice/speech";
import { useT } from "../shared/preferences";
import { ChevronIcon, TagIcon, InfoIcon, TimelineIcon, ActivityIcon, GearIcon, BugIcon, SparklesIcon, ClockIcon, FlaskIcon, ListIcon, LogoMark, LogoutIcon, PlusIcon, PullRequestIcon, SearchIcon, SidebarIcon, TicketIcon, WrenchIcon, ListChecksIcon, BranchIcon, BlocksIcon, ShieldIcon, PaletteIcon, TerminalIcon, UploadIcon, StreamIcon } from "../shared/ui/Icons";

export type { View } from "./hash";
import type { View } from "./hash";
import { RunTypeBadge } from "../shared/runType";

const allNav: Array<{ id: "tasks" | "policies" | "labels" | "about" | "roadmap" | "uiaudit" | "uiverify" | "design" | "epics" | "refine" | "adhoc" | "data" | "privacy" | "story" | "investigate" | "resolve" | "review" | "qa" | "schedule" | "logs" | "deploy" | "services" | "commands" | "traces" | "timesheet" | "kafka" | "testkits" | "receipts"; label: MessageKey; icon: ReactNode }> = [
  { id: "tasks", label: "nav.allTasks", icon: <ActivityIcon size={16} /> },
  { id: "roadmap", label: "nav.roadmap", icon: <TimelineIcon size={16} /> },
  { id: "epics", label: "nav.epics", icon: <ListIcon size={16} /> },
  { id: "refine", label: "nav.refineStory", icon: <ListChecksIcon size={16} /> },
  { id: "adhoc", label: "nav.adhoc", icon: <BranchIcon size={16} /> },
  { id: "data", label: "nav.data", icon: <SearchIcon size={16} /> },
  { id: "privacy", label: "nav.privacy", icon: <ShieldIcon size={16} /> },
  { id: "uiaudit", label: "nav.uiAudit", icon: <PaletteIcon size={16} /> },
  { id: "uiverify", label: "nav.uiVerify", icon: <PaletteIcon size={16} /> },
  { id: "design", label: "nav.design", icon: <PaletteIcon size={16} /> },
  { id: "story", label: "nav.startStory", icon: <TicketIcon size={16} /> },
  { id: "investigate", label: "nav.investigateBug", icon: <BugIcon size={16} /> },
  { id: "resolve", label: "nav.resolveBug", icon: <WrenchIcon size={16} /> },
  { id: "review", label: "nav.reviewPrs", icon: <PullRequestIcon size={16} /> },
  { id: "qa", label: "nav.runTests", icon: <FlaskIcon size={16} /> },
  { id: "deploy", label: "nav.deploy", icon: <UploadIcon size={16} /> },
  { id: "services", label: "nav.services", icon: <TerminalIcon size={16} /> },
  { id: "commands", label: "nav.commands", icon: <TerminalIcon size={16} /> },
  { id: "kafka", label: "nav.kafka", icon: <StreamIcon size={16} /> },
  { id: "testkits", label: "nav.testKits", icon: <ListChecksIcon size={16} /> },
  { id: "traces", label: "nav.traces", icon: <TimelineIcon size={16} /> },
  { id: "receipts", label: "nav.receipts", icon: <BlocksIcon size={16} /> },
  { id: "schedule", label: "nav.schedule", icon: <ClockIcon size={16} /> },
  { id: "timesheet", label: "nav.timesheet", icon: <ClockIcon size={16} /> },
  { id: "logs", label: "nav.investigateLogs", icon: <SearchIcon size={16} /> },
  { id: "policies", label: "nav.policies", icon: <ShieldIcon size={16} /> },
  { id: "labels", label: "nav.labels", icon: <TagIcon size={16} /> },
  { id: "about", label: "nav.about", icon: <InfoIcon size={16} /> },
];

/** Screens you look things up in, kept under one heading so the menu stays short. */
// Pages that act on the machine the agent runs on. Everyone else does not see them; the server refuses them anyway.
const adminOnlyIds = new Set<string>(["services"]);
const referenceIds = new Set<string>(["privacy", "design", "policies", "labels", "about"]);
const referenceKey = "engineering-agent-reference-open";

interface Props {
  product: string;
  subtitle: string;
  view: View;
  onView: (view: View) => void;
  tasks: RunView[];
  pendingStarting: string[];
  selectedId: string;
  onTask: (id: string) => void;
  upcoming: ScheduledRun[];
  /** Ad hoc changes waiting for approval, and ones still being made or deployed. */
  adhoc?: { waiting: number; busy: number };
  /** Every task with its colour, so the dots show health, and the work that is not a run is listed too. */
  rows?: TaskRow[];
  onRow?: (row: TaskRow) => void;
  openAccess: boolean;
  /** The Deploy item is shown when this application has a deploy list. */
  showDeploy?: boolean;
  /** Opens the assistant: type or say what you want. */
  onAssistant?: () => void;
  /** Who is signed in, when it is a person who signed in with single sign-on. */
  me?: Me | null;
  /** Applications this installation runs, and the one the person is working in. */
  applications?: AuthApplication[];
  applicationId?: string;
  /** The worst quota warning, shown as a dot on Usage. */
  /** Opens the language and appearance preferences. */
  onPreferences?: () => void;
  usageLevel?: "ok" | "warn" | "critical" | "exhausted";
  onDisconnect: () => void;
  onClose: () => void;
  /** Wide screens: show only the icons, to give the page more room. */
  collapsed?: boolean;
  /** Collapses or expands the column. Absent where it cannot be collapsed (the drawer on a phone). */
  onCollapse?: () => void;
}

/** The left column: new task, the four things the agent does, the tasks running now and before, and what is scheduled. */
export function Sidebar({ product, subtitle, view, onView, tasks, pendingStarting, selectedId, onTask, upcoming, adhoc, rows = [], onRow, openAccess, showDeploy = false, onAssistant, me, applications = [], applicationId = "", usageLevel, onPreferences, onDisconnect, onClose, collapsed, onCollapse }: Props) {
  const nav = allNav.filter((entry) => (me?.admin !== false || !adminOnlyIds.has(entry.id)) && (entry.id !== "deploy" || showDeploy));
  const t = useT();
  const running = tasks.filter((task) => task.status === "running").length + pendingStarting.length;
  const waiting = tasks.filter((task) => task.status === "awaiting").length;
  const go = (next: View) => {
    onView(next);
    onClose();
  };
  const [referenceChosen, setReferenceChosen] = useState(() => {
    try {
      return window.localStorage.getItem(referenceKey) === "1";
    } catch {
      return false;
    }
  });
  // It opens by itself on one of its screens, so the current screen is never hidden.
  const referenceOpen = referenceChosen || referenceIds.has(view);
  const toggleReference = () => {
    const next = !referenceOpen;
    setReferenceChosen(next);
    try {
      window.localStorage.setItem(referenceKey, next ? "1" : "0");
    } catch {
      // Remembering is a convenience only.
    }
  };
  const item = (active: boolean) => cx("flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-start text-sm transition", active ? "bg-subtle font-medium text-ink" : "text-muted hover:bg-subtle hover:text-ink");

  if (collapsed) {
    // Only the icons, each with its name as a tooltip, and a dot where something needs a look.
    const rail = (active: boolean) => cx("relative grid size-9 place-items-center rounded-lg transition", active ? "bg-subtle text-ink" : "text-muted hover:bg-subtle hover:text-ink");
    const needs = (id: string) => (id === "tasks" ? (waiting ? "bg-amber-500" : running || rows.some((row) => row.status === "queued" && !row.scheduledFor) ? "bg-sky-500" : "") : id === "adhoc" && adhoc ? (adhoc.waiting ? "bg-amber-500" : adhoc.busy ? "bg-sky-500" : "") : "");
    return (
      <div className="scrollbar-thin flex h-full min-h-0 flex-col items-center gap-1 overflow-y-auto py-3">
        <button type="button" onClick={onCollapse} className="btn btn-ghost px-1.5" title={`${t("nav.expand")} (Ctrl+B)`} aria-label={t("nav.expand")}><SidebarIcon size={18} /></button>
        <button type="button" onClick={() => go("home")} className={cx(rail(view === "home"), "border border-line bg-surface shadow-xs")} title={t("nav.newTask")} aria-label={t("nav.newTask")}><PlusIcon size={16} /></button>
        {onAssistant ? <button type="button" onClick={() => { onAssistant(); onClose(); }} className={rail(false)} title={`${t("nav.ask")} (${assistantShortcut()})`} aria-label={t("nav.ask")}><SparklesIcon size={16} /></button> : null}
        <nav className="flex flex-col items-center gap-0.5 py-1" aria-label={t("nav.whatToDo")}>
          {nav.map((entry) => (
            <button key={entry.id} type="button" onClick={() => go(entry.id)} aria-current={view === entry.id ? "page" : undefined} className={rail(view === entry.id)} title={t(entry.label)} aria-label={t(entry.label)}>
              {entry.icon}
              {needs(entry.id) ? <span className={cx("absolute end-1.5 top-1.5 size-2 rounded-full ring-2 ring-surface", needs(entry.id))} /> : null}
            </button>
          ))}
        </nav>
        <div className="mt-auto flex flex-col items-center gap-0.5 border-t border-line pt-2">
          {([["usage", "nav.usage", <ActivityIcon key="u" size={15} />], ["scenarios", "nav.testData", <FlaskIcon key="t" size={15} />], ["guide", "nav.guide", <InfoIcon key="g" size={15} />]] as Array<[View, MessageKey, ReactNode]>).map(([id, label, icon]) => (
            <button key={id} type="button" onClick={() => go(id)} aria-current={view === id ? "page" : undefined} className={rail(view === id)} title={t(label)} aria-label={t(label)}>
              {icon}
              {id === "usage" && usageLevel && usageLevel !== "ok" ? <span className={cx("absolute end-1.5 top-1.5 size-2 rounded-full ring-2 ring-surface", usageLevel === "warn" ? "bg-amber-500" : "bg-red-600")} /> : null}
            </button>
          ))}
          <button type="button" onClick={() => { onPreferences?.(); onClose(); }} className={rail(false)} title={t("nav.preferences")} aria-label={t("nav.preferences")}><GearIcon size={15} /></button>
          <button type="button" onClick={onDisconnect} className={rail(false)} title={me?.via === "sso" ? t("nav.signOut") : t("nav.disconnect")} aria-label={me?.via === "sso" ? t("nav.signOut") : t("nav.disconnect")}><LogoutIcon size={16} /></button>
        </div>
      </div>
    );
  }

  return (
    <div className="scrollbar-thin flex h-full min-h-0 flex-col overflow-y-auto">
      <div className="flex items-center gap-2.5 px-3 pt-3 pb-2">
        <LogoMark size={26} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold tracking-tight">{product}</p>
          <p className="truncate text-[11px] text-faint">{subtitle}</p>
        </div>
        <button type="button" className="btn btn-ghost px-1.5 lg:hidden" onClick={onClose} aria-label={t("common.close")}><SidebarIcon size={18} /></button>
        {onCollapse ? <button type="button" className="btn btn-ghost hidden px-1.5 lg:inline-flex" onClick={onCollapse} title={`${t("nav.collapse")} (Ctrl+B)`} aria-label={t("nav.collapse")}><SidebarIcon size={18} /></button> : null}
      </div>

      <div className="px-2 pb-1">
        <button type="button" onClick={() => go("home")} className={cx(item(view === "home"), "border border-line bg-surface font-medium text-ink shadow-xs hover:bg-subtle")}>
          <PlusIcon size={16} />{t("nav.newTask")}
        </button>
      </div>

      {onAssistant ? (
        <div className="px-2 pb-1">
          <button type="button" onClick={() => { onAssistant(); onClose(); }} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-start text-sm text-muted transition hover:bg-subtle hover:text-ink">
            <SparklesIcon size={16} />{t("nav.ask")}
            <kbd className="ms-auto shrink-0 rounded border border-line bg-surface px-1 font-mono text-[10px] whitespace-nowrap text-faint">{assistantShortcut()}</kbd>
          </button>
        </div>
      ) : null}

      <nav className="space-y-0.5 px-2 py-1" aria-label={t("nav.whatToDo")}>
        {nav.filter((entry) => !referenceIds.has(entry.id)).map((entry) => (
          <button key={entry.id} type="button" onClick={() => go(entry.id)} aria-current={view === entry.id ? "page" : undefined} className={item(view === entry.id)}>
            {entry.icon}{t(entry.label)}
            {entry.id === "tasks" && (waiting || running || rows.some((row) => row.status === "queued" && !row.scheduledFor)) ? (
              <span className={cx("ms-auto rounded-full px-1.5 text-[10px] font-semibold ring-1", waiting ? "bg-amber-50 text-amber-900 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900" : "bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900")} title={`${running} running · ${rows.filter((row) => row.status === "queued" && !row.scheduledFor).length} queued · ${waiting} need you`}>{waiting || running || rows.filter((row) => row.status === "queued" && !row.scheduledFor).length}</span>
            ) : null}
            {entry.id === "adhoc" && adhoc && (adhoc.waiting || adhoc.busy) ? (
              <span className={cx("ms-auto rounded-full px-1.5 text-[10px] font-semibold ring-1", adhoc.waiting ? "bg-amber-50 text-amber-900 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900" : "bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900")} title={adhoc.waiting ? `${adhoc.waiting} waiting for your approval` : `${adhoc.busy} in progress`}>{adhoc.waiting || adhoc.busy}</span>
            ) : null}
            {entry.id === "schedule" && upcoming.length ? <span className="ms-auto rounded-full bg-subtle px-1.5 text-[10px] font-semibold text-muted ring-1 ring-line">{upcoming.length}</span> : null}
          </button>
        ))}
        <button type="button" onClick={toggleReference} aria-expanded={referenceOpen} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-start text-sm text-muted transition hover:bg-subtle hover:text-ink">
          <ChevronIcon size={16} className={cx("transition", referenceOpen ? "" : "-rotate-90 rtl:rotate-90")} />{t("nav.reference")}
          <span className="ms-auto rounded-full bg-subtle px-1.5 text-[10px] font-semibold text-muted ring-1 ring-line">{nav.filter((entry) => referenceIds.has(entry.id)).length}</span>
        </button>
        {referenceOpen ? nav.filter((entry) => referenceIds.has(entry.id)).map((entry) => (
          <button key={entry.id} type="button" onClick={() => go(entry.id)} aria-current={view === entry.id ? "page" : undefined} className={cx(item(view === entry.id), "ps-6")}>
            {entry.icon}{t(entry.label)}
          </button>
        )) : null}
      </nav>

      <div className="mt-2 flex items-center justify-between px-4 pb-1">
        <p className="section-title">{t("tasks.title")}</p>
        <button type="button" className="text-[11px] font-medium text-faint hover:text-ink" onClick={() => go("tasks")}>
          {running ? t("tasks.running", { n: running }) : t("tasks.all")}{waiting ? ` · ${t("tasks.needYou", { n: waiting })}` : ""}{rows.some((row) => row.status === "queued" && !row.scheduledFor) ? ` · ${rows.filter((row) => row.status === "queued" && !row.scheduledFor).length} queued` : ""}
        </button>
      </div>

      <ul className="scrollbar-thin min-h-[11rem] flex-1 space-y-0.5 overflow-y-auto px-2 pb-2">
        {pendingStarting.map((id) => (
          <li key={id}>
            <button type="button" onClick={() => { onTask(id); onClose(); }} className={item(view === "task" && selectedId === id)}>
              <span className={cx("size-2 shrink-0 rounded-full", statusMeta.starting.dot)} />
              <span className="min-w-0 flex-1 truncate font-mono text-[13px]">{id.split("+").join(", ")}</span>
            </button>
          </li>
        ))}
        {rows.filter((row) => row.kind !== "run" && row.status !== "done" && !row.scheduledFor).slice(0, 8).map((row) => (
          <li key={`${row.kind}:${row.id}`}>
            <button type="button" onClick={() => { onRow?.(row); onClose(); }} className={item(false)} title={`${row.title}\n${row.why}`}>
              <span className={cx("size-2 shrink-0 rounded-full", healthDot[row.health], row.status === "running" && "animate-pulse-soft")} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] leading-tight">{row.title}</span>
                <span className="block truncate text-[11px] leading-tight text-faint">{row.status === "queued" ? `Queued #${row.queuePosition ?? 1}` : row.percent !== undefined && row.status === "running" ? `~${row.percent}% · ${etaText(row) || row.stage}` : row.stage}</span>
              </span>
            </button>
          </li>
        ))}
        {tasks.slice(0, 25).map((task) => {
          const id = task.run.storyKey;
          const row = rows.find((item) => item.kind === "run" && item.id === id);
          const active = view === "task" && (selectedId === id || selectedId === task.id);
          return (
            <li key={id}>
              <button type="button" onClick={() => { onTask(id); onClose(); }} className={item(active)} title={`${task.run.storyKeys.join(", ")}: ${task.run.summary}`}>
                <span className={cx("size-2 shrink-0 rounded-full", row ? healthDot[row.health] : statusMeta[task.status].dot, row?.status === "running" && "animate-pulse-soft")} title={row ? row.why : statusMeta[task.status].label} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5"><RunTypeBadge run={task.run} compact /><span className="truncate font-mono text-[13px] leading-tight">{task.run.storyKeys.join(", ")}</span></span>
                  <span className="block truncate text-[11px] leading-tight text-faint">{row?.status === "queued" ? `Queued #${row.queuePosition ?? 1}` : row?.status === "running" && row.percent !== undefined ? `${row.percent}%${etaText(row) ? ` · ${etaText(row)}` : ""}` : task.run.summary || statusMeta[task.status].label}</span>
                </span>
              </button>
            </li>
          );
        })}
        {tasks.length === 0 && pendingStarting.length === 0 ? <li className="px-2.5 py-2 text-xs text-faint">{t("tasks.empty")}</li> : null}
        {upcoming.length ? (
          <li className="pt-3">
            <p className="section-title px-2.5 pb-1">{t("tasks.scheduled")}</p>
            {upcoming.slice(0, 4).map((entry) => (
              <button key={entry.id} type="button" onClick={() => go("schedule")} className={item(false)}>
                <ClockIcon size={14} className="shrink-0 text-sky-500" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-mono text-[13px] leading-tight">{entry.keys.join(", ")}</span>
                  <span className="block text-[11px] leading-tight text-faint">{whenText(entry.runAt)}</span>
                </span>
              </button>
            ))}
          </li>
        ) : null}
      </ul>

      <div className="shrink-0 border-t border-line px-2 py-1.5">
        {applications.length > 1 && applicationId ? (
          // Chosen at sign-in and kept until sign-out, so everything in this session works on one application.
          <div className="px-2.5 pt-1 pb-2" title={t("nav.applicationFixed")}>
            <span className="text-[11px] text-faint">{t("nav.application")}</span>
            <p className="mt-0.5 truncate text-xs font-medium">{applications.find((app) => app.id === applicationId)?.name ?? applicationId}</p>
            <p className="text-[11px] text-faint">{t("nav.applicationFixed")}</p>
          </div>
        ) : null}
        {me?.via === "sso" ? (
          <>
            <p className="truncate px-2.5 pt-1 text-[12px] font-medium" title={me.id}>{me.name || me.id}</p>
            <p className="truncate px-2.5 pb-1 text-[11px] text-faint">{me.id}</p>
            <button type="button" className={item(false)} onClick={onDisconnect}><LogoutIcon size={16} />{t("nav.signOut")}</button>
          </>
        ) : openAccess ? (
          <p className="flex items-center gap-1.5 px-2.5 py-1 text-[11px] text-amber-700 dark:text-amber-400" title="Set MOBILE_TRIGGER_TOKEN on the server to require a token."><InfoIcon size={12} />{t("nav.openAccess")}</p>
        ) : (
          <button type="button" className={item(false)} onClick={onDisconnect}><LogoutIcon size={16} />{t("nav.disconnect")}</button>
        )}
        <div className="grid grid-cols-4 gap-0.5">
          {([["usage", "nav.usage", <ActivityIcon key="u" size={15} />], ["scenarios", "nav.testData", <FlaskIcon key="t" size={15} />], ["guide", "nav.guide", <InfoIcon key="g" size={15} />]] as Array<[View, MessageKey, ReactNode]>).map(([id, label, icon]) => (
            <button key={id} type="button" onClick={() => go(id)} aria-current={view === id ? "page" : undefined} className={cx("relative flex flex-col items-center gap-0.5 rounded-lg px-1 py-1.5 text-[11px] transition", view === id ? "bg-subtle font-medium text-ink" : "text-muted hover:bg-subtle hover:text-ink")}>
              {icon}<span className="max-w-full truncate">{t(label)}</span>
              {id === "usage" && usageLevel && usageLevel !== "ok" ? <span className={cx("absolute top-1 end-2 size-2 rounded-full", usageLevel === "warn" ? "bg-amber-500" : "bg-red-600")} /> : null}
            </button>
          ))}
          <button type="button" onClick={() => { onPreferences?.(); onClose(); }} className="flex flex-col items-center gap-0.5 rounded-lg px-1 py-1.5 text-[11px] text-muted transition hover:bg-subtle hover:text-ink">
            <GearIcon size={15} /><span className="max-w-full truncate">{t("nav.preferences")}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
