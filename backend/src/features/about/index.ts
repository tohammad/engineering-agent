import fs from "node:fs";
import path from "node:path";

import { phaseIsReadOnly } from "../../platform/run/phases.js";
import { agents, engines, integrations, layers, libraries, onDemand, principles, type AboutAgent, type AboutEngine, type AboutIntegration } from "./catalog.js";

export interface AboutLibraryRow {
  name: string;
  area: "backend" | "ui";
  kind: "runtime" | "on demand" | "build";
  /** The range in package.json; absent for a package that is loaded on demand and not listed there. */
  version?: string;
  purpose: string;
}

export interface About {
  agents: Array<AboutAgent & { access: string }>;
  engines: AboutEngine[];
  integrations: AboutIntegration[];
  libraries: AboutLibraryRow[];
  layers: typeof layers;
  principles: string[];
  /** The phases of a story's run, in order, with whether each may change code. */
  phases: Array<{ phase: string; readOnly: boolean }>;
}

const phaseOrder = ["story_writing", "bug_investigation", "impact_analysis", "gate_implementation", "test_design", "development", "developer_testing", "integration_testing", "test_kit", "gate_pr", "pull_request", "pr_review", "gate_merge", "merge", "gate_deploy", "deploy", "deploy_tests", "tracker_closeout"] as const;

const readPackage = (file: string): { dependencies: Record<string, string>; devDependencies: Record<string, string> } => {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    return { dependencies: parsed.dependencies ?? {}, devDependencies: parsed.devDependencies ?? {} };
  } catch {
    return { dependencies: {}, devDependencies: {} };
  }
};

/** What an agent may touch. For a stage this is worked out from the phase by the same function that gives the agent its tools, so it cannot be out of date. */
export function accessOf(agent: AboutAgent): string {
  if (agent.access) return agent.access;
  if (agent.phase === "pr_report") return "Read-only, with no network and only read-only git commands.";
  if (agent.phase) return phaseIsReadOnly(agent.phase) ? "Read-only: it is given no editing tools." : "Can edit files, in the run's own worktree.";
  return "Not stated.";
}

/** The catalogue of what the engineering agent is made of, with the libraries read from the package.json files so their versions are never out of date. */
export function buildAbout(roots: { backend: string; ui: string }): About {
  const rows: AboutLibraryRow[] = [];
  const seen = new Set<string>();
  const add = (pkg: ReturnType<typeof readPackage>, area: "backend" | "ui") => {
    for (const [group, kind] of [[pkg.dependencies, undefined], [pkg.devDependencies, "build"]] as const) {
      for (const [name, version] of Object.entries(group)) {
        const known = libraries[name];
        rows.push({ name, area, kind: (kind ?? known?.kind ?? "runtime") as AboutLibraryRow["kind"], version, purpose: known?.purpose ?? "Not described yet." });
        seen.add(`${area}:${name}`);
      }
    }
  };
  add(readPackage(path.join(roots.backend, "package.json")), "backend");
  add(readPackage(path.join(roots.ui, "package.json")), "ui");
  for (const name of onDemand) if (!seen.has(`backend:${name}`)) rows.push({ name, area: "backend", kind: "on demand", purpose: libraries[name]?.purpose ?? "Not described yet." });
  const order = { runtime: 0, "on demand": 1, build: 2 } as const;
  rows.sort((a, b) => (a.area === b.area ? 0 : a.area === "backend" ? -1 : 1) || order[a.kind] - order[b.kind] || a.name.localeCompare(b.name));
  return {
    agents: agents.map((agent) => ({ ...agent, access: accessOf(agent) })),
    engines,
    integrations,
    libraries: rows,
    layers,
    principles,
    phases: phaseOrder.map((phase) => ({ phase, readOnly: phaseIsReadOnly(phase) })),
  };
}

/** The same catalogue as a document, for the repository's docs folder. */
export function aboutMarkdown(about: About): string {
  const lines: string[] = [
    "# What the engineering agent is made of",
    "",
    "Generated from `backend/src/features/about/catalog.ts` and the package.json files, and shown on the console's **How it works** screen. Edit the catalogue, not this file; a test fails when they differ.",
    "",
    "## Principles",
    "",
    ...about.principles.map((item) => `- ${item}`),
    "",
    "## Layers",
    "",
    "| Layer | Folder | What it is for |",
    "|---|---|---|",
    ...about.layers.map((layer) => `| ${layer.name} | \`${layer.where}\` | ${layer.purpose} |`),
    "",
    "## A story's run, stage by stage",
    "",
    about.phases.map((item) => `${item.phase}${item.readOnly ? " (read-only)" : ""}`).join(" → "),
    "",
  ];
  for (const [group, title] of [["pipeline", "Stage agents"], ["assistant", "Assistants and services"]] as const) {
    lines.push(`## ${title}`, "");
    for (const agent of about.agents.filter((item) => item.group === group)) {
      lines.push(
        `### ${agent.name}`,
        "",
        agent.purpose,
        "",
        `- **How:** ${agent.how === "agent" ? "an AI session" : agent.how === "script" ? "code only, no AI" : "code does the checks, an AI session does the judgement"}`,
        `- **Access:** ${agent.access}`,
        `- **Starts:** ${agent.trigger}`,
        `- **Reads:** ${agent.reads}`,
        `- **Produces:** ${agent.produces}`,
        `- **Guardrails:** ${agent.guardrails.join(" ")}`,
        `- **Code:** ${agent.where.map((file) => `\`${file}\``).join(", ")}`,
        ""
      );
    }
  }
  lines.push("## AI engines", "");
  for (const engine of about.engines) lines.push(`### ${engine.name}`, "", `${engine.purpose} Library: \`${engine.library}\`.`, "", ...engine.notes.map((note) => `- ${note}`), "", `Code: ${engine.where.map((file) => `\`${file}\``).join(", ")}`, "");
  lines.push("## Outside systems", "", "| System | For | How it is reached |", "|---|---|---|", ...about.integrations.map((item) => `| ${item.name} | ${item.purpose} | ${item.how} |`), "");
  lines.push("## External libraries", "", "| Package | Where | Kind | Version | For |", "|---|---|---|---|---|", ...about.libraries.map((lib) => `| \`${lib.name}\` | ${lib.area} | ${lib.kind} | ${lib.version ?? "on demand"} | ${lib.purpose} |`), "");
  return lines.join("\n");
}
