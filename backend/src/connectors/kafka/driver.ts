import { AssignerProtocol, Kafka, logLevel, type Admin, type SASLOptions } from "kafkajs";
import type { KafkaConfigEntry, KafkaGroupMember } from "../../model/kafka.js";
import type { CommittedOffset, PartitionOffsets, ReadRange } from "./decode.js";
import type { KafkaConnection } from "./settings.js";

export interface RawMessage {
  partition: number;
  offset: number;
  timestamp: number;
  key: Buffer | null;
  value: Buffer | null;
  headers: Record<string, unknown>;
}

export interface TopicMetadata {
  name: string;
  partitions: Array<{ partition: number; leader: number; replicas: number[]; isr: number[]; offlineReplicas: number[] }>;
}

export interface GroupDescription {
  groupId: string;
  state: string;
  protocol: string;
  protocolType: string;
  members: KafkaGroupMember[];
}

/** What the console asks of a cluster. The real one is kafkajs; tests give a fake. */
export interface KafkaDriver {
  describeCluster(): Promise<{ clusterId: string; controller: number | null; brokers: Array<{ nodeId: number; host: string; port: number }> }>;
  listTopics(): Promise<string[]>;
  topicMetadata(topics: string[]): Promise<TopicMetadata[]>;
  topicOffsets(topic: string): Promise<PartitionOffsets[]>;
  /** The first offset at or after the time, per partition; -1 where there is none. */
  offsetsAt(topic: string, timestamp: number): Promise<Map<number, number>>;
  topicConfig(topic: string): Promise<KafkaConfigEntry[]>;
  listGroups(): Promise<Array<{ groupId: string; protocolType: string }>>;
  describeGroups(groupIds: string[]): Promise<GroupDescription[]>;
  groupOffsets(groupId: string): Promise<CommittedOffset[]>;
  /** Reads the ranges with a consumer group of its own that commits nothing, and deletes the group after. */
  read(topic: string, ranges: ReadRange[], options: { groupId: string; timeoutMs: number }): Promise<{ messages: RawMessage[]; timedOut: boolean }>;
  send(topic: string, message: { partition?: number; key?: string; value: string; headers?: Record<string, string> }): Promise<{ partition: number; offset: number }>;
  close(): Promise<void>;
}

/** Kafka's own setting sources (DescribeConfigs), in words. */
const configSources: Record<number, string> = { 1: "topic", 2: "broker (dynamic)", 3: "broker default (dynamic)", 4: "broker", 5: "default", 6: "broker logger" };

function decodeAssignment(buffer: Buffer | undefined): Record<string, number[]> {
  if (!buffer || buffer.length === 0) return {};
  try {
    return AssignerProtocol.MemberAssignment.decode(buffer)?.assignment ?? {};
  } catch {
    // Not a consumer group (for example Kafka Connect): its assignment has another shape.
    return {};
  }
}

const idleMs = 5 * 60_000;

/** A cluster reached with kafkajs. One admin connection is kept while the page is used, and closed after five quiet minutes. */
export class KafkaJsDriver implements KafkaDriver {
  private readonly kafka: Kafka;
  private admin?: Promise<Admin>;
  private idle?: NodeJS.Timeout;

  constructor(connection: KafkaConnection, clientId = "engineering-agent-console") {
    const ssl = connection.protocol === "ssl" || connection.protocol === "sasl_ssl" ? (connection.ca ? { ca: [connection.ca], rejectUnauthorized: true } : true) : undefined;
    const sasl = connection.protocol.startsWith("sasl") ? ({ mechanism: connection.mechanism, username: connection.username!, password: connection.password! } as SASLOptions) : undefined;
    this.kafka = new Kafka({
      clientId,
      brokers: connection.brokers,
      ...(ssl ? { ssl } : {}),
      ...(sasl ? { sasl } : {}),
      connectionTimeout: 5000,
      requestTimeout: 15000,
      retry: { retries: 2, initialRetryTime: 200, maxRetryTime: 2000 },
      // Errors reach the console as thrown errors with their message; kafkajs's own log would only repeat them in the listener's output.
      logLevel: logLevel.NOTHING,
    });
  }

