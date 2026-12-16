import crypto from "node:crypto";
import { maskText } from "../../platform/privacy/index.js";
import type {
  ApplicationKafka, KafkaBrowseRequest, KafkaBrowseResult, KafkaClusterOverview, KafkaClusterSettings, KafkaGroupDetail, KafkaGroupOnTopic, KafkaGroupSummary,
  KafkaMessageView, KafkaPartitionLag, KafkaPayload, KafkaProduceRequest, KafkaTopicDetail, KafkaTopicSummary,
} from "../../model/kafka.js";
import { decodeHeaders, decodePayload, nextCursor, partitionLag, planRanges, selectMessages, type CommittedOffset, type PartitionOffsets } from "./decode.js";
import type { GroupDescription, KafkaDriver, TopicMetadata } from "./driver.js";
import { clusterInfo, noteFor, topicPattern } from "./settings.js";

/** Topics Kafka and its tools keep for themselves. */
export const isInternalTopic = (name: string) => name.startsWith("__") || name === "_schemas" || name.startsWith("_confluent") || name.startsWith("connect-");

const snapshotMs = 10_000;
const maxValueBytes = 1024 * 1024;

interface Snapshot {
  at: number;
  tookMs: number;
  clusterId?: string;
  controller: number | null;
  brokers: Array<{ nodeId: number; host: string; port: number }>;
  topics: TopicMetadata[];
  offsets: Map<string, PartitionOffsets[]>;
  groups: GroupDescription[];
  committed: Map<string, CommittedOffset[]>;
}

/** Runs `work` over the items, a few at a time, so a cluster with many topics or groups is not asked everything at once. */
async function eachLimited<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await work(items[index]);
    }
  }));
  return out;
}

const statusError = (message: string, status: number) => Object.assign(new Error(message), { status });

/** Plain words for a cluster that did not answer. */
export function reachError(cluster: KafkaClusterSettings, error: unknown) {
  const text = (error as Error)?.message ?? String(error);
  const status = (error as { status?: number }).status;
  if (typeof status === "number") return error as Error;
  return statusError(`${cluster.label} did not answer: ${text}`, 502);
}

/**
 * One cluster as the console sees it. Listings come from a snapshot kept for ten seconds (topics, offsets, groups, committed offsets), so
 * moving between topics does not ask the cluster everything again; "fresh" asks again.
 */
export class KafkaExplorer {
  private snapshot?: Promise<Snapshot>;

  constructor(
    readonly cluster: KafkaClusterSettings,
    private readonly settings: ApplicationKafka,
    private readonly driver: KafkaDriver,
    private readonly env: NodeJS.ProcessEnv = process.env
  ) {}

  private async load(fresh: boolean): Promise<Snapshot> {
    if (!fresh && this.snapshot) {
      const current = await this.snapshot.catch(() => undefined);
      if (current && Date.now() - current.at < snapshotMs) return current;
    }
    const started = Date.now();
    const loading = (async () => {
      const [cluster, names] = await Promise.all([this.driver.describeCluster(), this.driver.listTopics()]);
      const topics = await this.driver.topicMetadata(names);
      const offsetList = await eachLimited(topics, 8, async (topic) => [topic.name, await this.driver.topicOffsets(topic.name)] as const);
      const listed = (await this.driver.listGroups()).filter((group) => !group.groupId.startsWith(this.settings.browseGroupPrefix));
      const groups = await this.driver.describeGroups(listed.map((group) => group.groupId));
      const committedList = await eachLimited(groups, 8, async (group) => [group.groupId, await this.driver.groupOffsets(group.groupId).catch(() => [] as CommittedOffset[])] as const);
      return {
        at: Date.now(),
        tookMs: Date.now() - started,
        clusterId: cluster.clusterId,
        controller: cluster.controller,
        brokers: cluster.brokers,
        topics,
        offsets: new Map(offsetList),
        groups,
        committed: new Map(committedList),
      } satisfies Snapshot;
    })();
    this.snapshot = loading;
    try {
      return await loading;
    } catch (error) {
      this.snapshot = undefined;
      throw reachError(this.cluster, error);
    }
  }

