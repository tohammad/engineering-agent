import { useEffect, useMemo, useRef } from "react";

import type { Catalog } from "../../api";
import { RunView, statusMeta } from "../../shared/lib";
import { RunLike, announcements, describeRuns } from "./announce";
import { CommandContext, Intent, View, describeIntent } from "./commands";
import { Assistant, IntentResult, VoiceFab } from "./Assistant";
import { useVoice } from "./VoiceProvider";

export interface VoiceActions {
  go: (view: View) => void;
  /** Fill in the start box with these keys. It does not start anything. */
  seed: (mode: "story" | "investigate" | "resolve", keys: string[]) => void;
  /** Fill in the review box. It does not start anything. */
  review: (ref: string) => void;
  openTask: (id: string) => void;
}

interface Props {
  catalog: Catalog;
  views: RunView[];
  /** The page in front of the person, and the run they are looking at, so "read it aloud" knows what to read. */
  view: string;
  selectedId: string;
  assistant: { open: boolean; listen: boolean };
  setAssistant: (state: { open: boolean; listen: boolean }) => void;
  actions: VoiceActions;
}

/** Everything about voice that needs the whole app: the shortcut, the assistant, saying what runs are doing, and reading aloud. */
export function VoiceLayer({ catalog, views, view, selectedId, assistant, setAssistant, actions }: Props) {
  const voice = useVoice();
  const ctx = useMemo<CommandContext>(() => ({ keyPattern: catalog.tracker.keyPattern, keyExample: catalog.tracker.keyExample }), [catalog.tracker.keyPattern, catalog.tracker.keyExample]);
  const prefixes = useMemo(() => [...new Set(catalog.applications.flatMap((app) => app.projects))], [catalog.applications]);
  const runs = useMemo<RunLike[]>(() => views.map((item) => ({ id: item.id, label: item.run.storyKey, status: item.status })), [views]);

  // Control+K, or Command+K, opens it from anywhere.
  useEffect(() => {
    const open = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setAssistant({ open: !assistant.open, listen: false });
      }
    };
    window.addEventListener("keydown", open);
    return () => window.removeEventListener("keydown", open);
  }, [assistant.open, setAssistant]);

  // Say what changed. The first look only sets the baseline, so opening the console does not read out history.
  const seen = useRef<Map<string, RunLike["status"]> | null>(null);
  useEffect(() => {
    const baseline = seen.current ?? new Map(runs.map((run) => [run.id, run.status]));
    const { messages, next } = announcements(baseline, runs);
    seen.current = next;
    if (messages.length && voice.prefs.announce && voice.caps.readAloud) voice.speak(messages.join(" "));
    // The voice object changes as it speaks; only a change in the runs matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runs]);

  function whatIsOnScreen() {
    if (voice.readable.current) return voice.readable.current;
    const run = view === "task" ? views.find((item) => item.id === selectedId) : undefined;
    return run ? `${run.run.storyKey} is ${statusMeta[run.status].label.toLowerCase()}. ${run.done} of ${run.total} steps are done. ${run.current ? `Now: ${run.current}.` : ""}` : "";
  }

  function handle(intent: Intent): IntentResult {
    switch (intent.type) {
      case "go":
        actions.go(intent.view);
        return { message: `Opening ${intent.label}.`, close: true };
      case "seed":
        actions.seed(intent.mode, intent.keys);
        return { message: `${describeIntent(intent)} is filled in. Press Start when you are ready.`, close: true };
      case "review":
        actions.review(intent.ref);
        return { message: `${intent.ref} is filled in. Press Review when you are ready.`, close: true };
      case "open-task": {
        const run = views.find((item) => item.run.storyKey === intent.key || item.id.split("+").includes(intent.key));
        if (!run) return { message: `${intent.key} has not been run here yet. Say “start story ${intent.key}” to begin.` };
        actions.openTask(run.id);
        return { message: `Opening ${intent.key}.`, close: true };
      }
      case "status":
        return { message: describeRuns(runs) };
      case "read": {
        const text = whatIsOnScreen();
        if (!text) return { message: "There is nothing to read here. Open a review or a run, then ask me to read it." };
        if (!voice.caps.readAloud) return { message: "Reading aloud is not available in this browser or has been turned off." };
        voice.speak(text);
        return { message: "Reading it aloud. Say “stop” to stop.", close: true };
      }
      case "stop-speaking":
        voice.stop();
        return { message: "Stopped." };
      default:
        return {};
    }
  }

  return (
    <>
      <Assistant open={assistant.open} listenOnOpen={assistant.listen} ctx={ctx} prefixes={prefixes} onClose={() => setAssistant({ open: false, listen: false })} onIntent={handle} />
      {!assistant.open ? <VoiceFab onClick={() => setAssistant({ open: true, listen: true })} /> : null}
    </>
  );
}
