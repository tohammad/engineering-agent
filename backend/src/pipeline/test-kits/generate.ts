import yaml from "yaml";
import type { Application, Story } from "../../types.js";
import type { TestKit } from "../../model/test-kits.js";
import { normalizeKit } from "./kit.js";

export interface TestKitPromptInput {
  app: Pick<Application, "name" | "repositories" | "services" | "logs" | "kafka">;
  stories: Array<Pick<Story, "key" | "summary" | "description">>;
  key: string;
  branch: string;
  /** Repositories this run changed. */
  repositories: string[];
  /** The kit already saved for this key, to update rather than start again. */
  existing?: string;
}

/** What the agent is asked for: a test kit for the change on this branch, in the format the Test kits page reads. */
export function testKitPrompt(input: TestKitPromptInput) {
  const { app } = input;
  const services = app.services?.services.filter((item) => item.kind === "process").map((item) => `- ${item.id}: ${item.label}${item.cwd ? ` (runs ${item.cwd})` : ""}`) ?? [];
  const logServices = app.logs?.services.map((item) => `- ${item.id}: ${item.label}`) ?? [];
  const topics = app.kafka?.topics.map((topic) => `- ${topic.name}${topic.description ? `: ${topic.description}` : ""}${topic.consumers.length ? ` (read by ${topic.consumers.join(", ")})` : ""}`) ?? [];
  return `You are a senior developer writing the test kit for ${input.key}: how to test this change by hand or by machine, step by step, and the log lines that prove each step.

THE STORIES:
${input.stories.map((story) => `${story.key}: ${story.summary}\n${story.description || "(no description)"}`).join("\n\n")}

THE CHANGE is on branch ${input.branch} in: ${input.repositories.join(", ")}. Read its diff against each repository's base branch first.

LOCAL SERVICES (the "service" of an expected line is one of these ids: the service whose log has the line):
${services.join("\n") || "(none are listed)"}

LOG SERVICES IN THE DEPLOYED ENVIRONMENTS (the "log_service" of an expected line, searched in Datadog or CloudWatch):
${logServices.join("\n") || "(none are listed)"}

KAFKA TOPICS:
${topics.join("\n") || "(none are listed)"}
${input.existing ? `\nTHE KIT SAVED EARLIER FOR ${input.key}. Update it to match the change; keep the steps that still hold:\n\`\`\`yaml\n${input.existing.trim()}\n\`\`\`\n` : ""}
WHAT A GOOD KIT HAS:
- One step for each behaviour the change adds or alters, positive and negative, in the order a tester would run them. Usually 3 to 12 steps.
- A step that can be triggered by a Kafka message sends it (send.kafka with the topic, the key and the value, in the shape the consumer reads). Use {name} for values a tester types, and {now} for the time in milliseconds.
- Each expected line is text the changed code really logs, copied from the logger call, with {name} where it prints a value. Pick text that only this step produces.
- Variables: the ids and values the steps need, each with a default that works on the local stack when you can find one (seed data, fixtures, the local database), and a label that says what it is.
- setup: what must be true before step 1 (services to start, topics that must exist, settings to switch on, data to remove).
- A step that only a person can check (a screen, an email) has no send and no expect; its before and note say what to do and what to see.
- Do not change any code in this step. Only write the kit.

REPLY with a two-sentence summary, then the whole kit as one fenced yaml block, and nothing after it:
\`\`\`yaml
title: <what the change does, in a few words>
summary: |
  <what is being tested and how the pieces connect>
links:
  - { label: <name>, url: <https link> }
variables:
  - { name: orderId, label: Order id, default: <a value that works locally> }
setup:
  - <what to do first>
steps:
  - id: <short-id>
    title: <what this step shows>
    before: <optional: what to do first>
    send:
      kafka:
        topic: <topic>
        key: "{orderId}"
        value: { orderId: "{orderId}", at: "{now}" }
    expect:
      - { log: "<text the code logs> {orderId}", service: <local service id>, log_service: <log service id> }
    wait_seconds: 20
    note: <optional: what else to look at>
\`\`\``;
}

/** Asks the agent to fix what the local run found: the code, or the kit when it expects the wrong thing. */
export function testKitFixPrompt(failures: Array<{ title: string; detail: string }>, branch: string) {
  return `The test kit was run on the local services and these steps failed:
${failures.map((item) => `- ${item.title}: ${item.detail}`).join("\n")}

For each, find out why. If the code is wrong, fix it, run its unit tests, and commit on ${branch} (do not push yet). If the kit expects the wrong thing (a log line the code never writes, a message the consumer does not read), correct the kit.
REPLY with what you found and changed in two or three sentences, then the whole kit again as one fenced yaml block, and nothing after it.`;
}

/** The kit in the agent's reply: its last yaml block, checked by the same parser the Test kits page uses. */
export function parseKitReply(text: string, key: string): { kit: TestKit; yaml: string } | { error: string } {
  const blocks = [...text.matchAll(/```ya?ml\s*\n([\s\S]*?)```/g)];
  if (blocks.length === 0) return { error: "The reply has no yaml block." };
  const source = blocks[blocks.length - 1][1];
  try {
    const raw = yaml.parse(source);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: "The yaml block is not a kit." };
    const kit = normalizeKit(raw as Record<string, unknown>, key);
    if (kit.steps.length === 0) return { error: "The kit has no steps." };
    return { kit, yaml: source.trimEnd() + "\n" };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

/** The section a pull request gets: the local results, or why the kit was not run. */
export function testKitSection(input: { key: string; report?: string; note?: string }) {
  const where = `The steps are in the test kit for ${input.key} (Test kits page).`;
  if (input.report) return `## Test kit\n\n${input.report}\n\n${where}${input.note ? ` ${input.note}` : ""}\n`;
  return `## Test kit\n\nNot run locally: ${input.note ?? "no reason was recorded"}. ${where}\n`;
}
