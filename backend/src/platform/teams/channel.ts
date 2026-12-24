import type { Channel } from "../notify/notifier.js";
import type { Message } from "../notify/cards.js";
import type { ConversationStore } from "./conversations.js";
import type { TeamsClient } from "./client.js";
import type { TeamsBotSettings } from "./settings.js";

type Sender = Pick<TeamsClient, "sendText" | "sendButtons">;

/** The person's id as the bot knows them: their email when listed with one, otherwise their Entra object id. */
export const personKey = (person: { email: string; aadId: string }) => person.email || person.aadId;

const text = (message: Message, consoleUrl: string) => [`*${message.title}*`, message.text, ...(message.facts ?? []).map((fact) => `${fact.title}: ${fact.value}`), ...(consoleUrl && message.link ? [`${consoleUrl}/${message.link}`] : [])].join("\n");

/** Sends what the agent has to say to each listed person in their chat with the bot. Approvers get buttons on an approval. */
export function teamsChannel(settings: TeamsBotSettings, client: Sender, conversations: Pick<ConversationStore, "get">, log: (line: string) => void = () => undefined): Channel {
  return {
    name: "Teams chat",
    wants: (event) => settings.enabled && settings.people.length > 0 && (settings.events as string[]).includes(event),
    async send(message) {
      const body = text(message, settings.consoleUrl);
      const failures: string[] = [];
      for (const person of settings.people) {
        const ref = conversations.get(personKey(person));
        if (!ref) {
          failures.push(`${person.email || person.name} has not written to the bot yet, so there is no chat to send to`);
          continue;
        }
        try {
          if (message.actions?.length && person.role === "approver") await client.sendButtons(ref, body, message.actions);
          else await client.sendText(ref, body);
        } catch (error) {
          failures.push(`${person.name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (failures.length === settings.people.length) throw new Error(failures.join("; "));
      if (failures.length) log(`Teams chat could not reach: ${failures.join("; ")}`);
    },
  };
}
