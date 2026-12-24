import { KeyboardEvent, useEffect, useState } from "react";

import { CatalogApplication, ReferencesInfo } from "../../api";
import { cx } from "../../shared/lib";
import type { ContextLimits, DraftAttachment, ReferenceServices } from "../runs/form/context-types";
import { formatSize } from "../runs/form/context-types";
import { AlertIcon, FileIcon, PlusIcon, Spinner } from "../../shared/ui/Icons";

/**
 * Context that is not a file on this person's computer: the application's reference library, a link to a public page, and a
 * note that its design system is applied to UI work by itself. Whatever is added becomes an ordinary attachment, so it is read and
 * shown to the agent like an upload. Links the agent cannot open (claude.ai, a page behind a login) say what to do instead.
 */
export function ReferencesPicker({ app, services, attachments, limits, setAttachments }: { app: CatalogApplication; services: ReferenceServices; attachments: DraftAttachment[]; limits: ContextLimits; setAttachments: (change: (list: DraftAttachment[]) => DraftAttachment[]) => void }) {
  const [info, setInfo] = useState<ReferencesInfo | null>(null);
  const [open, setOpen] = useState(false);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState<string>("");
  const [error, setError] = useState("");

  useEffect(() => {
    let stale = false;
    setInfo(null);
    services.list(app.id).then(
      (loaded) => !stale && setInfo(loaded),
      () => !stale && setInfo(null)
    );
    return () => {
      stale = true;
    };
  }, [services, app.id]);

  const attached = attachments.filter((item) => item.status !== "error");
  const full = attached.length >= limits.maxAttachments;
  const has = (name: string) => attached.some((item) => item.origin === "library" && item.name === name);

  /** Adds an attachment that is already on the server, so there is nothing to upload. */
  function add(saved: { id: string; name: string; size: number; type: string; findings?: DraftAttachment["findings"] }, origin: DraftAttachment["origin"]) {
    setAttachments((current) => [...current, { key: `${origin}-${saved.id}`, name: saved.name, size: saved.size, type: saved.type, status: "ready", progress: 1, id: saved.id, findings: saved.findings, origin }]);
  }

  async function addFromLibrary(name: string) {
    setError("");
    setBusy(name);
    try {
      add(await services.attach(app.id, name), "library");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That file could not be added.");
    } finally {
      setBusy("");
    }
  }

  // Not a form: this sits inside the story form, and a form inside a form is dropped by the browser, which then submits the outer one.
  async function addLink() {
    if (!link.trim() || busy) return;
    setError("");
    setBusy("link");
    try {
      add(await services.fetchLink(link.trim()), "link");
      setLink("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That link could not be fetched.");
    } finally {
      setBusy("");
    }
  }

  const count = info?.references.length ?? 0;

  return (
    <div className="mt-3 space-y-2.5">
      {info?.design ? (
        <p className="flex items-start gap-2 rounded-lg bg-brand-50/60 px-3 py-2 text-xs leading-relaxed text-muted ring-1 ring-brand-100">
          <span className="mt-0.5 size-2 shrink-0 rounded-full bg-brand-500" aria-hidden />
          <span><span className="font-medium text-ink">{info.design.name}</span> is applied automatically to any UI work in this story: its tokens, fonts, colors and components. You do not need to attach it. ({info.design.files.length} {info.design.files.length === 1 ? "file" : "files"})</span>
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-secondary text-xs" aria-expanded={open} disabled={!info || count === 0} onClick={() => setOpen((value) => !value)}>
          {info ? `Reference library${count ? ` (${count})` : ""}` : "Reference library…"}
        </button>
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <input
            className="input min-w-0 flex-1 text-sm"
            value={link}
            onChange={(event) => setLink(event.target.value)}
            onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
              if (event.key === "Enter") {
                // Enter in this box adds the link; it must never submit the story form around it.
                event.preventDefault();
                void addLink();
              }
            }}
            placeholder="Add a link to a public page, a PDF or a document"
            aria-label="Link to add as context"
            autoComplete="off"
            spellCheck={false}
          />
          <button type="button" className="btn btn-secondary text-xs" disabled={!link.trim() || Boolean(busy) || full} onClick={() => void addLink()}>{busy === "link" ? <Spinner size={13} /> : <PlusIcon size={13} />}Add link</button>
        </div>
      </div>

      {open && info ? (
        <ul className="divide-y divide-line rounded-lg border border-line" aria-label="Files in the reference library">
          {info.references.map((item) => {
            const added = has(item.name);
            return (
              <li key={item.name} className="flex items-start gap-3 px-3 py-2.5">
                <FileIcon size={16} className="mt-0.5 shrink-0 text-faint" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-ink">{item.title}</span>
                  {item.description ? <span className="block text-xs leading-relaxed text-muted">{item.description}</span> : null}
                  <span className="block font-mono text-[11px] text-faint">{item.name} · {formatSize(item.bytes)}</span>
                </span>
                <button type="button" className={cx("btn text-xs", added ? "btn-ghost" : "btn-secondary")} disabled={added || Boolean(busy) || full} onClick={() => void addFromLibrary(item.name)}>
                  {busy === item.name ? <Spinner size={13} /> : null}{added ? "Added" : "Add"}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}

      {full ? <p className="text-xs text-amber-700 dark:text-amber-400">The story already has {limits.maxAttachments} attachments, the most it takes.</p> : null}
      {error ? <p role="alert" className="flex items-start gap-1.5 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900 ring-1 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900"><AlertIcon size={13} className="mt-0.5 shrink-0" />{error}</p> : null}
      {info?.warning ? <p className="text-xs text-amber-700 dark:text-amber-400">{info.warning}</p> : null}
      {info && count === 0 ? <p className="text-xs text-faint">This application has no reference library yet. Attach a file, then choose Keep in library to start one.</p> : null}
    </div>
  );
}
