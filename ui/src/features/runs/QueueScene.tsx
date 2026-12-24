import { ReactNode } from "react";

import { WorkSnapshot } from "../../api";
import { cx, whenText } from "../../shared/lib";
import { BranchIcon, BugIcon, FlaskIcon, ListIcon, PaletteIcon, PullRequestIcon, SearchIcon, SparklesIcon, TicketIcon } from "../../shared/ui/Icons";
import { Health, TaskRow, etaText, kindLabel } from "../../shared/work";

const body: Record<Health, string> = { green: "#10b981", amber: "#f59e0b", red: "#ef4444", idle: "#94a3b8" };

/** What a token says under it: the story key, the pull request number, or the kind of work. */
function shortLabel(row: TaskRow) {
  if (row.kind === "run") {
    const keys = row.label.split(", ");
    return `${keys[0].replace(/^[A-Za-z][A-Za-z0-9]*-(\d+)$/, "#$1")}${keys.length > 1 ? ` +${keys.length - 1}` : ""}`;
  }
  if (row.kind === "review") return row.title.replace(/^Review\s+/, "").split(":")[0].slice(0, 40);
  if (row.kind === "refine") return row.title.replace(/^Refine\s+/, "");
  if (row.kind === "data") return row.title.replace(/^Data question:\s*/, "").slice(0, 40);
  if (row.kind === "audit") return row.title.replace(/^UI audit:\s*/, "").split("/").slice(-1)[0].slice(0, 30);
  if (row.kind === "epic") return row.title.replace(/^Plan stories:\s*/, "").slice(0, 70) || "plan";
  return row.kind === "adhoc" ? (row.title.replace(/^Ad hoc:\s*/, "").slice(0, 70) || "change") : kindLabel[row.kind];
}

/** What each kind of work wears: a badge with its symbol in its own colour, and a little something on the head. */
function kindOf(row: Pick<TaskRow, "kind" | "flavor">): { badge: string; icon: ReactNode; name: string; tag: string } {
  if (row.kind === "run" && row.flavor === "bug") return { badge: "#e11d48", icon: <BugIcon size={10} />, name: "Bug", tag: "Bug" };
  if (row.kind === "run" && row.flavor === "analysis") return { badge: "#4f46e5", icon: <SearchIcon size={10} />, name: "Analysis", tag: "Analysis" };
  if (row.kind === "run" && row.flavor === "test") return { badge: "#059669", icon: <FlaskIcon size={10} />, name: "Tests", tag: "Tests" };
  if (row.kind === "run") return { badge: "#0284c7", icon: <TicketIcon size={10} />, name: "Story", tag: "Story" };
  if (row.kind === "review") return { badge: "#7c3aed", icon: <PullRequestIcon size={10} />, name: "PR review", tag: "PR" };
  if (row.kind === "refine") return { badge: "#0d9488", icon: <SparklesIcon size={10} />, name: "Refine", tag: "Refine" };
  if (row.kind === "epic") return { badge: "#4f46e5", icon: <ListIcon size={10} />, name: "Story plan", tag: "Plan" };
  if (row.kind === "data") return { badge: "#0891b2", icon: <SearchIcon size={10} />, name: "Data question", tag: "Data" };
  if (row.kind === "audit") return { badge: "#c026d3", icon: <PaletteIcon size={10} />, name: "UI audit", tag: "Audit" };
  return { badge: "#ea580c", icon: <BranchIcon size={10} />, name: "Ad hoc change", tag: "Ad hoc" };
}

/**
 * One person: a head and shoulders in the colour of how it is going, with a badge for the kind of work (a bug, a story, a pull request review, a
 * refine, a story plan, an ad hoc change). A bug has antennae and a reviewer wears glasses. A raised hand when it needs you, a shake when it
 * failed, a tick when it is done.
 */
