import { useEffect, useRef, useState } from "react";

import { browseKafka, type KafkaBrowseMode, type KafkaBrowseResult, type KafkaMessage } from "../../api";
import { copyText, cx } from "../../shared/lib";
import { CheckIcon, ChevronIcon, CopyIcon, InfoIcon, PauseIcon, PlayIcon, SearchIcon, Spinner, UploadIcon } from "../../shared/ui/Icons";
import { bytes, exactTime, localInput, relative } from "./format";
import { Highlight, JsonView } from "./JsonView";

/** Where to start reading, set from elsewhere on the page (for example a consumer group's committed offset). */
export interface BrowsePreset {
  mode: KafkaBrowseMode;
  partition?: number;
  offset?: number;
  /** Changes each time, so the same preset can be applied twice. */
  nonce: number;
}

const modes: Array<{ id: Exclude<KafkaBrowseMode, "after">; label: string; hint: string }> = [
  { id: "newest", label: "Newest", hint: "The latest messages, newest first." },
  { id: "oldest", label: "Oldest", hint: "From the start of what the topic still keeps." },
  { id: "offset", label: "From offset", hint: "From an offset in each chosen partition." },
  { id: "timestamp", label: "From time", hint: "From the first message at or after a time." },
];

const kindLook: Record<string, string> = { json: "JSON", text: "Text", binary: "Binary", empty: "Empty" };
const message = (reason: unknown, fallback: string) => (reason instanceof Error ? reason.message : fallback);
const idOf = (item: KafkaMessage) => `${item.partition}:${item.offset}`;
const liveCap = 1000;

/** One line of the value, for the list. */
function preview(item: KafkaMessage) {
  if (item.value.kind === "empty") return "(empty)";
  if (item.value.kind === "json") {
    try { return JSON.stringify(JSON.parse(item.value.text)); } catch { /* shown as text */ }
  }
  return item.value.text.replace(/\s+/g, " ");
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="btn btn-secondary px-2.5 py-1 text-xs" onClick={() => void copyText(text).then(() => { setDone(true); window.setTimeout(() => setDone(false), 1200); })}>
      {done ? <CheckIcon size={12} /> : <CopyIcon size={12} />}{done ? "Copied" : label}
    </button>
  );
}

function MessageDetail({ item, find, onResend }: { item: KafkaMessage; find?: string; onResend?: (item: KafkaMessage) => void }) {
  const [tab, setTab] = useState<"value" | "key" | "headers">("value");
  const [raw, setRaw] = useState(false);
  const whole = JSON.stringify({ partition: item.partition, offset: item.offset, timestamp: item.timestamp, key: item.key.text || null, headers: Object.fromEntries(item.headers.map((header) => [header.name, header.value])), value: item.value.kind === "json" ? JSON.parse(item.value.text) : item.value.text }, null, 2);
  const payload = tab === "key" ? item.key : item.value;
  return (
    <div className="space-y-3 border-t border-line bg-subtle/40 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" aria-label="Message parts" className="flex gap-1">
          {(["value", "key", "headers"] as const).map((id) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={cx("rounded-md px-2.5 py-1 text-xs font-medium", tab === id ? "bg-ink text-surface" : "text-muted hover:bg-subtle hover:text-ink")}>
              {id === "value" ? "Value" : id === "key" ? "Key" : `Headers (${item.headers.length})`}
            </button>
          ))}
        </div>
        {tab !== "headers" && payload.kind === "json" ? (
          <label className="ms-1 flex items-center gap-1.5 text-xs text-muted"><input type="checkbox" checked={raw} onChange={(event) => setRaw(event.target.checked)} />Plain text</label>
        ) : null}
        <div className="ms-auto flex flex-wrap gap-1.5">
          <CopyButton text={item.value.text} label="Copy value" />
          <CopyButton text={whole} label="Copy message" />
          {onResend ? <button type="button" className="btn btn-secondary px-2.5 py-1 text-xs" onClick={() => onResend(item)}><UploadIcon size={12} />Send a copy</button> : null}
        </div>
      </div>
      {tab === "headers" ? (
        item.headers.length ? (
          <table className="w-full text-start text-xs">
            <tbody className="divide-y divide-line">
              {item.headers.map((header, index) => <tr key={index}><td className="w-48 py-1.5 pe-3 align-top font-mono text-muted">{header.name}</td><td className="break-all py-1.5 font-mono text-ink"><Highlight text={header.value} find={find} /></td></tr>)}
            </tbody>
          </table>
        ) : <p className="text-xs text-muted">This message has no headers.</p>
      ) : (
        <div className="scrollbar-thin max-h-[32rem] overflow-auto rounded-lg border border-line bg-surface p-3">
          {payload.kind === "empty" ? <p className="text-xs text-muted">{tab === "key" ? "No key." : "No value (a tombstone, on a compacted topic)."}</p>
            : payload.kind === "json" && !raw ? <JsonView text={payload.text} find={find} />
            : <pre className="whitespace-pre-wrap break-all font-mono text-[12px] leading-relaxed text-ink"><Highlight text={payload.text} find={find} /></pre>}
        </div>
      )}
      <p className="text-[11px] text-faint">
        Partition {item.partition} · offset {item.offset} · {exactTime(item.timestamp)} · value {kindLook[item.value.kind]}, {bytes(item.value.size)}
        {item.value.nested ? " · the value was JSON inside a JSON string, shown unwrapped" : ""}
        {item.value.truncated ? " · cut for display: copy shows only what is shown" : ""}
        {item.value.kind === "binary" ? " · shown as base64" : ""}
      </p>
    </div>
  );
}

