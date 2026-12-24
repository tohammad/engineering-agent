import { useCallback, useEffect, useState } from "react";

import { loadKafkaTopic, sendKafkaMessage, type KafkaCluster, type KafkaMessage, type KafkaTopicDetail, type KafkaTopicSummary } from "../../api";
import { cx } from "../../shared/lib";
import { AlertIcon, CheckIcon, InfoIcon, PlusIcon, Spinner, UploadIcon, XIcon } from "../../shared/ui/Icons";
import { compact, configValue, groupState, keySettings, lagTone, relative } from "./format";
import { Messages, type BrowsePreset } from "./Messages";

type Tab = "messages" | "consumers" | "partitions" | "settings" | "about" | "send";
const message = (reason: unknown, fallback: string) => (reason instanceof Error ? reason.message : fallback);

function Stat({ label, value, tone, title }: { label: string; value: string; tone?: string; title?: string }) {
  return (
    <div className="min-w-0" title={title}>
      <p className="text-[11px] font-medium uppercase tracking-wide text-faint">{label}</p>
      <p className={cx("truncate text-lg font-semibold tabular-nums text-ink", tone)}>{value}</p>
    </div>
  );
}

/** A bar of how far each partition is behind: full when the group has read nothing of what is there. */
function LagBar({ lag, high }: { lag: number; high: number }) {
  const share = high > 0 ? Math.min(1, lag / high) : 0;
  return <span className="block h-1.5 w-full overflow-hidden rounded-full bg-subtle"><span className={cx("block h-full rounded-full", lag === 0 ? "bg-emerald-500" : lag < 100 ? "bg-amber-400" : "bg-red-500")} style={{ width: `${lag === 0 ? 100 : Math.max(4, share * 100)}%` }} /></span>;
}

