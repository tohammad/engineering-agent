/** Where a published message is on the ledger. */
export interface LedgerPosition {
  sequenceNumber: number;
  transactionId: string;
}

export interface LedgerMessage {
  text: string;
  /** When the network agreed on the message, as an ISO date. */
  publishedAt: string;
}

/** Writes messages to a public ledger. Add a ledger by implementing this and LedgerReader. */
export interface LedgerWriter {
  publish(text: string): Promise<LedgerPosition>;
}

/** Reads the ledger. Needs no account and no key, so anyone can verify a receipt. */
export interface LedgerReader {
  /** Undefined when the topic has no message with that number. */
  message(topicId: string, sequenceNumber: number): Promise<LedgerMessage | undefined>;
  /** True when only the holder of the topic's submit key can publish to it. */
  restricted(topicId: string): Promise<boolean>;
}
