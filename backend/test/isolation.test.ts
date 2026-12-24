import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createScmProvider } from "../src/connectors/scm/index.js";
import { createTracker, trackerForApplication } from "../src/connectors/trackers/index.js";
import { accountCredential } from "../src/platform/config/accounts.js";
import { actorEnv, currentActor, isIsolated, runAs, setDefaultActor, type Actor } from "../src/platform/usercredentials/actor.js";
import { isolatedEnv, personalEnv } from "../src/platform/usercredentials/personal.js";
import { ActorResolver } from "../src/platform/usercredentials/resolve.js";
import { saveCredential } from "../src/platform/usercredentials/service.js";
import { FileUserCredentialStore } from "../src/platform/usercredentials/store.js";
import { WorkQueue } from "../src/platform/work/queue.js";
import { testConfig } from "./helpers.js";

const key = crypto.randomBytes(32);
const shared = { JIRA_EMAIL: "shared@corp.test", JIRA_API_TOKEN: "SHARED-JIRA", BITBUCKET_API_TOKEN: "SHARED-BB", BITBUCKET_EMAIL: "shared@corp.test", JENKINS_USER: "shared", JENKINS_API_TOKEN: "SHARED-JENKINS", ANTHROPIC_API_KEY: "SHARED-ANTHROPIC", CLAUDE_CODE_OAUTH_TOKEN: "SHARED-OAUTH", CURSOR_API_KEY: "SHARED-CURSOR", JIRA_CLOUD_ID: "cloud-1", PATH: "/usr/bin" };
const config = testConfig();
const person = (userId: string): Actor => ({ userId, isolated: true, env: personalEnv(config, [], { ...shared }) });

