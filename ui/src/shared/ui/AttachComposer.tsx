import { ClipboardEvent, DragEvent, ReactNode, useEffect, useRef, useState } from "react";
import { ApiError, UploadedFile, deleteAttachment, uploadAttachment } from "../../api";
import { SecretsDialog } from "../../features/security/SecurityNotice";
import { MicButton } from "../../features/voice/MicButton";
import { joinText } from "../../features/voice/text";
import { cx } from "../lib";
import { InfoIcon, PaperclipIcon, SendIcon, Spinner } from "./Icons";

const maxFiles = 5;

/** A file being attached: still uploading, or uploaded. Images keep a small preview so the person can see what is attached. */
interface Pending {
  key: string;
  name: string;
  preview?: string;
  progress: number;
  uploaded?: UploadedFile;
  cancel?: () => void;
  error?: string;
}

const size = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

export interface Outgoing {
  text: string;
  attachments: string[];
  acknowledgeSecrets: boolean;
}

/**
 * A message box that takes files: attach, drop, or paste a screenshot. It uploads each file as it is added, warns before a secret
 * is sent, and clears itself once the message was accepted. What happens to the message is the caller's: onSend throws to say it failed.
 */
export function AttachComposer({ token, id, placeholder, waiting = false, waitingPlaceholder, sendLabel = "Send", maxLength = 4000, onSend, extra, hint }: {
  token: string;
  id: string;
  placeholder: string;
  /** Something is being answered, so a new message waits. */
  waiting?: boolean;
  waitingPlaceholder?: string;
  sendLabel?: string;
  maxLength?: number;
  onSend: (message: Outgoing) => Promise<void>;
  /** More buttons, beside the attach button. */
  extra?: ReactNode;
  hint?: string;
}) {
  const [text, setText] = useState("");
  const [files, setFiles] = useState<Pending[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [secretsStop, setSecretsStop] = useState<{ error: ApiError; retry: () => void } | null>(null);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const filesRef = useRef(files);
  filesRef.current = files;

  // Previews are browser memory: let go of them when the box goes away.
  useEffect(() => () => filesRef.current.forEach((item) => item.preview && URL.revokeObjectURL(item.preview)), []);

  const uploading = files.some((item) => !item.uploaded && !item.error);
  const ready = files.filter((item) => item.uploaded);

  function attach(chosen: File[]) {
    setError("");
    const room = maxFiles - files.length;
    if (chosen.length > room) setError(`At most ${maxFiles} files go with one message.`);
    for (const file of chosen.slice(0, Math.max(0, room))) {
      const key = `${file.name}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const preview = file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined;
      const upload = uploadAttachment(token, file, (fraction) => setFiles((current) => current.map((item) => (item.key === key ? { ...item, progress: fraction } : item))));
      setFiles((current) => [...current, { key, name: file.name, ...(preview ? { preview } : {}), progress: 0, cancel: upload.cancel }]);
      upload.done.then(
        (uploaded) => setFiles((current) => current.map((item) => (item.key === key ? { ...item, uploaded, progress: 1, cancel: undefined } : item))),
        (reason) => setFiles((current) => current.map((item) => (item.key === key ? { ...item, error: reason instanceof Error ? reason.message : "The upload failed.", cancel: undefined } : item)))
      );
    }
  }

  function remove(item: Pending) {
    item.cancel?.();
    if (item.preview) URL.revokeObjectURL(item.preview);
    if (item.uploaded) void deleteAttachment(token, item.uploaded.id).catch(() => undefined);
    setFiles((current) => current.filter((other) => other.key !== item.key));
  }

  // A screenshot on the clipboard goes straight in, so there is no need to save it as a file first.
  function paste(event: ClipboardEvent) {
    const pasted = [...event.clipboardData.files].filter((file) => file.type.startsWith("image/"));
    if (pasted.length === 0) return;
    event.preventDefault();
    attach(pasted.map((file, index) => (file.name && file.name !== "image.png" ? file : new File([file], `screenshot-${Date.now()}-${index + 1}.png`, { type: file.type }))));
  }

  function drop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    attach([...event.dataTransfer.files]);
  }

  async function send(acknowledgeSecrets = false) {
    if (!text.trim() || busy || uploading || waiting) return;
    setBusy(true);
    setError("");
    try {
      await onSend({ text: text.trim(), attachments: ready.map((item) => item.uploaded!.id), acknowledgeSecrets });
      files.forEach((item) => item.preview && URL.revokeObjectURL(item.preview));
      setText("");
      setFiles([]);
    } catch (reason) {
      if (reason instanceof ApiError && (reason.payload.needsConfirmation || reason.payload.blocked)) setSecretsStop({ error: reason, retry: () => void send(true) });
      else setError(reason instanceof Error ? reason.message : "It could not be sent.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div className={cx("space-y-2 rounded-lg border bg-surface p-2", dragging ? "border-brand-500 ring-2 ring-brand-200 dark:ring-brand-900" : "border-line")} onDragOver={(event) => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={drop}>
        <label htmlFor={id} className="sr-only">Your message</label>
        <textarea
          id={id}
          className="input min-h-20 resize-y border-0 shadow-none focus:ring-0"
          value={text}
          maxLength={maxLength}
          onChange={(event) => setText(event.target.value)}
          onPaste={paste}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void send();
            }
          }}
          placeholder={waiting ? waitingPlaceholder ?? placeholder : placeholder}
          disabled={waiting}
        />
        {files.length ? (
          <ul className="flex flex-wrap gap-2 px-1">
            {files.map((item) => (
              <li key={item.key} className={cx("flex max-w-full items-center gap-2 rounded-md border px-2 py-1 text-xs", item.error ? "border-red-300 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300" : "border-line bg-subtle text-ink")}>
                {item.preview ? <img src={item.preview} alt="" className="size-8 shrink-0 rounded object-cover" /> : <PaperclipIcon size={13} className="shrink-0 text-faint" />}
                <span className="min-w-0">
                  <span className="block max-w-48 truncate">{item.name}</span>
                  <span className="block text-[11px] text-muted">{item.error ?? (item.uploaded ? size(item.uploaded.size) : `Uploading ${Math.round(item.progress * 100)}%`)}</span>
                </span>
                <button type="button" className="shrink-0 px-1 text-faint hover:text-ink" onClick={() => remove(item)} aria-label={`Remove ${item.name}`}>✕</button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-2 px-1">
          <div className="flex flex-wrap items-center gap-1">
            <input ref={input} type="file" multiple className="hidden" accept="image/*,.pdf,.txt,.md,.json,.csv,.log,.docx" onChange={(event) => { attach([...(event.target.files ?? [])]); event.target.value = ""; }} />
            <button type="button" className="btn btn-ghost text-xs" onClick={() => input.current?.click()} disabled={waiting || files.length >= maxFiles}>
              <PaperclipIcon size={14} />Attach screenshot or file
            </button>
            <MicButton label="Dictate" onText={(spoken) => setText((current) => joinText(current, spoken).slice(0, maxLength))} />
            {extra}
          </div>
          <button type="button" className="btn btn-primary" onClick={() => void send()} disabled={busy || uploading || waiting || !text.trim()}>
            {busy || waiting ? <Spinner size={14} /> : <SendIcon size={14} />}
            {waiting ? "Answering…" : uploading ? "Uploading…" : sendLabel}
          </button>
        </div>
      </div>
      <p className="mt-1 text-[11px] text-faint">{hint ?? "You can paste a screenshot, or drop files here. Ctrl+Enter sends."}</p>
      {error ? (
        <p role="alert" className="mt-2 flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 ring-1 ring-red-200 ring-inset dark:bg-red-950/50 dark:text-red-300 dark:ring-red-900">
          <InfoIcon size={15} className="mt-0.5 shrink-0" />{error}
        </p>
      ) : null}
      <SecretsDialog error={secretsStop?.error ?? null} onCancel={() => setSecretsStop(null)} onSendAnyway={() => { const retry = secretsStop?.retry; setSecretsStop(null); retry?.(); }} />
    </div>
  );
}
