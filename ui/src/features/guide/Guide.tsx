import { useEffect, useState } from "react";

import { Reference, loadReference } from "../../api";
import { cx } from "../../shared/lib";
import { CheckIcon, CopyIcon, Spinner } from "../../shared/ui/Icons";
import { screenGuides } from "./screens";

type Tab = "screens" | "cli" | "files" | "labels" | "costs" | "security";

const tabs: Array<{ id: Tab; label: string }> = [
  { id: "screens", label: "Screens" },
  { id: "cli", label: "Command line" },
  { id: "files", label: "Settings and files" },
  { id: "labels", label: "Jira labels" },
  { id: "costs", label: "Costs" },
  { id: "security", label: "Security" },
];

/** Copies text, and shows for a moment that it did. */
function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-ghost shrink-0 px-2 py-1 text-xs"
      aria-label={`${label}: ${text}`}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          window.setTimeout(() => setDone(false), 1500);
        } catch {
          // The browser refused. The text is on screen to copy by hand.
        }
      }}
    >
      {done ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
      {done ? "Copied" : label}
    </button>
  );
}

function Command({ text }: { text: string }) {
  return (
    <div className="flex items-start gap-2 rounded-lg border border-line bg-subtle px-3 py-2">
      <code className="min-w-0 flex-1 font-mono text-[13px] leading-relaxed break-words whitespace-pre-wrap">{text}</code>
      <CopyButton text={text} />
    </div>
  );
}

/** Where the agent is run from, the commands, every option, the config files, and the labels: what a person needs to drive it by hand. */
export function Guide({ token }: { token: string }) {
  const [reference, setReference] = useState<Reference | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<Tab>(() => {
    try {
      const wanted = sessionStorage.getItem("guide-tab");
      sessionStorage.removeItem("guide-tab");
      return tabs.some((item) => item.id === wanted) ? (wanted as Tab) : "cli";
    } catch {
      return "cli";
    }
  });
  const [section] = useState(() => {
    try {
      const wanted = sessionStorage.getItem("guide-section") ?? "";
      sessionStorage.removeItem("guide-section");
      return wanted;
    } catch {
      return "";
    }
  });

  useEffect(() => {
    loadReference(token).then(setReference, (reason) => setError(reason instanceof Error ? reason.message : "The guide could not be loaded."));
  }, [token]);

  useEffect(() => {
    if (tab !== "screens" || !section || !reference) return;
    document.getElementById(`screen-${section}`)?.scrollIntoView({ block: "start" });
  }, [tab, section, reference]);

  if (error) return <p role="alert" className="text-sm text-red-700 dark:text-red-400">{error}</p>;
  if (!reference) return <p className="flex items-center gap-2 text-sm text-muted"><Spinner size={16} />Loading the guide</p>;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Guide</h1>
        <p className="mt-1 text-sm text-muted">What each screen is for and how to use it, then the terminal, the files, and the labels that control a run.</p>
      </div>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Guide sections">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => setTab(item.id)}
            className={cx("rounded-full border px-3.5 py-1.5 text-sm transition", tab === item.id ? "border-ink bg-ink text-surface" : "border-line bg-surface text-muted hover:border-line-strong hover:text-ink")}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === "screens" ? <ScreensTab /> : null}
      {tab === "cli" ? <CliTab reference={reference} /> : null}
      {tab === "files" ? <FilesTab reference={reference} /> : null}
      {tab === "labels" ? <LabelsTab reference={reference} /> : null}
      {tab === "costs" ? <CostsTab reference={reference} /> : null}
      {tab === "security" ? <SecurityTab reference={reference} /> : null}

      <ul className="list-disc space-y-1 ps-5 text-xs text-muted">
        {reference.notes.map((note) => <li key={note}>{note}</li>)}
      </ul>
    </div>
  );
}

function ScreensTab() {
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">Each screen links here. The link opens this tab on that screen, so the benefit and the steps are next to the work.</p>
      {screenGuides.map((item) => (
        <section key={item.id} id={`screen-${item.id}`} className="card scroll-mt-4 space-y-2 p-4">
          <h2 className="text-sm font-semibold text-ink">{item.title}</h2>
          <p className="text-sm text-muted">{item.benefit}</p>
          <ul className="list-disc space-y-1 ps-5 text-sm text-ink">
            {item.usage.map((step) => <li key={step}>{step}</li>)}
          </ul>
        </section>
      ))}
    </div>
  );
}

