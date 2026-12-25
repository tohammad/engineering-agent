import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { normalizeApplication } from "../src/platform/config/index.js";
import { allowedOperations, guarded, isAllowedOperation, ReadOnlyAws, RefusedOperationError, credentialsFor } from "../src/connectors/aws/client.js";
import { normalizeAws } from "../src/connectors/aws/settings.js";
import { clientFacts } from "../src/connectors/aws/cognito.js";
import { belongs, trailEventFacts } from "../src/connectors/aws/cloudtrail.js";
import { awsReadOnlyPolicy, formatAwsInspection, inspectAwsEnvironment, storiesWantAws } from "../src/connectors/aws/index.js";
import { awsPromptSection } from "../src/pipeline/core/prompt.js";

const pool = "eu-west-1_Abc123";

const settings = () =>
  normalizeAws({
    region: "eu-west-1",
    pipeline_environments: ["uat", "prod"],
    cloudtrail: { days: 7, events: ["UpdateUserAttributes"] },
    environments: {
      uat: { access_key_env: "UAT_KEY", secret_key_env: "UAT_SECRET", cognito: { user_pools: [pool] } },
      prod: { access_key_env: "PROD_KEY", secret_key_env: "PROD_SECRET", cognito: { user_pools: ["eu-west-1_Prod1"] } },
    },
  });

test("every operation the AWS inspector may send is a read", () => {
  for (const [service, operations] of Object.entries(allowedOperations)) {
    for (const operation of operations) {
      assert.match(operation, /^(Describe|List|Lookup|Get)[A-Z]/, `${service}:${operation}`);
      assert.ok(isAllowedOperation(service, operation));
    }
  }
  assert.ok(!isAllowedOperation("cognito-idp", "UpdateUserPoolClient"));
  assert.ok(!isAllowedOperation("cognito-idp", "AdminUpdateUserAttributes"));
  assert.ok(!isAllowedOperation("cognito-idp", "ListUsers"), "listing users would read personal data");
  assert.ok(!isAllowedOperation("iam", "ListUsers"));
});

test("the guard refuses any call outside the allowlist before it reaches AWS", async () => {
  const sent: string[] = [];
  const audit: string[] = [];
  const inner: ReadOnlyAws = { send: async (_service, operation) => (sent.push(operation), {}) };
  const aws = guarded(inner, (line) => audit.push(line));
  await aws.send("cognito-idp", "DescribeUserPool", { UserPoolId: pool });
  await assert.rejects(aws.send("cognito-idp", "UpdateUserPoolClient", {}), RefusedOperationError);
  await assert.rejects(aws.send("cognito-idp", "AdminUserGlobalSignOut", {}), RefusedOperationError);
  assert.deepEqual(sent, ["DescribeUserPool"]);
  assert.deepEqual(audit, ["AWS cognito-idp:DescribeUserPool"]);
});

test("aws.yaml needs each environment's own key and never falls back to the default AWS variables", () => {
  const app = settings();
  assert.deepEqual(app.pipelineEnvironments, ["uat", "prod"]);
  assert.equal(app.environments.uat?.label, "UAT");
  assert.throws(() => normalizeAws({ region: "eu-west-1", environments: { uat: { cognito: { user_pools: [pool] } } } }), /access_key_env and secret_key_env/);
  assert.throws(
    () => normalizeAws({ region: "eu-west-1", environments: { uat: { access_key_env: "SHARED", secret_key_env: "A" }, prod: { access_key_env: "SHARED", secret_key_env: "B" } } }),
    /both use SHARED/
  );
  assert.throws(() => normalizeAws({ region: "eu-west-1", environments: { uat: { access_key_env: "AKIAIOSFODNN7EXAMPLE1", secret_key_env: "wJalr/XUtnFEMI" } } }), /never the key itself/);
  assert.throws(() => normalizeAws({ region: "eu-west-1", environments: { uat: { access_key_env: "K", secret_key_env: "S", cognito: { user_pools: ["us-east-1_X1"] } } } }), /not in eu-west-1/);
  assert.throws(() => normalizeAws({ region: "eu-west-1", environments: { staging: { access_key_env: "K", secret_key_env: "S" } } }), /unknown environment/);
  assert.throws(() => normalizeAws({ region: "eu-west-1", cloudtrail: { days: 120 }, environments: {} }), /1 to 90/);
  // A pipeline environment that is not configured is dropped, not read.
  assert.deepEqual(normalizeAws({ region: "eu-west-1", pipeline_environments: ["prod"], environments: { uat: { access_key_env: "K", secret_key_env: "S" } } }).pipelineEnvironments, []);
});

