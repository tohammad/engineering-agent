import { efforts, routedStages, suggested, type StageChoice } from "../../platform/engines/routing.js";
import type { UsageEvent } from "../../platform/usage/types.js";

/**
 * What a model costs compared with the strongest one. These are estimates: the ratios between the list prices of the three sizes of the previous
 * generation, because this agent is not told what a model costs. A model that is not listed counts as the strongest, so nothing is ever
 * recommended on a guess. Change them here when the prices change.
 */
export const relativeCost: Array<{ match: RegExp; factor: number; tier: "strong" | "middle" | "small" }> = [
  { match: /haiku/i, factor: 0.2, tier: "small" },
  { match: /sonnet/i, factor: 0.6, tier: "middle" },
  { match: /opus/i, factor: 1, tier: "strong" },
];

const costOf = (model: string) => relativeCost.find((entry) => entry.match.test(model)) ?? { factor: 1, tier: "strong" as const };

/** The stages whose work is reading, scoring or writing text rather than code, and what they need. Everything else keeps the installation's model. */
const needs: Record<string, "small" | "middle"> = {
  grooming: "small",
  story_writing: "small",
  pull_request: "small",
  pr_report: "small",
  test_design: "middle",
  test_kit: "middle",
  bug_investigation: "middle",
  impact_analysis: "middle",
  pr_review: "middle",
};

const modelFor = (tier: "small" | "middle") => suggested[Object.keys(needs).find((id) => needs[id] === tier)!]?.model ?? "";

export interface ModelRow {
  model: string;
  runs: number;
  costUsd: number;
  perRunUsd: number;
  failed: number;
}

export interface StageAdvice {
  id: string;
  /** Runs and cost this month so far. */
  runs: number;
  costUsd: number;
  /** What it ran on, most used first. More than one means the model was changed during the month. */
  byModel: ModelRow[];
  verdict: "switch" | "keep" | "fine" | "no-data";
  /** The model and effort to move to, when the verdict is switch. */
  recommend?: StageChoice;
  /** One sentence, in plain words. */
  reason: string;
  /** What the days left in the month would save at the pace so far, an estimate. */
  savingUsd?: number;
  /** Set when the stage ran on two models this month: the same work, before and after. */
  comparison?: { from: ModelRow; to: ModelRow; perRunChange: number; note: string };
}

export interface Advice {
  stages: StageAdvice[];
  /** Added up over the stages that say switch. */
  savingUsd: number;
  basis: string;
}

const money = (value: number) => `$${value < 10 ? value.toFixed(2) : Math.round(value)}`;

/** The model that did most of an event's work. A call may also use a small helper model; it does not count as the stage's model. */
const mainModel = (event: UsageEvent) => Object.entries(event.models).sort((a, b) => b[1].costUsd - a[1].costUsd)[0]?.[0] ?? "";

/**
 * A recommendation for each stage from what the month's runs cost. A stage that only reads or writes text and runs on a strong model is told to move
 * to a smaller one, with what that would save; a stage that writes code, or already runs on a small enough model, is left alone. When the model was
 * changed during the month it compares the same stage before and after: cost per run, and how many runs failed.
 */
