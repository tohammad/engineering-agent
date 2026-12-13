import { useCallback, useEffect, useState } from "react";

import { CredentialService, MyCredential, MyCredentials, loadMyCredentials, removeMyCredential, saveMyCredential, testMyCredential } from "../../api";
import { cx } from "../../shared/lib";
import { AlertIcon, CheckIcon, Spinner } from "../../shared/ui/Icons";

const clock = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

function Row({ token, item, canSave, onChange }: { token: string; item: MyCredential; canSave: boolean; onChange: (next: MyCredential) => void }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<"" | "save" | "test" | "remove">("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  const dirty = Object.values(draft).some((value) => value.trim() !== "");

  async function run(kind: "save" | "test" | "remove") {
    setBusy(kind);
    setError("");
    setNote("");
    try {
      if (kind === "save") {
        const { credential } = await saveMyCredential(token, item.service, draft);
        onChange(credential);
        setDraft({});
        setOpen(false);
        setNote("Saved. Use Test to check that the service accepts it.");
      } else if (kind === "remove") {
        await removeMyCredential(token, item.service);
        onChange({ ...item, saved: false, meta: {}, secretsSaved: Object.fromEntries(Object.keys(item.secretsSaved).map((name) => [name, false])), updatedAt: undefined, lastCheck: undefined });
        setNote("Removed.");
      } else {
        const result = await testMyCredential(token, item.service);
        if (result.ok === false) setError(result.message);
        else setNote(result.message);
        if (result.ok !== null) onChange({ ...item, lastCheck: { at: new Date().toISOString(), ok: result.ok } });
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That did not work.");
    } finally {
      setBusy("");
    }
  }

  return (
    <li className="space-y-2 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-sm font-medium text-ink">{item.label}</span>
        {item.saved ? (
          <span className="inline-flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-400"><CheckIcon size={13} />Saved{item.updatedAt ? ` ${clock(item.updatedAt)}` : ""}</span>
        ) : (
          <span className="text-xs text-muted">Not saved</span>
        )}
        {item.lastCheck ? <span className={cx("text-xs", item.lastCheck.ok ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-300")}>{item.lastCheck.ok ? "Accepted" : "Refused"} {clock(item.lastCheck.at)}</span> : null}
        <span className="ms-auto flex flex-wrap gap-1">
          <button type="button" className="btn btn-ghost px-2 py-1 text-xs" disabled={!canSave || busy !== ""} onClick={() => setOpen((value) => !value)}>{open ? "Cancel" : item.saved ? "Change" : "Add"}</button>
          {item.saved ? <button type="button" className="btn btn-ghost px-2 py-1 text-xs" disabled={busy !== ""} onClick={() => void run("test")}>{busy === "test" ? <Spinner size={12} /> : null}Test</button> : null}
          {item.saved ? <button type="button" className="btn btn-ghost px-2 py-1 text-xs" disabled={busy !== ""} onClick={() => void run("remove")}>Remove</button> : null}
        </span>
      </div>
      {item.saved && !open ? <p className="text-xs text-muted">{item.fields.filter((field) => !field.secret && item.meta[field.name]).map((field) => `${field.label}: ${item.meta[field.name]}`).join(" · ")}{item.fields.some((field) => field.secret) ? `${Object.keys(item.meta).length ? " · " : ""}key kept encrypted, never shown again` : ""}</p> : null}
      {open ? (
        <div className="space-y-2 rounded-lg bg-subtle/50 p-3">
          {item.fields.map((field) => (
            <div key={field.name}>
              <label className="field-label" htmlFor={`cred-${item.service}-${field.name}`}>{field.label}</label>
              <input
                id={`cred-${item.service}-${field.name}`}
                type={field.secret ? "password" : "text"}
                autoComplete="off"
                spellCheck={false}
                className={cx("input", field.secret && "font-mono text-[13px]")}
                value={draft[field.name] ?? ""}
                onChange={(event) => setDraft({ ...draft, [field.name]: event.target.value })}
                placeholder={field.secret ? (item.secretsSaved[field.name] ? "Saved. Paste a new one to replace it" : "Paste the key") : item.meta[field.name] ?? ""}
              />
            </div>
          ))}
          {item.oneOf ? <p className="field-hint">Either one is enough.</p> : null}
          <button type="button" className={cx("btn btn-primary", !dirty && "opacity-60")} disabled={busy !== "" || !dirty} onClick={() => void run("save")}>{busy === "save" ? <Spinner size={14} /> : null}Save</button>
        </div>
      ) : null}
      {error ? <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800 ring-1 ring-red-200 ring-inset dark:bg-red-950/40 dark:text-red-200 dark:ring-red-900">{error}</p> : null}
      {note ? <p role="status" className="text-xs text-emerald-700 dark:text-emerald-400">{note}</p> : null}
    </li>
  );
}

/**
 * Each person's own keys for the services the agent acts on their behalf in. Nothing here is shared: runs and reviews use the keys of
 * the person who started them, so what they cost and what they can reach stays with that person. A saved key is never sent back.
 */
export function Credentials({ token }: { token: string }) {
  const [state, setState] = useState<MyCredentials | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    loadMyCredentials(token).then(setState, (reason) => setError(reason instanceof Error ? reason.message : "Your keys could not be loaded."));
  }, [token]);
  useEffect(load, [load]);

  if (!state) return <section className="card p-4 sm:p-5"><p className="flex items-center gap-2 text-sm text-muted"><Spinner size={14} /> {error || "Loading your keys…"}</p></section>;

  const update = (next: MyCredential) => setState((current) => (current ? { ...current, credentials: current.credentials.map((item) => (item.service === next.service ? next : item)) } : current));

  return (
    <section className="card space-y-3 p-4 sm:p-5" aria-labelledby="keys-title">
      <div>
        <h3 id="keys-title" className="text-sm font-semibold text-ink">Your keys</h3>
        <p className="text-xs text-muted">The agent acts as you: runs and reviews you start use your own Jira, Bitbucket, Jenkins, Claude and Cursor keys, so cost and access stay yours. They are kept encrypted and never shown again.</p>
      </div>
      {state.user.shared ? (
        <p role="note" className="flex items-start gap-2 rounded-xl bg-amber-50 px-3.5 py-3 text-sm text-amber-900 ring-1 ring-amber-200 ring-inset dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900"><AlertIcon size={16} className="mt-0.5 shrink-0" />This console has no single sign-on, so there is no “you” to keep keys for. It uses the keys in backend/.env.</p>
      ) : !state.canSave ? (
        <p role="note" className="flex items-start gap-2 rounded-xl bg-amber-50 px-3.5 py-3 text-sm text-amber-900 ring-1 ring-amber-200 ring-inset dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900"><AlertIcon size={16} className="mt-0.5 shrink-0" />This server has no key to keep yours safely, so it will not store them. Ask whoever runs the agent to set SETTINGS_ENCRYPTION_KEY.</p>
      ) : null}
      {state.user.shared ? null : (
        <ul className="divide-y divide-line">
          {state.credentials.map((item) => <Row key={item.service} token={token} item={item} canSave={state.canSave} onChange={update} />)}
        </ul>
      )}
    </section>
  );
}

export type { CredentialService };
