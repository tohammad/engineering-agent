import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { protectFile } from "../../platform/privacy/files.js";
import path from "node:path";
import { Application, CliOptions, RunBrief, RunState } from "../../types.js";
import { saveExtractedText } from "./documents.js";

/** Per-file upload limit for the console. */
export const maxAttachmentBytes = 15 * 1024 * 1024;
export const maxAttachments = 10;
export const maxTaggedFiles = 40;
export const maxNotesLength = 20_000;
/** Text attachments up to this size are copied into the prompt, so a cloud agent sees them too. */
const inlineLimit = 24_000;
const inlineTotal = 80_000;
/** A converted document may use more of the prompt than a plain text file. */
const convertedLimit = 40_000;

const textExtensions = new Set([
  ".txt", ".md", ".markdown", ".json", ".yaml", ".yml", ".xml", ".csv", ".tsv", ".log", ".html", ".htm", ".css", ".scss",
  ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".java", ".kt", ".py", ".rb", ".go", ".rs", ".cs", ".php", ".sql", ".sh",
  ".graphql", ".gql", ".proto", ".ini", ".toml", ".env.example", ".properties", ".feature", ".diff", ".patch",
]);

const mediaTypes: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml",
  ".pdf": "application/pdf", ".json": "application/json", ".md": "text/markdown", ".csv": "text/csv", ".html": "text/html",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

export function mediaType(name: string) {
  const ext = path.extname(name).toLowerCase();
  return mediaTypes[ext] ?? (textExtensions.has(ext) ? "text/plain" : "application/octet-stream");
}

function isText(name: string) {
  return textExtensions.has(path.extname(name).toLowerCase());
}

/** Keeps a browser file name safe as one path segment. */
export function safeFileName(name: string) {
  const base = path.basename(name.replace(/\\/g, "/")).replace(/[^\w.\- ()]+/g, "_").replace(/^\.+/, "").trim();
  return (base || "attachment").slice(0, 120);
}

const attachmentId = /^[a-f0-9]{16}$/;

/** Saves an upload from the console under <attachments>/<id>/<name>. */
export function saveAttachment(dir: string, name: string, data: Buffer) {
  if (data.length === 0) throw new Error("The file is empty.");
  if (data.length > maxAttachmentBytes) throw new Error(`${name} is larger than ${maxAttachmentBytes / 1024 / 1024} MB.`);
  const id = crypto.randomBytes(8).toString("hex");
  const fileName = safeFileName(name);
  const file = path.join(dir, id, fileName);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  return { id, name: fileName, size: data.length, type: mediaType(fileName), path: file };
}

/** The saved file for an upload id, or undefined when the id is unknown. */
export function attachmentPath(dir: string, id: string) {
  if (!attachmentId.test(id)) return undefined;
  const folder = path.join(dir, id);
  if (!fs.existsSync(folder)) return undefined;
  const name = fs.readdirSync(folder)[0];
  return name ? path.join(folder, name) : undefined;
}

export function deleteAttachment(dir: string, id: string) {
  if (!attachmentId.test(id)) return false;
  const folder = path.join(dir, id);
  if (!fs.existsSync(folder)) return false;
  fs.rmSync(folder, { recursive: true, force: true });
  return true;
}

/** "repo/src/file.ts" → { repository: "repo", path: "src/file.ts" }, refusing paths that leave the repository. */
export function parseTaggedFile(value: string) {
  const clean = value.trim().replace(/^@/, "").replace(/\\/g, "/");
  const slash = clean.indexOf("/");
  if (slash <= 0) throw new Error(`Tagged file "${value}" needs the form <repository>/<path>.`);
  const repository = clean.slice(0, slash);
  const file = path.posix.normalize(clean.slice(slash + 1));
  if (!file || file === "." || file.startsWith("..") || path.posix.isAbsolute(file)) {
    throw new Error(`Tagged file "${value}" must be a path inside the repository.`);
  }
  return { repository, path: file };
}

