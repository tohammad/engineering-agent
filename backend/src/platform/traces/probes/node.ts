import WebSocket from "ws";

import type { AttachOptions, ProbeEvent, ProbeSession, ResolvedProbe } from "./types.js";
import { emptyId } from "./types.js";

const binding = "__engineTrace";
const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const quote = (text: string) => JSON.stringify(text);

/**
 * The condition of a Node logpoint. A breakpoint with a condition that is never true does not stop the program, but the condition is run
 * every time the line is reached, so it can report the values through a function the engine added to the process (Runtime.addBinding).
 * A failing capture is reported as an error instead of being thrown, so it can never disturb the service.
 */
export function nodeCondition(probe: Pick<ResolvedProbe, "step" | "id" | "capture">): string {
  const id = probe.id ? `String((${probe.id}))` : `""`;
  return `(function(){try{${binding}(JSON.stringify({step:${quote(probe.step)},id:${id},data:(${probe.capture})}))}catch(error){${binding}(JSON.stringify({step:${quote(probe.step)},id:"",error:String(error&&error.message||error)}))}return false})()`;
}

/** Sets the probes in a Node process through its inspector (Chrome DevTools Protocol), on the port it was started with --inspect=<port>. */
export async function attachNode({ port, probes, onEvent, onClose }: AttachOptions): Promise<ProbeSession> {
  let targets: Array<{ webSocketDebuggerUrl?: string }>;
  try {
    targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2500) })).json()) as typeof targets;
  } catch {
    throw new Error(`Nothing answers on debug port ${port}. Start the service in debug mode.`);
  }
  const url = targets.find((target) => target.webSocketDebuggerUrl)?.webSocketDebuggerUrl;
  if (!url) throw new Error(`The debugger on port ${port} offered nothing to attach to.`);

  const socket = new WebSocket(url);
  await new Promise<void>((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", (error) => reject(new Error(`Could not attach to debug port ${port}: ${error.message}`)));
  });

  let nextId = 1;
  const pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }>();
  const call = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`The debugger did not answer ${method}.`)); }, 8000);
      pending.set(id, { resolve: (value) => { clearTimeout(timer); resolve(value); }, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });

  let closed = false;
  socket.on("message", (raw) => {
    let message: { id?: number; method?: string; result?: Record<string, unknown>; error?: { message: string }; params?: { name?: string; payload?: string } };
    try { message = JSON.parse(raw.toString()); } catch { return; }
    if (message.id !== undefined) {
      const waiting = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) waiting?.reject(new Error(message.error.message)); else waiting?.resolve(message.result ?? {});
    } else if (message.method === "Runtime.bindingCalled" && message.params?.name === binding && message.params.payload) {
      try {
        const body = JSON.parse(message.params.payload) as { step: string; id?: unknown; data?: unknown; error?: string };
        onEvent({ step: body.step, id: emptyId(body.id), ...(body.error ? { error: body.error } : { data: body.data }) } satisfies ProbeEvent);
      } catch { /* a payload that is not ours */ }
    }
  });
  socket.on("close", () => {
    for (const waiting of pending.values()) waiting.reject(new Error("The debugger connection closed."));
    pending.clear();
    if (!closed) { closed = true; onClose("The debugger connection closed (the service stopped or restarted)."); }
  });
  socket.on("error", () => { /* the close event follows */ });

  try {
    await call("Runtime.enable");
    await call("Runtime.addBinding", { name: binding });
    await call("Debugger.enable");
    for (const probe of probes) {
      await call("Debugger.setBreakpointByUrl", { urlRegex: `.*${escapeRegex(probe.file)}$`, lineNumber: probe.line - 1, condition: nodeCondition(probe) });
    }
  } catch (error) {
    closed = true;
    socket.close();
    throw error;
  }

  return {
    async close() {
      if (closed) return;
      closed = true;
      try { await call("Debugger.disable"); } catch { /* going away anyway */ }
      socket.close();
    },
  };
}
