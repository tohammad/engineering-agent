import { ClipboardEvent, DragEvent, KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { CatalogApplication, SecretFinding, TaggedFile } from "../../../api";
import { ReferencesPicker } from "../../references/ReferencesPicker";
import { SecretWarning } from "../../security/SecurityNotice";
import { cx } from "../../../shared/lib";
import { AtIcon, PaperclipIcon, SearchIcon, UploadIcon, XIcon } from "../../../shared/ui/Icons";
import { MicButton } from "../../voice/MicButton";
import { joinText } from "../../voice/text";
import { AttachmentRow, FileResults, accept, fileKey, manualOption, mentionAt, useFileSearch } from "./ContextParts";
import { ContextLimits, ContextServices, DraftAttachment, formatSize } from "./context-types";

interface Props {
  app: CatalogApplication | null;
  notes: string;
  attachments: DraftAttachment[];
  files: TaggedFile[];
  limits: ContextLimits;
  services: ContextServices;
  setNotes: (notes: string) => void;
  setAttachments: (change: (list: DraftAttachment[]) => DraftAttachment[]) => void;
  setFiles: (change: (list: TaggedFile[]) => TaggedFile[]) => void;
}

export function ContextSection({ app, notes, attachments, files, limits, services, setNotes, setAttachments, setFiles }: Props) {
  const ids = useId();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const cancels = useRef(new Map<string, () => void>());
  const [dragging, setDragging] = useState(false);
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [mentionActive, setMentionActive] = useState(0);
  const [pickerQuery, setPickerQuery] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerActive, setPickerActive] = useState(0);
  const tagged = new Set(files.map(fileKey));
  const canTag = Boolean(app?.repositories.length);
  const atTagLimit = files.length >= limits.maxTaggedFiles;

  const mentionSearch = useFileSearch(services, app?.id, mention?.query ?? "", Boolean(mention) && canTag);
  const pickerSearch = useFileSearch(services, app?.id, pickerQuery, pickerOpen && canTag);
  const mentionManual = manualOption(app, mention?.query ?? "", mentionSearch.results);
  const mentionOptions = mentionManual ? [...mentionSearch.results, mentionManual] : mentionSearch.results;
  const pickerManual = manualOption(app, pickerQuery, pickerSearch.results);
  const pickerOptions = pickerManual ? [...pickerSearch.results, pickerManual] : pickerSearch.results;

  useEffect(() => setMentionActive(0), [mention?.query, mentionSearch.results]);
  useEffect(() => setPickerActive(0), [pickerQuery, pickerSearch.results]);

  // Grow the notes box with its content, up to the CSS max height.
  useLayoutEffect(() => {
    const element = textarea.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight + 2}px`;
  }, [notes]);

  // Revoke thumbnails when the form unmounts.
  useEffect(() => () => attachments.forEach((item) => item.preview && URL.revokeObjectURL(item.preview)), []); // eslint-disable-line react-hooks/exhaustive-deps

  function tag(file: TaggedFile) {
    setFiles((list) => (list.some((item) => fileKey(item) === fileKey(file)) || list.length >= limits.maxTaggedFiles ? list : [...list, file]));
  }

  function pickMention(file: TaggedFile) {
    if (!mention || !textarea.current) return;
    const caret = textarea.current.selectionStart;
    const insert = `@${fileKey(file)} `;
    const next = `${notes.slice(0, mention.start)}${insert}${notes.slice(caret)}`.slice(0, limits.maxNotesLength);
    setNotes(next);
    tag(file);
    setMention(null);
    const position = mention.start + insert.length;
    window.requestAnimationFrame(() => {
      textarea.current?.focus();
      textarea.current?.setSelectionRange(position, position);
    });
  }

  function refreshMention() {
    const element = textarea.current;
    if (!element || !canTag) return setMention(null);
    setMention(element.selectionStart === element.selectionEnd ? mentionAt(element.value, element.selectionStart) : null);
  }

  function onNotesKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!mention) return;
    if (event.key === "Escape") {
      event.preventDefault();
      setMention(null);
    } else if (mentionOptions.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setMentionActive((index) => (index + (event.key === "ArrowDown" ? 1 : -1) + mentionOptions.length) % mentionOptions.length);
    } else if (mentionOptions.length && (event.key === "Enter" || event.key === "Tab")) {
      event.preventDefault();
      pickMention(mentionOptions[mentionActive]);
    }
  }

  function onPickerKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      setPickerOpen(false);
    } else if (pickerOptions.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setPickerOpen(true);
      setPickerActive((index) => (index + (event.key === "ArrowDown" ? 1 : -1) + pickerOptions.length) % pickerOptions.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (pickerOptions[pickerActive]) {
        tag(pickerOptions[pickerActive]);
        setPickerQuery("");
      }
    } else if (event.key === "Backspace" && !pickerQuery && files.length) {
      setFiles((list) => list.slice(0, -1));
    }
  }

  function addFiles(list: FileList | File[]) {
    const incoming = Array.from(list);
    if (incoming.length === 0) return;
    const room = Math.max(limits.maxAttachments - attachments.filter((item) => item.status !== "error").length, 0);
    const entries: DraftAttachment[] = incoming.map((file, index) => {
      const base = { key: `${Date.now()}-${index}-${file.name}`, name: file.name, size: file.size, type: file.type, progress: 0 };
      if (index >= room) return { ...base, status: "error", error: `Only ${limits.maxAttachments} files can be attached.` };
      if (file.size === 0) return { ...base, status: "error", error: "The file is empty." };
      if (file.size > limits.maxAttachmentBytes) return { ...base, status: "error", error: `Larger than ${formatSize(limits.maxAttachmentBytes)}.` };
      return { ...base, status: "uploading", preview: file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined };
    });
    setAttachments((current) => [...current, ...entries]);

    entries.forEach((entry, index) => {
      if (entry.status !== "uploading") return;
      const change = (patch: Partial<DraftAttachment>) =>
        setAttachments((current) => current.map((item) => (item.key === entry.key ? { ...item, ...patch } : item)));
      const upload = services.upload(incoming[index], (progress) => change({ progress }));
      cancels.current.set(entry.key, upload.cancel);
      upload.done
        .then((saved) => change({ status: "ready", progress: 1, id: saved.id, name: saved.name, findings: saved.findings }))
        .catch((reason: Error) => change({ status: "error", error: reason.message }))
        .finally(() => cancels.current.delete(entry.key));
    });
  }

  function removeAttachment(item: DraftAttachment) {
    cancels.current.get(item.key)?.();
    if (item.id) services.remove(item.id).catch(() => undefined);
    if (item.preview) URL.revokeObjectURL(item.preview);
    setAttachments((current) => current.filter((other) => other.key !== item.key));
  }

  /** Saves an uploaded file in the application's library, so the next story can pick it. */
  function keepAttachment(item: DraftAttachment) {
    if (!services.references || !app || !item.id) return;
    const title = window.prompt("What should it be called in the library?", item.name.replace(/\.[^.]+$/, ""));
    if (title === null) return;
    services.references.keep(app.id, item.id, title.trim()).then(
      () => setAttachments((current) => current.map((other) => (other.key === item.key ? { ...other, origin: "library" } : other))),
      (reason: Error) => window.alert(reason.message)
    );
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    if (event.clipboardData.files.length) {
      event.preventDefault();
      addFiles(event.clipboardData.files);
    }
  }

  const dropHandlers = {
    onDragEnter: (event: DragEvent) => {
      if (event.dataTransfer.types.includes("Files")) setDragging(true);
    },
    onDragOver: (event: DragEvent) => {
      if (event.dataTransfer.types.includes("Files")) {
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }
    },
    onDragLeave: (event: DragEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
    },
    onDrop: (event: DragEvent) => {
      if (!event.dataTransfer.files.length) return;
      event.preventDefault();
      setDragging(false);
      addFiles(event.dataTransfer.files);
    },
  };

  const notesId = `${ids}-notes`;
  // Typed or pasted notes are checked for secrets after a short pause, so the warning comes before the run does.
  const [noteFindings, setNoteFindings] = useState<SecretFinding[]>([]);
  const [secretMode, setSecretMode] = useState<"confirm" | "block" | "mask" | "off">("confirm");
  useEffect(() => {
    if (!services.scan || notes.trim().length < 8) {
      setNoteFindings([]);
      return;
    }
    let stale = false;
    const timer = window.setTimeout(() => {
      services.scan!(notes, app?.id).then(
        (result) => {
          if (stale) return;
          setNoteFindings(result.findings);
          setSecretMode(result.mode);
        },
        () => !stale && setNoteFindings([])
      );
    }, 600);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [notes, services, app?.id]);
  const mentionList = `${ids}-mention`;
  const pickerList = `${ids}-picker`;
  const nearLimit = notes.length > limits.maxNotesLength * 0.9;

  return (
    <div className={cx("relative space-y-5 rounded-lg transition", dragging && "ring-2 ring-brand-500 ring-offset-4 ring-offset-surface")} {...dropHandlers}>
      {dragging ? (
        <div className="pointer-events-none absolute -inset-2 z-30 flex items-center justify-center rounded-xl bg-brand-50/90 backdrop-blur-[1px]">
          <p className="flex items-center gap-2 text-sm font-semibold text-brand-700"><UploadIcon size={18} /> Drop to attach</p>
        </div>
      ) : null}

      <div>
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={notesId} className="field-label">Notes and instructions <span className="font-normal text-faint">(optional)</span></label>
          <MicButton label="Dictate notes" onText={(spoken) => setNotes(joinText(notes, spoken).slice(0, limits.maxNotesLength))} />
        </div>
        <div className="relative">
          <textarea
            id={notesId}
            ref={textarea}
            rows={4}
            className="input max-h-80 min-h-28 resize-none overflow-y-auto leading-relaxed"
            value={notes}
            maxLength={limits.maxNotesLength}
            onChange={(event) => {
              setNotes(event.target.value);
              window.requestAnimationFrame(refreshMention);
            }}
            onKeyDown={onNotesKeyDown}
            onKeyUp={(event) => {
              if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) refreshMention();
            }}
            onClick={refreshMention}
            onBlur={() => window.setTimeout(() => setMention(null), 120)}
            onPaste={onPaste}
            placeholder={`e.g. Reuse the existing pricing service instead of adding a new one. Keep the public API unchanged. The banner should match the attached screenshot.${canTag ? "\n\nType @ to tag a repository file." : ""}`}
            aria-describedby={`${notesId}-help`}
          />
          {mention ? (
            <FileResults
              id={mentionList}
              results={mentionSearch.results}
              manual={mentionManual}
              active={mentionActive}
              loading={mentionSearch.loading}
              error={mentionSearch.error}
              missing={mentionSearch.missing}
              query={mention.query}
              tagged={tagged}
              onPick={pickMention}
              onHover={setMentionActive}
            />
          ) : null}
        </div>
        <SecretWarning findings={noteFindings} mode={secretMode} />
        <div id={`${notesId}-help`} className="field-hint flex items-start justify-between gap-3">
          <span>
            Decisions, constraints, or anything the story leaves out.{canTag ? <> Type <kbd className="rounded border border-line bg-subtle px-1 font-mono text-[10px]">@</kbd> to tag a file;</> : null} paste or drop files to attach them.
          </span>
          <span className={cx("shrink-0 tabular-nums", nearLimit && "font-medium text-amber-600")}>
            {notes.length ? `${notes.length.toLocaleString()} / ${limits.maxNotesLength.toLocaleString()}` : ""}
          </span>
        </div>
      </div>

      <div>
        <div className="flex items-baseline justify-between">
          <p className="field-label" id={`${ids}-attach-label`}>Attachments</p>
          {attachments.length ? <span className="text-xs text-faint tabular-nums">{attachments.filter((item) => item.status !== "error").length} / {limits.maxAttachments}</span> : null}
        </div>
        <button
          type="button"
          onClick={() => fileInput.current?.click()}
          aria-describedby={`${ids}-attach-label`}
          className="mt-1.5 flex w-full items-center gap-3 rounded-lg border border-dashed border-line-strong bg-subtle/50 px-4 py-3.5 text-start transition hover:border-brand-500 hover:bg-brand-50/50"
        >
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-surface text-muted ring-1 ring-line"><PaperclipIcon size={16} /></span>
          <span className="min-w-0">
            <span className="block text-sm font-medium text-ink">Drop files here, or <span className="text-brand-600">browse</span></span>
            <span className="block text-xs text-muted">Specs, screenshots, logs, or sample data · up to {formatSize(limits.maxAttachmentBytes)} each</span>
          </span>
        </button>
        <input
          ref={fileInput}
          type="file"
          multiple
          accept={accept}
          className="sr-only"
          tabIndex={-1}
          onChange={(event) => {
            if (event.target.files) addFiles(event.target.files);
            event.target.value = "";
          }}
        />
        {services.references && app ? <ReferencesPicker app={app} services={services.references} attachments={attachments} limits={limits} setAttachments={setAttachments} /> : null}
        {attachments.length ? (
          <ul className="mt-2 space-y-1.5" aria-label="Files attached for the agent">
            {attachments.map((item) => (
              <AttachmentRow key={item.key} item={item} onRemove={() => removeAttachment(item)} onKeep={services.references && app && item.status === "ready" && item.id && !item.origin ? () => keepAttachment(item) : undefined} />
            ))}
          </ul>
        ) : null}
      </div>

      <div>
        <div className="flex items-baseline justify-between">
          <label htmlFor={`${ids}-picker-input`} className="field-label">Tagged files</label>
          {files.length ? <span className="text-xs text-faint tabular-nums">{files.length} / {limits.maxTaggedFiles}</span> : null}
        </div>
        <div className="relative">
          <span className="pointer-events-none absolute inset-y-0 start-3 mt-1.5 flex items-center text-faint"><SearchIcon size={14} /></span>
          <input
            id={`${ids}-picker-input`}
            ref={picker}
            className="input ps-8"
            value={pickerQuery}
            disabled={!canTag || atTagLimit}
            onChange={(event) => {
              setPickerQuery(event.target.value);
              setPickerOpen(true);
            }}
            onFocus={() => setPickerOpen(true)}
            onBlur={() => window.setTimeout(() => setPickerOpen(false), 120)}
            onKeyDown={onPickerKeyDown}
            placeholder={
              !canTag
                ? "Enter a story key first to search its repositories"
                : atTagLimit
                  ? `Up to ${limits.maxTaggedFiles} files can be tagged`
                  : `Search ${app!.name} files, e.g. price-service or src/routes`
            }
            autoComplete="off"
            spellCheck={false}
            role="combobox"
            aria-expanded={pickerOpen && canTag}
            aria-controls={pickerOpen ? pickerList : undefined}
            aria-activedescendant={pickerOpen && pickerOptions.length ? `${pickerList}-${pickerActive}` : undefined}
            aria-autocomplete="list"
            aria-describedby={`${ids}-picker-help`}
          />
          {pickerOpen && canTag ? (
            <FileResults
              id={pickerList}
              results={pickerSearch.results}
              manual={pickerManual}
              active={pickerActive}
              loading={pickerSearch.loading}
              error={pickerSearch.error}
              missing={pickerSearch.missing}
              query={pickerQuery}
              tagged={tagged}
              onPick={(file) => {
                tag(file);
                setPickerQuery("");
                picker.current?.focus();
              }}
              onHover={setPickerActive}
            />
          ) : null}
        </div>
        <p id={`${ids}-picker-help`} className="field-hint">Files the agent should read first and build on. Use repository/path to tag a file the story will add.</p>
        {files.length ? (
          <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Files tagged for the agent">
            {files.map((file) => (
              <li key={fileKey(file)} className={cx("inline-flex max-w-full items-center gap-1.5 rounded-md border py-0.5 pe-0.5 ps-2 text-xs", file.exists === false ? "border-dashed border-line-strong bg-surface" : "border-line bg-subtle")} title={file.exists === false ? "Not in the local checkout" : fileKey(file)}>
                <AtIcon size={11} className="shrink-0 text-brand-600" />
                <span className="min-w-0 truncate font-mono"><span className="text-faint">{file.repository}/</span><span className="text-ink">{file.path}</span></span>
                <button type="button" onClick={() => setFiles((list) => list.filter((item) => fileKey(item) !== fileKey(file)))} className="rounded p-0.5 text-faint hover:bg-line hover:text-ink" aria-label={`Remove ${fileKey(file)}`}>
                  <XIcon size={11} />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
