import type { LocaleInfo, Messages } from "../translate.js";
import { ar } from "./ar.js";
import { de } from "./de.js";
import { en } from "./en.js";
import { es } from "./es.js";
import { fr } from "./fr.js";
import { hi } from "./hi.js";
import { ur } from "./ur.js";

export const localeInfo: Record<string, LocaleInfo> = {
  en: { name: "English", dir: "ltr", tag: "en" },
  es: { name: "Español", dir: "ltr", tag: "es" },
  fr: { name: "Français", dir: "ltr", tag: "fr" },
  de: { name: "Deutsch", dir: "ltr", tag: "de" },
  hi: { name: "हिन्दी", dir: "ltr", tag: "hi-IN" },
  ar: { name: "العربية", dir: "rtl", tag: "ar" },
  ur: { name: "اردو", dir: "rtl", tag: "ur-PK" },
};

export const catalogs: Record<string, Messages> = { en, es, fr, de, hi, ar, ur };
export const english: Messages = en;
export const supported = Object.keys(localeInfo);

/** The best supported language for a browser's list of preferences, or English. */
export function detectLocale(preferred: readonly string[]): string {
  for (const tag of preferred) {
    const base = tag.toLowerCase().split("-")[0];
    if (base in localeInfo) return base;
  }
  return "en";
}
