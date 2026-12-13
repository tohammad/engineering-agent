import { useEffect, useMemo, useState } from "react";

import { downloadLabelsMarkdown, loadLabels, saveBlob, type LabelEntry, type Labels as LabelsData } from "../../api";
import { cx } from "../../shared/lib";
import { Spinner, TagIcon } from "../../shared/ui/Icons";

const copy = (text: string) => { try { void navigator.clipboard.writeText(text); } catch { /* the browser may not allow it; the label is still shown */ } };

function Chip({ entry }: { entry: LabelEntry }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      title="Copy this label"
      onClick={() => { copy(entry.label); setCopied(true); window.setTimeout(() => setCopied(false), 1200); }}
      className={cx("print-keep inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-2 py-0.5 font-mono text-xs", entry.enabled ? "border-line bg-subtle hover:border-accent" : "border-line bg-subtle text-faint line-through")}
    >
      {entry.label}<span className="no-print text-[10px] text-muted print:hidden">{copied ? "copied" : "copy"}</span>
    </button>
  );
}

export function Labels({ token }: { token: string }) {
  const [data, setData] = useState<LabelsData | null>(null);
  const [app, setApp] = useState("");
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("all");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setError("");
    loadLabels(token, app || undefined).then((value) => { setData(value); if (!app) setApp(value.application.id); }, (reason) => setError(reason instanceof Error ? reason.message : "The labels could not be loaded."));
  }, [token, app]);

  const q = query.trim().toLowerCase();
  const matches = (text: string) => !q || text.toLowerCase().includes(q);
  const labels = useMemo(() => (data?.labels ?? []).filter((item) => (group === "all" || item.group === group) && matches(`${item.label} ${item.does} ${item.adds.join(" ")} ${item.appliesTo.join(" ")}`)), [data, group, q]);
  const phrases = useMemo(() => (group === "all" ? (data?.phrases ?? []).filter((item) => matches(`${item.phrase} ${item.does}`)) : []), [data, group, q]);

  const print = () => {
    const before = document.title;
    document.title = `${data?.application.name ?? "Jira"} labels ${new Date().toISOString().slice(0, 10)}`;
    const restore = () => { document.title = before; window.removeEventListener("afterprint", restore); };
    window.addEventListener("afterprint", restore);
    window.print();
  };
  const run = async (job: () => Promise<void>) => { setBusy(true); try { await job(); } catch (reason) { setError(reason instanceof Error ? reason.message : "That did not work."); } finally { setBusy(false); } };

  if (error && !data) return <p role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300">{error}</p>;
  if (!data) return <div className="grid place-items-center p-10"><Spinner /></div>;

  const jql = (label: string) => `labels = "${label}" ORDER BY updated DESC`;

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold"><TagIcon size={22} /> Labels</h1>
          <p className="text-sm text-muted">Every Jira label {data.application.name}'s agent reacts to. Click one to copy it, then add it to an issue in Jira.</p>
          <p className="hidden text-xs text-muted print:block">{data.application.name} · generated {new Date(data.generatedAt).toLocaleString()}</p>
        </div>
        <div className="no-print flex flex-wrap items-center gap-2 print:hidden">
          {data.applications.length > 1 ? <select className="input w-48" value={app} onChange={(event) => { setApp(event.target.value); setData(null); }} aria-label="Application">{data.applications.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select> : null}
          <button type="button" className="btn btn-primary" onClick={print}>Save as PDF / Print</button>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void run(() => downloadLabelsMarkdown(token, data.application.id))}>Markdown</button>
          <button type="button" className="btn btn-secondary" onClick={() => saveBlob(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }), `${data.application.id}-labels.json`)}>JSON</button>
        </div>
      </header>

      {error ? <p role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300 print:hidden">{error}</p> : null}

      <div className="no-print flex flex-wrap items-center gap-2 print:hidden">
        <input className="input w-64" placeholder="Search labels…" value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Search labels" />
        {[{ id: "all", title: "All" }, ...data.groups].map((item) => (
          <button key={item.id} type="button" onClick={() => setGroup(item.id)} aria-pressed={group === item.id} className={cx("rounded-full border px-3 py-1 text-xs", group === item.id ? "border-accent bg-accent/10 text-accent" : "border-line text-muted hover:text-fg")}>{item.title}</button>
        ))}
      </div>

      {data.groups.map((section) => {
        const rows = labels.filter((item) => item.group === section.id);
        if (!rows.length) return null;
        return (
          <section key={section.id} className="space-y-2 print:break-inside-auto">
            <div className="border-b border-line pb-1"><h2 className="text-base font-semibold">{section.title}</h2><p className="text-sm text-muted">{section.about}</p></div>
            <div className="overflow-x-auto rounded-lg border border-line print:overflow-visible">
              <table className="w-full text-sm">
                <thead className="bg-subtle text-xs text-muted"><tr><th className="p-2 text-start font-medium">Label</th><th className="p-2 text-start font-medium">On</th><th className="p-2 text-start font-medium">What it does</th><th className="no-print p-2 text-start font-medium print:hidden">Jira search</th></tr></thead>
                <tbody>
                  {rows.map((item) => (
                    <tr key={`${item.group}-${item.label}`} className="border-t border-line align-top">
                      <td className="p-2"><Chip entry={item} />{item.enabled ? null : <div className="mt-1 text-[11px] text-amber-400">Off in this configuration</div>}</td>
                      <td className="p-2 text-muted">{item.appliesTo.join(", ")}</td>
                      <td className="p-2">{item.does}{item.adds.length ? <div className="mt-1 font-mono text-[11px] text-muted">adds {item.adds.join(" ")}</div> : null}</td>
                      <td className="no-print p-2 print:hidden"><button type="button" className="text-xs text-accent hover:underline" onClick={() => copy(jql(item.label))}>Copy JQL</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}

      {phrases.length ? (
        <section className="space-y-2">
          <div className="border-b border-line pb-1"><h2 className="text-base font-semibold">Comment phrases</h2><p className="text-sm text-muted">Not labels: words that start a comment on an issue.</p></div>
          <div className="overflow-x-auto rounded-lg border border-line print:overflow-visible">
            <table className="w-full text-sm">
              <thead className="bg-subtle text-xs text-muted"><tr><th className="p-2 text-start font-medium">Phrase</th><th className="p-2 text-start font-medium">On</th><th className="p-2 text-start font-medium">What it does</th></tr></thead>
              <tbody>{phrases.map((item) => <tr key={item.phrase} className="border-t border-line align-top"><td className="p-2 font-mono text-xs">{item.phrase}{item.enabled ? null : <div className="mt-1 font-sans text-[11px] text-amber-400">Off</div>}</td><td className="p-2 text-muted">{item.appliesTo.join(", ")}</td><td className="p-2">{item.does}</td></tr>)}</tbody>
            </table>
          </div>
        </section>
      ) : null}

      {labels.length === 0 && phrases.length === 0 ? <p className="p-6 text-center text-muted">Nothing matches.</p> : null}
    </div>
  );
}
