// Pure text helpers for voice: no DOM and no imports, so they can be tested from the backend's test runner.

/** Spoken punctuation, for languages that do not add it: say "comma" and get a comma. English only. */
const spoken: Array<[RegExp, string]> = [
  // Only spaces, tabs and commas around a word are absorbed: a newline that was just inserted must survive the next pattern.
  [/[ \t]*\b(?:new paragraph|next paragraph)\b[ \t,.]*/gi, "\n\n"],
  [/[ \t]*\b(?:new line|next line)\b[ \t,.]*/gi, "\n"],
  [/[ \t]*\b(?:full stop|period)\b[ \t,]*/gi, ". "],
  [/[ \t]*\bquestion mark\b[ \t,.]*/gi, "? "],
  [/[ \t]*\b(?:exclamation mark|exclamation point)\b[ \t,.]*/gi, "! "],
  [/[ \t]*\bsemicolon\b[ \t,.]*/gi, "; "],
  [/[ \t]*\bcolon\b[ \t,.]*/gi, ": "],
  [/[ \t]*\bcomma\b[ \t,.]*/gi, ", "],
  [/[ \t]+\bhyphen\b[ \t]+/gi, "-"],
  [/[ \t]*\b(?:open bracket|open parenthesis)\b[ \t]*/gi, " ("],
  [/[ \t]*\b(?:close bracket|close parenthesis)\b[ \t]*/gi, ") "],
];

/** What was said, with the spoken punctuation words turned into marks. Not applied to other languages. */
export function applySpokenPunctuation(text: string, language = "en") {
  if (!/^en(-|$)/i.test(language)) return text.trim();
  let out = ` ${text} `;
  for (const [pattern, replacement] of spoken) out = out.replace(pattern, replacement);
  return out.replace(/ +\n/g, "\n").replace(/\n +/g, "\n").replace(/[ \t]{2,}/g, " ").trim();
}

/** Adds dictated text after what is already there, with one space between, and a capital after a full stop. */
export function joinText(existing: string, added: string) {
  const piece = added.trim();
  if (!piece) return existing;
  if (!existing.trim()) return piece.charAt(0).toUpperCase() + piece.slice(1);
  const last = existing.at(-1) ?? "";
  const glue = /[\s(]/.test(last) || /^[,.;:!?)\]]/.test(piece) ? "" : " ";
  const afterStop = /[.!?]\s*$/.test(existing) || /\n\s*$/.test(existing);
  return `${existing}${glue}${afterStop ? piece.charAt(0).toUpperCase() + piece.slice(1) : piece}`;
}

/**
 * Markdown and technical text turned into something worth hearing: no symbols read out, no long links, no code blocks,
 * and a cap, so a long report becomes its first few sentences rather than minutes of speech.
 */
export function plainForSpeech(text: string, maxChars = 1600) {
  const cleaned = text
    .replace(/```[\s\S]*?```/g, " (a code block) ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " a link ")
    .replace(/^#{1,6}\s*/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/\*\*|__|\*|_(?=\S)/g, "")
    .replace(/\|/g, " ")
    .replace(/[<>{}[\]\\^~]/g, " ")
    .replace(/\s*\n\s*/g, ". ")
    .replace(/([.!?])\s*\.\s*/g, "$1 ")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (cleaned.length <= maxChars) return cleaned;
  const cut = cleaned.slice(0, maxChars);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
  return `${end > maxChars * 0.5 ? cut.slice(0, end + 1) : cut} The rest is on screen.`;
}

/** An issue key such as PROJ-123, from how speech recognition tends to write it: "proj 123", "PROJ dash 123", "proj-123". */
export function normalizeKeys(text: string, prefixes: string[]) {
  let out = text;
  for (const prefix of prefixes) {
    const pattern = new RegExp(`\\b${prefix}\\s*(?:-|dash|hyphen)?\\s*(\\d{2,7})\\b`, "gi");
    out = out.replace(pattern, (_match, digits: string) => `${prefix.toUpperCase()}-${digits}`);
  }
  return out;
}

/** The voice to read with: the chosen one, else a voice on this computer for the language (text does not leave it), else any for the language. */
export function pickVoice(voices: Array<{ voiceURI: string; lang: string; localService: boolean; default?: boolean }>, prefs: { voiceURI: string; language: string }) {
  const chosen = prefs.voiceURI ? voices.find((voice) => voice.voiceURI === prefs.voiceURI) : undefined;
  if (chosen) return chosen;
  const language = prefs.language.toLowerCase();
  const base = language.split("-")[0];
  const fits = (voice: { lang: string }) => voice.lang.toLowerCase() === language || voice.lang.toLowerCase().startsWith(`${base}-`) || voice.lang.toLowerCase() === base;
  const local = voices.filter((voice) => voice.localService && fits(voice));
  return local.find((voice) => voice.lang.toLowerCase() === language) ?? local[0] ?? voices.filter(fits).find((voice) => voice.lang.toLowerCase() === language) ?? voices.find(fits) ?? voices.find((voice) => voice.default);
}

/** Splits text at sentence ends into pieces a browser will finish: Chrome cuts a long utterance off after about fifteen seconds. */
export function speechChunks(text: string, size = 220) {
  const sentences = text.match(/[^.!?\n]+[.!?]*\s*/g) ?? [text];
  const chunks: string[] = [];
  let current = "";
  for (const sentence of sentences) {
    if (current && current.length + sentence.length > size) {
      chunks.push(current.trim());
      current = "";
    }
    current += sentence;
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks.flatMap((chunk) => (chunk.length > size * 2 ? (chunk.match(new RegExp(`.{1,${size}}(\\s|$)`, "g")) ?? [chunk]).map((piece) => piece.trim()) : [chunk]));
}

