import { useEffect, useMemo, useRef, useState } from "react";
import { copyText, cx } from "../../../shared/lib";
import { ArrowDownIcon, CheckIcon, CopyIcon, ListIcon, TerminalIcon } from "../../../shared/ui/Icons";

function lineTone(line: string) {
  if (/\b(error|failed|exception|not accepted|denied)\b/i.test(line)) return "text-red-400";
  if (/\b(waiting|approval|approve|not started)\b/i.test(line)) return "text-amber-300";
  if (/^(completed|approval accepted)|\bopened\b|pull request created/i.test(line)) return "text-emerald-400";
  if (/^(story|runtime|application|tools|source control|execution|repositories|workspace|workflow mode|pull requests|context|plan):/i.test(line) || /^story \d+ of \d+/i.test(line)) return "text-sky-300";
  if (/^npm run agent/.test(line)) return "text-slate-400";
  return "text-slate-200";
}

export function LogViewer({ log, live, heightClass = "h-80 md:h-[26rem]", rounded = false }: { log: string; live: boolean; heightClass?: string; rounded?: boolean }) {
  const [follow, setFollow] = useState(true);
  const [copied, setCopied] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const lines = useMemo(() => (log ? log.replace(/\n$/, "").split("\n") : []), [log]);

  useEffect(() => {
    if (follow && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [lines.length, follow]);

  return (
    <div className={cx("flex min-w-0 flex-col bg-[#0d1117]", rounded && "overflow-hidden rounded-lg")}>
      <div className="flex items-center justify-between gap-2 border-b border-white/10 px-4 py-2">
        <span className="flex items-center gap-2 text-xs font-medium text-slate-300">
          <TerminalIcon size={13} /> Agent output
          {live ? <span className="flex items-center gap-1 text-[10px] font-semibold tracking-wide text-emerald-400 uppercase"><span className="size-1.5 animate-pulse-soft rounded-full bg-emerald-400" />Live</span> : null}
        </span>
        <span className="flex items-center gap-1">
          <button type="button" onClick={() => setFollow((value) => !value)} className={cx("rounded px-2 py-1 text-[11px] font-medium transition", follow ? "bg-white/10 text-white" : "text-slate-400 hover:text-white")} aria-pressed={follow} title="Keep scrolled to the newest line">
            <ArrowDownIcon size={11} className="me-1 inline" />Follow
          </button>
          <button
            type="button"
            disabled={!log}
            onClick={async () => {
              if (await copyText(log)) {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1500);
              }
            }}
            className="rounded px-2 py-1 text-[11px] font-medium text-slate-400 transition hover:text-white disabled:opacity-40"
          >
            {copied ? <CheckIcon size={11} className="me-1 inline" /> : <CopyIcon size={11} className="me-1 inline" />}
            {copied ? "Copied" : "Copy"}
          </button>
        </span>
      </div>
      <div
        ref={scroller}
        onWheel={(event) => { if (event.deltaY < 0) setFollow(false); }}
        className={cx("scrollbar-thin overflow-auto px-4 py-3 font-mono text-[12px] leading-relaxed", heightClass)}
        aria-live="polite"
        aria-label="Agent output"
        tabIndex={0}
      >
        {lines.length ? (
          lines.map((line, index) => (
            <div key={index} className="flex gap-3">
              <span className="w-7 shrink-0 text-end text-slate-600 select-none">{index + 1}</span>
              <span className={cx("min-w-0 break-words whitespace-pre-wrap", lineTone(line))}>{line || " "}</span>
            </div>
          ))
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-slate-500">
            <ListIcon size={18} />
            <p className="max-w-60 text-xs">{live ? "Waiting for the first line of output…" : "No output was kept for this run. Output is held in memory while the server runs; start or resume the run to see it here."}</p>
          </div>
        )}
      </div>
    </div>
  );
}
