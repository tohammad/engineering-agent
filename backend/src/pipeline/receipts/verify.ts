import path from "node:path";

import type { LedgerReader } from "../../connectors/ledger/types.js";
import { fileSha256, fingerprint, ReceiptFile } from "./receipt.js";

export interface ReceiptCheck {
  ok: boolean;
  text: string;
}

/**
 * Checks a receipt against the public ledger. `topicId` is the topic the issuer told you is theirs. It is never taken from
 * the file: someone who altered a receipt could publish the altered one to a topic of their own.
 */
export async function verifyReceipt(file: ReceiptFile, options: { topicId: string; reader: LedgerReader; documents?: string[] }): Promise<ReceiptCheck[]> {
  const { topicId, reader } = options;
  const checks: ReceiptCheck[] = [];
  const add = (ok: boolean, text: string) => checks.push({ ok, text });

  if (!file.published) add(false, "The receipt was never published.");
  // The number goes into the reader's address, where text such as "../../0.0.666/messages/1" would lead to another topic.
  else if (!Number.isSafeInteger(file.published.sequenceNumber) || file.published.sequenceNumber < 1) add(false, "The receipt's message number is not a number.");
  else {
    const number = file.published.sequenceNumber;
    const message = await reader.message(topicId, number);
    if (!message) add(false, `Topic ${topicId} has no message ${number}.`);
    else if (message.text !== fingerprint(file.receipt)) add(false, `The receipt does not match message ${number} on topic ${topicId}. It was changed, or it was published somewhere else.`);
    else add(true, `The receipt is unchanged since ${message.publishedAt} (topic ${topicId}, message ${number}).`);
    const restricted = await reader.restricted(topicId);
    add(restricted, restricted ? "Only the holder of the topic's key can publish to it." : "Anyone can publish to this topic, so the message does not show who issued the receipt.");
  }

  for (const document of options.documents ?? []) {
    const name = path.basename(document);
    const same = file.receipt.documents.some((item) => item.sha256 === fileSha256(document));
    add(same, same ? `${name} is a document named in the receipt, unchanged.` : `${name} does not match any document in the receipt.`);
  }
  return checks;
}
