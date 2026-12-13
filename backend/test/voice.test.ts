import assert from "node:assert/strict";
import test from "node:test";
import { announcements, describeRuns, type RunLike } from "../../ui/src/features/voice/announce.js";
import { commandHelp, describeIntent, keysIn, parseCommand, pullRequestIn, suggest, type CommandContext, type Intent } from "../../ui/src/features/voice/commands.js";
import { applySpokenPunctuation, joinText, normalizeKeys, pickVoice, plainForSpeech, speechChunks } from "../../ui/src/features/voice/text.js";

const ctx: CommandContext = { keyPattern: "[A-Z][A-Z0-9]+-\\d+", keyExample: "PROJ-43261" };
const say = (text: string) => parseCommand(text, ctx);

test("a story, bug or review is started by saying so with its key, and the command only fills the form", () => {
  assert.deepEqual(say("start story PROJ-43261"), { type: "seed", mode: "story", keys: ["PROJ-43261"] });
  assert.deepEqual(say("Please implement proj-43261 and PROJ-43262"), { type: "seed", mode: "story", keys: ["PROJ-43261", "PROJ-43262"] });
  assert.deepEqual(say("can you work on PROJ-7"), { type: "seed", mode: "story", keys: ["PROJ-7"] });
  assert.deepEqual(say("investigate bug PROJ-1234"), { type: "seed", mode: "investigate", keys: ["PROJ-1234"] });
  assert.deepEqual(say("why is PROJ-9999 failing"), { type: "seed", mode: "investigate", keys: ["PROJ-9999"] });
  assert.deepEqual(say("find out why PROJ-12 happens"), { type: "seed", mode: "investigate", keys: ["PROJ-12"] });
  assert.deepEqual(say("resolve bug PROJ-5"), { type: "seed", mode: "resolve", keys: ["PROJ-5"] });
  assert.deepEqual(say("fix PROJ-5"), { type: "seed", mode: "resolve", keys: ["PROJ-5"] });
  assert.deepEqual(say("review pull request core-api#42"), { type: "review", ref: "core-api#42" });
  assert.deepEqual(say("Review https://bitbucket.org/ws/api/pull-requests/42."), { type: "review", ref: "https://bitbucket.org/ws/api/pull-requests/42" });
  assert.deepEqual(say("check PR service#18280 please"), { type: "review", ref: "service#18280" });
});

test("a story that is already there is opened by its key", () => {
  assert.deepEqual(say("open PROJ-43261"), { type: "open-task", key: "PROJ-43261" });
  assert.deepEqual(say("show me PROJ-43261"), { type: "open-task", key: "PROJ-43261" });
  assert.deepEqual(say("PROJ-43261"), { type: "open-task", key: "PROJ-43261" });
  assert.deepEqual(say("where is proj-43261"), { type: "open-task", key: "PROJ-43261" });
  assert.equal(say("open PROJ-1 and PROJ-2").type, "unknown", "two stories is not one to open");
});

test("pages are reached by name", () => {
  const view = (text: string) => (say(text) as Extract<Intent, { type: "go" }>).view;
  assert.equal(view("go to review"), "review");
  assert.equal(view("open the pull requests"), "review");
  assert.equal(view("show me the schedule"), "schedule");
  assert.equal(view("go to logs"), "logs");
  assert.equal(view("open test data"), "scenarios");
  assert.equal(view("take me to epics"), "epics");
  assert.equal(view("open the guide"), "guide");
  assert.equal(view("go to my runs"), "tasks");
  assert.equal(view("go home"), "home");
  assert.equal(view("more options"), "form");
  assert.equal(view("tasks"), "tasks");
});

test("what is running, reading aloud, stopping and help are understood", () => {
  for (const line of ["what's running", "what is running", "status", "how are my runs going", "any updates", "what's going on"]) assert.equal(say(line).type, "status", line);
  for (const line of ["read it aloud", "read this to me", "read the review", "read aloud", "tell me about this", "read it out loud"]) assert.equal(say(line).type, "read", line);
  for (const line of ["stop", "be quiet", "stop talking", "shut up", "cancel"]) assert.equal(say(line).type, "stop-speaking", line);
  for (const line of ["help", "what can I say", "what can you do", "commands", "how do I start"]) assert.equal(say(line).type, "help", line);
});

test("a line that means nothing is unknown, and nothing is ever an outward action", () => {
  for (const line of ["", "   ", "banana", "start story", "hello there my friend how are you doing today"]) assert.equal(say(line).type, "unknown", line);
  // Voice cannot deploy, merge, post or approve: there is no such intent, so a line asking for one is unknown, not something nearby.
  for (const line of ["deploy PROJ-1 to production", "merge pull request core-api#42", "approve it", "post the comments", "delete everything", "yes do it", "approve PROJ-1 and deploy it"]) assert.equal(say(line).type, "unknown", line);
  // The only intents that exist either move around, fill in a form, speak, or read something.
  const allowed = new Set(["go", "seed", "review", "open-task", "status", "read", "stop-speaking", "help", "unknown"]);
  for (const line of ["start story PROJ-1", "review pull request a#1", "open PROJ-1", "what's running", "read it aloud", "stop", "help", "go home", "xyz"]) assert.ok(allowed.has(say(line).type), line);
});

