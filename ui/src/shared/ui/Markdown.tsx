import { Fragment, ReactNode } from "react";

/** Renders the Markdown agents write: headings, lists, tables, code. Text only, never raw HTML. */
export function Markdown({ text, className = "" }: { text: string; className?: string }) {
  return <div className={`space-y-2 text-sm leading-relaxed text-ink ${className}`}>{blocks(text)}</div>;
}

function inline(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*)/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index! > last) parts.push(text.slice(last, match.index));
    const token = match[0];
    parts.push(
      token.startsWith("`") ? (
        <code key={match.index} className="rounded bg-subtle px-1 py-px font-mono text-[0.85em] text-ink ring-1 ring-line">{token.slice(1, -1)}</code>
      ) : (
        <strong key={match.index} className="font-semibold">{token.slice(2, -2)}</strong>
      )
    );
    last = match.index! + token.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

function blocks(text: string) {
  const lines = text.replace(/\r/g, "").split("\n");
  const out: ReactNode[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line.trim().startsWith("```")) {
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index].trim().startsWith("```")) code.push(lines[index++]);
      index += 1;
      out.push(
        <pre key={out.length} className="scrollbar-thin overflow-x-auto rounded-lg bg-[#0d1117] px-3 py-2 font-mono text-xs leading-relaxed text-slate-200">{code.join("\n")}</pre>
      );
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows: string[][] = [];
      while (index < lines.length && /^\s*\|.*\|\s*$/.test(lines[index])) {
        const cells = lines[index].trim().slice(1, -1).split("|").map((cell) => cell.trim());
        if (!cells.every((cell) => /^:?-{2,}:?$/.test(cell))) rows.push(cells);
        index += 1;
      }
      const [head, ...body] = rows;
      out.push(
        <div key={out.length} className="scrollbar-thin overflow-x-auto rounded-lg ring-1 ring-line">
          <table className="w-full text-start text-xs">
            <thead className="bg-subtle text-muted">
              <tr>{head?.map((cell, cellIndex) => <th key={cellIndex} className="px-2.5 py-1.5 font-medium">{inline(cell)}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-line">
              {body.map((row, rowIndex) => (
                <tr key={rowIndex}>{row.map((cell, cellIndex) => <td key={cellIndex} className="px-2.5 py-1.5 align-top">{inline(cell)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      out.push(<p key={out.length} className={heading[1].length <= 2 ? "pt-1 text-sm font-semibold" : "pt-1 text-[13px] font-semibold text-muted"}>{inline(heading[2])}</p>);
      index += 1;
      continue;
    }
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items: string[] = [];
      while (index < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[index])) items.push(lines[index++].replace(/^\s*([-*]|\d+\.)\s+/, ""));
      const List = ordered ? "ol" : "ul";
      out.push(
        <List key={out.length} className={`space-y-0.5 ps-5 ${ordered ? "list-decimal" : "list-disc"} marker:text-faint`}>
          {items.map((item, itemIndex) => <li key={itemIndex}>{inline(item)}</li>)}
        </List>
      );
      continue;
    }
    if (!line.trim()) {
      index += 1;
      continue;
    }
    const paragraph: string[] = [];
    while (index < lines.length && lines[index].trim() && !/^(\s*([-*]|\d+\.)\s+|#{1,6}\s|\s*```|\s*\|)/.test(lines[index])) paragraph.push(lines[index++]);
    // A truncated table row starts with "|" but does not end with one, so no block above consumes it.
    // Treat that line as text. Leaving the index unchanged freezes the page.
    if (paragraph.length === 0) {
      out.push(<p key={out.length}>{inline(line)}</p>);
      index += 1;
      continue;
    }
    out.push(<p key={out.length}>{paragraph.map((part, partIndex) => <Fragment key={partIndex}>{partIndex ? " " : ""}{inline(part)}</Fragment>)}</p>);
  }
  return out;
}
