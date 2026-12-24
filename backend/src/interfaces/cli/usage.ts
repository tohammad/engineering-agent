import { loadEnv } from "../../platform/config/env.js";
import { loadConfig } from "../../platform/config/index.js";
import { openUsageStore } from "../../platform/usage/store.js";
import { buildUsageReport } from "../../platform/usage/service.js";
import { formatMetric } from "../../platform/usage/windows.js";

loadEnv();
const config = loadConfig();
const args = process.argv.slice(2);
const only = args.find((arg) => arg.startsWith("--account="))?.slice("--account=".length);
const asJson = args.includes("--json");

if (only && !config.accounts.some((item) => item.id === only)) {
  console.error(`There is no account "${only}". Accounts: ${config.accounts.map((item) => item.id).join(", ")}.`);
  process.exit(1);
}

const store = await openUsageStore(config.history, config.paths.stateDir);
const report = await buildUsageReport(store, { ...config, accounts: config.accounts.filter((item) => !only || item.id === only) });
await store.close();

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`Token usage (${report.timeZone}), ${report.level === "ok" ? "no warnings" : `worst level: ${report.level}`}.`);
  for (const item of report.accounts) {
    console.log(`\n${item.accountId} (${item.engine}${item.plan ? `, ${item.plan}` : ""}${item.subscription ? `, ${item.subscription}` : ""})`);
    const line = (label: string, tally: typeof item.day.tally) => console.log(`  ${label}: ${item.metered ? `${formatMetric("tokens", tally.tokens)} tokens, ${formatMetric("costUsd", tally.costUsd)}, ` : ""}${tally.runs} run${tally.runs === 1 ? "" : "s"}`);
    line("Today", item.day.tally);
    line("This month", item.month.tally);
    for (const limit of item.limits) console.log(`  ${limit.message}`);
    for (const window of item.planWindows) console.log(`  Plan ${window.label}: ${window.utilization === undefined ? window.status ?? "unknown" : `${Math.floor(window.utilization)}% used`}${window.stale ? " (reading is old)" : ""}`);
    if (!item.limits.length && !item.planWindows.length) console.log("  No limits declared. Add plan and limits for this account in accounts.yaml to be warned.");
  }
  if (report.alerts.length) {
    console.log("\nWarnings");
    for (const alert of report.alerts) console.log(`  [${alert.level}] ${alert.detail}`);
  }
  for (const note of report.notes) console.log(`\n${note}`);
}
