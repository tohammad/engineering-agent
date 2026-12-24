import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { startWhatsapp } from "../src/interfaces/server/whatsapp-api.js";

test("the webhook answers Meta's handshake, refuses a bad signature, accepts a good one at once, and ignores strangers", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-"));
  const settings = { enabled: true, accessToken: "t", phoneNumberId: "1", verifyToken: "vt", appSecret: "secret", people: [{ phone: "923001111111", name: "Ana", role: "approver" }], events: [], approveGates: [], consoleUrl: "", template: null, digestAt: null, voiceNotes: null };
  const send = (response: http.ServerResponse, status: number, payload: unknown) => { response.writeHead(status, { "Content-Type": "application/json" }); response.end(JSON.stringify(payload)); };
  const readRaw = (request: http.IncomingMessage) => new Promise<Buffer>((resolve) => { const chunks: Buffer[] = []; request.on("data", (c) => chunks.push(c)); request.on("end", () => resolve(Buffer.concat(chunks))); });
  const handler = startWhatsapp({ config: { whatsapp: settings, paths: { stateDir }, usage: { timeZone: "UTC" } } as never, keyPattern: /[A-Z]{2,}-\d+/, runs: () => [], startStories: async () => [], resume: async () => [], pause: () => false, startReview: () => ({ id: "x" }), reviewResult: () => undefined, usageReport: async () => ({ alerts: [] }) as never, readRaw, send })!;
  assert.ok(handler);
  const server = http.createServer(async (request, response) => { const url = new URL(request.url ?? "/", "http://x"); if (!(await handler(request, response, url))) send(response, 404, {}); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    assert.equal(await (await fetch(`${base}/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=vt&hub.challenge=777`)).text(), "777");
    assert.equal((await fetch(`${base}/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=777`)).status, 403);
    // A stranger's message: signed correctly, so it is accepted at once, and then ignored (no reply is sent, and only the audit records it).
    const body = JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ id: "w1", from: "923009999999", type: "text", text: { body: "status" } }] } }] }] });
    const sign = (text: string, key: string) => `sha256=${crypto.createHmac("sha256", key).update(text).digest("hex")}`;
    assert.equal((await fetch(`${base}/webhooks/whatsapp`, { method: "POST", body, headers: { "x-hub-signature-256": sign(body, "wrong") } })).status, 401);
    assert.equal((await fetch(`${base}/webhooks/whatsapp`, { method: "POST", body })).status, 401, "no signature at all");
    assert.equal((await fetch(`${base}/webhooks/whatsapp`, { method: "POST", body, headers: { "x-hub-signature-256": sign(body, "secret") } })).status, 200);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const audit = fs.readFileSync(path.join(stateDir, "whatsapp-audit.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(audit.map((entry) => [entry.action, entry.phone]), [["ignored", "…9999"]]);
  } finally {
    server.close();
  }
});

test("WhatsApp stays off when it is not configured", () => {
  const off = startWhatsapp({ config: { whatsapp: { enabled: false } } as never } as never);
  assert.equal(off, undefined);
});
