export type NotesMode = "append" | "replace";

/** How a run's operator notes change when the person adds context to a run that already started. */
export function parseNotesMode(value: unknown): NotesMode {
  return value === "replace" ? "replace" : "append";
}

/**
 * The notes a run carries after the person adds context. Appending keeps what the agent was already told and marks what is new with
 * the time it was added, so the agent can tell the two apart. Replacing starts the notes again from the new text.
 */
export function mergeNotes(existing: string | undefined, added: string, mode: NotesMode, at: Date = new Date()): string {
  const text = added.trim();
  const before = (existing ?? "").trim();
  if (!text) return before;
  if (mode === "replace" || !before) return text;
  const stamp = at.toISOString().slice(0, 16).replace("T", " ");
  return `${before}\n\n--- Added by the operator on ${stamp} UTC, after the work above had started. This is newer than the notes above. ---\n${text}`;
}
