import { useCallback, useEffect, useMemo, useState } from "react";

import { loadKafka, loadKafkaOverview, type KafkaCluster, type KafkaOverview, type KafkaTopicNote } from "../../api";
import { cx } from "../../shared/lib";
import { AlertIcon, InfoIcon, LockIcon, SearchIcon, ShieldIcon, Spinner } from "../../shared/ui/Icons";
import { compact, lagTone, relative } from "./format";
import { Groups } from "./Groups";
import { TopicDetail } from "./TopicDetail";

type Section = "topics" | "groups" | "brokers";
const clusterKey = "engineering-agent-kafka-cluster";
const message = (reason: unknown, fallback: string) => (reason instanceof Error ? reason.message : fallback);

/** The place the address names: #kafka/<cluster>/topic/<name> or #kafka/<cluster>/group/<id>. */
function fromHash(hash: string): { cluster?: string; topic?: string; group?: string } {
  const parts = hash.replace(/^#kafka\/?/, "").split("/").map((part) => { try { return decodeURIComponent(part); } catch { return part; } });
  if (!parts[0]) return {};
  if (parts[1] === "topic" && parts[2]) return { cluster: parts[0], topic: parts.slice(2).join("/") };
  if (parts[1] === "group" && parts[2]) return { cluster: parts[0], group: parts.slice(2).join("/") };
  return { cluster: parts[0] };
}

function toHash(cluster: string, place?: { topic?: string; group?: string }) {
  const base = `#kafka/${encodeURIComponent(cluster)}`;
  if (place?.topic) return `${base}/topic/${encodeURIComponent(place.topic)}`;
  if (place?.group) return `${base}/group/${encodeURIComponent(place.group)}`;
  return base;
}

function Tile({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: string }) {
  return (
    <div className="card px-4 py-3" title={hint}>
      <p className="text-[11px] font-medium uppercase tracking-wide text-faint">{label}</p>
      <p className={cx("mt-0.5 text-2xl font-semibold tabular-nums text-ink", tone)}>{value}</p>
    </div>
  );
}

/**
 * Kafka: the clusters an application lists, their topics and consumer groups, and the messages in a topic. Reading never touches an
 * application's consumer groups. Sending is offered only where a cluster allows it.
 */
export function Kafka({ token, applicationName }: { token: string; applicationName: string }) {
  const [clusters, setClusters] = useState<KafkaCluster[]>([]);
  const [notes, setNotes] = useState<KafkaTopicNote[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [setupError, setSetupError] = useState("");
  const initial = fromHash(window.location.hash);
  const [clusterId, setClusterId] = useState(() => initial.cluster ?? sessionStorage.getItem(clusterKey) ?? "");
  const [overview, setOverview] = useState<KafkaOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [section, setSection] = useState<Section>(initial.group ? "groups" : "topics");
  const [topic, setTopic] = useState(initial.topic ?? "");
  const [group, setGroup] = useState(initial.group ?? "");
  const [search, setSearch] = useState("");
  const [showInternal, setShowInternal] = useState(false);
  const [sort, setSort] = useState<"name" | "messages" | "lag">("name");
  const [auto, setAuto] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        const data = await loadKafka(token);
        setClusters(data.clusters);
        setNotes(data.topics);
        setClusterId((current) => (data.clusters.some((item) => item.id === current) ? current : (data.clusters.find((item) => item.ready) ?? data.clusters[0])?.id ?? ""));
      } catch (reason) {
        setSetupError(message(reason, "Kafka could not be loaded."));
      } finally {
        setLoaded(true);
      }
    })();
  }, [token]);

  const cluster = clusters.find((item) => item.id === clusterId);

  const refresh = useCallback(async (fresh = false) => {
    if (!cluster?.ready) return;
    setLoading(true);
    try {
      setOverview(await loadKafkaOverview(token, cluster.id, fresh));
      setError("");
    } catch (reason) {
      setError(message(reason, "The cluster did not answer."));
    } finally {
      setLoading(false);
    }
  }, [token, cluster?.id, cluster?.ready]);

  useEffect(() => {
    setOverview(null);
    setError("");
    if (cluster) sessionStorage.setItem(clusterKey, cluster.id);
    void refresh();
  }, [cluster?.id, refresh]);

  useEffect(() => {
    if (!auto) return;
    const timer = window.setInterval(() => void refresh(true), 15000);
    return () => window.clearInterval(timer);
  }, [auto, refresh]);

  // Keep the address on what is shown, so it can be shared and back returns here.
  useEffect(() => {
    if (!clusterId) return;
    const next = toHash(clusterId, section === "topics" && topic ? { topic } : section === "groups" && group ? { group } : undefined);
    if (window.location.hash !== next) window.history.replaceState(null, "", next);
  }, [clusterId, section, topic, group]);

  const noteByName = useMemo(() => new Map(notes.map((item) => [item.name, item])), [notes]);
  const topics = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (overview?.topics ?? [])
      .filter((item) => (showInternal || !item.internal) && (!needle || item.name.toLowerCase().includes(needle) || (item.note && noteByName.get(item.note)?.description?.toLowerCase().includes(needle))))
      .sort((a, b) => (sort === "messages" ? b.messages - a.messages : sort === "lag" ? b.lag - a.lag : 0) || a.name.localeCompare(b.name));
  }, [overview, search, showInternal, sort, noteByName]);
  const current = overview?.topics.find((item) => item.name === topic) ?? (topic ? undefined : topics[0]);
  const hiddenInternal = (overview?.topics ?? []).filter((item) => item.internal).length;

  if (!loaded) return <p className="flex items-center gap-2 text-sm text-muted"><Spinner size={14} />Loading Kafka…</p>;
  if (setupError || clusters.length === 0) {
    return (
      <div className="card space-y-2 px-5 py-5 text-sm text-muted">
        <p className="font-medium text-ink">No Kafka clusters are set up{applicationName ? ` for ${applicationName}` : ""}.</p>
        <p>{setupError || "Add a kafka.yaml to the application's folder in agent-config, listing its clusters (and, if you like, notes on each topic), then restart the listener."}</p>
      </div>
    );
  }

  const totals = overview ? {
    messages: overview.topics.filter((item) => !item.internal).reduce((sum, item) => sum + item.messages, 0),
    lag: overview.groups.reduce((sum, item) => sum + item.lag, 0),
    behind: overview.groups.filter((item) => item.lag > 0).length,
    active: overview.groups.filter((item) => item.state === "Stable").length,
    under: overview.topics.reduce((sum, item) => sum + item.underReplicated, 0),
    offline: overview.topics.reduce((sum, item) => sum + item.offline, 0),
  } : null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight">Kafka</h1>
          <p className="mt-1 max-w-3xl text-sm text-muted">Topics, consumer groups and messages{applicationName ? ` of ${applicationName}` : ""}. Reading uses a throwaway consumer group, so the applications' offsets never move.</p>
        </div>
        <div role="radiogroup" aria-label="Cluster" className="flex flex-wrap gap-1 rounded-xl border border-line bg-surface p-1">
          {clusters.map((item) => (
            <button key={item.id} type="button" role="radio" aria-checked={item.id === clusterId} onClick={() => { setClusterId(item.id); setTopic(""); setGroup(""); }} title={item.ready ? item.description : `Not set up: add ${item.missing.join(", ")} to backend/.env`} className={cx("flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium transition", item.id === clusterId ? "bg-ink text-surface" : "text-muted hover:bg-subtle hover:text-ink")}>
              <span className={cx("size-2 rounded-full", !item.ready ? "bg-line-strong" : item.id === clusterId && error ? "bg-red-500" : item.id === clusterId && overview ? "bg-emerald-500" : "bg-sky-400")} />
              {item.label}
              {item.mask ? <ShieldIcon size={12} aria-label="masks personal data" /> : null}
              {!item.produce ? <LockIcon size={11} aria-label="read only" className="opacity-60" /> : null}
            </button>
          ))}
        </div>
      </div>

      {cluster && !cluster.ready ? (
        <div className="card space-y-2 px-5 py-5 text-sm">
          <p className="flex items-center gap-2 font-medium text-ink"><AlertIcon size={15} className="text-amber-600" />{cluster.label} is not set up on this machine.</p>
          <p className="text-muted">Add {cluster.missing.map((name, index) => <span key={name}>{index ? ", " : ""}<span className="font-mono text-ink">{name}</span></span>)} to <span className="font-mono">backend/.env</span> and restart the listener. The values stay on the server; the browser never sees them.</p>
          {cluster.description ? <p className="text-muted">{cluster.description}</p> : null}
        </div>
      ) : null}

      {error ? (
        <div role="alert" className="flex flex-wrap items-start gap-3 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700 ring-1 ring-red-200 ring-inset dark:bg-red-950/50 dark:text-red-300 dark:ring-red-900">
          <InfoIcon size={16} className="mt-0.5 shrink-0" /><span className="min-w-0 flex-1">{error}</span>
          <button type="button" className="btn btn-secondary px-2.5 py-1 text-xs" onClick={() => void refresh(true)}>Try again</button>
        </div>
      ) : null}

      {cluster?.ready && !overview && !error ? <p className="flex items-center gap-2 text-sm text-muted"><Spinner size={14} />Connecting to {cluster.label}…</p> : null}

      {overview && totals ? (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Tile label="Brokers" value={String(overview.brokers.length)} hint={overview.brokers.map((item) => `${item.nodeId}${item.controller ? " (controller)" : ""}`).join(", ")} />
            <Tile label="Topics" value={String(overview.topics.length - hiddenInternal)} hint={hiddenInternal ? `${hiddenInternal} internal topics not counted` : undefined} />
            <Tile label="Messages" value={compact(totals.messages)} hint="Kept on the cluster now, over all topics" />
            <Tile label="Consumer groups" value={String(overview.groups.length)} hint={`${totals.active} with members reading now`} />
            <Tile label="Total lag" value={compact(totals.lag)} tone={lagTone(totals.lag)} hint={`${totals.behind} group(s) behind`} />
            <Tile label="Health" value={totals.offline ? "Offline" : totals.under ? "Degraded" : "Healthy"} tone={totals.offline ? "text-red-600" : totals.under ? "text-amber-700 dark:text-amber-300" : "text-emerald-700 dark:text-emerald-400"} hint={totals.offline ? `${totals.offline} partition(s) without a leader` : totals.under ? `${totals.under} partition(s) under-replicated` : "Every partition has a leader and all replicas in sync"} />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div role="tablist" aria-label="Kafka views" className="flex gap-1">
              {([["topics", "Topics"], ["groups", "Consumer groups"], ["brokers", "Brokers"]] as Array<[Section, string]>).map(([id, label]) => (
                <button key={id} type="button" role="tab" aria-selected={section === id} onClick={() => setSection(id)} className={cx("rounded-md px-3 py-1.5 text-sm font-medium transition", section === id ? "bg-ink text-surface" : "text-muted hover:bg-subtle hover:text-ink")}>{label}</button>
              ))}
            </div>
            <span className="ms-auto text-xs text-faint">Updated {relative(overview.fetchedAt)} · {overview.tookMs} ms</span>
            <label className="flex items-center gap-1.5 text-xs text-muted"><input type="checkbox" checked={auto} onChange={(event) => setAuto(event.target.checked)} />Every 15 s</label>
            <button type="button" className="btn btn-secondary px-2.5 py-1 text-xs" disabled={loading} onClick={() => void refresh(true)}>{loading ? <Spinner size={12} /> : null}Refresh</button>
          </div>

          {section === "topics" ? (
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
              <nav aria-label="Topics" className="card self-start overflow-hidden lg:sticky lg:top-4">
                <div className="space-y-2 border-b border-line px-3 py-3">
                  <span className="relative block"><SearchIcon size={13} className="pointer-events-none absolute start-2.5 top-1/2 -translate-y-1/2 text-faint" /><input className="input mt-0 py-1.5 ps-8 text-xs" placeholder="Topic name or description" value={search} onChange={(event) => setSearch(event.target.value)} /></span>
                  <div className="flex items-center gap-3 text-xs text-muted">
                    {hiddenInternal ? <label className="flex items-center gap-1.5"><input type="checkbox" checked={showInternal} onChange={(event) => setShowInternal(event.target.checked)} />Internal ({hiddenInternal})</label> : null}
                    <select className="ms-auto rounded-md border border-line bg-surface px-1.5 py-0.5 text-xs" value={sort} onChange={(event) => setSort(event.target.value as typeof sort)} aria-label="Sort"><option value="name">Name</option><option value="messages">Most messages</option><option value="lag">Most lag</option></select>
                  </div>
                </div>
                <ul className="scrollbar-thin max-h-[70vh] divide-y divide-line overflow-y-auto">
                  {topics.map((item) => {
                    const note = item.note ? noteByName.get(item.note) : undefined;
                    return (
                      <li key={item.name}>
                        <button type="button" onClick={() => setTopic(item.name)} aria-current={item.name === current?.name ? "true" : undefined} className={cx("w-full px-3 py-2.5 text-start hover:bg-subtle/60", item.name === current?.name && "bg-brand-50/60 dark:bg-brand-950/20")}>
                          <span className="flex items-center gap-2">
                            <span className="min-w-0 flex-1 truncate font-mono text-xs font-medium text-ink" title={item.name}>{item.name}</span>
                            {item.offline ? <span className="size-2 rounded-full bg-red-500" title="A partition has no leader" /> : item.underReplicated ? <span className="size-2 rounded-full bg-amber-400" title="Under-replicated" /> : null}
                            {item.lag > 0 ? <span className={cx("text-[11px] font-semibold tabular-nums", lagTone(item.lag))} title="Messages behind, over all groups">{compact(item.lag)} lag</span> : null}
                          </span>
                          {note?.description ? <span className="mt-0.5 line-clamp-2 text-[11px] text-muted">{note.description}</span> : null}
                          <span className="mt-0.5 block text-[11px] text-faint">{compact(item.messages)} msg · {item.partitions} part. · {item.groups.length ? `${item.groups.length} group${item.groups.length === 1 ? "" : "s"}` : "no consumers"}</span>
                        </button>
                      </li>
                    );
                  })}
                  {!topics.length ? <li className="px-4 py-6 text-center text-sm text-muted">{overview.topics.length ? "No topic matches." : "This cluster has no topics."}</li> : null}
                </ul>
              </nav>
              {current && cluster ? (
                <TopicDetail token={token} cluster={cluster} summary={current} onOpenGroup={(id) => { setGroup(id); setSection("groups"); }} onChanged={() => void refresh(true)} />
              ) : <p className="card px-5 py-6 text-sm text-muted">{topic ? `${cluster?.label} has no topic "${topic}".` : "Choose a topic."}</p>}
            </div>
          ) : null}

          {section === "groups" ? <Groups token={token} overview={overview} selected={group} onSelect={setGroup} onOpenTopic={(name) => { setTopic(name); setSection("topics"); }} /> : null}

          {section === "brokers" ? (
            <div className="card overflow-hidden">
              <table className="w-full text-start text-sm">
                <thead className="border-b border-line bg-subtle/60 text-[11px] uppercase tracking-wide text-faint"><tr><th className="px-4 py-2 text-start font-semibold">Node</th><th className="px-2 py-2 text-start font-semibold">Address</th><th className="px-4 py-2 text-start font-semibold">Role</th></tr></thead>
                <tbody className="divide-y divide-line">
                  {overview.brokers.map((broker) => (
                    <tr key={broker.nodeId}>
                      <td className="px-4 py-2 font-mono">{broker.nodeId}</td>
                      <td className="px-2 py-2 font-mono text-muted">{broker.host}:{broker.port}</td>
                      <td className="px-4 py-2">{broker.controller ? <span className="chip border-brand-500/40 bg-brand-50 text-brand-700 dark:bg-brand-950/30 dark:text-brand-500">controller</span> : <span className="text-muted">broker</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="border-t border-line px-4 py-2 text-xs text-muted">Cluster id <span className="font-mono">{overview.clusterId ?? "unknown"}</span> · security {overview.cluster.security}{overview.cluster.mask ? " · personal data masked" : ""}{overview.cluster.produce ? " · sending allowed" : " · read only"}</p>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
