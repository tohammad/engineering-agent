import type { Transcribe } from "../chat/bot.js";

export type { Transcribe };

/** Turns a voice note into text with OpenAI's transcription service. The audio leaves this machine, so it is only used when configured. */
export function openAiTranscriber(apiKey: string, fetchFn: typeof fetch = fetch): Transcribe {
  return async (data, mime) => {
    const form = new FormData();
    form.append("model", "whisper-1");
    form.append("file", new Blob([data as BlobPart], { type: mime }), mime.includes("ogg") ? "voice.ogg" : "voice.audio");
    const response = await fetchFn("https://api.openai.com/v1/audio/transcriptions", { method: "POST", headers: { Authorization: `Bearer ${apiKey}` }, body: form, signal: AbortSignal.timeout(30_000) });
    const payload = (await response.json().catch(() => ({}))) as { text?: string; error?: { message?: string } };
    if (!response.ok || typeof payload.text !== "string") throw new Error(payload.error?.message ?? `The transcription service answered HTTP ${response.status}.`);
    return payload.text.trim();
  };
}
