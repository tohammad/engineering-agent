import { ReactNode, createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

import { catalogs, detectLocale, english, localeInfo } from "../i18n/locales";
import type { MessageKey } from "../i18n/locales/en";
import { translate } from "../i18n/translate";
import { Accent, ThemeMode, applyTheme, isAccent, isMode } from "./theme";

const storageKey = "engineering-agent-preferences";

interface Stored {
  language?: string;
  mode?: ThemeMode;
  accent?: Accent;
}

function read(): Stored {
  try {
    const parsed = JSON.parse(localStorage.getItem(storageKey) ?? "{}") as Record<string, unknown>;
    return { ...(typeof parsed.language === "string" && parsed.language in localeInfo ? { language: parsed.language } : {}), ...(isMode(parsed.mode) ? { mode: parsed.mode } : {}), ...(isAccent(parsed.accent) ? { accent: parsed.accent } : {}) };
  } catch {
    return {};
  }
}

interface Preferences {
  language: string;
  mode: ThemeMode;
  accent: Accent;
  dir: "ltr" | "rtl";
  /** The browser's language tag for dates, numbers and speech. */
  tag: string;
  setLanguage: (language: string) => void;
  setMode: (mode: ThemeMode) => void;
  setAccent: (accent: Accent) => void;
  /** Where the installation's own brand colour comes from, once the server has said. */
  setInstallationBrand: (brand: string | undefined) => void;
  t: (key: MessageKey, params?: Record<string, string | number>) => string;
}

const Context = createContext<Preferences | null>(null);

/** The person's language, light or dark, and accent colour: saved on this device, applied to the page, and given to every screen. */
export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [stored, setStored] = useState<Stored>(read);
  const [brand, setBrand] = useState<string | undefined>();
  const language = stored.language ?? detectLocale(typeof navigator === "undefined" ? [] : navigator.languages ?? [navigator.language]);
  const mode = stored.mode ?? "system";
  const accent = stored.accent ?? "brand";
  const info = localeInfo[language] ?? localeInfo.en;

  const save = useCallback((patch: Stored) => {
    setStored((current) => {
      const next = { ...current, ...patch };
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // The choice holds until the page is closed.
      }
      return next;
    });
  }, []);

  useEffect(() => {
    document.documentElement.lang = info.tag;
    document.documentElement.dir = info.dir;
  }, [info]);
  useEffect(() => applyTheme(mode, accent, brand), [mode, accent, brand]);

  const value = useMemo<Preferences>(
    () => ({
      language, mode, accent, dir: info.dir, tag: info.tag,
      setLanguage: (next) => save({ language: next }),
      setMode: (next) => save({ mode: next }),
      setAccent: (next) => save({ accent: next }),
      setInstallationBrand: setBrand,
      t: (key, params) => translate(catalogs[language] ?? english, english, key, params),
    }),
    [language, mode, accent, info, save]
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function usePreferences(): Preferences {
  const value = useContext(Context);
  if (!value) throw new Error("usePreferences needs a PreferencesProvider above it.");
  return value;
}

/** The translate function for the current language. */
export const useT = () => usePreferences().t;
