import fs from "node:fs";
import path from "node:path";

import type { ConversationRef } from "./client.js";

export interface StoredConversation extends ConversationRef {
  name: string;
  at: string;
}

/**
 * Where each person's one-to-one chat with the bot is. Teams only lets a bot message someone in a chat it has been in, so the
 * address is kept when a person first writes to it. Kept in a file beside the other state.
 */
export class ConversationStore {
  private data: Record<string, StoredConversation> = {};

  constructor(private readonly file: string) {
    try {
      this.data = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, StoredConversation>;
    } catch {
      this.data = {};
    }
  }

  get(personId: string): StoredConversation | undefined {
    return this.data[personId];
  }

  set(personId: string, ref: StoredConversation) {
    this.data[personId] = ref;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    } catch {
      // Kept in memory until the next write works.
    }
  }
}