function CliTab({ reference }: { reference: Reference }) {
  return (
    <div className="space-y-6">
      <section className="card space-y-3 p-4">
        <p className="section-title">Before you start</p>
        <p className="text-sm text-muted">Open a terminal in the agent's <span className="font-mono">backend</span> folder. Every command below starts with <span className="font-mono">npm run</span>. The options that follow <span className="font-mono">--</span> go to the agent.</p>
        <Command text="cd backend" />
      </section>

      <section className="space-y-3">
        <p className="section-title">Commands</p>
        {reference.commands.map((item) => (
          <div key={item.id} className="card space-y-2 p-4">
            <p className="text-sm">{item.summary}</p>
            <Command text={item.command} />
            <p className="text-xs font-medium text-muted">Examples</p>
            {item.examples.map((example) => <Command key={example} text={example} />)}
          </div>
        ))}
      </section>

      <section className="space-y-3">
        <p className="section-title">Options for <span className="font-mono">npm run agent</span></p>
        {reference.runOptions.map((group) => (
          <div key={group.title} className="card overflow-hidden">
            <div className="border-b border-line bg-subtle/60 px-4 py-2.5">
              <p className="text-sm font-semibold">{group.title}</p>
              <p className="text-xs text-muted">{group.hint}</p>
            </div>
            <ul className="divide-y divide-line">
              {group.options.map((option) => (
                <li key={option.flag} className="px-4 py-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <code className="font-mono text-[13px] font-semibold break-all">{option.flag}{option.value}</code>
                    <CopyButton text={option.flag + (option.value.startsWith("=") ? "=" : "")} label="Copy flag" />
                  </div>
                  <p className="mt-0.5 text-sm text-muted">{option.summary}</p>
                  {option.choices ? (
                    <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                      Choices:
                      {option.choices.map((choice) => <span key={choice} className="rounded-md bg-subtle px-1.5 py-0.5 font-mono ring-1 ring-line">{choice}</span>)}
                    </p>
                  ) : null}
                  {option.default ? <p className="mt-0.5 text-xs text-faint">Default: {option.default}</p> : null}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
    </div>
  );
}

function FilesTab({ reference }: { reference: Reference }) {
  const groups = [...new Set(reference.environment.map((item) => item.group))];
  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <p className="section-title">Files that control the agent</p>
        <p className="text-sm text-muted">Change a file, then restart <span className="font-mono">npm run agent:listen</span>. Each path can be copied or opened in VS Code.</p>
        {reference.configFiles.map((file) => (
          <div key={file.path} className="card space-y-2 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-semibold">{file.name}</p>
              {!file.exists ? <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] text-amber-800 ring-1 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900">Not created yet</span> : null}
              <a className="btn btn-ghost ms-auto px-2 py-1 text-xs" href={`vscode://file${file.path}`}>Open in VS Code</a>
            </div>
            <Command text={file.path} />
            <p className="text-sm">{file.controls}</p>
            <p className="text-sm text-muted"><span className="font-medium text-ink">Change it</span> {file.changeWhen.charAt(0).toLowerCase()}{file.changeWhen.slice(1)}</p>
            {file.sections?.length ? (
              <dl className="grid gap-x-4 gap-y-1 pt-1 text-xs sm:grid-cols-[auto_1fr]">
                {file.sections.map((section) => (
                  <div key={section.key} className="contents">
                    <dt className="font-mono font-semibold">{section.key}:</dt>
                    <dd className="text-muted">{section.summary}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </div>
        ))}
      </section>

      <section className="space-y-3">
        <p className="section-title">Keys and tokens in backend/.env</p>
        <p className="text-sm text-muted">Only the names are shown, and whether each one is set. The values are never sent to this page.</p>
        {groups.map((group) => (
          <div key={group} className="card overflow-hidden">
            <p className="border-b border-line bg-subtle/60 px-4 py-2 text-sm font-semibold">{group}</p>
            <ul className="divide-y divide-line">
              {reference.environment.filter((item) => item.group === group).map((item) => (
                <li key={item.name} className="flex items-start gap-3 px-4 py-2">
                  <span className={cx("mt-1.5 size-2 shrink-0 rounded-full", item.set ? "bg-emerald-500" : "bg-slate-300 dark:bg-slate-600")} title={item.set ? "Set" : "Not set"} />
                  <div className="min-w-0 flex-1">
                    <code className="font-mono text-[13px]">{item.name}</code>
                    <p className="text-xs text-muted">{item.summary}</p>
                  </div>
                  <span className="shrink-0 text-xs text-faint">{item.set ? "Set" : "Not set"}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
    </div>
  );
}

function LabelsTab({ reference }: { reference: Reference }) {
  return (
    <section className="space-y-3">
      <div className="card space-y-2 p-4 text-sm">
        <p className="font-semibold">What starts the agent from Jira</p>
        <ul className="list-disc space-y-1 pl-5 text-muted">
          <li><span className="font-mono text-ink">refine-story</span> label on a story: rewrites it in the team's format, marks unknowns TO CONFIRM, scores it and fills its fields.</li>
          <li><span className="font-mono text-ink">Grooming</span> status: only checks the story and gives feedback. Nothing is rewritten or built.</li>
          <li><span className="font-mono text-ink">AI Implementation</span> status: checks the story, then builds it. A story that fails the check goes to Needs Info with questions.</li>
          <li><span className="font-mono text-ink">adhoc-change</span> label on a task that names a repository and a target branch: the agent makes the change on that branch and waits; comment "approve" to push it (and deploy it), or "discard".</li>
          <li><span className="font-mono text-ink">ask data: …</span> comment on any issue: a question for the data guide (what a field means, where data goes, how many records), answered in a reply on the same issue.</li>
          <li><span className="font-mono text-ink">create-stories</span> label on an epic, or a comment "create stories": creates the stories under the epic from its description and attachments.</li>
        </ul>
        <p className="text-xs text-faint">The names above are the defaults and are set in <span className="font-mono">agent.yaml</span>. Refine and grooming use one checklist, so a refined story passes grooming.</p>
      </div>
      <p className="text-sm text-muted">Put one of these labels on a Jira story to change how its run goes, without touching any file. Each label adds the flags beside it to the application's defaults, for that story only.</p>
      {reference.labels.length === 0 ? <p className="text-sm text-muted">No labels are set up. Add them under <span className="font-mono">intake.label_args</span> in <span className="font-mono">agent.yaml</span>.</p> : null}
      <ul className="card divide-y divide-line overflow-hidden">
        {reference.labels.map((item) => (
          <li key={item.label} className="flex flex-wrap items-center gap-2 px-4 py-2.5">
            <span className="rounded-md bg-subtle px-2 py-0.5 font-mono text-[13px] font-semibold ring-1 ring-line">{item.label}</span>
            <span className="min-w-0 flex-1 font-mono text-xs text-muted break-words">{item.flags.join(" ")}</span>
            <CopyButton text={item.label} label="Copy label" />
          </li>
        ))}
      </ul>
    </section>
  );
}

const levelLabel: Record<string, string> = { free: "No extra cost", licensed: "Licensed, no per-use charge", metered: "Metered: can cost money", infrastructure: "Uses paid infrastructure" };
const levelStyle: Record<string, string> = {
  free: "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-900",
  licensed: "bg-sky-50 text-sky-700 ring-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:ring-sky-900",
  metered: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-900",
  infrastructure: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-900",
};

function CostsTab({ reference }: { reference: Reference }) {
  const costs = reference.costs ?? [];
  return (
    <section className="space-y-3">
      <p className="text-sm text-muted">What using each tool can cost. A tool marked as able to cost money shows a warning where you start a run, and again when it starts. Prices depend on your own plans, so check these with whoever owns each account.</p>
      <ul className="card divide-y divide-line overflow-hidden">
        {costs.map((item) => (
          <li key={item.id} className="space-y-1 px-4 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-semibold">{item.label}</p>
              <span className={cx("rounded-full px-2 py-0.5 text-[11px] font-medium ring-1", levelStyle[item.level])}>{levelLabel[item.level]}</span>
              {item.warn ? <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900 dark:bg-amber-900/50 dark:text-amber-200">Warns before use</span> : null}
              <span className="ms-auto text-xs text-faint">{item.configured ? "Set up" : "Not set up"}</span>
            </div>
            <p className="text-sm text-muted">{item.summary}</p>
          </li>
        ))}
      </ul>
      <p className="text-xs text-faint">An application can change a note or the warning in <span className="font-mono">costs:</span> in its <span className="font-mono">policy.yaml</span>.</p>
    </section>
  );
}

const warningStyle: Record<string, string> = {
  high: "border-red-200 bg-red-50 text-red-900 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200",
  medium: "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200",
  info: "border-line bg-subtle text-ink",
};
const warningLabel: Record<string, string> = { high: "Fix this", medium: "Should fix", info: "Be aware" };

function SecurityTab({ reference }: { reference: Reference }) {
  const security = reference.security;
  if (!security) return <p className="text-sm text-muted">This server does not send a security overview. Restart it on the latest version.</p>;
  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <p className="section-title">About this set-up</p>
        {security.warnings.length === 0 ? <p className="text-sm text-muted">Nothing to flag.</p> : null}
        {security.warnings.map((item) => (
          <div key={item.id} className={cx("rounded-xl border px-4 py-3", warningStyle[item.level])}>
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-semibold">{item.title}</p>
              <span className="rounded-full bg-white/60 px-2 py-0.5 text-[11px] font-medium dark:bg-black/20">{warningLabel[item.level]}</span>
            </div>
            <p className="mt-1 text-sm">{item.detail}</p>
          </div>
        ))}
      </section>

      <section className="space-y-3">
        <p className="section-title">What leaves this machine</p>
        <p className="text-sm text-muted">Anything you type, attach, or put in a Jira story that the agent reads can be sent to the services below. A warning appears where you start a run when it applies.</p>
        <ul className="card divide-y divide-line overflow-hidden">
          {security.dataFlows.map((flow) => (
            <li key={flow.id} className="space-y-1 px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-semibold">{flow.label}</p>
                <span className="text-xs text-muted">to {flow.goesTo}</span>
                <span className={cx("rounded-full px-2 py-0.5 text-[11px] font-medium ring-1", flow.leaves ? "bg-rose-50 text-rose-700 ring-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:ring-rose-900" : "bg-subtle text-muted ring-line")}>{flow.leaves ? "Leaves your network" : "Your own service"}</span>
                <span className="ms-auto text-xs text-faint">{flow.configured ? "Set up" : "Not set up"}</span>
              </div>
              <p className="text-sm text-muted">{flow.what}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-3">
        <p className="section-title">Secret checking</p>
        <p className="text-sm text-muted">
          Notes, the requirement, attached files and Jira stories are scanned for keys, passwords, tokens, private keys and card numbers. Mode: <span className="font-mono font-semibold">{security.secrets.mode}</span>
          {security.secrets.mode === "confirm" ? " (you are asked to confirm before it is sent; a Jira story with one is held back)." : security.secrets.mode === "block" ? " (it is never sent)." : " (not checked)."} It looks at shape only, so it can miss a secret with no recognisable form, and can flag something harmless. An application sets this in <span className="font-mono">security:</span> in its <span className="font-mono">policy.yaml</span>.
        </p>
        {security.secrets.sensitiveEnvironments.length ? <p className="text-sm text-muted">Sensitive environments: <span className="font-mono">{security.secrets.sensitiveEnvironments.join(", ")}</span>. A deploy to one is flagged.</p> : null}
      </section>

      <section className="space-y-3">
        <p className="section-title">What the agent already does</p>
        <ul className="card divide-y divide-line overflow-hidden">
          {security.safeguards.map((item) => (
            <li key={item.label} className="px-4 py-3">
              <p className="text-sm font-semibold">{item.label}</p>
              <p className="text-sm text-muted">{item.detail}</p>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
