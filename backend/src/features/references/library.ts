import fs from "node:fs";
import path from "node:path";
import yaml from "yaml";

import { maxAttachmentBytes, mediaType, safeFileName } from "../../pipeline/core/run-context.js";
import type { Application } from "../../types.js";

/** A file in an application's reference library: something any story can pick as context. */
export interface LibraryItem {
  /** The file name, which is also its id. */
  name: string;
  title: string;
  description: string;
  bytes: number;
  type: string;
}

const metaFile = "references.yaml";
const maxItems = 200;

export const referencesDir = (app: Pick<Application, "dir">) => (app.dir ? path.join(app.dir, "references") : undefined);

/** The titles and descriptions in references.yaml. A file that cannot be read gives none and says why, so the files are still listed. */
function readMeta(dir: string): { meta: Record<string, { title?: string; description?: string }>; problem?: string } {
  const file = path.join(dir, metaFile);
  if (!fs.existsSync(file)) return { meta: {} };
  try {
    const raw = yaml.parse(fs.readFileSync(file, "utf8")) as { references?: Record<string, { title?: unknown; description?: unknown }> } | null;
    return { meta: Object.fromEntries(Object.entries(raw?.references ?? {}).map(([name, value]) => [name, { title: value?.title ? String(value.title) : undefined, description: value?.description ? String(value.description) : undefined }])) };
  } catch (error) {
    return { meta: {}, problem: `${metaFile} is not valid YAML, so titles and descriptions are not shown: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}` };
  }
}

/** What is wrong with the library's index, if anything. The files themselves still work. */
export function referencesProblem(app: Pick<Application, "dir">): string | undefined {
  const dir = referencesDir(app);
  return dir && fs.existsSync(dir) ? readMeta(dir).problem : undefined;
}

/** The files in the library, by title. A file with no entry in references.yaml is still listed, under its file name. */
export function listReferences(app: Pick<Application, "dir">): LibraryItem[] {
  const dir = referencesDir(app);
  if (!dir || !fs.existsSync(dir)) return [];
  const { meta } = readMeta(dir);
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith(".") && entry.name !== metaFile)
    .slice(0, maxItems)
    .map((entry) => {
      const stat = fs.statSync(path.join(dir, entry.name));
      return { name: entry.name, title: meta[entry.name]?.title ?? entry.name, description: meta[entry.name]?.description ?? "", bytes: stat.size, type: mediaType(entry.name) };
    })
    .sort((a, b) => a.title.localeCompare(b.title));
}

/** The path of a library file, only if it is one of the files listed. A name that tries to leave the folder finds nothing. */
export function referenceFile(app: Pick<Application, "dir">, name: string): string | undefined {
  const dir = referencesDir(app);
  if (!dir) return undefined;
  return listReferences(app).some((item) => item.name === name) ? path.join(dir, name) : undefined;
}

/**
 * Adds a file to the library, so the next story can pick it. An existing file is never overwritten. The title and description
 * go into references.yaml, which keeps the comments the file already has.
 */
export function saveReference(app: Pick<Application, "dir" | "name">, name: string, data: Buffer, meta: { title?: string; description?: string } = {}): LibraryItem {
  const dir = referencesDir(app);
  if (!dir) throw new Error(`${app.name} has no config folder, so it has nowhere to keep references.`);
  if (data.length === 0) throw new Error("The file is empty.");
  if (data.length > maxAttachmentBytes) throw new Error(`The file is larger than ${maxAttachmentBytes / 1024 / 1024} MB.`);
  const fileName = safeFileName(name);
  if (fileName === metaFile) throw new Error(`${metaFile} is the library's own index. Choose another file name.`);
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, fileName);
  if (fs.existsSync(target)) throw new Error(`The library already has a file called ${fileName}. Rename it, or remove the old one from the references folder first.`);
  fs.writeFileSync(target, data);
  const title = meta.title?.trim().slice(0, 120);
  const description = meta.description?.trim().slice(0, 400);
  if (title || description) {
    const file = path.join(dir, metaFile);
    // An index that cannot be read is not rewritten: that would lose what is in it. The file is saved; the title waits for a fix.
    if (referencesProblem(app)) throw new Error(`The file was saved, but ${referencesProblem(app)} Fix it, then add the title by hand.`);
    const doc = fs.existsSync(file) ? yaml.parseDocument(fs.readFileSync(file, "utf8")) : new yaml.Document({ references: {} });
    doc.setIn(["references", fileName], { ...(title ? { title } : {}), ...(description ? { description } : {}) });
    fs.writeFileSync(file, doc.toString());
  }
  return listReferences(app).find((item) => item.name === fileName)!;
}
