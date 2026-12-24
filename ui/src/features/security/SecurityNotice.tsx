import { useEffect, useState } from "react";

import { ApiError, SecretFinding } from "../../api";
import type { CostNote } from "../costs/costs";
import { LockIcon, XIcon } from "../../shared/ui/Icons";

/** What may leave the machine, in the place a person is about to start something. */
export function SecurityNotice({ notes }: { notes: CostNote[] }) {
  if (notes.length === 0) return null;
  return (
    <div role="note" className="flex items-start gap-2.5 rounded-xl bg-rose-50 px-3.5 py-3 text-sm text-rose-900 ring-1 ring-rose-200 ring-inset dark:bg-rose-950/40 dark:text-rose-200 dark:ring-rose-900">
      <LockIcon size={16} className="mt-0.5 shrink-0" />
      <div className="min-w-0">
        <p className="font-medium">Information leaves this machine</p>
        <ul className="mt-1 list-disc space-y-1 ps-4 text-[13px] leading-snug">
          {notes.map((note) => <li key={note.text}>{note.text}</li>)}
        </ul>
      </div>
    </div>
  );
}

const kindOrder = (finding: SecretFinding) => (finding.severity === "secret" ? 0 : 1);

/** What looks like a secret or personal data in some text, said without repeating it. */
export function FindingsList({ findings, compact = false }: { findings: SecretFinding[]; compact?: boolean }) {
  return (
    <ul className={compact ? "space-y-0.5" : "space-y-1.5"}>
      {[...findings].sort((a, b) => kindOrder(a) - kindOrder(b)).map((finding, index) => (
        <li key={`${finding.kind}-${finding.line}-${index}`} className="text-[13px] leading-snug">
          <span className="font-medium">{finding.label}</span>
          <span className="text-faint"> · {finding.where ? `${finding.where}, ` : ""}line {finding.line} · starts {finding.sample}</span>
        </li>
      ))}
    </ul>
  );
}

/** A warning under the notes box while a secret is being typed or pasted. */
export function SecretWarning({ findings, mode }: { findings: SecretFinding[]; mode: "confirm" | "block" | "mask" | "off" }) {
  if (findings.length === 0 || mode === "off") return null;
  if (mode === "mask") {
    return (
      <div role="status" className="rounded-xl bg-emerald-50 px-3.5 py-3 text-sm text-emerald-900 ring-1 ring-emerald-200 ring-inset dark:bg-emerald-950/40 dark:text-emerald-200 dark:ring-emerald-900">
        <p className="font-semibold">This looks like a secret or personal data</p>
        <p className="mt-0.5 text-[13px]">It will be replaced by a stand-in before anything is sent to the model provider, so the agent never sees it. You can go ahead. If it was ever real, rotate it anyway.</p>
        <div className="mt-2"><FindingsList findings={findings} compact /></div>
      </div>
    );
  }
  return (
    <div role="alert" className="rounded-xl bg-red-50 px-3.5 py-3 text-sm text-red-900 ring-1 ring-red-200 ring-inset dark:bg-red-950/40 dark:text-red-200 dark:ring-red-900">
      <p className="font-semibold">This looks like a secret or personal data</p>
      <p className="mt-0.5 text-[13px]">{mode === "block" ? "This application does not allow sending it to the agent." : "It would be sent to the model provider."} Remove it, and rotate it if it was ever real.</p>
      <div className="mt-2"><FindingsList findings={findings} compact /></div>
    </div>
  );
}

/** Asks before a run that was stopped for a secret goes ahead, or says it cannot. Never shows the secret. */
export function SecretsDialog({ error, onCancel, onSendAnyway }: { error: ApiError | null; onCancel: () => void; onSendAnyway: () => void }) {
  useEffect(() => {
    if (!error) return;
    const close = (event: KeyboardEvent) => event.key === "Escape" && onCancel();
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [error, onCancel]);
  if (!error) return null;
  const blocked = Boolean(error.payload.blocked);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-4 sm:items-center" role="dialog" aria-modal="true" aria-labelledby="secrets-title">
      <div className="w-full max-w-lg rounded-2xl bg-surface p-5 shadow-2xl ring-1 ring-line">
        <div className="flex items-start gap-2.5">
          <LockIcon size={20} className="mt-0.5 shrink-0 text-red-600 dark:text-red-400" />
          <div className="min-w-0 flex-1">
            <h2 id="secrets-title" className="text-base font-semibold">{blocked ? "This cannot be sent" : "This may contain a secret"}</h2>
            <p className="mt-1 text-sm text-muted">{error.message}</p>
          </div>
          <button type="button" className="btn btn-ghost px-1.5" onClick={onCancel} aria-label="Close"><XIcon size={16} /></button>
        </div>
        <div className="mt-3 max-h-56 overflow-y-auto rounded-xl bg-subtle p-3"><FindingsList findings={error.payload.findings ?? []} /></div>
        <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          {!blocked ? <button type="button" className="btn btn-secondary" onClick={onSendAnyway}>Send anyway</button> : null}
          <button type="button" className="btn btn-primary" onClick={onCancel} autoFocus>{blocked ? "Close" : "Go back and remove it"}</button>
        </div>
      </div>
    </div>
  );
}

/** A slim banner at the top of the page for the worst thing wrong with the set-up, until it is dismissed for the session. */
export function SecurityBanner({ title, detail, onOpen }: { title: string; detail: string; onOpen: () => void }) {
  const [hidden, setHidden] = useState(() => {
    try {
      return sessionStorage.getItem(`security-banner:${title}`) === "1";
    } catch {
      return false;
    }
  });
  if (hidden) return null;
  return (
    <div role="alert" className="flex items-start gap-2.5 border-b border-red-200 bg-red-50 px-4 py-2 text-[13px] text-red-900 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200">
      <LockIcon size={15} className="mt-0.5 shrink-0" />
      <p className="min-w-0 flex-1"><span className="font-semibold">Security: {title}.</span> {detail.split(". ")[0]}. <button type="button" className="font-medium underline" onClick={onOpen}>See the security guide</button></p>
      <button
        type="button"
        className="shrink-0 rounded p-0.5 hover:bg-red-100 dark:hover:bg-red-900"
        aria-label="Dismiss"
        onClick={() => {
          try {
            sessionStorage.setItem(`security-banner:${title}`, "1");
          } catch {
            // Hidden for this page only.
          }
          setHidden(true);
        }}
      >
        <XIcon size={13} />
      </button>
    </div>
  );
}
