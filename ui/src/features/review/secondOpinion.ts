import type { Catalog } from "../../api";

export const engineName = (engine: string) => (engine === "claude" ? "Claude" : engine === "cursor" ? "Cursor" : engine);

/** Who could give the second opinion on a review done by this account: the other accounts, and the one `auto` would pick (a different engine). */
export function secondChoices(accounts: Catalog["accounts"], reviewerId: string | undefined, defaultAccount?: string) {
  const first = accounts.find((item) => item.id === reviewerId) ?? accounts.find((item) => item.id === defaultAccount);
  const others = accounts.filter((item) => item.id !== first?.id);
  const automatic = others.find((item) => item.engine !== first?.engine);
  return { first, others, automatic };
}
