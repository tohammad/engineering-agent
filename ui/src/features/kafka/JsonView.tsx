import { useState, type ReactNode } from "react";

import { cx } from "../../shared/lib";

/** Marks where the search text appears, so a filtered message shows why it matched. */
export function Highlight({ text, find }: { text: string; find?: string }) {
  const needle = find?.trim();
  if (!needle) return <>{text}</>;
  const lower = text.toLowerCase();
  const target = needle.toLowerCase();
  const parts: ReactNode[] = [];
  let at = 0;
  let index = lower.indexOf(target);
  while (index >= 0 && parts.length < 200) {
    if (index > at) parts.push(text.slice(at, index));
    parts.push(<mark key={index} className="rounded-sm bg-amber-200 px-px text-ink dark:bg-amber-500/40 dark:text-amber-50">{text.slice(index, index + needle.length)}</mark>);
    at = index + needle.length;
    index = lower.indexOf(target, at);
  }
  if (at < text.length) parts.push(text.slice(at));
  return <>{parts}</>;
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

function Scalar({ value, find }: { value: Json; find?: string }) {
  if (value === null) return <span className="text-faint">null</span>;
  if (typeof value === "boolean") return <span className="text-violet-600 dark:text-violet-300">{String(value)}</span>;
  if (typeof value === "number") return <span className="text-sky-700 dark:text-sky-300">{value}</span>;
  return <span className="break-all text-emerald-700 dark:text-emerald-300">"<Highlight text={value as string} find={find} />"</span>;
}

function Node({ name, value, depth, open, find, last }: { name?: string; value: Json; depth: number; open: number; find?: string; last: boolean }) {
  const isObject = value !== null && typeof value === "object";
  const [expanded, setExpanded] = useState(depth < open);
  const label = name !== undefined ? <><span className="text-rose-700 dark:text-rose-300"><Highlight text={JSON.stringify(name)} find={find} /></span><span className="text-faint">: </span></> : null;
  const comma = last ? null : <span className="text-faint">,</span>;
  if (!isObject) return <div className="ps-4">{label}<Scalar value={value} find={find} />{comma}</div>;
  const entries: Array<[string | undefined, Json]> = Array.isArray(value) ? value.map((item) => [undefined, item]) : Object.entries(value);
  const [opening, closing] = Array.isArray(value) ? ["[", "]"] : ["{", "}"];
  if (entries.length === 0) return <div className="ps-4">{label}<span className="text-faint">{opening}{closing}</span>{comma}</div>;
  return (
    <div className="ps-4">
      <button type="button" onClick={() => setExpanded((current) => !current)} className="-ms-4 inline-flex w-4 justify-center text-faint hover:text-ink" aria-expanded={expanded} aria-label={expanded ? "Fold" : "Unfold"}>{expanded ? "▾" : "▸"}</button>
      {label}
      <span className="text-faint">{opening}</span>
      {expanded ? (
        <>
          {entries.map(([key, item], index) => <Node key={index} name={key} value={item} depth={depth + 1} open={open} find={find} last={index === entries.length - 1} />)}
          <span className="text-faint">{closing}</span>
        </>
      ) : (
        <button type="button" onClick={() => setExpanded(true)} className="mx-1 rounded bg-subtle px-1 text-faint hover:text-ink">{Array.isArray(value) ? `${entries.length} item${entries.length === 1 ? "" : "s"}` : `${entries.length} field${entries.length === 1 ? "" : "s"}`}</button>
      )}
      {!expanded ? <span className="text-faint">{closing}</span> : null}
      {comma}
    </div>
  );
}

/** A JSON value as a tree: objects and arrays fold, and the search text is marked. Falls back to the text when it does not parse. */
export function JsonView({ text, find, open = 3, className }: { text: string; find?: string; open?: number; className?: string }) {
  let parsed: Json;
  try {
    parsed = JSON.parse(text) as Json;
  } catch {
    return <pre className={cx("whitespace-pre-wrap break-all font-mono text-[12px] leading-relaxed text-ink", className)}><Highlight text={text} find={find} /></pre>;
  }
  return <div className={cx("-ms-4 font-mono text-[12px] leading-relaxed text-ink", className)}><Node value={parsed} depth={0} open={open} find={find} last /></div>;
}