function Person({ row, onOpen, walking = false, large = false, caption }: { row: TaskRow; onOpen: (row: TaskRow) => void; walking?: boolean; large?: boolean; caption?: string }) {
  const eta = etaText(row);
  const kind = kindOf(row);
  const title = [`${kind.name}: ${shortLabel(row)}`, row.stage, eta, row.why].filter(Boolean).join(" · ");
  const height = large ? 60 : 46;
  return (
    <button type="button" onClick={() => onOpen(row)} title={title} aria-label={`${kind.name} ${shortLabel(row)}: ${row.stage}`} className={cx("group relative flex flex-col items-center focus:outline-none", large ? "min-w-20 max-w-[10rem]" : "w-24")}>
      <span className={cx("relative block", walking && "animate-walk motion-reduce:animate-none", !walking && row.status === "queued" && "animate-sway motion-reduce:animate-none", row.status === "failed" && "animate-shake motion-reduce:animate-none")}>
        <svg viewBox="0 0 40 52" width={(height * 40) / 52} height={height} aria-hidden className="overflow-visible drop-shadow-sm transition-transform group-hover:scale-110 group-focus-visible:scale-110">
          {row.kind === "run" && row.flavor === "bug" ? <path d="M14 7 10 0M26 7l4-7" stroke="#3b3b4f" strokeWidth="2.5" strokeLinecap="round" /> : null}
          <circle cx="20" cy="14" r="9" fill="#f1c9a5" />
          <path d="M11 12a9 9 0 0 1 18 0c-3-3-12-3-18 0Z" fill="#3b3b4f" />
          {row.kind === "review" ? <g fill="none" stroke="#1f2937" strokeWidth="1.6"><circle cx="16" cy="15" r="3.2" /><circle cx="24" cy="15" r="3.2" /><path d="M19.2 15h1.6" /></g> : null}
          <path d="M4 51c0-13 7-21 16-21s16 8 16 21Z" fill={body[row.health]} />
          {row.status === "waiting" ? <path d="M33 30l4-9" stroke="#f1c9a5" strokeWidth="4" strokeLinecap="round" /> : null}
        </svg>
        {row.status === "waiting" ? <span className="absolute -right-2.5 -top-2.5 flex size-3.5 items-center justify-center rounded-full bg-amber-500 text-[9px] font-bold text-white shadow animate-pop motion-reduce:animate-none">!</span> : null}
        {row.status === "failed" ? <span className="absolute -right-2.5 -top-2.5 flex size-3.5 items-center justify-center rounded-full bg-red-500 text-[9px] font-bold text-white shadow">×</span> : null}
        {row.status === "done" ? <span className="absolute -right-2.5 -top-2.5 flex size-3.5 items-center justify-center rounded-full bg-emerald-500 text-[9px] font-bold text-white shadow animate-pop motion-reduce:animate-none">✓</span> : null}
      </span>
      <span className="mt-1 inline-flex items-center gap-0.5 rounded-full px-1.5 py-px text-[10px] font-bold uppercase leading-3 tracking-wide text-white" style={{ background: kind.badge }}>{kind.icon}{kind.tag}</span>
      <span className={cx("truncate font-mono text-[11px] leading-4 text-muted", large ? "max-w-[10rem] whitespace-nowrap" : "max-w-full")}>{shortLabel(row)}</span>
      {caption ? <span className="mt-0.5 whitespace-nowrap rounded-md bg-subtle px-1.5 text-[10px] leading-4 text-muted ring-1 ring-line">{caption}</span> : null}
    </button>
  );
}

