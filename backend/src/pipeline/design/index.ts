import fs from "node:fs";
import path from "node:path";

import type { Application } from "../../types.js";

/** A design system an application keeps beside its config: a folder with a DESIGN.md that says how to build its interface. */
export interface DesignSystem {
  /** The folder. */
  dir: string;
  /** The first heading of DESIGN.md, or the application's name. */
  name: string;
  entry: string;
  files: Array<{ path: string; bytes: number }>;
}

const entryName = "DESIGN.md";
/** A design file is read by the agent, so it stays a size it can read. */
const maxFiles = 40;

/** The design system of an application, or undefined when it has none (no design folder, or no DESIGN.md in it). */
export function loadDesignSystem(app: Pick<Application, "dir" | "name">): DesignSystem | undefined {
  if (!app.dir) return undefined;
  const dir = path.join(app.dir, "design");
  const entry = path.join(dir, entryName);
  if (!fs.existsSync(entry) || !fs.statSync(entry).isFile()) return undefined;
  const files = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((item) => item.isFile() && !item.name.startsWith("."))
    .slice(0, maxFiles)
    .map((item) => ({ path: path.join(dir, item.name), bytes: fs.statSync(path.join(dir, item.name)).size }))
    .sort((a, b) => (a.path === entry ? -1 : b.path === entry ? 1 : a.path.localeCompare(b.path)));
  const heading = /^#\s+(.+)$/m.exec(fs.readFileSync(entry, "utf8"))?.[1]?.trim();
  return { dir, name: heading || `${app.name} design system`, entry, files };
}

/** How much of DESIGN.md a cloud agent, which cannot open the file, gets in the prompt. */
const inlineEntryLimit = 12_000;

/**
 * The part of the prompt that makes the agent follow the design system. It names the files, and for an agent that cannot
 * open them, it carries the entry file itself. Empty when the application has no design system.
 */
export function designPromptSection(system: DesignSystem | undefined, options: { localWorkspace: boolean }) {
  if (!system) return "";
  const list = system.files.map((file) => `- ${file.path}${file.path === system.entry ? " (read this first)" : ""}`).join("\n");
  const inline = !options.localWorkspace ? `\nDESIGN.md:\n${fs.readFileSync(system.entry, "utf8").slice(0, inlineEntryLimit)}\n` : "";
  return `DESIGN SYSTEM (${system.name}):
This application has a design system. Whenever the change builds or alters a user interface (components, pages, styles, copy, charts, states), follow it: use its tokens (colors, type, spacing, radii, shadows), its fonts, its components and its themes instead of inventing values, and reuse an existing component before writing a new one.${options.localWorkspace ? " Read DESIGN.md first, then the other files as you need them." : ""}
If an attached design or the story itself conflicts with it, follow the story and say so in the completion report. If the system has nothing for what you need, build it from the tokens and say in the completion report what you added and why nothing fit.
Files:
${list}${inline}`;
}
