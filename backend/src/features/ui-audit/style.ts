/** One declaration of a stylesheet, with the selector it is under. */
export interface Declaration {
  selector: string;
  property: string;
  value: string;
  line: number;
  /** Where the value starts in the file, so a fix can replace it in place. */
  offset: number;
  important: boolean;
}

export interface ParsedStyle {
  declarations: Declaration[];
  /** The classes and ids that selectors in the file use or define, such as .card and #main. */
  selectors: Set<string>;
  /** Names the file defines for others to use: Sass variables, mixins, functions, placeholders, keyframes. */
  definitions: Set<string>;
}

/** Comments replaced by spaces, so every offset and line number is the same as in the original. */
export function stripComments(text: string): string {
  let out = "";
  let index = 0;
  let quote = "";
  while (index < text.length) {
    const char = text[index];
    const next = text[index + 1];
    if (quote) {
      out += char;
      if (char === "\\") {
        out += next ?? "";
        index += 2;
        continue;
      }
      if (char === quote) quote = "";
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      out += char;
      index += 1;
      continue;
    }
    // A // comment is a Sass one, but not inside a url like http://.
    if (char === "/" && next === "*") {
      const end = text.indexOf("*/", index + 2);
      const stop = end < 0 ? text.length : end + 2;
      out += text.slice(index, stop).replace(/[^\n]/g, " ");
      index = stop;
      continue;
    }
    if (char === "/" && next === "/" && text[index - 1] !== ":") {
      const end = text.indexOf("\n", index);
      const stop = end < 0 ? text.length : end;
      out += " ".repeat(stop - index);
      index = stop;
      continue;
    }
    out += char;
    index += 1;
  }
  return out;
}

const atContainers = /^@(media|supports|container|layer|document|include|if|else|each|for|while|at-root)\b/;

/**
 * A stylesheet (CSS or Sass) read as declarations under selectors. It is not a full parser: it follows braces, strings, parentheses and
 * comments well enough to find each declaration, its selector, its line and where its value sits. That is what a design check and a diff need.
 */
export function parseStyle(text: string): ParsedStyle {
  const clean = stripComments(text);
  const declarations: Declaration[] = [];
  const selectors = new Set<string>();
  const definitions = new Set<string>();
  const stack: string[] = [];
  /** The selector in force: the innermost one that is not an at-rule. Each is already resolved against its parent. */
  const current = () => [...stack].reverse().find(Boolean) ?? "";
  let buffer = "";
  let bufferStart = 0;
  let paren = 0;
  let quote = "";
  let line = 1;
  let bufferLine = 1;
  const flushDeclaration = (end: number) => {
    const statement = buffer;
    buffer = "";
    const trimmed = statement.trim();
    if (!trimmed) return;
    if (trimmed.startsWith("@")) {
      const variable = /^@(?:mixin|function)\s+([\w-]+)/.exec(trimmed);
      if (variable) definitions.add(`${trimmed.startsWith("@mixin") ? "mixin" : "function"}:${variable[1]}`);
      return;
    }
    const colonAt = statement.indexOf(":");
    const colon = trimmed.indexOf(":");
    if (colon <= 0) return;
    const property = trimmed.slice(0, colon).trim();
    if (!/^(\$[\w-]+|--[\w-]+|[a-zA-Z-]+)$/.test(property)) return;
    const rawValue = statement.slice(colonAt + 1);
    const important = /!\s*important\s*$/i.test(rawValue);
    const value = rawValue.replace(/!\s*important\s*$/i, "").trim();
    const offset = bufferStart + colonAt + 1 + (rawValue.length - rawValue.trimStart().length);
    if (property.startsWith("$")) definitions.add(`var:${property}`);
    declarations.push({ selector: current(), property: property.startsWith("$") || property.startsWith("--") ? property : property.toLowerCase(), value, line: 1 + (clean.slice(0, offset).match(/\n/g)?.length ?? 0), offset, important });
    void end;
  };
  for (let index = 0; index < clean.length; index += 1) {
    const char = clean[index];
    if (char === "\n") line += 1;
    if (!buffer.trim() && !/\s/.test(char)) {
      bufferStart = index;
      bufferLine = line;
    }
    if (!buffer && /\s/.test(char)) continue;
    if (quote) {
      buffer += char;
      if (char === "\\") {
        buffer += clean[index + 1] ?? "";
        index += 1;
      } else if (char === quote) quote = "";
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      buffer += char;
      continue;
    }
    if (char === "(") paren += 1;
    if (char === ")") paren = Math.max(0, paren - 1);
    // A #{...} interpolation in a selector or value has braces that are not a block.
    if (char === "#" && clean[index + 1] === "{") {
      const close = clean.indexOf("}", index);
      const stop = close < 0 ? clean.length : close + 1;
      buffer += clean.slice(index, stop);
      index = stop - 1;
      continue;
    }
    if (paren > 0) {
      buffer += char;
      continue;
    }
    if (char === "{") {
      const prelude = buffer.trim().replace(/\s+/g, " ");
      buffer = "";
      if (prelude.startsWith("@")) {
        const keyframes = /^@(?:-\w+-)?keyframes\s+([\w-]+)/.exec(prelude);
        if (keyframes) definitions.add(`keyframes:${keyframes[1]}`);
        const mixin = /^@(mixin|function)\s+([\w-]+)/.exec(prelude);
        if (mixin) definitions.add(`${mixin[1]}:${mixin[2]}`);
        stack.push(atContainers.test(prelude) || keyframes || mixin ? "" : "");
      } else {
        const parent = current();
        const parts = prelude.split(",").map((part) => part.trim()).filter(Boolean);
        const resolved = parts.map((part) => (part.includes("&") && parent ? part.replace(/&/g, parent) : parent && !part.includes("&") ? `${parent} ${part}` : part));
        for (const part of parts) for (const match of part.matchAll(/[.#%][A-Za-z_][\w-]*/g)) {
          selectors.add(match[0]);
          if (match[0].startsWith("%")) definitions.add(`placeholder:${match[0]}`);
        }
        stack.push(resolved.join(", "));
      }
      continue;
    }
    if (char === "}") {
      flushDeclaration(index);
      stack.pop();
      continue;
    }
    if (char === ";") {
      flushDeclaration(index);
      continue;
    }
    buffer += char;
  }
  flushDeclaration(clean.length);
  return { declarations, selectors, definitions };
}
