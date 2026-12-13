import { PrReview, ReviewMessage, askAboutReview } from "../../api";
import { AttachComposer } from "../../shared/ui/AttachComposer";
import { InfoIcon, PaperclipIcon, Spinner } from "../../shared/ui/Icons";
import { Markdown } from "../../shared/ui/Markdown";

const time = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/**
 * Questions about a finished review. The reviewer reads the report, and where something is unclear asks the agent, with a
 * screenshot or design to refer to when it is a UI change. Answers are kept with the review. Nothing here is posted on the pull request.
 */
export function AskAboutReview({ token, review, onChanged }: { token: string; review: PrReview; onChanged: () => void }) {
  const thread = review.thread ?? [];
  const waiting = thread.some((item) => item.status === "running");
  return (
    <section className="space-y-3 rounded-lg border border-line px-4 py-4" aria-label="Ask about this review">
      <div>
        <h3 className="text-sm font-semibold text-ink">Not clear? Ask about it</h3>
        <p className="mt-0.5 text-xs leading-relaxed text-muted">Ask why something was flagged, what a finding means, or whether the change matches a design. For a UI change, attach the screenshot or design you are comparing it with. The answer stays with this review. Nothing is posted on the pull request.</p>
      </div>
      {thread.length ? <ol className="space-y-4">{thread.map((item) => <Exchange key={item.id} item={item} />)}</ol> : null}
      <AttachComposer
        token={token}
        id={`ask-${review.id}`}
        waiting={waiting}
        waitingPlaceholder="Waiting for the answer to your last question…"
        placeholder="For example: Does the empty state match the design I attached? Why is finding 2 a blocker?"
        sendLabel="Ask"
        onSend={async ({ text, attachments, acknowledgeSecrets }) => {
          await askAboutReview(token, { id: review.id, question: text, attachments, acknowledgeSecrets });
          onChanged();
        }}
      />
    </section>
  );
}

function Exchange({ item }: { item: ReviewMessage }) {
  return (
    <li className="space-y-2">
      <div className="rounded-lg bg-subtle px-3 py-2">
        <p className="text-[11px] text-muted">{item.by} · {time(item.at)}</p>
        <p className="mt-0.5 whitespace-pre-wrap text-sm text-ink">{item.question}</p>
        {item.files.length ? (
          <ul className="mt-1.5 flex flex-wrap gap-1.5">
            {item.files.map((file) => <li key={file.name} className="chip px-1.5 py-0 text-[11px]"><PaperclipIcon size={11} className="me-1 inline" />{file.name}</li>)}
          </ul>
        ) : null}
      </div>
      {item.status === "running" ? (
        <p className="flex items-center gap-2 ps-3 text-sm text-muted" role="status"><Spinner size={14} />Reading the code{item.files.length ? " and your files" : ""}…</p>
      ) : item.status === "failed" ? (
        <p role="alert" className="flex items-start gap-2 ps-3 text-sm text-red-700 dark:text-red-300"><InfoIcon size={15} className="mt-0.5 shrink-0" />{item.error ?? "It could not be answered."} Ask again.</p>
      ) : (
        <div className="border-s-2 border-brand-300 ps-3 dark:border-brand-800"><Markdown text={item.answer ?? ""} /></div>
      )}
    </li>
  );
}
