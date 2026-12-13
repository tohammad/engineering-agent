import { categoryLabel, describe, privacyCategories, type PrivacyCategory, type PrivacyRecord } from "../../platform/privacy/index.js";

const total = (record: PrivacyRecord) => Object.values(record.masked).reduce((sum, count) => sum + (count ?? 0), 0);

const icon: Record<PrivacyCategory, string> = {
  email: "✉️",
  phone: "📞",
  "bank-account": "🏦",
  card: "💳",
  "national-id": "🪪",
  "tax-id": "🧾",
  "person-name": "👤",
  "birth-date": "🎂",
  "postal-address": "🏠",
  "ip-address": "🌐",
  secret: "🔑",
};

const name: Record<PrivacyCategory, string> = {
  email: "Email addresses",
  phone: "Phone numbers",
  "bank-account": "Bank accounts",
  card: "Payment cards",
  "national-id": "National ids",
  "tax-id": "Tax ids",
  "person-name": "Person names",
  "birth-date": "Dates of birth",
  "postal-address": "Postal addresses",
  "ip-address": "Public IP addresses",
  secret: "Secrets and credentials",
};

/** A bar of ten blocks, for how much of the total a kind is. */
const bar = (part: number, whole: number) => {
  const filled = whole ? Math.max(1, Math.round((part / whole) * 10)) : 0;
  return "█".repeat(filled) + "░".repeat(10 - filled);
};

const when = (iso: string) => iso.slice(0, 16).replace("T", " ") + " UTC";

/**
 * What a story's comment says about the data protection of its run, laid out to be read by someone who was not in the work: a coloured headline
 * with the verdict, the figures, what was masked by kind, where it was found, what could not be checked, an example of what the AI received, and
 * how to read it. Counts only, never a value. The same facts are on the console's Data protection page. The first line starts with the product
 * name so the agent's own comments are never taken for a person's.
 */
export function protectionComment(record: PrivacyRecord, productName: string, consoleUrl = ""): string {
  const masked = total(record);
  const unchecked = record.unscanned.length;
  const kinds = privacyCategories.filter((category) => record.masked[category]);
  const sources = record.bySource;
  const verdict = unchecked ? { panel: "warning", label: "{status:yellow|PROTECTED · FILES TO CHECK}" } : { panel: "success", label: "{status:green|PROTECTED}" };
  const lines: string[] = [];

  lines.push(`:::panel ${verdict.panel}`);
  lines.push(`**${productName}: data protection report** 🛡️  ${verdict.label}`);
  lines.push(
    masked > 0
      ? `**${masked} personal or secret ${masked === 1 ? "item was" : "items were"} masked before the AI saw ${masked === 1 ? "it" : "them"}.** The AI only ever received stand-ins, never the originals.`
      : "**Nothing personal or secret was found in what the AI received.** Everything sent to it was checked first."
  );
  if (record.blocked) lines.push(`⛔ ${record.blocked} ${record.blocked === 1 ? "request was" : "requests were"} stopped before reaching the AI.`);
  lines.push(":::", "");

  lines.push("### 📊 At a glance", ":::table", "| Measure | Result |", "|---|---|");
  lines.push(`| 🔎 Checks made | ${record.checks} |`);
  lines.push(`| 🎭 Items masked | ${masked} |`);
  lines.push(`| ⛔ Stopped | ${record.blocked} |`);
  lines.push(`| 📎 Files not checked | ${unchecked} |`);
  lines.push(`| 🕒 Period | ${when(record.firstAt)} to ${when(record.lastAt)} |`);
  lines.push(":::", "");

  if (kinds.length) {
    lines.push("### 🎭 What was masked", ":::table", "| Kind | Items | Share |", "|---|---|---|");
    for (const kind of kinds) lines.push(`| ${icon[kind]} ${name[kind]} | **${record.masked[kind]}** | ${bar(record.masked[kind] ?? 0, masked)} |`);
    lines.push(":::", "");
    const where = [
      sources.prompt ? `${sources.prompt} in what was sent to the AI` : "",
      sources.attachment ? `${sources.attachment} in attached files` : "",
      sources.document ? `${sources.document} in documents` : "",
    ].filter(Boolean);
    if (where.length) lines.push(`📍 **Where it was found:** ${where.join(" · ")}.`, "");
  }

  if (record.samples[0]) {
    lines.push("### 👁️ What the AI received, for example", "```", `…${record.samples[0]}…`, "```", "Each stand-in stands for one value. The same value always gets the same stand-in, so the AI can still tell two apart but cannot read the original.", "");
  }

  if (unchecked) {
    lines.push(":::panel warning", `**⚠️ ${unchecked} ${unchecked === 1 ? "file" : "files"} could not be checked**`, `${record.unscanned.slice(0, 6).join(", ")}${unchecked > 6 ? ", …" : ""}`, "Pictures and scans cannot be read automatically, so they were handed over as they are. Look at them yourself before relying on this report.", ":::", "");
  }

  lines.push("### ℹ️ How to read this");
  lines.push("- ✅ Counts only: the values themselves are never kept in this report, in the console, or on disk.");
  lines.push("- 🔍 Matching is by the shape of a value and the name of its field, so a name written inside a sentence may not be caught.");
  lines.push("- 🚫 There is no way to switch masking off. It either masks or, in block mode, stops the work.");
  if (consoleUrl) lines.push("", `🔗 Full report and a live check anyone can run: ${consoleUrl}/#privacy`);
  return lines.join("\n");
}

/** A short line a reader can put in a summary. */
export const protectionLine = (record: PrivacyRecord) => `Data protection: ${describe(record.masked)} masked in ${record.checks} checks.`;

/** Changes only when what there is to say changes, so a resumed run with nothing new does not repeat the comment. */
export const protectionSignature = (record: PrivacyRecord) => JSON.stringify([record.masked, record.unscanned, record.blocked, record.checks > 0]);

void categoryLabel;