  /** Per partition, how far a group is behind on a topic, and which member reads it. */
  private lagOf(snapshot: Snapshot, group: GroupDescription, topic: string, offsets: PartitionOffsets[] = snapshot.offsets.get(topic) ?? []): KafkaPartitionLag[] {
    const committed = (snapshot.committed.get(group.groupId) ?? []).filter((item) => item.topic === topic);
    const readers = new Map<number, string>();
    for (const member of group.members) for (const partition of member.assignment[topic] ?? []) readers.set(partition, member.clientId || member.memberId);
    return offsets.map((item) => {
      const offset = committed.find((entry) => entry.partition === item.partition)?.offset ?? -1;
      return { partition: item.partition, committed: offset, high: item.high, lag: partitionLag(offset, item), ...(readers.has(item.partition) ? { member: readers.get(item.partition) } : {}) };
    });
  }

  /** The topics a group reads: those it has committed offsets on, and those its members are assigned. */
  private topicsOf(snapshot: Snapshot, group: GroupDescription) {
    const names = new Set((snapshot.committed.get(group.groupId) ?? []).map((item) => item.topic));
    for (const member of group.members) for (const topic of Object.keys(member.assignment)) names.add(topic);
    return [...names].sort();
  }

  async overview(fresh = false): Promise<KafkaClusterOverview> {
    const snapshot = await this.load(fresh);
    const groupSummaries: KafkaGroupSummary[] = snapshot.groups.map((group) => {
      const topics = this.topicsOf(snapshot, group);
      const lag = topics.reduce((sum, topic) => sum + this.lagOf(snapshot, group, topic).reduce((total, item) => total + item.lag, 0), 0);
      return { groupId: group.groupId, state: group.state, protocolType: group.protocolType, protocol: group.protocol, members: group.members.length, topics, lag };
    }).sort((a, b) => a.groupId.localeCompare(b.groupId));
    const topics: KafkaTopicSummary[] = snapshot.topics.map((topic) => {
      const offsets = snapshot.offsets.get(topic.name) ?? [];
      const readers = snapshot.groups.filter((group) => this.topicsOf(snapshot, group).includes(topic.name));
      const note = noteFor(this.settings.topics, topic.name, this.cluster.topicPrefix);
      return {
        name: topic.name,
        ...(note ? { note: note.name } : {}),
        internal: isInternalTopic(topic.name),
        partitions: topic.partitions.length,
        replicationFactor: Math.max(0, ...topic.partitions.map((item) => item.replicas.length)),
        messages: offsets.reduce((sum, item) => sum + Math.max(0, item.high - item.low), 0),
        underReplicated: topic.partitions.filter((item) => item.isr.length < item.replicas.length).length,
        offline: topic.partitions.filter((item) => item.leader < 0).length,
        groups: readers.map((group) => group.groupId).sort(),
        lag: readers.reduce((sum, group) => sum + this.lagOf(snapshot, group, topic.name).reduce((total, item) => total + item.lag, 0), 0),
      };
    }).sort((a, b) => a.name.localeCompare(b.name));
    return {
      cluster: clusterInfo(this.cluster, this.env),
      ...(snapshot.clusterId ? { clusterId: snapshot.clusterId } : {}),
      brokers: snapshot.brokers.map((broker) => ({ ...broker, controller: broker.nodeId === snapshot.controller })).sort((a, b) => a.nodeId - b.nodeId),
      topics,
      groups: groupSummaries,
      fetchedAt: new Date(snapshot.at).toISOString(),
      tookMs: snapshot.tookMs,
    };
  }

  private checkTopic(snapshot: Snapshot, topic: string) {
    if (!topicPattern.test(topic)) throw statusError(`"${topic}" is not a topic name.`, 400);
    const found = snapshot.topics.find((item) => item.name === topic);
    if (!found) throw statusError(`${this.cluster.label} has no topic "${topic}".`, 404);
    return found;
  }

  async topic(name: string, fresh = false): Promise<KafkaTopicDetail> {
    const snapshot = await this.load(fresh);
    const meta = this.checkTopic(snapshot, name);
    try {
      // Offsets and settings are asked for again: the topic page is where people look for what changed just now.
      const [offsets, config] = await Promise.all([this.driver.topicOffsets(name), this.driver.topicConfig(name).catch(() => [])]);
      const groups: KafkaGroupOnTopic[] = snapshot.groups
        .filter((group) => this.topicsOf(snapshot, group).includes(name))
        .map((group) => {
          const partitions = this.lagOf(snapshot, group, name, offsets);
          return { groupId: group.groupId, state: group.state, members: group.members.length, lag: partitions.reduce((sum, item) => sum + item.lag, 0), partitions };
        })
        .sort((a, b) => b.lag - a.lag || a.groupId.localeCompare(b.groupId));
      const note = noteFor(this.settings.topics, name, this.cluster.topicPrefix);
      return {
        name,
        internal: isInternalTopic(name),
        ...(note ? { note } : {}),
        partitions: meta.partitions.map((item) => {
          const at = offsets.find((entry) => entry.partition === item.partition) ?? { low: 0, high: 0 };
          return { ...item, low: at.low, high: at.high, messages: Math.max(0, at.high - at.low) };
        }),
        config,
        groups,
        fetchedAt: new Date().toISOString(),
      };
    } catch (error) {
      throw reachError(this.cluster, error);
    }
  }

