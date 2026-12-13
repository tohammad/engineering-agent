import fs from "node:fs";
import path from "node:path";

/** One thing the person said about a run, and the agent's reply. */
export interface RunChatMessage {
  id: string;
  at: string;
  finishedAt?: string;
  /** Who asked, as signed in. */
  by: string;
  text: string;
  files: Array<{ name: string; type: string; size: number }>;
  status: "running" | "done" | "failed";
  /** The agent's reply, in Markdown. */
  answer?: string;
  error?: string;
  /** What was done with it: kept as guidance for the next stages, or sent back to the plan or the development. */
  applied?: Array<{ at: string; by: string; kind: ApplyKind }>;
}

export type ApplyKind = "guidance" | "plan" | "development";

export interface RunChat {
  messages: RunChatMessage[];
}

/** Chats saved one file per run, so they survive a restart and stay with the run. */
export interface RunChatStore {
  get(runId: string): RunChat;
  save(runId: string, chat: RunChat): void;
  /** Marks questions that were being answered when the server stopped as failed. */
  failInterrupted(): void;
}

const safe = (runId: string) => runId.replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 120) || "run";

export function fileRunChatStore(stateDir: string): RunChatStore {
  const dir = path.join(stateDir, "run-chats");
  const file = (runId: string) => path.join(dir, `${safe(runId)}.json`);
  const read = (name: string): RunChat | undefined => {
    try {
      return JSON.parse(fs.readFileSync(name, "utf8")) as RunChat;
    } catch {
      return undefined;
    }
  };
  return {
    get: (runId) => read(file(runId)) ?? { messages: [] },
    save(runId, chat) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file(runId), JSON.stringify(chat, null, 2), { mode: 0o600 });
    },
    failInterrupted() {
      if (!fs.existsSync(dir)) return;
      for (const name of fs.readdirSync(dir).filter((item) => item.endsWith(".json"))) {
        const chat = read(path.join(dir, name));
        const waiting = chat?.messages.filter((item) => item.status === "running") ?? [];
        if (!chat || waiting.length === 0) continue;
        for (const item of waiting) Object.assign(item, { status: "failed", error: "The server stopped while this was being answered.", finishedAt: new Date().toISOString() });
        fs.writeFileSync(path.join(dir, name), JSON.stringify(chat, null, 2), { mode: 0o600 });
      }
    },
  };
}

export function memoryRunChatStore(): RunChatStore {
  const chats = new Map<string, RunChat>();
  return { get: (runId) => structuredClone(chats.get(runId) ?? { messages: [] }), save: (runId, chat) => void chats.set(runId, structuredClone(chat)), failInterrupted: () => {} };
}
