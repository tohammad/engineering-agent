import type http from "node:http";

import { hederaReader } from "../../../connectors/ledger/hedera.js";
import { listReceipts } from "../../../features/receipts/index.js";
import { asReceiptFile } from "../../../pipeline/receipts/receipt.js";
import { verifyReceipt } from "../../../pipeline/receipts/verify.js";
import { visibleTo } from "../../../platform/auth/access.js";
import { isLedgerId, normalizeReceipts } from "../../../platform/receipts/settings.js";
import type { ServerContext } from "./context.js";

/** Delivery receipts for the console: the ones issued here, and checking any receipt against the public ledger. Nothing is published from here. */
export async function receiptRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL, readerFor = hederaReader): Promise<boolean> {
  const { config, send, readBody, principalOf } = ctx;
  const { enabled, network, topicId } = config.receipts;
  if (request.method === "GET" && url.pathname === "/api/receipts") {
    const me = principalOf(request);
    send(response, 200, { enabled, network, topicId, receipts: listReceipts(config.paths, (owner) => visibleTo(me, owner)) });
    return true;
  }
  if (request.method === "POST" && url.pathname === "/api/receipts/verify") {
    try {
      const body = await readBody(request);
      const file = asReceiptFile(body.file, "This file");
      const topic = String(body.topicId ?? "").trim();
      if (!isLedgerId(topic)) throw new Error("Give the issuer's topic, such as 0.0.12345. Ask them for it: the one written in the receipt proves nothing.");
      const checks = await verifyReceipt(file, { topicId: topic, reader: readerFor(normalizeReceipts({ network: body.network }, []).network) });
      send(response, 200, { verified: checks.every((check) => check.ok), checks });
    } catch (error) {
      send(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }
  return false;
}
