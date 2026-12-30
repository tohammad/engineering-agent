import { BillingNote } from "../../../shared/ui/Billing";
import { FormEvent, useEffect, useRef, useState } from "react";
import { Catalog, DeliveryDraft, RunBrief, WrittenStorySummary } from "../../../api";
import { ContextSection } from "./ContextSection";
import { ContextServices, defaultLimits } from "./context-types";
import { CostNotice } from "../../costs/CostNotice";
import { SecurityNotice } from "../../security/SecurityNotice";
import type { CostNote } from "../../costs/costs";
import { applicationFor, copyText, cx, invalidKeys, keyExamples, keyRegExp, parseKeys } from "../../../shared/lib";
import { BranchIcon, CheckIcon, ChevronIcon, CopyIcon, InfoIcon, PauseIcon, PlayIcon, Spinner } from "../../../shared/ui/Icons";
import { MicButton } from "../../voice/MicButton";
import { joinText } from "../../voice/text";
import { KeyChips, OptionCard, Section, Toggle, ToolGroup, accountHint, briefText, readyTool, toolLine } from "./FormParts";
import { Draft } from "./draft";
import { StepChecklist, allSteps, quickSteps, stagesFor, stepOverrides, subtaskInfo } from "../../../shared/steps";

interface Props {
  catalog: Catalog;
  writtenStories: WrittenStorySummary[];
  draft: Draft;
  update: <K extends keyof Draft>(key: K, value: Draft[K]) => void;
  command: string;
  busy: boolean;
  error: string;
  approving: { key: string; gate: string; brief?: RunBrief | null } | null;
  services: ContextServices;
  patch: (change: (draft: Draft) => Partial<Draft>) => void;
  onCancelApprove: () => void;
  onSubmit: () => void;
  /** What this run may cost, from its settings. */
  costNotes?: CostNote[];
  securityNotes?: CostNote[];
}

/** The stages review, merge, and deploy add after the pull request, in the order the server runs them. */
export function deliveryStages(delivery: DeliveryDraft, catalog: Catalog, environmentRequiresApproval: boolean) {
  const label = (id: string) => ({ id, label: catalog.phaseLabels[id] ?? id });
  const stages = [];
  if (delivery.review !== "off") stages.push(label("pr_review"));
  const deploy = delivery.deployEnv ? [...(environmentRequiresApproval ? [label("gate_deploy")] : []), label("deploy")] : [];
  if (delivery.deployOrder === "before_merge") stages.push(...deploy);
  if (delivery.merge !== "off") stages.push(...(delivery.merge === "approval" ? [label("gate_merge")] : []), label("merge"));
  if (delivery.deployOrder !== "before_merge") stages.push(...deploy);
  return stages;
}

