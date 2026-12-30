import type http from "node:http";

import { publicSequence, type SequenceAction } from "../../../features/sequences/index.js";
import { assertVisible, visibleTo } from "../../../platform/auth/access.js";
import { parseRunAt } from "../../../platform/scheduler/schedules.js";
import type { ServerContext } from "./context.js";

/** Stories built one after another: start a sequence, see where each story stands, pause, resume, stop it, or go on without a story. */
export async function sequenceRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  const match = /^\/api\/sequences(?:\/([a-z0-9-]+)\/(pause|resume|stop|skip))?$/.exec(url.pathname);
  if (!match) return false;
  const { send, readBody, principalOf, sequences, checkRun } = ctx;
  const me = principalOf(request);
  const [, id, action] = match;
  if (request.method === "GET" && !id) {
    send(response, 200, { sequences: sequences.list().filter((item) => visibleTo(me, item.owner)).slice(0, 30).map((item) => publicSequence(sequences, item)) });
    return true;
  }
  if (request.method !== "POST") return false;
  const body = await readBody(request);
  if (id) {
    assertVisible(me, sequences.get(id)?.owner, "sequence");
    send(response, 200, publicSequence(sequences, sequences.act(id, action as SequenceAction, String(body.key ?? ""))));
    return true;
  }
  const { at, stack, ...asked } = body;
  // Each story has its own branch and pull request, which is what the next one is built on.
  const run = { ...asked, order: "sequence", pr: "separate", branch: "" };
  // Checked now, so a mistake shows when it is asked for and not in the middle of the night.
  const options = checkRun(run);
  if (options.writeStory || options.fromStory || options.planOnly || options.only === "deploy") throw new Error("A sequence builds stories that are already in the tracker.");
  const sequence = sequences.add({ owner: me.id, ...(at ? { startAt: parseRunAt(at) } : {}), keys: options.storyKeys, stack: stack !== false, body: run });
  send(response, 201, publicSequence(sequences, sequence));
  return true;
}