  private async connected(): Promise<Admin> {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => void this.close(), idleMs);
    this.idle.unref?.();
    if (!this.admin) {
      const admin = this.kafka.admin();
      this.admin = admin.connect().then(() => admin);
      // A failed connection is not kept: the next call tries again.
      this.admin.catch(() => { this.admin = undefined; });
    }
    return this.admin;
  }

  async describeCluster() {
    return (await this.connected()).describeCluster();
  }

  async listTopics() {
    return (await this.connected()).listTopics();
  }

  async topicMetadata(topics: string[]): Promise<TopicMetadata[]> {
    if (topics.length === 0) return [];
    const { topics: found } = await (await this.connected()).fetchTopicMetadata({ topics });
    return found.map((topic) => ({
      name: topic.name,
      partitions: topic.partitions
        .map((item) => ({ partition: item.partitionId, leader: item.leader, replicas: item.replicas, isr: item.isr, offlineReplicas: item.offlineReplicas ?? [] }))
        .sort((a, b) => a.partition - b.partition),
    }));
  }

  async topicOffsets(topic: string): Promise<PartitionOffsets[]> {
    const offsets = await (await this.connected()).fetchTopicOffsets(topic);
    return offsets.map((item) => ({ partition: item.partition, low: Number(item.low), high: Number(item.high) })).sort((a, b) => a.partition - b.partition);
  }

  async offsetsAt(topic: string, timestamp: number) {
    const found = await (await this.connected()).fetchTopicOffsetsByTimestamp(topic, timestamp);
    return new Map(found.map((item) => [item.partition, Number(item.offset)]));
  }

  async topicConfig(topic: string): Promise<KafkaConfigEntry[]> {
    const result = await (await this.connected()).describeConfigs({ resources: [{ type: 2, name: topic }], includeSynonyms: false });
    const entries = result.resources[0]?.configEntries ?? [];
    return entries
      .map((entry) => {
        const source = (entry as { configSource?: number }).configSource;
        return {
          name: entry.configName,
          value: entry.isSensitive ? null : entry.configValue,
          isDefault: entry.isDefault,
          sensitive: entry.isSensitive,
          readOnly: entry.readOnly,
          ...(source !== undefined && configSources[source] ? { source: configSources[source] } : {}),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async listGroups() {
    const { groups } = await (await this.connected()).listGroups();
    return groups.map((item) => ({ groupId: item.groupId, protocolType: item.protocolType }));
  }

  async describeGroups(groupIds: string[]): Promise<GroupDescription[]> {
    if (groupIds.length === 0) return [];
    const admin = await this.connected();
    const out: GroupDescription[] = [];
    for (let index = 0; index < groupIds.length; index += 50) {
      const { groups } = await admin.describeGroups(groupIds.slice(index, index + 50));
      for (const group of groups) {
        out.push({
          groupId: group.groupId,
          state: group.state,
          protocol: group.protocol,
          protocolType: group.protocolType,
          members: group.members.map((member) => ({ memberId: member.memberId, clientId: member.clientId, clientHost: member.clientHost, assignment: decodeAssignment(member.memberAssignment) })),
        });
      }
    }
    return out;
  }

  async groupOffsets(groupId: string): Promise<CommittedOffset[]> {
    // Without topics, kafkajs asks for every topic the group has committed to.
    const topics = await (await this.connected()).fetchOffsets({ groupId });
    return topics.flatMap((topic) => topic.partitions.map((item) => ({ topic: topic.topic, partition: item.partition, offset: Number(item.offset) })));
  }

  async read(topic: string, ranges: ReadRange[], options: { groupId: string; timeoutMs: number }) {
    const pending = new Map(ranges.filter((range) => range.from < range.to).map((range) => [range.partition, { ...range, next: range.from }]));
    const messages: RawMessage[] = [];
    if (pending.size === 0) return { messages, timedOut: false };
    const all = (await this.topicOffsets(topic)).map((item) => item.partition);
    const consumer = this.kafka.consumer({ groupId: options.groupId, sessionTimeout: 10_000, heartbeatInterval: 3000, maxWaitTimeInMs: 250, allowAutoTopicCreation: false, retry: { retries: 1 } });
    let finish: () => void = () => {};
    const done = new Promise<void>((resolve) => { finish = resolve; });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; finish(); }, options.timeoutMs);
    try {
      await consumer.connect();
      await consumer.subscribe({ topic, fromBeginning: false });
      await consumer.run({
        autoCommit: false,
        eachBatchAutoResolve: true,
        eachBatch: async ({ batch }) => {
          const range = pending.get(batch.partition);
          if (!range) return;
          // A batch fetched before the seek took effect starts past where this read is; it is not ours.
          if (Number((batch as unknown as { fetchedOffset: string }).fetchedOffset) > range.next) return;
          for (const message of batch.messages) {
            const offset = Number(message.offset);
            if (offset < range.next) continue;
            if (offset >= range.to) break;
            messages.push({ partition: batch.partition, offset, timestamp: Number(message.timestamp), key: message.key ?? null, value: message.value ?? null, headers: (message.headers ?? {}) as Record<string, unknown> });
            range.next = offset + 1;
          }
          const last = Number(batch.lastOffset());
          if (last >= range.to - 1 || range.next >= range.to) {
            pending.delete(batch.partition);
            consumer.pause([{ topic, partitions: [batch.partition] }]);
          } else if (last >= range.next) {
            // Compacted or transaction markers: the offsets up to `last` hold nothing to show.
            range.next = last + 1;
          }
          if (pending.size === 0) finish();
        },
      });
      const unread = all.filter((partition) => !pending.has(partition));
      if (unread.length) consumer.pause([{ topic, partitions: unread }]);
      for (const range of pending.values()) consumer.seek({ topic, partition: range.partition, offset: String(range.from) });
      await done;
    } finally {
      clearTimeout(timer);
      await consumer.disconnect().catch(() => {});
      // The group was this read's only: remove it so it does not show among the cluster's groups.
      await (await this.connected()).deleteGroups([options.groupId]).catch(() => {});
    }
    return { messages, timedOut };
  }

  async send(topic: string, message: { partition?: number; key?: string; value: string; headers?: Record<string, string> }) {
    const producer = this.kafka.producer({ allowAutoTopicCreation: false });
    await producer.connect();
    try {
      const [result] = await producer.send({
        topic,
        acks: -1,
        messages: [{ value: message.value, ...(message.key !== undefined ? { key: message.key } : {}), ...(message.partition !== undefined ? { partition: message.partition } : {}), ...(message.headers ? { headers: message.headers } : {}) }],
      });
      return { partition: result.partition, offset: Number(result.baseOffset ?? result.offset ?? -1) };
    } finally {
      await producer.disconnect().catch(() => {});
    }
  }

  async close() {
    if (this.idle) clearTimeout(this.idle);
    this.idle = undefined;
    const admin = this.admin;
    this.admin = undefined;
    if (admin) await admin.then((item) => item.disconnect()).catch(() => {});
  }
}
