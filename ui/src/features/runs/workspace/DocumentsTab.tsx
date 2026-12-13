import { useEffect, useState } from "react";
import { StoryDocument, listDocuments, loadDocument, readToken } from "../../../api";
import { FileIcon, Spinner } from "../../../shared/ui/Icons";
import { Markdown } from "../../../shared/ui/Markdown";

/** The markdown documents the agent wrote for this story, to read here instead of in a folder. */
export function DocumentsPanel({ storyKey, live }: { storyKey: string; live: boolean }) {
  const [documents, setDocuments] = useState<StoryDocument[] | null>(null);
  const [openId, setOpenId] = useState("");
  const [text, setText] = useState<{ markdown: string; truncated: boolean } | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let stop = false;
    const load = () => listDocuments(readToken(), storyKey).then((result) => !stop && setDocuments(result.documents)).catch((reason) => !stop && setError(reason instanceof Error ? reason.message : "The documents could not be loaded."));
    void load();
    // A run still writing documents shows new ones as they appear.
    const timer = live ? window.setInterval(() => void load(), 8000) : undefined;
    return () => {
      stop = true;
      if (timer) window.clearInterval(timer);
    };
  }, [storyKey, live]);

  useEffect(() => {
    setOpenId("");
    setText(null);
  }, [storyKey]);

  useEffect(() => {
    if (!documents?.length) return;
    if (!openId || !documents.some((item) => item.id === openId)) setOpenId(documents[0].id);
  }, [documents, openId]);

  useEffect(() => {
    if (!openId) return;
    let stop = false;
    setText(null);
    loadDocument(readToken(), storyKey, openId).then((result) => !stop && setText(result)).catch((reason) => !stop && setError(reason instanceof Error ? reason.message : "The document could not be loaded."));
    return () => {
      stop = true;
    };
  }, [storyKey, openId]);

  if (error && !documents) return <p className="p-6 text-sm text-muted">{error}</p>;
  if (!documents) return <div className="flex items-center justify-center gap-2 py-20 text-sm text-muted"><Spinner size={15} /> Loading documents…</div>;
  if (!documents.length) {
    return (
      <div className="flex flex-col items-center px-6 py-16 text-center">
        <span className="flex size-11 items-center justify-center rounded-xl bg-subtle text-muted ring-1 ring-line"><FileIcon size={20} /></span>
        <p className="mt-3 text-sm font-semibold">No documents yet</p>
        <p className="mt-1 max-w-sm text-xs text-muted">The impact analysis, root cause report, sub-tasks, test plan and pull request text the agent writes for this story appear here.</p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3 p-3 sm:p-4 md:flex-row">
      <ul className="flex shrink-0 flex-row flex-wrap gap-1 md:w-56 md:flex-col" role="tablist" aria-label="Documents">
        {documents.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              role="tab"
              aria-selected={openId === item.id}
              onClick={() => setOpenId(item.id)}
              className={`w-full rounded-lg px-2.5 py-1.5 text-left text-xs ${openId === item.id ? "bg-ink text-surface" : "text-muted hover:bg-subtle hover:text-ink"}`}
            >
              <span className="block font-medium">{item.title}</span>
              <span className="block opacity-70">{new Date(item.updatedAt).toLocaleString()}</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="min-w-0 flex-1">
        {documents.find((item) => item.id === openId) ? <p className="mb-2 break-all font-mono text-[11px] text-faint">{documents.find((item) => item.id === openId)!.file}</p> : null}
        {text ? (
          <div className="max-h-[70vh] overflow-y-auto rounded-xl border border-line bg-surface p-4">
            <Markdown text={text.markdown} className="text-[13px]" />
            {text.truncated ? <p className="mt-3 text-xs text-faint">The rest of this document is cut: it is very long. Open the file to read it all.</p> : null}
          </div>
        ) : (
          <div className="flex items-center gap-2 py-10 text-sm text-muted"><Spinner size={15} /> Loading…</div>
        )}
      </div>
    </div>
  );
}
