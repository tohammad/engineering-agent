// What a person can say or type to the assistant. Pure and deterministic: no model, no network, so it is predictable and
// testable. A command only moves around and fills in forms. It never starts, posts or deploys anything by itself.

export type View = "home" | "form" | "review" | "schedule" | "logs" | "tasks" | "guide" | "scenarios" | "epics";

export type Intent =
  | { type: "go"; view: View; label: string }
  | { type: "seed"; mode: "story" | "investigate" | "resolve"; keys: string[] }
  | { type: "review"; ref: string }
  | { type: "open-task"; key: string }
  | { type: "status" }
  | { type: "read" }
  | { type: "stop-speaking" }
  | { type: "help" }
  | { type: "unknown"; text: string };

export interface CommandContext {
  /** Regular expression source for one issue key, without anchors (the tracker's key pattern). */
  keyPattern: string;
  /** An example key, for hints. */
  keyExample: string;
}

const fillers = /\b(?:please|hey agent|hey|ok(?:ay)?|can you|could you|would you|i want to|i would like to|i'd like to|i need to|let's|let us|now|for me|the)\b/g;

const places: Array<{ view: View; label: string; says: RegExp }> = [
  { view: "review", label: "Review PRs", says: /\b(?:review(?:\s+pr)?s?|pull requests?|prs?|merge requests?)\b/ },
  { view: "schedule", label: "Schedule", says: /\b(?:schedule|scheduled|later)\b/ },
  { view: "logs", label: "Investigate logs", says: /\b(?:logs?|datadog|cloudwatch)\b/ },
  { view: "scenarios", label: "Test data", says: /\b(?:test data|scenarios?|test scenarios?)\b/ },
  { view: "epics", label: "Epics from a document", says: /\b(?:epics?|document|requirement document)\b/ },
  { view: "guide", label: "Guide", says: /\b(?:guide|cli|command line|settings|configuration|config)\b/ },
  { view: "tasks", label: "All tasks", says: /\b(?:tasks|all tasks|runs|my runs|progress)\b/ },
  { view: "form", label: "the full story form", says: /\b(?:more options|full form|story form|options)\b/ },
  { view: "home", label: "the start page", says: /\b(?:home|start page|start screen|main page|beginning|dashboard)\b/ },
];

