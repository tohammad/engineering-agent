import assert from "node:assert/strict";
import test from "node:test";

import { KafkaHub } from "../src/connectors/kafka/index.js";
import { decodeHeaders, decodePayload, matches, nextCursor, partitionLag, planRanges, selectMessages, type PartitionOffsets } from "../src/connectors/kafka/decode.js";
import type { GroupDescription, KafkaDriver, RawMessage, TopicMetadata } from "../src/connectors/kafka/driver.js";
import { KafkaExplorer, isInternalTopic } from "../src/connectors/kafka/service.js";
import { brokerList, clusterInfo, missingNames, normalizeKafka, noteFor, resolveConnection } from "../src/connectors/kafka/settings.js";
import { browseRequest } from "../src/interfaces/server/routes/kafka.js";
import type { KafkaMessageView } from "../src/model/kafka.js";

const settings = normalizeKafka({
  clusters: [
    { id: "local", label: "Local", brokers: ["localhost:9092"], produce: true },
    { id: "qa", label: "QA", brokers: "${QA_BROKERS}", security_protocol: "sasl_ssl", sasl_mechanism: "scram-sha-512", username: "${QA_USER}", password: "${QA_PASSWORD}", mask: true, topic_prefix: "qa_" },
    { id: "prod", label: "Production", brokers: ["prod:9092"], admins_only: true },
  ],
  topics: [
    { name: "orders", description: "An order was placed.", producers: "shop api", consumers: ["billing (group billing-orders)"] },
    { name: "returns", aliases: ["refunds-*"] },
  ],
});

test("kafka.yaml is read, and a password written in the file is refused", () => {
  assert.equal(settings.clusters.length, 3);
  assert.deepEqual(settings.clusters[0].brokers, ["localhost:9092"]);
  assert.equal(settings.clusters[1].topicPrefix, "qa_");
  assert.deepEqual(settings.topics[0].producers, ["shop api"]);
  assert.equal(settings.browseGroupPrefix, "engineering-agent-browse");
  assert.throws(() => normalizeKafka({ clusters: [{ id: "x", brokers: ["h:1"], password: "hunter2" }] }), /password written in the file/);
  assert.throws(() => normalizeKafka({ clusters: [{ id: "x" }] }), /needs brokers/);
  assert.throws(() => normalizeKafka({ clusters: [{ id: "x", brokers: ["h:1"], security_protocol: "tls" }] }), /security_protocol/);
  assert.throws(() => normalizeKafka({ topics: [{ name: "bad name" }] }), /not a valid topic name/);
});

test("what the browser learns about a cluster holds no address, user or password", () => {
  const env = { QA_BROKERS: "b1:9096,b2:9096", QA_USER: "svc", QA_PASSWORD: "secret-pass" };
  assert.deepEqual(missingNames(settings.clusters[1], {}), ["QA_BROKERS", "QA_USER", "QA_PASSWORD"]);
  const info = clusterInfo(settings.clusters[1], env);
  assert.equal(info.ready, true);
  assert.equal(info.security, "sasl_ssl");
  assert.doesNotMatch(JSON.stringify(info), /b1|svc|secret-pass/);
  assert.equal(clusterInfo(settings.clusters[1], {}).ready, false);
  const connection = resolveConnection(settings.clusters[1], env);
  assert.deepEqual(connection.brokers, ["b1:9096", "b2:9096"]);
  assert.equal(connection.password, "secret-pass");
  assert.throws(() => resolveConnection(settings.clusters[1], {}), /add QA_BROKERS, QA_USER, QA_PASSWORD to backend\/.env/);
});

test("broker lists come as one address, a comma list, or a JSON array", () => {
  assert.deepEqual(brokerList(['["a:1","b:2"]']), ["a:1", "b:2"]);
  assert.deepEqual(brokerList(["a:1, b:2", "SASL_SSL://c:3"]), ["a:1", "b:2", "c:3"]);
});

test("a topic's notes are found by name, by its name without the cluster's prefix, or by an alias", () => {
  assert.equal(noteFor(settings.topics, "orders")?.name, "orders");
  assert.equal(noteFor(settings.topics, "qa_orders", "qa_")?.name, "orders");
  assert.equal(noteFor(settings.topics, "qa_orders"), undefined);
  assert.equal(noteFor(settings.topics, "refunds-eu")?.name, "returns");
  assert.equal(isInternalTopic("__consumer_offsets"), true);
  assert.equal(isInternalTopic("orders"), false);
});

