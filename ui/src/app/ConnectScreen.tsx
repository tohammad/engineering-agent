import { useEffect, useState } from "react";
import { AuthApplication, AuthConfig, loadAuthConfig } from "../api";
import { LockIcon, LogoMark, Spinner } from "../shared/ui/Icons";

function signInHref(path: string, applicationId: string) {
  const next = encodeURIComponent(`${window.location.pathname}${window.location.search}${window.location.hash}`);
  const app = applicationId ? `&app=${encodeURIComponent(applicationId)}` : "";
  return `${path}?next=${next}${app}`;
}

/** Asks which application this sign-in is for, when more than one is installed. */
function ApplicationField({ applications, value, onChange }: { applications: AuthApplication[]; value: string; onChange: (id: string) => void }) {
  if (applications.length < 2) return null;
  return (
    <div className="mb-4">
      <label htmlFor="working-application" className="field-label">Application</label>
      <select id="working-application" className="input" value={value} onChange={(event) => onChange(event.target.value)} required>
        <option value="">Choose the application you are working in</option>
        {applications.map((app) => <option key={app.id} value={app.id}>{app.name}</option>)}
      </select>
      <p className="field-hint">Everything you do until you sign out is for this application. To work in another one, sign out and choose it here.</p>
    </div>
  );
}

export function ConnectScreen({ error, onConnect }: { error: string; onConnect: (token: string, applicationId: string) => void }) {
  const [token, setToken] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [auth, setAuth] = useState<AuthConfig | null>(null);
  const [applicationId, setApplicationId] = useState("");
  useEffect(() => void loadAuthConfig().then(setAuth), []);
  const showToken = !auth || auth.token || (!auth.sso && !auth.google);
  const applications = auth?.applications ?? [];
  const needsChoice = applications.length > 1;
  const ready = !needsChoice || Boolean(applicationId);

  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-6 flex flex-col items-center text-center">
          <LogoMark size={44} />
          <h1 className="mt-4 text-xl font-semibold tracking-tight">Connect to the engineering agent</h1>
          <p className="mt-1.5 text-sm text-muted">{auth?.sso || auth?.google ? "Sign in to start runs or see their progress. Choose the application you are working in." : "This server asks for its trigger token before it starts runs or shows their progress."}</p>
        </div>
        {auth?.sso || auth?.google ? (
          <div className="card p-6">
            <ApplicationField applications={applications} value={applicationId} onChange={setApplicationId} />
            {auth.sso ? (ready ? <a href={signInHref("/auth/login", applicationId)} className="btn btn-primary w-full justify-center">Sign in with Microsoft</a> : <button type="button" className="btn btn-primary w-full justify-center" disabled>Sign in with Microsoft</button>) : null}
            {auth.google ? (ready ? <a href={signInHref("/auth/google/login", applicationId)} className={`btn w-full justify-center ${auth.sso ? "btn-secondary mt-3" : "btn-primary"}`}>Sign in with Google</a> : <button type="button" className={`btn w-full justify-center ${auth.sso ? "btn-secondary mt-3" : "btn-primary"}`} disabled>Sign in with Google</button>) : null}
            {auth.google ? <p className="mt-3 text-center text-xs text-faint">Google uses your Gmail address.</p> : null}
            {error ? <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 ring-1 ring-red-200 ring-inset dark:bg-red-950/50 dark:text-red-300 dark:ring-red-900">{error}</p> : null}
            {showToken ? <p className="mt-4 text-center text-xs text-faint">Running scripts? Use the trigger token below.</p> : null}
          </div>
        ) : null}
        {showToken ? <form
          className={auth?.sso || auth?.google ? "card mt-4 p-6" : "card p-6"}
          onSubmit={(event) => {
            event.preventDefault();
            if (!ready) return;
            setSubmitting(true);
            onConnect(token.trim(), needsChoice ? applicationId : applications[0]?.id ?? "");
            window.setTimeout(() => setSubmitting(false), 1200);
          }}
        >
          {!auth?.sso && !auth?.google ? <ApplicationField applications={applications} value={applicationId} onChange={setApplicationId} /> : null}
          <label htmlFor="token" className="field-label">Trigger token</label>
          <div className="relative">
            <span className="pointer-events-none absolute inset-y-0 start-3 mt-1.5 flex items-center text-faint"><LockIcon size={15} /></span>
            <input
              id="token"
              type="password"
              className="input ps-9"
              autoComplete="current-password"
              autoFocus={!needsChoice}
              value={token}
              onChange={(event) => setToken(event.target.value)}
              placeholder="Paste the server token (server.token in agent.yaml)"
              aria-describedby="token-help"
            />
          </div>
          <p id="token-help" className="field-hint">
            The token is <code className="font-mono text-[11px]">server.token</code> in <code className="font-mono text-[11px]">backend/config/agent.yaml</code>, which reads <code className="font-mono text-[11px]">MOBILE_TRIGGER_TOKEN</code> from <code className="font-mono text-[11px]">backend/.env</code> by default. It is kept only in this browser tab.
          </p>
          {error && !auth?.sso && !auth?.google ? (
            <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 ring-1 ring-red-200 ring-inset dark:bg-red-950/50 dark:text-red-300 dark:ring-red-900">
              {error}
            </p>
          ) : null}
          <button type="submit" className="btn btn-primary mt-5 w-full" disabled={submitting || !token.trim() || !ready}>
            {submitting ? <Spinner size={15} /> : null}
            {submitting ? "Connecting…" : "Connect"}
          </button>
        </form> : null}
      </div>
    </main>
  );
}

/** Shown once someone is connected but has not chosen which application they are working in. */
export function ApplicationGate({ applications, error, busy, onChoose }: { applications: AuthApplication[]; error: string; busy: boolean; onChoose: (id: string) => void }) {
  const [applicationId, setApplicationId] = useState("");
  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-6 flex flex-col items-center text-center">
          <LogoMark size={44} />
          <h1 className="mt-4 text-xl font-semibold tracking-tight">Which application are you working in?</h1>
          <p className="mt-1.5 text-sm text-muted">Local services, commands and the work you start are kept against you, for that application.</p>
        </div>
        <form
          className="card p-6"
          onSubmit={(event) => {
            event.preventDefault();
            if (applicationId) onChoose(applicationId);
          }}
        >
          <label htmlFor="gate-application" className="field-label">Application</label>
          <select id="gate-application" className="input" value={applicationId} onChange={(event) => setApplicationId(event.target.value)} required autoFocus>
            <option value="">Choose an application</option>
            {applications.map((app) => <option key={app.id} value={app.id}>{app.name}</option>)}
          </select>
          {error ? <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 ring-1 ring-red-200 ring-inset dark:bg-red-950/50 dark:text-red-300 dark:ring-red-900">{error}</p> : null}
          <button type="submit" className="btn btn-primary mt-5 w-full" disabled={busy || !applicationId}>
            {busy ? <Spinner size={15} /> : null}
            Continue
          </button>
        </form>
      </div>
    </main>
  );
}