test("keys are found however they are written, and pull request references keep their case", () => {
  assert.deepEqual(keysIn("start proj-1 then PROJ-2 and proj-1", ctx), ["PROJ-1", "PROJ-2"]);
  assert.deepEqual(keysIn("nothing here", ctx), []);
  assert.equal(pullRequestIn("review Core-API#42 now"), "Core-API#42");
  assert.equal(pullRequestIn("look at https://github.com/o/r/pull/5, thanks"), "https://github.com/o/r/pull/5");
  assert.equal(pullRequestIn("no reference"), undefined);
  assert.equal(normalizeKeys("start proj 43261 and proj dash 43262 and PROJ-43263", ["PROJ"]), "start PROJ-43261 and PROJ-43262 and PROJ-43263");
  assert.equal(normalizeKeys("projx 43261", ["PROJ"]), "projx 43261", "only the prefix that is meant");
});

test("suggestions: the understood line first, then places and actions that match, and starters when nothing is typed", () => {
  const typed = suggest("start story PROJ-43261", ctx);
  assert.equal(typed[0].label, "Start story PROJ-43261");
  assert.deepEqual(typed[0].intent, { type: "seed", mode: "story", keys: ["PROJ-43261"] });
  const some = suggest("rev", ctx);
  assert.ok(some.some((item) => item.label === "Go to Review PRs"), "partial words find a page");
  const none = suggest("", ctx);
  assert.deepEqual(none.slice(0, 4).map((item) => item.label), ["Start story", "Investigate bug", "Resolve bug", "Review pull request"]);
  assert.match(none[0].hint, /PROJ-43261/);
  assert.equal(none[0].fill, "Start story ");
  assert.ok(suggest("what", ctx).some((item) => item.label === "What's running?"));
  assert.ok(suggest("zzzz", ctx).length <= 6);
  assert.equal(suggest("start story PROJ-43261", ctx, 2).length, 2);
  assert.equal(describeIntent({ type: "go", view: "review", label: "Review PRs" }), "Go to Review PRs");
  assert.equal(describeIntent({ type: "seed", mode: "resolve", keys: ["A-1", "A-2"] }), "Resolve bug A-1, A-2");
});

