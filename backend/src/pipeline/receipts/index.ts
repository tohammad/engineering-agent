import path from "node:path";

import { hederaWriter } from "../../connectors/ledger/hedera.js";
import type { LedgerWriter } from "../../connectors/ledger/types.js";
import { impactAnalysisFile, integrationReportFile, receiptFile, releaseReportFile, testPlanFile } from "../../platform/config/paths.js";
import type { ReceiptSettings } from "../../platform/receipts/settings.js";
import type { RunContext } from "../core/deps.js";
import { saveState } from "../core/state.js";
import { pullRequestId } from "../stages/evidence.js";
import { repositoryName } from "../stages/pull-request.js";
import { buildReceipt, fingerprint, readReceiptFile, writeReceiptFile } from "./receipt.js";

/**
 * Writes the receipt of a finished run and publishes its fingerprint, when the installation turned receipts on. The file is
 * saved first, so a ledger that cannot be reached never undoes a finished run: it is published later with npm run receipt.
 */
export async function issueReceipt(run: RunContext) {
  const { config, state, app, stories, deps, log } = run;
  const settings = config.receipts;
  if (!settings.enabled || (settings.applications.length > 0 && !settings.applications.includes(app.id))) return;
  if (!state.pullRequests.some((pr) => pr.url)) return;

  try {
    const { paths } = config;
    const keys = stories.map((story) => story.key);
    const fileKey = keys.length === 1 ? keys[0] : run.scope.branch;
    const receipt = buildReceipt({
      state,
      stories,
      application: app.name,
      branch: run.scope.branch,
      headCommits: await headCommits(run),
      documents: [releaseReportFile(paths, fileKey), ...keys.flatMap((key) => [impactAnalysisFile(paths, key), testPlanFile(paths, key)]), integrationReportFile(paths, fileKey)],
    });
    const file = receiptFile(paths, state.storyKey, receipt.createdAt);
    writeReceiptFile(file, { receipt });
    state.receipt = { file: path.relative(paths.workspaceRoot, file) };
    saveState(paths.stateDir, state);
    state.receipt = { ...state.receipt, published: await publishReceipt(file, settings, deps.ledger ?? hederaWriter(settings)) };
    log(`Receipt published to Hedera ${settings.network} topic ${settings.topicId}, message ${state.receipt.published!.sequenceNumber}: ${state.receipt.file}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (state.receipt && !state.receipt.published) state.receipt.error = message;
    log(`The receipt was not published: ${message} The run itself is not affected. Try again with: npm run receipt -- publish ${state.storyKey}`);
  }
  saveState(config.paths.stateDir, state);
}

/** Publishes a saved receipt's fingerprint and writes where it went into the file. A receipt already published is left alone. */
export async function publishReceipt(file: string, settings: ReceiptSettings, writer: LedgerWriter) {
  const content = readReceiptFile(file);
  if (!content.published) {
    content.published = { network: settings.network, topicId: settings.topicId, ...(await writer.publish(fingerprint(content.receipt))) };
    writeReceiptFile(file, content);
  }
  return content.published;
}

/** The last commit of each pull request, as the source control host reports it. */
async function headCommits({ scm, state, app, log }: RunContext) {
  const found: Record<string, string> = {};
  for (const pr of state.pullRequests) {
    const id = pr.url && pullRequestId(pr.url);
    if (!pr.url || !id || !scm.pullRequestDetails) continue;
    try {
      const { headCommit } = await scm.pullRequestDetails(repositoryName(pr.repository, app), id);
      if (headCommit) found[pr.url] = headCommit;
    } catch (error) {
      log(`Receipt: could not read the commit of ${pr.url}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return found;
}
