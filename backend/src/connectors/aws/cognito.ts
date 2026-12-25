import { ReadOnlyAws } from "./client.js";

export interface CognitoClientFacts {
  id: string;
  name: string;
  /** Whether the client has a secret. The secret itself is never read into these facts. */
  hasSecret: boolean;
  explicitAuthFlows: string[];
  allowedOAuthFlows: string[];
  allowedOAuthScopes: string[];
  oauthEnabled: boolean;
  supportedIdentityProviders: string[];
  /** Undefined when Cognito returns none: the client then has its default permissions. */
  readAttributes?: string[];
  writeAttributes?: string[];
  tokenValidity: { access?: string; id?: string; refresh?: string };
  enableTokenRevocation?: boolean;
  preventUserExistenceErrors?: string;
}

export interface CognitoAttributeFacts {
  name: string;
  mutable: boolean;
  required: boolean;
  developerOnly: boolean;
}

export interface CognitoPoolFacts {
  id: string;
  name: string;
  usernameAttributes: string[];
  aliasAttributes: string[];
  autoVerifiedAttributes: string[];
  /** Whether a changed email or phone stays unverified until the user confirms it. */
  keepOriginalOnUpdate: string[];
  mfa?: string;
  deletionProtection?: string;
  /** Trigger name and Lambda function name. Account ids are left out. */
  lambdaTriggers: Array<{ trigger: string; functionName: string }>;
  attributes: CognitoAttributeFacts[];
  clients: CognitoClientFacts[];
  findings: string[];
}

const strings = (value: unknown) => (Array.isArray(value) ? value.map(String) : []);
const record = (value: unknown) => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

/** Describes one user pool and every app client in it. Only allowlisted reads; at most 60 clients. */
export async function inspectCognitoPool(aws: ReadOnlyAws, userPoolId: string): Promise<CognitoPoolFacts> {
  const pool = record((await aws.send("cognito-idp", "DescribeUserPool", { UserPoolId: userPoolId })).UserPool);
  const clientIds: string[] = [];
  let next: string | undefined;
  do {
    const page = await aws.send("cognito-idp", "ListUserPoolClients", { UserPoolId: userPoolId, MaxResults: 60, ...(next ? { NextToken: next } : {}) });
    for (const item of (page.UserPoolClients as unknown[]) ?? []) {
      const id = record(item).ClientId;
      if (id) clientIds.push(String(id));
    }
    next = page.NextToken ? String(page.NextToken) : undefined;
  } while (next && clientIds.length < 60);

  const clients: CognitoClientFacts[] = [];
  for (const clientId of clientIds) {
    const raw = record((await aws.send("cognito-idp", "DescribeUserPoolClient", { UserPoolId: userPoolId, ClientId: clientId })).UserPoolClient);
    clients.push(clientFacts(raw));
  }
  return poolFacts(pool, clients, userPoolId);
}

/** Copies the fields that matter by name, so the client secret (and anything new AWS adds) never reaches the facts. */
export function clientFacts(raw: Record<string, unknown>): CognitoClientFacts {
  const units = record(raw.TokenValidityUnits);
  const validity = (value: unknown, unit: unknown, fallback: string) => (value === undefined || value === null ? undefined : `${value} ${String(unit ?? fallback)}`);
  return {
    id: String(raw.ClientId ?? ""),
    name: String(raw.ClientName ?? ""),
    hasSecret: Boolean(raw.ClientSecret),
    explicitAuthFlows: strings(raw.ExplicitAuthFlows),
    allowedOAuthFlows: strings(raw.AllowedOAuthFlows),
    allowedOAuthScopes: strings(raw.AllowedOAuthScopes),
    oauthEnabled: Boolean(raw.AllowedOAuthFlowsUserPoolClient),
    supportedIdentityProviders: strings(raw.SupportedIdentityProviders),
    ...(Array.isArray(raw.ReadAttributes) ? { readAttributes: strings(raw.ReadAttributes) } : {}),
    ...(Array.isArray(raw.WriteAttributes) ? { writeAttributes: strings(raw.WriteAttributes) } : {}),
    tokenValidity: {
      access: validity(raw.AccessTokenValidity, units.AccessToken, "hours"),
      id: validity(raw.IdTokenValidity, units.IdToken, "hours"),
      refresh: validity(raw.RefreshTokenValidity, units.RefreshToken, "days"),
    },
    ...(typeof raw.EnableTokenRevocation === "boolean" ? { enableTokenRevocation: raw.EnableTokenRevocation } : {}),
    ...(raw.PreventUserExistenceErrors ? { preventUserExistenceErrors: String(raw.PreventUserExistenceErrors) } : {}),
  };
}

