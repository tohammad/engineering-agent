export const ledgerNetworks = ["testnet", "mainnet"] as const;

export type LedgerNetwork = (typeof ledgerNetworks)[number];

export interface ReceiptSettings {
  /** Off unless agent.yaml says true: no receipt is made and nothing is sent. */
  enabled: boolean;
  /** Application ids that get receipts. Empty means every application. */
  applications: string[];
  network: LedgerNetwork;
  /** The Hedera topic the fingerprints are published to, such as 0.0.12345. */
  topicId: string;
  /** The Hedera account that pays for the messages. */
  operatorId: string;
  /** Name of the variable with that account's private key. The key itself is never in the configuration. */
  operatorKeyEnv: string;
}

const entityId = /^\d+\.\d+\.\d+$/;

/** True for a Hedera topic or account, such as 0.0.12345. */
export const isLedgerId = (text: string) => entityId.test(text);

/** Reads `receipts:` in agent.yaml. A mistake is an error only when receipts are on. */
export function normalizeReceipts(raw: Record<string, unknown> | undefined, applicationIds: string[]): ReceiptSettings {
  const text = (name: string) => String(raw?.[name] ?? "").trim();
  const settings: ReceiptSettings = {
    enabled: text("enabled").toLowerCase() === "true",
    applications: Array.isArray(raw?.applications) ? raw.applications.map(String) : [],
    network: (text("network") || "testnet") as LedgerNetwork,
    topicId: text("topic_id"),
    operatorId: text("operator_id"),
    operatorKeyEnv: text("operator_key_env") || "HEDERA_OPERATOR_KEY",
  };
  if (!ledgerNetworks.includes(settings.network)) throw new Error(`agent.yaml receipts.network is "${settings.network}". Use ${ledgerNetworks.join(" or ")}.`);
  if (!settings.enabled) return settings;
  if (!entityId.test(settings.topicId)) throw new Error("agent.yaml receipts.topic_id must be a Hedera topic such as 0.0.12345. Create one with: npm run receipt -- create-topic");
  if (!entityId.test(settings.operatorId)) throw new Error("agent.yaml receipts.operator_id must be a Hedera account such as 0.0.12345.");
  const unknown = settings.applications.find((id) => !applicationIds.includes(id));
  if (unknown) throw new Error(`agent.yaml receipts.applications names "${unknown}", which is not an application.`);
  return settings;
}
