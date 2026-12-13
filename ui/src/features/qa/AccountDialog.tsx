import { useEffect, useState } from "react";

import { QaAccountInfo, QaEnvironmentInfo, QaRoleInfo, removeQaAccount, saveQaAccount } from "../../api";
import { LockIcon, Spinner, XIcon } from "../../shared/ui/Icons";

/** Where a person saves the test account they sign in as for one role. The password goes to the server once, is kept encrypted, and is never shown again. */
export function AccountDialog({ token, app, environment, role, canSave, onClose, onSaved }: { token: string; app: string; environment: QaEnvironmentInfo; role: QaRoleInfo; canSave: boolean; onClose: () => void; onSaved: () => void }) {
  const existing: QaAccountInfo | null = role.account;
  const [email, setEmail] = useState(existing?.email ?? "");
  const [password, setPassword] = useState("");
  const [totpSecret, setTotpSecret] = useState("");
  const [busy, setBusy] = useState<"" | "save" | "remove">("");
  const [error, setError] = useState("");

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function save() {
    setBusy("save");
    setError("");
    try {
      await saveQaAccount(token, { app, environment: environment.id, role: role.id, email: email.trim(), ...(password ? { password } : {}), ...(totpSecret ? { totpSecret } : {}) });
      setPassword("");
      setTotpSecret("");
      onSaved();
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That did not save.");
    } finally {
      setBusy("");
    }
  }

  async function remove() {
    setBusy("remove");
    try {
      await removeQaAccount(token, app, environment.id, role.id);
      onSaved();
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That could not be removed.");
      setBusy("");
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <form role="dialog" aria-modal="true" aria-labelledby="qa-account-title" className="w-full max-w-md space-y-4 rounded-2xl bg-surface p-5 shadow-2xl" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="qa-account-title" className="text-base font-semibold text-ink">{role.label} on {environment.name}</h2>
            <p className="text-xs text-muted">The account the tests sign in as. {role.url}</p>
          </div>
          <button type="button" className="btn btn-ghost px-1.5" onClick={onClose} aria-label="Close"><XIcon size={16} /></button>
        </div>

        {environment.shared ? <p role="note" className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-200 ring-inset dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900">This environment is shared. Use a test account made for this, not someone's own, and be sure the password is right: an account locks after 3 failed sign-ins.</p> : null}
        {!canSave ? <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800 ring-1 ring-red-200 ring-inset dark:bg-red-950/40 dark:text-red-200 dark:ring-red-900">This server has no key to keep a password safely (SETTINGS_ENCRYPTION_KEY), so it will not store one. Ask whoever runs the agent to set it.</p> : null}

        <label className="block">
          <span className="field-label">Email</span>
          <input className="input" type="email" autoComplete="off" spellCheck={false} value={email} onChange={(event) => setEmail(event.target.value)} autoFocus placeholder="test.user@example.com" />
        </label>
        <label className="block">
          <span className="field-label">Password</span>
          <input className="input" type="password" autoComplete="new-password" spellCheck={false} value={password} onChange={(event) => setPassword(event.target.value)} placeholder={existing?.passwordSaved ? "Saved. Type a new one to replace it" : "The account's password"} />
        </label>
        <label className="block">
          <span className="field-label">Authenticator secret <span className="font-normal text-muted">(only if the account asks for a one-time code)</span></span>
          <input className="input" type="password" autoComplete="new-password" spellCheck={false} value={totpSecret} onChange={(event) => setTotpSecret(event.target.value)} placeholder={existing?.totpSaved ? "Saved. Type a new one to replace it" : "The key the authenticator app was enrolled with"} />
        </label>
        <p className="flex items-start gap-1.5 text-xs text-muted"><LockIcon size={13} className="mt-0.5 shrink-0" />The password is encrypted on the server and only used to sign the tests in. It is never shown again, and only you can use it.</p>

        {error ? <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800 ring-1 ring-red-200 ring-inset dark:bg-red-950/40 dark:text-red-200 dark:ring-red-900">{error}</p> : null}
        <div className="flex items-center justify-between gap-2">
          {existing ? <button type="button" className="btn btn-ghost text-red-700 dark:text-red-400" disabled={busy !== ""} onClick={() => void remove()}>{busy === "remove" ? <Spinner size={14} /> : null}Remove</button> : <span />}
          <div className="flex gap-2">
            <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={busy !== "" || !canSave || !email.trim()}>{busy === "save" ? <Spinner size={14} /> : null}Save account</button>
          </div>
        </div>
      </form>
    </div>
  );
}
