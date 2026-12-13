// The browser's own speech: recognition (talk to type) and synthesis (read aloud). Nothing here talks to this agent's server.

import { applySpokenPunctuation, pickVoice, speechChunks } from "./text";

export { pickVoice, speechChunks };

export interface VoicePrefs {
  /** The language to listen for and to speak in, such as en-US. */
  language: string;
  /** The chosen reading voice, by its URI. Empty: the best local voice for the language. */
  voiceURI: string;
  /** 0.7 to 1.4. */
  rate: number;
  /** Say it when a run needs approval, finishes or stops. */
  announce: boolean;
  /** The person has read what dictation does with their voice and agreed. */
  consent: boolean;
}

export const defaultPrefs = (): VoicePrefs => ({ language: (typeof navigator !== "undefined" && navigator.language) || "en-US", voiceURI: "", rate: 1, announce: false, consent: false });

const storeKey = "engineering-agent-voice";

export function loadPrefs(): VoicePrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(storeKey) ?? "{}") as Partial<VoicePrefs>;
    const base = defaultPrefs();
    return { language: String(raw.language || base.language), voiceURI: String(raw.voiceURI ?? ""), rate: Math.min(1.4, Math.max(0.7, Number(raw.rate) || 1)), announce: raw.announce === true, consent: raw.consent === true };
  } catch {
    return defaultPrefs();
  }
}

export function savePrefs(prefs: VoicePrefs) {
  try {
    localStorage.setItem(storeKey, JSON.stringify(prefs));
  } catch {
    // Not remembered; it still works for this page.
  }
}

// ---- Recognition -----------------------------------------------------------------------------------------------------

interface RecognitionAlternative {
  transcript: string;
}
interface RecognitionResult {
  isFinal: boolean;
  [index: number]: RecognitionAlternative;
}
interface RecognitionEvent {
  resultIndex: number;
  results: ArrayLike<RecognitionResult>;
}
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecognitionConstructor = new () => Recognition;

const recognitionConstructor = (): RecognitionConstructor | undefined => {
  if (typeof window === "undefined") return undefined;
  const w = window as unknown as { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};

export const recognitionSupported = () => Boolean(recognitionConstructor());
export const synthesisSupported = () => typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";

/** What a person can do about each way recognition fails. */
export function recognitionProblem(code: string) {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed":
      return "The browser blocked the microphone. Click the lock icon in the address bar, allow the microphone, and try again.";
    case "no-speech":
      return "I did not hear anything. Try again, closer to the microphone.";
    case "audio-capture":
      return "No microphone was found. Plug one in or check the browser's microphone setting.";
    case "network":
      return "The browser's speech service could not be reached. Check the connection, or type instead.";
    case "language-not-supported":
      return "The browser cannot listen in that language. Choose another in the voice settings.";
    case "aborted":
      return "";
    default:
      return `Voice input stopped (${code}). Type instead, or try again.`;
  }
}

export interface Listening {
  stop: () => void;
}

/** Starts listening. Final phrases arrive with spoken punctuation applied; what is still being recognised arrives as interim text. */
export function startListening(language: string, handlers: { onInterim: (text: string) => void; onFinal: (text: string) => void; onEnd: () => void; onError: (message: string) => void }): Listening {
  const Ctor = recognitionConstructor();
  if (!Ctor) {
    handlers.onError("This browser cannot turn speech into text. Use Chrome or Edge, or type instead.");
    handlers.onEnd();
    return { stop: () => undefined };
  }
  const recognition = new Ctor();
  recognition.lang = language;
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.maxAlternatives = 1;
  let failed = false;
  recognition.onresult = (event) => {
    let interim = "";
    for (let index = event.resultIndex; index < event.results.length; index += 1) {
      const result = event.results[index];
      const transcript = result[0]?.transcript ?? "";
      if (result.isFinal) handlers.onFinal(applySpokenPunctuation(transcript, language));
      else interim += transcript;
    }
    handlers.onInterim(interim);
  };
  recognition.onerror = (event) => {
    failed = true;
    const message = recognitionProblem(event.error);
    if (message) handlers.onError(message);
  };
  recognition.onend = () => {
    handlers.onInterim("");
    handlers.onEnd();
    void failed;
  };
  try {
    recognition.start();
  } catch {
    handlers.onError("Voice input could not start. Try again in a moment.");
    handlers.onEnd();
  }
  return { stop: () => recognition.stop() };
}

// ---- Synthesis -------------------------------------------------------------------------------------------------------

let generation = 0;

/** Reads text aloud, replacing anything already being read. Returns a function that says whether it is still going. */
export function speak(text: string, prefs: Pick<VoicePrefs, "voiceURI" | "language" | "rate">, handlers: { onStart?: () => void; onEnd?: () => void } = {}) {
  if (!synthesisSupported() || !text.trim()) return;
  const synth = window.speechSynthesis;
  synth.cancel();
  const mine = ++generation;
  const voice = pickVoice(synth.getVoices(), prefs) as SpeechSynthesisVoice | undefined;
  const chunks = speechChunks(text);
  chunks.forEach((chunk, index) => {
    const utterance = new SpeechSynthesisUtterance(chunk);
    utterance.lang = voice?.lang ?? prefs.language;
    utterance.rate = prefs.rate;
    if (voice) utterance.voice = voice;
    if (index === 0) utterance.onstart = () => mine === generation && handlers.onStart?.();
    if (index === chunks.length - 1) {
      utterance.onend = () => mine === generation && handlers.onEnd?.();
      utterance.onerror = () => mine === generation && handlers.onEnd?.();
    }
    synth.speak(utterance);
  });
}

export function stopSpeaking() {
  generation += 1;
  if (synthesisSupported()) window.speechSynthesis.cancel();
}

/** The shortcut that opens the assistant, as the person would press it. */
export const assistantShortcut = () => (typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent) ? "⌘K" : "Ctrl K");
