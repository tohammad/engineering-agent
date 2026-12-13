import { ReactNode, useEffect, useState } from "react";

import { PrivacyCase, PrivacyCategoryId, PrivacyOverview, PrivacyRecord, loadPrivacy, runPrivacyCheck } from "../../api";
import { cx, relativeTime } from "../../shared/lib";
import { CheckIcon, ShieldIcon, Spinner } from "../../shared/ui/Icons";

export const kindName: Record<PrivacyCategoryId, string> = {
  email: "Email addresses",
  phone: "Phone numbers",
  "bank-account": "Bank accounts",
  card: "Payment cards",
  "national-id": "National ids",
  "tax-id": "Tax ids",
  "person-name": "Person names",
  "birth-date": "Dates of birth",
  "postal-address": "Postal addresses",
  "ip-address": "Public IP addresses",
  secret: "Secrets and credentials",
};

const howFound: Record<PrivacyCategoryId, string> = {
  email: "Any address, except made-up test domains",
  phone: "International numbers, US style, and any number next to a phone label",
  "bank-account": "IBANs (the check digits must work out) and numbers next to an account label",
  card: "Card numbers that pass the Luhn check",
  "national-id": "US social security numbers",
  "tax-id": "Numbers next to a VAT, tax id or similar label",
  "person-name": "Values of fields named first name, last name, contact and the like",
  "birth-date": "Values next to a date of birth label",
  "postal-address": "Values of street, address line and postal code fields",
  "ip-address": "Public IPv4 addresses (private and local ones are left)",
  secret: "API keys, tokens, passwords, private keys and connection strings",
};

const limits = [
  "It matches the shape of a value and the name of its field. A person's name written inside a sentence is not recognised.",
  "Pictures, scans and other binary files cannot be read, so they are listed as not checked. Set privacy.binary_attachments to skip to keep them from the agent.",
  "The agent also reads the code, and only test data is used while it works: the database it can reach in tests is the test database, never the real one.",
  "Business names are not personal data and are left as they are.",
];