function Consumers({ detail, onOpenGroup, onShowFrom }: { detail: KafkaTopicDetail; onOpenGroup: (id: string) => void; onShowFrom: (partition: number, offset: number) => void }) {
  if (!detail.groups.length) return <p className="card px-5 py-6 text-sm text-muted">No consumer group has committed an offset on this topic. If something reads it without committing (or with another tool), it does not show here.</p>;
  return (
    <div className="space-y-3">
      {detail.groups.map((group) => {
        const state = groupState(group.state);
        return (
          <section key={group.groupId} className="card overflow-hidden">
            <header className="flex flex-wrap items-center gap-3 border-b border-line bg-subtle/60 px-4 py-2.5">
              <span className={cx("size-2.5 rounded-full", state.dot)} title={state.hint} />
              <button type="button" className="min-w-0 truncate font-mono text-sm font-medium text-ink hover:underline" onClick={() => onOpenGroup(group.groupId)}>{group.groupId}</button>
              <span className="text-xs text-muted">{group.members ? `${state.label} · ${group.members} member${group.members === 1 ? "" : "s"}` : state.label}</span>
              <span className={cx("ms-auto text-sm font-semibold tabular-nums", lagTone(group.lag))}>{group.lag.toLocaleString()} behind</span>
            </header>
            <table className="w-full table-fixed text-start text-xs">
              <colgroup><col className="w-24" /><col className="w-32" /><col className="w-24" /><col className="w-20" /><col className="hidden sm:table-column" /><col className="hidden w-1/4 md:table-column" /></colgroup>
              <thead className="text-[11px] uppercase tracking-wide text-faint"><tr><th className="px-4 py-1.5 text-start font-semibold">Partition</th><th className="px-2 py-1.5 text-end font-semibold">Committed</th><th className="px-2 py-1.5 text-end font-semibold">End</th><th className="px-2 py-1.5 text-end font-semibold">Lag</th><th className="hidden px-2 py-1.5 sm:table-cell" /><th className="hidden px-4 py-1.5 text-start font-semibold md:table-cell">Read by</th></tr></thead>
              <tbody className="divide-y divide-line">
                {group.partitions.map((item) => (
                  <tr key={item.partition}>
                    <td className="px-4 py-1.5 font-mono">{item.partition}</td>
                    <td className="px-2 py-1.5 text-end font-mono">{item.committed < 0 ? <span className="text-faint" title="This group has not committed an offset on this partition.">not committed</span> : <button type="button" className="text-brand-700 hover:underline dark:text-brand-500" title="Show the messages this group has not read yet" onClick={() => onShowFrom(item.partition, item.committed)}>{item.committed.toLocaleString()}</button>}</td>
                    <td className="px-2 py-1.5 text-end font-mono text-muted">{item.high.toLocaleString()}</td>
                    <td className={cx("px-2 py-1.5 text-end font-mono font-semibold", lagTone(item.lag))}>{item.committed < 0 ? "–" : item.lag.toLocaleString()}</td>
                    <td className="hidden px-2 py-1.5 sm:table-cell">{item.committed < 0 ? null : <LagBar lag={item.lag} high={item.high} />}</td>
                    <td className="hidden truncate px-4 py-1.5 font-mono text-muted md:table-cell">{item.member ?? <span className="text-faint">–</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        );
      })}
      <p className="text-xs text-muted">Click a committed offset to see the messages that group has not read yet.</p>
    </div>
  );
}

function Partitions({ detail }: { detail: KafkaTopicDetail }) {
  const max = Math.max(1, ...detail.partitions.map((item) => item.messages));
  return (
    <div className="card overflow-hidden">
      <table className="w-full text-start text-xs">
        <thead className="border-b border-line bg-subtle/60 text-[11px] uppercase tracking-wide text-faint"><tr><th className="px-4 py-2 text-start font-semibold">Partition</th><th className="px-2 py-2 text-start font-semibold">Leader</th><th className="px-2 py-2 text-start font-semibold">Replicas</th><th className="px-2 py-2 text-start font-semibold">In sync</th><th className="px-2 py-2 text-end font-semibold">First offset</th><th className="px-2 py-2 text-end font-semibold">End offset</th><th className="px-4 py-2 text-end font-semibold">Messages</th></tr></thead>
        <tbody className="divide-y divide-line">
          {detail.partitions.map((item) => {
            const under = item.isr.length < item.replicas.length;
            return (
              <tr key={item.partition}>
                <td className="px-4 py-2 font-mono">{item.partition}</td>
                <td className={cx("px-2 py-2 font-mono", item.leader < 0 && "font-semibold text-red-600")}>{item.leader < 0 ? "none" : item.leader}</td>
                <td className="px-2 py-2 font-mono text-muted">{item.replicas.join(", ")}</td>
                <td className={cx("px-2 py-2 font-mono", under ? "font-semibold text-amber-700 dark:text-amber-300" : "text-muted")} title={under ? "Fewer replicas are in sync than there are replicas." : undefined}>{item.isr.join(", ")}{under ? " ⚠" : ""}</td>
                <td className="px-2 py-2 text-end font-mono text-muted">{item.low.toLocaleString()}</td>
                <td className="px-2 py-2 text-end font-mono text-muted">{item.high.toLocaleString()}</td>
                <td className="px-4 py-2 text-end"><span className="flex items-center justify-end gap-2"><span className="hidden h-1.5 w-20 overflow-hidden rounded-full bg-subtle sm:block"><span className="block h-full rounded-full bg-brand-500" style={{ width: `${(item.messages / max) * 100}%` }} /></span><span className="font-mono tabular-nums">{item.messages.toLocaleString()}</span></span></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="border-t border-line px-4 py-2 text-[11px] text-faint">Messages = end offset minus first offset. With compaction or transactions it is the most there can be.</p>
    </div>
  );
}

function Settings({ detail }: { detail: KafkaTopicDetail }) {
  const [all, setAll] = useState(false);
  if (!detail.config.length) return <p className="card px-5 py-6 text-sm text-muted">The cluster did not return this topic's settings (the account may not be allowed to read them).</p>;
  const important = detail.config.filter((item) => keySettings[item.name]);
  const changed = detail.config.filter((item) => !item.isDefault && !keySettings[item.name]);
  const rest = detail.config.filter((item) => item.isDefault && !keySettings[item.name]);
  const row = (item: KafkaTopicDetail["config"][number]) => (
    <tr key={item.name}>
      <td className="px-4 py-2 align-top"><span className="font-mono text-ink">{item.name}</span>{keySettings[item.name] ? <span className="block text-[11px] text-muted">{keySettings[item.name]}</span> : null}</td>
      <td className="px-2 py-2 align-top"><span className="font-medium text-ink">{configValue(item.name, item.value)}</span>{item.value !== null && configValue(item.name, item.value) !== item.value ? <span className="block font-mono text-[11px] text-faint">{item.value}</span> : null}</td>
      <td className="px-4 py-2 text-end align-top">{item.isDefault ? <span className="text-faint">default</span> : <span className="chip border-brand-500/40 bg-brand-50 text-brand-700 dark:bg-brand-950/30 dark:text-brand-500">{item.source ?? "set"}</span>}</td>
    </tr>
  );
  return (
    <div className="card overflow-hidden">
      <table className="w-full text-start text-xs">
        <tbody className="divide-y divide-line">
          {important.map(row)}
          {changed.length ? <tr><td colSpan={3} className="bg-subtle/60 px-4 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-faint">Also set for this topic or broker</td></tr> : null}
          {changed.map(row)}
          {all ? rest.map(row) : null}
        </tbody>
      </table>
      <button type="button" className="w-full border-t border-line px-4 py-2 text-xs text-muted hover:bg-subtle/60" onClick={() => setAll((current) => !current)}>{all ? "Hide default settings" : `Show ${rest.length} default settings`}</button>
    </div>
  );
}

function About({ detail }: { detail: KafkaTopicDetail }) {
  const note = detail.note;
  if (!note) return <p className="card px-5 py-6 text-sm text-muted">No notes for this topic yet. Describe it under <span className="font-mono">topics:</span> in the application's kafka.yaml (what it means, who produces and consumes it, an example) and it shows here.</p>;
  return (
    <div className="card space-y-4 px-5 py-5 text-sm">
      {note.description ? <p className="leading-relaxed text-ink">{note.description}</p> : null}
      <div className="grid gap-4 md:grid-cols-2">
        <div><h3 className="section-title">Produced by</h3>{note.producers.length ? <ul className="mt-2 space-y-1.5">{note.producers.map((item) => <li key={item} className="rounded-md bg-subtle px-2.5 py-1.5 text-xs text-ink">{item}</li>)}</ul> : <p className="mt-2 text-xs text-muted">Nothing found that writes to it.</p>}</div>
        <div><h3 className="section-title">Consumed by</h3>{note.consumers.length ? <ul className="mt-2 space-y-1.5">{note.consumers.map((item) => <li key={item} className="rounded-md bg-subtle px-2.5 py-1.5 text-xs text-ink">{item}</li>)}</ul> : <p className="mt-2 text-xs text-muted">Nothing found that reads it.</p>}</div>
      </div>
      {note.key ? <p className="text-xs text-muted"><span className="font-semibold text-ink">Key: </span>{note.key}</p> : null}
      {note.aliases.length ? <p className="text-xs text-muted"><span className="font-semibold text-ink">Also named: </span>{note.aliases.join(", ")}</p> : null}
      {note.example ? <div><h3 className="section-title">Example message</h3><pre className="scrollbar-thin mt-2 max-h-72 overflow-auto rounded-lg border border-line bg-subtle p-3 font-mono text-[12px] text-ink">{(() => { try { return JSON.stringify(JSON.parse(note.example), null, 2); } catch { return note.example; } })()}</pre></div> : null}
    </div>
  );
}

export interface SendDraft {
  key: string;
  value: string;
  headers: Array<{ name: string; value: string }>;
  partition: string;
  nonce: number;
}

function Send({ token, cluster, detail, draft, onSent }: { token: string; cluster: KafkaCluster; detail: KafkaTopicDetail; draft?: SendDraft; onSent: () => void }) {
  const example = detail.note?.example ? (() => { try { return JSON.stringify(JSON.parse(detail.note!.example!), null, 2); } catch { return detail.note!.example!; } })() : "";
  const [key, setKey] = useState("");
  const [value, setValue] = useState(example);
  const [headers, setHeaders] = useState<Array<{ name: string; value: string }>>([]);
  const [partition, setPartition] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState<{ partition: number; offset: number } | null>(null);

  useEffect(() => {
    if (!draft) return;
    setKey(draft.key); setValue(draft.value); setHeaders(draft.headers); setPartition(draft.partition); setSent(null);
  }, [draft?.nonce]);

  let jsonProblem = "";
  if (/^\s*[[{]/.test(value)) { try { JSON.parse(value); } catch (reason) { jsonProblem = message(reason, "Not valid JSON."); } }

  if (!cluster.produce) return <p className="card px-5 py-6 text-sm text-muted">Sending is switched off for {cluster.label}. To allow it, set <span className="font-mono">produce: true</span> for the cluster in kafka.yaml.</p>;
  async function send() {
    setBusy(true); setError(""); setSent(null);
    try {
      const named = Object.fromEntries(headers.filter((item) => item.name.trim()).map((item) => [item.name.trim(), item.value]));
      const result = await sendKafkaMessage(token, { cluster: cluster.id, topic: detail.name, value, ...(key ? { key } : {}), ...(partition !== "" ? { partition: Number(partition) } : {}), ...(Object.keys(named).length ? { headers: named } : {}), ...(cluster.confirm ? { confirm } : {}) });
      setSent(result);
      setConfirm("");
      onSent();
    } catch (reason) {
      setError(message(reason, "The message was not sent."));
    } finally {
      setBusy(false);
    }
  }
  const ready = !busy && value.length > 0 && (!cluster.confirm || confirm.trim() === cluster.id);
  return (
    <div className="card space-y-4 px-5 py-5">
      <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 ring-1 ring-amber-200 ring-inset dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900"><AlertIcon size={14} className="mt-0.5 shrink-0" />Every consumer of {detail.name} on {cluster.label} will receive this message and act on it.{detail.groups.length ? ` ${detail.groups.length} group${detail.groups.length === 1 ? "" : "s"} read it: ${detail.groups.map((item) => item.groupId).join(", ")}.` : ""}</p>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_10rem]">
        <label className="field-label">Key <span className="font-normal text-faint">(optional; messages with the same key go to the same partition)</span><input className="input font-mono text-[13px]" value={key} onChange={(event) => setKey(event.target.value)} spellCheck={false} /></label>
        <label className="field-label">Partition<select className="input" value={partition} onChange={(event) => setPartition(event.target.value)}><option value="">Chosen by key</option>{detail.partitions.map((item) => <option key={item.partition} value={item.partition}>{item.partition}</option>)}</select></label>
      </div>
      <div>
        <div className="flex items-center justify-between"><span className="field-label">Value</span>{example ? <button type="button" className="text-xs text-brand-700 hover:underline dark:text-brand-500" onClick={() => setValue(example)}>Use the example</button> : null}</div>
        <textarea className={cx("input min-h-56 font-mono text-[12px] leading-relaxed", jsonProblem && "input-invalid")} value={value} onChange={(event) => setValue(event.target.value)} spellCheck={false} />
        {jsonProblem ? <p className="field-hint text-red-600">Looks like JSON but does not parse: {jsonProblem}</p> : null}
      </div>
      <div>
        <span className="field-label">Headers</span>
        <div className="mt-1.5 space-y-1.5">
          {headers.map((item, index) => (
            <div key={index} className="flex gap-2">
              <input className="input mt-0 w-48 font-mono text-xs" placeholder="name" value={item.name} onChange={(event) => setHeaders((current) => current.map((entry, at) => (at === index ? { ...entry, name: event.target.value } : entry)))} />
              <input className="input mt-0 flex-1 font-mono text-xs" placeholder="value" value={item.value} onChange={(event) => setHeaders((current) => current.map((entry, at) => (at === index ? { ...entry, value: event.target.value } : entry)))} />
              <button type="button" className="btn btn-ghost" aria-label="Remove header" onClick={() => setHeaders((current) => current.filter((_entry, at) => at !== index))}><XIcon size={13} /></button>
            </div>
          ))}
          <button type="button" className="btn btn-ghost px-2 py-1 text-xs" onClick={() => setHeaders((current) => [...current, { name: "", value: "" }])}><PlusIcon size={12} />Add header</button>
        </div>
      </div>
      {cluster.confirm ? <label className="field-label">Type <span className="font-mono">{cluster.id}</span> to confirm<input className="input max-w-xs font-mono" value={confirm} onChange={(event) => setConfirm(event.target.value)} placeholder={cluster.id} autoComplete="off" /></label> : null}
      {error ? <p role="alert" className="flex items-start gap-2 text-sm text-red-700 dark:text-red-300"><InfoIcon size={15} className="mt-0.5 shrink-0" />{error}</p> : null}
      {sent ? <p className="flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-300"><CheckIcon size={15} />Sent to partition {sent.partition} at offset {sent.offset}.</p> : null}
      <div className="flex justify-end"><button type="button" className="btn btn-primary" disabled={!ready} onClick={() => void send()}>{busy ? <Spinner size={14} /> : <UploadIcon size={14} />}Send to {cluster.label}</button></div>
    </div>
  );
}

/** One topic: what it is for, its messages, who reads it and how far behind they are, its partitions and settings, and sending to it. */
export function TopicDetail({ token, cluster, summary, onOpenGroup, onChanged }: { token: string; cluster: KafkaCluster; summary: KafkaTopicSummary; onOpenGroup: (id: string) => void; onChanged: () => void }) {
  const [detail, setDetail] = useState<KafkaTopicDetail | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<Tab>("messages");
  const [preset, setPreset] = useState<BrowsePreset>();
  const [draft, setDraft] = useState<SendDraft>();

  const load = useCallback(async (fresh = false) => {
    setLoading(true);
    try {
      setDetail(await loadKafkaTopic(token, cluster.id, summary.name, fresh));
      setError("");
    } catch (reason) {
      setError(message(reason, "The topic could not be loaded."));
    } finally {
      setLoading(false);
    }
  }, [token, cluster.id, summary.name]);
  useEffect(() => { setDetail(null); setTab("messages"); void load(); }, [load]);

  const totalLag = detail ? detail.groups.reduce((sum, item) => sum + item.lag, 0) : summary.lag;
  const tabs: Array<{ id: Tab; label: string; count?: number }> = [
    { id: "messages", label: "Messages" },
    { id: "consumers", label: "Consumers", count: detail?.groups.length ?? summary.groups.length },
    { id: "partitions", label: "Partitions", count: summary.partitions },
    { id: "settings", label: "Settings" },
    { id: "about", label: "About" },
    ...(cluster.produce ? [{ id: "send" as const, label: "Send" }] : []),
  ];

  function resend(item: KafkaMessage) {
    setDraft({ key: item.key.text, value: item.value.text, headers: item.headers, partition: "", nonce: Date.now() });
    setTab("send");
  }

  return (
    <div className="space-y-4">
      <section className="card px-5 py-4">
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="flex flex-wrap items-center gap-2 break-all font-mono text-lg font-semibold text-ink">{summary.name}{summary.internal ? <span className="chip">internal</span> : null}</h2>
            <p className="mt-1 text-sm leading-relaxed text-muted">{detail?.note?.description ?? (detail ? "No notes for this topic yet." : "")}</p>
          </div>
          <button type="button" className="btn btn-secondary px-2.5 py-1 text-xs" disabled={loading} onClick={() => { void load(true); onChanged(); }}>{loading ? <Spinner size={12} /> : null}Refresh</button>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-5">
          <Stat label="Messages" value={compact(detail ? detail.partitions.reduce((sum, item) => sum + item.messages, 0) : summary.messages)} title="End offset minus first offset, over all partitions" />
          <Stat label="Partitions" value={String(summary.partitions)} />
          <Stat label="Replicas" value={String(summary.replicationFactor)} tone={summary.underReplicated ? "text-amber-700 dark:text-amber-300" : undefined} title={summary.underReplicated ? `${summary.underReplicated} partition(s) under-replicated` : undefined} />
          <Stat label="Consumer groups" value={String(detail?.groups.length ?? summary.groups.length)} />
          <Stat label="Lag" value={compact(totalLag)} tone={lagTone(totalLag)} title="Messages not yet read, summed over every group and partition" />
        </div>
        {summary.offline ? <p className="mt-3 flex items-center gap-2 text-xs font-medium text-red-600"><AlertIcon size={13} />{summary.offline} partition{summary.offline === 1 ? " has" : "s have"} no leader: nothing can be written to or read from {summary.offline === 1 ? "it" : "them"}.</p> : null}
        {detail ? <p className="mt-3 text-[11px] text-faint">Updated {relative(detail.fetchedAt)}</p> : null}
      </section>

      {error ? <p role="alert" className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 ring-1 ring-red-200 ring-inset dark:bg-red-950/50 dark:text-red-300 dark:ring-red-900"><InfoIcon size={15} className="mt-0.5 shrink-0" />{error}</p> : null}

      <div role="tablist" aria-label="Topic views" className="scrollbar-thin flex gap-1 overflow-x-auto">
        {tabs.map((item) => (
          <button key={item.id} type="button" role="tab" aria-selected={tab === item.id} onClick={() => setTab(item.id)} className={cx("flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition", tab === item.id ? "bg-ink text-surface" : "text-muted hover:bg-subtle hover:text-ink")}>
            {item.label}{item.count !== undefined ? <span className={cx("rounded px-1.5 text-[11px]", tab === item.id ? "bg-surface/20" : "bg-subtle")}>{item.count}</span> : null}
          </button>
        ))}
      </div>

      {/* Messages stays mounted, so moving to another tab and back keeps what was read and a live view running. */}
      <div hidden={tab !== "messages"}>
        <Messages token={token} cluster={cluster.id} topic={summary.name} partitions={Array.from({ length: summary.partitions }, (_item, index) => index)} masked={cluster.mask} preset={preset} onResend={cluster.produce ? resend : undefined} />
      </div>
      {tab === "consumers" ? (detail ? <Consumers detail={detail} onOpenGroup={onOpenGroup} onShowFrom={(partition, offset) => { setPreset({ mode: "offset", partition, offset, nonce: Date.now() }); setTab("messages"); }} /> : <p className="flex items-center gap-2 text-sm text-muted"><Spinner size={14} />Loading…</p>) : null}
      {tab === "partitions" ? (detail ? <Partitions detail={detail} /> : <p className="flex items-center gap-2 text-sm text-muted"><Spinner size={14} />Loading…</p>) : null}
      {tab === "settings" ? (detail ? <Settings detail={detail} /> : <p className="flex items-center gap-2 text-sm text-muted"><Spinner size={14} />Loading…</p>) : null}
      {tab === "about" ? (detail ? <About detail={detail} /> : <p className="flex items-center gap-2 text-sm text-muted"><Spinner size={14} />Loading…</p>) : null}
      {tab === "send" && detail ? <Send token={token} cluster={cluster} detail={detail} draft={draft} onSent={() => { void load(true); onChanged(); }} /> : null}
    </div>
  );
}