/**
 * The messages in a topic. Each read uses a consumer group of its own that commits nothing and is deleted after, so it never moves an
 * application's offsets. Live follows new messages every two seconds.
 */
export function Messages({ token, cluster, topic, partitions, masked, preset, onResend }: {
  token: string;
  cluster: string;
  topic: string;
  partitions: number[];
  masked: boolean;
  preset?: BrowsePreset;
  onResend?: (item: KafkaMessage) => void;
}) {
  const [mode, setMode] = useState<Exclude<KafkaBrowseMode, "after">>("newest");
  const [partition, setPartition] = useState<string>("all");
  const [offset, setOffset] = useState("0");
  const [time, setTime] = useState(() => localInput(Date.now() - 3600_000));
  const [limit, setLimit] = useState(50);
  const [filter, setFilter] = useState("");
  const [scan, setScan] = useState(1000);
  const [items, setItems] = useState<KafkaMessage[]>([]);
  const [meta, setMeta] = useState<Omit<KafkaBrowseResult, "messages" | "topic"> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [live, setLive] = useState(false);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const cursor = useRef<Record<string, number>>({});
  const applied = useRef<string>("");
  const [shownFilter, setShownFilter] = useState("");

  async function read(next?: { mode: Exclude<KafkaBrowseMode, "after">; partition?: number; offset?: number }) {
    const chosenMode = next?.mode ?? mode;
    const chosenPartition = next ? next.partition : partition === "all" ? undefined : Number(partition);
    setLoading(true);
    setError("");
    setLive(false);
    try {
      const result = await browseKafka(token, {
        cluster, topic, mode: chosenMode, limit,
        ...(chosenPartition !== undefined ? { partition: chosenPartition } : {}),
        ...(chosenMode === "offset" ? { offset: next?.offset ?? Number(offset) } : {}),
        ...(chosenMode === "timestamp" ? { timestamp: new Date(time).getTime() } : {}),
        ...(filter.trim() ? { filter: filter.trim(), scan } : {}),
      });
      cursor.current = result.cursor;
      setItems(result.messages);
      setMeta(result);
      setShownFilter(filter.trim());
      setOpen(result.messages.length === 1 ? new Set([idOf(result.messages[0])]) : new Set());
      setFresh(new Set());
    } catch (reason) {
      setError(message(reason, "The messages could not be read."));
    } finally {
      setLoading(false);
    }
  }

  // A new topic starts with the newest messages.
  useEffect(() => {
    setItems([]); setMeta(null); setOpen(new Set()); setLive(false); setFilter(""); setShownFilter(""); cursor.current = {};
    setMode("newest"); setPartition("all");
    void read({ mode: "newest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cluster, topic]);

  // A preset (for example "show messages from this group's committed offset") reads straight away.
  useEffect(() => {
    if (!preset || applied.current === String(preset.nonce)) return;
    applied.current = String(preset.nonce);
    setMode(preset.mode === "after" ? "newest" : preset.mode);
    setPartition(preset.partition === undefined ? "all" : String(preset.partition));
    if (preset.offset !== undefined) setOffset(String(preset.offset));
    void read({ mode: preset.mode === "after" ? "newest" : preset.mode, partition: preset.partition, offset: preset.offset });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preset?.nonce]);

  // Live: every two seconds, what arrived since the last read, newest on top.
  useEffect(() => {
    if (!live) return;
    let stopped = false;
    let busy = false;
    const tick = async () => {
      if (busy || stopped) return;
      busy = true;
      try {
        const result = await browseKafka(token, { cluster, topic, mode: "after", limit: 500, cursor: cursor.current, ...(partition !== "all" ? { partition: Number(partition) } : {}), ...(shownFilter ? { filter: shownFilter, scan: 5000 } : {}) });
        if (stopped) return;
        cursor.current = result.cursor;
        if (result.messages.length) {
          const arrived = [...result.messages].sort((a, b) => b.timestamp - a.timestamp || b.offset - a.offset);
          setItems((current) => [...arrived, ...current].slice(0, liveCap));
          setFresh(new Set(arrived.map(idOf)));
        }
        setError("");
      } catch (reason) {
        if (!stopped) { setError(message(reason, "Live stopped: the cluster did not answer.")); setLive(false); }
      } finally {
        busy = false;
      }
    };
    void tick();
    const timer = window.setInterval(tick, 2000);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [live, token, cluster, topic, partition, shownFilter]);

  function toggle(id: string) {
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function download() {
    const data = items.map((item) => ({ partition: item.partition, offset: item.offset, timestamp: new Date(item.timestamp).toISOString(), key: item.key.text || null, headers: Object.fromEntries(item.headers.map((header) => [header.name, header.value])), value: item.value.kind === "json" ? JSON.parse(item.value.text) : item.value.text }));
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${cluster}-${topic}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  const modeHint = modes.find((item) => item.id === mode)?.hint;
  return (
    <div className="space-y-3">
      <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void read(); }}>
        <div className="flex flex-wrap items-end gap-2">
          <div role="radiogroup" aria-label="Read from" className="flex rounded-lg border border-line-strong bg-surface p-0.5">
            {modes.map((item) => (
              <button key={item.id} type="button" role="radio" aria-checked={mode === item.id} title={item.hint} onClick={() => setMode(item.id)} className={cx("rounded-md px-2.5 py-1.5 text-xs font-medium", mode === item.id ? "bg-ink text-surface" : "text-muted hover:text-ink")}>{item.label}</button>
            ))}
          </div>
          {mode === "offset" ? <label className="text-xs text-muted">Offset<input className="input mt-0.5 w-28 py-1.5 font-mono text-xs" inputMode="numeric" value={offset} onChange={(event) => setOffset(event.target.value.replace(/\D/g, ""))} /></label> : null}
          {mode === "timestamp" ? <label className="text-xs text-muted">From<input type="datetime-local" className="input mt-0.5 py-1.5 text-xs" value={time} onChange={(event) => setTime(event.target.value)} /></label> : null}
          <label className="text-xs text-muted">Partition
            <select className="input mt-0.5 w-28 py-1.5 text-xs" value={partition} onChange={(event) => setPartition(event.target.value)}>
              <option value="all">All ({partitions.length})</option>
              {partitions.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>
          <label className="text-xs text-muted">Show
            <select className="input mt-0.5 w-24 py-1.5 text-xs" value={limit} onChange={(event) => setLimit(Number(event.target.value))}>
              {[20, 50, 100, 250, 500].map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>
          <label className="min-w-48 flex-1 text-xs text-muted">Contains
            <span className="relative mt-0.5 block">
              <SearchIcon size={13} className="pointer-events-none absolute start-2.5 top-1/2 -translate-y-1/2 text-faint" />
              <input className="input mt-0 py-1.5 ps-8 font-mono text-xs" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder='key, value or header text, e.g. "orderId":"o-1' spellCheck={false} />
            </span>
          </label>
          {filter.trim() ? (
            <label className="text-xs text-muted" title="How many messages to look through in each partition">Look through
              <select className="input mt-0.5 w-28 py-1.5 text-xs" value={scan} onChange={(event) => setScan(Number(event.target.value))}>
                {[500, 1000, 5000, 10000].map((item) => <option key={item} value={item}>{item.toLocaleString()}</option>)}
              </select>
            </label>
          ) : null}
          <button type="submit" className="btn btn-primary py-1.5" disabled={loading}>{loading ? <Spinner size={13} /> : <SearchIcon size={13} />}Read</button>
          <button type="button" className={cx("btn py-1.5", live ? "bg-red-600 text-white hover:bg-red-700" : "btn-secondary")} onClick={() => setLive((current) => !current)} title="Show new messages as they arrive">
            {live ? <><span className="size-2 animate-pulse rounded-full bg-white" /><PauseIcon size={13} />Stop live</> : <><PlayIcon size={13} />Live</>}
          </button>
        </div>
        <p className="text-xs text-muted">{modeHint} Reading uses a throwaway consumer group, so applications' offsets never move.{masked ? " Personal data is masked on this cluster." : ""}</p>
      </form>

      {error ? <p role="alert" className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 ring-1 ring-red-200 ring-inset dark:bg-red-950/50 dark:text-red-300 dark:ring-red-900"><InfoIcon size={15} className="mt-0.5 shrink-0" />{error}</p> : null}

      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-subtle/60 px-4 py-2 text-xs text-muted">
          <span className="font-medium text-ink">{items.length} message{items.length === 1 ? "" : "s"}</span>
          {meta ? <span>looked through {meta.scanned.toLocaleString()} in {meta.tookMs} ms</span> : null}
          {meta?.timedOut ? <span className="text-amber-700 dark:text-amber-300">stopped at the time limit: some partitions were not read to the end</span> : null}
          {meta && meta.masked > 0 ? <span>{meta.masked} value{meta.masked === 1 ? "" : "s"} masked</span> : null}
          {live ? <span className="flex items-center gap-1.5 text-red-600 dark:text-red-400"><span className="size-1.5 animate-pulse rounded-full bg-red-500" />Live: new messages appear on top</span> : null}
          <div className="ms-auto flex gap-1">
            {items.length ? <button type="button" className="btn btn-ghost px-2 py-1 text-xs" onClick={() => setOpen(open.size ? new Set() : new Set(items.slice(0, 50).map(idOf)))}>{open.size ? "Fold all" : "Unfold all"}</button> : null}
            {items.length ? <button type="button" className="btn btn-ghost px-2 py-1 text-xs" onClick={download}>Download JSON</button> : null}
          </div>
        </div>
        {loading && !items.length ? <p className="flex items-center gap-2 px-4 py-6 text-sm text-muted"><Spinner size={14} />Reading…</p> : null}
        {!loading && !items.length ? <p className="px-4 py-8 text-center text-sm text-muted">{meta ? (shownFilter ? `No message contains "${shownFilter}" in what was looked through.` : "No messages here. The topic may be empty, or retention has removed them.") : "Choose where to read from and press Read."}</p> : null}
        {items.length ? (
          <div className="scrollbar-thin max-h-[70vh] overflow-auto">
            <table className="w-full table-fixed text-start text-xs">
              <thead className="sticky top-0 z-10 bg-surface text-[11px] uppercase tracking-wide text-faint shadow-[0_1px_0_var(--color-line)]">
                <tr>
                  <th className="w-8" />
                  <th className="w-40 px-2 py-2 text-start font-semibold">Time</th>
                  <th className="w-24 px-2 py-2 text-start font-semibold">Partition · offset</th>
                  <th className="hidden w-48 px-2 py-2 text-start font-semibold md:table-cell">Key</th>
                  <th className="px-2 py-2 text-start font-semibold">Value</th>
                  <th className="hidden w-20 px-2 py-2 text-end font-semibold sm:table-cell">Size</th>
                </tr>
              </thead>
              {items.map((item) => {
                const id = idOf(item);
                const expanded = open.has(id);
                return (
                  <tbody key={id} className={cx("border-b border-line", fresh.has(id) && "animate-[pulse_1.5s_ease-out_1] bg-brand-50/60 dark:bg-brand-950/20")}>
                    <tr className={cx("cursor-pointer hover:bg-subtle/60", expanded && "bg-subtle/60")} onClick={() => toggle(id)}>
                      <td className="px-2 py-2 text-faint"><ChevronIcon size={13} className={cx("transition", !expanded && "-rotate-90")} /></td>
                      <td className="px-2 py-2 text-muted" title={exactTime(item.timestamp)}><span className="block truncate text-ink">{new Date(item.timestamp).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span><span className="block truncate text-[11px]">{relative(item.timestamp)}</span></td>
                      <td className="px-2 py-2 font-mono text-muted">{item.partition} · <span className="text-ink">{item.offset}</span></td>
                      <td className="hidden truncate px-2 py-2 font-mono text-muted md:table-cell" title={item.key.text}>{item.key.kind === "empty" ? <span className="text-faint">–</span> : <Highlight text={item.key.text} find={shownFilter} />}</td>
                      <td className="px-2 py-2"><span className="flex min-w-0 items-center gap-1.5"><span className={cx("shrink-0 rounded px-1 text-[10px] font-semibold", item.value.kind === "json" ? "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300" : item.value.kind === "binary" ? "bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-300" : "bg-subtle text-muted")}>{kindLook[item.value.kind]}</span><span className="truncate font-mono text-ink"><Highlight text={preview(item).slice(0, 400)} find={shownFilter} /></span></span></td>
                      <td className="hidden px-2 py-2 text-end text-muted sm:table-cell">{bytes(item.value.size)}</td>
                    </tr>
                    {expanded ? <tr><td colSpan={6} className="p-0"><MessageDetail item={item} find={shownFilter} onResend={onResend} /></td></tr> : null}
                  </tbody>
                );
              })}
            </table>
          </div>
        ) : null}
      </div>
    </div>
  );
}
