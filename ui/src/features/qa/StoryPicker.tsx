import { useEffect, useRef, useState } from "react";

import { FoundStory, searchQaStories } from "../../api";
import { cx } from "../../shared/lib";
import { SearchIcon, Spinner, TicketIcon, XIcon } from "../../shared/ui/Icons";

const statusTone = (status: string) => (/done|closed|resolved|complete/i.test(status) ? "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900" : /progress|review|test|develop/i.test(status) ? "bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900" : "bg-subtle text-muted ring-line");

/** Search for the story to test: by key (PROJ-123), by number (123), or by words of its title. Picking one runs only its tests. */
export function StoryPicker({ token, app, value, onChange, hint }: { token: string; app: string; value: FoundStory | null; onChange: (story: FoundStory | null) => void; /** What to say under the chosen story. Defaults to what picking a story means when running tests. */ hint?: (story: FoundStory) => string }) {
  const [text, setText] = useState("");
  const [found, setFound] = useState<FoundStory[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const request = useRef(0);

  // A moment after the last key, so a fast typist sends one search, and a slow answer never replaces a newer one.
  useEffect(() => {
    if (!open) return;
    const mine = ++request.current;
    setBusy(true);
    const timer = window.setTimeout(() => {
      searchQaStories(token, app, text).then(
        (result) => { if (mine === request.current) { setFound(result.stories); setError(""); setActive(0); setBusy(false); } },
        (reason) => { if (mine === request.current) { setError(reason instanceof Error ? reason.message : "The search did not work."); setFound([]); setBusy(false); } }
      );
    }, text ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [text, open, app, token]);

  useEffect(() => {
    const away = (event: MouseEvent) => box.current && !box.current.contains(event.target as Node) && setOpen(false);
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, []);

  const pick = (story: FoundStory) => { onChange(story); setOpen(false); setText(""); };

  if (value) {
    return (
      <div className="flex items-center gap-3 rounded-xl border border-brand-500 bg-brand-50 px-3.5 py-3 ring-1 ring-brand-500">
        <TicketIcon size={18} className="shrink-0 text-brand-600" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm"><span className="font-mono font-semibold">{value.key}</span> <span className="text-muted">{value.summary}</span></p>
          <p className="text-xs text-muted">{hint ? hint(value) : `Only the tests that mention ${value.key} in their title will run.`}</p>
        </div>
        <button type="button" className="btn btn-ghost px-2" onClick={() => onChange(null)} aria-label="Choose a different story"><XIcon size={14} /></button>
      </div>
    );
  }

  return (
    <div ref={box} className="relative">
      <div className="relative">
        <SearchIcon size={16} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-faint" />
        <input
          className="input mt-0 ps-9 pe-9"
          value={text}
          placeholder="Search by key, number or words, e.g. PROJ-123 or “sign in”"
          role="combobox"
          aria-expanded={open}
          aria-controls="qa-story-results"
          aria-label="Search for a story"
          onFocus={() => setOpen(true)}
          onChange={(event) => { setText(event.target.value); setOpen(true); }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") { event.preventDefault(); setActive((index) => Math.min(index + 1, found.length - 1)); }
            else if (event.key === "ArrowUp") { event.preventDefault(); setActive((index) => Math.max(index - 1, 0)); }
            else if (event.key === "Enter" && open && found[active]) { event.preventDefault(); pick(found[active]); }
            else if (event.key === "Escape") setOpen(false);
          }}
        />
        {busy ? <Spinner size={14} className="absolute end-3 top-1/2 -translate-y-1/2 text-faint" /> : null}
      </div>
      {open ? (
        <ul id="qa-story-results" role="listbox" className="absolute z-20 mt-1.5 max-h-80 w-full overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-xl">
          {error ? <li className="px-3 py-3 text-sm text-red-700 dark:text-red-400">{error}</li> : null}
          {!error && !busy && found.length === 0 ? <li className="px-3 py-3 text-sm text-muted">{text ? "No story matches that." : "No stories yet."}</li> : null}
          {!error && !text && found.length > 0 ? <li className="px-3 pt-2 pb-1 text-[11px] font-semibold tracking-wider text-faint uppercase" aria-hidden>Recently updated</li> : null}
          {found.map((story, index) => (
            <li key={story.key} role="option" aria-selected={index === active}>
              <button type="button" onMouseEnter={() => setActive(index)} onClick={() => pick(story)} className={cx("flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-start", index === active ? "bg-subtle" : "")}>
                <span className="mt-px shrink-0 font-mono text-sm font-semibold">{story.key}</span>
                <span className="min-w-0 flex-1 text-sm">{story.summary}</span>
                <span className="flex shrink-0 flex-col items-end gap-1">
                  <span className={cx("rounded-full px-2 py-px text-[11px] ring-1 ring-inset", statusTone(story.status))}>{story.status}</span>
                  <span className="text-[11px] text-faint">{story.issueType}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
