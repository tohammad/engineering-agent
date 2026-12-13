import { KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";

import { cx } from "../../shared/lib";
import { CommandContext, Intent, Suggestion, commandHelp, parseCommand, suggest } from "./commands";
import { Listening, assistantShortcut, startListening } from "./speech";
import { normalizeKeys } from "./text";
import { InfoIcon, MicIcon, SearchIcon, SparklesIcon, StopIcon } from "../../shared/ui/Icons";
import { useVoice } from "./VoiceProvider";

export interface IntentResult {
  /** What happened, in words, shown under the box (and spoken when the command was spoken). */
  message?: string;
  /** Close the assistant: the person has gone where they asked. */
  close?: boolean;
}

interface Props {
  open: boolean;
  /** Start listening as soon as it opens (the microphone button was pressed). */
  listenOnOpen: boolean;
  ctx: CommandContext;
  /** The issue key prefixes of this installation, so "abc 123" is heard as ABC-123. */
  prefixes: string[];
  onClose: () => void;
  onIntent: (intent: Intent) => IntentResult;
}

/**
 * One place to say or type what you want. It shows what it understood before anything changes, offers what matches while you
 * type, and lists what can be said so nobody has to guess. A command only goes somewhere or fills in a form: starting,
 * posting, or deploying is always a click.
 */
export function Assistant({ open, listenOnOpen, ctx, prefixes, onClose, onIntent }: Props) {
  const voice = useVoice();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [feedback, setFeedback] = useState<{ text: string; tone: "ok" | "miss" } | null>(null);
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const [micProblem, setMicProblem] = useState("");
  const [help, setHelp] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const session = useRef<Listening | null>(null);
  const shortcut = assistantShortcut();

  const suggestions = useMemo(() => suggest(query, ctx), [query, ctx]);
  useEffect(() => setActive(0), [query]);

  function stopListening() {
    session.current?.stop();
  }

  function run(intent: Intent, spoken: boolean) {
    if (intent.type === "help") {
      setHelp(true);
      setFeedback(null);
      return;
    }
    const result = onIntent(intent);
    if (result.message) {
      setFeedback({ text: result.message, tone: "ok" });
      // A spoken command is answered aloud, so a hands-free person is not left looking at the screen.
      if (spoken && voice.caps.readAloud) voice.speak(result.message);
    }
    if (result.close) onClose();
  }

  function runText(text: string, spoken: boolean) {
    const line = normalizeKeys(text, prefixes);
    const intent = parseCommand(line, ctx);
    if (intent.type === "unknown") {
      const miss = `I did not understand “${text.trim()}”. Try “start story ${ctx.keyExample}”, “what's running”, or ask what you can say.`;
      setFeedback({ text: miss, tone: "miss" });
      if (spoken && voice.caps.readAloud) voice.speak("Sorry, I did not understand that. Ask what you can say, to hear the options.");
      return;
    }
    run(intent, spoken);
  }

  async function listen() {
    if (listening) return stopListening();
    setMicProblem("");
    if (!(await voice.ensureConsent())) return;
    voice.stop();
    setListening(true);
    setFeedback(null);
    session.current = startListening(voice.prefs.language, {
      onInterim: (text) => {
        setInterim(text);
        setQuery(text);
      },
      onFinal: (text) => {
        if (!text.trim()) return;
        setQuery(text);
        session.current?.stop();
        runText(text, true);
      },
      onEnd: () => {
        setListening(false);
        setInterim("");
        session.current = null;
      },
      onError: setMicProblem,
    });
  }

  // Opening resets it, and the microphone button starts listening at once.
  useEffect(() => {
    if (!open) {
      stopListening();
      return;
    }
    setQuery("");
    setFeedback(null);
    setHelp(false);
    setMicProblem("");
    window.setTimeout(() => input.current?.focus(), 0);
    if (listenOnOpen && voice.caps.dictation) void listen();
    // Only when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Escape closes it wherever focus is, unless a dialog on top of it (voice settings) is open: that one closes first.
  useEffect(() => {
    if (!open) return;
    const close = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || document.querySelector('[aria-modal="true"]:not([aria-label="Assistant"])')) return;
      onClose();
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open, onClose]);

  if (!open) return null;

  function choose(item: Suggestion) {
    if (item.fill) {
      setQuery(item.fill);
      input.current?.focus();
      return;
    }
    if (item.intent) run(item.intent, false);
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => Math.min(index + 1, Math.max(suggestions.length - 1, 0)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => Math.max(index - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const typedLine = query.trim();
      const pick = suggestions[active];
      // What was typed is run as typed when it is a whole command; otherwise the highlighted suggestion is.
      if (typedLine && pick?.intent && parseCommand(normalizeKeys(typedLine, prefixes), ctx).type !== "unknown") choose(pick);
      else if (pick && !typedLine) choose(pick);
      else if (typedLine) runText(typedLine, false);
    }
  }

  const groups = [...new Set(commandHelp(ctx).map((item) => item.group))];

  return (
    <div className="fixed inset-0 z-50 bg-black/40 p-3 pt-[10vh] sm:p-4 sm:pt-[12vh]" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Assistant" className="mx-auto flex max-h-[76dvh] w-full max-w-xl flex-col overflow-hidden rounded-2xl bg-surface shadow-2xl ring-1 ring-line">
        <div className="flex items-center gap-2 border-b border-line px-3 py-2.5">
          <SearchIcon size={16} className="shrink-0 text-faint" />
          <input
            ref={input}
            className="min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-faint"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setFeedback(null);
              setHelp(false);
            }}
            onKeyDown={onKeyDown}
            placeholder={listening ? "Listening… speak now" : `Type or say what you want, e.g. start story ${ctx.keyExample}`}
            aria-label="Type or say what you want"
            autoComplete="off"
            spellCheck={false}
            role="combobox"
            aria-expanded={suggestions.length > 0}
            aria-controls="assistant-suggestions"
            aria-activedescendant={suggestions.length ? `assistant-option-${active}` : undefined}
          />
          {voice.caps.dictation ? (
            <button type="button" onClick={() => void listen()} aria-pressed={listening} aria-label={listening ? "Stop listening" : "Speak a command"} title={listening ? "Stop" : "Speak a command"} className={cx("inline-flex size-9 shrink-0 items-center justify-center rounded-full border transition", listening ? "animate-pulse-soft border-red-500 bg-red-500 text-white" : "border-line text-muted hover:border-brand-500 hover:text-brand-700")}>
              {listening ? <StopIcon size={14} /> : <MicIcon size={16} />}
            </button>
          ) : null}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto" aria-live="polite">
          {micProblem ? <p role="alert" className="flex items-start gap-2 bg-amber-50 px-4 py-2.5 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200"><InfoIcon size={14} className="mt-0.5 shrink-0" />{micProblem}</p> : null}
          {listening && interim ? <p className="px-4 py-2.5 text-sm text-muted">Hearing: “{interim}”</p> : null}
          {feedback ? <p className={cx("flex items-start gap-2 px-4 py-2.5 text-sm", feedback.tone === "ok" ? "bg-emerald-50 text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200" : "bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200")}><SparklesIcon size={14} className="mt-0.5 shrink-0" />{feedback.text}</p> : null}

          {help || (!query.trim() && !feedback && !listening) ? (
            <div className="space-y-3 px-4 py-3">
              {!query.trim() ? (
                <ul id="assistant-suggestions" role="listbox" className="-mx-2 space-y-0.5">
                  {suggestions.map((item, index) => <Row key={item.label} item={item} index={index} active={index === active} onPick={() => choose(item)} onHover={() => setActive(index)} />)}
                </ul>
              ) : null}
              <div>
                <p className="section-title">What you can say or type</p>
                <div className="mt-2 space-y-3">
                  {groups.map((group) => (
                    <div key={group}>
                      <p className="text-xs font-semibold text-ink">{group}</p>
                      <ul className="mt-1 space-y-1">
                        {commandHelp(ctx).filter((item) => item.group === group).map((item) => (
                          <li key={item.say} className="text-[13px] leading-snug"><button type="button" className="text-start font-medium text-brand-700 hover:underline dark:text-brand-300" onClick={() => { setQuery(item.say); input.current?.focus(); }}>“{item.say}”</button><span className="text-muted"> · {item.does}</span></li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
                <p className="mt-3 text-xs text-muted">Saying something only goes there or fills in the form. Starting, posting, and deploying are always your click.</p>
              </div>
            </div>
          ) : (
            <ul id="assistant-suggestions" role="listbox" className="space-y-0.5 p-2">
              {suggestions.length ? suggestions.map((item, index) => <Row key={`${item.label}-${index}`} item={item} index={index} active={index === active} onPick={() => choose(item)} onHover={() => setActive(index)} />) : <li className="px-3 py-3 text-sm text-muted">Nothing matches. Press Enter to try it as a command, or ask “what can I say”.</li>}
            </ul>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-subtle/60 px-4 py-2 text-[11px] text-muted">
          <span><kbd className="rounded border border-line bg-surface px-1 font-mono">↑↓</kbd> choose · <kbd className="rounded border border-line bg-surface px-1 font-mono">Enter</kbd> go · <kbd className="rounded border border-line bg-surface px-1 font-mono">Esc</kbd> close · open anywhere with <kbd className="rounded border border-line bg-surface px-1 font-mono">{shortcut}</kbd></span>
          <button type="button" className="underline hover:text-ink" onClick={voice.openSettings}>Voice settings</button>
        </div>
      </div>
    </div>
  );
}

function Row({ item, index, active, onPick, onHover }: { item: Suggestion; index: number; active: boolean; onPick: () => void; onHover: () => void }) {
  return (
    <li id={`assistant-option-${index}`} role="option" aria-selected={active} onMouseDown={(event) => { event.preventDefault(); onPick(); }} onMouseEnter={onHover} className={cx("flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm", active ? "bg-brand-50 text-ink dark:bg-brand-950/40" : "text-ink")}>
      <span className="min-w-0 flex-1 truncate font-medium">{item.label}</span>
      <span className="shrink-0 text-xs text-muted">{item.hint}</span>
    </li>
  );
}

/** A round microphone at the corner of every page: one click and the assistant is listening. */
export function VoiceFab({ onClick }: { onClick: () => void }) {
  const voice = useVoice();
  const [tip, setTip] = useState(() => {
    try {
      return localStorage.getItem("engineering-agent-voice-tip") !== "seen";
    } catch {
      return false;
    }
  });
  if (!voice.caps.dictation) return null;
  const dismiss = () => {
    setTip(false);
    try {
      localStorage.setItem("engineering-agent-voice-tip", "seen");
    } catch {
      // Shown again next time.
    }
  };
  return (
    <div className="fixed end-4 bottom-4 z-30 flex flex-col items-end gap-2">
      {tip ? (
        <div role="note" className="max-w-[15rem] rounded-xl bg-ink px-3 py-2 text-xs leading-relaxed text-surface shadow-lg">
          Talk to the agent. Press the microphone, or <kbd className="rounded bg-surface/20 px-1 font-mono">{assistantShortcut()}</kbd> to type a command.
          <button type="button" className="ms-2 underline" onClick={dismiss}>Got it</button>
        </div>
      ) : null}
      <button type="button" onClick={() => { dismiss(); onClick(); }} aria-label="Talk to the agent" title="Talk to the agent" className="inline-flex size-12 items-center justify-center rounded-full bg-brand-600 text-white shadow-lg shadow-black/20 transition hover:bg-brand-700 focus-visible:ring-3 focus-visible:ring-brand-500/40">
        <MicIcon size={20} />
      </button>
    </div>
  );
}
