import { ReactNode } from "react";
import { ToolKind } from "../../../api";
import { cx } from "../../../shared/lib";
import { ActivityIcon, BotIcon, EyeIcon, FilePlusIcon, FlaskIcon, GlobeIcon, ListChecksIcon, NoteIcon, SearchIcon, SparklesIcon, TerminalIcon } from "../../../shared/ui/Icons";

export function Count({ children }: { children: ReactNode }) {
  return <span className="rounded-full bg-line px-1.5 text-[10px] font-semibold tabular-nums text-muted">{children}</span>;
}

export function TestBadge({ passed, failed, errored }: { passed: number; failed: number; errored: boolean }) {
  return failed ? (
    <span className="rounded-full bg-red-500 px-1.5 text-[10px] font-semibold text-white tabular-nums">{failed}</span>
  ) : errored ? (
    <span className="rounded-full bg-amber-500 px-1.5 text-[10px] font-semibold text-white tabular-nums">{passed}</span>
  ) : (
    <span className="rounded-full bg-emerald-500 px-1.5 text-[10px] font-semibold text-white tabular-nums">{passed}</span>
  );
}

export function TestFigure({ passed, failed, errored }: { passed: number; failed: number; errored?: boolean }) {
  return (
    <span className="tabular-nums" title={errored ? "The command exited with an error, for example a suite that could not load" : undefined}>
      <span className="text-emerald-600 dark:text-emerald-400">{passed}</span>
      {failed ? <span className="text-red-600 dark:text-red-400"> / {failed}✕</span> : errored ? <span className="text-sm text-amber-600"> ⚠</span> : <span className="text-sm text-faint"> ✓</span>}
    </span>
  );
}

export function Stat({ label, value, icon, extra, onClick, className }: { label: string; value: ReactNode; icon: ReactNode; extra?: ReactNode; onClick?: () => void; className?: string }) {
  const Tag = onClick ? "button" : "div";
  return (
    <Tag type={onClick ? "button" : undefined} onClick={onClick} className={cx("bg-surface px-4 py-2.5 text-start", onClick && "transition hover:bg-subtle", className)}>
      <span className="flex items-center gap-1.5 text-[11px] font-medium text-faint">{icon}{label}</span>
      <span className="mt-0.5 flex items-baseline gap-2 text-lg font-semibold text-ink tabular-nums">{value}{extra}</span>
    </Tag>
  );
}

export const kindStyle: Record<ToolKind, { icon: (size: number) => ReactNode; tone: string }> = {
  read: { icon: (size) => <EyeIcon size={size} />, tone: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300" },
  search: { icon: (size) => <SearchIcon size={size} />, tone: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300" },
  edit: { icon: (size) => <NoteIcon size={size} />, tone: "bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300" },
  write: { icon: (size) => <FilePlusIcon size={size} />, tone: "bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300" },
  command: { icon: (size) => <TerminalIcon size={size} />, tone: "bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300" },
  test: { icon: (size) => <FlaskIcon size={size} />, tone: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300" },
  plan: { icon: (size) => <ListChecksIcon size={size} />, tone: "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300" },
  web: { icon: (size) => <GlobeIcon size={size} />, tone: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300" },
  task: { icon: (size) => <BotIcon size={size} />, tone: "bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300" },
  other: { icon: (size) => <SparklesIcon size={size} />, tone: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300" },
};

export function TypingDots() {
  return (
    <span className="inline-flex gap-0.5" aria-hidden>
      {[0, 1, 2].map((index) => (
        <span key={index} className="size-1 animate-bounce rounded-full bg-sky-500" style={{ animationDelay: `${index * 150}ms` }} />
      ))}
    </span>
  );
}

export function suiteDot(status: string) {
  return status === "passed" ? "bg-emerald-500" : status === "pre-existing" ? "bg-amber-500" : status === "error" ? "bg-slate-400" : "bg-red-500";
}

export function PreExisting() {
  return (
    <span className="chip border-amber-200 bg-amber-50 px-1.5 py-0 text-[10px] text-amber-800 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-300" title="The agent ran this suite on the base branch without the change and it failed the same way, so it does not block the story.">
      fails on base branch too
    </span>
  );
}

export function NoTimeline({ onOutput }: { onOutput: () => void }) {
  return (
    <div className="flex flex-col items-center px-6 py-16 text-center">
      <span className="flex size-11 items-center justify-center rounded-xl bg-subtle text-faint ring-1 ring-line"><ActivityIcon size={20} /></span>
      <p className="mt-3 text-sm font-semibold">No live activity for this run</p>
      <p className="mt-1 max-w-sm text-xs text-muted">Step-by-step activity is recorded for runs started with this version of the agent. The run's text output is still available.</p>
      <button type="button" className="btn btn-secondary mt-4 text-xs" onClick={onOutput}><TerminalIcon size={13} /> Open output</button>
    </div>
  );
}

// ---- Tests ----

export function Meta({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-faint">{label}</dt>
      <dd className="mt-0.5 break-words text-ink">{children}</dd>
    </div>
  );
}
