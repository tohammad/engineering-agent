import type { ItemState, Roadmap, RoadmapItem } from "./model.js";

/** The first line of the comment, so the agent finds its own roadmap again and edits it instead of writing another. */
export const roadmapMarker = "Roadmap · kept up to date by";

/** The first line of the summary at the top of the epic's description, so it is found again and replaced, and nothing else in the description is touched. */
export const summaryMarker = "Roadmap summary · kept up to date by";

const stateWord: Record<ItemState, { label: string; color: string; icon: string }> = {
  done: { label: "DONE", color: "green", icon: "✅" },
  active: { label: "IN PROGRESS", color: "blue", icon: "⏳" },
  "needs-info": { label: "NEEDS INFO", color: "red", icon: "🙋" },
  blocked: { label: "BLOCKED", color: "yellow", icon: "⛔" },
  todo: { label: "TO DO", color: "neutral", icon: "⬜" },
};

const ragIcon = { green: "🟢", amber: "🟠", red: "🔴", grey: "⚪" } as const;
const date = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" });

/** A bar of twelve blocks. */
export const bar = (percent: number, width = 12) => {
  const filled = Math.round((Math.max(0, Math.min(100, percent)) / 100) * width);
  return "▰".repeat(filled) + "▱".repeat(width - filled);
};

const daysFrom = (from: string, to: string) => Math.max(0, Math.round((new Date(to).getTime() - new Date(from).getTime()) / 86_400_000));

/** A timeline drawn in text: one row per story, one column per day (or per several days when the epic is long). Done is solid, active is shaded, planned is light. */
export function gantt(roadmap: Roadmap, width = 28): string {
  if (roadmap.items.length === 0 || !roadmap.start) return "";
  const first = new Date(roadmap.start).getTime();
  const last = Math.max(...roadmap.items.map((item) => new Date(item.end).getTime()), new Date(roadmap.generatedAt).getTime());
  const spanDays = Math.max(1, Math.ceil((last - first) / 86_400_000));
  const step = Math.max(1, Math.ceil(spanDays / width));
  const columns = Math.ceil(spanDays / step);
  const column = (iso: string) => Math.min(columns - 1, Math.max(0, Math.floor((new Date(iso).getTime() - first) / 86_400_000 / step)));
  const today = column(roadmap.generatedAt);
  const from = date(roadmap.start);
  const to = date(new Date(last).toISOString());
  const lines = [`${"".padEnd(12)}${from}${" ".repeat(Math.max(1, columns - from.length - to.length))}${to}`];
  lines.push(`${"".padEnd(12)}${" ".repeat(today)}▼ today`);
  for (const item of roadmap.items) {
    const from = column(item.start);
    const to = Math.max(from, column(item.end));
    const mark = item.state === "done" ? "█" : item.state === "active" ? "▓" : "░";
    const cells = Array.from({ length: columns }, (_, index) => (index >= from && index <= to ? mark : "·"));
    lines.push(`${item.key.padEnd(12)}${cells.join("")} ${item.state === "done" ? "done" : `${item.progress}%`}`);
  }
  lines.push("", `█ done   ▓ in progress   ░ planned   one column = ${step} day${step === 1 ? "" : "s"}`);
  return lines.join("\n");
}

const row = (item: RoadmapItem) => {
  const word = stateWord[item.state];
  const when = item.finished ? `${date(item.start)} → ${date(item.end)}` : `${date(item.start)} → ${date(item.end)} (est.)`;
  const parts = item.subtasks.total ? ` · ${item.subtasks.done}/${item.subtasks.total} steps` : "";
  return `| ${ragIcon[item.rag]} **${item.key}** ${item.summary.replace(/\|/g, "/").slice(0, 90)} | {status:${word.color}|${word.label}} | ${bar(item.progress, 8)} ${item.progress}%${parts} | ${when} |`;
};

