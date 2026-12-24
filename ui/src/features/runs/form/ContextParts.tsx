import { useEffect, useState } from "react";
import { CatalogApplication, TaggedFile } from "../../../api";
import { FindingsList } from "../../security/SecurityNotice";
import { cx } from "../../../shared/lib";
import { AlertIcon, FileCodeIcon, FileIcon, ImageIcon, Spinner, XIcon } from "../../../shared/ui/Icons";
import { ContextServices, DraftAttachment, formatSize } from "./context-types";

export const fileKey = (file: TaggedFile) => `${file.repository}/${file.path}`;

export const accept = ".md,.txt,.pdf,.png,.jpg,.jpeg,.gif,.webp,.svg,.json,.yaml,.yml,.csv,.log,.xml,.html,.sql,.feature,.diff,.patch,.docx,.xlsx,.ts,.tsx,.js,.java,.py,.go";

/** Searches the application's repositories, debounced; stale requests are cancelled. */
export function useFileSearch(services: ContextServices, application: string | undefined, query: string, enabled: boolean) {
  const [state, setState] = useState<{ results: TaggedFile[]; missing: string[]; loading: boolean; error: string }>({ results: [], missing: [], loading: false, error: "" });
  useEffect(() => {
    if (!enabled || !application) {
      setState({ results: [], missing: [], loading: false, error: "" });
      return;
    }
    const controller = new AbortController();
    setState((current) => ({ ...current, loading: true }));
    const timer = window.setTimeout(() => {
      services
        .search(application, query, controller.signal)
        .then((payload) => setState({ results: payload.files, missing: payload.missing, loading: false, error: "" }))
        .catch((reason: Error) => {
          if (!controller.signal.aborted) setState({ results: [], missing: [], loading: false, error: reason.message });
        });
    }, 150);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [services, application, query, enabled]);
  return state;
}

/** A path typed as repository/path that search did not find, offered so a file the story adds can still be tagged. */
export function manualOption(app: CatalogApplication | null, query: string, results: TaggedFile[]): TaggedFile | null {
  const match = /^([^/\s]+)\/(\S+)$/.exec(query.trim());
  if (!app || !match || !app.repositories.includes(match[1]) || match[2].split("/").includes("..")) return null;
  const option = { repository: match[1], path: match[2], exists: false };
  return results.some((item) => fileKey(item) === fileKey(option)) ? null : option;
}

export function FileResults({ id, results, manual, active, loading, error, missing, query, tagged, onPick, onHover }: {
  id: string;
  results: TaggedFile[];
  manual: TaggedFile | null;
  active: number;
  loading: boolean;
  error: string;
  missing: string[];
  query: string;
  tagged: Set<string>;
  onPick: (file: TaggedFile) => void;
  onHover: (index: number) => void;
}) {
  const options = manual ? [...results, manual] : results;
  return (
    <div className="absolute inset-x-0 top-full z-20 mt-1 overflow-hidden rounded-lg border border-line bg-surface shadow-lg shadow-black/10">
      <ul id={id} role="listbox" className="scrollbar-thin max-h-64 overflow-y-auto py-1">
        {options.map((file, index) => {
          const slash = file.path.lastIndexOf("/");
          const isTagged = tagged.has(fileKey(file));
          return (
            <li
              key={fileKey(file)}
              id={`${id}-${index}`}
              role="option"
              aria-selected={index === active}
              onMouseDown={(event) => {
                event.preventDefault();
                onPick(file);
              }}
              onMouseEnter={() => onHover(index)}
              className={cx("flex cursor-pointer items-center gap-2.5 px-3 py-1.5 text-sm", index === active ? "bg-brand-50 text-ink" : "text-ink")}
            >
              <FileCodeIcon size={14} className="shrink-0 text-faint" />
              <span className="min-w-0 flex-1 truncate">
                {file === manual ? <span className="text-muted">Tag new file </span> : null}
                <span className="font-medium">{file.path.slice(slash + 1)}</span>
                {slash > 0 ? <span className="ms-1.5 text-xs text-faint">{file.path.slice(0, slash)}</span> : null}
              </span>
              {isTagged ? <span className="text-[10px] font-medium text-brand-600">Tagged</span> : null}
              <span className="chip shrink-0 px-1.5 py-0 font-mono text-[10px]">{file.repository}</span>
            </li>
          );
        })}
      </ul>
      {loading && options.length === 0 ? (
        <p className="flex items-center gap-2 px-3 py-2.5 text-xs text-muted"><Spinner size={12} /> Searching repositories…</p>
      ) : null}
      {!loading && options.length === 0 ? (
        <p className="px-3 py-2.5 text-xs text-muted">
          {error || (query ? `No files match "${query}". Type repository/path to tag a file that does not exist yet.` : "Start typing a file or folder name.")}
        </p>
      ) : null}
      {missing.length ? (
        <p className="border-t border-line bg-subtle/70 px-3 py-1.5 text-[11px] text-faint">Not checked out on the server, so not searched: {missing.join(", ")}</p>
      ) : null}
    </div>
  );
}

export function mentionAt(text: string, caret: number) {
  const match = /(^|\s)@([^\s@]*)$/.exec(text.slice(0, caret));
  return match ? { start: caret - match[2].length - 1, query: match[2] } : null;
}

export function AttachmentRow({ item, onRemove, onKeep }: { item: DraftAttachment; onRemove: () => void; onKeep?: () => void }) {
  const ext = item.name.includes(".") ? item.name.split(".").pop()!.slice(0, 4).toUpperCase() : "";
  const isImage = item.type.startsWith("image/");
  return (
    <li className={cx("flex items-center gap-3 rounded-lg border bg-surface px-2.5 py-2", item.status === "error" ? "border-red-200 dark:border-red-900" : "border-line")}>
      <span className="relative flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-md bg-subtle text-faint ring-1 ring-line">
        {item.preview ? <img src={item.preview} alt="" className="size-full object-cover" /> : isImage ? <ImageIcon size={16} /> : <FileIcon size={16} />}
        {!item.preview && ext ? <span className="absolute bottom-0 inset-x-0 bg-surface/80 text-center text-[8px] font-semibold leading-3 text-muted">{ext}</span> : null}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-ink" title={item.name}>{item.name}</span>
        {item.status === "uploading" ? (
          <span className="mt-1 flex items-center gap-2">
            <span className="h-1 flex-1 overflow-hidden rounded-full bg-line">
              <span className="block h-full rounded-full bg-brand-500 transition-[width]" style={{ width: `${Math.round(item.progress * 100)}%` }} />
            </span>
            <span className="text-[11px] text-muted tabular-nums">{Math.round(item.progress * 100)}%</span>
          </span>
        ) : item.status === "error" ? (
          <span className="flex items-center gap-1 text-xs text-red-600 dark:text-red-400"><AlertIcon size={11} />{item.error}</span>
        ) : (
          <span className="block text-xs text-muted">{formatSize(item.size)}{item.origin === "library" ? " · from the library" : item.origin === "link" ? " · from a link" : ""}{onKeep ? <> · <button type="button" className="underline hover:text-ink" onClick={onKeep}>Keep in library</button></> : null}</span>
        )}
        {item.findings?.length ? (
          <span className="mt-1 block rounded-md bg-red-50 px-2 py-1 text-red-800 dark:bg-red-950/40 dark:text-red-200">
            <span className="flex items-center gap-1 text-xs font-medium"><AlertIcon size={11} />Looks like it contains a secret or personal data</span>
            <FindingsList findings={item.findings} compact />
          </span>
        ) : null}
      </span>
      <button type="button" onClick={onRemove} className="btn btn-ghost shrink-0 px-1.5 py-1" aria-label={item.status === "uploading" ? `Cancel upload of ${item.name}` : `Remove ${item.name}`}>
        <XIcon size={14} />
      </button>
    </li>
  );
}
