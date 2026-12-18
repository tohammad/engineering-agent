import { useEffect, useMemo, useState } from "react";

import { ApiError, PlannedComment, PrPostSelection, PrReview, postPrComments, previewPrPost } from "../../api";
import { cx, whenText } from "../../shared/lib";
import { SecretsDialog } from "../security/SecurityNotice";
import { Spinner } from "../../shared/ui/Icons";
import { MicButton } from "../voice/MicButton";
import { joinText } from "../voice/text";

const short = (text: string) => (text.length > 48 ? `${text.slice(0, 47)}…` : text);

/** A finding or question by its own words, since the report does not number them. */
export function itemLabel(review: PrReview, id: string) {
  if (id === "summary") return "the summary";
  const issue = id.startsWith("issue:") ? review.report?.issues[Number(id.slice(6))] : undefined;
  const question = id.startsWith("question:") ? review.report?.questions[Number(id.slice(9))] : undefined;
  return `“${short(issue?.title ?? question ?? id)}”`;
}

/**
 * Posts only what the reviewer chose. The reviewer can reword each finding and sees the comments exactly as they will
 * appear before anything is written to the pull request. A finding that was already posted is not posted again unless asked.
 */
export function PostComments({ token, review, picked, repost, onRepost, onChanged, onClear }: { token: string; review: PrReview; picked: Set<string>; repost: boolean; onRepost: (value: boolean) => void; onChanged: () => void; onClear: () => void }) {
  const [mode, setMode] = useState<"single" | "separate">("separate");
  const [summary, setSummary] = useState(false);
  const [note, setNote] = useState("");
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<PlannedComment[] | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [secretsStop, setSecretsStop] = useState<{ error: ApiError; retry: () => void } | null>(null);

  const issues = useMemo(() => [...picked].filter((id) => id.startsWith("issue:")).map((id) => Number(id.slice(6))).sort((a, b) => a - b), [picked]);
  const questions = useMemo(() => [...picked].filter((id) => id.startsWith("question:")).map((id) => Number(id.slice(9))).sort((a, b) => a - b), [picked]);
  const chosen = issues.length + questions.length;
  const defaults = review.commentDefaults ?? {};
  const selection = (extra: Partial<PrPostSelection> = {}): PrPostSelection => ({ id: review.id, issues, questions, summary, note, mode, edits: Object.fromEntries(Object.entries(edits).filter(([id, text]) => picked.has(id) && text.trim() && text.trim() !== (defaults[id] ?? "").trim())), repost, ...extra });
  const nothing = chosen === 0 && !summary && !note.trim();

  // The preview follows the choice, a moment after the last change, so it is always what would be posted.
  const key = JSON.stringify([issues, questions, summary, note, mode, edits, repost]);
  useEffect(() => {
    if (nothing) {
      setPreview(null);
      setPreviewError("");
      return;
    }
    const timer = window.setTimeout(() => {
      previewPrPost(token, selection()).then(
        (loaded) => {
          setPreview(loaded.comments);
          setPreviewError("");
        },
        (reason) => {
          setPreview(null);
          setPreviewError(reason instanceof Error ? reason.message : "The preview failed.");
        }
      );
    }, 350);
    return () => window.clearTimeout(timer);
    // The key stands for everything the selection is made from.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, token, nothing]);

  async function post(acknowledgeSecrets = false) {
    setBusy(true);
    setError("");
    setDone("");
    try {
      const result = await postPrComments(token, selection({ acknowledgeSecrets }));
      setDone(result.post.message);
      onClear();
      setEdits({});
      setNote("");
      onChanged();
    } catch (reason) {
      if (reason instanceof ApiError && (reason.payload.needsConfirmation || reason.payload.blocked)) setSecretsStop({ error: reason, retry: () => void post(true) });
      else setError(reason instanceof Error ? reason.message : "The comments could not be posted.");
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  const where = review.target.providerLabel;
  const earlier = review.posts ?? [];

  return (
    <section className="space-y-3 rounded-xl border border-line px-4 py-4" aria-labelledby="post-title">
      <SecretsDialog error={secretsStop?.error ?? null} onCancel={() => setSecretsStop(null)} onSendAnyway={() => { const retry = secretsStop?.retry; setSecretsStop(null); retry?.(); }} />
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="post-title" className="text-sm font-semibold text-ink">Post comments on {where}</h3>
        <p className="text-xs text-muted">{chosen ? `${issues.length} finding${issues.length === 1 ? "" : "s"} and ${questions.length} question${questions.length === 1 ? "" : "s"} chosen` : "Tick the findings and questions above that you want to post."}</p>
      </div>

      {earlier.length ? (
        <ul className="space-y-0.5 text-xs text-muted">
          {earlier.map((post, index) => <li key={index}>{whenText(post.at)}: {post.by} posted {post.items.map((id) => itemLabel(review, id)).join(", ") || "nothing"}{post.failed ? ` (${post.failed} did not go through)` : ""}.</li>)}
        </ul>
      ) : null}

      <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
        <label className="flex items-start gap-2"><input type="radio" name="post-mode" className="mt-1" checked={mode === "single"} onChange={() => setMode("single")} /><span>One comment<span className="block text-xs text-muted">Everything chosen, together.</span></span></label>
        <label className="flex items-start gap-2"><input type="radio" name="post-mode" className="mt-1" checked={mode === "separate"} onChange={() => setMode("separate")} /><span>A comment for each finding<span className="block text-xs text-muted">On its line of the diff, where {where} allows it.</span></span></label>
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={summary} onChange={(event) => setSummary(event.target.checked)} />Start with the rating and the summary</label>
      <div className="flex items-center gap-2">
        <input className="input min-w-0 flex-1" value={note} onChange={(event) => setNote(event.target.value)} placeholder="Your own words at the top (optional)" maxLength={2000} aria-label="Your own words at the top" />
        <MicButton label="Dictate your note" onText={(spoken) => setNote((current) => joinText(current, spoken).slice(0, 2000))} />
      </div>

      {chosen ? (
        <details className="rounded-lg border border-line">
          <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-ink">Reword what is posted</summary>
          <div className="space-y-2 border-t border-line px-3 py-3">
            {[...issues.map((n) => `issue:${n}`), ...questions.map((n) => `question:${n}`)].map((id) => (
              <label key={id} className="block text-xs text-muted">
                <span className="font-medium text-ink">{itemLabel(review, id)}</span>
                <textarea className="input mt-1 font-mono text-[12px]" rows={id.startsWith("issue:") ? 4 : 2} value={edits[id] ?? defaults[id] ?? ""} onChange={(event) => setEdits((current) => ({ ...current, [id]: event.target.value }))} maxLength={4000} />
              </label>
            ))}
          </div>
        </details>
      ) : null}

      {previewError ? <p role="alert" className="text-sm text-red-700 dark:text-red-400">{previewError}</p> : null}
      {preview ? (
        <div className="space-y-2">
          <p className="text-xs font-medium text-ink">This is what will be posted ({preview.length} comment{preview.length === 1 ? "" : "s"}):</p>
          {preview.map((comment, index) => (
            <div key={index} className="rounded-lg bg-subtle px-3 py-2">
              {comment.anchor ? <p className="mb-1 font-mono text-[11px] text-faint">on {comment.anchor.path}:{comment.anchor.line}</p> : null}
              <pre className="whitespace-pre-wrap break-words font-sans text-[13px] leading-relaxed text-ink">{comment.markdown}</pre>
            </div>
          ))}
        </div>
      ) : null}

      {error ? <p role="alert" className="text-sm text-red-700 dark:text-red-400">{error}</p> : null}
      {done ? <p className="text-sm text-emerald-700 dark:text-emerald-400">{done}</p> : null}

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={cx("btn btn-primary", busy && "opacity-70")} disabled={busy || nothing || Boolean(previewError) || !preview} onClick={() => void post()}>
          {busy ? <Spinner size={14} /> : null}{busy ? "Posting…" : `Post ${preview ? preview.length : ""} comment${preview?.length === 1 ? "" : "s"} on ${where}`}
        </button>
        {chosen ? <button type="button" className="btn btn-ghost" onClick={onClear}>Clear choice</button> : null}
        <label className="ms-auto flex items-center gap-2 text-xs text-muted"><input type="checkbox" checked={repost} onChange={(event) => onRepost(event.target.checked)} />Allow posting ones already posted</label>
      </div>
      <p className="text-xs text-faint">Comments are posted with the agent's own account on the host, and everyone on the pull request will see them. Your name is kept in the record here.</p>
    </section>
  );
}
