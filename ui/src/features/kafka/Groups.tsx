import { useEffect, useMemo, useState } from "react";

import { loadKafkaGroup, type KafkaGroupDetail, type KafkaOverview } from "../../api";
import { cx } from "../../shared/lib";
import { InfoIcon, SearchIcon, Spinner } from "../../shared/ui/Icons";
import { compact, groupState, lagTone, relative } from "./format";

const message = (reason: unknown, fallback: string) => (reason instanceof Error ? reason.message : fallback);

function GroupDetail({ token, cluster, groupId, onOpenTopic }: { token: string; cluster: string; groupId: string; onOpenTopic: (topic: string) => void }) {
  const [detail, setDetail] = useState<KafkaGroupDetail | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  async function load(fresh = false) {
    setLoading(true);
    try { setDetail(await loadKafkaGroup(token, cluster, groupId, fresh)); setError(""); } catch (reason) { setError(message(reason, "The group could not be loaded.")); } finally { setLoading(false); }
  }
  useEffect(() => { setDetail(null); void load(); }, [token, cluster, groupId]);

  if (error) return <p role="alert" className="card flex items-start gap-2 px-5 py-4 text-sm text-red-700 dark:text-red-300"><InfoIcon size={15} className="mt-0.5 shrink-0" />{error}</p>;
  if (!detail) return <p className="card flex items-center gap-2 px-5 py-6 text-sm text-muted"><Spinner size={14} />Loading the group…</p>;
  const state = groupState(detail.state);
  const lag = detail.topics.reduce((sum, item) => sum + item.lag, 0);
  return (
    <div className="space-y-4">
      <section className="card px-5 py-4">
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="break-all font-mono text-lg font-semibold text-ink">{detail.groupId}</h2>
            <p className="mt-1 flex items-center gap-2 text-sm text-muted"><span className={cx("size-2.5 rounded-full", state.dot)} />{state.label}. {state.hint}</p>
          </div>
          <button type="button" className="btn btn-secondary px-2.5 py-1 text-xs" disabled={loading} onClick={() => void load(true)}>{loading ? <Spinner size={12} /> : null}Refresh</button>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
          <div><p className="text-[11px] font-medium uppercase tracking-wide text-faint">Members</p><p className="text-lg font-semibold text-ink">{detail.members.length}</p></div>
          <div><p className="text-[11px] font-medium uppercase tracking-wide text-faint">Topics</p><p className="text-lg font-semibold text-ink">{detail.topics.length}</p></div>
          <div><p className="text-[11px] font-medium uppercase tracking-wide text-faint">Lag</p><p className={cx("text-lg font-semibold", lagTone(lag))}>{lag.toLocaleString()}</p></div>
          <div><p className="text-[11px] font-medium uppercase tracking-wide text-faint">Assignment</p><p className="truncate text-lg font-semibold text-ink">{detail.protocol || "–"}</p></div>
        </div>
        <p className="mt-3 text-[11px] text-faint">Updated {relative(detail.fetchedAt)}</p>
      </section>

      {detail.members.length ? (
        <section className="card overflow-hidden">
          <h3 className="border-b border-line bg-subtle/60 px-4 py-2 text-sm font-semibold text-ink">Members</h3>
          <table className="w-full text-start text-xs">
            <thead className="text-[11px] uppercase tracking-wide text-faint"><tr><th className="px-4 py-1.5 text-start font-semibold">Client</th><th className="px-2 py-1.5 text-start font-semibold">Host</th><th className="px-4 py-1.5 text-start font-semibold">Reads</th></tr></thead>
            <tbody className="divide-y divide-line">
              {detail.members.map((member) => (
                <tr key={member.memberId}>
                  <td className="px-4 py-1.5 font-mono text-ink" title={member.memberId}>{member.clientId}</td>
                  <td className="px-2 py-1.5 font-mono text-muted">{member.clientHost.replace(/^\//, "")}</td>
                  <td className="px-4 py-1.5 font-mono text-muted">{Object.entries(member.assignment).map(([topic, partitions]) => `${topic} [${partitions.join(", ")}]`).join(" · ") || "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}

      {detail.topics.map((topic) => (
        <section key={topic.topic} className="card overflow-hidden">
          <header className="flex items-center gap-3 border-b border-line bg-subtle/60 px-4 py-2">
            <button type="button" className="truncate font-mono text-sm font-medium text-ink hover:underline" onClick={() => onOpenTopic(topic.topic)}>{topic.topic}</button>
            <span className={cx("ms-auto text-sm font-semibold tabular-nums", lagTone(topic.lag))}>{topic.lag.toLocaleString()} behind</span>
          </header>
          <table className="w-full text-start text-xs">
            <thead className="text-[11px] uppercase tracking-wide text-faint"><tr><th className="px-4 py-1.5 text-start font-semibold">Partition</th><th className="px-2 py-1.5 text-end font-semibold">Committed</th><th className="px-2 py-1.5 text-end font-semibold">End</th><th className="px-2 py-1.5 text-end font-semibold">Lag</th><th className="hidden px-4 py-1.5 text-start font-semibold md:table-cell">Read by</th></tr></thead>
            <tbody className="divide-y divide-line">
              {topic.partitions.map((item) => (
                <tr key={item.partition}>
                  <td className="px-4 py-1.5 font-mono">{item.partition}</td>
                  <td className="px-2 py-1.5 text-end font-mono">{item.committed < 0 ? <span className="text-faint">not committed</span> : item.committed.toLocaleString()}</td>
                  <td className="px-2 py-1.5 text-end font-mono text-muted">{item.high.toLocaleString()}</td>
                  <td className={cx("px-2 py-1.5 text-end font-mono font-semibold", lagTone(item.lag))}>{item.committed < 0 ? "–" : item.lag.toLocaleString()}</td>
                  <td className="hidden px-4 py-1.5 font-mono text-muted md:table-cell">{item.member ?? "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
      {!detail.topics.length ? <p className="card px-5 py-6 text-sm text-muted">This group has no committed offsets and no assigned partitions.</p> : null}
    </div>
  );
}

/** Every consumer group on the cluster, how far behind each is, and one group's members and lag per partition. */
export function Groups({ token, overview, selected, onSelect, onOpenTopic }: { token: string; overview: KafkaOverview; selected: string; onSelect: (id: string) => void; onOpenTopic: (topic: string) => void }) {
  const [search, setSearch] = useState("");
  const [hideEmpty, setHideEmpty] = useState(false);
  const [sort, setSort] = useState<"name" | "lag">("lag");
  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return overview.groups
      .filter((group) => (!needle || group.groupId.toLowerCase().includes(needle) || group.topics.some((topic) => topic.toLowerCase().includes(needle))) && (!hideEmpty || group.state !== "Empty"))
      .sort((a, b) => (sort === "lag" ? b.lag - a.lag || a.groupId.localeCompare(b.groupId) : a.groupId.localeCompare(b.groupId)));
  }, [overview.groups, search, hideEmpty, sort]);
  const current = overview.groups.find((group) => group.groupId === selected) ?? shown[0];

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
      <nav aria-label="Consumer groups" className="card self-start overflow-hidden">
        <div className="space-y-2 border-b border-line px-3 py-3">
          <span className="relative block"><SearchIcon size={13} className="pointer-events-none absolute start-2.5 top-1/2 -translate-y-1/2 text-faint" /><input className="input mt-0 py-1.5 ps-8 text-xs" placeholder="Group or topic" value={search} onChange={(event) => setSearch(event.target.value)} /></span>
          <div className="flex items-center gap-3 text-xs text-muted">
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={hideEmpty} onChange={(event) => setHideEmpty(event.target.checked)} />Hide groups with no members</label>
            <select className="ms-auto rounded-md border border-line bg-surface px-1.5 py-0.5 text-xs" value={sort} onChange={(event) => setSort(event.target.value as "name" | "lag")} aria-label="Sort"><option value="lag">Most behind</option><option value="name">Name</option></select>
          </div>
        </div>
        <ul className="scrollbar-thin max-h-[70vh] divide-y divide-line overflow-y-auto">
          {shown.map((group) => {
            const state = groupState(group.state);
            return (
              <li key={group.groupId}>
                <button type="button" onClick={() => onSelect(group.groupId)} aria-current={group.groupId === current?.groupId ? "true" : undefined} className={cx("flex w-full items-start gap-2.5 px-3 py-2.5 text-start hover:bg-subtle/60", group.groupId === current?.groupId && "bg-brand-50/60 dark:bg-brand-950/20")}>
                  <span className={cx("mt-1.5 size-2 shrink-0 rounded-full", state.dot)} title={state.label} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-mono text-xs font-medium text-ink" title={group.groupId}>{group.groupId}</span>
                    <span className="block truncate text-[11px] text-muted">{group.members ? `${state.label} · ${group.members} member${group.members === 1 ? "" : "s"}` : state.label}{group.topics.length ? ` · ${group.topics.join(", ")}` : ""}</span>
                  </span>
                  <span className={cx("shrink-0 text-xs font-semibold tabular-nums", lagTone(group.lag))} title="Messages behind">{compact(group.lag)}</span>
                </button>
              </li>
            );
          })}
          {!shown.length ? <li className="px-4 py-6 text-center text-sm text-muted">{overview.groups.length ? "No group matches." : "This cluster has no consumer groups."}</li> : null}
        </ul>
      </nav>
      {current ? <GroupDetail token={token} cluster={overview.cluster.id} groupId={current.groupId} onOpenTopic={onOpenTopic} /> : <p className="card px-5 py-6 text-sm text-muted">Choose a group.</p>}
    </div>
  );
}
