import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { hederaReader, parseKey } from "../src/connectors/ledger/hedera.js";
import type { LedgerReader } from "../src/connectors/ledger/types.js";
import type { ScmProvider } from "../src/connectors/scm/types.js";
import { parseArgs } from "../src/interfaces/cli/args.js";
import { runOrchestrator } from "../src/pipeline/core/orchestrator.js";
import { receiptRoutes } from "../src/interfaces/server/routes/receipts.js";
import { loadState, saveState } from "../src/pipeline/core/state.js";
import { publishReceipt } from "../src/pipeline/receipts/index.js";
import { fingerprint, readReceiptFile, ReceiptFile, writeReceiptFile } from "../src/pipeline/receipts/receipt.js";
import { verifyReceipt } from "../src/pipeline/receipts/verify.js";
import { impactAnalysisFile, receiptFile } from "../src/platform/config/paths.js";
import { childEnvironment } from "../src/platform/config/env.js";
import { normalizeReceipts, ReceiptSettings } from "../src/platform/receipts/settings.js";
import { deps, fakeAgent, fakeTracker, shippedConfig, stageSubtasks, story, workspaceConfig } from "./helpers.js";

const on: ReceiptSettings = { enabled: true, applications: [], network: "testnet", topicId: "0.0.500", operatorId: "0.0.100", operatorKeyEnv: "HEDERA_OPERATOR_KEY" };

const developed = `Done.

\`\`\`json
{ "repositoriesChanged": ["core-api"], "filesChanged": ["src/role.ts"], "implementationSummary": "Show the admin role",
  "pullRequests": [{ "repository": "core-api", "url": "", "branch": "ACME-1" }], "pullRequestBodies": [{ "repository": "core-api", "body": "## Summary\\n\\nAdmin role is shown." }] }
\`\`\``;

const scm = {
  id: "bitbucket", label: "Bitbucket", location: "", requestNoun: "pull request", credentialHint: "",
  canOpenPullRequests: () => true,
  newPullRequestUrl: () => "",
  openPullRequest: async () => ({ url: "https://bitbucket.org/acme-team/core-api/pull-requests/7", existing: false }),
  pullRequestDetails: async () => ({ id: "7", title: "", description: "", author: "", state: "open", source: "ACME-1", destination: "main", headCommit: "abc123", url: "", files: [], diff: "", comments: [] }),
} as ScmProvider;

/** A topic in memory: what is published can be read back. */
function memoryLedger(restricted = true) {
  const messages: string[] = [];
  const reader: LedgerReader = {
    message: async (topicId, number) => (topicId === on.topicId && messages[number - 1] ? { text: messages[number - 1], publishedAt: "2026-01-01T00:00:00.000Z" } : undefined),
    restricted: async () => restricted,
  };
  return { messages, reader, publish: async (text: string) => ({ sequenceNumber: messages.push(text), transactionId: "0.0.100@1.2" }) };
}

async function finishedRun(receipts: ReceiptSettings, ledger: { publish: (text: string) => Promise<{ sequenceNumber: number; transactionId: string }> }) {
  const { config, workspace, cleanup } = workspaceConfig();
  const target = story("ACME-1", { summary: "Show roles", description: "Acceptance criteria\n- Admin role is shown", subtasks: stageSubtasks() });
  const plan = impactAnalysisFile(config.paths, "ACME-1");
  fs.mkdirSync(path.dirname(plan), { recursive: true });
  fs.writeFileSync(plan, "The approved plan");
  const agent = fakeAgent({ launch: async () => ({ agentId: "a", runId: "r" }), followUp: async (agentId) => ({ agentId, runId: "r" }), waitForRun: async () => ({ id: "r", status: "FINISHED", result: developed }) });
  await runOrchestrator({ ...parseArgs(["ACME-1", "--skip=impact-analysis,developer-testing,integration-testing", "--gate=implementation", "--approve-all"]), startedBy: "ada@acme.test" }, deps({ ...config, receipts }, { tracker: fakeTracker(target), agent, scmFor: () => scm, ledger }));
  const state = loadState(config.paths.stateDir, "ACME-1")!;
  return { state, plan, file: state.receipt ? path.join(workspace, state.receipt.file) : "", cleanup };
}

test("receipts are off in the shipped configuration, and a run then makes and publishes nothing", async () => {
  assert.equal(shippedConfig().receipts.enabled, false);
  assert.deepEqual(shippedConfig({ RECEIPTS_ENABLED: "true", HEDERA_TOPIC_ID: "0.0.500", HEDERA_OPERATOR_ID: "0.0.100" }).receipts, on);
  const ledger = memoryLedger();
  for (const settings of [{ ...on, enabled: false }, { ...on, applications: ["another-app"] }]) {
    const { state, cleanup } = await finishedRun(settings, ledger);
    cleanup();
    assert.equal(state.receipt, undefined);
  }
  assert.deepEqual(ledger.messages, []);
});

