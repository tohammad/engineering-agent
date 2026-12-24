import { useEffect, useMemo, useState } from "react";

import { downloadPoliciesMarkdown, loadPolicies, saveBlob, type PolicyBlock, type Policies as PoliciesData } from "../../api";
import { cx } from "../../shared/lib";
import { ShieldIcon, Spinner } from "../../shared/ui/Icons";

function Block({ block }: { block: PolicyBlock }) {
  if (block.type === "facts") {
    return (
      <dl className="print-keep divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface text-sm">
        {block.rows.map(([name, value]) => <div key={name} className="grid gap-1 px-3 py-2 sm:grid-cols-[14rem_1fr]"><dt className="text-muted">{name}</dt><dd className="min-w-0 whitespace-pre-wrap break-words">{value}</dd></div>)}
      </dl>
    );
  }
  if (block.type === "table") {
    return (
      <div className="space-y-1">
        {block.title ? <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">{block.title}</h4> : null}
        <div className="overflow-x-auto rounded-lg border border-line print:overflow-visible">
          <table className="w-full text-sm">
            <thead className="bg-subtle text-xs text-muted"><tr>{block.columns.map((column) => <th key={column} className="p-2 text-start font-medium">{column}</th>)}</tr></thead>
            <tbody>
              {block.rows.length === 0 ? <tr className="border-t border-line"><td className="p-2 text-muted" colSpan={block.columns.length}>None</td></tr> : block.rows.map((row, index) => <tr key={index} className="print-keep border-t border-line align-top">{row.map((cell, at) => <td key={at} className={cx("p-2", at === 0 && "font-medium")}>{cell}</td>)}</tr>)}
            </tbody>
          </table>
        </div>
      </div>
    );
  }
  if (block.type === "list") {
    return (
      <div className="space-y-1">
        {block.title ? <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">{block.title}</h4> : null}
        <ul className="ms-5 list-disc space-y-0.5 text-sm">{block.items.map((item) => <li key={item}>{item}</li>)}</ul>
      </div>
    );
  }
  return <p className="text-sm text-muted">{block.text}</p>;
}

export function Policies({ token }: { token: string }) {
  const [data, setData] = useState<PoliciesData | null>(null);
  const [app, setApp] = useState("");
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setError("");
    loadPolicies(token, app || undefined).then((value) => { setData(value); if (!app) setApp(value.application.id); }, (reason) => setError(reason instanceof Error ? reason.message : "The policies could not be loaded."));
  }, [token, app]);

  const sections = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data?.sections ?? []).filter((section) => !q || JSON.stringify(section).toLowerCase().includes(q));
  }, [data, query]);

  // The browser's own Save as PDF does the export, so nothing is sent anywhere. The title becomes the file's name.
  const print = () => {
    const before = document.title;
    document.title = `${data?.application.name ?? "Policies"} policies ${new Date().toISOString().slice(0, 10)}`;
    const restore = () => { document.title = before; window.removeEventListener("afterprint", restore); };
    window.addEventListener("afterprint", restore);
    window.print();
  };

  const run = async (job: () => Promise<void>) => { setBusy(true); try { await job(); } catch (reason) { setError(reason instanceof Error ? reason.message : "That did not work."); } finally { setBusy(false); } };

  if (error && !data) return <p role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300">{error}</p>;
  if (!data) return <div className="grid place-items-center p-10"><Spinner /></div>;

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold"><ShieldIcon size={22} /> Policies</h1>
          <p className="text-sm text-muted">What {data.application.name} says about how work is done: ticket formats, epics, masking and security, the data guide, delivery, testing and more. Read from the configuration the agent is running with, so it is what it really follows. Nothing secret is shown.</p>
          <p className="hidden text-xs text-muted print:block">{data.application.name} · generated {new Date(data.generatedAt).toLocaleString()}</p>
        </div>
        <div className="no-print flex flex-wrap items-center gap-2 print:hidden">
          {data.applications.length > 1 ? <select className="input w-48" value={app} onChange={(event) => { setApp(event.target.value); setData(null); }} aria-label="Application">{data.applications.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select> : null}
          <button type="button" className="btn btn-primary" onClick={print}>Save as PDF / Print</button>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void run(() => downloadPoliciesMarkdown(token, data.application.id))}>Markdown</button>
          <button type="button" className="btn btn-secondary" onClick={() => saveBlob(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }), `${data.application.id}-policies.json`)}>JSON</button>
        </div>
      </header>

      {error ? <p role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300 print:hidden">{error}</p> : null}

      <div className="grid gap-5 lg:grid-cols-[13rem_1fr] print:block">
        <nav className="no-print space-y-2 print:hidden lg:sticky lg:top-4 lg:self-start" aria-label="Sections">
          <input className="input w-full" placeholder="Search policies…" value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Search policies" />
          <ul className="space-y-0.5 text-sm">{data.sections.map((section) => <li key={section.id}><a href={`#policies/${section.id}`} onClick={(event) => { event.preventDefault(); document.getElementById(`policy-${section.id}`)?.scrollIntoView({ behavior: "smooth", block: "start" }); }} className={cx("block rounded-md px-2 py-1 hover:bg-subtle", sections.some((item) => item.id === section.id) ? "text-ink" : "text-faint line-through")}>{section.title}</a></li>)}</ul>
        </nav>
        <div className="min-w-0 space-y-8">
          {sections.map((section) => (
            <section key={section.id} id={`policy-${section.id}`} className="scroll-mt-4 space-y-3 print:break-inside-auto">
              <div className="border-b border-line pb-1"><h2 className="text-base font-semibold">{section.title}</h2><p className="text-sm text-muted">{section.about}</p><p className="text-[11px] text-faint">Set in <code className="font-mono">{section.source}</code></p></div>
              {section.blocks.map((block, index) => <Block key={index} block={block} />)}
            </section>
          ))}
          {sections.length === 0 ? <p className="p-6 text-center text-muted">Nothing matches.</p> : null}
        </div>
      </div>
    </div>
  );
}