test("work nobody signed in to start has none of the installation's keys, and keeps the settings that are not keys", () => {
  const env = isolatedEnv(config, { ...shared });
  for (const name of ["JIRA_EMAIL", "JIRA_API_TOKEN", "BITBUCKET_API_TOKEN", "BITBUCKET_EMAIL", "JENKINS_USER", "JENKINS_API_TOKEN", "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "CURSOR_API_KEY"]) assert.equal(env[name], undefined, name);
  assert.equal(env.JIRA_CLOUD_ID, "cloud-1");
  assert.equal(env.PATH, "/usr/bin");
  for (const account of config.accounts) assert.equal(env[account.apiKeyEnv], undefined, account.apiKeyEnv);
});

test("a person's own keys are put under every name the code looks them up by, and nothing of anyone else's", () => {
  const env = personalEnv(config, [
    { service: "jira", meta: { email: "ana@example.com" }, secrets: { token: "ANA-JIRA" } },
    { service: "bitbucket", meta: { username: "ana" }, secrets: { token: "ANA-BB" } },
    { service: "jenkins", meta: { user: "ana-j" }, secrets: { token: "ANA-JENKINS" } },
    { service: "claude", meta: {}, secrets: { apiKey: "ANA-ANTHROPIC" } },
    { service: "cursor", meta: {}, secrets: { apiKey: "ANA-CURSOR" } },
  ], { ...shared });
  assert.deepEqual([env.JIRA_EMAIL, env.JIRA_API_TOKEN], ["ana@example.com", "ANA-JIRA"]);
  assert.deepEqual([env.BITBUCKET_USERNAME, env.BITBUCKET_EMAIL, env.BITBUCKET_API_TOKEN], ["ana", "ana", "ANA-BB"]);
  assert.deepEqual([env.JENKINS_USER, env.JENKINS_API_TOKEN], ["ana-j", "ANA-JENKINS"]);
  assert.equal(env.CURSOR_API_KEY, "ANA-CURSOR");
  const claude = config.accounts.find((account) => account.engine === "claude");
  if (claude) assert.equal(env[claude.apiKeyEnv], "ANA-ANTHROPIC");
  assert.ok(!Object.values(env).some((value) => String(value).startsWith("SHARED-")), "no shared key survives");
});

test("each person's work is run as them, even while other people's work is interleaved", async () => {
  const seen: string[] = [];
  const work = (name: string, delay: number) => runAs(person(name), async () => {
    await new Promise((resolve) => setTimeout(resolve, delay));
    seen.push(`${name}:${currentActor()?.userId}`);
    await new Promise((resolve) => setImmediate(resolve));
    seen.push(`${name}:${currentActor()?.userId}`);
  });
  await Promise.all([work("ana", 20), work("ben", 5), work("cy", 10)]);
  assert.deepEqual(seen.filter((line) => line.startsWith("ana")), ["ana:ana", "ana:ana"]);
  assert.deepEqual(seen.filter((line) => line.startsWith("ben")), ["ben:ben", "ben:ben"]);
  assert.deepEqual(seen.filter((line) => line.startsWith("cy")), ["cy:cy", "cy:cy"]);
});

test("a queued job runs as the person who queued it, not as the job that finished before it", async () => {
  const queue = new WorkQueue();
  queue.configure({ limit: 1 });
  const ran: string[] = [];
  const job = (id: string, name: string, hold: Promise<void>) => runAs(person(name), () => queue.run({ id, kind: "run", title: id }, async () => {
    await hold;
    ran.push(`${id} as ${currentActor()?.userId}`);
  }));
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const first = job("one", "ana", gate);
  const second = job("two", "ben", Promise.resolve());
  const third = job("three", "cy", Promise.resolve());
  release();
  await Promise.all([first, second, third]);
  assert.deepEqual(ran, ["one as ana", "two as ben", "three as cy"]);
});

test("without a Jira key of their own a person gets a clear error, never the installation's client", () => {
  const fallback = createTracker(config.tracker, { ...shared });
  runAs(person("ana"), () => {
    assert.equal(isIsolated(), true);
    assert.throws(() => trackerForApplication(config.tracker, undefined, fallback), (error: { status?: number; message: string }) => error.status === 400 && /Add your own Jira key under Settings > Your keys/.test(error.message));
  });
  const withKey: Actor = { userId: "ana", isolated: true, env: personalEnv(config, [{ service: "jira", meta: { email: "ana@example.com" }, secrets: { token: "ANA-JIRA" } }], { ...shared }) };
  runAs(withKey, () => assert.notEqual(trackerForApplication(config.tracker, undefined, fallback), fallback, "their own client, never the shared one"));
  // Outside single sign-on the shared client is still used, as before.
  assert.equal(trackerForApplication(config.tracker, undefined, fallback, { ...shared }), fallback);
});

test("an agent account uses the person's own Claude or Cursor key, and says so when there is none", () => {
  const claude = config.accounts.find((account) => account.engine === "claude");
  const cursor = config.accounts.find((account) => account.engine === "cursor");
  if (claude) {
    runAs(person("ana"), () => assert.throws(() => accountCredential(claude), /Add your own Claude key under Settings/));
    const own: Actor = { userId: "ana", isolated: true, env: personalEnv(config, [{ service: "claude", meta: {}, secrets: { apiKey: "ANA-ANTHROPIC" } }], { ...shared }) };
    runAs(own, () => assert.equal(accountCredential(claude).value, "ANA-ANTHROPIC"));
    const subscription: Actor = { userId: "ben", isolated: true, env: personalEnv(config, [{ service: "claude", meta: {}, secrets: { oauthToken: "BEN-OAUTH" } }], { ...shared }) };
    runAs(subscription, () => assert.deepEqual([accountCredential(claude).value, accountCredential(claude).label], ["BEN-OAUTH", "Claude subscription"]));
  }
  if (cursor) runAs(person("ana"), () => assert.throws(() => accountCredential(cursor), /Add your own Cursor key under Settings/));
});

test("Bitbucket needs the person's own key to act, but can still be described without one", () => {
  const settings = { provider: "bitbucket", namespace: "acme" } as never;
  runAs(person("ana"), () => {
    assert.throws(() => createScmProvider(settings), /Add your own Bitbucket key under Settings/);
    assert.doesNotThrow(() => createScmProvider(settings, undefined, { keyless: true }));
  });
  assert.doesNotThrow(() => createScmProvider(settings, { ...shared }), "with no single sign-on the shared key is used as before");
});

test("the resolver builds an isolated actor from the person's saved keys, caches it, and forgets on change", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "actors-"));
  try {
    const store = new FileUserCredentialStore(dir);
    let clock = 1000;
    const resolver = new ActorResolver({ config, store, key, ttlMs: 15_000, now: () => clock, base: { ...shared } });
    const empty = await resolver.actorFor("Ana@Example.com");
    assert.equal(empty.isolated, true);
    assert.equal(empty.userId, "ana@example.com");
    assert.equal(empty.env.JIRA_API_TOKEN, undefined, "no key saved, so none, and not the installation's");

    await saveCredential({ store, key, userId: "ana@example.com", service: "jira", input: { email: "ana@example.com", token: "ANA-JIRA" } });
    assert.equal((await resolver.actorFor("ana@example.com")).env.JIRA_API_TOKEN, undefined, "cached until it is forgotten or expires");
    resolver.forget("ana@example.com");
    assert.equal((await resolver.actorFor("ana@example.com")).env.JIRA_API_TOKEN, "ANA-JIRA");
    await saveCredential({ store, key, userId: "ben@example.com", service: "jira", input: { email: "ben@example.com", token: "BEN-JIRA" } });
    assert.equal((await resolver.actorFor("ben@example.com")).env.JIRA_API_TOKEN, "BEN-JIRA");
    assert.equal((await resolver.actorFor("ana@example.com")).env.JIRA_API_TOKEN, "ANA-JIRA", "each person gets their own");
    clock += 20_000;
    await saveCredential({ store, key, userId: "ana@example.com", service: "jira", input: { token: "ANA-JIRA-2" } });
    assert.equal((await resolver.actorFor("ana@example.com")).env.JIRA_API_TOKEN, "ANA-JIRA-2", "read again once the cache has expired");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("with no actor the process environment is used, and the default actor applies to unattended work", () => {
  assert.equal(actorEnv(), process.env);
  assert.equal(isIsolated(), false);
  setDefaultActor({ userId: "system", isolated: true, env: isolatedEnv(config, { ...shared }) });
  try {
    assert.equal(isIsolated(), true);
    assert.equal(actorEnv().JIRA_API_TOKEN, undefined);
    runAs({ userId: "token", isolated: false, env: process.env }, () => assert.equal(isIsolated(), false));
  } finally {
    setDefaultActor(undefined);
  }
});

test("a saved Cursor key serves the account that carries the person's email, not the other Cursor accounts", () => {
  const accounts = [
    { id: "official", email: "ana@example.com", apiKeyEnv: "CURSOR_API_KEY_OFFICIAL", engine: "cursor" as const },
    { id: "personal", email: "ana@gmail.test", apiKeyEnv: "CURSOR_API_KEY_PERSONAL", engine: "cursor" as const },
  ];
  const cfg = { applications: config.applications, accounts };
  const key = { service: "cursor" as const, meta: {}, secrets: { apiKey: "ANA-CURSOR" } };
  const env = personalEnv(cfg, [key], { CURSOR_API_KEY_OFFICIAL: "SHARED-1", CURSOR_API_KEY_PERSONAL: "SHARED-2" }, "Ana@Example.com");
  assert.equal(env.CURSOR_API_KEY_OFFICIAL, "ANA-CURSOR");
  assert.equal(env.CURSOR_API_KEY_PERSONAL, undefined, "the personal account does not quietly use the work key, nor a shared one");
  const other = personalEnv(cfg, [key], {}, "someone.else@example.com");
  assert.deepEqual([other.CURSOR_API_KEY_OFFICIAL, other.CURSOR_API_KEY_PERSONAL], ["ANA-CURSOR", "ANA-CURSOR"], "with no matching account the key serves them all");
});
