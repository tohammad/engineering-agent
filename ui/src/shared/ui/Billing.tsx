import { cx } from "../lib";

type Mode = "api" | "subscription" | "none";

const look: Record<Mode, string> = {
  api: "bg-amber-50 text-amber-900 ring-amber-300 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-800",
  subscription: "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
  none: "bg-subtle text-muted ring-line",
};

/** Says how an account is paid for. Amber, and worded as a bill, whenever use is billed on its own. */
export function BillingBadge({ billing, className }: { billing?: { mode: Mode; label: string; note: string; separateBilling: boolean }; className?: string }) {
  if (!billing) return null;
  return (
    <span title={billing.note} className={cx("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset", look[billing.mode], className)}>
      {billing.separateBilling ? "💳 Billed separately · " : ""}{billing.label}
    </span>
  );
}

/** A sentence under an account choice or on a run: what this will cost the person, in plain words. */
export function BillingNote({ billing }: { billing?: { mode: Mode; note: string; separateBilling: boolean } }) {
  if (!billing) return null;
  return <p className={cx("rounded-lg px-3 py-2 text-[13px] ring-1 ring-inset", billing.separateBilling ? look.api : look[billing.mode])} role="note">{billing.separateBilling ? "💳 " : ""}{billing.note}</p>;
}
