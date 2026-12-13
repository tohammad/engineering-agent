import { useEffect, useMemo, useState } from "react";

import { loadAbout, type About as AboutData, type AboutAgent } from "../../api";
import { cx } from "../../shared/lib";
import { InfoIcon, Spinner } from "../../shared/ui/Icons";

type Tab = "agents" | "run" | "systems" | "libraries" | "design";
const tabs: Array<{ id: Tab; label: string }> = [
  { id: "agents", label: "Agents" },
  { id: "run", label: "A story's run" },
  { id: "systems", label: "Engines & systems" },
  { id: "libraries", label: "Libraries" },
  { id: "design", label: "Layers & principles" },
];

const howLook = {
  agent: { label: "AI session", color: "#7c3aed" },
  mixed: { label: "Code + AI", color: "#2563eb" },
  script: { label: "Code only", color: "#16a34a" },
} as const;

const Chip = ({ color, children }: { color: string; children: React.ReactNode }) => <span className="rounded-full px-2 py-0.5 text-[11px] font-medium" style={{ background: `${color}22`, color }}>{children}</span>;
const Code = ({ children }: { children: React.ReactNode }) => <code className="rounded bg-subtle px-1 py-0.5 font-mono text-[11px] text-ink">{children}</code>;

function AgentCard({ agent }: { agent: AboutAgent }) {
  const [open, setOpen] = useState(false);
  const look = howLook[agent.how];
  const readOnly = /^Read-only|^No agent/.test(agent.access);
  return (
    <li className="rounded-xl border border-line bg-surface p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="me-auto text-sm font-semibold">{agent.name}</h3>
        <Chip color={look.color}>{look.label}</Chip>
        <Chip color={readOnly ? "#16a34a" : "#d97706"}>{readOnly ? "Cannot edit code" : "May change things"}</Chip>
        {agent.phase ? <Chip color="#64748b">{agent.phase}</Chip> : null}
      </div>
      <p className="mt-1.5 text-sm text-ink">{agent.purpose}</p>
      <dl className="mt-2 grid gap-x-4 gap-y-1 text-xs sm:grid-cols-[7rem_1fr]">
        <dt className="text-muted">Starts when</dt><dd>{agent.trigger}</dd>
        <dt className="text-muted">Access</dt><dd>{agent.access}</dd>
      </dl>
      <button type="button" className="mt-2 text-xs font-medium text-brand-600 hover:underline" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? "Hide details" : "Details, guardrails and code"}</button>
      {open ? (
        <div className="mt-2 space-y-2 border-t border-line pt-2 text-xs">
          <p><span className="text-muted">Reads: </span>{agent.reads}</p>
          <p><span className="text-muted">Produces: </span>{agent.produces}</p>
          <div><span className="text-muted">Guardrails</span><ul className="ms-4 list-disc">{agent.guardrails.map((item) => <li key={item}>{item}</li>)}</ul></div>
          <p className="flex flex-wrap items-center gap-1"><span className="text-muted">Code: </span>{agent.where.map((file) => <Code key={file}>{file}</Code>)}</p>
        </div>
      ) : null}
    </li>
  );
}

