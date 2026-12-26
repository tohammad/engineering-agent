import type { Client, PrivateKey } from "@hiero-ledger/sdk";

import type { LedgerNetwork, ReceiptSettings } from "../../platform/receipts/settings.js";
import { LedgerReader, LedgerWriter } from "./types.js";

const timeoutMs = 30_000;

/** Reads topics from Hedera's public mirror node over plain HTTP. */
export function hederaReader(network: LedgerNetwork, request: typeof fetch = fetch): LedgerReader {
  const get = async (path: string) => {
    const response = await request(`https://${network === "mainnet" ? "mainnet-public" : network}.mirrornode.hedera.com/api/v1${path}`, { signal: AbortSignal.timeout(timeoutMs) });
    if (response.status === 404) return undefined;
    if (!response.ok) throw new Error(`The Hedera mirror node answered ${response.status} for ${path}.`);
    return (await response.json()) as Record<string, any>;
  };
  return {
    async message(topicId, sequenceNumber) {
      const found = await get(`/topics/${topicId}/messages/${sequenceNumber}`);
      if (!found) return undefined;
      return { text: Buffer.from(String(found.message), "base64").toString("utf8"), publishedAt: new Date(Number(found.consensus_timestamp) * 1000).toISOString() };
    },
    async restricted(topicId) {
      return Boolean((await get(`/topics/${topicId}`))?.submit_key);
    },
  };
}

export function hederaWriter(settings: ReceiptSettings, env: NodeJS.ProcessEnv = process.env): LedgerWriter {
  return {
    publish: (text) =>
      withClient(settings, env, async (sdk, client) => {
        const sent = await new sdk.TopicMessageSubmitTransaction().setTopicId(settings.topicId).setMessage(text).execute(client);
        const receipt = await sent.getReceipt(client);
        return { sequenceNumber: Number(receipt.topicSequenceNumber), transactionId: sent.transactionId.toString() };
      }),
  };
}

/** Creates a topic only this account can publish to. It has no admin key, so that rule can never be changed. */
export function createHederaTopic(settings: ReceiptSettings, env: NodeJS.ProcessEnv = process.env): Promise<string> {
  return withClient(settings, env, async (sdk, client, key) => {
    const sent = await new sdk.TopicCreateTransaction().setTopicMemo("Delivery receipts").setSubmitKey(key.publicKey).execute(client);
    return (await sent.getReceipt(client)).topicId!.toString();
  });
}

/** The portal shows an ECDSA key as hex and as DER. The SDK's DER reader takes the hex one for another kind of key without an error. */
export function parseKey(sdk: Pick<typeof import("@hiero-ledger/sdk"), "PrivateKey">, secret: string, name: string): PrivateKey {
  try {
    return /^(0x)?[0-9a-f]{64}$/i.test(secret) ? sdk.PrivateKey.fromStringECDSA(secret) : sdk.PrivateKey.fromStringDer(secret);
  } catch {
    // The SDK's own message is not passed on, because it can repeat the key.
    throw new Error(`${name} is not a private key. Copy the hex or the DER encoded private key of an ECDSA account from the Hedera portal.`);
  }
}

/** Loads the SDK only when something is published, so an installation without receipts never needs it. */
async function withClient<T>(settings: ReceiptSettings, env: NodeJS.ProcessEnv, work: (sdk: typeof import("@hiero-ledger/sdk"), client: Client, key: PrivateKey) => Promise<T>): Promise<T> {
  const secret = env[settings.operatorKeyEnv]?.trim();
  if (!settings.operatorId || !secret) throw new Error(`Hedera needs receipts.operator_id in agent.yaml and ${settings.operatorKeyEnv} in backend/.env.`);
  const sdk = await import("@hiero-ledger/sdk").catch(() => {
    throw new Error("Receipts need the Hedera SDK. Run npm install @hiero-ledger/sdk in backend/.");
  });
  const key = parseKey(sdk, secret, settings.operatorKeyEnv);
  const client = sdk.Client.forName(settings.network).setOperator(settings.operatorId, key).setRequestTimeout(timeoutMs);
  try {
    return await work(sdk, client, key);
  } finally {
    client.close();
  }
}