const clean = (text: string) => text.toLowerCase().replace(/[“”"]/g, "").replace(/[^a-z0-9#:/._'\-\s]/g, " ").replace(fillers, " ").replace(/\s+/g, " ").trim();

/** Every issue key in the text, upper-cased, once each, in the order said. */
export function keysIn(text: string, ctx: CommandContext) {
  const found = text.toUpperCase().match(new RegExp(`\\b${ctx.keyPattern}\\b`, "g")) ?? [];
  return [...new Set(found)];
}

/** A pull request link or repository#123 in the text, as it was written (case kept). */
export function pullRequestIn(text: string) {
  return /https?:\/\/\S+/i.exec(text)?.[0].replace(/[.,;)]+$/, "") ?? /\b[\w.-]+#\d+\b/.exec(text)?.[0];
}

/** What a typed or spoken line means. A line that means nothing is "unknown", never a guess. */
export function parseCommand(input: string, ctx: CommandContext): Intent {
  const original = input.trim();
  const words = clean(original);
  if (!words) return { type: "unknown", text: original };
  // Asking for help keeps its own words: "what can you do" would lose "can you" as a filler.
  const plain = original.toLowerCase().replace(/[^a-z0-9'\s]/g, " ").replace(/\s+/g, " ").trim();

  if (/^(?:stop|be quiet|quiet|silence|stop talking|stop reading|shut up|cancel)\b/.test(words)) return { type: "stop-speaking" };
  if (/\b(?:what can i say|what can you do|what can i do|help|commands|how do i|how does this work)\b/.test(plain)) return { type: "help" };
  if (/\b(?:read|say)\b.*\b(?:aloud|out loud|to me|it|this|that|review|report|summary|result)\b|^(?:read|tell me about) (?:this|it|that)\b/.test(words) && !/\b(?:review (?:pull|pr)|story|bug)\b.*\b[\w.-]+#\d+/.test(words)) return { type: "read" };
  if (/\b(?:what'?s|whats|what is) (?:running|going on|happening|new)\b|\bhow'?s (?:it|everything) going\b|\bhow (?:are|is) (?:my )?(?:runs?|stories|tasks|things)\b|^(?:status|updates?)\b|\bany updates\b|\banything (?:waiting|needs? me)\b/.test(plain)) return { type: "status" };

  const keys = keysIn(original, ctx);
  const pr = pullRequestIn(original);

  // "review pull request core-api#42": the reference is what makes it a command, not just a place to go.
  if (pr && /\b(?:review|check|look at|read)\b/.test(words) && /(?:pull request|pr|merge request|review)/.test(words)) return { type: "review", ref: pr };
  if (pr && !keys.length && /^(?:review|check)\b/.test(words)) return { type: "review", ref: pr };

  if (keys.length) {
    if (/\b(?:investigate|root cause|find (?:out )?why|why (?:is|does|did)|diagnose|look into|debug)\b/.test(words)) return { type: "seed", mode: "investigate", keys };
    if (/\b(?:resolve|fix|repair|solve)\b/.test(words)) return { type: "seed", mode: "resolve", keys };
    if (/\b(?:start|implement|run|build|begin|do|work on|develop|code)\b/.test(words)) return { type: "seed", mode: "story", keys };
    if (/\b(?:open|show|go to|see|view|status of|progress of|where is|check)\b/.test(words) || words.replace(new RegExp(ctx.keyPattern.toLowerCase(), "g"), "").trim().length <= 2) return keys.length === 1 ? { type: "open-task", key: keys[0] } : { type: "unknown", text: original };
  }

  if (/\b(?:go to|open|show|take me to|switch to|navigate to|bring up|display|let me see|see)\b|^[a-z ]{1,24}$/.test(words)) {
    for (const place of places) if (place.says.test(words)) return { type: "go", view: place.view, label: place.label };
  }
  return { type: "unknown", text: original };
}

export interface HelpEntry {
  group: string;
  say: string;
  does: string;
}

/** What can be said, in plain words. Shown in the assistant, so nobody has to guess. {key} stands for a real issue key. */
export function commandHelp(ctx: CommandContext): HelpEntry[] {
  const key = ctx.keyExample;
  return [
    { group: "Start work", say: `Start story ${key}`, does: "Opens the start page with the story key filled in. You press Start." },
    { group: "Start work", say: `Investigate bug ${key}`, does: "Finds the root cause of a bug. You press Start." },
    { group: "Start work", say: `Resolve bug ${key}`, does: "Finds the cause and fixes it. You press Start." },
    { group: "Start work", say: "Review pull request repository#123", does: "Opens Review PRs with the pull request filled in." },
    { group: "Look at things", say: `Open ${key}`, does: "Opens that story's progress." },
    { group: "Look at things", say: "What's running?", does: "Says how many runs are going, and which need you." },
    { group: "Look at things", say: "Read it aloud", does: "Reads the review or the result you are looking at." },
    { group: "Go somewhere", say: "Go to review, schedule, logs, test data, epics, guide or tasks", does: "Opens that page." },
    { group: "Go somewhere", say: "Go home", does: "Back to the start page." },
    { group: "Control", say: "Stop", does: "Stops the voice reading." },
    { group: "Control", say: "What can I say?", does: "Shows this list." },
  ];
}

export interface Suggestion {
  label: string;
  hint: string;
  /** What to type to run it, when it needs more from the person (a key). */
  fill?: string;
  intent?: Intent;
}

/** What to offer while someone types. The line itself, understood if it can be, then the places and actions that match the words. */
export function suggest(input: string, ctx: CommandContext, limit = 6): Suggestion[] {
  const text = input.trim();
  const out: Suggestion[] = [];
  const parsed = text ? parseCommand(text, ctx) : undefined;
  if (parsed && parsed.type !== "unknown") out.push({ label: describeIntent(parsed), hint: "Press Enter", intent: parsed });
  const words = clean(text);
  // With nothing typed, the first things offered are the ways to start work; the pages follow.
  if (!words) for (const verb of ["Start story", "Investigate bug", "Resolve bug", "Review pull request"]) out.push({ label: verb, hint: verb === "Review pull request" ? "Then paste a link" : `Then type a key, such as ${ctx.keyExample}`, fill: `${verb} ` });
  const matches = (label: string, extra = "") => !words || `${label} ${extra}`.toLowerCase().split(/\s+/).some((token) => token.length > 2 && words.includes(token)) || words.split(" ").some((word) => word.length > 1 && `${label} ${extra}`.toLowerCase().includes(word));
  for (const place of places) {
    if (!matches(place.label, place.view) || out.some((item) => item.intent?.type === "go" && item.intent.view === place.view)) continue;
    out.push({ label: `Go to ${place.label}`, hint: "Page", intent: { type: "go", view: place.view, label: place.label } });
  }
  for (const entry of [
    { label: "What's running?", hint: "Status", intent: { type: "status" } as Intent, extra: "status progress running updates" },
    { label: "Read it aloud", hint: "Voice", intent: { type: "read" } as Intent, extra: "read aloud speak listen" },
    { label: "What can I say?", hint: "Help", intent: { type: "help" } as Intent, extra: "help commands voice" },
  ]) if (matches(entry.label, entry.extra) && !out.some((item) => item.label === entry.label)) out.push({ label: entry.label, hint: entry.hint, intent: entry.intent });
  return out.slice(0, limit);
}

/** The line to show for an understood command, in words, before it runs. */
export function describeIntent(intent: Intent): string {
  switch (intent.type) {
    case "go": return `Go to ${intent.label}`;
    case "seed": return `${intent.mode === "story" ? "Start story" : intent.mode === "investigate" ? "Investigate bug" : "Resolve bug"} ${intent.keys.join(", ")}`;
    case "review": return `Review ${intent.ref}`;
    case "open-task": return `Open ${intent.key}`;
    case "status": return "Tell me what is running";
    case "read": return "Read this aloud";
    case "stop-speaking": return "Stop reading";
    case "help": return "Show what I can say";
    case "unknown": return intent.text;
  }
}
