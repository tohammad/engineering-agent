import { cx } from "../../shared/lib";
import { SpeakerIcon, StopIcon } from "../../shared/ui/Icons";
import { useVoice } from "./VoiceProvider";

/** Reads something aloud, and stops it. Renders nothing where reading aloud is off or the browser cannot do it. */
export function ListenButton({ text, label = "Listen", className }: { text: () => string; label?: string; className?: string }) {
  const voice = useVoice();
  if (!voice.caps.readAloud) return null;
  return (
    <button type="button" className={cx("btn btn-ghost px-2 py-1 text-xs", className)} aria-pressed={voice.speaking} onClick={() => (voice.speaking ? voice.stop() : voice.speak(text()))}>
      {voice.speaking ? <StopIcon size={13} /> : <SpeakerIcon size={13} />}
      {voice.speaking ? "Stop" : label}
    </button>
  );
}