/** The roadmap as a Jira comment: a coloured headline with the progress and the expected finish, the counts, the plan by wave, a timeline, and what needs a person. */
export function roadmapComment(roadmap: Roadmap, productName: string, consoleUrl = ""): string {
  const done = roadmap.counts.done;
  const lines: string[] = [];
  const hot = roadmap.attention.length > 0;
  const finished = roadmap.total > 0 && done === roadmap.total;
  lines.push(`:::panel ${finished ? "success" : hot ? "warning" : "info"}`);
  lines.push(`**🗺️ ${roadmapMarker} ${productName}** ${finished ? "{status:green|COMPLETE}" : hot ? "{status:yellow|NEEDS ATTENTION}" : "{status:blue|ON TRACK}"}`);
  lines.push(`${bar(roadmap.progress, 20)}  **${roadmap.progress}%**`);
  lines.push(
    finished
      ? `**All ${roadmap.total} stories are done.**`
      : `**${done} of ${roadmap.total} stories done.** ${roadmap.eta ? `Expected to finish around **${date(roadmap.eta)}** (about ${daysFrom(roadmap.generatedAt, roadmap.eta)} days from now), assuming ${roadmap.concurrency} at a time and about ${roadmap.daysPerStory} day${roadmap.daysPerStory === 1 ? "" : "s"} a story.` : ""}`
  );
  lines.push(":::", "");

  lines.push("### 📊 At a glance", ":::table", "| ✅ Done | ⏳ In progress | 🙋 Needs info | ⛔ Blocked | ⬜ To do | 🌊 Waves |", "|---|---|---|---|---|---|");
  lines.push(`| **${roadmap.counts.done}** | **${roadmap.counts.active}** | **${roadmap.counts["needs-info"]}** | **${roadmap.counts.blocked}** | **${roadmap.counts.todo}** | **${roadmap.waves}** |`, ":::", "");

  for (let wave = 0; wave < roadmap.waves; wave += 1) {
    const inWave = roadmap.items.filter((item) => item.wave === wave);
    if (inWave.length === 0) continue;
    const complete = inWave.every((item) => item.finished);
    lines.push(`### ${complete ? "✅" : "🌊"} Wave ${wave + 1}${wave === 0 ? " · can start now" : ` · after wave ${wave}`}`, ":::table", "| Story | Status | Progress | When |", "|---|---|---|---|", ...inWave.map(row), ":::", "");
  }

  const chart = gantt(roadmap);
  if (chart) lines.push("### 📅 Timeline", "```", chart, "```", "");
  if (roadmap.attention.length) lines.push("### 🚨 Needs attention", ...roadmap.attention.map((item) => `- **${item.key}**: ${item.why}`), "");
  if (roadmap.next.length) lines.push("### ▶️ Up next", `${roadmap.next.map((key) => `**${key}**`).join(", ")} can start as soon as there is room.`, "");
  if (roadmap.criticalPath.length > 1) lines.push("### 🎯 Longest chain", `${roadmap.criticalPath.join(" → ")}. Anything that slips here moves the finish.`, "");
  lines.push("---", `This comment updates itself. Last update ${roadmap.generatedAt.slice(0, 16).replace("T", " ")} UTC. Dates ahead are estimates from the stories already finished, not promises.`);
  if (consoleUrl) lines.push("", `🔗 [Open the full roadmap with the timeline chart](${roadmapLink(consoleUrl, roadmap.epic.key)})`);
  return lines.join("\n");
}

/** Where the console's Roadmap screen opens this epic. Empty when the console's address is not known. */
export const roadmapLink = (consoleUrl: string, epicKey: string) => (consoleUrl ? `${consoleUrl.replace(/\/$/, "")}/#roadmap/${epicKey}` : "");

/**
 * A short roadmap for the top of the epic's description: the progress, the counts, the expected finish and where to see the rest. One panel, so it can
 * be replaced as one piece. The waves, the timeline and the reasons are in the Roadmap comment and on the console's Roadmap screen.
 */
export function roadmapSummary(roadmap: Roadmap, productName: string, consoleUrl = ""): string {
  const finished = roadmap.total > 0 && roadmap.counts.done === roadmap.total;
  const hot = roadmap.attention.length > 0;
  const link = roadmapLink(consoleUrl, roadmap.epic.key);
  const lines = [
    `:::panel ${finished ? "success" : hot ? "warning" : "info"}`,
    `**🗺️ ${summaryMarker} ${productName}** ${finished ? "{status:green|COMPLETE}" : hot ? "{status:yellow|NEEDS ATTENTION}" : "{status:blue|ON TRACK}"}`,
    `${bar(roadmap.progress, 20)}  **${roadmap.progress}%**   ✅ **${roadmap.counts.done}** done · ⏳ **${roadmap.counts.active}** in progress · 🙋 **${roadmap.counts["needs-info"]}** need info · ⛔ **${roadmap.counts.blocked}** blocked · ⬜ **${roadmap.counts.todo}** to do`,
    finished ? `**All ${roadmap.total} stories are done.**` : roadmap.eta ? `**Expected to finish around ${date(roadmap.eta)}** (an estimate from the stories already finished, not a promise).` : "",
    ...(roadmap.attention.length ? [`🚨 Needs attention: ${roadmap.attention.map((item) => `**${item.key}**`).join(", ")}.`] : []),
    link ? `🔗 [Open the full roadmap: timeline, waves and what each story waits for](${link})` : "The waves and the timeline are in the Roadmap comment below.",
    `Updated ${roadmap.generatedAt.slice(0, 16).replace("T", " ")} UTC. This panel updates itself; the rest of the description is yours.`,
    ":::",
  ];
  return lines.filter((line) => line !== "").join("\n");
}