/** The people waiting, the one at the front nearest the desks. Each moves forward by itself when the one ahead is called. */
function Line({ rows, onOpen }: { rows: TaskRow[]; onOpen: (row: TaskRow) => void }) {
  const waiting = rows.filter((row) => row.status === "queued" && !row.scheduledFor).sort((a, b) => (a.queuePosition ?? 0) - (b.queuePosition ?? 0));
  const shown = waiting.slice(0, 3);
  return (
    <div>
      <p className="mb-1 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-faint"><span>The line</span><span className="font-normal normal-case">{waiting.length ? `${waiting.length} waiting` : "no one waiting"}</span></p>
      <div className="relative h-[9rem] overflow-hidden rounded-xl border border-dashed border-line bg-subtle" role="list" aria-label="Waiting for a free desk">
        <span className="absolute right-2 top-1 text-[10px] text-faint" aria-hidden>to the desks →</span>
        {shown.map((row, index) => (
          <div key={`${row.kind}:${row.id}`} role="listitem" className="absolute bottom-4 motion-reduce:transition-none" style={{ right: `${8 + index * 100}px`, transition: "right 900ms cubic-bezier(.4,0,.2,1)" }}>
            <Person row={row} onOpen={onOpen} />
            <span className="absolute -bottom-3 left-1/2 -translate-x-1/2 text-[9px] font-semibold text-faint">#{row.queuePosition}</span>
          </div>
        ))}
        {waiting.length > shown.length ? <span className="absolute left-2 bottom-5 rounded-full bg-surface px-1.5 text-[10px] font-medium text-muted ring-1 ring-line">+{waiting.length - shown.length} more</span> : null}
        {!waiting.length ? <p className="absolute inset-0 flex items-center justify-center text-xs text-faint">Nothing is waiting</p> : null}
      </div>
    </div>
  );
}

/** A desk where one task is being served, with the road it follows to the end: the person walks along it as the work moves through its stages. */
function Desk({ index, row, onOpen }: { index: number; row?: TaskRow; onOpen: (row: TaskRow) => void }) {
  const percent = row ? Math.max(4, Math.min(97, row.percent ?? 4)) : 0;
  const stages = row?.stages ?? [];
  return (
    <div className="grid grid-cols-[3.2rem_1fr] items-center gap-2">
      <div className={cx("flex h-[7.5rem] flex-col items-center justify-center rounded-lg border text-[10px] font-semibold uppercase tracking-wide", row ? "border-line-strong bg-surface text-ink shadow-sm" : "border-dashed border-line text-faint")} aria-hidden>
        <span>Desk</span><span className="text-sm">{index + 1}</span>
      </div>
      <div className="min-w-0">
        {row ? (
          <>
            <div className="relative h-[7.5rem]" role="group" aria-label={`Desk ${index + 1}: ${shortLabel(row)}, ${row.percent ?? 0} percent`}>
              <div className="absolute inset-x-3 top-[6.7rem] h-1.5 rounded-full bg-line" aria-hidden />
              <div className={cx("absolute left-3 top-[6.7rem] h-1.5 rounded-full transition-[width] duration-[1200ms] motion-reduce:transition-none", row.health === "red" ? "bg-red-500" : row.health === "amber" ? "bg-amber-500" : "bg-emerald-500")} style={{ width: `calc((100% - 1.5rem) * ${percent / 100})` }} aria-hidden />
              {stages.map((stage, at) => (
                <span key={stage.id} title={`${stage.label}: ${stage.state}`} className={cx("absolute top-[6.7rem] size-2.5 -translate-x-1/2 translate-y-[-0.1rem] rounded-full ring-2 ring-surface", stage.state === "done" ? "bg-emerald-500" : stage.state === "active" ? "bg-sky-500 animate-pulse-soft" : stage.state === "failed" ? "bg-red-500" : stage.state === "waiting" ? "bg-amber-500" : "bg-line-strong")} style={{ left: `calc(0.75rem + (100% - 1.5rem) * ${stages.length > 1 ? at / (stages.length - 1) : 0})` }} />
              ))}
              <span className="absolute right-0 top-[6.15rem] text-sm" aria-hidden title="Done">🏁</span>
              <div className="absolute top-0 -translate-x-1/2 transition-[left] duration-[1200ms] ease-out motion-reduce:transition-none" style={{ left: `clamp(5rem, calc(0.75rem + (100% - 1.5rem) * ${percent / 100}), calc(100% - 5rem))` }}>
                <Person row={row} onOpen={onOpen} walking={row.status === "running"} large />
              </div>
            </div>
            <p className="mt-0.5 truncate text-[11px] text-muted">{row.stage}{etaText(row) ? ` · ${etaText(row)}` : ""}{row.estimated && row.percent !== undefined ? " · estimate" : ""}</p>
          </>
        ) : (
          <p className="flex h-[7.5rem] items-center text-xs text-faint">Free desk. The next one in the line goes here.</p>
        )}
      </div>
    </div>
  );
}

