import { ReactNode, useEffect } from "react";

import { Spinner } from "./Icons";

/**
 * A question that needs a yes before something that cannot be taken back, in the page instead of the browser's own box. Cancel has the focus, so
 * pressing Enter by habit does not do the thing; Escape and a click outside also cancel.
 */
export function ConfirmDialog({ title, children, confirmLabel, busy = false, onConfirm, onCancel }: { title: string; children: ReactNode; confirmLabel: string; busy?: boolean; onConfirm: () => void; onCancel: () => void }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && !busy && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel, busy]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onMouseDown={(event) => event.target === event.currentTarget && !busy && onCancel()}>
      <div role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" className="w-full max-w-md space-y-3 rounded-2xl bg-surface p-5 shadow-2xl">
        <h2 id="confirm-title" className="text-base font-semibold text-ink">{title}</h2>
        <div className="space-y-2 text-sm text-muted">{children}</div>
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy} autoFocus>Cancel</button>
          <button type="button" className="btn btn-primary" onClick={onConfirm} disabled={busy}>{busy ? <Spinner size={14} /> : null} {confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}