test("values are read as JSON, text or binary, and JSON stringified twice is read through", () => {
  assert.equal(decodePayload(null).kind, "empty");
  const json = decodePayload(Buffer.from('{"a":1,"b":[2]}'));
  assert.equal(json.kind, "json");
  assert.match(json.text, /"a": 1/);
  const nested = decodePayload(Buffer.from(JSON.stringify(JSON.stringify({ x: true }))));
  assert.equal(nested.kind, "json");
  assert.equal(nested.nested, true);
  assert.equal(decodePayload(Buffer.from("hello")).kind, "text");
  assert.equal(decodePayload(Buffer.from('"just a string"')).kind, "text");
  const binary = decodePayload(Buffer.from([0, 1, 2, 255]));
  assert.equal(binary.kind, "binary");
  assert.equal(binary.text, Buffer.from([0, 1, 2, 255]).toString("base64"));
  const cut = decodePayload(Buffer.from("x".repeat(100)), 10);
  assert.equal(cut.truncated, true);
  assert.equal(cut.text.length, 10);
  assert.equal(cut.size, 100);
  assert.deepEqual(decodeHeaders({ a: Buffer.from("1"), b: [Buffer.from("2"), "3"], c: undefined }), [{ name: "a", value: "1" }, { name: "b", value: "2" }, { name: "b", value: "3" }, { name: "c", value: "" }]);
});

const offsets: PartitionOffsets[] = [{ partition: 0, low: 10, high: 100 }, { partition: 1, low: 0, high: 5 }, { partition: 2, low: 50, high: 50 }];

test("which offsets are read, for each way of browsing", () => {
  assert.deepEqual(planRanges({ topic: "t", mode: "newest", limit: 20 }, offsets), [{ partition: 0, from: 80, to: 100 }, { partition: 1, from: 0, to: 5 }, { partition: 2, from: 50, to: 50 }]);
  assert.deepEqual(planRanges({ topic: "t", mode: "oldest", limit: 3, partition: 0 }, offsets), [{ partition: 0, from: 10, to: 13 }]);
  // An offset below the low watermark starts at what is still kept.
  assert.deepEqual(planRanges({ topic: "t", mode: "offset", offset: 2, limit: 3, partition: 0 }, offsets), [{ partition: 0, from: 10, to: 13 }]);
  const byTime = new Map([[0, 40], [1, -1], [2, -1]]);
  assert.deepEqual(planRanges({ topic: "t", mode: "timestamp", timestamp: 1, limit: 5 }, offsets, byTime), [{ partition: 0, from: 40, to: 45 }, { partition: 1, from: 5, to: 5 }, { partition: 2, from: 50, to: 50 }]);
  // Live tail: from the cursor; a partition the cursor does not know starts at its end.
  assert.deepEqual(planRanges({ topic: "t", mode: "after", limit: 50, cursor: { "0": 95 } }, offsets), [{ partition: 0, from: 95, to: 100 }, { partition: 1, from: 5, to: 5 }, { partition: 2, from: 50, to: 50 }]);
  // A filter looks through more than it returns.
  assert.deepEqual(planRanges({ topic: "t", mode: "newest", limit: 5, filter: "x", scan: 50, partition: 0 }, offsets), [{ partition: 0, from: 50, to: 100 }]);
  assert.throws(() => planRanges({ topic: "t", mode: "newest", limit: 5, partition: 9 }, offsets), /no partition 9/);
  assert.throws(() => planRanges({ topic: "t", mode: "offset", limit: 5 }, offsets), /offset/);
});

const view = (partition: number, offset: number, timestamp: number, value = "{}"): KafkaMessageView => ({ partition, offset, timestamp, key: decodePayload(null), value: decodePayload(Buffer.from(value)), headers: [] });

test("messages are ordered by offset in one partition, by time across partitions, and filtered", () => {
  // In one partition, a producer clock that went back does not reorder the log.
  const single = [view(0, 2, 100), view(0, 1, 200), view(0, 3, 50)];
  assert.deepEqual(selectMessages({ topic: "t", mode: "newest", limit: 2 }, single).map((item) => item.offset), [3, 2]);
  assert.deepEqual(selectMessages({ topic: "t", mode: "oldest", limit: 5 }, single).map((item) => item.offset), [1, 2, 3]);
  const mixed = [view(0, 1, 300), view(1, 7, 100), view(1, 8, 200)];
  assert.deepEqual(selectMessages({ topic: "t", mode: "newest", limit: 2 }, mixed).map((item) => `${item.partition}:${item.offset}`), ["0:1", "1:8"]);
  const filtered = [view(0, 1, 1, '{"status":"failed"}'), view(0, 2, 2, '{"status":"done"}')];
  assert.deepEqual(selectMessages({ topic: "t", mode: "newest", limit: 5, filter: '"status":"FAILED"' }, filtered).map((item) => item.offset), [1]);
  assert.equal(matches({ ...view(0, 1, 1), headers: [{ name: "trace", value: "abc" }] }, "trace=abc"), true);
});