function Group({ title, rows, onOpen, empty, caption }: { title: string; rows: TaskRow[]; onOpen: (row: TaskRow) => void; empty: string; caption?: (row: TaskRow) => string }) {
  return (
    <div>
      <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-faint">{title}</p>
      <div className="flex min-h-[3.6rem] flex-wrap items-end gap-1 rounded-xl border border-dashed border-line bg-subtle px-2 pt-2 pb-1">
        {rows.length ? rows.map((row) => <Person key={`${row.kind}:${row.id}`} row={row} onOpen={onOpen} caption={caption?.(row)} />) : <p className="self-center px-1 text-xs text-faint">{empty}</p>}
      </div>
    </div>
  );
}

/**
 * The queue as a picture: people waiting in a line, called one at a time to a free desk, then walking along a road through the stages of their
 * work to the flag. Tasks that need you wait on a bench with a raised hand, a failed one shakes, a finished one gets a tick. Everything moves by itself
 * as the real queue changes. The list below has the same facts in words.
 */
export function QueueScene({ rows, work, onOpen }: { rows: TaskRow[]; work: WorkSnapshot | null; onOpen: (row: TaskRow) => void }) {
  const limit = work?.queue.limit ?? 3;
  const serving = rows.filter((row) => row.status === "running");
  const desks = Math.max(limit, serving.length);
  const failed = rows.filter((row) => row.status === "failed");
  const scheduled = rows.filter((row) => row.scheduledFor).sort((a, b) => (a.scheduledFor ?? "").localeCompare(b.scheduledFor ?? ""));
  return (
    <section aria-label="The queue as a picture" className="overflow-hidden rounded-2xl border border-line bg-surface p-4 shadow-sm">
      <ul className="mb-3 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted" aria-label="What each tag means">
        {([["run", "story", "a story"], ["run", "bug", "a bug"], ["run", "analysis", "an analysis"], ["run", "test", "integration tests"], ["review", undefined, "a PR review"], ["refine", undefined, "a refine"], ["epic", undefined, "a story plan"], ["adhoc", undefined, "an ad hoc change"], ["data", undefined, "a data question"], ["audit", undefined, "a UI audit"]] as const).map(([kind, flavor, words]) => {
          const look = kindOf({ kind, flavor });
          return <li key={words} className="inline-flex items-center gap-1"><span className="inline-flex items-center gap-0.5 rounded-full px-1.5 py-px text-[9px] font-bold uppercase leading-3 tracking-wide text-white" style={{ background: look.badge }}>{look.icon}{look.tag}</span>{words}</li>;
        })}
      </ul>
      <div className="grid gap-4 lg:grid-cols-[20.5rem_1fr]">
        <Line rows={rows} onOpen={onOpen} />
        <div>
          <p className="mb-1 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-faint"><span>The desks</span><span className="font-normal normal-case">{serving.length} of {desks} busy</span></p>
          <div className="space-y-2">
            {Array.from({ length: desks }, (_, index) => <Desk key={index} index={index} row={serving[index]} onOpen={onOpen} />)}
          </div>
        </div>
      </div>
      {scheduled.length ? <div className="mt-4"><Group title="Scheduled for later" rows={scheduled.slice(0, 12)} onOpen={onOpen} empty="" caption={(row) => (row.scheduledFor ? whenText(row.scheduledFor) : "")} /></div> : null}
      {failed.length ? <div className="mt-4"><Group title="Stuck or failed" rows={failed.slice(0, 8)} onOpen={onOpen} empty="" /></div> : null}
    </section>
  );
}
