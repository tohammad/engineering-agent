import { loadEnv } from "../../platform/config/env.js";
import { loadConfig } from "../../platform/config/index.js";
import { notifier } from "../../platform/notify/notifier.js";
import { whatsappChannel } from "../../platform/whatsapp/channel.js";
import { WhatsappClient } from "../../platform/whatsapp/client.js";
import { TeamsClient } from "../../platform/teams/client.js";
import { teamsChannel } from "../../platform/teams/channel.js";
import { ConversationStore } from "../../platform/teams/conversations.js";
import path from "node:path";

loadEnv();
const config = loadConfig();
notifier.configure(config.notifications, config.product.name);
if (config.whatsapp.enabled) notifier.addChannel(whatsappChannel(config.whatsapp, new WhatsappClient(config.whatsapp)));
if (config.teamsBot.enabled) notifier.addChannel(teamsChannel(config.teamsBot, new TeamsClient(config.teamsBot), new ConversationStore(path.join(config.paths.stateDir, "teams-conversations.json"))));
const command = process.argv[2] ?? "status";

if (command === "samples") {
  // Examples of the real messages, clearly marked, so you can see what you will get before it happens.
  const { runEndedMessage, reviewDoneMessage } = await import("../../platform/notify/cards.js");
  const mark = (message: NonNullable<ReturnType<typeof runEndedMessage>>) => ({ ...message, title: `[Sample] ${message.title}`, runId: undefined, actions: undefined });
  const samples = [
    mark(runEndedMessage({ storyKeys: ["PROJ-101"], status: "completed", summary: "Export fails on large files", application: "Shop", rootCause: { summary: "The export reads the whole file into memory before streaming it.", confidence: "high", suspectFiles: ["src/export/export.service.ts", "src/export/stream.ts"], proposedFix: "Stream the rows in chunks of 500." } })!),
    mark(runEndedMessage({ storyKeys: ["PROJ-102"], status: "completed", summary: "Export fails on large files", application: "Shop", pullRequests: ["https://example.com/pr/42"], rootCause: { summary: "The export reads the whole file into memory.", confidence: "high", suspectFiles: [], proposedFix: "" }, review: { passed: true, rounds: 2 }, tests: { passed: 41, failed: 0 } })!),
    mark(runEndedMessage({ runId: "PROJ-103", storyKeys: ["PROJ-103"], status: "waiting", pendingGate: "gate_pr", summary: "Notes autosave", application: "Shop", review: { passed: true, rounds: 1 }, tests: { passed: 12, failed: 0 } })!),
    mark(runEndedMessage({ storyKeys: ["PROJ-104"], status: "failed", summary: "Trim helper", failedPhase: "integration_testing", message: "Suite local-api failed: 2 tests failed" })!),
    { ...reviewDoneMessage({ id: "r", status: "done", repository: "billing", pullRequestId: "18280", title: "AI Overview tab", author: "Ana", files: 12, additions: 340, deletions: 20, rating: { score: 68, label: "Fair", verdict: "request_changes", bar: 75, meetsBar: false }, issues: [{ severity: "major", title: "No test for the empty state" }, { severity: "major", title: "Unbounded query in the list endpoint" }, { severity: "minor", title: "Naming" }] }), title: "[Sample] PR review 68/100: request changes" },
  ];
  for (const message of samples) await notifier.send(message, `sample:${Date.now()}:${message.title}`);
  console.log(`Sent ${samples.length} samples to ${notifier.enabled ? "your channels" : "nothing: notifications are off"}.`);
} else if (command === "test") {
  console.log(await notifier.test());
} else {
  const where = [...(config.notifications.teamsWebhookUrl ? [`Teams (${config.notifications.events.join(", ")})`] : []), ...(config.teamsBot.enabled ? [`Teams chat to ${config.teamsBot.people.length} ${config.teamsBot.people.length === 1 ? "person" : "people"} (${config.teamsBot.events.join(", ")})`] : []), ...(config.whatsapp.enabled ? [`WhatsApp to ${config.whatsapp.people.length} ${config.whatsapp.people.length === 1 ? "person" : "people"} (${config.whatsapp.events.join(", ")})`] : [])];
  console.log(where.length ? `Notifications go to: ${where.join("; ")}.` : "Notifications are off. Set notifications.teams_webhook_env, teams or whatsapp in agent.yaml and the variables in backend/.env.");
  console.log("Send a test message: npm run notify -- test");
}
