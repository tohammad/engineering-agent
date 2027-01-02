/**
 * Markdown to the Atlassian Document Format, for the parts a report uses: headings, bullet and numbered lists, code
 * blocks, tables (kept as rows of text), bold, and inline code. Anything else is plain text, so nothing is lost.
 *
 * Two additions for reports that should look designed. A block between `:::panel success` (or info, warning, error, note) and `:::` becomes a
 * coloured panel. A block between `:::table` and `:::` made of pipe rows becomes a real table, its first row the header. `{status:green|TEXT}`
 * is a coloured label (green, yellow, red, blue, purple, neutral), and a line of three or more dashes is a rule.
 * `@[Name](accountid:ID)` tags a person, who is notified.
 */
type Node = Record<string, unknown>;

const text = (value: string, marks?: Node[]): Node => ({ type: "text", text: value, ...(marks?.length ? { marks } : {}) });

/** Bold, inline code, status lozenges and links ([words](https://...) or a bare address) inside a line. */
export function inline(line: string): Node[] {
  const nodes: Node[] = [];
  const pattern = /(@\[[^\]\n]+\]\(accountid:[A-Za-z0-9:-]+\)|\*\*[^*]+\*\*|`[^`]+`|\{status:(?:green|yellow|red|blue|purple|neutral)\|[^}]+\}|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)|https?:\/\/[^\s)`*]+[^\s)`*.,;:!?])/g;
  let last = 0;
  for (const match of line.matchAll(pattern)) {
    if (match.index > last) nodes.push(text(line.slice(last, match.index)));
    const token = match[0];
    const lozenge = /^\{status:(\w+)\|([^}]+)\}$/.exec(token);
    const mention = /^@\[([^\]]+)\]\(accountid:([^)]+)\)$/.exec(token);
    if (mention) nodes.push({ type: "mention", attrs: { id: mention[2], text: `@${mention[1]}` } });
    else if (lozenge) nodes.push({ type: "status", attrs: { text: lozenge[2].trim().slice(0, 30), color: lozenge[1], localId: `status-${last}-${match.index}` } });
    else if (token.startsWith("[")) {
      const parts = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(token)!;
      nodes.push(text(parts[1], [{ type: "link", attrs: { href: parts[2] } }]));
    } else if (/^https?:\/\//.test(token)) nodes.push(text(token, [{ type: "link", attrs: { href: token } }]));
    else nodes.push(token.startsWith("**") ? text(token.slice(2, -2), [{ type: "strong" }]) : text(token.slice(1, -1), [{ type: "code" }]));
    last = match.index + token.length;
  }
  if (last < line.length) nodes.push(text(line.slice(last)));
  return nodes.length ? nodes : [];
}

const paragraph = (line: string): Node => ({ type: "paragraph", content: inline(line) });
const listItem = (line: string): Node => ({ type: "listItem", content: [paragraph(line)] });

const panelTypes = new Set(["success", "info", "warning", "error", "note"]);

/** A table from pipe rows: the first row is the header. Cells take bold, code and labels. */
function table(rows: string[]): Node {
  const cells = (row: string) => row.trim().replace(/^\||\|$/g, "").split(/\|(?![^{}]*\})/).map((cell) => cell.trim());
  return {
    type: "table",
    attrs: { isNumberColumnEnabled: false, layout: "default" },
    content: rows.map((row, at) => ({ type: "tableRow", content: cells(row).map((cell) => ({ type: at === 0 ? "tableHeader" : "tableCell", attrs: {}, content: [paragraph(cell)] })) })),
  };
}

export function markdownToAdf(markdown: string): Node {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const content: Node[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    const block = line.match(/^:::(panel|table)\s*(\w*)\s*$/);
    if (block) {
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !/^:::\s*$/.test(lines[index])) body.push(lines[index++]);
      index += 1;
      if (block[1] === "table") {
        const rows = body.filter((row) => /^\s*\|.*\|\s*$/.test(row) && !/^\s*\|[\s:|-]+\|\s*$/.test(row));
        if (rows.length) content.push(table(rows));
      } else {
        const inner = (markdownToAdf(body.join("\n")) as { content: Node[] }).content;
        content.push({ type: "panel", attrs: { panelType: panelTypes.has(block[2]) ? block[2] : "info" }, content: inner.length ? inner : [paragraph("")] });
      }
      continue;
    }
    if (/^-{3,}\s*$/.test(line)) {
      content.push({ type: "rule" });
      index += 1;
      continue;
    }
    const fence = line.match(/^```\s*(\w*)\s*$/);
    if (fence) {
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !/^```\s*$/.test(lines[index])) body.push(lines[index++]);
      index += 1;
      content.push({ type: "codeBlock", attrs: fence[1] ? { language: fence[1] } : {}, content: body.length ? [text(body.join("\n"))] : [] });
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      content.push({ type: "heading", attrs: { level: Math.min(heading[1].length, 6) }, content: inline(heading[2]) });
      index += 1;
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items: Node[] = [];
      while (index < lines.length && /^\s*[-*]\s+/.test(lines[index])) items.push(listItem(lines[index++].replace(/^\s*[-*]\s+/, "")));
      content.push({ type: "bulletList", content: items });
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: Node[] = [];
      while (index < lines.length && /^\s*\d+[.)]\s+/.test(lines[index])) items.push(listItem(lines[index++].replace(/^\s*\d+[.)]\s+/, "")));
      content.push({ type: "orderedList", content: items });
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows: string[] = [];
      while (index < lines.length && /^\s*\|.*\|\s*$/.test(lines[index])) {
        if (!/^\s*\|[\s:|-]+\|\s*$/.test(lines[index])) rows.push(lines[index].trim().replace(/^\||\|$/g, "").split(/\|(?![^{}]*\})/).map((cell) => cell.trim()).join("  |  "));
        index += 1;
      }
      content.push({ type: "codeBlock", attrs: {}, content: [text(rows.join("\n"))] });
      continue;
    }
    if (line.trim() === "") {
      index += 1;
      continue;
    }
    content.push(paragraph(line));
    index += 1;
  }
  return { type: "doc", version: 1, content };
}
