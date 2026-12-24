type Node = { type?: string; text?: string; content?: unknown; attrs?: Record<string, unknown>; marks?: Array<{ type?: string }> };

const inlineTypes = new Set(["text", "hardBreak", "mention", "emoji", "inlineCard", "status", "date", "mediaInline"]);

/**
 * Jira's Atlassian Document Format as plain text a person or an agent can read. Inline pieces of one paragraph stay on
 * one line (a word in code is not put on a line of its own), lists keep their bullets and numbers, headings keep a
 * leading #, and code is kept in backticks, so structure such as an "Acceptance criteria" list survives.
 */
export function adfToText(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return adfToText(JSON.parse(trimmed));
      } catch {
        return value;
      }
    }
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return blocks(value);
  if (typeof value === "object") return block(value as Node);
  return "";
}

const children = (node: Node): unknown[] => (Array.isArray(node.content) ? node.content : []);

/** A run of blocks, one per line. A run of inline pieces is one line. */
function blocks(items: unknown[]): string {
  const parts: string[] = [];
  let inline: unknown[] = [];
  const flush = () => {
    if (inline.length) parts.push(inlineText(inline));
    inline = [];
  };
  for (const item of items) {
    if (item && typeof item === "object" && inlineTypes.has((item as Node).type ?? "")) inline.push(item);
    else {
      flush();
      const text = typeof item === "string" || Array.isArray(item) ? adfToText(item) : block(item as Node);
      if (text) parts.push(text);
    }
  }
  flush();
  return parts.join("\n");
}

function inlineText(items: unknown[]): string {
  return items
    .map((item) => {
      const node = item as Node;
      switch (node.type) {
        case "hardBreak":
          return "\n";
        case "mention":
          return String(node.attrs?.text ?? "@someone");
        case "emoji":
          return String(node.attrs?.text ?? node.attrs?.shortName ?? "");
        case "inlineCard":
          return String(node.attrs?.url ?? "");
        case "status":
          return String(node.attrs?.text ?? "");
        case "date":
          return String(node.attrs?.timestamp ?? "");
        default: {
          const text = typeof node.text === "string" ? node.text : "";
          return text && node.marks?.some((mark) => mark.type === "code") ? `\`${text}\`` : text;
        }
      }
    })
    .join("");
}

const indent = (text: string, prefix: string) => text.split("\n").map((line, index) => (index === 0 ? line : `${" ".repeat(prefix.length)}${line}`)).join("\n");

function block(node: Node): string {
  const kids = children(node);
  switch (node.type) {
    case "paragraph":
      return inlineText(kids);
    case "heading":
      return `${"#".repeat(Math.min(6, Math.max(1, Number(node.attrs?.level) || 1)))} ${inlineText(kids)}`;
    case "bulletList":
      return kids.map((item) => `- ${indent(adfToText(item), "- ")}`).join("\n");
    case "orderedList":
      return kids.map((item, index) => `${index + 1}. ${indent(adfToText(item), `${index + 1}. `)}`).join("\n");
    case "listItem":
    case "taskItem":
      return blocks(kids);
    case "codeBlock":
      return `\`\`\`\n${inlineText(kids)}\n\`\`\``;
    case "blockquote":
      return blocks(kids).split("\n").map((line) => `> ${line}`).join("\n");
    case "rule":
      return "---";
    case "tableRow":
      return kids.map((cell) => adfToText(cell).replace(/\n+/g, " ")).join(" | ");
    case "text":
    case "mention":
    case "emoji":
    case "inlineCard":
    case "status":
    case "date":
    case "hardBreak":
      return inlineText([node]);
    default: {
      // doc, panel, table, expand, and anything unknown: their blocks, and their own text if they carry any.
      const own = typeof node.text === "string" ? node.text : "";
      const inner = blocks(kids);
      return [own, inner].filter(Boolean).join("\n");
    }
  }
}
