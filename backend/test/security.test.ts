import { ssoOff } from "../src/platform/auth/settings.js";
import assert from "node:assert/strict";
import test from "node:test";
import { describeFindings, redactSecrets, scanText } from "../src/platform/security/secrets.js";

const kinds = (text: string) => scanText(text).map((finding) => finding.kind);

test("real-looking secrets are found, with the line, and the warning never repeats the secret", () => {
  const text = ["notes", "AWS_KEY=AKIAIOSFODNN7EXAMPLE", "use mongodb://admin:S3cretPass@localhost:27017/shop", "Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456", "-----BEGIN RSA PRIVATE KEY-----"].join("\n");
  const found = scanText(text);
  assert.deepEqual(found.map((item) => [item.kind, item.line]), [["aws-access-key", 2], ["url-password", 3], ["bearer", 4], ["private-key", 5]]);
  assert.ok(found.every((item) => !JSON.stringify(item).includes("S3cretPass") && !JSON.stringify(item).includes("IOSFODNN7")));
  assert.equal(describeFindings(found), "an AWS access key, a password inside a connection string, a bearer token, a private key");
});

test("a password set to a value is found, and placeholders and ordinary words are not", () => {
  assert.deepEqual(kinds("password=Hunter2!x"), ["password-assignment"]);
  assert.deepEqual(kinds('"api_key": "9f8e7d6c5b4a39281706"'), ["password-assignment"]);
  assert.deepEqual(kinds("DD_API_KEY=<your key here>"), []);
  assert.deepEqual(kinds("password: ${DB_PASSWORD}"), []);
  assert.deepEqual(kinds("password=xxxxxxxx and token: changeme"), []);
  assert.deepEqual(kinds("Reset the password from the profile page. The token is shown once."), []);
  assert.deepEqual(kinds("mongodb://localhost:27017/shop_test"), [], "a connection string with no password is fine");
});

test("a payment card is found only when its digits pass the check, and an ordinary number is not", () => {
  assert.deepEqual(kinds("card 4111 1111 1111 1111"), ["card-number"]);
  assert.deepEqual(kinds("order 1234567890123456"), []);
  assert.deepEqual(kinds("call 202-555-0143 or ticket 1111111111111"), []);
});

test("secrets are replaced in text that is kept or posted, and the rest is left as it was", () => {
  const { text, count } = redactSecrets("key AKIAIOSFODNN7EXAMPLE and password=Hunter2!x stay private, but order 42 does not");
  assert.equal(count, 2);
  assert.ok(!text.includes("AKIAIOSFODNN7EXAMPLE") && !text.includes("Hunter2"));
  assert.match(text, /\[REDACTED an AWS access key\]/);
  assert.match(text, /password=\[REDACTED a password, secret, or token set to a value\]/);
  assert.match(text, /order 42 does not$/);
});

test("an application's own patterns are added", () => {
  const found = scanText("internal id Acme-SECRET-12345", [{ name: "Acme secret id", regex: "Acme-SECRET-\\d+" }]);
  assert.deepEqual(found.map((item) => item.kind), ["custom-acme-secret-id"]);
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { scanInput, secretsVerdict } from "../src/platform/security/enforce.js";
import { readApplicationPolicy } from "../src/platform/policy/index.js";
import { defaultSecurity, securityFor } from "../src/platform/security/settings.js";
import { buildSecurity } from "../src/interfaces/server/security.js";

test("typed text and attached files are scanned together, and the finding says where it was", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scan-"));
  fs.writeFileSync(path.join(dir, "config.env"), "DB=mongodb://root:Sup3rSecret@localhost/shop\n");
  fs.writeFileSync(path.join(dir, "readme.md"), "Nothing secret here at all.\n");
  const found = scanInput({ texts: [{ where: "the notes", text: "token=ghp_abcdefghijklmnopqrstuvwxyz0123456789" }, { where: "the requirement", text: "Add a CSV export" }], files: [path.join(dir, "config.env"), path.join(dir, "readme.md")] });
  assert.deepEqual(found.map((item) => [item.where, item.kind]).sort(), [["config.env", "url-password"], ["the notes", "github-token"]].sort());
});

test("the verdict asks once in confirm mode, refuses in block mode, and lets everything through when off", () => {
  const findings = [{ kind: "aws-access-key", label: "an AWS access key", severity: "secret" as const, line: 1, sample: "AKIA…", where: "the notes" }];
  assert.equal(secretsVerdict(findings, "confirm", false).status, "confirm");
  assert.equal(secretsVerdict(findings, "confirm", true).status, "clear");
  assert.equal(secretsVerdict(findings, "block", true).status, "blocked");
  assert.equal(secretsVerdict(findings, "off", false).status, "clear");
  assert.equal(secretsVerdict([], "block", false).status, "clear");
});

test("policy.yaml sets how secrets are handled, with its own patterns, and a mistake is an error", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "policy-sec-"));
  fs.writeFileSync(path.join(dir, "policy.yaml"), "security:\n  secrets: block\n  sensitive_environments: [Prod, live]\n  extra_patterns:\n    - { name: Acme id, regex: 'Acme-\\d{6}' }\n");
  const policy = readApplicationPolicy(dir)!;
  assert.equal(policy.security.secrets, "block");
  assert.deepEqual(policy.security.sensitiveEnvironments, ["prod", "live"]);
  assert.deepEqual(policy.security.extraPatterns, [{ name: "Acme id", regex: "Acme-\\d{6}" }]);
  fs.writeFileSync(path.join(dir, "policy.yaml"), "security:\n  secrets: maybe\n");
  assert.throws(() => readApplicationPolicy(dir), /security\.secrets is "maybe"/);
  fs.writeFileSync(path.join(dir, "policy.yaml"), "security:\n  extra_patterns:\n    - { name: Bad, regex: '(' }\n");
  assert.throws(() => readApplicationPolicy(dir), /\(Bad\) has "\(", which is not a valid regular expression/);
  assert.equal(readApplicationPolicy(fs.mkdtempSync(path.join(os.tmpdir(), "none-"))), undefined);
  assert.equal(defaultSecurity.secrets, "confirm");
});

