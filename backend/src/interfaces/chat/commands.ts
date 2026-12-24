export type Command =
  | { type: "help" }
  | { type: "status" }
  | { type: "usage" }
  | { type: "details"; key: string }
  | { type: "start"; keys: string[] }
  | { type: "approve"; key: string }
  | { type: "pause"; key: string }
  | { type: "review"; ref: string }
  | { type: "unknown" };

const clean = (text: string) => text.trim().replace(/\s+/g, " ");

/** What a person typed, as one of the few things this agent does over chat. Plain words, in any case; issue keys are found by the installation's own pattern. */
export function parseCommand(text: string, keyPattern: RegExp): Command {
  const said = clean(text);
  const lower = said.toLowerCase().replace(/[.!?]+$/, "");
  const keys = [...said.toUpperCase().matchAll(new RegExp(keyPattern.source, "g"))].map((match) => match[0]);
  if (/^(help|hi|hello|hey|menu|\?)$/.test(lower)) return { type: "help" };
  if (/^(status|what'?s? (is )?(running|going on|up)|what needs me|needs me|waiting|what is waiting|what'?s waiting)$/.test(lower)) return { type: "status" };
  if (/^(usage|quota|limits?|tokens|how much (quota|usage).*)$/.test(lower)) return { type: "usage" };
  const verb = /^(start|run|implement|begin)\b/.test(lower) ? "start" : /^approve\b/.test(lower) ? "approve" : /^(pause|stop|hold)\b/.test(lower) ? "pause" : /^(details?|info|show|how is|how'?s)\b/.test(lower) ? "details" : /^review\b/.test(lower) ? "review" : "";
  if (verb === "review") {
    const ref = said.replace(/^review\s+(the\s+)?(pr|pull request)?\s*/i, "").trim();
    return ref ? { type: "review", ref } : { type: "unknown" };
  }
  if (verb === "start") return keys.length ? { type: "start", keys: [...new Set(keys)] } : { type: "unknown" };
  if (verb === "approve" || verb === "pause" || verb === "details") return keys.length ? { type: verb, key: keys[0] } : { type: "unknown" };
  return { type: "unknown" };
}

export const helpText = (canAct: boolean) =>
  [
    "*What I can do*",
    "• *status*: what needs you and what is running",
    "• *details PROJ-123*: how one story is going",
    "• *usage*: today's quota",
    ...(canAct ? ["• *start PROJ-123*: implement a story (I ask you to confirm)", "• *approve PROJ-123* or *pause PROJ-123*", "• *review repo#123* or a pull request link", "You can also send a voice note if it is turned on."] : ["Your number can look but not start or approve."]),
  ].join("\n");