export function poolFacts(pool: Record<string, unknown>, clients: CognitoClientFacts[], userPoolId: string): CognitoPoolFacts {
  const attributes: CognitoAttributeFacts[] = ((pool.SchemaAttributes as unknown[]) ?? []).map((item) => {
    const attribute = record(item);
    const name = String(attribute.Name ?? "");
    const custom = !standardAttributes.has(name);
    return {
      name: custom && !name.startsWith("custom:") && !name.startsWith("dev:") ? `custom:${name}` : name,
      mutable: Boolean(attribute.Mutable),
      required: Boolean(attribute.Required),
      developerOnly: Boolean(attribute.DeveloperOnlyAttribute),
    };
  });
  const lambdaTriggers = Object.entries(record(pool.LambdaConfig))
    .filter(([, value]) => typeof value === "string" && value.startsWith("arn:"))
    .map(([trigger, value]) => ({ trigger, functionName: String(value).split(":").at(-1) ?? "" }));
  const facts: CognitoPoolFacts = {
    id: String(pool.Id ?? userPoolId),
    name: String(pool.Name ?? ""),
    usernameAttributes: strings(pool.UsernameAttributes),
    aliasAttributes: strings(pool.AliasAttributes),
    autoVerifiedAttributes: strings(pool.AutoVerifiedAttributes),
    keepOriginalOnUpdate: strings(record(pool.UserAttributeUpdateSettings).AttributesRequireVerificationBeforeUpdate),
    ...(pool.MfaConfiguration ? { mfa: String(pool.MfaConfiguration) } : {}),
    ...(pool.DeletionProtection ? { deletionProtection: String(pool.DeletionProtection) } : {}),
    lambdaTriggers,
    attributes,
    clients,
    findings: [],
  };
  facts.findings = cognitoFindings(facts);
  return facts;
}

/** Standard OIDC attributes Cognito defines; anything else in a schema is a custom attribute. */
const standardAttributes = new Set([
  "sub", "name", "given_name", "family_name", "middle_name", "nickname", "preferred_username", "profile", "picture", "website", "email", "email_verified",
  "gender", "birthdate", "zoneinfo", "locale", "phone_number", "phone_number_verified", "address", "updated_at", "identities",
]);

/** Attributes a user must not change for themselves, because identity or authorization may depend on them. */
const identityAttributes = new Set(["email", "phone_number", "preferred_username", "email_verified", "phone_number_verified"]);

const apiFlows = new Set(["ALLOW_CUSTOM_AUTH", "ALLOW_USER_SRP_AUTH", "ALLOW_USER_PASSWORD_AUTH", "ALLOW_USER_AUTH", "CUSTOM_AUTH_FLOW_ONLY", "USER_PASSWORD_AUTH"]);

/** Plain checks a person can verify, about who can change identity attributes and how long tokens live. */
export function cognitoFindings(pool: CognitoPoolFacts): string[] {
  const findings: string[] = [];
  const mutableCustom = pool.attributes.filter((item) => item.name.startsWith("custom:") && item.mutable && !item.developerOnly).map((item) => item.name);
  if (mutableCustom.length) findings.push(`Custom attributes that can be changed after sign-up: ${mutableCustom.join(", ")}. Safe only if no app client may write them.`);
  if (pool.autoVerifiedAttributes.includes("email") && !pool.keepOriginalOnUpdate.includes("email")) {
    findings.push("A changed email is not held back until it is verified (AttributesRequireVerificationBeforeUpdate does not include email), so the new, unverified email takes effect at once.");
  }
  for (const client of pool.clients) {
    const who = `App client "${client.name || client.id}"`;
    if (client.writeAttributes === undefined) {
      findings.push(`${who} returns no WriteAttributes: it has Cognito's default write access, which covers the standard attributes, including email.`);
    } else {
      const risky = client.writeAttributes.filter((name) => identityAttributes.has(name) || name.startsWith("custom:"));
      if (risky.length) findings.push(`${who} lets users write ${risky.join(", ")} with their own token.`);
    }
    if (client.allowedOAuthScopes.includes("aws.cognito.signin.user.admin")) findings.push(`${who} allows the OAuth scope aws.cognito.signin.user.admin.`);
    const flows = client.explicitAuthFlows.filter((flow) => apiFlows.has(flow));
    if (flows.length) {
      findings.push(`${who} allows API sign-in (${flows.join(", ")}). Access tokens from these flows always carry aws.cognito.signin.user.admin, whatever the OAuth scopes say, so attribute write permissions are what limit self-service changes.`);
    }
    if (client.enableTokenRevocation === false) findings.push(`${who} has token revocation off, so its refresh tokens cannot be revoked one by one.`);
  }
  return findings;
}
