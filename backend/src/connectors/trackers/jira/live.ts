import type { LiveView } from "../types.js";

const icon = { done: "✅", running: "⏳", waiting: "⏸️", failed: "❌", pending: "⬜" } as const;
const panel = { running: "info", waiting: "note", paused: "note", completed: "success", failed: "error" } as const;
const headline = {
  running: "Working on this story",
  waiting: "Waiting for a person",
  paused: "Paused",
  completed: "Finished",
  failed: "Stopped with an error",
} as const;

const text = (value: string, marks?: unknown[]) => ({ type: "text", text: value, ...(marks ? { marks } : {}) });
const bold = (value: string) => text(value, [{ type: "strong" }]);
const link = (value: string, href: string) => text(value, [{ type: "link", attrs: { href } }]);
const paragraph = (...content: unknown[]) => ({ type: "paragraph", content });
const item = (...content: unknown[]) => ({ type: "listItem", content: [paragraph(...content)] });

/** The Atlassian Document Format for a run's live comment: a coloured panel with the stages, the activity, and the links. */
export function progressDoc(view: LiveView) {
  const stamp = view.updatedAt.replace("T", " ").replace(/\.\d+Z$/, " UTC");
  const body: unknown[] = [
    paragraph(bold(`${headline[view.state]}.`), text(` ${view.title}`)),
    { type: "bulletList", content: view.stages.map((stage) => item(text(`${icon[stage.status]} ${stage.label}`), ...(stage.detail ? [text(` (${stage.detail})`)] : []))) },
  ];
  if (view.activity && view.state === "running") body.push(paragraph(bold("Now: "), text(view.activity)));
  if (view.note) body.push(paragraph(bold("Why: "), text(view.note.slice(0, 600))));
  if (view.facts.length > 0) {
    body.push({ type: "bulletList", content: view.facts.map((fact) => item(bold(`${fact.label}: `), fact.url ? link(fact.text, fact.url) : text(fact.text))) });
  }
  return {
    type: "doc",
    version: 1,
    content: [
      { type: "panel", attrs: { panelType: panel[view.state] }, content: body },
      paragraph(text(`This comment updates itself. Last update ${stamp}.`, [{ type: "em" }])),
    ],
  };
}
