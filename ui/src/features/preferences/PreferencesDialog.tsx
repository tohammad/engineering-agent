import { useEffect } from "react";

import { localeInfo, supported } from "../../i18n/locales";
import type { MessageKey } from "../../i18n/locales/en";
import { usePreferences } from "../../shared/preferences";
import { Accent, ThemeMode, accents, shadesFor } from "../../shared/theme";
import { cx } from "../../shared/lib";
import { CheckIcon, XIcon } from "../../shared/ui/Icons";

const modes: ThemeMode[] = ["system", "light", "dark"];

/** Language, light or dark, and accent colour. Each applies at once and is kept on this device. */
export function PreferencesDialog({ installationBrand, onClose, onMore }: { installationBrand?: string; onClose: () => void; onMore?: () => void }) {
  const { t, language, setLanguage, mode, setMode, accent, setAccent } = usePreferences();
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const swatch = (key: Accent) => (key === "brand" ? installationBrand ?? "#0f6e56" : accents[key]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby="prefs-title" className="w-full max-w-md space-y-5 rounded-2xl bg-surface p-5 shadow-2xl">
        <div className="flex items-center justify-between">
          <h2 id="prefs-title" className="text-base font-semibold text-ink">{t("prefs.title")}</h2>
          <button type="button" className="btn btn-ghost px-1.5" onClick={onClose} aria-label={t("common.close")} autoFocus><XIcon size={16} /></button>
        </div>

        <label className="block">
          <span className="field-label">{t("prefs.language")}</span>
          <select className="input" value={language} onChange={(event) => setLanguage(event.target.value)}>
            {supported.map((code) => <option key={code} value={code} lang={localeInfo[code].tag}>{localeInfo[code].name}</option>)}
          </select>
        </label>

        <fieldset>
          <legend className="field-label">{t("prefs.appearance")}</legend>
          <div className="mt-1.5 grid grid-cols-3 gap-2" role="radiogroup">
            {modes.map((item) => (
              <button key={item} type="button" role="radio" aria-checked={mode === item} onClick={() => setMode(item)} className={cx("rounded-lg border px-2 py-2 text-sm transition", mode === item ? "border-brand-500 bg-brand-50 font-medium text-ink ring-1 ring-brand-500" : "border-line text-muted hover:border-line-strong hover:text-ink")}>
                {t(`prefs.${item}` as MessageKey)}
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className="field-label">{t("prefs.accent")}</legend>
          <div className="mt-1.5 flex flex-wrap gap-2" role="radiogroup">
            {(Object.keys(accents) as Accent[]).map((key) => (
              <button key={key} type="button" role="radio" aria-checked={accent === key} aria-label={t(`prefs.accent.${key}` as MessageKey)} title={t(`prefs.accent.${key}` as MessageKey)} onClick={() => setAccent(key)} className={cx("flex size-9 items-center justify-center rounded-full ring-offset-2 ring-offset-surface transition", accent === key ? "ring-2 ring-ink" : "hover:ring-2 hover:ring-line-strong")} style={{ backgroundColor: shadesFor(swatch(key), false)["600"] }}>
                {accent === key ? <CheckIcon size={16} className="text-white" /> : null}
              </button>
            ))}
          </div>
        </fieldset>

        {onMore ? <button type="button" className="text-sm font-medium text-brand-700 underline dark:text-brand-300" onClick={() => { onClose(); onMore(); }}>Alerts, quiet hours and more settings</button> : null}

        <p className="text-xs text-muted">{t("prefs.saved")} {language !== "en" ? t("prefs.translationNote") : ""}</p>
      </div>
    </div>
  );
}