export function buildAdvice(events: UsageEvent[], current: Array<{ id: string; model: string | null; effort: string | null }>, installationModel: string, now = new Date(), daysIntoMonth = now.getUTCDate(), daysInMonth = 30): Advice {
  const stages: StageAdvice[] = routedStages.map((stage) => {
    const mine = events.filter((event) => event.phase === stage.id && !event.unmetered);
    const groups = new Map<string, ModelRow>();
    for (const event of mine) {
      const name = mainModel(event);
      if (!name) continue;
      const row = groups.get(name) ?? { model: name, runs: 0, costUsd: 0, perRunUsd: 0, failed: 0 };
      row.runs += 1;
      row.costUsd += event.costUsd;
      if (event.failed) row.failed += 1;
      groups.set(name, row);
    }
    const byModel = [...groups.values()].map((row) => ({ ...row, perRunUsd: row.runs ? row.costUsd / row.runs : 0 })).sort((a, b) => b.runs - a.runs);
    const runs = mine.length;
    const costUsd = byModel.reduce((sum, row) => sum + row.costUsd, 0);
    const base = { id: stage.id, runs, costUsd, byModel };

    const need = needs[stage.id];
    const now = current.find((item) => item.id === stage.id);
    const running = now?.model || installationModel;
    const target = need ? modelFor(need) : "";
    let advice: StageAdvice;
    if (!need) {
      advice = { ...base, verdict: "keep", reason: "This stage writes or runs code, so the strongest model is worth its cost here." };
    } else if (costOf(running).factor <= costOf(target).factor) {
      advice = { ...base, verdict: "fine", reason: `It already runs on ${running}, which is small enough for ${need === "small" ? "scoring and text" : "reading code"}.` };
    } else if (runs === 0) {
      advice = { ...base, verdict: "no-data", recommend: suggested[stage.id], reason: `It only ${need === "small" ? "scores or writes text" : "reads code"}, so ${target} should do. It has not run this month, so there is no saving to show yet.` };
    } else {
      // The month so far, at the same pace for the days left. Only the part that was on the strong model counts.
      const onStrong = byModel.filter((row) => costOf(row.model).factor > costOf(target).factor).reduce((sum, row) => sum + row.costUsd, 0);
      const perDay = onStrong / Math.max(1, daysIntoMonth);
      const left = Math.max(0, daysInMonth - daysIntoMonth);
      const cut = 1 - costOf(target).factor / costOf(running).factor;
      // What is already spent is gone, so only the days left can save anything.
      const saving = perDay * left * cut;
      advice = { ...base, verdict: "switch", recommend: suggested[stage.id], savingUsd: saving, reason: `${runs} run${runs === 1 ? "" : "s"} so far cost ${money(costUsd)} on ${running}. It only ${need === "small" ? "scores or writes text" : "reads code"}, so ${target} at ${suggested[stage.id]?.effort} effort should do: about ${money(saving)} less over the rest of the month at this pace, an estimate.` };
    }
    // The same stage on two models: what the change did.
    if (byModel.length >= 2) {
      const [from, to] = [...byModel].sort((a, b) => costOf(b.model).factor - costOf(a.model).factor).slice(0, 2);
      if (from.model !== to.model && from.runs >= 2 && to.runs >= 2) {
        const change = from.perRunUsd ? (to.perRunUsd - from.perRunUsd) / from.perRunUsd : 0;
        const failedFrom = from.failed / from.runs;
        const failedTo = to.failed / to.runs;
        advice.comparison = {
          from,
          to,
          perRunChange: change,
          note: `${money(from.perRunUsd)} a run on ${from.model} (${from.runs} runs), ${money(to.perRunUsd)} on ${to.model} (${to.runs} runs), ${Math.abs(Math.round(change * 100))}% ${change <= 0 ? "less" : "more"}. ${failedTo > failedFrom ? `More runs failed on the smaller model (${to.failed} of ${to.runs} against ${from.failed} of ${from.runs}): check the quality before keeping it.` : `Failures did not go up (${to.failed} of ${to.runs} against ${from.failed} of ${from.runs}).`}`,
        };
      }
    }
    return advice;
  });
  return {
    stages,
    savingUsd: stages.filter((item) => item.verdict === "switch").reduce((sum, item) => sum + (item.savingUsd ?? 0), 0),
    basis: `Estimated from this month's recorded runs, with the three model sizes costing about ${relativeCost.map((entry) => `${entry.tier} ${Math.round(entry.factor * 100)}%`).join(", ")} of the strongest. Failed runs are a rough signal for quality, not a measure of it.${daysIntoMonth < 7 ? ` Only ${daysIntoMonth} day${daysIntoMonth === 1 ? "" : "s"} of this month are recorded, so the pace may not hold.` : ""}`,
  };
}

void efforts;
