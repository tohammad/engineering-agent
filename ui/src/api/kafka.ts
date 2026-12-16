import { request, withApplication } from "./client";

export interface KafkaCluster {
  id: string;
  label: string;
  description?: string;
  /** False when the engine's environment (backend/.env) lacks a value the cluster refers to. */
  ready: boolean;
  missing: string[];
  /** Messages may be sent from the console. */
  produce: boolean;
  /** The cluster's id must be typed before sending. */
  confirm: boolean;
  /** Personal data in messages is masked before it reaches the browser. */
  mask: boolean;
  security: string;
}

export interface KafkaTopicNote {
  name: string;
  description?: string;
  producers: string[];
  consumers: string[];
  key?: string;
  example?: string;
  group?: string;
  aliases: string[];
}

export interface KafkaBroker {
  nodeId: number;
  host: string;
  port: number;
  controller: boolean;
}

export interface KafkaTopicSummary {
  name: string;
  note?: string;
  internal: boolean;
  partitions: number;
  replicationFactor: number;
  messages: number;
  underReplicated: number;
  offline: number;
  groups: string[];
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

export interface KafkaOverview {
  cluster: KafkaCluster;
  clusterId?: string;
  brokers: KafkaBroker[];
  topics: KafkaTopicSummary[];
  groups: KafkaGroupSummary[];
  fetchedAt: string;
  tookMs: number;
}

export interface KafkaPartitionLag {
  partition: number;
  committed: number;
  high: number;
  lag: number;
  member?: string;
}

export interface KafkaTopicDetail {
  name: string;
  internal: boolean;
  note?: KafkaTopicNote;
  partitions: Array<{ partition: number; leader: number; replicas: number[]; isr: number[]; offlineReplicas: number[]; low: number; high: number; messages: number }>;
  config: Array<{ name: string; value: string | null; isDefault: boolean; sensitive: boolean; readOnly: boolean; source?: string }>;
  groups: Array<{ groupId: string; state: string; members: number; lag: number; partitions: KafkaPartitionLag[] }>;
  fetchedAt: string;
}

export interface KafkaGroupDetail {
  groupId: string;
  state: string;
  protocolType: string;
  protocol: string;
  members: Array<{ memberId: string; clientId: string; clientHost: string; assignment: Record<string, number[]> }>;
  topics: Array<{ topic: string; lag: number; partitions: KafkaPartitionLag[] }>;
  fetchedAt: string;
}

export type KafkaBrowseMode = "newest" | "oldest" | "offset" | "timestamp" | "after";

export interface KafkaPayload {
  kind: "json" | "text" | "binary" | "empty";
  text: string;
  size: number;
  truncated: boolean;
  nested?: boolean;
}

export interface KafkaMessage {
  partition: number;
  offset: number;
  timestamp: number;
  key: KafkaPayload;
  value: KafkaPayload;
  headers: Array<{ name: string; value: string }>;
}

export interface KafkaBrowseResult {
  topic: string;
  messages: KafkaMessage[];
  cursor: Record<string, number>;
  scanned: number;
  timedOut: boolean;
  masked: number;
  tookMs: number;
}

export interface KafkaBrowseQuery {
  cluster: string;
  topic: string;
  mode: KafkaBrowseMode;
  limit: number;
  partition?: number;
  offset?: number;
  timestamp?: number;
  cursor?: Record<string, number>;
  filter?: string;
  scan?: number;
}

const q = (values: Record<string, string | undefined>) =>
  Object.entries(values).filter(([, value]) => value !== undefined && value !== "").map(([name, value]) => `${name}=${encodeURIComponent(value!)}`).join("&");

export const loadKafka = (token: string) => request<{ clusters: KafkaCluster[]; topics: KafkaTopicNote[] }>(withApplication("/api/kafka"), token);

export const loadKafkaOverview = (token: string, cluster: string, fresh = false) =>
  request<KafkaOverview>(withApplication(`/api/kafka/overview?${q({ cluster, fresh: fresh ? "1" : undefined })}`), token);

export const loadKafkaTopic = (token: string, cluster: string, topic: string, fresh = false) =>
  request<KafkaTopicDetail>(withApplication(`/api/kafka/topic?${q({ cluster, topic, fresh: fresh ? "1" : undefined })}`), token);

export const loadKafkaGroup = (token: string, cluster: string, group: string, fresh = false) =>
  request<KafkaGroupDetail>(withApplication(`/api/kafka/group?${q({ cluster, group, fresh: fresh ? "1" : undefined })}`), token);

export const browseKafka = (token: string, query: KafkaBrowseQuery) =>
  request<KafkaBrowseResult>(withApplication("/api/kafka/messages"), token, { method: "POST", body: JSON.stringify(query) });

export const sendKafkaMessage = (token: string, body: { cluster: string; topic: string; value: string; key?: string; partition?: number; headers?: Record<string, string>; confirm?: string }) =>
  request<{ partition: number; offset: number }>(withApplication("/api/kafka/produce"), token, { method: "POST", body: JSON.stringify(body) });
