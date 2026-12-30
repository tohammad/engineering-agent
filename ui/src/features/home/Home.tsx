import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { Catalog, createSchedule, createSequence, readApplication, startPrReview } from "../../api";
import { runCostNotes, type CostNote } from "../costs/costs";
import type { MessageKey } from "../../i18n/locales/en";
import { useT } from "../../shared/preferences";
import { Dashboard, NeedsYou } from "./Dashboard";
import { CostNotice } from "../costs/CostNotice";
import { SecurityNotice } from "../security/SecurityNotice";
import { HowFar, readHowFar } from "../../shared/ui/HowFar";
import { BranchChoice, BranchFields, branchProblem, noBranchChoice, useBranches } from "../../shared/ui/BranchFields";
import { RunView, accountForStory, applicationFor, cx, keyExamples, keyRegExp, localInputValue, readKeys, statusMeta } from "../../shared/lib";
import { BugIcon, ClockIcon, PullRequestIcon, SearchIcon, SendIcon, Spinner, TicketIcon, WrenchIcon } from "../../shared/ui/Icons";
import { MicButton } from "../voice/MicButton";
import { joinText, normalizeKeys } from "../voice/text";

export type Mode = "story" | "investigate" | "resolve" | "review" | "schedule" | "logs";

const modes: Array<{ id: Mode; label: MessageKey; icon: ReactNode }> = [
  { id: "story", label: "home.mode.story", icon: <TicketIcon size={15} /> },
  { id: "investigate", label: "home.mode.investigate", icon: <BugIcon size={15} /> },
  { id: "resolve", label: "home.mode.resolve", icon: <WrenchIcon size={15} /> },
  { id: "review", label: "home.mode.review", icon: <PullRequestIcon size={15} /> },
  { id: "schedule", label: "home.mode.schedule", icon: <ClockIcon size={15} /> },
  { id: "logs", label: "home.mode.logs", icon: <SearchIcon size={15} /> },
];

/** The path a story takes, in the words stakeholders use. */
const lifecycle = [
  { name: "Groom", detail: "Checks the story is ready" },
  { name: "Plan", detail: "Finds what the change touches" },
  { name: "Build", detail: "Writes the code and tests" },
  { name: "Verify", detail: "Runs only the related tests" },
  { name: "Review", detail: "AI review, then a pull request" },
  { name: "Ship", detail: "Deploys to sandbox, status in Jira" },
];

interface Props {
  /** What the assistant filled in. A new nonce puts the text in the box again, even if it is the same words. */
  seed?: { mode: Mode; text: string; nonce: number } | null;
  catalog: Catalog;
  token: string;
  mode: Mode;
  onMode: (mode: Mode) => void;
  tasks: RunView[];
  /** Starts the stories now with the settings of the full form. Resolves when the run is accepted. */
  onStartStories: (keys: string[], only?: string, branches?: BranchChoice) => Promise<void>;
  onOpenTask: (id: string) => void;
  /** Leave the home screen for a view, carrying what was typed. */
  onGo: (view: "review" | "schedule" | "logs" | "story" | "guide" | "usage", text: string) => void;
  /** The full form behind "More options". */
  onMoreOptions: () => void;
  /** What a run started from this box may cost. Empty when it costs nothing extra. */
  costNotes: CostNote[];
  /** What a run started from this box sends out of the machine. */
  securityNotes: CostNote[];
  /** Called when something that may cost has started, so the cost is flashed at that moment. */
  onStarted: () => void;
  /** Opens the guide on this screen's benefit and usage. */
  onHelp: () => void;
}

/**
 * One box, four things to ask for. The chip under the box says which: a story to start, a pull request to review, stories
 * to run later, or a question about the logs. What is typed is checked before anything is sent.
 */
