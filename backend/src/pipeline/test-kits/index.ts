import path from "node:path";
import { applicationById, type AgentConfig } from "../../platform/config/index.js";
import { servicesFor } from "../../platform/services/index.js";
import { kafkaFor } from "../../connectors/kafka/index.js";
import { investigateLogs, logsCatalog } from "../../connectors/logs/index.js";
import type { TestKitEnvironment } from "../../model/test-kits.js";
import { TestKitRunner, type TestKitDeps } from "./runner.js";

export { TestKitRunner, readableLine, type TestKitDeps } from "./runner.js";
export { kitKeyPattern, normalizeKit, fill, valuesFor, missingValues } from "./kit.js";

/** Where an application's results are kept: <stateDir>/test-kits/<application>. */
export const testKitResultsDir = (config: AgentConfig, applicationId: string) => path.join(config.paths.stateDir, "test-kits", applicationId);

/**
 * The test kits of an application (its test-kits folder in agent-config). "local" sends messages to a Kafka cluster that allows it and reads
 * the logs of the local services; each ready logs.yaml environment searches its logs and leaves the sending to that environment.
 */
export function testKitsFor(config: AgentConfig, applicationId: string, admin: boolean): TestKitRunner {
  const app = applicationById(config.applications, applicationId);
  if (!app.dir) throw Object.assign(new Error(`${app.name} has no folder in agent-config, so it has no test kits.`), { status: 400 });
  const clusters = (app.kafka?.clusters ?? []).filter((cluster) => cluster.produce && (admin || !cluster.adminsOnly));
  const local: TestKitEnvironment = {
    id: "local",
    label: "Local",
    kind: "local",
    ready: Boolean(app.services),
    ...(app.services ? (clusters.length ? {} : { detail: "No Kafka cluster allows sending (produce: true in kafka.yaml), so steps that send a message cannot run." }) : { detail: "Add services.yaml to the application's folder, so its local logs can be read." }),
  };
  const logs = logsCatalog(config)[app.id];
  const remote: TestKitEnvironment[] = (logs?.environments ?? []).filter((item) => item.ready).map((item) => ({ id: item.id, label: item.label, kind: "logs", ready: logs!.ready }));

  const deps: TestKitDeps = {
    async produce(message) {
      const cluster = message.cluster ? clusters.find((item) => item.id === message.cluster) : clusters.find((item) => !item.confirm);
      if (!cluster) throw Object.assign(new Error(message.cluster ? `Kafka cluster "${message.cluster}" does not allow sending.` : "No Kafka cluster allows sending without a typed confirmation. Set produce: true on the local cluster in kafka.yaml."), { status: 400 });
      // A cluster that asks for its id to be typed is sent to from the Kafka page only, by a person.
      if (cluster.confirm) throw Object.assign(new Error(`${cluster.label} asks for a typed confirmation. Send this message from the Kafka page.`), { status: 400 });
      const result = await kafkaFor(config, app.id).explorer(cluster.id, admin).produce({ topic: message.topic, value: message.value, ...(message.key !== undefined ? { key: message.key } : {}) });
      return { cluster: cluster.id, partition: result.partition, offset: String(result.offset) };
    },
    logFile: (serviceId) => servicesFor(config, app.id).logFile(serviceId),
    async notRunning(serviceIds) {
      const statuses = await servicesFor(config, app.id).status();
      return serviceIds.filter((id) => !statuses.some((item) => item.id === id && (item.state === "running" || item.state === "external")));
    },
    async searchLogs(environment, text, logService, minutes) {
      const result = await investigateLogs(config, app.id, { environment: environment as "dev" | "uat" | "prod", view: "all", text, minutes: minutes as 15, groups: [], services: logService ? [logService] : [], codes: [] });
      return result.events.map((event) => event.message);
    },
  };
  return new TestKitRunner(app.dir, testKitResultsDir(config, app.id), [local, ...remote], deps);
}
