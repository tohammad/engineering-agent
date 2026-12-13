import { useEffect, useState } from "react";

import { loadStageModels, saveStageModels, type Effort, type StageAdvice, type StageChoice, type StageModels as StageModelsData } from "../../api";

const money = (value: number) => `$${value < 10 ? value.toFixed(2) : Math.round(value)}`;
const badge: Record<StageAdvice["verdict"], { text: string; tone: string }> = {
  switch: { text: "Recommended", tone: "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900" },
  "no-data": { text: "Suggested", tone: "bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900" },
  fine: { text: "No change needed", tone: "bg-subtle text-muted ring-line" },
  keep: { text: "Keep strongest", tone: "bg-subtle text-muted ring-line" },
};

const custom = "__custom";

/** Which model and effort each stage runs with. Saved in the console, so it needs no file edit and no restart. */
export function StageModels({ token }: { token: string }) {
  const [data, setData] = useState<StageModelsData | null>(null);
  const [draft, setDraft] = useState<Record<string, StageChoice>>({});
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const adopt = (loaded: StageModelsData) => {
    setData(loaded);
    setDraft(Object.fromEntries(loaded.stages.map((stage) => [stage.id, { ...(stage.model ? { model: stage.model } : {}), ...(stage.effort ? { effort: stage.effort } : {}) }])));
  };
  useEffect(() => {
    loadStageModels(token).then(adopt, (reason) => setError(reason instanceof Error ? reason.message : "The models could not be loaded."));
  }, [token]);

  if (!data) return error ? <p role="alert" className="text-sm text-red-700 dark:text-red-400">{error}</p> : null;

  const set = (id: string, patch: StageChoice) => { setSaved(false); setDraft((current) => ({ ...current, [id]: { ...current[id], ...patch } })); };
  const clear = (id: string, key: "model" | "effort") => { setSaved(false); setDraft((current) => { const next = { ...current[id] }; delete next[key]; return { ...current, [id]: next }; }); };
  const changed = data.stages.some((stage) => (draft[stage.id]?.model ?? null) !== stage.model || (draft[stage.id]?.effort ?? null) !== stage.effort);
  const adviceFor = (id: string) => data.advice.stages.find((item) => item.id === id);
  const apply = (ids: string[]) => { setSaved(false); setDraft((current) => { const next = { ...current }; for (const id of ids) { const recommend = adviceFor(id)?.recommend; if (recommend) next[id] = { ...recommend }; } return next; }); };
  const recommended = data.advice.stages.filter((item) => (item.verdict === "switch" || item.verdict === "no-data") && item.recommend).map((item) => item.id);

  const save = async () => {
    setBusy(true);
    setError("");
    try {
      adopt(await saveStageModels(token, draft));
      setSaved(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That could not be saved.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-3 rounded-xl border border-line px-4 py-4" aria-label="Model per stage">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-sm font-semibold text-ink">Model per stage</p>
          <p className="text-xs text-muted">Choose a smaller model or a lower effort for stages that only read or write text, and keep the strongest for code. A stage left on "Default" uses {data.installation.model} at {data.installation.effort} effort. It applies to the next stage that starts; a run that names its own effort (a label such as urgent) keeps it.</p>
        </div>
        <div className="flex gap-2">
          <button type="button" className="btn btn-secondary text-xs" disabled={recommended.length === 0} onClick={() => apply(recommended)}>Apply {recommended.length} recommendation{recommended.length === 1 ? "" : "s"}</button>
          <button type="button" className="btn btn-primary text-xs" disabled={busy || !changed} onClick={() => void save()}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </div>
      {data.advice.savingUsd > 0 ? (
        <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900 ring-1 ring-inset ring-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-200 dark:ring-emerald-900">
          Following the recommendations would save about <strong>{money(data.advice.savingUsd)}</strong> over the rest of this month, if it goes on at the pace so far. An estimate: {data.advice.basis}
        </p>
      ) : <p className="text-xs text-muted">{data.advice.basis}</p>}
      {error ? <p role="alert" className="text-sm text-red-700 dark:text-red-400">{error}</p> : null}
      {saved ? <p role="status" className="text-xs text-emerald-700 dark:text-emerald-400">Saved. The next stage that starts uses it.</p> : null}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-xs text-muted"><tr><th className="p-1.5 text-start font-medium">Stage</th><th className="p-1.5 text-start font-medium">Model</th><th className="p-1.5 text-start font-medium">Effort</th></tr></thead>
          <tbody>
            {data.stages.map((stage) => {
              const choice = draft[stage.id] ?? {};
              const advice = adviceFor(stage.id);
              const known = !choice.model || data.models.includes(choice.model);
              return (
                <tr key={stage.id} className="border-t border-line align-top">
                  <td className="p-1.5 max-w-sm">
                    <p className="flex flex-wrap items-center gap-1.5 font-medium">{stage.label}{advice ? <span className={`rounded-full px-1.5 text-[10px] font-semibold ring-1 ring-inset ${badge[advice.verdict].tone}`}>{badge[advice.verdict].text}</span> : null}{advice && advice.runs > 0 ? <span className="text-[11px] font-normal text-muted">{advice.runs} runs · {money(advice.costUsd)} this month</span> : null}</p>
                    <p className="text-[11px] text-muted">{stage.about}</p>
                    {advice ? <p className="mt-1 text-[11px]">{advice.reason}</p> : null}
                    {advice?.recommend && (advice.verdict === "switch" || advice.verdict === "no-data") ? <button type="button" className="mt-1 text-[11px] font-medium text-accent hover:underline" onClick={() => apply([stage.id])}>Use {advice.recommend.model} at {advice.recommend.effort} effort</button> : null}
                    {advice?.comparison ? <p className="mt-1 rounded-md bg-subtle px-2 py-1 text-[11px]"><strong>Before and after:</strong> {advice.comparison.note}</p> : null}
                  </td>
                  <td className="p-1.5">
                    <select className="input w-52" aria-label={`${stage.label} model`} value={known ? choice.model ?? "" : custom} onChange={(event) => (event.target.value === "" ? clear(stage.id, "model") : event.target.value === custom ? set(stage.id, { model: choice.model ?? "claude-" }) : set(stage.id, { model: event.target.value }))}>
                      <option value="">Default</option>
                      {data.models.map((model) => <option key={model} value={model}>{model}</option>)}
                      <option value={custom}>Other…</option>
                    </select>
                    {!known ? <input className="input mt-1 w-52 font-mono text-xs" aria-label={`${stage.label} model id`} value={choice.model ?? ""} onChange={(event) => set(stage.id, { model: event.target.value })} /> : null}
                  </td>
                  <td className="p-1.5">
                    <select className="input w-32" aria-label={`${stage.label} effort`} value={choice.effort ?? ""} onChange={(event) => (event.target.value ? set(stage.id, { effort: event.target.value as Effort }) : clear(stage.id, "effort"))}>
                      <option value="">Default</option>
                      {data.efforts.map((effort) => <option key={effort} value={effort}>{effort}</option>)}
                    </select>
                    {stage.modelSource === "agent.yaml" || stage.effortSource === "agent.yaml" ? <p className="mt-0.5 text-[10px] text-faint">from agent.yaml</p> : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
