import { useEffect, useRef, useState } from "react";

import { cx } from "../../shared/lib";
import { Listening, startListening } from "./speech";
import { MicIcon, StopIcon } from "../../shared/ui/Icons";
import { useVoice } from "./VoiceProvider";

/**
 * A microphone for a text box. Click it, speak, click again (or stop talking). What is heard is added to the box as you go,
 * with spoken punctuation ("comma", "full stop", "new line") turned into marks. It renders nothing where dictation is off
 * or the browser cannot do it, so nobody is offered a button that cannot work.
 */
export function MicButton({ onText, label = "Dictate", className }: { onText: (text: string) => void; label?: string; className?: string }) {
  const voice = useVoice();
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const [problem, setProblem] = useState("");
  const session = useRef<Listening | null>(null);
  const latest = useRef(onText);
  latest.current = onText;

  useEffect(() => () => session.current?.stop(), []);
  useEffect(() => {
    if (!listening) return;
    const close = (event: KeyboardEvent) => event.key === "Escape" && session.current?.stop();
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [listening]);

  if (!voice.caps.dictation) return null;

  async function toggle() {
    if (listening) {
      session.current?.stop();
      return;
    }
    setProblem("");
    if (!(await voice.ensureConsent())) return;
    voice.stop();
    setListening(true);
    session.current = startListening(voice.prefs.language, {
      onInterim: setInterim,
      onFinal: (text) => text && latest.current(text),
      onEnd: () => {
        setListening(false);
        setInterim("");
        session.current = null;
      },
      onError: setProblem,
    });
  }

  return (
    <span className={cx("inline-flex items-center gap-2", className)}>
      <button
        type="button"
        onClick={() => void toggle()}
        aria-pressed={listening}
        aria-label={listening ? "Stop dictating" : label}
        title={listening ? "Stop (or press Esc)" : `${label}: click, then speak`}
        className={cx("inline-flex size-8 shrink-0 items-center justify-center rounded-full border transition", listening ? "animate-pulse-soft border-red-500 bg-red-500 text-white" : "border-line bg-surface text-muted hover:border-brand-500 hover:text-brand-700")}
      >
        {listening ? <StopIcon size={13} /> : <MicIcon size={15} />}
      </button>
      <span role="status" aria-live="polite" className={cx("max-w-[16rem] truncate text-xs", problem ? "whitespace-normal text-amber-700 dark:text-amber-400" : "text-muted")}>
        {problem || (listening ? (interim ? `…${interim}` : "Listening… speak now") : "")}
      </span>
    </span>
  );
}