export function About({ token }: { token: string }) {
  const [data, setData] = useState<AboutData | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<Tab>("agents");
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState<"all" | "pipeline" | "assistant">("all");

  useEffect(() => { loadAbout(token).then(setData, (reason) => setError(reason instanceof Error ? reason.message : "This could not be loaded.")); }, [token]);

  const agents = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data?.agents ?? []).filter((agent) => (group === "all" || agent.group === group) && (!q || JSON.stringify(agent).toLowerCase().includes(q)));
  }, [data, query, group]);

  if (error) return <p role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300">{error}</p>;
  if (!data) return <div className="grid place-items-center p-10"><Spinner /></div>;

  const count = (how: keyof typeof howLook) => data.agents.filter((agent) => agent.how === how).length;
  const runtime = data.libraries.filter((lib) => lib.area === "backend" && lib.kind === "runtime");
  return (
    <div className="space-y-5">
      <header>
        <h1 className="flex items-center gap-2 text-xl font-semibold"><InfoIcon size={22} /> How it works</h1>
        <p className="text-sm text-muted">What the engineering agent is made of: which agents it has, what each is for and may touch, the AI engines and outside systems it uses, and the libraries behind it. Read from the code, so it stays true.</p>
      </header>

      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[
          { n: data.agents.length, label: "agents and services" },
          { n: count("agent") + count("mixed"), label: "use an AI session" },
          { n: runtime.length, label: "runtime libraries (backend)" },
          { n: data.libraries.filter((lib) => lib.kind === "on demand").length, label: "installed only when needed" },
        ].map((tile) => <li key={tile.label} className="rounded-xl border border-line bg-surface p-3"><div className="text-2xl font-semibold tabular-nums">{tile.n}</div><div className="text-xs text-muted">{tile.label}</div></li>)}
      </ul>

      <div role="tablist" className="flex flex-wrap gap-1 border-b border-line">
        {tabs.map((item) => <button key={item.id} role="tab" aria-selected={tab === item.id} type="button" onClick={() => setTab(item.id)} className={cx("-mb-px border-b-2 px-3 py-2 text-sm", tab === item.id ? "border-brand-500 font-medium text-ink" : "border-transparent text-muted hover:text-ink")}>{item.label}</button>)}
      </div>

      {tab === "agents" ? (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <input className="input w-64" placeholder="Search agents…" value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Search agents" />
            {(["all", "pipeline", "assistant"] as const).map((item) => <button key={item} type="button" className={cx("btn", group === item ? "btn-primary" : "btn-secondary")} onClick={() => setGroup(item)}>{item === "all" ? "All" : item === "pipeline" ? "Stages of a run" : "Assistants & services"}</button>)}
            <span className="ms-auto flex flex-wrap gap-2 text-xs text-muted">{(Object.keys(howLook) as Array<keyof typeof howLook>).map((how) => <span key={how}><Chip color={howLook[how].color}>{howLook[how].label}</Chip> {count(how)}</span>)}</span>
          </div>
          <ul className="grid gap-3 lg:grid-cols-2">{agents.map((agent) => <AgentCard key={agent.id} agent={agent} />)}</ul>
          {agents.length === 0 ? <p className="p-6 text-center text-muted">Nothing matches.</p> : null}
        </section>
      ) : null}

      {tab === "run" ? (
        <section className="space-y-3">
          <p className="text-sm text-muted">The stages of one story's run, in order. Green stages cannot change code (the agent is given no editing tools). Gates are where a person can be asked before it goes on.</p>
          <ol className="flex flex-wrap items-center gap-y-2">
            {data.phases.map((item, index) => {
              const gate = item.phase.startsWith("gate_");
              const agent = data.agents.find((entry) => entry.phase === item.phase);
              return (
                <li key={item.phase} className="flex items-center">
                  <span title={agent?.purpose ?? (gate ? "A person can be asked before the run goes on." : "Done by code.")} className={cx("rounded-lg border px-2.5 py-1.5 text-xs", gate ? "border-dashed border-amber-500/60 bg-amber-500/10 text-amber-300" : item.readOnly ? "border-emerald-500/50 bg-emerald-500/10" : "border-blue-500/50 bg-blue-500/10")}>
                    {gate ? "🚦 " : ""}{agent?.name ?? item.phase.replace(/_/g, " ")}
                  </span>
                  {index < data.phases.length - 1 ? <span className="px-1 text-muted" aria-hidden>→</span> : null}
                </li>
              );
            })}
          </ol>
          <p className="text-xs text-muted">Not in this line, because they are not part of a run: the readiness check, refine, the epic planner, the pull request review report, the data guide, ad hoc changes, the UI audit and the roadmap. They are under Assistants.</p>
        </section>
      ) : null}

      {tab === "systems" ? (
        <section className="space-y-5">
          <div><h2 className="mb-2 text-sm font-semibold">AI engines</h2>
            <ul className="grid gap-3 lg:grid-cols-2">{data.engines.map((engine) => (
              <li key={engine.id} className="rounded-xl border border-line bg-surface p-4"><div className="flex items-center gap-2"><h3 className="me-auto text-sm font-semibold">{engine.name}</h3><Code>{engine.library}</Code></div><p className="mt-1 text-sm">{engine.purpose}</p><ul className="ms-4 mt-2 list-disc text-xs">{engine.notes.map((note) => <li key={note}>{note}</li>)}</ul></li>
            ))}</ul></div>
          <div><h2 className="mb-2 text-sm font-semibold">Outside systems</h2>
            <div className="overflow-x-auto rounded-xl border border-line"><table className="w-full text-start text-sm"><thead className="bg-subtle text-xs text-muted"><tr><th className="p-2 text-start">System</th><th className="p-2 text-start">For</th><th className="p-2 text-start">How it is reached</th></tr></thead><tbody>
              {data.integrations.map((item) => <tr key={item.id} className="border-t border-line align-top"><td className="p-2 font-medium">{item.name}</td><td className="p-2">{item.purpose}</td><td className="p-2 text-xs text-muted">{item.how}</td></tr>)}
            </tbody></table></div></div>
        </section>
      ) : null}

      {tab === "libraries" ? (
        <section className="space-y-3">
          <p className="text-sm text-muted">Every third-party package, read from the package.json files. The AI engines are the only large dependencies. Packages marked <em>on demand</em> are not installed with the agent: they are loaded only when the feature that needs them is switched on.</p>
          <div className="overflow-x-auto rounded-xl border border-line"><table className="w-full text-sm"><thead className="bg-subtle text-xs text-muted"><tr><th className="p-2 text-start">Package</th><th className="p-2 text-start">Part</th><th className="p-2 text-start">Kind</th><th className="p-2 text-start">Version</th><th className="p-2 text-start">For</th></tr></thead><tbody>
            {data.libraries.map((lib) => <tr key={`${lib.area}:${lib.name}`} className="border-t border-line align-top"><td className="p-2"><Code>{lib.name}</Code></td><td className="p-2 text-xs">{lib.area === "ui" ? "Console UI" : "Backend"}</td><td className="p-2"><Chip color={lib.kind === "runtime" ? "#2563eb" : lib.kind === "on demand" ? "#d97706" : "#64748b"}>{lib.kind}</Chip></td><td className="p-2 font-mono text-xs">{lib.version ?? "—"}</td><td className="p-2 text-xs">{lib.purpose}</td></tr>)}
          </tbody></table></div>
        </section>
      ) : null}

      {tab === "design" ? (
        <section className="grid gap-5 lg:grid-cols-2">
          <div><h2 className="mb-2 text-sm font-semibold">Layers (each depends only on the ones below it)</h2>
            <ol className="space-y-2">{data.layers.map((layer, index) => <li key={layer.id} className="rounded-xl border border-line bg-surface p-3" style={{ marginInlineStart: `${index * 10}px` }}><div className="flex items-center gap-2"><span className="text-sm font-semibold">{layer.name}</span><Code>{layer.where}</Code></div><p className="mt-1 text-xs text-muted">{layer.purpose}</p></li>)}</ol></div>
          <div><h2 className="mb-2 text-sm font-semibold">Design principles</h2>
            <ul className="space-y-2">{data.principles.map((item) => <li key={item} className="rounded-xl border border-line bg-surface p-3 text-sm">{item}</li>)}</ul></div>
        </section>
      ) : null}
    </div>
  );
}
