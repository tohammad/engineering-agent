import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, ApplyKind, RunChat, RunChatMessage, applyRunChat, loadRunChat, readToken, sendRunChat } from "../../../api";
import { RunView, cx } from "../../../shared/lib";
import { AttachComposer } from "../../../shared/ui/AttachComposer";
import { InfoIcon, PaperclipIcon, Spinner } from "../../../shared/ui/Icons";
import { Markdown } from "../../../shared/ui/Markdown";
import { SecretsDialog } from "../../security/SecurityNotice";

const time = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

const starters = [
  "Walk me through the approach you plan to take.",
  "What are the risks of this plan?",
  "What would you do differently, and why?",
  "Which files will this touch?",
];

const applyText: Record<ApplyKind, { label: string; title: string; confirm: (chat: RunChat) => string }> = {
  guidance: { label: "Keep as guidance", title: "Saved with the run, so every later stage follows it. Nothing restarts.", confirm: () => "" },
  plan: {
    label: "Revise the plan",
    title: "The planning stage redoes the impact analysis with this, then the run stops for your approval again.",
    confirm: (chat) => `The plan is redone with this. ${chat.active ? "The stage that is going now is stopped. " : ""}The run then stops for your approval again before anything is built.`,
  },
  development: {
    label: "Change the code",
    title: "The same coder session goes back to the development stage and makes this change.",
    confirm: (chat) => `The coder goes back to the development stage and makes this change. ${chat.active ? "The stage that is going now is stopped first. " : ""}${chat.laterStagesRerun ? "The tests and the pull request run again after it." : ""}`,
  },
};

/**
 * Talking a run through with the agent. Before it is built: check the approach, ask why, push back, then approve. While or after
 * it is built: say what to tweak. The agent here only reads and answers. What is agreed is sent on with a button, so nothing changes by accident.
 */