const standIn = /\[[A-Z_]+#[0-9a-f]{4}\]/g;

/** Text with each stand-in drawn as a badge, so what was replaced is easy to see. */
function Highlight({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let at = 0;
  for (const match of text.matchAll(standIn)) {
    parts.push(text.slice(at, match.index));
    parts.push(<mark key={match.index} className="rounded bg-emerald-100 px-1 text-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-200">{match[0]}</mark>);
    at = (match.index ?? 0) + match[0].length;
  }
  parts.push(text.slice(at));
  return <>{parts}</>;
}

function kindOfKey(key: string) {
  if (key.startsWith("pr:")) return "PR review";
  if (key.startsWith("epic:")) return "Story plan";
  if (key.startsWith("data:")) return "Data question";
  if (key.startsWith("adhoc:")) return "Ad hoc change";
  if (key.startsWith("upload:")) return "Upload";
  return /^[A-Z][A-Z0-9]*-\d+/.test(key) ? "Story or bug" : "Other";
}

function Chips({ masked }: { masked: PrivacyRecord["masked"] }) {
  const entries = Object.entries(masked).filter(([, count]) => count) as Array<[PrivacyCategoryId, number]>;
  if (!entries.length) return <span className="text-xs text-faint">nothing found</span>;
  return <span className="flex flex-wrap gap-1">{entries.map(([kind, count]) => <span key={kind} className="rounded-full bg-subtle px-2 py-0.5 text-[11px] ring-1 ring-line">{count} {kindName[kind].toLowerCase()}</span>)}</span>;
}

function Stat({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: "good" | "warn" }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-3">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-faint">{label}</p>
      <p className={cx("mt-1 text-2xl font-semibold tabular-nums", tone === "good" && "text-emerald-700 dark:text-emerald-300", tone === "warn" && "text-amber-700 dark:text-amber-300")}>{value}</p>
      {note ? <p className="mt-0.5 text-xs text-muted">{note}</p> : null}
    </div>
  );
}

/**
 * Data protection: shows, for stakeholders, what is masked before anything reaches the AI, how much has been masked lately and where, what is not
 * covered, and a live check that runs made-up personal data through the real masker so the protection can be seen working. Counts only: no value is
 * ever shown here, because none is kept.
 */
export function Privacy({ token }: { token: string }) {
  const [info, setInfo] = useState<PrivacyOverview | null>(null);
  const [cases, setCases] = useState<PrivacyCase[] | null>(null);
  const [checking, setChecking] = useState(false);
  const [open, setOpen] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    loadPrivacy(token).then(setInfo, (reason) => setError(reason instanceof Error ? reason.message : "Could not load."));
  }, [token]);

  async function check() {
    setChecking(true);
    try {
      setCases((await runPrivacyCheck(token)).cases);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The check did not run.");
    } finally {
      setChecking(false);
    }
  }

  if (!info) return error ? <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p> : <p className="flex items-center gap-2 text-sm text-muted"><Spinner size={14} /> Loading…</p>;
  const on = info.categories.filter((item) => item.on).length;
  return (
    <div className="space-y-6">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-900"><ShieldIcon size={22} /></span>
        <div>
          <h1 className="text-lg font-semibold">Data protection</h1>
          <p className="mt-1 text-sm text-muted">Personal and secret data is masked before anything reaches the AI: what is written in a story, a bug, a log, a pull request, a document or a data question. The AI sees stand-ins such as <mark className="rounded bg-emerald-100 px-1 text-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-200">[EMAIL#a3f9]</mark>, never the original. This page shows it working.</p>
        </div>
      </div>

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="Status">
        <Stat label="Masking" value={info.mode === "mask" ? "On" : "Block"} note={info.mode === "mask" ? "Sensitive values are replaced and work goes on" : "Work with sensitive data is stopped"} tone="good" />
        <Stat label="Kinds covered" value={`${on} of ${info.categories.length}`} note="See the list below" />
        <Stat label={`Masked in ${info.summary.days} days`} value={String(info.summary.total)} note={`in ${info.summary.checks} checks of ${info.summary.pieces} pieces of work`} />
        <Stat label="Not checked" value={String(info.summary.unscanned)} note={info.summary.unscanned ? "Pictures or scans the AI was handed" : "No file was left unchecked"} tone={info.summary.unscanned ? "warn" : "good"} />
      </section>

      <section className="rounded-2xl border border-line bg-surface p-4">
        <p className="text-sm font-semibold">How it works</p>
        <ol className="mt-2 grid gap-3 text-sm text-muted sm:grid-cols-3">
          <li className="rounded-xl bg-subtle p-3"><span className="font-semibold text-ink">1. Anything going to the AI is checked.</span> Every prompt, follow-up, attachment and document, whatever started it: a story, a bug, a PR review, a log search, a data question.</li>
          <li className="rounded-xl bg-subtle p-3"><span className="font-semibold text-ink">2. Sensitive values become stand-ins.</span> The same value always gets the same stand-in, so the AI can still tell two apart, but nothing can be read back from it.</li>
          <li className="rounded-xl bg-subtle p-3"><span className="font-semibold text-ink">3. Only counts are kept.</span> Reports show how many and of what kind, never the values. {info.reportInTracker ? "The same facts are posted on the story in Jira when a run ends." : ""}</li>
        </ol>
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <p className="text-sm font-semibold">See it work</p>
            <p className="text-xs text-muted">Runs made-up personal data through the real masker, right now. None of it is real.</p>
          </div>
          <button type="button" className="btn btn-primary ms-auto" onClick={() => void check()} disabled={checking}>{checking ? <Spinner size={14} /> : <ShieldIcon size={14} />} Run the live check</button>
        </div>
        {cases ? (
          <ul className="space-y-3">
            {cases.map((item) => (
              <li key={item.label} className={cx("rounded-2xl border p-3", item.limit ? "border-amber-300 bg-amber-50/50 dark:border-amber-900 dark:bg-amber-950/20" : "border-line bg-surface")}>
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium">{item.label}{item.total ? <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 ring-1 ring-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-900">{item.total} masked</span> : item.limit ? <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900 ring-1 ring-amber-300 dark:bg-amber-950/50 dark:text-amber-200 dark:ring-amber-900">not caught</span> : <span className="text-[11px] text-faint">nothing to mask</span>}</p>
                <div className="mt-2 grid gap-2 md:grid-cols-2">
                  <div><p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-faint">Written</p><pre className="whitespace-pre-wrap break-words rounded-lg bg-subtle p-2 font-mono text-[11px] text-muted">{item.input}</pre></div>
                  <div><p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-faint">What the AI receives</p><pre className="whitespace-pre-wrap break-words rounded-lg bg-subtle p-2 font-mono text-[11px] text-ink"><Highlight text={item.output} /></pre></div>
                </div>
                {item.limit ? <p className="mt-2 text-xs text-amber-900 dark:text-amber-200">This is a known limit, shown on purpose: a name inside a sentence has no field name or shape to recognise. Names in fields (firstName, contact name and the like) are masked.</p> : null}
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <section>
          <p className="mb-2 text-sm font-semibold">What is covered</p>
          <ul className="card divide-y divide-line overflow-hidden">
            {info.categories.map((item) => (
              <li key={item.id} className="flex items-start gap-3 px-4 py-2.5">
                <span className={cx("mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full text-white", item.on ? "bg-emerald-500" : "bg-slate-400")}>{item.on ? <CheckIcon size={10} strokeWidth={3} /> : null}</span>
                <span className="min-w-0"><span className="block text-sm font-medium">{kindName[item.id]}</span><span className="block text-xs text-muted">{howFound[item.id]}</span></span>
              </li>
            ))}
          </ul>
          {info.allowEmailDomains.length ? <p className="mt-2 text-xs text-faint">Made-up test addresses at {info.allowEmailDomains.slice(0, 4).join(", ")} and similar are left as they are.</p> : null}
        </section>
        <section>
          <p className="mb-2 text-sm font-semibold">What it does not do</p>
          <ul className="space-y-2 rounded-2xl border border-line bg-surface p-4 text-sm text-muted">{limits.map((line) => <li key={line} className="flex gap-2"><span aria-hidden className="mt-1.5 size-1.5 shrink-0 rounded-full bg-amber-500" />{line}</li>)}</ul>
          <p className="mt-2 text-xs text-faint">Stating the limits is part of the proof: this is automatic masking with stated coverage, not a promise that no sensitive word can ever slip through.</p>
        </section>
      </div>

      <section>
        <p className="mb-2 text-sm font-semibold">Recent work</p>
        {info.recent.length ? (
          <ul className="card divide-y divide-line overflow-hidden">
            {info.recent.slice(0, 25).map((record) => (
              <li key={record.key}>
                <button type="button" className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-left hover:bg-subtle" onClick={() => setOpen(open === record.key ? "" : record.key)} aria-expanded={open === record.key}>
                  <span className="w-28 shrink-0 font-mono text-xs">{record.key.length > 22 ? `${record.key.slice(0, 21)}…` : record.key}</span>
                  <span className="w-24 shrink-0 text-[11px] text-faint">{kindOfKey(record.key)}</span>
                  <span className="min-w-0 flex-1"><Chips masked={record.masked} /></span>
                  <span className="text-[11px] text-faint">{record.checks} checks · {relativeTime(record.lastAt)}</span>
                  {record.unscanned.length ? <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] text-amber-900 ring-1 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900">{record.unscanned.length} not checked</span> : null}
                  {record.blocked ? <span className="rounded-full bg-red-50 px-2 py-0.5 text-[11px] text-red-800 ring-1 ring-red-200 dark:bg-red-950/40 dark:text-red-200 dark:ring-red-900">{record.blocked} stopped</span> : null}
                </button>
                {open === record.key ? (
                  <div className="space-y-2 bg-subtle px-4 py-3 text-xs">
                    <p className="text-muted">Found in: {Object.entries(record.bySource).map(([source, count]) => `${count} in ${source === "prompt" ? "what was sent" : source === "attachment" ? "attached files" : "documents"}`).join(", ") || "nothing"}.</p>
                    {record.samples.length ? <div><p className="mb-1 font-medium text-ink">What the AI received, for example</p>{record.samples.map((sample) => <pre key={sample} className="mb-1 whitespace-pre-wrap rounded bg-surface p-2 font-mono text-[11px] ring-1 ring-line">…<Highlight text={sample} />…</pre>)}</div> : null}
                    {record.unscanned.length ? <p className="text-amber-900 dark:text-amber-200">Not checked: {record.unscanned.join(", ")}</p> : null}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted">Nothing has been sent to the AI since this was switched on. Start a task and it appears here.</p>}
      </section>
    </div>
  );
}
