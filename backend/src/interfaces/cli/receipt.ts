import path from "node:path";

import { createHederaTopic, hederaReader, hederaWriter } from "../../connectors/ledger/hedera.js";
import { publishReceipt } from "../../pipeline/receipts/index.js";
import { readReceiptFile } from "../../pipeline/receipts/receipt.js";
import { verifyReceipt } from "../../pipeline/receipts/verify.js";
import { loadState, saveState } from "../../pipeline/core/state.js";
import { loadEnv } from "../../platform/config/env.js";
import { loadConfig } from "../../platform/config/index.js";
import { normalizeReceipts } from "../../platform/receipts/settings.js";

const usage = `Usage:
  npm run receipt -- verify <receipt.json> [document ...] [--topic=0.0.x] [--network=testnet|mainnet]
  npm run receipt -- publish <KEY>
  npm run receipt -- create-topic`;

/**
 * verify         Checks a receipt, and any documents given with it, against the public ledger. Needs no account.
 * publish        Publishes a run's receipt that could not be published when the run finished.
 * create-topic   Creates the topic for receipts.topic_id, once per installation.
 */
async function main() {
  loadEnv();
  const { receipts, paths } = loadConfig();
  const [command, ...rest] = process.argv.slice(2);
  const [target, ...documents] = rest.filter((arg) => !arg.startsWith("--"));
  const value = (name: string) => rest.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);

  if (command === "verify" && target) {
    const topicId = value("topic") ?? receipts.topicId;
    if (!topicId) throw new Error("Give the issuer's topic with --topic=0.0.x. Ask them for it: the one written in the receipt proves nothing.");
    const { network } = normalizeReceipts({ network: value("network") ?? receipts.network }, []);
    const file = readReceiptFile(target);
    const checks = await verifyReceipt(file, { topicId, reader: hederaReader(network), documents });
    console.log(`${file.receipt.stories.map((story) => `${story.key} ${story.summary}`).join("\n")}\nHedera ${network}\n`);
    for (const check of checks) console.log(`${check.ok ? "✓" : "✗"} ${check.text}`);
    const verified = checks.every((check) => check.ok);
    console.log(`\n${verified ? "VERIFIED" : "NOT VERIFIED"}`);
    process.exit(verified ? 0 : 1);
  }
  if (command === "publish" && target) {
    if (!receipts.enabled) throw new Error("Receipts are off. Set receipts.enabled in agent.yaml.");
    const state = loadState(paths.stateDir, target);
    if (!state?.receipt) throw new Error(`${target} has no receipt.`);
    const published = await publishReceipt(path.resolve(paths.workspaceRoot, state.receipt.file), receipts, hederaWriter(receipts));
    state.receipt = { file: state.receipt.file, published };
    saveState(paths.stateDir, state);
    console.log(`Published to Hedera ${published.network} topic ${published.topicId}, message ${published.sequenceNumber}.`);
    return;
  }
  if (command === "create-topic") {
    const topicId = await createHederaTopic(receipts);
    console.log(`Created ${topicId} on Hedera ${receipts.network}. Put it in backend/.env as HEDERA_TOPIC_ID (receipts.topic_id in agent.yaml), and give it to whoever will verify your receipts.`);
    return;
  }
  throw new Error(usage);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
