/** Pure translation helpers, so they can be tested without a browser. */

export type Messages = Record<string, string>;

export interface LocaleInfo {
  /** The language's own name, shown in the picker. */
  name: string;
  dir: "ltr" | "rtl";
  /** The BCP 47 tag for dates, numbers and speech. */
  tag: string;
}

/** Looks a key up in the chosen language, then in English, then shows the key itself so a gap is visible, and fills {name} placeholders. */
export function translate(messages: Messages, english: Messages, key: string, params?: Record<string, string | number>): string {
  const text = messages[key] ?? english[key] ?? key;
  return params ? text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in params ? String(params[name]) : whole)) : text;
}

/** The placeholders in a message, for checking that a translation keeps them all. */
export const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
