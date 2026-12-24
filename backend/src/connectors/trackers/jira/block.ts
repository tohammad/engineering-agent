/**
 * Puts a block at the top of a description document, or replaces the block made before (the top-level node whose text has the marker). Every
 * other node is returned as it was. `changed` is false when the result differs only by the "Updated <time>" stamp, so a quiet epic is not rewritten.
 */
export function placeBlock(current: { content?: unknown[]; [key: string]: unknown } | null | undefined, block: unknown[], marker: string): { doc: Record<string, unknown>; changed: boolean } {
  const base = current && typeof current === "object" ? current : { type: "doc", version: 1, content: [] };
  const content: unknown[] = Array.isArray(base.content) ? [...base.content] : [];
  const at = content.findIndex((node) => JSON.stringify(node).includes(marker));
  if (at >= 0) content.splice(at, 1, ...block);
  else content.unshift(...block);
  const doc = { ...base, type: "doc", version: 1, content };
  const strip = (value: unknown) => JSON.stringify(value).replace(/Updated \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/g, "");
  return { doc, changed: strip(doc) !== strip(base) };
}

/**
 * Keeps the block the agent maintains at the top of a description and replaces everything after it. The block is the
 * node with the marker and the nodes that follow it up to the first heading, which is where the person's own text
 * starts. Without the marker nothing is kept, so the whole description is replaced.
 */
export function replaceBelowBlock(current: { content?: unknown[]; [key: string]: unknown } | null | undefined, rest: unknown[], marker: string): Record<string, unknown> {
  const base = current && typeof current === "object" ? current : { type: "doc", version: 1, content: [] };
  const content: unknown[] = Array.isArray(base.content) ? base.content : [];
  const at = content.findIndex((node) => JSON.stringify(node).includes(marker));
  let end = at < 0 ? 0 : content.length;
  if (at >= 0) {
    const heading = content.findIndex((node, index) => index > at && (node as { type?: string }).type === "heading");
    if (heading >= 0) end = heading;
  }
  return { ...base, type: "doc", version: 1, content: [...content.slice(0, end), ...rest] };
}
