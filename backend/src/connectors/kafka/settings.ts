import fs from "node:fs";
import path from "node:path";
import yaml from "yaml";
import type { ApplicationKafka, KafkaClusterInfo, KafkaClusterSettings, KafkaSaslMechanism, KafkaSecurityProtocol, KafkaTopicNote } from "../../model/kafka.js";

const idPattern = /^[\w.-]+$/;
/** Kafka's own rule for topic names. */
export const topicPattern = /^[A-Za-z0-9._-]{1,249}$/;
const reference = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;
const protocols: KafkaSecurityProtocol[] = ["plaintext", "ssl", "sasl_plaintext", "sasl_ssl"];
const mechanisms: KafkaSaslMechanism[] = ["plain", "scram-sha-256", "scram-sha-512"];

/** Reads applications/<id>/kafka.yaml. A missing file means the application shows no Kafka page. */
export function readApplicationKafka(dir: string | undefined): ApplicationKafka | undefined {
  if (!dir) return undefined;
  const file = path.join(dir, "kafka.yaml");
  if (!fs.existsSync(file)) return undefined;
  // Not interpolated here: a ${NAME} is read when the console connects, so a secret is not copied into the loaded configuration.
  return normalizeKafka((yaml.parse(fs.readFileSync(file, "utf8")) ?? {}) as RawKafka, file);
}

const text = (value: unknown) => (value === undefined || value === null ? "" : String(value).trim());

export function normalizeKafka(raw: RawKafka, source = "kafka.yaml"): ApplicationKafka {
  const clusters: KafkaClusterSettings[] = [];
  for (const entry of raw.clusters ?? []) {
    const id = text(entry.id);
    if (!idPattern.test(id)) throw new Error(`${source}: every cluster needs an id of letters, digits, dot, dash or underscore (got "${entry.id ?? ""}").`);
    if (clusters.some((item) => item.id === id)) throw new Error(`${source}: cluster "${id}" is listed twice.`);
    const brokers = (Array.isArray(entry.brokers) ? entry.brokers : text(entry.brokers) ? [entry.brokers] : []).map(text).filter(Boolean);
    if (brokers.length === 0) throw new Error(`${source}: cluster ${id} needs brokers (host:port, or a \${NAME} from backend/.env).`);
    const securityProtocol = text(entry.security_protocol) || "plaintext";
    const saslMechanism = text(entry.sasl_mechanism) || "plain";
    // A literal value is checked now; a ${NAME} is checked when it is resolved.
    if (!securityProtocol.includes("${") && !protocols.includes(securityProtocol.toLowerCase() as KafkaSecurityProtocol)) throw new Error(`${source}: cluster ${id} has security_protocol "${securityProtocol}". Use ${protocols.join(", ")}.`);
    if (!saslMechanism.includes("${") && !mechanisms.includes(saslMechanism.toLowerCase() as KafkaSaslMechanism)) throw new Error(`${source}: cluster ${id} has sasl_mechanism "${saslMechanism}". Use ${mechanisms.join(", ")}.`);
    if (text(entry.password) && !text(entry.password).includes("${")) throw new Error(`${source}: cluster ${id} has a password written in the file. Put it in backend/.env and write \${NAME} here.`);
    clusters.push({
      id,
      label: text(entry.label) || id,
      ...(text(entry.description) ? { description: text(entry.description) } : {}),
      brokers,
      securityProtocol,
      saslMechanism,
      ...(text(entry.username) ? { username: text(entry.username) } : {}),
      ...(text(entry.password) ? { password: text(entry.password) } : {}),
      ...(text(entry.ca_cert) ? { caCert: text(entry.ca_cert) } : {}),
      produce: entry.produce === true,
      confirm: entry.confirm === true,
      mask: entry.mask === true,
      adminsOnly: entry.admins_only === true,
      ...(text(entry.topic_prefix) ? { topicPrefix: text(entry.topic_prefix) } : {}),
    });
  }
  const topics: KafkaTopicNote[] = [];
  for (const entry of raw.topics ?? []) {
    const name = text(entry.name);
    if (!topicPattern.test(name)) throw new Error(`${source}: topic "${entry.name ?? ""}" is not a valid topic name.`);
    if (topics.some((item) => item.name === name)) throw new Error(`${source}: topic "${name}" is described twice.`);
    const list = (value: unknown) => (Array.isArray(value) ? value : text(value) ? [value] : []).map(text).filter(Boolean);
    topics.push({
      name,
      ...(text(entry.description) ? { description: text(entry.description) } : {}),
      producers: list(entry.producers),
      consumers: list(entry.consumers),
      ...(text(entry.key) ? { key: text(entry.key) } : {}),
      ...(text(entry.example) ? { example: String(entry.example).trim() } : {}),
      ...(text(entry.group) ? { group: text(entry.group) } : {}),
      aliases: list(entry.aliases),
    });
  }
  const prefix = text(raw.settings?.browse_group_prefix) || "engineering-agent-browse";
  if (!idPattern.test(prefix)) throw new Error(`${source}: settings.browse_group_prefix "${prefix}" may hold only letters, digits, dot, dash or underscore.`);
  return { clusters, topics, browseGroupPrefix: prefix };
}