test("the cursor moves past what was read, and lag counts only committed partitions", () => {
  const ranges = [{ partition: 0, from: 95, to: 100 }];
  // Read to the end: past the range, even with nothing in it (compaction).
  assert.deepEqual(nextCursor(ranges, offsets, [view(0, 95, 1), view(0, 96, 1)]), { "0": 100, "1": 5, "2": 50 });
  assert.deepEqual(nextCursor(ranges, offsets, [], { "1": 3 }), { "0": 100, "1": 3, "2": 50 });
  // Cut short by the time limit: after the last message read.
  assert.deepEqual(nextCursor(ranges, offsets, [view(0, 95, 1), view(0, 96, 1)], undefined, false), { "0": 97, "1": 5, "2": 50 });
  assert.equal(partitionLag(90, offsets[0]), 10);
  assert.equal(partitionLag(-1, offsets[0]), 0);
  // A committed offset that retention passed counts from what is still kept.
  assert.equal(partitionLag(2, offsets[0]), 90);
});

test("browse requests from the console are checked", () => {
  assert.deepEqual(browseRequest({ topic: "t", mode: "after", cursor: { "0": 4, x: 1, "1": -2 }, limit: "20" }), { topic: "t", mode: "after", limit: 20, cursor: { "0": 4 } });
  assert.throws(() => browseRequest({ topic: "t", mode: "sideways" }), /Unknown mode/);
  assert.throws(() => browseRequest({ topic: "t", partition: -1 }), /partition must be/);
  assert.throws(() => browseRequest({ topic: "t", offset: 1.5 }), /offset must be/);
});

/** A cluster in memory: topic "orders" with two partitions, one application group behind by 3, and a group left by an earlier read. */
function fakeDriver(messages: RawMessage[] = []) {
  const sent: Array<{ topic: string; value: string }> = [];
  const groupsRead: string[] = [];
  const topics: TopicMetadata[] = [{ name: "orders", partitions: [0, 1].map((partition) => ({ partition, leader: 1, replicas: [1, 2], isr: partition === 1 ? [1] : [1, 2], offlineReplicas: [] })) }, { name: "__consumer_offsets", partitions: [{ partition: 0, leader: 1, replicas: [1], isr: [1], offlineReplicas: [] }] }];
  const groups: GroupDescription[] = [
    { groupId: "billing-orders", state: "Stable", protocol: "RoundRobin", protocolType: "consumer", members: [{ memberId: "m1", clientId: "billing-1", clientHost: "/10.0.0.1", assignment: { orders: [0, 1] } }] },
    { groupId: "engineering-agent-browse-old", state: "Empty", protocol: "", protocolType: "consumer", members: [] },
  ];
  const driver: KafkaDriver = {
    describeCluster: async () => ({ clusterId: "c1", controller: 1, brokers: [{ nodeId: 2, host: "b2", port: 9092 }, { nodeId: 1, host: "b1", port: 9092 }] }),
    listTopics: async () => topics.map((item) => item.name),
    topicMetadata: async (names) => topics.filter((item) => names.includes(item.name)),
    topicOffsets: async (topic) => (topic === "orders" ? [{ partition: 0, low: 0, high: 10 }, { partition: 1, low: 0, high: 4 }] : [{ partition: 0, low: 0, high: 0 }]),
    offsetsAt: async () => new Map([[0, 5], [1, -1]]),
    topicConfig: async () => [{ name: "retention.ms", value: "604800000", isDefault: false, sensitive: false, readOnly: false, source: "topic" }],
    listGroups: async () => groups.map((item) => ({ groupId: item.groupId, protocolType: item.protocolType })),
    describeGroups: async (ids) => groups.filter((item) => ids.includes(item.groupId)),
    groupOffsets: async (groupId) => (groupId === "billing-orders" ? [{ topic: "orders", partition: 0, offset: 7 }, { topic: "orders", partition: 1, offset: 4 }] : []),
    read: async (_topic, ranges, options) => {
      groupsRead.push(options.groupId);
      return { messages: messages.filter((message) => ranges.some((range) => range.partition === message.partition && message.offset >= range.from && message.offset < range.to)), timedOut: false };
    },
    send: async (topic, message) => { sent.push({ topic, value: message.value }); return { partition: 0, offset: 10 }; },
    close: async () => {},
  };
  return { driver, sent, groupsRead };
}

