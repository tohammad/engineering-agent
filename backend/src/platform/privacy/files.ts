import fs from "node:fs";
import path from "node:path";

import { privacy } from "./index.js";

const textExtensions = new Set([".txt", ".md", ".markdown", ".json", ".yaml", ".yml", ".xml", ".csv", ".tsv", ".log", ".html", ".htm", ".eml", ".sql", ".ini", ".properties", ".diff", ".patch", ".js", ".ts", ".tsx", ".jsx", ".mjs", ".cjs", ".java", ".py", ".sh"]);
const maxTextBytes = 5 * 1024 * 1024;

/** masked: the file had sensitive values and was rewritten with stand-ins. clean: nothing found. unscanned: not text, so it cannot be checked. removed: not text and the policy says not to hand it over. */
export type FileOutcome = "masked" | "clean" | "unscanned" | "removed";

/**
 * A file the agent will read from disk. A text file is checked and rewritten with stand-ins in place (the original stays where it came from, in
 * the tracker, say). A picture, a scan or another binary file cannot be read by the guard: it is listed as not checked, or removed when
 * privacy.binary_attachments is skip, and never claimed to be clean.
 */
export function protectFile(file: string, key: string | undefined, binary: "warn" | "skip" = privacy.binaryAttachments): FileOutcome {
  const name = path.basename(file);
  if (!textExtensions.has(path.extname(file).toLowerCase())) {
    if (binary === "skip") {
      fs.rmSync(file, { force: true });
      privacy.recordUnscanned(key, `${name} (left out)`);
      return "removed";
    }
    privacy.recordUnscanned(key, name);
    return "unscanned";
  }
  if (fs.statSync(file).size > maxTextBytes) {
    privacy.recordUnscanned(key, `${name} (too large to check)`);
    return "unscanned";
  }
  const before = fs.readFileSync(file, "utf8");
  const after = privacy.protect("attachment", before, key);
  if (after === before) return "clean";
  fs.writeFileSync(file, after);
  return "masked";
}

/** Text that came out of a document (a page, a deck, a spreadsheet) on its way into a prompt or a file the agent reads. */
export function protectDocumentText(text: string, key: string | undefined) {
  return privacy.protect("document", text, key);
}
