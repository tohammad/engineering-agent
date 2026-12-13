import "../../polyfills.js";
import { formatAccount, resolveAccount } from "../../platform/config/accounts.js";
import { runOrchestrator } from "../../pipeline/core/orchestrator.js";
import { runNeedsTracker } from "../../pipeline/core/story-doc.js";
import { bootstrap, openHistoryStore, openScenarios, orchestratorDeps } from "../../runtime.js";
import { assertTrackerReady } from "../../connectors/trackers/index.js";
import { recordRunProcess } from "../../platform/run/activity.js";
import { parseArgs } from "./args.js";

async function main() {
  let forget = () => {};
  const runtime = bootstrap();
  const history = await openHistoryStore(runtime.config.history);
  const scenarios = await openScenarios(runtime);
  try {
    const options = parseArgs(process.argv.slice(2), runtime.keys);
    if (runNeedsTracker(options, runtime.config.paths)) assertTrackerReady(runtime.tracker);
    console.log(`Agent account: ${formatAccount(resolveAccount(runtime.config, options.account))}`);
    // The console is another process. This record tells it the run is going, so it shows it as running and not as stuck.
    forget = recordRunProcess(runtime.config.paths.stateDir, [...new Set([options.storyKey, ...options.storyKeys])]);
    await runOrchestrator(options, orchestratorDeps(runtime, options, undefined, history));
  } finally {
    forget();
    await history?.close();
    await scenarios.store.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
