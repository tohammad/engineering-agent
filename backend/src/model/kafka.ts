/**
 * Kafka clusters an application lets people look into from the console: their topics, the messages in them, and the consumer groups reading them.
 * Read from the application's kafka.yaml. Connection values may be ${NAME} references to the engine's own environment (backend/.env); they are
 * resolved only when the console connects, and never sent to the browser.
 */

export type KafkaSecurityProtocol = "plaintext" | "ssl" | "sasl_plaintext" | "sasl_ssl";
export type KafkaSaslMechanism = "plain" | "scram-sha-256" | "scram-sha-512";

export interface KafkaClusterSettings {
  id: string;
  label: string;
  description?: string;
  /** Broker addresses, or one ${NAME} holding a comma-separated list or a JSON array. Unresolved until the console connects. */
  brokers: string[];
  /** Unresolved: may be a ${NAME} reference. */
  securityProtocol: string;
  saslMechanism: string;
  username?: string;
  password?: string;
  /** A file holding the certificate authority to trust, for ssl and sasl_ssl. */
  caCert?: string;
  /** Sending messages from the console is refused unless this is true. */
  produce: boolean;
  /** The person must type the cluster's id before a message is sent to it. */
  confirm: boolean;
  /** Personal data and secrets in keys, values and headers are masked before they reach the browser. */
  mask: boolean;
  /** Only administrators see this cluster. */
  adminsOnly: boolean;
  /** Text this cluster puts before the application's topic names (for example "qa_"), so a topic's notes are found under its plain name. */
  topicPrefix?: string;
}

/** What the application says about a topic, shown next to what the cluster says. */
export interface KafkaTopicNote {
  name: string;
  description?: string;
  /** Who writes to it, in plain words, for example "main API (node/services/x.js)". */
  producers: string[];
  /** Who reads it, with the consumer group when known. */
  consumers: string[];
  /** What the key holds, when one is set. */
  key?: string;
  /** A sample message, shown as the starting point when sending one. */
  example?: string;
  /** Topics shown together in the list. */
  group?: string;
  /** Other names the same topic has on some clusters (exact, or ending in * to match the start). */
  aliases: string[];
}

export interface ApplicationKafka {
  clusters: KafkaClusterSettings[];
  topics: KafkaTopicNote[];
  /** The consumer group id prefix used to read messages. Each read uses a new group under it and deletes it after. */
  browseGroupPrefix: string;
}

/** A cluster as the browser sees it: no addresses, names or secrets. */
export interface KafkaClusterInfo {
  id: string;
  label: string;
  description?: string;
  /** False when a ${NAME} it refers to is not set in the engine's environment. */
  ready: boolean;
  missing: string[];
  produce: boolean;
  confirm: boolean;
  mask: boolean;
  security: string;
}

export interface KafkaBroker {
  nodeId: number;
  host: string;
  port: number;
  controller: boolean;
}

export interface KafkaTopicSummary {
  name: string;
  /** The application's notes on this topic, by their name, when it has any. */
  note?: string;
  internal: boolean;
  partitions: number;
  replicationFactor: number;
  /** Sum over partitions of high watermark minus low watermark. With compaction or transactions it is an upper bound. */
  messages: number;
  /** Partitions whose in-sync replicas are fewer than their replicas. */
  underReplicated: number;
  /** Partitions without a leader. */
  offline: number;
  /** Consumer groups with a committed offset on this topic. */
  groups: string[];
  /** Messages not yet read, summed over those groups and partitions. */
  lag: number;
}

export interface KafkaGroupSummary {
  groupId: string;
  state: string;
  protocolType: string;
  protocol: string;
  members: number;
  topics: string[];
  lag: number;
}

export interface KafkaClusterOverview {
  cluster: KafkaClusterInfo;
  clusterId?: string;
  brokers: KafkaBroker[];
  topics: KafkaTopicSummary[];
  groups: KafkaGroupSummary[];
  fetchedAt: string;
  /** How long the cluster took to answer, in milliseconds. */
  tookMs: number;
}

export interface KafkaPartitionInfo {
  partition: number;
  leader: number;
  replicas: number[];
  isr: number[];
  offlineReplicas: number[];
  low: number;
  high: number;
  messages: number;
}

export interface KafkaConfigEntry {
  name: string;
  value: string | null;
  isDefault: boolean;
  sensitive: boolean;
  readOnly: boolean;
  source?: string;
}

export interface KafkaPartitionLag {
  partition: number;
  /** -1 when the group has no committed offset for the partition. */
  committed: number;
  high: number;
  lag: number;
  /** The member that reads the partition now, when the group is active. */
  member?: string;
}

export interface KafkaGroupOnTopic {
  groupId: string;
  state: string;
  members: number;
  lag: number;
  partitions: KafkaPartitionLag[];
}

export interface KafkaTopicDetail {
  name: string;
  internal: boolean;
  note?: KafkaTopicNote;
  partitions: KafkaPartitionInfo[];
  config: KafkaConfigEntry[];
  groups: KafkaGroupOnTopic[];
  fetchedAt: string;
}

export interface KafkaGroupMember {
  memberId: string;
  clientId: string;
  clientHost: string;
  /** Topic -> partitions this member reads. */
  assignment: Record<string, number[]>;
}

export interface KafkaGroupDetail {
  groupId: string;
  state: string;
  protocolType: string;
  protocol: string;
  members: KafkaGroupMember[];
  topics: Array<{ topic: string; lag: number; partitions: KafkaPartitionLag[] }>;
  fetchedAt: string;
}

export type KafkaBrowseMode = "newest" | "oldest" | "offset" | "timestamp" | "after";

export interface KafkaBrowseRequest {
  topic: string;
  mode: KafkaBrowseMode;
  /** One partition, or all of them. */
  partition?: number;
  /** For mode offset. */
  offset?: number;
  /** For mode timestamp: milliseconds since 1970. */
  timestamp?: number;
  /** For mode after: the next offset to read, per partition (from an earlier read's cursor). */
  cursor?: Record<string, number>;
  /** Most messages to return. */
  limit: number;
  /** Only messages whose key, value or a header contains this text (case ignored). */
  filter?: string;
  /** How many messages to look through per partition while filtering. */
  scan?: number;
}

export type KafkaPayloadKind = "json" | "text" | "binary" | "empty";

export interface KafkaPayload {
  kind: KafkaPayloadKind;
  /** JSON pretty-printed, text as it is, binary as base64. Cut at a size limit (see truncated). */
  text: string;
  /** Bytes on the wire. */
  size: number;
  truncated: boolean;
  /** True when the value was a JSON string that itself held JSON, and was read through. */
  nested?: boolean;
}

export interface KafkaMessageView {
  partition: number;
  offset: number;
  /** Milliseconds since 1970. */
  timestamp: number;
  key: KafkaPayload;
  value: KafkaPayload;
  headers: Array<{ name: string; value: string }>;
}

export interface KafkaBrowseResult {
  topic: string;
  messages: KafkaMessageView[];
  /** The next offset to read per partition, for a following mode "after" read (live tail). */
  cursor: Record<string, number>;
  /** Messages looked at. More than returned when a filter is set. */
  scanned: number;
  /** The read stopped at the time limit before reaching every partition's end. */
  timedOut: boolean;
  /** How many values were masked (when the cluster masks personal data). */
  masked: number;
  tookMs: number;
}

export interface KafkaProduceRequest {
  topic: string;
  partition?: number;
  key?: string;
  value: string;
  headers?: Record<string, string>;
}
