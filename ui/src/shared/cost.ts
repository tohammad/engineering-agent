export const money = (value: number) => (value > 0 && value < 0.01 ? "<$0.01" : `$${value < 10 ? value.toFixed(2) : Math.round(value)}`);
export const tokenCount = (value: number) => (value >= 1_000_000 ? `${(value / 1_000_000).toFixed(1)}M` : value >= 1000 ? `${Math.round(value / 1000)}k` : String(value));

export type Billing = "api" | "subscription" | "mixed" | "unknown";

/** Two stories' billing, as one: the same stays the same, anything else is mixed. */
export const mergeBilling = (a: Billing | undefined, b: Billing): Billing => (a === undefined || a === "unknown" ? b : b === "unknown" || a === b ? a : "mixed");

/** What a cost figure is, in words a person will not misread: a bill, or only an estimate. */
export function costWords(billing: Billing, usd: number) {
  const amount = money(usd);
  if (billing === "api") return { text: `${amount} billed to your API account`, billed: true, title: "Billed per token to your Anthropic API account: a separate bill." };
  if (billing === "mixed") return { text: `${amount}, partly billed to your API account`, billed: true, title: "Some of this ran on the paid API (billed separately) and some on a subscription (not billed)." };
  if (billing === "subscription") return { text: `~${amount} estimated, not billed (subscription)`, billed: false, title: "Part of your Claude subscription: no separate bill. This is what the same use would cost at API prices." };
  return { text: `~${amount} estimated`, billed: false, title: "The agent's own estimate, not a bill." };
}
