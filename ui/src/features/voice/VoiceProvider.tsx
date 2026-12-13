import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";

import { cx } from "../../shared/lib";
import { VoicePrefs, loadPrefs, recognitionSupported, savePrefs, speak as say, stopSpeaking, synthesisSupported } from "./speech";
import { LockIcon, SpeakerIcon, XIcon } from "../../shared/ui/Icons";

export interface VoiceSettingsFromServer {
  enabled: boolean;
  dictation: boolean;
  readAloud: boolean;
}

export interface VoiceApi {
  /** What this installation allows, and what this browser can do. */
  caps: { dictation: boolean; readAloud: boolean; recognition: boolean; synthesis: boolean };
  prefs: VoicePrefs;
  setPrefs: (patch: Partial<VoicePrefs>) => void;
  /** Resolves true when the person has agreed to what dictation does with their voice, asking first if they have not. */
  ensureConsent: () => Promise<boolean>;
  speak: (text: string) => void;
  stop: () => void;
  speaking: boolean;
  openSettings: () => void;
  /** What the page in front of the person would read aloud. Set by the page, read by "read it aloud". */
  readable: MutableRefObject<string>;
}

const Context = createContext<VoiceApi | null>(null);

export function useVoice(): VoiceApi {
  const value = useContext(Context);
  if (!value) throw new Error("useVoice needs the VoiceProvider.");
  return value;
}

/** A page says what it would read aloud while it is on screen. */
export function useReadable(text: string | null) {
  const { readable } = useVoice();
  useEffect(() => {
    readable.current = text ?? "";
    return () => {
      readable.current = "";
    };
  }, [readable, text]);
}

/**
 * Voice for the whole console: what is allowed here, what this browser can do, the person's choices, and the two dialogs
 * that belong to it. Dictation uses the browser's speech service, so the first use says where the voice goes.
 */
export function VoiceProvider({ server, children }: { server: VoiceSettingsFromServer; children: ReactNode }) {
  const [prefs, setPrefsState] = useState<VoicePrefs>(loadPrefs);
  const [speaking, setSpeaking] = useState(false);
  const [asking, setAsking] = useState<null | ((agreed: boolean) => void)>(null);
  const [settings, setSettings] = useState(false);
  const readable = useRef("");

  const caps = useMemo(
    () => ({ dictation: server.enabled && server.dictation && recognitionSupported(), readAloud: server.enabled && server.readAloud && synthesisSupported(), recognition: recognitionSupported(), synthesis: synthesisSupported() }),
    [server.enabled, server.dictation, server.readAloud]
  );

  const setPrefs = useCallback((patch: Partial<VoicePrefs>) => {
    setPrefsState((current) => {
      const next = { ...current, ...patch };
      savePrefs(next);
      return next;
    });
  }, []);

  const consented = useRef(prefs.consent);
  consented.current = prefs.consent;
  const ensureConsent = useCallback(
    () =>
      consented.current
        ? Promise.resolve(true)
        : new Promise<boolean>((resolve) => {
            setAsking(() => (agreed: boolean) => {
              if (agreed) setPrefs({ consent: true });
              setAsking(null);
              resolve(agreed);
            });
          }),
    [setPrefs]
  );

  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const speak = useCallback(
    (text: string) => {
      if (!caps.readAloud) return;
      say(text, prefsRef.current, { onStart: () => setSpeaking(true), onEnd: () => setSpeaking(false) });
    },
    [caps.readAloud]
  );
  const stop = useCallback(() => {
    stopSpeaking();
    setSpeaking(false);
  }, []);
  useEffect(() => () => stopSpeaking(), []);

  const api = useMemo<VoiceApi>(() => ({ caps, prefs, setPrefs, ensureConsent, speak, stop, speaking, openSettings: () => setSettings(true), readable }), [caps, prefs, setPrefs, ensureConsent, speak, stop, speaking]);

  return (
    <Context.Provider value={api}>
      {children}
      {asking ? <ConsentDialog onAnswer={asking} /> : null}
      {settings ? <SettingsDialog api={api} server={server} onClose={() => setSettings(false)} /> : null}
    </Context.Provider>
  );
}