export function ChatPanel({ view, onApprove }: { view: RunView; onApprove: (view: RunView) => void }) {
  const token = readToken();
  const [chat, setChat] = useState<RunChat | null>(null);
  const [error, setError] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const known = useRef(0);

  const refresh = useCallback(async () => {
    try {
      setChat(await loadRunChat(token, view.id));
      setError("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The chat could not be loaded.");
    }
  }, [token, view.id]);

  useEffect(() => {
    setChat(null);
    void refresh();
  }, [refresh]);

  // Follow an answer being written, and a run that is moving, so the status line stays true.
  const busy = chat?.messages.some((item) => item.status === "running") ?? false;
  const going = view.status === "running";
  useEffect(() => {
    if (!busy && !going) return;
    const timer = window.setInterval(() => void refresh(), 2500);
    return () => window.clearInterval(timer);
  }, [busy, going, refresh]);

  // New messages scroll into view.
  useEffect(() => {
    const count = chat?.messages.length ?? 0;
    if (count > known.current) end.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    known.current = count;
  }, [chat?.messages.length]);

  async function say(text: string, attachments: string[] = [], acknowledgeSecrets = false) {
    await sendRunChat(token, { id: view.id, text, attachments, acknowledgeSecrets });
    await refresh();
  }

  if (!chat) return <div className="flex items-center justify-center gap-2 py-20 text-sm text-muted">{error ? <span role="alert" className="text-red-700 dark:text-red-400">{error}</span> : <><Spinner size={15} /> Opening the chat…</>}</div>;

  return (
    <div className="space-y-4 p-3 sm:p-4">
      <div className="space-y-2 rounded-lg border border-line bg-subtle/60 px-4 py-3">
        <p className="text-sm text-ink">{chat.status}</p>
        {chat.waitingForApproval ? (
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className="btn btn-primary" onClick={() => onApprove(view)}>Approve and implement</button>
            <span className="text-xs text-muted">Happy with the approach? Approve. Not yet? Keep talking, and revise the plan from the replies below.</span>
          </div>
        ) : (
          <p className="text-xs leading-relaxed text-muted">
            {going ? "It is working now. Say what to tweak: you can keep it as guidance, or stop the stage and have it redone." : "Ask about the work so far, or say what to change. Nothing changes until you press one of the buttons under a reply."}
          </p>
        )}
      </div>

      {chat.messages.length === 0 ? (
        <div className="space-y-2">
          <p className="text-sm text-muted">Start with a question, or pick one:</p>
          <ul className="flex flex-wrap gap-2">
            {starters.map((starter) => (
              <li key={starter}>
                <button type="button" className="chip hover:bg-subtle" onClick={() => void say(starter).catch((reason) => setError(reason instanceof Error ? reason.message : "It could not be sent."))}>{starter}</button>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <ol className="space-y-5">
          {chat.messages.map((message) => <Turn key={message.id} chat={chat} message={message} runId={view.id} token={token} onChanged={() => void refresh()} />)}
        </ol>
      )}
      <div ref={end} />
      {error ? <p role="alert" className="flex items-start gap-2 text-sm text-red-700 dark:text-red-400"><InfoIcon size={15} className="mt-0.5 shrink-0" />{error}</p> : null}

      <AttachComposer
        token={token}
        id={`run-chat-${view.id}`}
        waiting={busy}
        waitingPlaceholder="Waiting for the answer to your last message…"
        placeholder={chat.waitingForApproval ? "For example: Why a new table and not a column? Can we reuse the existing audit helper? Here is the design: does the plan cover it?" : "For example: Also handle the empty state. This button should match the screenshot."}
        sendLabel="Send"
        onSend={({ text, attachments, acknowledgeSecrets }) => say(text, attachments, acknowledgeSecrets)}
      />
    </div>
  );
}

function Turn({ chat, message, runId, token, onChanged }: { chat: RunChat; message: RunChatMessage; runId: string; token: string; onChanged: () => void }) {
  const [includeAnswer, setIncludeAnswer] = useState(true);
  const [confirming, setConfirming] = useState<ApplyKind | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [secretsStop, setSecretsStop] = useState<{ error: ApiError; retry: () => void } | null>(null);

  async function apply(kind: ApplyKind, acknowledgeSecrets = false) {
    setWorking(true);
    setError("");
    try {
      await applyRunChat(token, { id: runId, messageId: message.id, kind, includeAnswer, acknowledgeSecrets });
      setConfirming(null);
      onChanged();
    } catch (reason) {
      if (reason instanceof ApiError && (reason.payload.needsConfirmation || reason.payload.blocked)) setSecretsStop({ error: reason, retry: () => void apply(kind, true) });
      else setError(reason instanceof Error ? reason.message : "It could not be applied.");
    } finally {
      setWorking(false);
    }
  }

  const options: ApplyKind[] = ["guidance", ...(chat.canRevisePlan ? ["plan" as const] : []), ...(chat.canChangeCode ? ["development" as const] : [])];
  return (
    <li className="space-y-2">
      <div className="ms-auto max-w-[85%] rounded-lg bg-brand-50 px-3 py-2 dark:bg-brand-950/30">
        <p className="text-[11px] text-muted">{message.by} · {time(message.at)}</p>
        <p className="mt-0.5 whitespace-pre-wrap text-sm text-ink">{message.text}</p>
        {message.files.length ? (
          <ul className="mt-1.5 flex flex-wrap gap-1.5">
            {message.files.map((file) => <li key={file.name} className="chip px-1.5 py-0 text-[11px]"><PaperclipIcon size={11} className="me-1 inline" />{file.name}</li>)}
          </ul>
        ) : null}
      </div>

      {message.status === "running" ? (
        <p className="flex items-center gap-2 text-sm text-muted" role="status"><Spinner size={14} />Reading the plan and the code{message.files.length ? " and your files" : ""}…</p>
      ) : message.status === "failed" ? (
        <p role="alert" className="flex items-start gap-2 text-sm text-red-700 dark:text-red-300"><InfoIcon size={15} className="mt-0.5 shrink-0" />{message.error ?? "It could not be answered."} Send it again.</p>
      ) : (
        <div className="max-w-[92%] space-y-2 rounded-lg border border-line bg-surface px-3 py-2.5">
          <Markdown text={message.answer ?? ""} />
          {message.applied?.length ? (
            <p className="flex flex-wrap gap-1.5 text-[11px] text-muted">
              {message.applied.map((item, index) => <span key={index} className="chip px-1.5 py-0">{applyText[item.kind].label} · {time(item.at)}</span>)}
            </p>
          ) : null}
          <div className="space-y-2 border-t border-line pt-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-muted">Send this on:</span>
              {options.map((kind) => (
                <button key={kind} type="button" title={applyText[kind].title} className={cx("btn btn-ghost px-2 py-1 text-xs", confirming === kind && "bg-subtle")} disabled={working} onClick={() => (kind === "guidance" ? void apply(kind) : setConfirming(confirming === kind ? null : kind))}>
                  {applyText[kind].label}
                </button>
              ))}
              <label className="ms-auto flex cursor-pointer items-center gap-1.5 text-[11px] text-muted">
                <input type="checkbox" className="size-3.5 rounded border-line-strong" checked={includeAnswer} onChange={(event) => setIncludeAnswer(event.target.checked)} />
                Include this answer
              </label>
            </div>
            {confirming ? (
              <div className="flex flex-wrap items-center gap-2 rounded-md bg-subtle px-3 py-2 text-xs text-ink" role="group" aria-label="Confirm">
                <span className="min-w-0 flex-1">{applyText[confirming].confirm(chat)}</span>
                <button type="button" className="btn btn-primary px-3 py-1 text-xs" disabled={working} onClick={() => void apply(confirming)}>{working ? <Spinner size={13} /> : null}Do it</button>
                <button type="button" className="btn btn-ghost px-2 py-1 text-xs" disabled={working} onClick={() => setConfirming(null)}>Cancel</button>
              </div>
            ) : null}
            {error ? <p role="alert" className="flex items-start gap-2 text-xs text-red-700 dark:text-red-300"><InfoIcon size={13} className="mt-0.5 shrink-0" />{error}</p> : null}
          </div>
        </div>
      )}
      <SecretsDialog error={secretsStop?.error ?? null} onCancel={() => setSecretsStop(null)} onSendAnyway={() => { const retry = secretsStop?.retry; setSecretsStop(null); retry?.(); }} />
    </li>
  );
}
