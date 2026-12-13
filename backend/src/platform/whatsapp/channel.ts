import type { Channel } from "../notify/notifier.js";
import type { Message } from "../notify/cards.js";
import { WhatsappClient, outsideWindow } from "./client.js";
import type { WhatsappSettings } from "./settings.js";

type Sender = Pick<WhatsappClient, "sendText" | "sendButtons" | "sendTemplate">;

const text = (message: Message, consoleUrl: string) => [`*${message.title}*`, message.text, ...(message.facts ?? []).map((fact) => `${fact.title}: ${fact.value}`), ...(consoleUrl && message.link ? [`${consoleUrl}/${message.link}`] : [])].join("\n");

/** Sends what the agent has to say to the people listed in the settings. Approvers get quick-reply buttons on an approval. */
export function whatsappChannel(settings: WhatsappSettings, client: Sender, log: (line: string) => void = () => undefined): Channel {
  return {
    name: "WhatsApp",
    wants: (event) => settings.enabled && settings.people.length > 0 && (settings.events as string[]).includes(event),
    async send(message) {
      const body = text(message, settings.consoleUrl);
      const failures: string[] = [];
      for (const person of settings.people) {
        try {
          if (message.actions?.length && person.role === "approver") await client.sendButtons(person.phone, body, message.actions);
          else await client.sendText(person.phone, body);
        } catch (error) {
          // WhatsApp only lets a business start a conversation with an approved template once the person's last message is a day old.
          if (outsideWindow(error) && settings.template) {
            try {
              await client.sendTemplate(person.phone, settings.template.name, settings.template.language, [message.title, message.text]);
              continue;
            } catch (templateError) {
              failures.push(`${person.name}: ${templateError instanceof Error ? templateError.message : String(templateError)}`);
              continue;
            }
          }
          failures.push(`${person.name}: ${error instanceof Error ? error.message : String(error)}${outsideWindow(error) ? " (no template is set for messages outside the 24-hour window)" : ""}`);
        }
      }
      if (failures.length === settings.people.length) throw new Error(failures.join("; "));
      if (failures.length) log(`WhatsApp could not reach: ${failures.join("; ")}`);
    },
  };
}
