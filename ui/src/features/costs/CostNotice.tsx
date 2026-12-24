import { useEffect } from "react";

import type { CostNote } from "./costs";
import { AlertIcon, XIcon } from "../../shared/ui/Icons";

/** What using this may cost, in the place a person is about to start it. */
export function CostNotice({ notes }: { notes: CostNote[] }) {
  if (notes.length === 0) return null;
  return (
    <div role="note" className="flex items-start gap-2.5 rounded-xl bg-amber-50 px-3.5 py-3 text-sm text-amber-900 ring-1 ring-amber-200 ring-inset dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900">
      <AlertIcon size={16} className="mt-0.5 shrink-0" />
      <div className="min-w-0">
        <p className="font-medium">This can use paid resources</p>
        <ul className="mt-1 list-disc space-y-1 ps-4 text-[13px] leading-snug">
          {notes.map((note) => <li key={note.text}>{note.text}</li>)}
        </ul>
      </div>
    </div>
  );
}

/** A message that appears when a run starts, so what it costs and what it sends out are seen at that moment. It goes away on its own. */
export function CostFlash({ costs, security, onDone }: { costs: CostNote[]; security: CostNote[]; onDone: () => void }) {
  const any = costs.length + security.length > 0;
  useEffect(() => {
    if (!any) return;
    const timer = window.setTimeout(onDone, 14_000);
    return () => window.clearTimeout(timer);
  }, [any, costs, security, onDone]);
  if (!any) return null;
  return (
    <div role="status" aria-live="polite" className="animate-flash fixed end-4 bottom-4 z-50 w-[min(26rem,calc(100vw-2rem))] rounded-2xl bg-amber-50 p-4 text-sm text-amber-900 shadow-xl ring-1 ring-amber-300 ring-inset dark:bg-amber-950 dark:text-amber-100 dark:ring-amber-800">
      <div className="flex items-start gap-2.5">
        <AlertIcon size={18} className="mt-0.5 shrink-0" />
        <div className="min-w-0 flex-1 space-y-2">
          {costs.length ? (
            <div>
              <p className="font-semibold">Started. This run can use paid resources.</p>
              <ul className="mt-1 list-disc space-y-1 ps-4 text-[13px] leading-snug">{costs.map((note) => <li key={note.text}>{note.text}</li>)}</ul>
            </div>
          ) : null}
          {security.length ? (
            <div>
              <p className="font-semibold">{costs.length ? "It also sends information out." : "Started. Information leaves this machine."}</p>
              <ul className="mt-1 list-disc space-y-1 ps-4 text-[13px] leading-snug">{security.map((note) => <li key={note.text}>{note.text}</li>)}</ul>
            </div>
          ) : null}
        </div>
        <button type="button" className="shrink-0 rounded-md p-1 hover:bg-amber-100 dark:hover:bg-amber-900" onClick={onDone} aria-label="Dismiss"><XIcon size={14} /></button>
      </div>
    </div>
  );
}
