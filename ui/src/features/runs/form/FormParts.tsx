import { ReactNode } from "react";
import { ApplicationToolChoices, Catalog, RunBrief, ToolChoice } from "../../../api";
import { cx, parseKeys } from "../../../shared/lib";
import { TicketIcon, XIcon } from "../../../shared/ui/Icons";

export function accountHint(account: Catalog["accounts"][number] | undefined) {
  if (!account) return "Accounts are listed in backend/config/accounts.yaml.";
  if (account.engine !== "claude") {
    return account.credential === "" ? `No Cursor API key for ${account.email} in backend/.env yet.` : `Runs the Cursor agent with the API key for ${account.email}.`;
  }
  if (account.credential === "Claude subscription") return "Runs the Claude Agent SDK on this machine with your Claude subscription (CLAUDE_CODE_OAUTH_TOKEN). Runs count toward its usage limits.";
  if (account.credential === "") return "No Claude credential yet. Add ANTHROPIC_API_KEY to backend/.env, or run claude setup-token and set CLAUDE_CODE_OAUTH_TOKEN to use your subscription.";
  return "Runs the Claude Agent SDK on this machine with its Anthropic API key.";
}

export function briefText(brief: RunBrief) {
  const parts = [];
  if (brief.notes) parts.push("notes");
  if (brief.attachments.length) parts.push(`${brief.attachments.length} ${brief.attachments.length === 1 ? "attachment" : "attachments"}`);
  if (brief.files.length) parts.push(`${brief.files.length} tagged ${brief.files.length === 1 ? "file" : "files"}`);
  return parts.join(", ");
}

export function Section({ step, title, description, badge, children }: { step: number; title: string; description?: string; badge?: string; children: ReactNode }) {
  return (
    <section className="border-t border-line px-5 py-5 first:border-t-0 sm:px-6">
      <div className="mb-4 flex items-start gap-3">
        <span className="mt-px flex size-6 shrink-0 items-center justify-center rounded-full bg-brand-50 text-xs font-semibold text-brand-700 ring-1 ring-brand-100">{step}</span>
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-ink">
            {title}
            {badge ? <span className="chip border-brand-100 bg-brand-50 px-1.5 py-0 text-[10px] text-brand-700">{badge}</span> : null}
          </h3>
          {description ? <p className="mt-0.5 text-xs text-muted">{description}</p> : null}
        </div>
      </div>
      <div className="space-y-4 sm:ps-9">{children}</div>
    </section>
  );
}

export function KeyChips({ text, tone, pattern, numbered, onRemove }: { text: string; tone: "brand" | "neutral"; pattern: RegExp; numbered?: boolean; onRemove?: (key: string) => void }) {
  const keys = parseKeys(text);
  if (keys.length === 0) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {keys.map((key, index) => {
        const bad = !pattern.test(key);
        return (
          <span
            key={`${key}-${index}`}
            className={cx(
              "inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-mono text-xs font-medium ring-1 ring-inset",
              bad
                ? "bg-red-50 text-red-700 ring-red-200 dark:bg-red-950/50 dark:text-red-300 dark:ring-red-900"
                : tone === "brand"
                  ? "bg-brand-50 text-brand-700 ring-brand-100"
                  : "bg-subtle text-muted ring-line"
            )}
          >
            {numbered ? <span className="font-sans text-[10px] text-faint">{index + 1}</span> : bad ? <XIcon size={11} /> : <TicketIcon size={11} />}
            {key}
            {onRemove ? (
              <button type="button" className="rounded text-faint hover:text-ink" aria-label={`Remove ${key}`} onClick={() => onRemove(key)}>
                <XIcon size={11} />
              </button>
            ) : null}
          </span>
        );
      })}
    </div>
  );
}

export function Toggle({ checked, onChange, title, description }: { checked: boolean; onChange: (value: boolean) => void; title: string; description: string }) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4 py-2.5">
      <span className="min-w-0">
        <span className="block text-sm font-medium text-ink">{title}</span>
        <span className="mt-0.5 block text-xs leading-relaxed text-muted">{description}</span>
      </span>
      <span className="relative mt-0.5 inline-flex shrink-0">
        <input type="checkbox" role="switch" className="peer sr-only" checked={checked} onChange={(event) => onChange(event.target.checked)} />
        <span className="h-5 w-9 rounded-full bg-line-strong transition peer-checked:bg-brand-600 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-brand-500" />
        <span className="absolute top-0.5 start-0.5 size-4 rounded-full bg-white shadow-sm transition peer-checked:translate-x-4" />
      </span>
    </label>
  );
}

export function readyTool(choices: ToolChoice[] | undefined, current: string, fallback: string) {
  if (choices?.some((item) => item.id === current && item.ready)) return current;
  if (choices?.some((item) => item.id === fallback && item.ready)) return fallback;
  return choices?.find((item) => item.ready)?.id ?? current;
}

export function ToolGroup({ name, label, choices, selected, disabled, onSelect }: { name: string; label: string; choices: ToolChoice[]; selected: string; disabled?: boolean; onSelect: (id: string) => void }) {
  return (
    <div>
      <p className="field-label mb-1.5" id={`${name}-label`}>{label}</p>
      <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-labelledby={`${name}-label`}>
        {choices.map((item) => (
          <OptionCard
            key={item.id}
            name={name}
            checked={!disabled && selected === item.id}
            disabled={disabled || !item.ready}
            onSelect={() => onSelect(item.id)}
            title={item.label}
            summary={item.summary}
          />
        ))}
      </div>
    </div>
  );
}

export function toolLine(choices: ApplicationToolChoices | undefined, tracker: string, scm: string, database: string) {
  if (!choices) return "";
  const name = (list: ToolChoice[], id: string) => list.find((item) => item.id === id)?.label ?? id;
  const trackerName = tracker === "off" ? "no tracker updates" : name(choices.tracker, tracker);
  const databaseName = database === "off" ? "no database" : name(choices.database, database);
  return `${trackerName} · ${name(choices.scm, scm)} · ${databaseName}`;
}

export function OptionCard({ name, checked, disabled, onSelect, title, summary, aside }: { name: string; checked: boolean; disabled?: boolean; onSelect: () => void; title: string; summary: string; aside?: ReactNode }) {
  return (
    <label className="option-card">
      <input type="radio" name={name} checked={checked} disabled={disabled} onChange={onSelect} className="mt-0.5 size-4 shrink-0 accent-brand-600" />
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium text-ink">{title}</span>
          {aside}
        </span>
        <span className="mt-0.5 block text-xs leading-relaxed text-muted">{summary}</span>
      </span>
    </label>
  );
}