test("a finished run saves a receipt that names who approved what, and publishes only its fingerprint", async () => {
  const ledger = memoryLedger();
  const { state, plan, file, cleanup } = await finishedRun(on, ledger);
  try {
    const saved = readReceiptFile(file);
    assert.deepEqual(saved.receipt.stories, [{ key: "ACME-1", summary: "Show roles" }]);
    assert.equal(saved.receipt.pullRequests[0].headCommit, "abc123");
    const approval = saved.receipt.approvals.find((item) => item.gate === "gate_implementation")!;
    assert.equal(approval.by, "ada@acme.test");
    assert.equal(approval.inAdvance, true);
    assert.equal(approval.plans?.[0].name, path.basename(plan));
    assert.equal(state.receipt?.published?.sequenceNumber, 1);
    assert.equal(ledger.messages.length, 1);
    assert.match(ledger.messages[0], /^delivery-receipt:v1:sha256:[0-9a-f]{64}$/);

    const checks = await verifyReceipt(saved, { topicId: on.topicId, reader: ledger.reader, documents: [plan] });
    assert.deepEqual(checks.map((check) => check.ok), [true, true, true]);
    fs.writeFileSync(plan, "Another plan");
    assert.equal((await verifyReceipt(saved, { topicId: on.topicId, reader: ledger.reader, documents: [plan] })).at(-1)!.ok, false);
  } finally {
    cleanup();
  }
});

test("a ledger that cannot be reached does not fail the run, and the same receipt is published later, once", async () => {
  const { state, file, cleanup } = await finishedRun(on, { publish: async () => { throw new Error("no network"); } });
  try {
    assert.equal(state.error, undefined);
    assert.equal(state.receipt?.error, "no network");
    const before = readReceiptFile(file).receipt;
    const ledger = memoryLedger();
    await publishReceipt(file, on, ledger);
    await publishReceipt(file, on, ledger);
    assert.deepEqual(ledger.messages, [fingerprint(before)]);
  } finally {
    cleanup();
  }
});

test("verification fails for a changed receipt, one never published, another topic, and a topic anyone can write to", async () => {
  const ledger = memoryLedger();
  const { file, cleanup } = await finishedRun(on, ledger);
  const saved = readReceiptFile(file);
  cleanup();
  const verified = async (content: ReceiptFile, options: { topicId?: string; reader?: LedgerReader } = {}) =>
    (await verifyReceipt(content, { topicId: on.topicId, reader: ledger.reader, ...options })).every((check) => check.ok);

  assert.equal(await verified(saved), true);
  assert.equal(await verified({ ...saved, receipt: { ...saved.receipt, approvals: [] } }), false);
  assert.equal(await verified({ receipt: saved.receipt }), false);
  assert.equal(await verified(saved, { topicId: "0.0.999" }), false);
  assert.equal(await verified(saved, { reader: { ...ledger.reader, restricted: async () => false } }), false);

  // Someone who changes the receipt and publishes it on a topic of their own can write that topic in the file. It is not used.
  const forged = { ...saved.receipt, approvals: [] };
  const theirs: LedgerReader = { restricted: async () => true, message: async (topicId, number) => (topicId === "0.0.666" ? { text: fingerprint(forged), publishedAt: "" } : ledger.reader.message(topicId, number)) };
  assert.equal(await verified({ receipt: forged, published: { ...saved.published!, topicId: "0.0.666" } }, { reader: theirs }), false);
});

test("the fingerprint depends on the content, not on key order, spacing, or missing values", () => {
  const receipt = { version: 1, nonce: "n", branch: "b", stories: [{ key: "ACME-1", summary: "s" }], risk: undefined } as never;
  const reordered = { stories: [{ summary: "s", key: "ACME-1" }], branch: "b", nonce: "n", version: 1 } as never;
  assert.equal(fingerprint(receipt), fingerprint(reordered));
  assert.notEqual(fingerprint(receipt), fingerprint({ ...(reordered as object), nonce: "m" } as never));
});

test("settings are only checked when receipts are on", () => {
  const raw = { network: "testnet", topic_id: "0.0.500", operator_id: "0.0.100" };
  assert.equal(normalizeReceipts(undefined, []).enabled, false);
  assert.equal(normalizeReceipts({ enabled: false }, []).enabled, false);
  assert.deepEqual(normalizeReceipts({ ...raw, enabled: true, applications: ["acme"] }, ["acme"]), { ...on, applications: ["acme"] });
  assert.throws(() => normalizeReceipts({ ...raw, enabled: true, topic_id: "" }, []), /topic_id/);
  assert.throws(() => normalizeReceipts({ ...raw, enabled: true, operator_id: "me" }, []), /operator_id/);
  assert.throws(() => normalizeReceipts({ ...raw, enabled: true, applications: ["typo"] }, ["acme"]), /typo/);
  assert.throws(() => normalizeReceipts({ network: "othernet" }, []), /network/);
});

