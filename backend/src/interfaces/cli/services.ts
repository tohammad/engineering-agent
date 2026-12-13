import "../../polyfills.js";
import { loadEnv } from "../../platform/config/env.js";
import { loadConfig } from "../../platform/config/index.js";
import { servicesFor, type ServiceResult, type ServiceStatus } from "../../platform/services/index.js";

/**
 * npm run services -- status [<service|group>]     what is running (docker containers and the processes the agent started)
 * npm run services -- start  [<service|group>|all] [--debug]  starts them in order, what they depend on first; waits for each port.
 *                                                   --debug starts Go, Node and Python services with the debugger listening.
 *                                                   Attach from that application's debug/launch.json (agent-config/applications/<id>/debug/launch.json).
 * npm run services -- stop   [<service|group>|all]  stops them (only processes the agent started; containers are stopped, not removed)
 * npm run services -- free   [<service|group>|all]  kills whatever is listening on those service ports, including a process the agent did not start
 * npm run services -- restart [<service|group>|all]
 * npm run services -- logs <service> [--lines=100]  the last lines of a process's log
 * npm run services -- list                          the services and groups defined in services.yaml
 * Add --app=<id> when more than one application lists services. Definitions live in agent-config/applications/<id>/services.yaml.
 */
const icon: Record<string, string> = { running: "●", starting: "◐", stopped: "○", external: "◆", failed: "✗" };

function printStatus(rows: ServiceStatus[]) {
  const width = Math.max(...rows.map((row) => row.id.length), 4);
  let group = "";
  for (const row of rows) {
    if (row.group !== group) { group = row.group; console.log(`\n${group}`); }
    console.log(`  ${icon[row.state] ?? "?"} ${row.id.padEnd(width)}  ${row.state.padEnd(8)} ${row.port ? `:${row.port}`.padEnd(7) : "       "} ${row.debugPort ? (row.debug ? `🐞 :${row.debugPort} ` : "") : ""}${row.detail ?? ""}`);
  }
  console.log("\n● running  ◐ starting  ○ stopped  ◆ running outside the agent");
}

function printResults(rows: ServiceResult[]) {
  for (const row of rows) console.log(`  ${row.action === "failed" ? "✗" : row.action === "skipped" ? "–" : "✓"} ${row.id}: ${row.message}`);
  if (rows.some((row) => row.action === "failed")) process.exitCode = 1;
}

async function main() {
  loadEnv();
  const args = process.argv.slice(2);
  const command = args.find((arg) => !arg.startsWith("--")) ?? "status";
  const target = args.filter((arg) => !arg.startsWith("--"))[1];
  const app = args.find((arg) => arg.startsWith("--app="))?.slice(6);
  const services = servicesFor(loadConfig(), app);

  if (command === "list") {
    for (const item of services.definitions()) console.log(`${item.group.padEnd(12)} ${item.id.padEnd(22)} ${item.kind.padEnd(9)} ${item.label}${item.dependsOn.length ? `  (needs ${item.dependsOn.join(", ")})` : ""}`);
  } else if (command === "status") printStatus(await services.status(target));
  else if (command === "start") printResults(await services.start(target, { debug: args.includes("--debug") }));
  else if (command === "stop") printResults(await services.stop(target));
  else if (command === "free") printResults(await services.freePort(target));
  else if (command === "restart") printResults(await services.restart(target, args.includes("--debug") ? { debug: true } : args.includes("--no-debug") ? { debug: false } : {}));
  else if (command === "logs") {
    if (!target) throw new Error("Usage: npm run services -- logs <service> [--lines=100]");
    console.log(services.logs(target, Number(args.find((arg) => arg.startsWith("--lines="))?.slice(8) ?? 100)));
  } else throw new Error("Usage: npm run services -- status|start|stop|restart|free|logs|list [service|group|all] [--app=<id>]");
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