test("the help lists what can be said, with a real example key", () => {
  const help = commandHelp(ctx);
  assert.ok(help.some((item) => item.say === "Start story PROJ-43261"));
  assert.ok(help.every((item) => item.say && item.does && item.group));
  // Everything the help says can be said is understood.
  for (const item of help.filter((entry) => !/\bor\b|repository#123/.test(entry.say))) assert.notEqual(say(item.say).type, "unknown", item.say);
  assert.equal(say("Review pull request repository#123").type, "review");
});

test("spoken punctuation becomes marks in English and is left alone in other languages", () => {
  assert.equal(applySpokenPunctuation("hello comma world full stop new line next question mark"), "hello, world.\nnext?");
  assert.equal(applySpokenPunctuation("first new paragraph second"), "first\n\nsecond");
  assert.equal(applySpokenPunctuation("use the period of the loop"), "use the. of the loop", "a known cost of spoken punctuation");
  assert.equal(applySpokenPunctuation("proj hyphen 12"), "proj-12");
  assert.equal(applySpokenPunctuation("bonjour comma le monde", "fr-FR"), "bonjour comma le monde");
  assert.equal(applySpokenPunctuation("  plain text  "), "plain text");
});

test("dictated text is joined with the right spacing and capitals", () => {
  assert.equal(joinText("", "hello world"), "Hello world");
  assert.equal(joinText("Keep the API", "unchanged"), "Keep the API unchanged");
  assert.equal(joinText("Keep the API.", "reuse the service"), "Keep the API. Reuse the service");
  assert.equal(joinText("Line one\n", "line two"), "Line one\nLine two");
  assert.equal(joinText("Done ", "next"), "Done next");
  assert.equal(joinText("Hello", ", world"), "Hello, world");
  assert.equal(joinText("same", "   "), "same");
});

test("a report becomes something worth hearing, and a long one is cut at a sentence", () => {
  const spoken = plainForSpeech("## Summary\n**Good** change. See [the PR](https://bitbucket.org/x/y/pull-requests/1) and `useMemo`.\n\n```js\nconst a = 1;\n```\n- First point\n- Second point\n| a | b |");
  assert.doesNotMatch(spoken, /[#*`|]|https?:|\]\(/);
  assert.match(spoken, /Summary\. Good change\. See the PR and useMemo\./);
  assert.match(spoken, /\(a code block\)/);
  assert.match(spoken, /First point\. Second point/);
  assert.match(plainForSpeech("go to https://example.com/very/long/path now"), /go to a link now/);
  const long = `${"This is a sentence about the review. ".repeat(80)}`;
  const cut = plainForSpeech(long, 300);
  assert.ok(cut.length < 360);
  assert.match(cut, /The rest is on screen\.$/);
  assert.match(cut, /review\. The rest/, "cut at the end of a sentence");
  assert.equal(plainForSpeech("short."), "short.");
});

test("a run that changes is announced once, and a run seen for the first time is not", () => {
  const run = (id: string, status: RunLike["status"]): RunLike => ({ id, label: id, status });
  const first = announcements(new Map(), [run("PROJ-1", "completed"), run("PROJ-2", "running")]);
  assert.deepEqual(first.messages, [], "opening the console does not read out history");
  const second = announcements(first.next, [run("PROJ-1", "completed"), run("PROJ-2", "awaiting"), run("PROJ-3", "running")]);
  assert.deepEqual(second.messages, ["PROJ-2 needs your approval."], "a new run is not announced, the waiting one is");
  const third = announcements(second.next, [run("PROJ-2", "completed"), run("PROJ-3", "stopped")]);
  assert.deepEqual(third.messages, ["PROJ-2 finished.", "PROJ-3 stopped. Open it to see why."]);
  const quiet = announcements(third.next, [run("PROJ-2", "completed"), run("PROJ-3", "stopped")]);
  assert.deepEqual(quiet.messages, [], "nothing changed, nothing said");
  assert.deepEqual(announcements(new Map([["A", "running" as const]]), [run("A", "paused")]).messages, [], "paused is not news");
});

test("the runs are described in a breath", () => {
  const run = (id: string, status: RunLike["status"]): RunLike => ({ id, label: id, status });
  assert.match(describeRuns([]), /Nothing has been run yet\. Say start story/);
  assert.equal(describeRuns([run("A-1", "running"), run("A-2", "running"), run("A-3", "awaiting")]), "2 runs are going: A-1, A-2. 1 needs your approval: A-3.");
  assert.equal(describeRuns([run("A-1", "running")]), "1 run is going: A-1.");
  assert.equal(describeRuns([run("A-1", "stopped"), run("A-2", "stopped")]), "2 have stopped: A-1, A-2.");
  assert.equal(describeRuns([run("A-9", "completed")]), "Nothing is running. The most recent was A-9, completed.");
});

const voice = (voiceURI: string, lang: string, localService: boolean, isDefault = false) => ({ voiceURI, lang, localService, default: isDefault });

test("reading uses a voice on this computer where there is one, so what is read does not leave it", () => {
  const voices = [voice("google-uk", "en-GB", false), voice("local-us", "en-US", true), voice("local-gb", "en-GB", true), voice("local-fr", "fr-FR", true, true), voice("google-us", "en-US", false)];
  assert.equal(pickVoice(voices, { voiceURI: "", language: "en-GB" })?.voiceURI, "local-gb", "local and the exact language");
  assert.equal(pickVoice(voices, { voiceURI: "", language: "en-US" })?.voiceURI, "local-us");
  assert.equal(pickVoice(voices, { voiceURI: "", language: "en-IN" })?.voiceURI, "local-us", "a local voice of the same language, not an online one");
  assert.equal(pickVoice(voices, { voiceURI: "google-us", language: "en-US" })?.voiceURI, "google-us", "the person's own choice wins");
  assert.equal(pickVoice(voices, { voiceURI: "gone", language: "fr-FR" })?.voiceURI, "local-fr", "a voice that no longer exists is ignored");
  const onlineOnly = [voice("google-de", "de-DE", false), voice("local-fr", "fr-FR", true, true)];
  assert.equal(pickVoice(onlineOnly, { voiceURI: "", language: "de-DE" })?.voiceURI, "google-de", "an online voice only when nothing local speaks the language");
  assert.equal(pickVoice(onlineOnly, { voiceURI: "", language: "ja-JP" })?.voiceURI, "local-fr", "the system default when nothing fits");
  assert.equal(pickVoice([], { voiceURI: "", language: "en-US" }), undefined);
});

test("long text is read in pieces that end at a sentence, so the browser does not cut it off", () => {
  const text = Array.from({ length: 30 }, (_, index) => `This is sentence number ${index + 1} of the review.`).join(" ");
  const chunks = speechChunks(text, 120);
  assert.ok(chunks.length > 5);
  assert.ok(chunks.every((chunk) => chunk.length <= 240), "no piece is long");
  assert.ok(chunks.slice(0, -1).every((chunk) => /[.!?]$/.test(chunk)), "each piece ends at a sentence");
  assert.equal(chunks.join(" ").replace(/\s+/g, " "), text, "nothing is lost");
  assert.deepEqual(speechChunks("Short."), ["Short."]);
  assert.ok(speechChunks("x".repeat(1000), 100).every((chunk) => chunk.length <= 201), "a sentence with no stops is still split");
});
