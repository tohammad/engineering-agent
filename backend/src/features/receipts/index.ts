import fs from "node:fs";
import path from "node:path";

import { fingerprint, readReceiptFile, ReceiptFile } from "../../pipeline/receipts/receipt.js";
import { loadState } from "../../pipeline/core/state.js";
import type { AgentPaths } from "../../platform/config/paths.js";

export interface ListedReceipt {
  key: string;
  name: string;
  fingerprint: string;
  file: ReceiptFile;
}

/** The receipts this installation has issued, newest first, that `canSee` allows for the owner of their run. */
export function listReceipts(paths: AgentPaths, canSee: (owner?: string) => boolean): ListedReceipt[] {
  const root = paths.outputs.releases;
  if (!fs.existsSync(root)) return [];
  const found: ListedReceipt[] = [];
  for (const relative of fs.readdirSync(root, { recursive: true, encoding: "utf8" })) {
    const name = path.basename(relative);
    if (!/^RECEIPT_.+\.json$/.test(name)) continue;
    const key = path.dirname(relative);
    if (!canSee(loadState(paths.stateDir, key)?.launch?.startedBy)) continue;
    try {
      const file = readReceiptFile(path.join(root, relative));
      found.push({ key, name, fingerprint: fingerprint(file.receipt), file });
    } catch {
      // A file that is not a receipt does not hide the others.
    }
  }
  return found.sort((a, b) => b.file.receipt.createdAt.localeCompare(a.file.receipt.createdAt));
}