/** The application's notes on a topic: by its name, by its name without the cluster's prefix, or by one of the notes' aliases. */
export function noteFor(topics: KafkaTopicNote[], name: string, prefix?: string): KafkaTopicNote | undefined {
  const plain = prefix && name.startsWith(prefix) ? name.slice(prefix.length) : undefined;
  const alias = (pattern: string) => (pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : pattern === name);
  return topics.find((item) => item.name === name) ?? (plain ? topics.find((item) => item.name === plain) : undefined) ?? topics.find((item) => item.aliases.some(alias));
}

/** The names a cluster's settings refer to that are not set (and have no fallback). */
export function missingNames(cluster: KafkaClusterSettings, env: NodeJS.ProcessEnv = process.env): string[] {
  const values = [...cluster.brokers, cluster.securityProtocol, cluster.saslMechanism, cluster.username ?? "", cluster.password ?? "", cluster.caCert ?? ""];
  const missing = new Set<string>();
  for (const value of values) {
    for (const match of value.matchAll(reference)) if (!env[match[1]]?.trim() && match[2] === undefined) missing.add(match[1]);
  }
  return [...missing];
}

const resolve = (value: string, env: NodeJS.ProcessEnv) => value.replace(reference, (_all, name: string, fallback?: string) => (env[name]?.trim() ? env[name]!.trim() : fallback ?? ""));

/** Broker lists come as host:port, comma-separated lists, or the JSON array some services keep in one variable. */
export function brokerList(values: string[]): string[] {
  return values.flatMap((value) => {
    const trimmed = value.trim();
    if (trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) return parsed.map((item) => String(item).trim()).filter(Boolean);
      } catch { /* not JSON: read as a list */ }
    }
    return trimmed.split(/[\s,]+/).map((item) => item.replace(/^\w+:\/\//, "")).filter(Boolean);
  });
}

export interface KafkaConnection {
  brokers: string[];
  protocol: KafkaSecurityProtocol;
  mechanism: KafkaSaslMechanism;
  username?: string;
  password?: string;
  ca?: string;
}

/** The cluster's settings with every ${NAME} read from the environment. Throws in plain words when something is missing or wrong. */
export function resolveConnection(cluster: KafkaClusterSettings, env: NodeJS.ProcessEnv = process.env): KafkaConnection {
  const missing = missingNames(cluster, env);
  if (missing.length) throw Object.assign(new Error(`Cluster ${cluster.label} is not set up on this machine: add ${missing.join(", ")} to backend/.env and restart the listener.`), { status: 409 });
  const brokers = brokerList(cluster.brokers.map((value) => resolve(value, env)));
  if (brokers.length === 0) throw Object.assign(new Error(`Cluster ${cluster.label} has no broker address.`), { status: 409 });
  const protocol = resolve(cluster.securityProtocol, env).toLowerCase() as KafkaSecurityProtocol;
  if (!protocols.includes(protocol)) throw Object.assign(new Error(`Cluster ${cluster.label} has security protocol "${protocol}". Use ${protocols.join(", ")}.`), { status: 409 });
  const mechanism = resolve(cluster.saslMechanism, env).toLowerCase() as KafkaSaslMechanism;
  if (protocol.startsWith("sasl") && !mechanisms.includes(mechanism)) throw Object.assign(new Error(`Cluster ${cluster.label} has SASL mechanism "${mechanism}". Use ${mechanisms.join(", ")}.`), { status: 409 });
  const username = cluster.username ? resolve(cluster.username, env) : undefined;
  const password = cluster.password ? resolve(cluster.password, env) : undefined;
  if (protocol.startsWith("sasl") && (!username || !password)) throw Object.assign(new Error(`Cluster ${cluster.label} uses SASL, so it needs a username and a password.`), { status: 409 });
  let ca: string | undefined;
  const caFile = cluster.caCert ? resolve(cluster.caCert, env) : "";
  if (caFile) {
    if (!fs.existsSync(caFile)) throw Object.assign(new Error(`Cluster ${cluster.label}: the CA certificate file ${caFile} does not exist.`), { status: 409 });
    ca = fs.readFileSync(caFile, "utf8");
  }
  return { brokers, protocol, mechanism, ...(username ? { username } : {}), ...(password ? { password } : {}), ...(ca ? { ca } : {}) };
}

/** What the browser may know about a cluster: nothing that locates it or signs in to it. */
export function clusterInfo(cluster: KafkaClusterSettings, env: NodeJS.ProcessEnv = process.env): KafkaClusterInfo {
  const missing = missingNames(cluster, env);
  const protocol = missing.length ? cluster.securityProtocol.replace(reference, "…") : resolve(cluster.securityProtocol, env).toLowerCase();
  return {
    id: cluster.id,
    label: cluster.label,
    ...(cluster.description ? { description: cluster.description } : {}),
    ready: missing.length === 0,
    missing,
    produce: cluster.produce,
    confirm: cluster.confirm,
    mask: cluster.mask,
    security: protocol,
  };
}

export interface RawKafka {
  settings?: { browse_group_prefix?: string };
  clusters?: Array<{
    id?: string; label?: string; description?: string; brokers?: string | string[]; security_protocol?: string; sasl_mechanism?: string;
    username?: string; password?: string; ca_cert?: string; produce?: boolean; confirm?: boolean; mask?: boolean; admins_only?: boolean; topic_prefix?: string;
  }>;
  topics?: Array<{ name?: string; description?: string; producers?: string | string[]; consumers?: string | string[]; key?: string; example?: string; group?: string; aliases?: string | string[] }>;
}
