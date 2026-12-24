import { useCallback, useEffect, useMemo, useState } from "react";

import { Catalog, ScenarioItem, addScenario, loadScenarios, updateScenario } from "../../api";
import { cx, whenText } from "../../shared/lib";
import { Spinner } from "../../shared/ui/Icons";

type Filter = "all" | ScenarioItem["status"];

const statusLabel: Record<ScenarioItem["status"], string> = { available: "Available", needed: "Wanted", proposed: "Waiting for QA", retired: "Retired" };
const statusStyle: Record<ScenarioItem["status"], string> = {
  available: "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-900",
  needed: "bg-sky-50 text-sky-700 ring-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:ring-sky-900",
  proposed: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-900",
  retired: "bg-slate-100 text-slate-600 ring-slate-200 dark:bg-slate-800/60 dark:text-slate-300 dark:ring-slate-700",
};

/** QA's page for the shared test data catalogue: what exists, what is wanted, what agents proposed and is waiting for approval. */
export function TestData({ token, catalog }: { token: string; catalog: Catalog }) {
  const [application, setApplication] = useState(catalog.applications[0]?.id ?? "");
  const [items, setItems] = useState<ScenarioItem[] | null>(null);
  const [driver, setDriver] = useState("");
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const load = useCallback(() => {
    if (!application) return;
    setError("");
    loadScenarios(token, application).then(
      (result) => {
        setItems(result.scenarios);
        setDriver(result.driver);
      },
      (reason) => setError(reason instanceof Error ? reason.message : "The catalogue could not be loaded.")
    );
  }, [token, application]);
  useEffect(load, [load]);

  const counts = useMemo(() => {
    const all = items ?? [];
    return { all: all.length, available: all.filter((item) => item.status === "available").length, needed: all.filter((item) => item.status === "needed").length, proposed: all.filter((item) => item.status === "proposed").length, retired: all.filter((item) => item.status === "retired").length };
  }, [items]);
  const shown = (items ?? []).filter((item) => (filter === "all" ? item.status !== "retired" : item.status === filter)).filter((item) => !query.trim() || `${item.id} ${item.title} ${item.tags.join(" ")} ${item.description}`.toLowerCase().includes(query.trim().toLowerCase()));

  async function change(item: ScenarioItem, patch: Partial<Parameters<typeof updateScenario>[1]>) {
    setError("");
    try {
      await updateScenario(token, { app: application, id: item.id, version: item.version, ...patch });
      setEditing(null);
      load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That did not save.");
      load();
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Test data</h1>
        <p className="mt-1 text-sm text-muted">The scenarios the agent can use when it designs and writes tests. Everyone and every run shares this list. When no scenario fits, the agent creates one as code in a pull request and it appears here for you to accept.</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {catalog.applications.length > 1 ? (
          <select className="input w-auto" value={application} onChange={(event) => setApplication(event.target.value)} aria-label="Application">
            {catalog.applications.map((app) => <option key={app.id} value={app.id}>{app.name}</option>)}
          </select>
        ) : null}
        {(["all", "proposed", "available", "needed", "retired"] as const).map((id) => (
          <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)} className={cx("rounded-full border px-3 py-1.5 text-sm", filter === id ? "border-ink bg-ink text-surface" : "border-line bg-surface text-muted hover:text-ink")}>
            {id === "all" ? "All" : statusLabel[id]} <span className="tabular-nums">{counts[id]}</span>
          </button>
        ))}
        <input className="input ms-auto w-full sm:w-56" placeholder="Search" value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Search scenarios" />
        <button type="button" className="btn btn-primary" onClick={() => setAdding((value) => !value)}>{adding ? "Cancel" : "Add scenario"}</button>
      </div>

      {adding ? <AddForm application={application} token={token} onDone={() => { setAdding(false); load(); }} onError={setError} /> : null}
      {error ? <p role="alert" className="text-sm text-red-700 dark:text-red-400">{error}</p> : null}
      {items === null && !error ? <p className="flex items-center gap-2 text-sm text-muted"><Spinner size={16} />Loading</p> : null}

      <ul className="space-y-3">
        {shown.map((item) => (
          <li key={item.id} className={cx("card px-4 py-3", item.status === "proposed" && "border-amber-300 dark:border-amber-800")}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-sm font-semibold">{item.id}</span>
              <span className={cx("rounded-full px-2 py-0.5 text-[11px] font-medium ring-1", statusStyle[item.status])}>{statusLabel[item.status]}</span>
              <span className="text-sm text-muted">{item.title}</span>
              <span className="ms-auto text-xs text-faint">{item.usageCount ? `used ${item.usageCount} time${item.usageCount === 1 ? "" : "s"}${item.lastUsedAt ? `, last ${whenText(item.lastUsedAt)}` : ""}` : "not used yet"}</span>
            </div>
            {item.description ? <p className="mt-1 text-sm">{item.description}</p> : null}
            {item.contains.length ? <p className="mt-1 text-[13px] text-muted"><span className="font-medium text-ink">Holds: </span>{item.contains.join("; ")}</p> : null}
            {item.how ? <p className="mt-1 break-words font-mono text-[12px] text-faint">{item.how}</p> : null}
            {item.files.length ? <p className="mt-1 break-all font-mono text-[11px] text-faint">{item.files.join(", ")}</p> : null}
            {item.tags.length ? <p className="mt-2 flex flex-wrap gap-1.5">{item.tags.map((tag) => <span key={tag} className="rounded-md bg-subtle px-1.5 py-0.5 font-mono text-[11px] ring-1 ring-line">{tag}</span>)}</p> : null}
            <p className="mt-1 text-[11px] text-faint">{item.createdBy === "seed" ? "From the application's policy" : item.createdBy === "console" ? "Added here" : `Proposed by the run for ${item.createdBy}`}{item.approvedAt ? ` · accepted ${whenText(item.approvedAt)}` : ""}</p>

            {editing === item.id ? (
              <EditForm item={item} onCancel={() => setEditing(null)} onSave={(patch) => change(item, patch)} />
            ) : (
              <div className="mt-3 flex flex-wrap gap-2">
                {item.status === "proposed" ? <button type="button" className="btn btn-primary text-xs" onClick={() => change(item, { status: "available" })}>Accept</button> : null}
                {item.status === "needed" ? <button type="button" className="btn btn-secondary text-xs" onClick={() => change(item, { status: "available" })}>Mark as available</button> : null}
                <button type="button" className="btn btn-secondary text-xs" onClick={() => setEditing(item.id)}>Edit</button>
                {item.status !== "retired" ? <button type="button" className="btn btn-ghost text-xs" onClick={() => change(item, { status: "retired" })}>Retire</button> : <button type="button" className="btn btn-secondary text-xs" onClick={() => change(item, { status: "available" })}>Bring back</button>}
              </div>
            )}
          </li>
        ))}
      </ul>
      {items && shown.length === 0 ? <p className="text-sm text-muted">Nothing here yet.</p> : null}
      {driver ? <p className="text-xs text-faint">Stored in: {driver === "mongodb" || driver === "postgres" ? `the run history database (${driver})` : "a file on this server. Configure a run history database so several servers share one catalogue."}</p> : null}
    </div>
  );
}

