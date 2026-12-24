import type { AgentConfig } from "../../platform/config/index.js";
import type { ApplicationKafka, KafkaClusterInfo } from "../../model/kafka.js";
import { KafkaJsDriver, type KafkaDriver } from "./driver.js";
import { KafkaExplorer } from "./service.js";
import { clusterInfo, resolveConnection } from "./settings.js";

export { KafkaExplorer, isInternalTopic } from "./service.js";
export { readApplicationKafka, normalizeKafka, clusterInfo, resolveConnection, brokerList, missingNames, noteFor } from "./settings.js";
export { decodePayload, planRanges, selectMessages, nextCursor, matches, partitionLag } from "./decode.js";
export type { KafkaDriver, RawMessage, GroupDescription, TopicMetadata } from "./driver.js";

/** The Kafka clusters of one application, with one explorer (and connection) kept per cluster. */
export class KafkaHub {
  private readonly explorers = new Map<string, KafkaExplorer>();

  constructor(
    readonly applicationId: string,
    readonly settings: ApplicationKafka,
    private readonly makeDriver: (clusterId: string) => KafkaDriver,
    private readonly env: NodeJS.ProcessEnv = process.env
  ) {}

  /** The clusters a caller may see: one marked admins_only is left out for everyone else. */
  clusters(admin: boolean): KafkaClusterInfo[] {
    return this.settings.clusters.filter((cluster) => admin || !cluster.adminsOnly).map((cluster) => clusterInfo(cluster, this.env));
  }

  explorer(clusterId: string, admin: boolean): KafkaExplorer {
    const cluster = this.settings.clusters.find((item) => item.id === clusterId);
    // A cluster the caller may not see is answered the same as one that does not exist.
    if (!cluster || (cluster.adminsOnly && !admin)) throw Object.assign(new Error(`No Kafka cluster "${clusterId}".`), { status: 404 });
    let explorer = this.explorers.get(cluster.id);
    if (!explorer) {
      explorer = new KafkaExplorer(cluster, this.settings, this.makeDriver(cluster.id), this.env);
      this.explorers.set(cluster.id, explorer);
    }
    return explorer;
  }

  async close() {
    await Promise.all([...this.explorers.values()].map((explorer) => explorer.close()));
    this.explorers.clear();
  }
}

const shared = new Map<string, KafkaHub>();

/**
 * The Kafka clusters of an application. Without an application id, the one application that lists clusters is used. Connections are made
 * on first use and kept per application, so they survive between requests.
 */
export function kafkaFor(config: AgentConfig, applicationId?: string): KafkaHub {
  const apps = config.applications.filter((app) => app.enabled && app.kafka && (!applicationId || app.id === applicationId));
  if (apps.length !== 1) {
    throw new Error(apps.length === 0 ? "No application lists Kafka clusters. Add kafka.yaml to its folder in agent-config." : `More than one application lists Kafka clusters (${apps.map((app) => app.id).join(", ")}). Name one.`);
  }
  const app = apps[0];
  let hub = shared.get(app.id);
  if (!hub) {
    const settings = app.kafka!;
    hub = new KafkaHub(app.id, settings, (clusterId) => {
      const cluster = settings.clusters.find((item) => item.id === clusterId)!;
      return lazyDriver(() => new KafkaJsDriver(resolveConnection(cluster)));
    });
    shared.set(app.id, hub);
  }
  return hub;
}

/**
 * A driver made on first use, so a cluster whose ${NAME} values are missing still lists (as "not set up") and tells why only when opened.
 * A driver that could not be made is tried again next time, after backend/.env is fixed and the listener restarted.
 */
function lazyDriver(make: () => KafkaDriver): KafkaDriver {
  let driver: KafkaDriver | undefined;
  const get = () => (driver ??= make());
  return new Proxy({} as KafkaDriver, {
    get: (_target, name: keyof KafkaDriver | "then") => {
      // Not a promise: without this, awaiting the driver would call through to a method named then.
      if (name === "then") return undefined;
      if (name === "close") return () => (driver ? driver.close() : Promise.resolve());
      return (...args: unknown[]) => (get()[name] as (...items: unknown[]) => unknown)(...args);
    },
  });
}