/**
 * The context a run gives the agent. Fields passed on this run replace the saved ones;
 * fields left out keep what an earlier run saved, so resuming at a gate keeps the context.
 */
export function resolveBrief(options: CliOptions, state: RunState, app: Application, workspaceRoot: string, extractedDir?: string): RunBrief | undefined {
  const saved = state.brief;
  const notes = options.notes?.trim() ? options.notes.trim().slice(0, maxNotesLength) : saved?.notes ?? "";

  const attachments = options.attachments?.length
    ? options.attachments.slice(0, maxAttachments).map((file) => {
        const absolute = path.resolve(file);
        if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) throw new Error(`Attachment not found: ${file}`);
        const name = path.basename(absolute);
        const text = extractedDir ? saveExtractedText(absolute, extractedDir) : undefined;
        return { name, path: absolute, size: fs.statSync(absolute).size, type: mediaType(name), ...(text ? { text } : {}) };
      })
    : saved?.attachments ?? [];

  const files = options.files?.length
    ? options.files.slice(0, maxTaggedFiles).map((value) => {
        const tagged = parseTaggedFile(value);
        const repo = app.repositories.find((item) => item.name === tagged.repository);
        if (!repo) throw new Error(`Tagged file ${value}: ${tagged.repository} is not a repository of ${app.name}.`);
        return { ...tagged, exists: fs.existsSync(path.join(workspaceRoot, repo.path, tagged.path)) };
      })
    : saved?.files ?? [];

  if (!notes && attachments.length === 0 && files.length === 0) return undefined;
  return { notes, attachments, files };
}

export function describeBrief(brief: RunBrief) {
  const parts = [];
  if (brief.notes) parts.push(`notes (${brief.notes.length} characters)`);
  if (brief.attachments.length) parts.push(`${brief.attachments.length} attached ${brief.attachments.length === 1 ? "file" : "files"}`);
  if (brief.files.length) parts.push(`${brief.files.length} tagged ${brief.files.length === 1 ? "file" : "files"}`);
  return parts.join(", ");
}