export function Home({ seed, catalog, token, mode, onMode, tasks, onStartStories, onOpenTask, onGo, onMoreOptions, costNotes, securityNotes, onStarted, onHelp }: Props) {
  const t = useT();
  const [text, setText] = useState("");
  const [when, setWhen] = useState(() => localInputValue(new Date(Math.ceil((Date.now() + 3_600_000) / 900_000) * 900_000)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [branches, setBranches] = useState(noBranchChoice);
  const [only, setOnly] = useState(readHowFar);
  const box = useRef<HTMLTextAreaElement>(null);
  const pattern = keyRegExp(catalog);
  // So that "proj 123", as speech recognition writes it, becomes PROJ-123.
  const prefixes = [...new Set(catalog.applications.flatMap((app) => app.projects))];

  // The box grows with what is typed, up to a limit, and the cursor is in it when the mode changes.
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 200)}px`;
  }, [text, mode]);
  useEffect(() => {
    box.current?.focus();
  }, [mode]);
  useEffect(() => setError(""), [mode, text, branches]);
  useEffect(() => {
    if (!seed) return;
    setText(seed.text);
    window.setTimeout(() => box.current?.focus(), 0);
    // Only when the assistant sends something new.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed?.nonce]);

  const typedKeys = mode === "story" || mode === "investigate" || mode === "resolve" ? readKeys(text, pattern).keys : [];
  const typedKey = typedKeys[0];
  // The branches offered are those of the application the bug belongs to.
  const branchApp = (typedKey ? applicationFor(catalog, typedKey)?.id : readApplication()) || catalog.applications[0]?.id || "";
  const repositories = useBranches(branchApp, mode === "resolve");
  const sharedName = typedKeys.length > 1 && branches.branch ? "Each bug gets its own branch. Clear the branch name, or fix one bug at a time." : "";

  const placeholder: Record<Mode, string> = {
    story: t("home.placeholder.story", { example: keyExamples(catalog) }),
    investigate: t("home.placeholder.investigate", { example: keyExamples(catalog) }),
    resolve: t("home.placeholder.resolve", { example: keyExamples(catalog) }),
    review: t("home.placeholder.review"),
    schedule: t("home.placeholder.schedule", { example: keyExamples(catalog) }),
    logs: t("home.placeholder.logs"),
  };

  async function send() {
    const value = text.trim();
    if (!value) return setError(mode === "investigate" || mode === "resolve" ? "Enter at least one bug key." : mode === "review" ? "Paste a pull request URL first." : mode === "logs" ? "Say what to look into." : "Enter at least one story key.");
    setBusy(true);
    setError("");
    try {
      if (mode === "story" || mode === "investigate" || mode === "resolve") {
        const { keys, problem } = readKeys(value, pattern);
        if (problem) return setError(problem);
        const wrongBranch = mode === "resolve" ? sharedName || branchProblem(branches, repositories) : "";
        if (wrongBranch) return setError(wrongBranch);
        await onStartStories(keys, mode === "investigate" ? "investigate-bug" : mode === "resolve" ? "resolve-bug" : only, mode === "resolve" ? branches : undefined);
        onStarted();
        setText("");
        setBranches(noBranchChoice);
      } else if (mode === "schedule") {
        const { keys, problem } = readKeys(value, pattern);
        if (problem) return setError(problem);
        const date = new Date(when);
        if (Number.isNaN(date.getTime())) return setError("Pick a date and time.");
        const later = { stories: keys.join(","), only, at: date.toISOString() };
        // Several stories are built one after another, each on the one before.
        if (keys.length > 1) await createSequence(token, { ...later, stack: true });
        else await createSchedule(token, later);
        onStarted();
        setText("");
        onGo("schedule", "");
      } else if (mode === "review") {
        await startPrReview(token, { ref: value });
        onStarted();
        setText("");
        onGo("review", "");
      } else {
        onGo("logs", value);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That did not work.");
    } finally {
      setBusy(false);
    }
  }

  // The first enabled application that has its own text decides it; without one, the words are about the agent alone.
  const own = catalog.applications.find((item) => item.home)?.home;
  const home = {
    headline: own?.headline ?? t("home.headline"),
    intro: own?.intro ?? t("home.intro"),
  };

  const active = tasks.filter((task) => task.status === "running" || task.status === "awaiting");
  const boxAccount = typedKey ? accountForStory(catalog, typedKey, "") : "";
  const shownCosts = boxAccount ? runCostNotes(catalog, { accountId: boxAccount }) : costNotes;

  return (
    <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col px-4 pt-6 pb-16 sm:pt-10">
      <NeedsYou tasks={tasks} onOpenTask={onOpenTask} />
      <p className="text-center text-xs font-semibold tracking-wide text-brand-700 uppercase dark:text-brand-300">{catalog.product.name}</p>
      <h1 dir="auto" className="mt-2 text-center text-3xl font-semibold tracking-tight sm:text-4xl">{home.headline}</h1>
      <p dir="auto" className="mx-auto mt-3 max-w-xl text-center text-sm text-muted">{home.intro}</p>

      <form
        className="mt-8 rounded-3xl border border-line-strong bg-surface p-3 shadow-sm transition focus-within:border-brand-500 focus-within:ring-3 focus-within:ring-brand-500/15 sm:p-4"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <textarea
          ref={box}
          rows={1}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void send();
            }
          }}
          placeholder={placeholder[mode]}
          aria-label={t(modes.find((item) => item.id === mode)!.label)}
          spellCheck={false}
          className="block max-h-[200px] w-full resize-none bg-transparent px-1 py-1.5 text-base leading-relaxed outline-none placeholder:text-faint"
        />
        {mode === "resolve" ? (
          // Enter in a branch field picks a suggestion; it must not start the fix.
          <div className="mt-2 border-t border-line px-1 pt-3" onKeyDown={(event) => event.key === "Enter" && event.preventDefault()}>
            <BranchFields value={branches} onChange={setBranches} repositories={repositories} branchDefault="The bug key" />
            {sharedName ? <p role="alert" className="mt-2 text-xs text-red-700 dark:text-red-300">{sharedName}</p> : null}
          </div>
        ) : null}
        <div className="mt-2 flex items-center gap-2">
          {mode === "schedule" ? (
            <label className="flex min-w-0 items-center gap-2 text-xs text-muted">
              <ClockIcon size={14} className="shrink-0" />
              <input type="datetime-local" value={when} onChange={(event) => setWhen(event.target.value)} className="min-w-0 rounded-md border border-line bg-subtle px-2 py-1 text-xs text-ink" aria-label="Start at" />
            </label>
          ) : mode === "story" || mode === "investigate" || mode === "resolve" ? (
            <button type="button" className="text-xs font-medium text-muted hover:text-ink" onClick={onMoreOptions}>{t("home.moreOptions")}</button>
          ) : (
            <span />
          )}
          {mode === "story" || mode === "schedule" ? <HowFar catalog={catalog} value={only} onChange={setOnly} className="min-w-0 rounded-md border border-line bg-subtle px-2 py-1 text-xs text-ink" /> : null}
          <span className="ms-auto flex items-center gap-2">
            <MicButton label={t("home.speak")} onText={(spoken) => setText((current) => joinText(current, mode === "story" || mode === "investigate" || mode === "resolve" || mode === "schedule" ? normalizeKeys(spoken, prefixes) : spoken))} />
            <button type="submit" disabled={busy} aria-label={t("home.send")} className="btn btn-primary size-9 shrink-0 rounded-full p-0">
              {busy ? <Spinner size={16} /> : <SendIcon size={18} />}
            </button>
          </span>
        </div>
      </form>
      {error ? <p role="alert" className="mt-2 px-2 text-sm text-red-700 dark:text-red-400">{error}</p> : null}
      {mode !== "logs" ? <div className="mt-3 space-y-2"><SecurityNotice notes={securityNotes} /><CostNotice notes={shownCosts} /></div> : null}

      <div className="mt-4 flex flex-wrap justify-center gap-2" role="tablist" aria-label="What to do">
        {modes.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={mode === item.id}
            onClick={() => onMode(item.id)}
            className={cx("inline-flex items-center gap-1.5 rounded-full border px-3.5 py-2 text-sm transition", mode === item.id ? "border-ink bg-ink text-surface" : "border-line bg-surface text-muted hover:border-line-strong hover:text-ink")}
          >
            {item.icon}{t(item.label)}
          </button>
        ))}
      </div>

      <p className="mt-4 text-center text-xs text-muted">
        <button type="button" className="font-medium text-brand-700 underline-offset-2 hover:underline dark:text-brand-300" onClick={onHelp}>Why this screen, and how to use it</button>
        <span className="mx-2 text-faint">·</span>
        {t("home.terminal")}{" "}
        <button type="button" className="font-medium text-brand-700 underline-offset-2 hover:underline dark:text-brand-300" onClick={() => onGo("guide", "")}>{t("home.openGuide")}</button>
      </p>

      {tasks.length === 0 ? <ol className="mt-8 grid grid-cols-3 gap-2 text-center text-xs text-muted sm:grid-cols-6" aria-label="How a story ships">
        {lifecycle.map((step, index) => (
          <li key={step.name} className="rounded-xl border border-line bg-surface px-2 py-2.5">
            <span className="block font-mono text-[10px] text-faint">{index + 1}</span>
            <span className="block font-medium text-ink">{step.name}</span>
            <span className="mt-0.5 block leading-snug">{step.detail}</span>
          </li>
        ))}
      </ol> : null}

      <Dashboard token={token} tasks={tasks} onOpenTask={onOpenTask} onUsage={() => onGo("usage", "")} />
    </div>
  );
}
