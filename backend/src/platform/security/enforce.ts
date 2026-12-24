import fs from "node:fs";
import path from "node:path";

import { extractText } from "../../pipeline/core/documents.js";
import { ExtraPattern, scanText, SecretFinding } from "./secrets.js";

const textExtensions = /\.(txt|md|json|ya?ml|xml|csv|tsv|log|html?|env|ini|toml|properties|sql|sh|js|jsx|ts|tsx|py|java|go|rb|php|conf|cfg|pem|key)$/i;
const maxScanBytes = 2 * 1024 * 1024;

export interface InputFinding extends SecretFinding {
  /** Where it was found: "the notes", "the requirement", or a file name. */
  where: string;
}

/** The text of a file that may hold a secret: a text file as it is, a document as its converted text. */
export function readableText(file: string): string | undefined {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > maxScanBytes * 8) return undefined;
    if (textExtensions.test(file) || path.basename(file).startsWith(".env")) return fs.readFileSync(file, "utf8").slice(0, maxScanBytes);
    return extractText(file)?.slice(0, maxScanBytes);
  } catch {
    return undefined;
  }
}

/** Everything a person is about to hand to the agent: typed text and attached files. */
export function scanInput(input: { texts?: Array<{ where: string; text: string }>; files?: string[] }, extra: ExtraPattern[] = []): InputFinding[] {
  const found: InputFinding[] = [];
  for (const item of input.texts ?? []) {
    if (item.text?.trim()) for (const finding of scanText(item.text, extra, 10)) found.push({ ...finding, where: item.where });
  }
  for (const file of input.files ?? []) {
    const text = readableText(file);
    if (text) for (const finding of scanText(text, extra, 10)) found.push({ ...finding, where: path.basename(file) });
  }
  return found.slice(0, 30);
}

export interface SecretsVerdict {
  status: "clear" | "confirm" | "blocked";
  findings: InputFinding[];
}

/** What to do with the findings: nothing, ask the person, or refuse. A person who has already confirmed is not asked twice. */
export function secretsVerdict(findings: InputFinding[], mode: "confirm" | "block" | "mask" | "off", acknowledged: boolean): SecretsVerdict {
  if (mode === "off" || mode === "mask" || findings.length === 0) return { status: "clear", findings };
  if (mode === "block") return { status: "blocked", findings };
  return { status: acknowledged ? "clear" : "confirm", findings };
}