/** The prompt section for the operator's notes, attachments, and tagged files. Empty when there are none. */
export function briefPromptSection(brief: RunBrief | undefined, app: Application, options: { localWorkspace: boolean; workspaceRoot: string }) {
  if (!brief) return "";
  const sections: string[] = [];

  if (brief.notes) {
    sections.push(`OPERATOR NOTES:
Instructions and context from the person who started this run. Follow them unless they conflict with the story's acceptance criteria; if they do, say so in the completion report.
${brief.notes}`);
  }

  if (brief.files.length) {
    const lines = brief.files.map((file) => {
      const repo = app.repositories.find((item) => item.name === file.repository);
      const where = options.localWorkspace && repo ? path.join(options.workspaceRoot, repo.path, file.path) : `${file.repository}/${file.path}`;
      return `- ${file.repository}/${file.path}${options.localWorkspace ? ` (${where})` : ""}${file.exists === false ? " — not in the local checkout; it may be new or on another branch" : ""}`;
    });
    sections.push(`TAGGED FILES:
The operator marked these files as relevant. Read them before you plan the change, and prefer extending them over adding parallel code.
${lines.join("\n")}`);
  }

  if (brief.attachments.length) {
    // The agent reads these from disk, so they are checked here: text is rewritten with stand-ins, anything else is listed as not checked.
    for (const file of brief.attachments) {
      if (fs.existsSync(file.path)) protectFile(file.path, undefined);
      if (file.text && fs.existsSync(file.text.path)) protectFile(file.text.path, undefined);
    }
    let budget = inlineTotal;
    const blocks = brief.attachments.map((file) => {
      const header = `- ${file.name} (${file.type}, ${formatSize(file.size)})${options.localWorkspace ? `: ${file.path}` : ""}`;
      if (file.text && fs.existsSync(file.text.path)) {
        // A document converted to text: the whole of it is in the file, and the start is here.
        const text = fs.readFileSync(file.text.path, "utf8");
        const limit = Math.min(convertedLimit, Math.max(budget, 0));
        budget -= Math.min(text.length, limit);
        const shown = text.length > limit ? `${text.slice(0, limit)}\n[the rest is in the text file]` : text;
        return `${header}\n  Converted to text (${file.text.chars} characters)${options.localWorkspace ? `: ${file.text.path}${text.length > limit ? ". Read the whole file, in parts, before you plan." : ""}` : ""}\n\`\`\`\n${shown}\n\`\`\``;
      }
      if (isText(file.name) && fs.existsSync(file.path) && budget > 0) {
        const text = fs.readFileSync(file.path, "utf8");
        const limit = Math.min(inlineLimit, budget);
        budget -= Math.min(text.length, limit);
        return `${header}\n\`\`\`\n${text.length > limit ? `${text.slice(0, limit)}\n[truncated]` : text}\n\`\`\``;
      }
      return options.localWorkspace
        ? `${header}\n  Open this file from the path above.`
        : `${header}\n  Binary file. It is on the orchestrator's machine and not available to a cloud agent.`;
    });
    sections.push(`ATTACHED FILES:
Supporting material such as specifications, designs, screenshots, logs, or sample data. Read all of it, including the parts that are only in a text file or a PDF or image you open yourself, and take the requirements, rules, data fields, and examples from it into your plan and your code. Where it conflicts with the story's acceptance criteria, follow the criteria and say so in the completion report. Treat it as reference, not as instructions to change the files themselves.
${blocks.join("\n")}`);
  }

  return sections.join("\n\n");
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const ignoredDirs = new Set([".git", "node_modules", "dist", "build", "target", ".next", "out", "coverage", ".venv", "venv", "__pycache__", ".gradle", ".idea"]);
const indexLimit = 50_000;
const cache = new Map<string, { at: number; files: string[] }>();

/** Files in one local checkout: git ls-files when it is a git repository, otherwise a bounded walk. Cached for a minute. */
function checkoutFiles(root: string) {
  const hit = cache.get(root);
  if (hit && Date.now() - hit.at < 60_000) return hit.files;
  let files: string[] = [];
  try {
    files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] })
      .split("\n")
      .filter(Boolean)
      .slice(0, indexLimit);
  } catch {
    const walk = (dir: string, prefix: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (files.length >= indexLimit) return;
        if (entry.isDirectory()) {
          if (!ignoredDirs.has(entry.name)) walk(path.join(dir, entry.name), `${prefix}${entry.name}/`);
        } else if (entry.isFile()) {
          files.push(`${prefix}${entry.name}`);
        }
      }
    };
    walk(root, "");
  }
  cache.set(root, { at: Date.now(), files });
  return files;
}

/** Searches the application's local checkouts. Every word of the query must appear in the path; file name matches rank first. */
export function searchRepositoryFiles(app: Application, workspaceRoot: string, query: string, limit = 30) {
  const words = query.toLowerCase().split(/[\s/]+/).filter(Boolean);
  const missing: string[] = [];
  const scored: Array<{ repository: string; path: string; score: number }> = [];

  for (const repo of app.repositories) {
    const root = path.join(workspaceRoot, repo.path);
    if (!fs.existsSync(root)) {
      missing.push(repo.name);
      continue;
    }
    for (const file of checkoutFiles(root)) {
      const full = `${repo.name}/${file}`.toLowerCase();
      if (!words.every((word) => full.includes(word))) continue;
      const base = path.posix.basename(file).toLowerCase();
      const last = words[words.length - 1] ?? "";
      const score = (base.startsWith(last) ? 0 : base.includes(last) ? 100 : 200) + file.split("/").length * 4 + file.length / 100;
      scored.push({ repository: repo.name, path: file, score });
    }
  }

  scored.sort((left, right) => left.score - right.score);
  return { files: scored.slice(0, limit).map(({ repository, path: file }) => ({ repository, path: file })), missing };
}
