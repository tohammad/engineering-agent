import { describeFindings, scanText, type ExtraPattern } from "../../platform/security/secrets.js";

/** The tracker cuts a longer comment, so it is refused here instead of being posted incomplete. */
const maxLength = 30000;

const pipeRow = (line: string | undefined) => line !== undefined && /^\s*\|.*\|\s*$/.test(line);
const separatorRow = (line: string | undefined) => line !== undefined && /^\s*\|(\s*:?-+:?\s*\|)+\s*$/.test(line);

/** Marks ordinary markdown tables (a header row, then a row of dashes) so the tracker shows real tables. Code blocks and marked tables stay as they are. */
export function markTables(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let closing: RegExp | undefined;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (closing) {
      if (closing.test(line)) closing = undefined;
    } else if (/^```/.test(line)) closing = /^```\s*$/;
    else if (/^:::table/.test(line)) closing = /^:::\s*$/;
    else if (pipeRow(line) && separatorRow(lines[index + 1])) {
      out.push(":::table");
      while (pipeRow(lines[index])) out.push(lines[index++]);
      out.push(":::");
      index -= 1;
      continue;
    }
    out.push(line);
  }
  return out.join("\n");
}

/** The comment as it will be posted. Throws when it is empty, too long, or has something that looks like a secret or personal data. */
export function prepareComment(markdown: string, extra: ExtraPattern[] = []): string {
  const body = markTables(markdown).trim();
  if (!body) throw new Error("The comment is empty.");
  if (body.length > maxLength) throw new Error(`The comment has ${body.length} characters. The limit is ${maxLength}.`);
  const findings = scanText(body, extra);
  if (findings.length) {
    throw new Error(`Not posted. The comment may contain: ${describeFindings(findings)} (line ${[...new Set(findings.map((finding) => finding.line))].join(", ")}). Remove it and try again.`);
  }
  return body;
}
