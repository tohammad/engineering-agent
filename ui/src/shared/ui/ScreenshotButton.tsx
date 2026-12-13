import { useState, type RefObject } from "react";

import { canCapture, captureElement } from "../screenshot";
import { ImageIcon } from "./Icons";

/** Saves a picture of what is inside `target`. Hidden where the browser cannot capture a tab, and when printing. */
export function ScreenshotButton({ target, name, className = "btn btn-secondary px-2.5 py-1 text-xs" }: { target: RefObject<HTMLElement | null>; name: string; className?: string }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  if (!canCapture()) return null;
  return (
    <span className="no-print inline-flex items-center gap-2 print:hidden">
      <button
        type="button"
        className={className}
        disabled={busy}
        title="Save a picture of this as a PNG. Your browser asks to share this tab once; choose it."
        onClick={async () => {
          if (!target.current) return;
          setBusy(true);
          setNote("");
          try {
            await captureElement(target.current, name);
          } catch (reason) {
            // Declining the share prompt is not an error worth showing.
            if (!(reason instanceof DOMException && reason.name === "NotAllowedError")) setNote(reason instanceof Error ? reason.message : "The picture could not be made.");
          } finally {
            setBusy(false);
          }
        }}
      >
        <ImageIcon size={12} /> {busy ? "Capturing…" : "Screenshot"}
      </button>
      {note ? <span role="alert" className="text-[11px] text-red-600 dark:text-red-400">{note}</span> : null}
    </span>
  );
}