function Dialog({ title, onClose, children, id }: { title: string; onClose: () => void; children: ReactNode; id: string }) {
  useEffect(() => {
    const close = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/40 p-4 sm:items-center" role="dialog" aria-modal="true" aria-labelledby={id}>
      <div className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-2xl bg-surface p-5 shadow-2xl ring-1 ring-line">
        <div className="flex items-start gap-2.5">
          <h2 id={id} className="min-w-0 flex-1 text-base font-semibold">{title}</h2>
          <button type="button" className="btn btn-ghost px-1.5" onClick={onClose} aria-label="Close"><XIcon size={16} /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** The first time the microphone is used: where the voice goes, in plain words. */
function ConsentDialog({ onAnswer }: { onAnswer: (agreed: boolean) => void }) {
  return (
    <Dialog id="voice-consent" title="Before you talk to the agent" onClose={() => onAnswer(false)}>
      <div className="mt-3 space-y-3 text-sm leading-relaxed text-muted">
        <p className="flex items-start gap-2"><LockIcon size={16} className="mt-0.5 shrink-0 text-amber-600" /><span><span className="font-medium text-ink">Your voice is turned into text by your browser, not by this agent.</span> In Chrome and Edge the audio is sent to Google or Microsoft for that. Firefox and Safari may work differently, or not at all.</span></p>
        <p>The words that come back are typed into the box you chose, and from there they are treated like anything you type: checked for secrets before a run starts.</p>
        <p><span className="font-medium text-ink">Please do not dictate passwords, keys, or personal data.</span> You can type instead at any time, and turn this off in the voice settings.</p>
        <p>The browser will ask to use the microphone. Voice only types and moves around: it never starts, posts, or deploys anything by itself.</p>
      </div>
      <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button type="button" className="btn btn-secondary" onClick={() => onAnswer(false)}>Not now</button>
        <button type="button" className="btn btn-primary" onClick={() => onAnswer(true)} autoFocus>I understand, use my voice</button>
      </div>
    </Dialog>
  );
}

const languages: Array<[string, string]> = [
  ["en-US", "English (United States)"], ["en-GB", "English (United Kingdom)"], ["en-IN", "English (India)"], ["en-AU", "English (Australia)"],
  ["hi-IN", "Hindi"], ["es-ES", "Spanish (Spain)"], ["es-MX", "Spanish (Mexico)"], ["fr-FR", "French"], ["de-DE", "German"], ["it-IT", "Italian"],
  ["pt-BR", "Portuguese (Brazil)"], ["nl-NL", "Dutch"], ["ja-JP", "Japanese"], ["zh-CN", "Chinese (Mandarin)"],
];

function SettingsDialog({ api, server, onClose }: { api: VoiceApi; server: VoiceSettingsFromServer; onClose: () => void }) {
  const { prefs, setPrefs, caps } = api;
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  useEffect(() => {
    if (!caps.synthesis) return;
    const load = () => setVoices(window.speechSynthesis.getVoices());
    load();
    window.speechSynthesis.addEventListener("voiceschanged", load);
    return () => window.speechSynthesis.removeEventListener("voiceschanged", load);
  }, [caps.synthesis]);
  const known = languages.some(([code]) => code === prefs.language);
  const forLanguage = voices.filter((voice) => voice.lang.toLowerCase().startsWith(prefs.language.toLowerCase().split("-")[0]));

  return (
    <Dialog id="voice-settings" title="Voice settings" onClose={onClose}>
      <div className="mt-4 space-y-4 text-sm">
        {!server.enabled ? <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-900 ring-1 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900">Voice is turned off for this installation (ui.voice in agent.yaml).</p> : null}
        {server.enabled && !server.dictation ? <p className="rounded-lg bg-subtle px-3 py-2 text-muted">Dictation is turned off for this installation, so audio never leaves the machine. Reading aloud still works.</p> : null}
        {server.dictation && !caps.recognition ? <p className="rounded-lg bg-subtle px-3 py-2 text-muted">This browser cannot turn speech into text. Chrome and Edge can. You can still type commands and have reports read aloud.</p> : null}

        <div>
          <label htmlFor="voice-language" className="field-label">Language you speak</label>
          <select id="voice-language" className="input" value={prefs.language} onChange={(event) => setPrefs({ language: event.target.value, voiceURI: "" })}>
            {!known ? <option value={prefs.language}>{prefs.language}</option> : null}
            {languages.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
          </select>
          <p className="field-hint">Used to listen, and to choose the voice that reads to you.</p>
        </div>

        {caps.synthesis ? (
          <>
            <div>
              <label htmlFor="voice-voice" className="field-label">Voice that reads to you</label>
              <select id="voice-voice" className="input" value={prefs.voiceURI} onChange={(event) => setPrefs({ voiceURI: event.target.value })}>
                <option value="">Best voice on this computer</option>
                {forLanguage.map((voice) => <option key={voice.voiceURI} value={voice.voiceURI}>{voice.name}{voice.localService ? "" : " (online)"}</option>)}
              </select>
              <p className="field-hint">An online voice sends the text it reads to its provider. The default stays on this computer.</p>
            </div>
            <div>
              <label htmlFor="voice-rate" className="field-label">Speed: {prefs.rate.toFixed(1)}x</label>
              <input id="voice-rate" type="range" min={0.7} max={1.4} step={0.1} value={prefs.rate} onChange={(event) => setPrefs({ rate: Number(event.target.value) })} className="w-full" />
            </div>
            <label className="flex items-start gap-2.5">
              <input type="checkbox" className="mt-1" checked={prefs.announce} onChange={(event) => setPrefs({ announce: event.target.checked })} />
              <span><span className="block font-medium text-ink">Say it when a run needs me</span><span className="block text-xs text-muted">Reads out when a run needs your approval, finishes, or stops, even when this tab is in the background.</span></span>
            </label>
            <button type="button" className={cx("btn btn-secondary", api.speaking && "opacity-70")} onClick={() => (api.speaking ? api.stop() : api.speak("Hello. This is how I will read reports and tell you what is running."))}>
              <SpeakerIcon size={14} />{api.speaking ? "Stop" : "Hear this voice"}
            </button>
          </>
        ) : null}

        {prefs.consent ? (
          <p className="text-xs text-muted">You agreed to dictation on this browser. <button type="button" className="underline hover:text-ink" onClick={() => setPrefs({ consent: false })}>Ask me again next time</button></p>
        ) : null}
      </div>
      <div className="mt-5 flex justify-end"><button type="button" className="btn btn-primary" onClick={onClose}>Done</button></div>
    </Dialog>
  );
}
