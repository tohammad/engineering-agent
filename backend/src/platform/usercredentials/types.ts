/** The services a person saves their own keys for. Nothing is shared between people, so each person's cost and access stay their own. */
export const credentialServices = ["jira", "bitbucket", "jenkins", "claude", "cursor"] as const;
export type CredentialService = (typeof credentialServices)[number];

export interface CredentialField {
  name: string;
  label: string;
  /** A secret is sealed in the database and never sent back. The rest (an email, a user name) is kept in the clear so it can be shown. */
  secret: boolean;
}

/** What each service needs. For Claude either key is enough; every other service needs all of its fields. */
export const credentialFields: Record<CredentialService, { fields: CredentialField[]; oneOf?: boolean; label: string }> = {
  jira: { label: "Jira", fields: [{ name: "email", label: "Jira account email", secret: false }, { name: "token", label: "Jira API token", secret: true }] },
  bitbucket: { label: "Bitbucket", fields: [{ name: "username", label: "Bitbucket email or username", secret: false }, { name: "token", label: "Bitbucket API token", secret: true }] },
  jenkins: { label: "Jenkins", fields: [{ name: "user", label: "Jenkins user", secret: false }, { name: "token", label: "Jenkins API token", secret: true }] },
  claude: { label: "Claude", oneOf: true, fields: [{ name: "apiKey", label: "Anthropic API key", secret: true }, { name: "oauthToken", label: "Claude subscription token (claude setup-token)", secret: true }] },
  cursor: { label: "Cursor", fields: [{ name: "apiKey", label: "Cursor API key", secret: true }] },
};

export const isCredentialService = (value: unknown): value is CredentialService => typeof value === "string" && (credentialServices as readonly string[]).includes(value);

/** One saved credential. `sealed` is the JSON of the secret fields, encrypted for this person and service only. */
export interface StoredCredential {
  userId: string;
  service: CredentialService;
  /** The fields that are not secret. */
  meta: Record<string, string>;
  /** Which secret fields hold a value. The names are not secret, so listing never has to decrypt anything. */
  secretNames: string[];
  sealed: string;
  updatedAt: string;
  /** When it was last tried against the service, and whether the service accepted it. */
  lastCheckAt?: string;
  lastOk?: boolean;
}

/** What the browser is told: that a value is saved, never the value. */
export interface PublicCredential {
  service: CredentialService;
  label: string;
  /** The fields to ask for, so the page does not have to know them. */
  fields: CredentialField[];
  /** Whether one secret is enough (Claude) rather than every field. */
  oneOf: boolean;
  saved: boolean;
  meta: Record<string, string>;
  /** Which secret fields hold a value. */
  secretsSaved: Record<string, boolean>;
  updatedAt?: string;
  lastCheck?: { at: string; ok: boolean };
}
