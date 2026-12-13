import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { masking } from "../src/connectors/engines/masking.js";
import { markdownToAdf } from "../src/connectors/trackers/jira/markdown.js";
import { protectionComment, protectionSignature } from "../src/features/privacy/report.js";
import { protectFile } from "../src/platform/privacy/files.js";
import { PrivacyBlocked, PrivacyGuard, privacy as sharedGuard } from "../src/platform/privacy/index.js";
import { withUsageContext } from "../src/platform/usage/context.js";
import { loadConfig } from "../src/platform/config/index.js";
import { testConfig } from "./helpers.js";

const mail = (name: string) => `${name}@supplier-industrial.io`;
const guard = (mode: "mask" | "block" = "mask") => {
  const g = new PrivacyGuard();
  g.configure({ stateDir: fs.mkdtempSync(path.join(os.tmpdir(), "privacy-")), settings: { mode } });
  return g;
};

test("text is masked on its way to the agent, counted against the piece of work, and the original is never kept", () => {
  const g = guard();
  const out = withUsageContext({ runKey: "PROJ-1" }, () => g.protect("prompt", `Contact ${mail("maria")} or +44 20 7946 0958 about the invoice.`));
  assert.doesNotMatch(out, /maria@|7946/);
  const record = g.get("PROJ-1")!;
  assert.deepEqual([record.masked.email, record.masked.phone, record.checks], [1, 1, 1]);
  assert.equal(record.bySource.prompt, 2);
  assert.match(record.samples[0], /about the invoice|Contact \[EMAIL#/);
  const folder = (g as any).dir as string;
  const stored = fs.readFileSync(path.join(folder, fs.readdirSync(folder).find((name) => name.endsWith(".json"))!), "utf8");
  assert.doesNotMatch(stored, /maria@|supplier-industrial|7946/, "no original value is saved");
});

test("a later check adds to the same record, and a piece with nothing sensitive still shows that it was checked", () => {
  const g = guard();
  g.protect("prompt", `one ${mail("a")}`, "RUN-1");
  g.protect("document", `two ${mail("b")} and ${mail("c")}`, "RUN-1");
  g.protect("prompt", "nothing here", "RUN-2");
  assert.equal(g.get("RUN-1")!.masked.email, 3);
  assert.equal(g.get("RUN-1")!.checks, 2);
  assert.equal(g.get("RUN-2")!.checks, 1);
  assert.deepEqual(g.get("RUN-2")!.masked, {});
  const summary = g.summary(30);
  assert.deepEqual([summary.pieces, summary.checks, summary.total], [2, 3, 3]);
});

test("in block mode text with sensitive data is stopped, and the stop is counted", () => {
  const g = guard("block");
  assert.throws(() => g.protect("prompt", `Contact ${mail("x")}`, "RUN-9"), (error) => error instanceof PrivacyBlocked && /1 email addresses/.test(error.message));
  assert.equal(g.get("RUN-9")!.blocked, 1);
  assert.equal(g.protect("prompt", "clean text", "RUN-9"), "clean text");
});

test("every prompt and follow-up to the agent goes through the masker, whatever started it", async () => {
  const g = new PrivacyGuard();
  g.configure({ stateDir: fs.mkdtempSync(path.join(os.tmpdir(), "privacy-")) });
  const seen: string[] = [];
  const base: any = { engine: "claude", launch: async (_a: unknown, prompt: string) => (seen.push(prompt), { agentId: "a", runId: "r" }), followUp: async (_id: string, prompt: string) => (seen.push(prompt), { agentId: "a", runId: "r" }), waitForRun: async () => ({}) };
  // masking() uses the shared guard, so configure that one for this test.
  const shared = guardShared();
  const runners = masking(base);
  await withUsageContext({ runKey: "PROJ-2" }, () => runners.launch({} as any, `Email ${mail("boss")} the report`, "grooming"));
  await withUsageContext({ runKey: "PROJ-2" }, () => runners.followUp("a", `and ${mail("other")}`, "grooming"));
  assert.ok(seen.every((prompt) => !/boss@|other@/.test(prompt)));
  assert.match(seen[0], /Email \[EMAIL#[0-9a-f]{4}\] the report/);
  assert.equal(shared.get("PROJ-2")!.masked.email, 2);
});

test("a text file is rewritten with stand-ins; a picture is listed as not checked, or left out", () => {
  const shared = guardShared();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "files-"));
  const text = path.join(dir, "export.csv");
  fs.writeFileSync(text, `name,email\nMaria,${mail("maria")}\n`);
  assert.equal(protectFile(text, "RUN-3", "warn"), "masked");
  assert.doesNotMatch(fs.readFileSync(text, "utf8"), /maria@/);
  assert.equal(protectFile(text, "RUN-3", "warn"), "clean", "checking again changes nothing");
  const picture = path.join(dir, "screenshot.png");
  fs.writeFileSync(picture, Buffer.from([1, 2, 3]));
  assert.equal(protectFile(picture, "RUN-3", "warn"), "unscanned");
  assert.ok(fs.existsSync(picture));
  assert.equal(protectFile(picture, "RUN-3", "skip"), "removed");
  assert.equal(fs.existsSync(picture), false);
  assert.deepEqual(shared.get("RUN-3")!.unscanned, ["screenshot.png", "screenshot.png (left out)"]);
});

function guardShared() {
  sharedGuard.configure({ stateDir: fs.mkdtempSync(path.join(os.tmpdir(), "privacy-")) });
  return sharedGuard;
}

test("the comment on a story is laid out as a report: headline, figures, kinds with icons, what could not be checked, never a value", () => {
  const g = guard();
  g.protect("prompt", `Ask ${mail("maria")} on +44 20 7946 0958 and ${mail("tom")}`, "PROJ-5");
  g.recordUnscanned("PROJ-5", "scan.pdf");
  const record = g.get("PROJ-5")!;
  const comment = protectionComment(record, "Engineering Agent", "http://localhost:5174");
  assert.match(comment.split("\n")[0], /^:::panel warning$/);
  assert.match(comment.split("\n")[1], /^\*\*Engineering Agent: data protection report\*\* 🛡️/, "the agent's own first line");
  assert.match(comment, /\{status:yellow\|PROTECTED · FILES TO CHECK\}/);
  assert.match(comment, /\*\*3 personal or secret items were masked before the AI saw them\.\*\*/);
  assert.match(comment, /\| ✉️ Email addresses \| \*\*2\*\* \| [█░]{10} \|/);
  assert.match(comment, /\| 📞 Phone numbers \| \*\*1\*\* \|/);
  assert.match(comment, /\| 📎 Files not checked \| 1 \|/);
  assert.match(comment, /scan\.pdf/);
  assert.match(comment, /#privacy/);
  assert.doesNotMatch(comment, /maria@|tom@|7946/);
  const clean = guard();
  clean.protect("prompt", "nothing", "PROJ-6");
  const plain = protectionComment(clean.get("PROJ-6")!, "Engineering Agent");
  assert.match(plain, /^:::panel success/);
  assert.match(plain, /\{status:green\|PROTECTED\}/);
  assert.match(plain, /Nothing personal or secret was found/);
  assert.doesNotMatch(plain, /What was masked/);
  assert.notEqual(protectionSignature(record), protectionSignature(clean.get("PROJ-6")!));
});

test("the comment becomes a panel, real tables and a label in Jira's format, and the agent still recognises it as its own", () => {
  const g = guard();
  g.protect("prompt", `Ask ${mail("maria")}`, "PROJ-7");
  const adf = markdownToAdf(protectionComment(g.get("PROJ-7")!, "Engineering Agent")) as { content: Array<{ type: string; attrs?: { panelType?: string }; content?: any[] }> };
  const types = adf.content.map((node) => node.type);
  assert.equal(types[0], "panel");
  assert.equal(adf.content[0].attrs?.panelType, "success");
  assert.ok(types.filter((type) => type === "table").length >= 2, "at a glance, and what was masked");
  assert.ok(types.includes("codeBlock"), "the example");
  const table = adf.content.find((node) => node.type === "table")!;
  assert.equal(table.content![0].content![0].type, "tableHeader");
  assert.match(JSON.stringify(table.content![0]), /Measure/, "the header is the header, not the first row of figures");
  assert.equal(table.content![1].content![0].type, "tableCell");
  assert.ok(JSON.stringify(adf.content[0]).includes('"type":"status"'), "the verdict is a coloured label");
  // The first text a reader sees is the product name, so the comment is never taken for a person's answer.
  const firstLine = JSON.stringify(adf.content[0].content![0]);
  assert.match(firstLine, /Engineering Agent: data protection report/);
});

test("the live check masks made-up personal data and shows no original in its output", () => {
  const cases = guard().selfTest();
  assert.ok(cases.length >= 5);
  const sensitive = cases.filter((item) => item.total > 0);
  assert.ok(sensitive.length >= 5);
  for (const item of sensitive) assert.notEqual(item.output, item.input);
  const joined = cases.filter((item) => !item.limit).map((item) => item.output).join("\n");
  assert.doesNotMatch(joined, /supplier-industrial|northwind-trading|globex-partners|4111 1111|Sup3rS3cret|AKIAIOSFODNN7EXAMPLE|203\.0\.113\.42|Gonzalez|Becker/);
  const limit = cases.find((item) => item.limit)!;
  assert.equal(limit.total, 0, "the known limit is shown as it is: a name in a sentence is not caught");
  assert.equal(cases.find((item) => item.label === "Nothing sensitive")!.total, 0);
});

test("privacy defaults: masking on, every kind, comments in the tracker", () => {
  const base = testConfig();
  assert.equal(base.privacy.settings.mode, "mask");
  assert.ok(base.privacy.settings.categories.includes("person-name"));
  assert.equal(base.privacy.reportInTracker, true);
  void loadConfig;
});

test("read back from Jira, the report's first line is still the product name, so it is never mistaken for a person's comment", async () => {
  const { adfToText } = await import("../src/connectors/trackers/jira/adf.js");
  const { isAgentComment } = await import("../src/pipeline/grooming/refine.js");
  const g = guard();
  g.protect("prompt", `Ask ${mail("maria")}`, "PROJ-8");
  const text = adfToText(markdownToAdf(protectionComment(g.get("PROJ-8")!, "Engineering Agent")));
  assert.equal(isAgentComment(text, "Engineering Agent"), true, text.split("\n").slice(0, 2).join(" | "));
});