test("the overview sums messages and lag, and hides the groups the console itself used to read", async () => {
  const { driver } = fakeDriver();
  const explorer = new KafkaExplorer(settings.clusters[0], settings, driver, {});
  const overview = await explorer.overview();
  assert.deepEqual(overview.brokers.map((broker) => `${broker.nodeId}${broker.controller ? "*" : ""}`), ["1*", "2"]);
  const orders = overview.topics.find((item) => item.name === "orders")!;
  assert.equal(orders.messages, 14);
  assert.equal(orders.lag, 3);
  assert.equal(orders.underReplicated, 1);
  assert.equal(orders.replicationFactor, 2);
  assert.equal(orders.note, "orders");
  assert.deepEqual(orders.groups, ["billing-orders"]);
  assert.equal(overview.topics.find((item) => item.name === "__consumer_offsets")?.internal, true);
  assert.deepEqual(overview.groups.map((item) => item.groupId), ["billing-orders"]);
  const detail = await explorer.topic("orders");
  assert.equal(detail.note?.description, "An order was placed.");
  assert.deepEqual(detail.groups[0].partitions.map((item) => `${item.partition}:${item.committed}/${item.high}=${item.lag} ${item.member}`), ["0:7/10=3 billing-1", "1:4/4=0 billing-1"]);
  assert.equal(detail.config[0].name, "retention.ms");
  const group = await explorer.group("billing-orders");
  assert.equal(group.topics[0].lag, 3);
  await assert.rejects(explorer.topic("missing"), /no topic "missing"/);
  await assert.rejects(explorer.group("engineering-agent-browse-old"), /no consumer group/);
});

test("reading uses a new group each time, and a cluster that masks hides personal data", async () => {
  const raw = (partition: number, offset: number, value: string): RawMessage => ({ partition, offset, timestamp: 1000 + offset, key: Buffer.from(`k${offset}`), value: Buffer.from(value), headers: { by: Buffer.from("jane.doe@acme-corp.io") } });
  const { driver, groupsRead } = fakeDriver([raw(0, 8, '{"email":"jane.doe@acme-corp.io"}'), raw(0, 9, '{"ok":true}')]);
  const masked = new KafkaExplorer({ ...settings.clusters[0], mask: true }, settings, driver, {});
  const result = await masked.browse({ topic: "orders", mode: "newest", limit: 5 });
  assert.deepEqual(result.messages.map((item) => item.offset), [9, 8]);
  assert.doesNotMatch(JSON.stringify(result.messages), /jane\.doe@acme-corp\.io/);
  assert.ok(result.masked >= 2);
  assert.deepEqual(result.cursor, { "0": 10, "1": 4 });
  await masked.browse({ topic: "orders", mode: "newest", limit: 5 });
  assert.equal(groupsRead.length, 2);
  assert.notEqual(groupsRead[0], groupsRead[1]);
  assert.ok(groupsRead.every((id) => id.startsWith("engineering-agent-browse-")));
  const plain = new KafkaExplorer(settings.clusters[0], settings, driver, {});
  assert.match(JSON.stringify((await plain.browse({ topic: "orders", mode: "newest", limit: 5 })).messages), /jane\.doe@acme-corp\.io/);
});

test("sending is refused unless the cluster allows it, and only to a topic that exists", async () => {
  const { driver, sent } = fakeDriver();
  await assert.rejects(new KafkaExplorer(settings.clusters[2], settings, driver, {}).produce({ topic: "orders", value: "x" }), /switched off/);
  const local = new KafkaExplorer(settings.clusters[0], settings, driver, {});
  await assert.rejects(local.produce({ topic: "nope", value: "x" }), /no topic "nope"/);
  await assert.rejects(local.produce({ topic: "orders", partition: 5, value: "x" }), /no partition 5/);
  assert.deepEqual(await local.produce({ topic: "orders", value: "x" }), { partition: 0, offset: 10 });
  assert.deepEqual(sent, [{ topic: "orders", value: "x" }]);
});

test("a cluster for administrators is hidden from everyone else and answered as missing", () => {
  const hub = new KafkaHub("app", settings, () => fakeDriver().driver, {});
  assert.deepEqual(hub.clusters(false).map((item) => item.id), ["local", "qa"]);
  assert.deepEqual(hub.clusters(true).map((item) => item.id), ["local", "qa", "prod"]);
  assert.throws(() => hub.explorer("prod", false), /No Kafka cluster "prod"/);
  assert.equal(hub.explorer("prod", true).cluster.id, "prod");
});