  async group(groupId: string, fresh = false): Promise<KafkaGroupDetail> {
    const snapshot = await this.load(fresh);
    const group = snapshot.groups.find((item) => item.groupId === groupId);
    if (!group) throw statusError(`${this.cluster.label} has no consumer group "${groupId}".`, 404);
    const topics = this.topicsOf(snapshot, group).map((topic) => {
      const partitions = this.lagOf(snapshot, group, topic);
      return { topic, lag: partitions.reduce((sum, item) => sum + item.lag, 0), partitions };
    });
    return { groupId, state: group.state, protocolType: group.protocolType, protocol: group.protocol, members: group.members, topics, fetchedAt: new Date(snapshot.at).toISOString() };
  }

  private mask(payload: KafkaPayload, count: { masked: number }): KafkaPayload {
    if (!this.cluster.mask || payload.kind === "binary" || payload.kind === "empty") return payload;
    const result = maskText(payload.text);
    const found = Object.values(result.found).reduce((sum, item) => sum + (item ?? 0), 0);
    count.masked += found;
    return found ? { ...payload, text: result.text } : payload;
  }

  async browse(request: KafkaBrowseRequest): Promise<KafkaBrowseResult> {
    const started = Date.now();
    const snapshot = await this.load(false);
    this.checkTopic(snapshot, request.topic);
    try {
      const offsets = await this.driver.topicOffsets(request.topic);
      const byTime = request.mode === "timestamp" ? await this.driver.offsetsAt(request.topic, Number(request.timestamp)) : undefined;
      if (request.mode === "timestamp" && !Number.isFinite(Number(request.timestamp))) throw statusError("Give a time to start from.", 400);
      const ranges = planRanges(request, offsets, byTime);
      const filtering = Boolean(request.filter?.trim());
      const groupId = `${this.settings.browseGroupPrefix}-${crypto.randomUUID()}`;
      const { messages: raw, timedOut } = await this.driver.read(request.topic, ranges, { groupId, timeoutMs: filtering ? 25_000 : 12_000 });
      const count = { masked: 0 };
      const read: KafkaMessageView[] = raw.map((message) => ({
        partition: message.partition,
        offset: message.offset,
        timestamp: message.timestamp,
        key: this.mask(decodePayload(message.key, 4096), count),
        value: this.mask(decodePayload(message.value), count),
        headers: decodeHeaders(message.headers).map((header) => ({ name: header.name, value: this.mask({ kind: "text", text: header.value, size: header.value.length, truncated: false }, count).text })),
      }));
      return {
        topic: request.topic,
        messages: selectMessages(request, read),
        cursor: nextCursor(ranges, offsets, read, request.mode === "after" ? request.cursor : undefined, !timedOut),
        scanned: read.length,
        timedOut,
        masked: count.masked,
        tookMs: Date.now() - started,
      };
    } catch (error) {
      throw reachError(this.cluster, error);
    }
  }

  async produce(request: KafkaProduceRequest) {
    if (!this.cluster.produce) throw statusError(`Sending messages to ${this.cluster.label} is switched off. Set produce: true for the cluster in kafka.yaml to allow it.`, 403);
    const snapshot = await this.load(false);
    const topic = this.checkTopic(snapshot, request.topic);
    if (Buffer.byteLength(request.value ?? "", "utf8") > maxValueBytes) throw statusError("The value is larger than 1 MB.", 400);
    if (request.partition !== undefined && !topic.partitions.some((item) => item.partition === request.partition)) throw statusError(`The topic has no partition ${request.partition}.`, 400);
    try {
      const result = await this.driver.send(request.topic, request);
      this.snapshot = undefined;
      return result;
    } catch (error) {
      throw reachError(this.cluster, error);
    }
  }

  close() {
    return this.driver.close();
  }
}
