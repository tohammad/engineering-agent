import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { checkCredential } from "../src/platform/usercredentials/check.js";
import { openCredential, publicCredentials, recordCheck, saveCredential } from "../src/platform/usercredentials/service.js";
import { FileUserCredentialStore, MongoUserCredentialStore, PostgresUserCredentialStore } from "../src/platform/usercredentials/store.js";
import { seal, unseal } from "../src/platform/usersettings/crypto.js";

const key = crypto.randomBytes(32);

test("a secret sealed for a context opens only in that context, and older values without one still open", () => {
  const sealed = seal("secret-value", key, "ana@example.com|jira");
  assert.match(sealed, /^v2\./);
  assert.equal(unseal(sealed, key, "ana@example.com|jira"), "secret-value");
  assert.equal(unseal(sealed, key, "ben@example.com|jira"), null, "another person");
  assert.equal(unseal(sealed, key, "ana@example.com|bitbucket"), null, "another service");
  assert.equal(unseal(sealed, key), null, "no context");
  assert.equal(unseal(sealed, crypto.randomBytes(32), "ana@example.com|jira"), null, "another key");
  const older = seal("old", key);
  assert.match(older, /^v1\./);
  assert.equal(unseal(older, key), "old");
});

async function withStore<T>(run: (store: FileUserCredentialStore) => Promise<T>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "creds-"));
  try {
    return await run(new FileUserCredentialStore(dir));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("a saved key is sealed on disk, never listed back, and kept apart for each person", async () => {
  await withStore(async (store) => {
    const saved = await saveCredential({ store, key, userId: "Ana@Example.com", service: "jira", input: { email: "ana@example.com", token: "ATATT-ana-secret" } });
    assert.equal(saved.saved, true);
    assert.deepEqual(saved.secretsSaved, { token: true });
    assert.equal(saved.meta.email, "ana@example.com");
    assert.ok(!JSON.stringify(saved).includes("ATATT-ana-secret"), "the answer to the browser has no secret");

    const onDisk = fs.readFileSync(path.join((store as unknown as { file: string }).file), "utf8");
    assert.ok(!onDisk.includes("ATATT-ana-secret"), "the file holds no key in the clear");

    await saveCredential({ store, key, userId: "ben@example.com", service: "jira", input: { email: "ben@example.com", token: "ATATT-ben-secret" } });
    assert.equal((await openCredential(store, key, "ana@example.com", "jira"))?.secrets.token, "ATATT-ana-secret");
    assert.equal((await openCredential(store, key, "ben@example.com", "jira"))?.secrets.token, "ATATT-ben-secret");
    assert.equal(await openCredential(store, key, "ana@example.com", "bitbucket"), null);

    const list = await publicCredentials(store, "ana@example.com");
    assert.deepEqual(list.map((item) => [item.service, item.saved]), [["jira", true], ["bitbucket", false], ["jenkins", false], ["claude", false], ["cursor", false]]);
    assert.ok(!/ATATT-(ana|ben)-secret/.test(JSON.stringify(list)), "no key in the list the browser gets");
  });
});

test("a value copied to another person's row cannot be opened there", async () => {
  await withStore(async (store) => {
    await saveCredential({ store, key, userId: "ana@example.com", service: "bitbucket", input: { username: "ana", token: "bb-ana" } });
    const stolen = await store.get("ana@example.com", "bitbucket");
    await store.set({ ...stolen!, userId: "ben@example.com" });
    assert.equal(await openCredential(store, key, "ben@example.com", "bitbucket"), null);
  });
});

test("a blank field keeps what is saved, and a service needs all of its fields", async () => {
  await withStore(async (store) => {
    await assert.rejects(saveCredential({ store, key, userId: "ana@example.com", service: "jira", input: { email: "ana@example.com" } }), /needs Jira API token/);
    await saveCredential({ store, key, userId: "ana@example.com", service: "jira", input: { email: "ana@example.com", token: "tok1" } });
    const changed = await saveCredential({ store, key, userId: "ana@example.com", service: "jira", input: { email: "new@example.com", token: "" } });
    assert.equal(changed.meta.email, "new@example.com");
    assert.equal((await openCredential(store, key, "ana@example.com", "jira"))?.secrets.token, "tok1", "the token stayed");
  });
});

test("Claude needs either key, and bad input is refused with a reason", async () => {
  await withStore(async (store) => {
    await assert.rejects(saveCredential({ store, key, userId: "a@example.com", service: "claude", input: {} }), /Anthropic API key or Claude subscription token/);
    await saveCredential({ store, key, userId: "a@example.com", service: "claude", input: { oauthToken: "sk-ant-oat-1" } });
    assert.deepEqual((await publicCredentials(store, "a@example.com")).find((item) => item.service === "claude")?.secretsSaved, { apiKey: false, oauthToken: true });
    await assert.rejects(saveCredential({ store, key, userId: "a@example.com", service: "cursor", input: { apiKey: "has a space" } }), /space or a line break/);
    await assert.rejects(saveCredential({ store, key, userId: "a@example.com", service: "cursor", input: { apiKey: "x".repeat(5000) } }), /too long/);
    await assert.rejects(saveCredential({ store, key, userId: "a@example.com", service: "cursor", input: { apiKey: "k", extra: "x" } }), /no field "extra"/);
    await assert.rejects(saveCredential({ store, key, userId: "a@example.com", service: "nope", input: {} }), (error: { status: number }) => error.status === 404);
    await assert.rejects(saveCredential({ store, key: null, userId: "a@example.com", service: "cursor", input: { apiKey: "k" } }), /SETTINGS_ENCRYPTION_KEY/);
  });
});

test("removing a key removes only that one, and a check result is remembered", async () => {
  await withStore(async (store) => {
    await saveCredential({ store, key, userId: "a@example.com", service: "cursor", input: { apiKey: "k1" } });
    await saveCredential({ store, key, userId: "a@example.com", service: "claude", input: { apiKey: "k2" } });
    await recordCheck(store, "a@example.com", "claude", true, new Date("2026-11-23T10:00:00Z"));
    assert.deepEqual((await publicCredentials(store, "a@example.com")).find((item) => item.service === "claude")?.lastCheck, { at: "2026-11-23T10:00:00.000Z", ok: true });
    assert.equal(await store.remove("a@example.com", "cursor"), true);
    assert.equal(await store.remove("a@example.com", "cursor"), false);
    assert.equal((await store.list("a@example.com")).length, 1);
  });
});

test("the database drivers keep one record per person and service, with the person's email in lower case", async () => {
  const docs = new Map<string, Record<string, unknown>>();
  const collection = {
    async createIndex() {},
    async updateOne(filter: Record<string, unknown>, update: Record<string, unknown>) { docs.set(`${filter.userId}|${filter.service}`, { _id: 1, ...(update.$set as object) }); },
    async deleteOne(filter: Record<string, unknown>) { return { deletedCount: docs.delete(`${filter.userId}|${filter.service}`) ? 1 : 0 }; },
    async findOne(filter: Record<string, unknown>) { return docs.get(`${filter.userId}|${filter.service}`) ?? null; },
    find(filter: Record<string, unknown>) { return { async toArray() { return [...docs.values()].filter((item) => item.userId === filter.userId); } }; },
  };
  const mongo = await MongoUserCredentialStore.prepare(collection);
  await saveCredential({ store: mongo, key, userId: "Ana@Example.com", service: "jira", input: { email: "a@example.com", token: "t" } });
  assert.ok(docs.has("ana@example.com|jira"));
  assert.equal((await mongo.get("ANA@example.com", "jira"))?.service, "jira");
  assert.equal((await openCredential(mongo, key, "ana@example.com", "jira"))?.secrets.token, "t");
  assert.equal(await mongo.remove("ana@example.com", "jira"), true);

  const rows = new Map<string, string>();
  const pool = {
    async query(text: string, values: unknown[] = []) {
      if (/^\s*CREATE TABLE/.test(text)) return { rows: [] };
      if (text.startsWith("INSERT")) { rows.set(`${values[0]}|${values[1]}`, values[3] as string); return { rows: [] }; }
      if (text.startsWith("DELETE")) return { rows: [], rowCount: rows.delete(`${values[0]}|${values[1]}`) ? 1 : 0 };
      if (text.includes("AND service")) { const doc = rows.get(`${values[0]}|${values[1]}`); return { rows: doc ? [{ doc }] : [] }; }
      return { rows: [...rows].filter(([name]) => name.startsWith(`${values[0]}|`)).map(([, doc]) => ({ doc })) };
    },
    async end() {},
  };
  const pg = await PostgresUserCredentialStore.prepare(pool);
  await saveCredential({ store: pg, key, userId: "Ben@Example.com", service: "jenkins", input: { user: "ben", token: "jt" } });
  assert.ok(rows.has("ben@example.com|jenkins"));
  assert.equal((await openCredential(pg, key, "ben@example.com", "jenkins"))?.secrets.token, "jt");
  assert.equal((await pg.list("BEN@example.com")).length, 1);
  assert.equal(await pg.remove("ben@example.com", "jenkins"), true);
});

test("a check calls only the installation's hosts, reports a refusal, and never puts a key in its message", async () => {
  const calls: Array<{ url: string; auth?: string }> = [];
  const fakeFetch = (status: Record<string, number>) => async (url: string, init?: RequestInit) => {
    calls.push({ url, auth: (init?.headers as Record<string, string>)?.Authorization });
    const host = new URL(url).host;
    return new Response("{}", { status: status[host] ?? 200 });
  };
  const targets = { jiraBaseUrl: "https://acme.atlassian.net", jenkinsBaseUrl: "https://jenkins.acme.test" };
  const jira = { service: "jira" as const, meta: { email: "ana@example.com" }, secrets: { token: "TOPSECRET" } };

  const good = await checkCredential(jira, targets, fakeFetch({}));
  assert.deepEqual([good.ok, /ana@example.com/.test(good.message)], [true, true]);
  assert.equal(calls[0].url, "https://acme.atlassian.net/rest/api/3/myself");
  assert.equal(calls[0].auth, `Basic ${Buffer.from("ana@example.com:TOPSECRET").toString("base64")}`);

  const refused = await checkCredential(jira, targets, fakeFetch({ "acme.atlassian.net": 401 }));
  assert.equal(refused.ok, false);
  assert.ok(!refused.message.includes("TOPSECRET"));

  const gateway = await checkCredential(jira, { ...targets, jiraCloudId: "cloud-1" }, fakeFetch({ "acme.atlassian.net": 401 }));
  assert.equal(gateway.ok, true, "a scoped token works through the gateway");
  assert.ok(calls.some((call) => call.url === "https://api.atlassian.com/ex/jira/cloud-1/rest/api/3/myself"));

  assert.equal((await checkCredential({ service: "bitbucket", meta: { username: "ana" }, secrets: { token: "t" } }, targets, fakeFetch({}))).ok, true);
  assert.equal((await checkCredential({ service: "bitbucket", meta: { username: "ana" }, secrets: { token: "t" } }, targets, fakeFetch({ "api.bitbucket.org": 401 }))).ok, false);
  assert.equal((await checkCredential({ service: "jenkins", meta: { user: "u" }, secrets: { token: "t" } }, { jiraBaseUrl: "" }, fakeFetch({}))).ok, null, "no Jenkins address configured");
  assert.equal((await checkCredential({ service: "claude", meta: {}, secrets: { oauthToken: "t" } }, targets, fakeFetch({}))).ok, null);
  assert.equal((await checkCredential({ service: "cursor", meta: {}, secrets: { apiKey: "t" } }, targets, fakeFetch({}))).ok, null);
  const down = await checkCredential({ service: "claude", meta: {}, secrets: { apiKey: "sk" } }, targets, async () => { throw new Error("offline"); });
  assert.deepEqual([down.ok, /Could not reach api.anthropic.com/.test(down.message)], [false, true]);
  assert.ok(calls.every((call) => ["acme.atlassian.net", "api.atlassian.com", "api.bitbucket.org", "api.anthropic.com", "jenkins.acme.test"].includes(new URL(call.url).host)));
});