test("an application loads aws.yaml from its folder", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-aws-"));
  fs.writeFileSync(path.join(dir, "aws.yaml"), ["region: ${REGION:-eu-west-1}", "environments:", "  dev:", "    access_key_env: DEV_KEY", "    secret_key_env: DEV_SECRET", "    cognito:", `      user_pools: [${pool}]`].join("\n"));
  try {
    const app = normalizeApplication({ id: "billing", scm: { provider: "github", namespace: "acme" }, repositories: ["api"] }, dir, {});
    assert.equal(app.aws?.environments.dev?.region, "eu-west-1");
    assert.deepEqual(app.aws?.environments.dev?.cognitoUserPools, [pool]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("missing keys name the variables, never a value", () => {
  const uat = settings().environments.uat!;
  assert.throws(() => credentialsFor(uat, {}), /UAT_KEY and UAT_SECRET/);
  assert.deepEqual(credentialsFor(uat, { UAT_KEY: "id", UAT_SECRET: "secret" }), { accessKeyId: "id", secretAccessKey: "secret" });
});

test("an app client's secret is never copied into the facts", () => {
  const facts = clientFacts({ ClientId: "abc", ClientName: "web", ClientSecret: "super-secret-value", ExplicitAuthFlows: ["ALLOW_CUSTOM_AUTH"], WriteAttributes: ["email", "name"] });
  assert.equal(facts.hasSecret, true);
  assert.ok(!JSON.stringify(facts).includes("super-secret-value"));
});

test("a CloudTrail event keeps attribute names and a hashed caller, never values or the person", () => {
  const key = Buffer.alloc(32, 1);
  const event = {
    EventName: "UpdateUserAttributes",
    EventTime: new Date("2026-12-01T10:00:00Z"),
    CloudTrailEvent: JSON.stringify({
      userIdentity: { type: "Unknown", principalId: "user-123" },
      additionalEventData: { sub: "1111-2222" },
      requestParameters: { accessToken: "HIDDEN_DUE_TO_SECURITY_REASONS", userAttributes: [{ name: "email", value: "victim@example.com" }, { name: "custom:org", value: "acme" }] },
      sourceIPAddress: "203.0.113.9",
      userAgent: "aws-amplify/5.0 js",
    }),
  };
  const facts = trailEventFacts(event, key)!;
  assert.deepEqual(facts.attributes, ["email", "custom:org"]);
  assert.match(facts.principal, /^p-[0-9a-f]{8}$/);
  assert.equal(facts.client, "sdk");
  const text = JSON.stringify(facts);
  for (const leak of ["victim@example.com", "acme", "203.0.113.9", "user-123", "1111-2222"]) assert.ok(!text.includes(leak), leak);
  assert.equal(trailEventFacts(event, key)!.principal, facts.principal, "same caller, same hash within a report");
  assert.notEqual(trailEventFacts(event, Buffer.alloc(32, 2))!.principal, facts.principal, "a new report gets new hashes");
});

test("an inspection reads the pool, its clients and CloudTrail, and flags self-service identity changes", async () => {
  const calls: string[] = [];
  const fake: ReadOnlyAws = {
    async send(_service, operation, input) {
      calls.push(operation);
      if (operation === "DescribeUserPool") {
        return {
          UserPool: {
            Id: pool, Name: "users", UsernameAttributes: ["email"], AutoVerifiedAttributes: ["email"],
            LambdaConfig: { DefineAuthChallenge: "arn:aws:lambda:eu-west-1:123456789012:function:define-auth" },
            SchemaAttributes: [{ Name: "email", Mutable: true, Required: true }, { Name: "custom:user_ulid", Mutable: true }],
          },
        };
      }
      if (operation === "ListUserPoolClients") return { UserPoolClients: [{ ClientId: "web1" }] };
      if (operation === "DescribeUserPoolClient") {
        assert.equal(input.ClientId, "web1");
        return { UserPoolClient: { ClientId: "web1", ClientName: "web", ExplicitAuthFlows: ["ALLOW_CUSTOM_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"], AllowedOAuthScopes: ["openid", "aws.cognito.signin.user.admin"], EnableTokenRevocation: true } };
      }
      return { Events: [] };
    },
  };
  const report = await inspectAwsEnvironment(settings(), "uat", { caller: fake, now: new Date("2026-12-24T00:00:00Z") });
  assert.deepEqual(calls, ["DescribeUserPool", "ListUserPoolClients", "DescribeUserPoolClient", "LookupEvents"]);
  const findings = report.pools[0].findings.join("\n");
  assert.match(findings, /no WriteAttributes: it has Cognito's default write access/);
  assert.match(findings, /custom:user_ulid/);
  assert.match(findings, /allows the OAuth scope aws\.cognito\.signin\.user\.admin/);
  assert.match(findings, /always carry aws\.cognito\.signin\.user\.admin/);
  assert.match(findings, /not held back until it is verified/);
  const text = formatAwsInspection(report);
  assert.match(text, /DefineAuthChallenge → define-auth/);
  assert.ok(!text.includes("123456789012"), "account ids are left out");
  assert.match(text, /UpdateUserAttributes: 0 events/);
  assert.match(awsPromptSection(text), /runbook of exact commands for a person/);
  assert.equal(awsPromptSection(""), "");
});

test("one failing read is reported and the rest still run", async () => {
  const fake: ReadOnlyAws = {
    async send(_service, operation) {
      if (operation === "DescribeUserPool") throw new Error("AccessDeniedException");
      return { Events: [] };
    },
  };
  const report = await inspectAwsEnvironment(settings(), "uat", { caller: fake });
  assert.equal(report.pools.length, 0);
  assert.match(report.problems[0], /AccessDeniedException/);
  assert.ok(report.trail);
});

test("stories trigger an inspection by the words in aws.yaml", () => {
  const aws = normalizeAws({ region: "eu-west-1", environments: {} });
  assert.ok(storiesWantAws(aws, [{ summary: "Restrict Cognito admin-scope tokens", description: "" }]));
  assert.ok(!storiesWantAws(aws, [{ summary: "Export invoices", description: "as CSV" }]));
  assert.ok(!storiesWantAws(undefined, [{ summary: "cognito", description: "" }]));
});

test("the IAM policy grants exactly the allowlist, on the configured pools", () => {
  const policy = awsReadOnlyPolicy(settings(), "uat");
  const actions = policy.Statement.flatMap((statement) => statement.Action as string[]);
  assert.deepEqual(actions, ["cognito-idp:DescribeUserPool", "cognito-idp:ListUserPoolClients", "cognito-idp:DescribeUserPoolClient", "cloudtrail:LookupEvents"]);
  assert.deepEqual(policy.Statement[0].Resource, [`arn:aws:cognito-idp:eu-west-1:*:userpool/${pool}`]);
});

test("a CloudTrail event is tied to its pool by resources or its app client, so environments in one account stay apart", () => {
  const key = Buffer.alloc(32, 1);
  const own = trailEventFacts({ EventName: "UpdateUserAttributes", EventTime: "2026-11-23T08:31:23Z", CloudTrailEvent: JSON.stringify({ userIdentity: { type: "Unknown" }, requestParameters: { userAttributes: "HIDDEN_DUE_TO_SECURITY_REASONS" }, resources: [{ type: "AWS::Cognito::UserPool", ARN: `arn:aws:cognito-idp:eu-west-1:123456789012:userpool/${pool}` }] }) }, key)!;
  assert.equal(own.userPoolId, pool);
  assert.deepEqual(own.attributes, []);
  const revoke = trailEventFacts({ EventName: "RevokeToken", EventTime: "2026-11-16T06:26:41Z", CloudTrailEvent: JSON.stringify({ userIdentity: { type: "Unknown" }, requestParameters: { token: "HIDDEN", clientId: "web1" } }) }, key)!;
  assert.equal(revoke.clientId, "web1");
  assert.ok(belongs(own, [pool], []));
  assert.ok(!belongs(own, ["eu-west-1_Prod1"], ["web1"]), "an event naming another pool is left out");
  assert.ok(belongs(revoke, [pool], ["web1"]));
  assert.ok(!belongs(revoke, ["eu-west-1_Prod1"], ["prodclient"]), "an event naming another environment's client is left out");
  assert.ok(belongs({}, [pool], ["web1"]), "an event naming neither is kept as unknown");
});
