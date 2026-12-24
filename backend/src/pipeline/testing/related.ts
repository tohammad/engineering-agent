import fs from "node:fs";
import path from "node:path";

import { matchesAny } from "../integration/titles.js";
import { RelatedTests } from "../../types.js";

const scriptFile = /\.(?:[cm]?[jt]sx?)$/i;
const testFile = /(?:\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)(?:__tests__|tests?|e2e)\/)/i;
const skipDirs = new Set(["node_modules", ".git", "coverage", "build", "dist", "artifacts"]);
const maxList = 150;

export type Selection =
  | { kind: "all"; reason: string }
  | { kind: "none"; reason: string }
  | { kind: "some"; command: string; detail: string };

const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/** Every file under a folder that matches one of the globs, as paths relative to the folder. */
export function listFiles(root: string, globs: string[]): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!skipDirs.has(entry.name)) walk(path.join(dir, entry.name));
      } else {
        const relative = path.relative(root, path.join(dir, entry.name)).split(path.sep).join("/");
        if (matchesAny(globs, relative)) found.push(relative);
      }
    }
  };
  walk(root);
  return found;
}

/** The module name a source file is imported by: its file name without the extension (index files use their folder). */
function moduleName(file: string) {
  const base = path.posix.basename(file).replace(/\.[^.]+$/, "");
  return base === "index" ? path.posix.basename(path.posix.dirname(file)) : base;
}

function mentions(content: string, name: string) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`[/'"\`]${escaped}(?:\\.[cm]?[jt]sx?)?['"\`]`).test(content);
}

/**
 * Decides what to run of one suite for a change. `changed` are the changed files relative to the suite's folder.
 * Nothing known, or a change to a file the whole suite depends on, runs everything; a change with nothing in this
 * suite's sources runs nothing; otherwise only the related tests.
 */
export function selectRelated(related: RelatedTests, cwd: string, changed: string[] | undefined, fullCommand: string): Selection {
  if (!changed) return { kind: "all", reason: "the change is not known" };
  const everything = changed.find((file) => matchesAny(related.fullWhen, file));
  if (everything) return { kind: "all", reason: `${everything} changed, which every test depends on` };

  const isSource = (file: string) => scriptFile.test(file) && !testFile.test(file) && (related.sources.length === 0 || matchesAny(related.sources, file));
  const sources = changed.filter(isSource);

  if (related.mode === "files") {
    // A changed test file is handed over too: asked for what relates to a test, Jest runs that test.
    const handed = changed.filter((file) => scriptFile.test(file) && (isSource(file) || (testFile.test(file) && (related.sources.length === 0 || matchesAny(related.sources, file)))));
    if (handed.length === 0) return { kind: "none", reason: "no changed source file belongs to this suite" };
    const files = handed.slice(0, maxList);
    return { kind: "some", command: related.command.replace("{files}", files.map(quote).join(" ")), detail: `tests related to ${files.length} changed file${files.length === 1 ? "" : "s"}${handed.length > files.length ? ` (the first ${maxList} of ${handed.length})` : ""}` };
  }

  const globs = related.tests;
  const allTests = listFiles(cwd, globs);
  const chosen = new Set(changed.filter((file) => matchesAny(globs, file) && allTests.includes(file)));
  const names = [...new Set(sources.map(moduleName))].filter(Boolean);
  if (names.length > 0) {
    for (const test of allTests) {
      if (chosen.has(test)) continue;
      let content = "";
      try {
        content = fs.readFileSync(path.join(cwd, test), "utf8");
      } catch {
        continue;
      }
      if (names.some((name) => mentions(content, name))) chosen.add(test);
    }
  }
  if (chosen.size === 0) return { kind: "none", reason: sources.length === 0 ? "no changed source or test file belongs to this suite" : `no test mentions ${names.slice(0, 4).join(", ")}${names.length > 4 ? ", ..." : ""}` };
  const tests = [...chosen].sort().slice(0, maxList);
  void fullCommand;
  return { kind: "some", command: related.command.replace("{tests}", tests.map(quote).join(" ")), detail: `${tests.length} of ${allTests.length} test files mention the change` };
}