export function RunForm({ catalog, writtenStories, draft, update, command, busy, error, approving, services, patch, onCancelApprove, onSubmit, costNotes = [], securityNotes = [] }: Props) {
  const [copied, setCopied] = useState(false);
  const tracker = catalog.tracker.label;
  const pattern = keyRegExp(catalog);
  const writing = draft.intent === "write";
  const chosenStory = writtenStories.find((story) => story.id === draft.fromStory);
  const storyKeys = writing || draft.fromStory ? [] : parseKeys(draft.stories);
  const several = storyKeys.length > 1;
  const sharedPullRequest = draft.pr === "one";
  const together = several && !sharedPullRequest && draft.order === "parallel";
  const stacked = several && !sharedPullRequest && draft.order === "stack";
  const owners = storyKeys.map((key) => {
    const project = key.replace(/-[^-]*$/, "");
    return catalog.applications.find((item) => item.projects.some((name) => name.toUpperCase() === project));
  });
  const ownerIds = [...new Set(owners.filter((item) => item).map((item) => item!.id))];
  const app =
    (writing
      ? catalog.applications.find((item) => item.id === draft.applicationId)
      : chosenStory
        ? catalog.applications.find((item) => item.id === chosenStory.applicationId) ?? applicationFor(catalog, chosenStory.publishedKey)
        : storyKeys[0]
          ? applicationFor(catalog, storyKeys[0])
          : null) ?? null;
  const defaultBranch = app?.defaultBranch ?? "main";
  const toolChoices = app?.toolChoices;
  useEffect(() => {
    if (!toolChoices) return;
    const tracker = readyTool(toolChoices.tracker, draft.tracker, toolChoices.defaults.tracker);
    const scm = readyTool(toolChoices.scm, draft.scm, toolChoices.defaults.scm);
    const database = readyTool(toolChoices.database, draft.database, toolChoices.defaults.database);
    if (tracker === draft.tracker && scm === draft.scm && database === draft.database) return;
    patch(() => ({ tracker, scm, database }));
  }, [toolChoices, draft.tracker, draft.scm, draft.database, patch]);
  const delivery = app?.delivery;
  const environment = delivery?.environments.find((item) => item.id === draft.delivery.deployEnv);
  const deployOnly = draft.only === "deploy";
  const activeAccount = draft.account || catalog.defaultAccountId;
  const secondOpinions = catalog.accounts.filter((item) => item.id !== activeAccount);
  const updateDelivery = <K extends keyof DeliveryDraft>(key: K, value: DeliveryDraft[K]) => patch((current) => ({ delivery: { ...current.delivery, [key]: value } }));
  useEffect(() => {
    if (draft.delivery.deployEnv && delivery && !delivery.environments.some((item) => item.id === draft.delivery.deployEnv)) {
      patch((current) => ({ delivery: { ...current.delivery, deployEnv: "" } }));
    }
  }, [delivery, draft.delivery.deployEnv, patch]);
  const badStories = invalidKeys(draft.stories, pattern);
  const badContext = invalidKeys(draft.context, pattern);
  const titles = catalog.tracker.subtaskTitles;
  const modes = catalog.modes.filter((item) => item.id !== "story");
  const mode = modes.find((item) => item.id === draft.only) ?? modes[0];
  // The steps this run has: the mode's own, with what the person ticked or unticked.
  const modeDefaults = mode?.steps ?? {};
  const chosenSteps: Record<string, boolean> = { ...modeDefaults, ...(draft.steps ?? {}) };
  if (draft.skipSubtasks || draft.tracker === "off") for (const item of subtaskInfo) chosenSteps[item.id] = false;
  const stepsChanged = Object.keys(draft.steps ?? {}).length > 0;
  const choosesSteps = Boolean(mode && Object.keys(modeDefaults).length && mode.id !== "story" && mode.id !== "deploy");
  const account = catalog.accounts.find((item) => item.id === draft.account);
  // Until the person picks an account, a story uses the account its application names.
  const accountTouched = useRef(false);
  const suggestedAccount = app?.accountId && catalog.accounts.some((item) => item.id === app.accountId) ? app.accountId : "";
  useEffect(() => {
    if (accountTouched.current || !suggestedAccount || draft.account === suggestedAccount) return;
    update("account", suggestedAccount);
  }, [suggestedAccount, draft.account, update]);
  const isClaude = account?.engine === "claude";
  const onThisMachine = isClaude || draft.runtime === "local" || (draft.runtime !== "cloud" && (app?.execution ?? "local") !== "cloud");
  const sharedBranchDefault = storyKeys.length ? storyKeys.join("_") : keyExamples(catalog).replace(", ", "_");
  const toolsSummary = toolLine(toolChoices, draft.tracker || toolChoices?.defaults.tracker || "", draft.scm || toolChoices?.defaults.scm || "", draft.database || toolChoices?.defaults.database || "");
  const notKey = (keys: string[]) => `${keys.join(", ")} ${keys.length === 1 ? `is not a ${tracker} key` : `are not ${tracker} keys`}`;

  const uploading = draft.attachments.filter((item) => item.status === "uploading").length;
  const contextCount = (draft.notes.trim() ? 1 : 0) + draft.attachments.filter((item) => item.status === "ready").length + draft.files.length;
  const blocker = writing
    ? !draft.applicationId
      ? "Choose the application this story belongs to."
      : !draft.requirement.trim()
        ? "Describe the requirement to write the story."
        : uploading
          ? `Wait for ${uploading} ${uploading === 1 ? "upload" : "uploads"} to finish.`
          : ""
    : !draft.fromStory && storyKeys.length === 0
      ? `Add a ${tracker} story key, or choose a story written here.`
      : badStories.length
        ? `${notKey(badStories)}. Use the form ${catalog.tracker.keyExample}.`
        : badContext.length
          ? `Context: ${notKey(badContext)}.`
          : !app
            ? "No application is enabled under backend/config/applications/."
            : ownerIds.length > 1
              ? "These stories belong to different applications. Start each application on its own."
              : together && onThisMachine
                ? "At the same time needs Cursor Cloud, so the stories do not share the checkouts on this machine. Run them one at a time, or set where the agent runs to Cursor Cloud."
                : deployOnly && !draft.delivery.deployEnv
                  ? "Choose the environment to deploy to."
                  : deployOnly && storyKeys.length !== 1
                    ? "Deploy only takes one story, so the branch can be found."
                    : draft.delivery.deployEnv && delivery && !delivery.jenkinsReady
                      ? "Jenkins credentials are missing. Set JENKINS_USER and JENKINS_API_TOKEN in backend/.env, then restart the server."
                      : !deployOnly && draft.delivery.merge !== "off" && delivery && !delivery.canMerge
                        ? `Merging is not supported for ${app?.providerLabel ?? "this host"} yet. Choose Leave open.`
                        : uploading
              ? `Wait for ${uploading} ${uploading === 1 ? "upload" : "uploads"} to finish.`
              : "";

  const submitLabel = draft.planOnly
    ? "Preview plan"
    : writing
      ? draft.publish && draft.implementAfter
        ? "Write, publish, and implement"
        : draft.publish
          ? "Write and publish"
          : draft.implementAfter
            ? "Write and implement"
            : "Write story"
      : approving || draft.approve
        ? "Approve and continue"
        : several && together
          ? `Start ${storyKeys.length} stories at the same time`
          : several && !sharedPullRequest
            ? `Start ${storyKeys.length} stories${stacked ? " in sequence" : ""}`
            : several
              ? `Start ${storyKeys.length} stories`
              : "Start run";

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!blocker) onSubmit();
  }

  return (
    <form className="card overflow-hidden" onSubmit={handleSubmit} noValidate>
      <div className="flex items-center justify-between gap-3 border-b border-line bg-subtle/60 px-5 py-4 sm:px-6">
        <div>
          <h2 className="text-base font-semibold text-ink">{writing ? "Write a story" : "Start a run"}</h2>
          <p className="mt-0.5 text-xs text-muted">
            {writing
              ? `Turn a requirement into a ${tracker} story. Publish it, or implement the local story.`
              : `Choose the ${tracker} stories and how far the agent should take them.`}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 border-b border-line px-5 py-4 sm:px-6" role="radiogroup" aria-label="What to do">
        {([
          { id: "implement" as const, title: "Implement", summary: `Take an existing ${tracker} story, or one written here, through the workflow.` },
          { id: "write" as const, title: "Write a story", summary: "Draft the requirement first. Publishing to the tracker is optional." },
        ]).map((item) => (
          <button
            key={item.id}
            type="button"
            role="radio"
            aria-checked={draft.intent === item.id}
            onClick={() => update("intent", item.id)}
            className={cx(
              "rounded-lg border px-3 py-2.5 text-start transition",
              draft.intent === item.id ? "border-brand-400 bg-brand-50 ring-1 ring-brand-200 dark:bg-brand-950/30" : "border-line bg-surface hover:bg-subtle"
            )}
          >
            <span className="block text-sm font-medium text-ink">{item.title}</span>
            <span className="mt-0.5 block text-xs leading-relaxed text-muted">{item.summary}</span>
          </button>
        ))}
      </div>

      {approving ? (
        <div className="flex items-start gap-3 border-b border-amber-200 bg-amber-50 px-5 py-3 text-sm text-amber-900 sm:px-6 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          <PauseIcon size={16} className="mt-0.5 shrink-0" />
          <p className="min-w-0 flex-1">
            <span className="font-semibold">{approving.key}</span> is waiting at <span className="font-medium">{approving.gate}</span>. Review the settings below, then approve to continue from where it stopped.
            {approving.brief ? <span className="mt-1 block text-xs opacity-90">The context saved with this run is reused ({briefText(approving.brief)}). Notes, attachments, or tagged files you add below replace that part.</span> : null}
          </p>
          <button type="button" className="btn btn-ghost -my-1 shrink-0 px-2 py-1 text-xs" onClick={onCancelApprove}>Cancel</button>
        </div>
      ) : null}

      {writing ? (
        <Section step={1} title="Requirement" description={`The agent drafts the ${tracker} story from this. It reads the application and does not change code.`}>
          <div>
            <label htmlFor="application" className="field-label">Application <span className="text-red-600">*</span></label>
            <div className="relative">
              <select id="application" className="input appearance-none pe-9" value={draft.applicationId} onChange={(event) => update("applicationId", event.target.value)}>
                <option value="">Choose an application</option>
                {catalog.applications.map((item) => (
                  <option key={item.id} value={item.id}>{item.name} · {item.projects.join(", ") || "no project"}</option>
                ))}
              </select>
              <span className="pointer-events-none absolute inset-y-0 end-3 mt-1.5 flex items-center text-faint"><ChevronIcon size={15} /></span>
            </div>
            <p className="field-hint">The story is written for this application's repositories. Publish uses its first tracker project{app?.projects[0] ? ` (${app.projects[0]})` : ""}.</p>
          </div>
          <div>
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="requirement" className="field-label">Requirement <span className="text-red-600">*</span></label>
              <MicButton label="Dictate the requirement" onText={(spoken) => update("requirement", joinText(draft.requirement, spoken))} />
            </div>
            <textarea
              id="requirement"
              className="input min-h-28 resize-y"
              value={draft.requirement}
              onChange={(event) => update("requirement", event.target.value)}
              placeholder="A signed-in customer can export their invoices as a CSV from the billing page."
            />
            <p className="field-hint">What should change, and for whom. The agent turns this into a summary, description, and acceptance criteria.</p>
          </div>
          <Toggle checked={draft.publish} onChange={(value) => update("publish", value)} title={`Publish to ${tracker}`} description={draft.publish ? `Creates a ${tracker} story when the draft is ready. Implementation can use that issue key.` : `Keeps the story on this machine. You can implement it from the file, and publish it later.`} />
          <Toggle checked={draft.implementAfter} onChange={(value) => update("implementAfter", value)} title="Implement after writing" description="Continues into the workflow below using this story. Leave off to review the draft first." />
        </Section>
      ) : (
      <Section step={1} title={`${tracker} stories`} description="The stories the agent implements in this run.">
        {writtenStories.length > 0 ? (
          <div>
            <label htmlFor="from-story" className="field-label">Written story <span className="font-normal text-faint">(optional)</span></label>
            <div className="relative">
              <select
                id="from-story"
                className="input appearance-none pe-9"
                value={draft.fromStory}
                onChange={(event) => {
                  const id = event.target.value;
                  patch((current) => ({ fromStory: id, stories: id ? "" : current.stories, publish: false }));
                }}
              >
                <option value="">Use a {tracker} key instead</option>
                {writtenStories.map((story) => (
                  <option key={story.id} value={story.id}>
                    {story.summary}{story.publishedKey ? ` · ${story.publishedKey}` : " · local"}
                  </option>
                ))}
              </select>
              <span className="pointer-events-none absolute inset-y-0 end-3 mt-1.5 flex items-center text-faint"><ChevronIcon size={15} /></span>
            </div>
            <p className="field-hint">
              {chosenStory
                ? chosenStory.publishedKey
                  ? `Published as ${chosenStory.publishedKey}. This run uses that ${tracker} issue.`
                  : "This story is only on this machine. The run implements the written file and does not create a tracker issue unless you publish it."
                : "A story drafted here can be implemented even when it was not published."}
            </p>
            {chosenStory && !chosenStory.publishedKey ? (
              <Toggle checked={draft.publish} onChange={(value) => update("publish", value)} title={`Publish to ${tracker} first`} description={`Creates the ${tracker} issue, then implements that issue.`} />
            ) : null}
          </div>
        ) : null}
        <div className={draft.fromStory ? "hidden" : undefined}>
          <label htmlFor="stories" className="field-label">Story keys <span className="text-red-600">*</span></label>
          <input
            id="stories"
            className={cx("input font-mono", badStories.length > 0 && "input-invalid")}
            value={draft.stories}
            onChange={(event) => update("stories", event.target.value.toUpperCase())}
            placeholder={`e.g. ${keyExamples(catalog)}`}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={badStories.length > 0}
            aria-describedby="stories-help"
          />
          <KeyChips
            text={draft.stories}
            tone="brand"
            pattern={pattern}
            onRemove={(key) => update("stories", storyKeys.filter((item) => item !== key).join(", "))}
          />
          <p id="stories-help" className="field-hint">
            Separate several keys with a comma or space. Each story goes through every stage below.
            {catalog.applications.length > 1 && app ? ` These run against ${app.name}.` : ""}
          </p>
          {several && sharedPullRequest ? (
            <p className="mt-3 rounded-lg bg-subtle px-3 py-2 text-xs leading-relaxed text-muted">They share one branch and one pull request, so they run as a single piece of work. Choose Separate below if each story should have its own branch.</p>
          ) : null}
          {several && !sharedPullRequest ? (
            <div className="mt-4">
              <p className="field-label mb-1.5">How to run them</p>
              <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="How to run them">
                <OptionCard
                  name="order"
                  checked={stacked}
                  onSelect={() => update("order", "stack")}
                  title="In sequence"
                  summary="Each story starts when the one before it has finished, from its branch, so the pull requests do not conflict. Follow it on the Schedule screen."
                />
                <OptionCard
                  name="order"
                  checked={!together && !stacked}
                  onSelect={() => update("order", "sequence")}
                  title="Independently"
                  summary="Each story starts from the base branch. They run side by side where every run has its own worktree, and in turn where not."
                />
                <OptionCard
                  name="order"
                  checked={together}
                  onSelect={() => update("order", "parallel")}
                  title="At the same time"
                  summary={onThisMachine ? "Needs Cursor Cloud. These stories would share the checkouts on this machine." : "Each story starts now, with its own progress and approval. Cursor Cloud gives each one its own clone."}
                />
              </div>
              <ol className="mt-3 flex flex-wrap items-center gap-1.5" aria-label={stacked ? "Story order" : "Stories"}>
                {storyKeys.map((key, index) => (
                  <li key={key} className="flex items-center gap-1.5">
                    <span className="chip font-mono">
                      {!stacked ? null : <span className="font-sans text-[10px] text-faint">{index + 1}</span>}
                      {key}
                    </span>
                    {stacked && index < storyKeys.length - 1 ? <span className="text-faint">→</span> : null}
                  </li>
                ))}
              </ol>
            </div>
          ) : null}
        </div>
        <div>
          <label htmlFor="context" className="field-label">Context stories <span className="font-normal text-faint">(optional)</span></label>
          <input
            id="context"
            className={cx("input font-mono", badContext.length > 0 && "input-invalid")}
            value={draft.context}
            onChange={(event) => update("context", event.target.value.toUpperCase())}
            placeholder={`e.g. ${keyExamples(catalog, 100)}`}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={badContext.length > 0}
            aria-describedby="context-help"
          />
          <KeyChips text={draft.context} tone="neutral" pattern={pattern} />
          <p id="context-help" className="field-hint">Related or earlier stories the agent reads for background. They are not implemented.</p>
        </div>
      </Section>
      )}

      <Section
        step={2}
        title="Tools"
        description={app ? `What this run may use for ${app.name}. A tool that is not set up is added in that application's tools folder.` : "Enter a story key, or choose an application, and the tools set up for it can be turned on here."}
      >
        <ToolGroup
          name="tracker-tool"
          label="Issue tracker"
          choices={(toolChoices ?? catalog.tools)?.tracker ?? []}
          selected={toolChoices ? draft.tracker || toolChoices.defaults.tracker : ""}
          disabled={!toolChoices}
          onSelect={(id) => update("tracker", id)}
        />
        <ToolGroup
          name="scm-tool"
          label="Source control"
          choices={(toolChoices ?? catalog.tools)?.scm ?? []}
          selected={toolChoices ? draft.scm || toolChoices.defaults.scm : ""}
          disabled={!toolChoices}
          onSelect={(id) => update("scm", id)}
        />
        <ToolGroup
          name="database-tool"
          label="Database"
          choices={(toolChoices ?? catalog.tools)?.database ?? []}
          selected={toolChoices ? draft.database || toolChoices.defaults.database : ""}
          disabled={!toolChoices}
          onSelect={(id) => update("database", id)}
        />
      </Section>

      <Section
        step={3}
        title="Context for the agent"
        description="Optional. Notes, reference files, and the code to start from."
        badge={contextCount ? `${contextCount} added` : undefined}
      >
        <ContextSection
          app={app}
          notes={draft.notes}
          attachments={draft.attachments}
          files={draft.files}
          limits={catalog.context ?? defaultLimits}
          services={services}
          setNotes={(notes) => update("notes", notes)}
          setAttachments={(change) => patch((current) => ({ attachments: change(current.attachments) }))}
          setFiles={(change) => patch((current) => ({ files: change(current.files) }))}
        />
      </Section>

      {writing && !draft.implementAfter ? null : (
      <Section step={4} title="Workflow" description="How far the agent takes each story.">
        <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Workflow">
          {modes.map((item) => (
            <OptionCard
              key={item.id}
              name="only"
              checked={draft.only === item.id}
              onSelect={() => patch(() => ({ only: item.id, steps: {} }))}
              title={item.label}
              summary={item.summary}
              aside={<span className="chip shrink-0 px-1.5 py-0 text-[10px]">{item.phases.length} {item.phases.length === 1 ? "stage" : "stages"}</span>}
            />
          ))}
        </div>
        {mode ? (
          <div className="rounded-lg border border-dashed border-line-strong bg-subtle/60 p-3">
            <p className="section-title mb-2">Stages in this run</p>
            <ol className="flex flex-wrap items-center gap-1.5 text-xs">
              {(() => {
                const phases = choosesSteps ? stagesFor(mode.phases, chosenSteps, catalog.phaseLabels) : mode.phases;
                const base = writing && draft.implementAfter ? [{ id: "story_writing", label: "Write story" }, ...phases] : phases;
                const extra = deployOnly ? [] : deliveryStages(draft.delivery, catalog, environment?.requireApproval ?? false);
                const at = base.findIndex((phase) => phase.id === "pull_request");
                return at === -1 || extra.length === 0 ? base : [...base.slice(0, at + 1), ...extra, ...base.slice(at + 1)];
              })()
                .filter((phase) => draft.tracker !== "off" || phase.id !== "tracker_closeout")
                .map((phase, index, all) => (
                <li key={phase.id} className="flex items-center gap-1.5">
                  <span className={cx("chip", phase.id.startsWith("gate_") && !(draft.approve && phase.id === "gate_pr") && "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-300")}>
                    {phase.id.startsWith("gate_") ? <PauseIcon size={10} /> : <span className="font-mono text-[10px] text-faint">{index + 1}</span>}
                    {phase.label}
                  </span>
                  {index < all.length - 1 ? <span className="text-faint">→</span> : null}
                </li>
              ))}
          </ol>
        </div>
        ) : null}
        {choosesSteps ? (
          <div className="rounded-lg border border-line p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <p className="section-title">Choose the steps</p>
              <div className="flex flex-wrap gap-1.5">
                <button type="button" className="btn px-2 py-1 text-xs" title={`Only the code, its unit tests and a pull request. No analysis, no extra testing, nothing written to ${tracker}.`} onClick={() => update("steps", stepOverrides(modeDefaults, quickSteps))}>Quick change</button>
                <button type="button" className="btn px-2 py-1 text-xs" onClick={() => update("steps", stepOverrides(modeDefaults, allSteps))}>Every step</button>
                {stepsChanged ? <button type="button" className="btn btn-ghost px-2 py-1 text-xs" onClick={() => update("steps", {})}>Back to {mode?.label ?? "the mode"}</button> : null}
              </div>
            </div>
            <StepChecklist
              catalog={catalog}
              steps={chosenSteps}
              onChange={(id, on) => update("steps", stepOverrides(modeDefaults, { ...modeDefaults, ...(draft.steps ?? {}), [id]: on }))}
              trackerOff={draft.tracker === "off"}
              subtasksOff={draft.tracker === "off" ? `${tracker} is off for this run.` : draft.skipSubtasks ? "Written as local files (Advanced options)." : ""}
            />
            <p className="field-hint">You can still change the steps while the run is going: pause it, then use Change run.</p>
          </div>
        ) : null}
      </Section>
      )}

      {writing && !draft.implementAfter ? null : (
      <Section step={5} title="Branches and pull requests">
        <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Pull requests">
          {catalog.prModes.map((item) => (
            <OptionCard key={item.id} name="pr" checked={draft.pr === item.id} onSelect={() => update("pr", item.id)} title={item.label} summary={item.summary} />
          ))}
        </div>
        <div className={cx("grid gap-4", draft.pr === "one" && "sm:grid-cols-2")}>
          <div>
            <label htmlFor="base" className="field-label">Base branch</label>
            <div className="relative">
              <span className="pointer-events-none absolute inset-y-0 start-3 mt-1.5 flex items-center text-faint"><BranchIcon size={14} /></span>
              <input id="base" className="input ps-8 font-mono" value={draft.base} onChange={(event) => update("base", event.target.value.trim())} placeholder={`${defaultBranch} (default)`} autoComplete="off" spellCheck={false} aria-describedby="base-help" />
            </div>
            <p id="base-help" className="field-hint">Branch to start from and merge into, e.g. a feature branch. Leave blank for {defaultBranch}.</p>
          </div>
          {draft.pr === "one" ? (
            <div>
              <label htmlFor="branch" className="field-label">Shared branch name <span className="font-normal text-faint">(optional)</span></label>
              <div className="relative">
                <span className="pointer-events-none absolute inset-y-0 start-3 mt-1.5 flex items-center text-faint"><BranchIcon size={14} /></span>
                <input id="branch" className="input ps-8 font-mono" value={draft.branch} onChange={(event) => update("branch", event.target.value.trim())} placeholder={sharedBranchDefault} autoComplete="off" spellCheck={false} aria-describedby="branch-help" />
              </div>
              <p id="branch-help" className="field-hint">Used for every story in this run. Leave blank to join the story keys.</p>
            </div>
          ) : null}
        </div>
      </Section>
      )}

      {writing && !draft.implementAfter ? null : (
      <Section step={6} title="Review, merge, and deploy" description={deployOnly ? "Deploys a branch that is already pushed. No code changes." : "What happens after the pull request is open. Everything here is optional."}>
        {deployOnly ? null : (
          <>
            <div>
              <p className="field-label mb-1.5">Review</p>
              <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Review">
                {(catalog.reviewLevels ?? []).map((item) => (
                  <OptionCard key={item.id} name="review" checked={draft.delivery.review === item.id} onSelect={() => updateDelivery("review", item.id)} title={item.label} summary={item.summary} />
                ))}
              </div>
              {draft.delivery.review !== "off" ? (
                <div className="mt-3">
                  <label htmlFor="review-account" className="field-label">Second opinion <span className="font-normal text-faint">(optional)</span></label>
                  <div className="relative">
                    <select id="review-account" className="input appearance-none pe-9" value={draft.delivery.reviewAccount} onChange={(event) => updateDelivery("reviewAccount", event.target.value)}>
                      <option value="">None. The agent account reviews it in a fresh session.</option>
                      {secondOpinions.map((item) => (
                        <option key={item.id} value={item.id}>{item.id} · {item.engine === "claude" ? "Claude" : "Cursor"} · {item.billing?.separateBilling ? "billed per token · " : item.billing?.mode === "subscription" ? "subscription · " : ""}{item.email}</option>
                      ))}
                    </select>
                    <span className="pointer-events-none absolute inset-y-0 end-3 mt-1.5 flex items-center text-faint"><ChevronIcon size={15} /></span>
                  </div>
                  <p className="field-hint">A second reviewer reads the same diff independently. Either one can block the merge. Pick the other engine for a real second opinion{delivery?.secondOpinionAccount ? `; this application suggests ${delivery.secondOpinionAccount}` : ""}.</p>
                </div>
              ) : null}
            </div>
            <div>
              <p className="field-label mb-1.5">Merge</p>
              <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Merge">
                {(catalog.mergeModes ?? []).map((item) => (
                  <OptionCard key={item.id} name="merge" checked={draft.delivery.merge === item.id} disabled={item.id !== "off" && delivery ? !delivery.canMerge : false} onSelect={() => updateDelivery("merge", item.id)} title={item.label} summary={item.summary} />
                ))}
              </div>
              {draft.delivery.merge !== "off" ? (
                <div className="mt-3 sm:max-w-xs">
                  <label htmlFor="merge-strategy" className="field-label">Merge strategy</label>
                  <div className="relative">
                    <select id="merge-strategy" className="input appearance-none pe-9" value={draft.delivery.mergeStrategy} onChange={(event) => updateDelivery("mergeStrategy", event.target.value)}>
                      <option value="">{delivery ? `Application default (${delivery.mergeStrategy})` : "Application default"}</option>
                      <option value="merge">Merge commit</option>
                      <option value="squash">Squash</option>
                      <option value="fast-forward">Fast-forward</option>
                    </select>
                    <span className="pointer-events-none absolute inset-y-0 end-3 mt-1.5 flex items-center text-faint"><ChevronIcon size={15} /></span>
                  </div>
                </div>
              ) : null}
            </div>
          </>
        )}
        <div>
          <label htmlFor="deploy-env" className="field-label">Deploy to</label>
          <div className="relative">
            <select id="deploy-env" className="input appearance-none pe-9" value={draft.delivery.deployEnv} onChange={(event) => updateDelivery("deployEnv", event.target.value)} disabled={!delivery || delivery.environments.length === 0}>
              <option value="">{deployOnly ? "Choose an environment" : "Do not deploy"}</option>
              {(delivery?.environments ?? []).map((item) => (
                <option key={item.id} value={item.id}>{item.label}{item.requireApproval ? " · always asks for approval" : ""}</option>
              ))}
            </select>
            <span className="pointer-events-none absolute inset-y-0 end-3 mt-1.5 flex items-center text-faint"><ChevronIcon size={15} /></span>
          </div>
          <p className="field-hint">
            {!delivery || delivery.environments.length === 0
              ? "No environment is set up. Add one under delivery.deploy.environments in the application's application.yaml, then restart the server."
              : environment
                ? `Starts ${environment.jobs.length === 1 ? "the Jenkins job" : `${environment.jobs.length} Jenkins jobs`} for this environment and waits for the build.${environment.requireApproval ? " This environment always stops for your approval first." : ""}`
                : "Starts the environment's Jenkins job with the branch and waits for the build."}
          </p>
        </div>
        {draft.delivery.deployEnv && !deployOnly ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <p className="field-label mb-1.5">When</p>
              <div className="grid gap-2" role="radiogroup" aria-label="Deploy order">
                <OptionCard name="deploy-order" checked={draft.delivery.deployOrder === "after_merge"} onSelect={() => updateDelivery("deployOrder", "after_merge")} title="After the merge" summary="The change is merged first, then deployed." />
                <OptionCard name="deploy-order" checked={draft.delivery.deployOrder === "before_merge"} onSelect={() => updateDelivery("deployOrder", "before_merge")} title="Before the merge" summary="Deploys and tests the feature branch, then merges. A broken change never reaches the base branch." />
              </div>
            </div>
            <div>
              <p className="field-label mb-1.5">What gets deployed</p>
              <div className="grid gap-2" role="radiogroup" aria-label="Deploy ref">
                <OptionCard name="deploy-ref" checked={draft.delivery.deployRef === "branch"} onSelect={() => updateDelivery("deployRef", "branch")} title="The feature branch" summary="Exactly the branch the agent pushed." />
                <OptionCard name="deploy-ref" checked={draft.delivery.deployRef === "base"} onSelect={() => updateDelivery("deployRef", "base")} title="The base branch" summary={`${draft.base || defaultBranch}, which holds the change once it is merged.`} />
              </div>
            </div>
          </div>
        ) : null}
      </Section>
      )}

      <Section step={7} title="Agent" description="Which account does the work, and where.">
        <div>
          <label htmlFor="account" className="field-label">Agent account</label>
          <div className="relative">
            <select id="account" className="input appearance-none pe-9" value={draft.account} onChange={(event) => { accountTouched.current = true; update("account", event.target.value); }} aria-describedby="account-help">
              {catalog.accounts.length === 0 ? <option value="">No accounts configured</option> : null}
              {catalog.accounts.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.id} · {item.engine === "claude" ? "Claude" : "Cursor"} · {item.email}
                </option>
              ))}
            </select>
            <span className="pointer-events-none absolute inset-y-0 end-3 mt-1.5 flex items-center text-faint"><ChevronIcon size={15} /></span>
          </div>
          <p id="account-help" className="field-hint">
            {accountHint(account)}
          </p>
          <div className="mt-2"><BillingNote billing={account?.billing} /></div>
        </div>
        <div>
          <p className="field-label mb-1.5">Where the agent runs</p>
          <div className="grid gap-2" role="radiogroup" aria-label="Where the agent runs">
            {catalog.runtimes.map((item) => {
              const unavailable = isClaude && item.id === "cloud";
              return (
                <OptionCard
                  key={item.id}
                  name="runtime"
                  checked={draft.runtime === item.id}
                  disabled={unavailable}
                  onSelect={() => update("runtime", item.id)}
                  title={item.label}
                  summary={item.summary}
                  aside={unavailable ? <span className="chip shrink-0 px-1.5 py-0 text-[10px]">Cursor only</span> : undefined}
                />
              );
            })}
          </div>
        </div>
      </Section>

      <details className="group border-t border-line">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-5 py-4 text-sm font-semibold text-ink hover:bg-subtle/60 sm:px-6 [&::-webkit-details-marker]:hidden">
          <span className="flex items-center gap-3">
            <span className="flex size-6 items-center justify-center rounded-full bg-subtle text-xs font-semibold text-muted ring-1 ring-line">8</span>
            Advanced options
            {[draft.approve, draft.planOnly, draft.updateStatus, draft.skipSubtasks, draft.fresh].filter(Boolean).length ? (
              <span className="chip border-brand-100 bg-brand-50 text-brand-700">{[draft.approve, draft.planOnly, draft.updateStatus, draft.skipSubtasks, draft.fresh].filter(Boolean).length} on</span>
            ) : null}
          </span>
          <ChevronIcon size={16} className="text-faint transition group-open:rotate-180" />
        </summary>
        <div className="divide-y divide-line px-5 pb-3 sm:px-6 sm:ps-15">
          <Toggle checked={draft.approve} onChange={(value) => update("approve", value)} title="Approve the next gate" description={catalog.gates.approve_before_pr ? "Lets the run continue past the next approval stop. By default it pauses before opening a pull request." : "Lets the run continue past the next approval stop."} />
          <Toggle checked={draft.planOnly} onChange={(value) => update("planOnly", value)} title="Plan only (dry run)" description={`Shows the stages and branch without running the agent or changing ${tracker}.`} />
          <Toggle checked={draft.updateStatus} onChange={(value) => update("updateStatus", value)} title={`Update ${tracker} status`} description={`Moves the story through the ${tracker} workflow. Leave off unless the transition's required fields are ready.`} />
          <Toggle
            checked={draft.fresh}
            onChange={(value) => update("fresh", value)}
            title="Start over"
            description={`Ignores the saved progress and runs every stage again on the same branch. Existing ${tracker} subtasks with the same titles are reused; saved notes and attachments are dropped unless you add them again.`}
          />
          <Toggle checked={draft.skipSubtasks} onChange={(value) => update("skipSubtasks", value)} title={`Skip ${tracker} subtasks`} description={`Writes the ${titles.impact}, ${titles.development}, and ${titles.testing} subtasks as local markdown files instead of creating them in ${tracker}.`} />
        </div>
      </details>

      <div className="border-t border-line bg-subtle/60 px-5 py-4 sm:px-6">
        <div className="flex items-center justify-between gap-2">
          <p className="section-title">Equivalent command</p>
          <button
            type="button"
            className="btn btn-ghost -me-2 px-2 py-1 text-xs"
            disabled={!command || Boolean(blocker)}
            onClick={async () => {
              if (await copyText(command)) {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1500);
              }
            }}
          >
            {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
        <pre className="scrollbar-thin mt-2 overflow-x-auto rounded-lg bg-[#0d1117] px-3 py-2.5 font-mono text-xs leading-relaxed text-slate-200">
          {!blocker && command ? (
            <><span className="select-none text-emerald-400">$ </span>{command}</>
          ) : (
            <span className="text-slate-500">npm run agent -- {catalog.tracker.keyExample} --base={defaultBranch}</span>
          )}
        </pre>
      </div>

      <div className="sticky bottom-0 z-10 border-t border-line bg-surface/95 px-5 py-4 backdrop-blur sm:px-6">
        {error ? (
          <p role="alert" className="mb-3 flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 ring-1 ring-red-200 ring-inset dark:bg-red-950/50 dark:text-red-300 dark:ring-red-900">
            <InfoIcon size={15} className="mt-0.5 shrink-0" />
            {error}
          </p>
        ) : null}
        <SecurityNotice notes={securityNotes} />
        <CostNotice notes={costNotes} />
        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className={cx("text-xs", blocker && storyKeys.length ? "text-red-600 dark:text-red-400" : "text-muted")}>
            {blocker || (writing
              ? `${draft.publish ? `Publish to ${tracker}` : "Local story"} · ${draft.implementAfter ? mode?.label ?? "Full" : "Story only"}${toolsSummary ? ` · ${toolsSummary}` : ""}`
              : `${draft.fromStory ? chosenStory?.summary ?? draft.fromStory : `${storyKeys.length} ${storyKeys.length === 1 ? "story" : "stories"}`}${together ? " · at the same time" : stacked ? " · in sequence" : ""} · ${mode?.label ?? ""} · into ${draft.base || defaultBranch}${toolsSummary ? ` · ${toolsSummary}` : ""}`)}
          </p>
          <button type="submit" className="btn btn-primary w-full sm:w-auto" disabled={busy || Boolean(blocker)}>
            {busy ? <Spinner size={15} /> : <PlayIcon size={14} />}
            {busy ? "Starting…" : submitLabel}
          </button>
        </div>
      </div>
    </form>
  );
}
