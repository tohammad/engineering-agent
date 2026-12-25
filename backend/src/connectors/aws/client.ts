import { AwsEnvironmentSettings } from "../../types.js";

/**
 * Every AWS operation the inspector may call. All are reads. A call to anything else is refused before it leaves the
 * machine, whatever the key itself would allow, and a test checks that each name here is a read.
 */
export const allowedOperations = {
  "cognito-idp": ["DescribeUserPool", "ListUserPoolClients", "DescribeUserPoolClient"],
  cloudtrail: ["LookupEvents"],
} as const;

export type AwsService = keyof typeof allowedOperations;

const readVerbs = /^(Describe|List|Lookup|Get)[A-Z]/;

export function isAllowedOperation(service: string, operation: string) {
  const list = (allowedOperations as Record<string, readonly string[]>)[service];
  return Boolean(list?.includes(operation)) && readVerbs.test(operation);
}

/** A read-only AWS caller: sends only allowlisted operations. Tests pass a fake. */
export interface ReadOnlyAws {
  send(service: AwsService, operation: string, input: Record<string, unknown>): Promise<Record<string, unknown>>;
}

export class RefusedOperationError extends Error {}

/** Wraps a caller so that a non-allowlisted operation is refused, and each call is reported (without its result). */
export function guarded(inner: ReadOnlyAws, audit: (line: string) => void = () => undefined): ReadOnlyAws {
  return {
    async send(service, operation, input) {
      if (!isAllowedOperation(service, operation)) throw new RefusedOperationError(`The AWS inspector is read-only and does not call ${service}:${operation}.`);
      audit(`AWS ${service}:${operation}`);
      return inner.send(service, operation, input);
    },
  };
}

/** The keys for one environment, from the variables aws.yaml names. Never logged or returned. */
export function credentialsFor(settings: AwsEnvironmentSettings, env: NodeJS.ProcessEnv) {
  const accessKeyId = env[settings.accessKeyEnv]?.trim();
  const secretAccessKey = env[settings.secretKeyEnv]?.trim();
  if (!accessKeyId || !secretAccessKey) {
    throw new Error(`${settings.label} AWS keys are not set. Put this environment's read-only key in ${settings.accessKeyEnv} and ${settings.secretKeyEnv} in backend/.env.`);
  }
  const sessionToken = settings.sessionTokenEnv ? env[settings.sessionTokenEnv]?.trim() || undefined : undefined;
  return { accessKeyId, secretAccessKey, ...(sessionToken ? { sessionToken } : {}) };
}

export function credentialHint(settings: AwsEnvironmentSettings) {
  return `${settings.label} uses ${settings.accessKeyEnv} and ${settings.secretKeyEnv}${settings.sessionTokenEnv ? ` (and ${settings.sessionTokenEnv})` : ""} in ${settings.region}.`;
}

type SdkClient = { send(command: unknown): Promise<unknown>; destroy?(): void };
type CommandClass = new (input: Record<string, unknown>) => unknown;

/** The real caller, loading each AWS SDK client only when it is first used. */
export function awsSdkCaller(settings: AwsEnvironmentSettings, env: NodeJS.ProcessEnv = process.env): ReadOnlyAws & { close(): void } {
  const credentials = credentialsFor(settings, env);
  const clients = new Map<AwsService, { client: SdkClient; sdk: Record<string, unknown> }>();

  async function load(service: AwsService) {
    const known = clients.get(service);
    if (known) return known;
    let sdk: Record<string, unknown>;
    let clientName: string;
    try {
      if (service === "cognito-idp") {
        sdk = (await import("@aws-sdk/client-cognito-identity-provider")) as unknown as Record<string, unknown>;
        clientName = "CognitoIdentityProviderClient";
      } else {
        sdk = (await import("@aws-sdk/client-cloudtrail")) as unknown as Record<string, unknown>;
        clientName = "CloudTrailClient";
      }
    } catch {
      throw new Error(`The AWS inspector needs the optional package for ${service}. Run npm install in backend.`);
    }
    const Client = sdk[clientName] as new (config: unknown) => SdkClient;
    const loaded = { client: new Client({ region: settings.region, credentials, maxAttempts: 4 }), sdk };
    clients.set(service, loaded);
    return loaded;
  }

  return {
    async send(service, operation, input) {
      const { client, sdk } = await load(service);
      const Command = sdk[`${operation}Command`] as CommandClass | undefined;
      if (!Command) throw new Error(`The AWS SDK has no ${operation} for ${service}.`);
      return (await client.send(new Command(input))) as Record<string, unknown>;
    },
    close() {
      for (const { client } of clients.values()) client.destroy?.();
    },
  };
}
