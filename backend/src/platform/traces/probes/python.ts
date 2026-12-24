import net from "node:net";

import type { AttachOptions, ProbeSession } from "./types.js";
import { emptyId } from "./types.js";

const marker = "@@trace ";
const quote = (text: string) => `'${text.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

/**
 * The message of a Python logpoint. debugpy prints it when the line is reached, with each {expression} replaced by its value, and never stops
 * the program. A failing expression is shown in the message as an error text instead, so it cannot disturb the service.
 */
export function pythonLogMessage(probe: { step: string; id?: string; capture: string }): string {
  const id = probe.id ? `str(${probe.id})` : `''`;
  return `${marker}{__import__('json').dumps(dict(step=${quote(probe.step)}, id=${id}, data=${probe.capture}), default=str)}`;
}

/** Sets the probes in a Python process through debugpy (the Debug Adapter Protocol), on the port it listens on. */
export async function attachPython({ port, probes, onEvent, onClose }: AttachOptions): Promise<ProbeSession> {
  const socket = await new Promise<net.Socket>((resolve, reject) => {
    const connection = net.connect({ host: "127.0.0.1", port });
    const timer = setTimeout(() => { connection.destroy(); reject(new Error(`Nothing answers on debug port ${port}. Start the service with debugpy listening.`)); }, 2500);
    connection.once("connect", () => { clearTimeout(timer); resolve(connection); });
    connection.once("error", () => { clearTimeout(timer); reject(new Error(`Nothing answers on debug port ${port}. Start the service with debugpy listening.`)); });
  });

  let sequence = 1;
  let buffer = Buffer.alloc(0);
  let closed = false;
  const pending = new Map<number, { resolve: (body: Record<string, unknown>) => void; reject: (error: Error) => void }>();
  const waiters = new Map<string, Array<() => void>>();
  const seen = new Set<string>();

  const send = (command: string, args: Record<string, unknown> = {}) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const seq = sequence++;
      const payload = JSON.stringify({ seq, type: "request", command, arguments: args });
      const timer = setTimeout(() => { pending.delete(seq); reject(new Error(`debugpy did not answer ${command}.`)); }, 8000);
      pending.set(seq, { resolve: (body) => { clearTimeout(timer); resolve(body); }, reject: (error) => { clearTimeout(timer); reject(error); } });
      socket.write(`Content-Length: ${Buffer.byteLength(payload)}\r\n\r\n${payload}`);
    });
  const event = (name: string) => new Promise<void>((resolve) => {
    if (seen.has(name)) return resolve();
    waiters.set(name, [...(waiters.get(name) ?? []), resolve]);
  });

  const handle = (message: { type: string; request_seq?: number; success?: boolean; message?: string; body?: Record<string, unknown>; event?: string }) => {
    if (message.type === "response" && message.request_seq !== undefined) {
      const waiting = pending.get(message.request_seq);
      pending.delete(message.request_seq);
      if (message.success === false) waiting?.reject(new Error(message.message ?? "debugpy refused the request.")); else waiting?.resolve(message.body ?? {});
    } else if (message.type === "event" && message.event) {
      seen.add(message.event);
      for (const resolve of waiters.get(message.event) ?? []) resolve();
      if (message.event === "output") {
        const text = String(message.body?.output ?? "");
        const at = text.indexOf(marker);
        if (at < 0) return;
        try {
          const body = JSON.parse(text.slice(at + marker.length)) as { step: string; id?: unknown; data?: unknown };
          onEvent({ step: body.step, id: emptyId(body.id), data: body.data });
        } catch {
          // The message could not be built: debugpy printed its error instead. Say which step, so the console can show it.
          const step = probes.find((probe) => text.includes(probe.step))?.step;
          if (step) onEvent({ step, id: "", error: text.slice(at + marker.length, at + marker.length + 300).trim() });
        }
      }
    }
  };

  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) return;
      const length = Number(/Content-Length: (\d+)/i.exec(buffer.subarray(0, headerEnd).toString())?.[1]);
      if (!Number.isFinite(length) || buffer.length < headerEnd + 4 + length) return;
      const body = buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString();
      buffer = buffer.subarray(headerEnd + 4 + length);
      try { handle(JSON.parse(body)); } catch { /* not a message we understand */ }
    }
  });
  socket.on("close", () => {
    for (const waiting of pending.values()) waiting.reject(new Error("The debugger connection closed."));
    pending.clear();
    if (!closed) { closed = true; onClose("The debugger connection closed (the service stopped or restarted)."); }
  });
  socket.on("error", () => { /* the close event follows */ });

  const byFile = new Map<string, typeof probes>();
  for (const probe of probes) byFile.set(probe.file, [...(byFile.get(probe.file) ?? []), probe]);

  try {
    await send("initialize", { clientID: "engineering-agent", adapterID: "debugpy", linesStartAt1: true, columnsStartAt1: true, pathFormat: "path" });
    const attached = send("attach", { justMyCode: false, subProcess: false });
    attached.catch(() => undefined);
    await Promise.race([event("initialized"), attached]);
    for (const [file, inFile] of byFile) {
      await send("setBreakpoints", { source: { path: file }, breakpoints: inFile.map((probe) => ({ line: probe.line, logMessage: pythonLogMessage(probe) })) });
    }
    await send("configurationDone");
    await attached;
  } catch (error) {
    closed = true;
    socket.destroy();
    throw error;
  }

  return {
    async close() {
      if (closed) return;
      closed = true;
      try {
        for (const file of byFile.keys()) await send("setBreakpoints", { source: { path: file }, breakpoints: [] });
        await send("disconnect", { terminateDebuggee: false });
      } catch { /* going away anyway */ }
      socket.destroy();
    },
  };
}