test("the key is accepted as hex or DER, and a bad one is refused without repeating it", async (t) => {
  const sdk = await import("@hiero-ledger/sdk").catch(() => undefined);
  if (!sdk) return t.skip("the optional SDK is not installed");
  const key = sdk.PrivateKey.generateECDSA();
  for (const text of [key.toStringRaw(), `0x${key.toStringRaw()}`, key.toStringDer()]) assert.equal(parseKey(sdk, text, "KEY").publicKey.toStringRaw(), key.publicKey.toStringRaw());
  assert.throws(() => parseKey(sdk, "0xabc", "KEY"), (error: Error) => /KEY is not a private key/.test(error.message) && !error.message.includes("0xabc"));
});

test("the Hedera reader decodes a mirror node message, and the key never reaches the agent or the tests", async () => {
  const seen: string[] = [];
  const answer = async (url: unknown) => {
    seen.push(String(url));
    if (String(url).endsWith("/messages/9")) return new Response("{}", { status: 404 });
    if (String(url).endsWith("/messages/3")) return Response.json({ message: Buffer.from("hello").toString("base64"), consensus_timestamp: "1767225600.000000001" });
    return Response.json({ submit_key: null });
  };
  const reader = hederaReader("mainnet", answer as typeof fetch);
  assert.deepEqual(await reader.message("0.0.500", 3), { text: "hello", publishedAt: "2026-01-01T00:00:00.000Z" });
  assert.equal(await reader.message("0.0.500", 9), undefined);
  assert.equal(await reader.restricted("0.0.500"), false);
  assert.ok(seen.every((url) => url.startsWith("https://mainnet-public.mirrornode.hedera.com/api/v1/topics/0.0.500")));
  assert.deepEqual(childEnvironment({ HEDERA_OPERATOR_KEY: "secret", PATH: "/bin" }), { PATH: "/bin" });
});

test("a receipt cannot point the reader at another topic through its message number", async () => {
  const receipt = { version: 1, stories: [], documents: [] } as never;
  // The mirror node address "topics/0.0.500/messages/../../0.0.666/messages/1" is topic 0.0.666's.
  const answer = async (url: unknown) =>
    new URL(String(url)).pathname.endsWith("/topics/0.0.666/messages/1")
      ? Response.json({ message: Buffer.from(fingerprint(receipt)).toString("base64"), consensus_timestamp: "1767225600.0" })
      : Response.json({ submit_key: {} });
  const forged = { receipt, published: { sequenceNumber: "../../0.0.666/messages/1", transactionId: "", network: "testnet", topicId: on.topicId } } as never;
  const checks = await verifyReceipt(forged, { topicId: on.topicId, reader: hederaReader("testnet", answer as typeof fetch) });
  assert.equal(checks.every((check) => check.ok), false);
});

test("the console lists a person's own receipts and verifies one only against a topic given to it", async () => {
  const ledger = memoryLedger();
  const { config, cleanup } = workspaceConfig();
  try {
    const receipt = (key: string) => ({ version: 1, nonce: key, createdAt: "2026-01-01T00:00:00.000Z", stories: [{ key, summary: "" }], documents: [] }) as never;
    for (const [key, owner] of [["ACME-1", "ada@acme.test"], ["ACME-2", "bob@acme.test"], ["ACME-3", undefined]] as const) {
      saveState(config.paths.stateDir, { storyKey: key, storyKeys: [key], launch: { startedBy: owner }, pullRequests: [] } as never);
      const file = receiptFile(config.paths, key, "2026-01-01T00:00:00.000Z");
      writeReceiptFile(file, { receipt: receipt(key) });
      await publishReceipt(file, on, ledger);
    }
    fs.writeFileSync(path.join(config.paths.outputs.releases, "ACME-1", "RECEIPT_broken.json"), "{");

    const call = async (method: string, pathname: string, body: unknown = {}, admin = false) => {
      let answer: any;
      const ctx = { config: { ...config, receipts: on }, send: (_: unknown, status: number, payload: object) => void (answer = { status, ...payload }), readBody: async () => body, principalOf: () => ({ id: "ada@acme.test", admin }) } as never;
      assert.equal(await receiptRoutes(ctx, { method } as never, {} as never, new URL(`http://x${pathname}`), () => ledger.reader), true);
      return answer;
    };
    const mine = await call("GET", "/api/receipts");
    assert.deepEqual(mine.receipts.map((item: any) => item.key), ["ACME-1"]);
    assert.equal(mine.receipts[0].fingerprint, ledger.messages[0]);
    assert.equal((await call("GET", "/api/receipts", {}, true)).receipts.length, 3);

    const file = mine.receipts[0].file;
    assert.equal((await call("POST", "/api/receipts/verify", { file, topicId: on.topicId, network: "testnet" })).verified, true);
    assert.equal((await call("POST", "/api/receipts/verify", { file: { ...file, receipt: { ...file.receipt, branch: "other" } }, topicId: on.topicId })).verified, false);
    for (const bad of [{ file }, { file, topicId: "0.0.5/../6" }, { file: {}, topicId: on.topicId }, { file, topicId: on.topicId, network: "evil.example" }]) assert.equal((await call("POST", "/api/receipts/verify", bad)).status, 400);
  } finally {
    cleanup();
  }
});