test("across applications the strictest secrets mode and every pattern apply", () => {
  const apps = [
    { id: "a", enabled: true, policy: { security: { secrets: "confirm", extraPatterns: [{ name: "A", regex: "a" }], sensitiveEnvironments: ["prod"] } } },
    { id: "b", enabled: true, policy: { security: { secrets: "block", extraPatterns: [{ name: "B", regex: "b" }], sensitiveEnvironments: ["live"] } } },
    { id: "c", enabled: false, policy: { security: { secrets: "off", extraPatterns: [], sensitiveEnvironments: [] } } },
  ];
  const all = securityFor(apps as never);
  assert.equal(all.secrets, "block");
  assert.equal(all.extraPatterns.length, 2);
  assert.deepEqual(all.sensitiveEnvironments.sort(), ["live", "prod"]);
  assert.equal(securityFor(apps as never, "a").secrets, "confirm");
});

test("the security overview warns about an open server, an unapproved production deploy and a cloud agent, worst first", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sec-overview-"));
  fs.writeFileSync(path.join(dir, ".env"), "X=1\n", { mode: 0o644 });
  const config = {
    server: { token: "", sso: ssoOff },
    paths: { backendRoot: dir },
    accounts: [{ engine: "claude" }, { engine: "cursor" }],
    workflowConfig: { tracker: { add_comments: true } },
    applications: [{ id: "shop", name: "Shop", enabled: true, execution: "cloud", isolation: { mode: "worktree" }, delivery: { deploy: { jenkins: { url: "x" }, environments: [{ id: "prod", label: "Production", requireApproval: false }, { id: "uat", label: "UAT", requireApproval: false }] } }, scm: { provider: "bitbucket" } }],
  };
  const security = buildSecurity(config as never, {});
  const ids = security.warnings.map((item) => item.id);
  assert.equal(security.warnings[0].level, "high");
  assert.ok(ids.includes("open-access") && ids.includes("env-readable") && ids.includes("cloud-shop") && ids.includes("deploy-shop-prod"));
  assert.ok(!ids.includes("deploy-shop-uat"), "only a sensitive environment is flagged");
  assert.ok(ids.includes("agent-reach") && ids.includes("tracker-visible"));
  assert.deepEqual(security.warnings.map((item) => item.level), [...security.warnings.map((item) => item.level)].sort((a, b) => ({ high: 0, medium: 1, info: 2 }[a] - { high: 0, medium: 1, info: 2 }[b])));
  assert.ok(security.dataFlows.some((flow) => flow.id === "claude" && flow.leaves));
  assert.ok(security.safeguards.some((item) => /worktree/.test(item.detail)));
  assert.ok(!JSON.stringify(security).includes("X=1"), "no value from .env appears");
});

test("with single sign-on on, the server is not called open, and the shared access is said", () => {
  const sso = { ...ssoOff, enabled: true, allowedDomains: ["example.com"], allowedEmails: ["guest@partner.com"] };
  const config = { server: { token: "", sso }, paths: { backendRoot: os.tmpdir() }, accounts: [], workflowConfig: { tracker: { add_comments: true } }, applications: [] };
  const ids = buildSecurity(config as never, {}).warnings.map((item) => item.id);
  assert.ok(!ids.includes("open-access"), "sign-in is the access control");
  assert.ok(ids.includes("sso-no-roles"));
  const note = buildSecurity(config as never, {}).warnings.find((item) => item.id === "sso-no-roles")!;
  assert.match(note.detail, /@example\.com, guest@partner\.com/);
  assert.match(note.detail, /Assignment required/);
});

test("voice dictation is said to send audio to the browser's speech service, unless it is switched off", () => {
  const base = { server: { token: "t", sso: ssoOff }, paths: { backendRoot: os.tmpdir() }, accounts: [], workflowConfig: { tracker: { add_comments: true } }, applications: [] };
  const on = buildSecurity({ ...base, ui: { voice: { enabled: true, dictation: true, readAloud: true } } } as never, {}).warnings.find((item) => item.id === "voice-dictation")!;
  assert.equal(on.level, "info");
  assert.match(on.detail, /Google or Microsoft/);
  assert.match(on.detail, /ui\.voice\.dictation: false/);
  assert.ok(buildSecurity(base as never, {}).warnings.some((item) => item.id === "voice-dictation"), "an older config without the setting counts as on");
  assert.ok(!buildSecurity({ ...base, ui: { voice: { enabled: true, dictation: false, readAloud: true } } } as never, {}).warnings.some((item) => item.id === "voice-dictation"));
});