function EditForm({ item, onSave, onCancel }: { item: ScenarioItem; onSave: (patch: { title: string; description: string; how: string; tags: string; contains: string }) => void; onCancel: () => void }) {
  const [form, setForm] = useState({ title: item.title, description: item.description, how: item.how, tags: item.tags.join(", "), contains: item.contains.join("; ") });
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) => setForm((current) => ({ ...current, [key]: event.target.value }));
  return (
    <div className="mt-3 grid gap-2">
      <input className="input" value={form.title} onChange={set("title")} aria-label="Title" />
      <textarea className="input" rows={2} value={form.description} onChange={set("description")} aria-label="Description" />
      <textarea className="input font-mono text-[13px]" rows={2} value={form.how} onChange={set("how")} aria-label="How to use or create it" placeholder="The file, the command, or the login" />
      <input className="input" value={form.tags} onChange={set("tags")} aria-label="Tags" placeholder="Tags, separated by commas" />
      <input className="input" value={form.contains} onChange={set("contains")} aria-label="What it holds" placeholder="What it holds, separated by semicolons" />
      <div className="flex gap-2">
        <button type="button" className="btn btn-primary text-xs" onClick={() => onSave(form)}>Save</button>
        <button type="button" className="btn btn-ghost text-xs" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function AddForm({ application, token, onDone, onError }: { application: string; token: string; onDone: () => void; onError: (message: string) => void }) {
  const [form, setForm] = useState({ id: "", title: "", description: "", how: "", tags: "", contains: "", status: "available" as "available" | "needed" });
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) => setForm((current) => ({ ...current, [key]: event.target.value }));
  async function save() {
    try {
      await addScenario(token, { app: application, ...form, contains: form.contains.split(";").join(",") });
      onDone();
    } catch (reason) {
      onError(reason instanceof Error ? reason.message : "That did not save.");
    }
  }
  return (
    <div className="card grid gap-2 p-4">
      <div className="grid gap-2 sm:grid-cols-2">
        <input className="input font-mono" value={form.id} onChange={set("id")} aria-label="Id" placeholder="id, such as customer-gift-wrap-off" />
        <input className="input" value={form.title} onChange={set("title")} aria-label="Title" placeholder="Title" />
      </div>
      <textarea className="input" rows={2} value={form.description} onChange={set("description")} aria-label="Description" placeholder="What this data is for" />
      <textarea className="input font-mono text-[13px]" rows={2} value={form.how} onChange={set("how")} aria-label="How to use or create it" placeholder="How to use it: the file, the command, or the login. Leave empty if it is only wanted." />
      <div className="grid gap-2 sm:grid-cols-2">
        <input className="input" value={form.tags} onChange={set("tags")} aria-label="Tags" placeholder="Tags, separated by commas" />
        <input className="input" value={form.contains} onChange={set("contains")} aria-label="What it holds" placeholder="What it holds, separated by semicolons" />
      </div>
      <div className="flex items-center gap-2">
        <select className="input w-auto" value={form.status} onChange={set("status")} aria-label="Status"><option value="available">Available now</option><option value="needed">Wanted, does not exist yet</option></select>
        <button type="button" className="btn btn-primary" onClick={() => void save()}>Add</button>
      </div>
    </div>
  );
}
