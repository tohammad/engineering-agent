import { FormEvent, useCallback, useEffect, useState } from "react";
import { Catalog, askSecondOpinion, loadPrReview, loadPrReviews, loadReviewProfiles, PrReview as Review, PrReviewSummary, ReviewLevel, ReviewProfiles, startPrReview } from "../../api";
import { cx } from "../../shared/lib";
import { ChevronIcon, InfoIcon, PlayIcon, PullRequestIcon, Spinner } from "../../shared/ui/Icons";
import { RatingGauge, ratingTone, ReportView, VerdictChip } from "./PrReport";
import { engineName, secondChoices } from "./secondOpinion";
import { MicButton } from "../voice/MicButton";
import { joinText } from "../voice/text";

function ago(iso: string) {
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });
}

const looksLikeShorthand = (value: string) => value.trim() !== "" && !/^https?:\/\//i.test(value.trim());

export function PrReview({ catalog, token, seed }: { catalog: Catalog; token: string; seed?: { ref: string; nonce: number } | null }) {
  const [input, setInput] = useState(seed?.ref ?? "");
  const [applicationId, setApplicationId] = useState("");
  const [account, setAccount] = useState(catalog.defaultAccountId);
  const [post, setPost] = useState(false);
  /** What kind of change it is. Empty: decided from the files changed, by the application's rules. */
  const [profileId, setProfileId] = useState("");
  const [profiles, setProfiles] = useState<ReviewProfiles | null>(null);
  /** The dimensions the reviewer set differently from the chosen profile. */
  const [overrides, setOverrides] = useState<Record<string, ReviewLevel>>({});
  const [context, setContext] = useState("");
  /** Who also reads it: off, auto (a different engine from the reviewer), or an account. Starts at the application's setting. */
  const [second, setSecond] = useState("off");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reviews, setReviews] = useState<PrReviewSummary[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [selected, setSelected] = useState<Review | null>(null);

  // The kinds of change come from the application, so a different application can offer different ones.
  const profileApp = applicationId || catalog.applications[0]?.id || "";
  useEffect(() => {
    if (!profileApp) return;
    loadReviewProfiles(token, profileApp).then(
      (loaded) => {
        setProfiles(loaded);
        setSecond(loaded.secondOpinion?.default ?? "off");
        setProfileId((current) => (current && !loaded.profiles.some((item) => item.id === current) ? "" : current));
      },
      () => setProfiles(null)
    );
  }, [token, profileApp]);

  // What the assistant filled in while this page was already open.
  useEffect(() => {
    if (seed) setInput(seed.ref);
    // Only when the assistant sends something new.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed?.nonce]);

  const refresh = useCallback(async () => {
    try {
      setReviews((await loadPrReviews(token)).reviews);
    } catch {
      // The list is retried on the next tick.
    }
  }, [token]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Follow reviews that are still running.
  const anyRunning = reviews.some((item) => item.status === "running") || selected?.status === "running" || selected?.second?.status === "running" || selected?.thread?.some((item) => item.status === "running") === true;
  useEffect(() => {
    if (!anyRunning) return;
    const timer = window.setInterval(() => {
      void refresh();
      if (selectedId) void loadPrReview(token, selectedId).then(setSelected).catch(() => undefined);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [anyRunning, refresh, selectedId, token]);

  function open(id: string) {
    setSelectedId(id);
    setSelected(null);
    void loadPrReview(token, id).then(setSelected).catch((reason) => setError(reason instanceof Error ? reason.message : "That review could not be opened."));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!input.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const { id } = await startPrReview(token, {
        ref: input.trim(),
        applicationId: applicationId || undefined,
        account: account || undefined,
        post,
        ...(profileId ? { profile: profileId, levels: overrides } : {}),
        ...(context.trim() ? { context: context.trim() } : {}),
        secondOpinion: second,
      });
      await refresh();
      open(id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The review did not start.");
    } finally {
      setBusy(false);
    }
  }

  const shorthand = looksLikeShorthand(input);

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6">
      <form className="card overflow-hidden" onSubmit={submit} noValidate>
        <div className="border-b border-line bg-subtle/60 px-5 py-4 sm:px-6">
          <h2 className="text-base font-semibold text-ink">Review a pull request</h2>
          <p className="mt-0.5 text-xs text-muted">Paste a pull request link from Bitbucket, GitHub, GitLab, or CodeCommit. You get what it does, what it affects, the issues in it, and a rating.</p>
        </div>
        <div className="space-y-4 px-5 py-5 sm:px-6">
          <div>
            <label htmlFor="pr-ref" className="field-label">Pull request</label>
            <div className="relative">
              <span className="pointer-events-none absolute inset-y-0 start-3 mt-1.5 flex items-center text-faint"><PullRequestIcon size={14} /></span>
              <input id="pr-ref" className="input ps-8 font-mono text-[13px]" value={input} onChange={(event) => setInput(event.target.value)} placeholder="https://bitbucket.org/workspace/repo/pull-requests/123" autoComplete="off" spellCheck={false} aria-describedby="pr-ref-help" />
            </div>
            <p id="pr-ref-help" className="field-hint">The link is all that is needed. It names the host, the repository, and the number. For a repository of an application here you can also type <span className="font-mono">repository#123</span>.</p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className={cx(!shorthand && "opacity-60")}>
              <label htmlFor="pr-app" className="field-label">Application <span className="font-normal text-faint">(for repository#123)</span></label>
              <div className="relative">
                <select id="pr-app" className="input appearance-none pe-9" value={applicationId} onChange={(event) => setApplicationId(event.target.value)}>
                  <option value="">Find it from the repository</option>
                  {catalog.applications.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
                <span className="pointer-events-none absolute inset-y-0 end-3 mt-1.5 flex items-center text-faint"><ChevronIcon size={15} /></span>
              </div>
            </div>
            <div>
              <label htmlFor="pr-account" className="field-label">Reviewed by</label>
              <div className="relative">
                <select id="pr-account" className="input appearance-none pe-9" value={account} onChange={(event) => setAccount(event.target.value)}>
                  {catalog.accounts.map((item) => <option key={item.id} value={item.id}>{item.id} · {item.engine === "claude" ? "Claude" : "Cursor"} · {item.email}</option>)}
                </select>
                <span className="pointer-events-none absolute inset-y-0 end-3 mt-1.5 flex items-center text-faint"><ChevronIcon size={15} /></span>
              </div>
            </div>
          </div>

          {profiles?.secondOpinion ? <SecondOpinionPicker info={profiles.secondOpinion} accounts={catalog.accounts} reviewer={account} value={second} onChange={setSecond} /> : null}

          {profiles ? (
            <ProfilePicker
              profiles={profiles}
              profileId={profileId}
              overrides={overrides}
              context={context}
              onProfile={(id) => {
                setProfileId(id);
                setOverrides({});
              }}
              onLevel={(dimension, level, base) => setOverrides((current) => {
                const next = { ...current };
                if (level === base) delete next[dimension];
                else next[dimension] = level;
                return next;
              })}
              onContext={setContext}
            />
          ) : null}

          <label className="flex cursor-pointer items-start gap-3">
            <input type="checkbox" className="mt-1 size-4 rounded border-line-strong" checked={post} onChange={(event) => setPost(event.target.checked)} />
            <span>
              <span className="block text-sm font-medium text-ink">Post the report on the pull request</span>
              <span className="block text-xs leading-relaxed text-muted">Adds the review as a comment that the author and other reviewers can see. Off by default: the report stays here.</span>
            </span>
          </label>

          {error ? (
            <p role="alert" className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 ring-1 ring-red-200 ring-inset dark:bg-red-950/50 dark:text-red-300 dark:ring-red-900">
              <InfoIcon size={15} className="mt-0.5 shrink-0" />{error}
            </p>
          ) : null}

          <div className="flex justify-end">
            <button type="submit" className="btn btn-primary" disabled={busy || !input.trim()}>
              {busy ? <Spinner size={15} /> : <PlayIcon size={14} />}
              {busy ? "Starting…" : "Review pull request"}
            </button>
          </div>
        </div>
      </form>

      {selectedId ? (
        <section className="card px-5 py-5 sm:px-6" aria-live="polite">
          {!selected ? (
            <p className="flex items-center gap-2 text-sm text-muted"><Spinner size={14} /> Opening the review…</p>
          ) : selected.status === "running" ? (
            <div className="space-y-2">
              <p className="flex items-center gap-2 text-sm font-medium text-ink"><Spinner size={14} /> {selected.stage}</p>
              <p className="text-xs text-muted">{selected.target.repository} #{selected.target.id} on {selected.target.providerLabel}. A review of a large change takes a few minutes. You can leave this page: it keeps going.</p>
            </div>
          ) : selected.status === "failed" ? (
            <div className="space-y-3">
              <p role="alert" className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 ring-1 ring-red-200 ring-inset dark:bg-red-950/50 dark:text-red-300 dark:ring-red-900">
                <InfoIcon size={15} className="mt-0.5 shrink-0" />{selected.error ?? "The review failed."}
              </p>
              <button type="button" className="btn btn-ghost text-xs" onClick={() => setInput(selected.input)}>Use this pull request again</button>
            </div>
          ) : (
            <ReportView review={selected} token={token} onChanged={() => void loadPrReview(token, selectedId).then(setSelected).catch(() => undefined)} accounts={catalog.accounts} defaultAccount={profiles?.secondOpinion?.defaultAccount} />
          )}
        </section>
      ) : null}

      {reviews.length > 0 ? (
        <section className="card overflow-hidden">
          <h3 className="border-b border-line bg-subtle/60 px-5 py-3 text-sm font-semibold text-ink sm:px-6">Recent reviews</h3>
          <ul className="divide-y divide-line">
            {reviews.map((item) => (
              <li key={item.id}>
                <button type="button" onClick={() => open(item.id)} aria-current={item.id === selectedId ? "true" : undefined} className={cx("flex w-full items-center gap-4 px-5 py-3 text-start hover:bg-subtle/60 sm:px-6", item.id === selectedId && "bg-brand-50/50 dark:bg-brand-950/20")}>
                  {item.rating ? (
                    <RatingGauge score={item.rating.score} label="" size={44} />
                  ) : (
                    <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-subtle">{item.status === "running" ? <Spinner size={16} /> : <InfoIcon size={16} className="text-red-600" />}</span>
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-ink">{item.pr?.title ?? `${item.target.repository} #${item.target.id}`}</span>
                    <span className="block truncate text-xs text-muted">{item.target.repository} #{item.target.id} · {item.target.providerLabel}{item.profile ? ` · ${item.profile.label}` : ""} · {ago(item.createdAt)}{item.status === "running" ? ` · ${item.stage}` : ""}{item.status === "failed" ? " · failed" : ""}</span>
                  </span>
                  {item.rating ? (
                    <span className="hidden shrink-0 items-center gap-2 sm:flex">
                      <span className={cx("text-xs font-semibold", ratingTone(item.rating.score).text)}>{item.rating.label}</span>
                      {item.rating.meetsBar === false ? <span className="chip px-1.5 py-0 text-[10px]" title={`Below the bar of ${item.rating.bar} for this kind of change`}>below bar</span> : null}
                      <VerdictChip verdict={item.rating.verdict} />
                      {item.issues && item.issues.blocker + item.issues.major > 0 ? <span className="chip px-1.5 py-0 text-[10px]">{item.issues.blocker + item.issues.major} blocking or major</span> : null}
                    </span>
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}


/**
 * What kind of change this is, and how much each area matters for it. A one-off script is not held to the standard of a
 * service that stays in production, so its score says something true about it.
 */
function ProfilePicker({ profiles, profileId, overrides, context, onProfile, onLevel, onContext }: { profiles: ReviewProfiles; profileId: string; overrides: Record<string, ReviewLevel>; context: string; onProfile: (id: string) => void; onLevel: (dimension: string, level: ReviewLevel, base: ReviewLevel) => void; onContext: (value: string) => void }) {
  const chosen = profiles.profiles.find((item) => item.id === profileId);
  const style: Record<ReviewLevel, string> = {
    skip: "data-[on=true]:bg-slate-200 data-[on=true]:text-slate-800 dark:data-[on=true]:bg-slate-700 dark:data-[on=true]:text-slate-100",
    relaxed: "data-[on=true]:bg-sky-100 data-[on=true]:text-sky-800 dark:data-[on=true]:bg-sky-950 dark:data-[on=true]:text-sky-300",
    normal: "data-[on=true]:bg-emerald-100 data-[on=true]:text-emerald-800 dark:data-[on=true]:bg-emerald-950 dark:data-[on=true]:text-emerald-300",
    strict: "data-[on=true]:bg-amber-100 data-[on=true]:text-amber-900 dark:data-[on=true]:bg-amber-950 dark:data-[on=true]:text-amber-300",
  };
  return (
    <div className="space-y-3 rounded-lg border border-line px-4 py-4">
      <div>
        <label htmlFor="pr-profile" className="field-label">Kind of change</label>
        <div className="relative">
          <select id="pr-profile" className="input appearance-none pe-9" value={profileId} onChange={(event) => onProfile(event.target.value)}>
            <option value="">Decide from the files changed (this application's rules)</option>
            {profiles.profiles.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
          <span className="pointer-events-none absolute inset-y-0 end-3 mt-1.5 flex items-center text-faint"><ChevronIcon size={15} /></span>
        </div>
        <p className="field-hint">
          {chosen ? chosen.context : profiles.rules.length ? `Rules here: ${profiles.rules.map((rule) => `files only under ${rule.paths.join(", ")} are reviewed as ${profiles.profiles.find((item) => item.id === rule.profile)?.label ?? rule.profile}`).join("; ")}. Anything else is reviewed as ${profiles.profiles.find((item) => item.id === profiles.default)?.label ?? profiles.default}.` : `Every pull request is reviewed as ${profiles.profiles.find((item) => item.id === profiles.default)?.label ?? profiles.default}. Choose a kind to judge it for what it is, such as a one-time script.`}
        </p>
      </div>

      {chosen ? (
        <div className="space-y-1.5">
          <p className="flex flex-wrap items-baseline justify-between gap-2 text-xs text-muted">
            <span className="font-medium text-ink">How much each area matters</span>
            <span>A change of this kind should score at least {chosen.bar}/100.</span>
          </p>
          <ul className="divide-y divide-line rounded-lg border border-line">
            {profiles.dimensions.map((dimension) => {
              const base = chosen.levels[dimension.id] ?? "normal";
              const current = overrides[dimension.id] ?? base;
              return (
                <li key={dimension.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2">
                  <span className="min-w-0 flex-1 text-sm" title={dimension.meaning}>
                    <span className="font-medium text-ink">{dimension.label}</span>
                    {overrides[dimension.id] ? <span className="ms-1.5 text-[11px] text-faint">changed</span> : null}
                  </span>
                  <span role="group" aria-label={`${dimension.label} level`} className="inline-flex overflow-hidden rounded-md border border-line text-xs">
                    {profiles.levels.map((level) => (
                      <button key={level.id} type="button" data-on={current === level.id} aria-pressed={current === level.id} onClick={() => onLevel(dimension.id, level.id, base)} className={cx("px-2.5 py-1 text-muted transition hover:bg-subtle", style[level.id])}>{level.label}</button>
                    ))}
                  </span>
                </li>
              );
            })}
          </ul>
          {Object.keys(overrides).length ? <button type="button" className="text-xs font-medium text-faint hover:text-ink" onClick={() => onProfile(profileId)}>Reset to the profile</button> : null}
        </div>
      ) : null}

      <div>
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="pr-context" className="field-label">About this change <span className="font-normal text-faint">(optional)</span></label>
          <MicButton label="Dictate" onText={(spoken) => onContext(joinText(context, spoken).slice(0, 600))} />
        </div>
        <input id="pr-context" className="input" value={context} onChange={(event) => onContext(event.target.value)} placeholder="For example: runs once on the migration weekend, then it is deleted" maxLength={600} />
      </div>
    </div>
  );
}


/** Whether a different agent also reads the pull request, and which. Roughly doubles the model use, so it says so. */
function SecondOpinionPicker({ info, accounts, reviewer, value, onChange }: { info: NonNullable<ReviewProfiles["secondOpinion"]>; accounts: Catalog["accounts"]; reviewer: string; value: string; onChange: (value: string) => void }) {
  const { first, others, automatic } = secondChoices(accounts, reviewer, info.defaultAccount);
  const chosen = value === "auto" ? automatic : others.find((item) => item.id === value);
  const note =
    value === "off" ? "Only one agent reads it, which saves tokens. You can ask for a second opinion after the review, if you want one."
    : value === "auto" && !automatic ? `No account on a different engine from ${first?.id ?? "the reviewer"} is set up, so only one agent will read it. Add one in accounts.yaml.`
    : chosen && first && chosen.engine === first.engine ? `${chosen.id} runs on the same engine as ${first.id}, so this is less independent than a different agent.`
    : chosen ? `${engineName(chosen.engine)} (${chosen.id}) reads it too, without seeing ${engineName(first?.engine ?? "")}'s answer, and the report shows where they agree. This roughly doubles the model use of a review.`
    : "";
  return (
    <div>
      <label htmlFor="pr-second" className="field-label">Second opinion <span className="font-normal text-faint">(optional, uses more tokens)</span></label>
      <div className="relative">
        <select id="pr-second" className="input appearance-none pe-9" value={value} onChange={(event) => onChange(event.target.value)}>
          <option value="off">Not now: one agent</option>
          <option value="auto">{automatic ? `A different agent: ${engineName(automatic.engine)} (${automatic.id})` : "A different agent (none set up)"}</option>
          {others.map((item) => <option key={item.id} value={item.id}>{engineName(item.engine)} · {item.id}{item.engine === first?.engine ? " (same engine)" : ""}</option>)}
        </select>
        <span className="pointer-events-none absolute inset-y-0 end-3 mt-1.5 flex items-center text-faint"><ChevronIcon size={15} /></span>
      </div>
      <p className="field-hint">{note}</p>
    </div>
  );
}
