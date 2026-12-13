import { defaultIssueKinds, IssueKinds } from "../grooming/kinds.js";

export interface IntakeSettings {
  /** Poll the tracker and accept its webhook. Off, the agent only runs what an operator starts. */
  enabled: boolean;
  /** Seconds between polls. 0 listens for the webhook only. */
  pollSeconds: number;
  /** Stories running at the same time. */
  maxParallel: number;
  /** A story in this status is the operator's request for the agent to implement it. */
  triggerStatus: string;
  /** The agent moves a story here when it picks it up. This is the claim that stops a second pick-up. */
  claimStatus?: string;
  /** A story moves here while the agent checks whether it is ready. Needs grooming.enabled. */
  groomingStatus?: string;
  /** A story whose run stopped at an approval gate or a release policy. */
  waitingStatus?: string;
  /** A story the agent finished. */
  doneStatus?: string;
  /** A story whose run failed. It is not retried until it is moved back to the trigger status. */
  failedStatus?: string;
  /** A story the agent refused to start because it has no description. */
  needsInfoStatus?: string;
  /** The Jira field, by display name, that holds the branch a story's pull request goes into. Empty means no such field. */
  targetBranchField: string;
  /** Also read "Target branch: <name>" from the description when the field is empty. */
  targetBranchFromDescription: boolean;
  /** A label that names where a story deploys is this prefix plus an environment id, such as deploy-uat. */
  deployLabelPrefix: string;
  /**
   * Jira fields, by display name, that the agent fills: readiness, score, missing, size, value (after grooming) and
   * evidence (after a run). A key left out is not written.
   */
  fields: Partial<Record<"readiness" | "score" | "missing" | "size" | "value" | "evidence" | "tests", string>>;
  /** Labels that add flags to a story's run, such as review-strict: --review=strict. Written in agent.yaml by whoever owns the policy. */
  labelArgs: Record<string, string[]>;
  /** A story with this label asks to skip the deploy approval. Honoured only for environments with allow_auto_approve. Default auto-approve-deploy. */
  autoApproveDeployLabel: string;
  /** A Jira select field, by display name, with the options Required and Automatic. Empty means no such field. */
  deployApprovalField: string;
  /** A story with this label is not deployed, even when the application's args deploy by default. Default no-deploy. */
  noDeployLabel: string;
  /** A story with this label stops at an approval gate before it deploys. Default approve-deploy. */
  approveDeployLabel: string;
  /** Comment on the story when the agent picks it up, waits, finishes, or fails. */
  comments: boolean;
  /**
   * Fill the tracker fields the application's policy.yaml (fields) names, at each stage: size, points, estimate, rating, product area, release
   * and components when a story is refined; the start date when work begins; the end date when it finishes. Only fields that are empty.
   */
  fillFields: boolean;
  /**
   * Create stories from an epic: an epic with this label, or a comment that starts with this phrase, is read (the files attached to it and its
   * description), planned into stories in the application's format and, when publish is true, created under it. The label comes off when done.
   */
  stories: { enabled: boolean; label: string; phrase: string; commentTrigger: boolean; publish: boolean };
  /**
   * Ad hoc changes asked for in Jira: a task with this label, a repository and a branch named on it is made by the agent, then waits for a
   * comment that starts with approve before it is pushed (and deployed, when the application sets that). approvers limits who may approve.
   */
  /** Data questions from Jira: a comment on any issue that starts with the phrase is a question for the data guide, answered in a comment. askers limits who may ask. */
  data: { enabled: boolean; phrase: string; askers: string[] };
  /**
   * UI design audits asked for in Jira: a task with this label, a branch and a scope in its description is audited against the design system on a branch
   * of its own, then waits for a comment that starts with approve before the branch is pushed and a pull request opened. approvers limits who may approve.
   */
  uiAudit: { enabled: boolean; label: string; approvers: string[]; owner: string };
  /** Keeps a roadmap comment up to date on each epic that carries the label. */
  roadmap: { enabled: boolean; label: string; intervalMinutes: number; statuses: string[]; auto: boolean; description: boolean; createdAfter?: string };
  adhoc: { enabled: boolean; label: string; approvers: string[]; /** The console sign-in (an email) that hears about changes started from Jira, for people who chose to hear only about their own work. */ owner: string };
  /** Shared secret for the webhook. Empty refuses every webhook call. */
  webhookSecret: string;
  /** Check a story for readiness before it is implemented. A story that is not ready goes to needs_info_status with questions. */
  grooming: {
    enabled: boolean;
    minScore: number;
    minCriteria: number;
    /** off: the checklist alone decides. advisory: the agent's questions are suggestions only. blocking: they can stop a story. */
    analysis: "off" | "advisory" | "blocking";
    /** Issue type names that are bugs and tasks, so each is judged and written in its own format. Anything else is a story. */
    issueKinds: IssueKinds;
    /** A story the author moves here is groomed and nothing else: no run starts. This is how an author asks for feedback early. */
    requestStatus?: string;
    /** Where a story that passed grooming goes. Empty leaves it where it is. */
    readyStatus?: string;
  };
  /**
   * Refine story: a story with this label is rewritten in the application's format, and the label is taken off. apply: true replaces
   * the title and description (the original is kept in a comment first); false only posts the rewrite as a comment. needsInfo: a story
   * with questions left moves to needs_info_status, so the author answers and puts the label back. skipIfConforming: a story that already
   * follows the format is not sent to the agent at all. passedLabel: put on a story that passes the format check (and taken off one that
   * does not), so the result shows on a board; empty turns it off. autoAnswer: a story waiting for answers is rewritten again when someone
   * comments on it, with no label to put back; maxRounds stops that after this many rewrites that did not settle the story. maxQuestions: the most
   * questions asked in one round (the agent decides every other open point itself, as a stated assumption). assumeAfterHours: a story that waited
   * this long with no reply is rewritten with the agent deciding the open questions itself, so it is never stuck; 0 turns it off.
   */
  refine: { enabled: boolean; label: string; apply: boolean; needsInfo: boolean; skipIfConforming: boolean; passedLabel: string; autoAnswer: boolean; maxRounds: number; maxQuestions: number; assumeAfterHours: number; screenshots: boolean };
}

export interface RawIntake {
  enabled?: boolean | string;
  poll_seconds?: number | string;
  max_parallel?: number | string;
  trigger_status?: string;
  claim_status?: string;
  grooming_status?: string;
  waiting_status?: string;
  done_status?: string;
  failed_status?: string;
  needs_info_status?: string;
  comments?: boolean;
  fields?: Record<string, string>;
  deploy_label_prefix?: string;
  approve_deploy_label?: string;
  no_deploy_label?: string;
  auto_approve_deploy_label?: string;
  deploy_approval_field?: string;
  label_args?: Record<string, string[] | string>;
  target_branch_field?: string;
  target_branch_from_description?: boolean;
  webhook_secret?: string;
  fill_fields?: boolean | string;
  data?: { enabled?: boolean | string; phrase?: string; askers?: string[] };
  ui_audit?: { enabled?: boolean | string; label?: string; approvers?: string[]; owner?: string };
  roadmap?: { enabled?: boolean | string; label?: string; interval_minutes?: number | string; statuses?: string[] | string; auto?: boolean | string; description?: boolean | string; created_after?: string };
  adhoc?: { enabled?: boolean | string; label?: string; approvers?: string[]; owner?: string };
  stories?: { enabled?: boolean | string; label?: string; phrase?: string; comment_trigger?: boolean | string; publish?: boolean | string };
  grooming?: { enabled?: boolean | string; min_score?: number | string; min_criteria?: number | string; analysis?: string; issue_types?: { bug?: string[]; task?: string[] }; request_status?: string; ready_status?: string };
  refine?: { enabled?: boolean | string; label?: string; apply?: boolean | string; needs_info?: boolean | string; skip_if_conforming?: boolean | string; passed_label?: string; auto_answer?: boolean | string; max_rounds?: number | string; max_questions?: number | string; assume_after_hours?: number | string; screenshots?: boolean | string };
}

export interface ApplicationIntake {
  /** A story must say which branch its pull request goes into. Without it the story is sent back instead of using the default. */
  requireTargetBranch: boolean;
  /** Command-line flags for every story picked up for this application, such as --review=standard --deploy=uat. */
  args: string[];
}

export function normalizeIntake(raw: RawIntake | undefined): IntakeSettings {
  const text = (value: string | undefined) => value?.trim() || undefined;
  const number = (value: number | string | undefined, fallback: number, name: string, min: number) => {
    if (value === undefined || value === "") return fallback;
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < min) throw new Error(`intake.${name} must be a number of ${min} or more.`);
    return Math.floor(parsed);
  };
  const enabled = raw?.enabled === true || String(raw?.enabled).toLowerCase() === "true";
  return {
    enabled,
    pollSeconds: number(raw?.poll_seconds, 60, "poll_seconds", 0),
    maxParallel: number(raw?.max_parallel, 1, "max_parallel", 1),
    triggerStatus: text(raw?.trigger_status) ?? "AI Implementation",
    claimStatus: text(raw?.claim_status),
    groomingStatus: text(raw?.grooming_status),
    waitingStatus: text(raw?.waiting_status),
    doneStatus: text(raw?.done_status),
    failedStatus: text(raw?.failed_status),
    needsInfoStatus: text(raw?.needs_info_status),
    targetBranchField: raw?.target_branch_field === undefined ? "Target branch" : raw.target_branch_field.trim(),
    targetBranchFromDescription: raw?.target_branch_from_description !== false,
    deployLabelPrefix: (text(raw?.deploy_label_prefix) ?? "deploy-").toLowerCase(),
    labelArgs: normalizeLabelArgs(raw?.label_args),
    autoApproveDeployLabel: (text(raw?.auto_approve_deploy_label) ?? "auto-approve-deploy").toLowerCase(),
    deployApprovalField: raw?.deploy_approval_field === undefined ? "" : raw.deploy_approval_field.trim(),
    noDeployLabel: (text(raw?.no_deploy_label) ?? "no-deploy").toLowerCase(),
    approveDeployLabel: (text(raw?.approve_deploy_label) ?? "approve-deploy").toLowerCase(),
    comments: raw?.comments !== false,
    fillFields: raw?.fill_fields !== false && String(raw?.fill_fields).toLowerCase() !== "false",
    roadmap: {
      enabled: raw?.roadmap?.enabled === true || String(raw?.roadmap?.enabled).toLowerCase() === "true",
      label: (text(raw?.roadmap?.label) ?? "roadmap").toLowerCase(),
      intervalMinutes: Math.max(5, Math.min(1440, Number(raw?.roadmap?.interval_minutes) || 30)),
      statuses: (Array.isArray(raw?.roadmap?.statuses) ? raw!.roadmap!.statuses! : String(raw?.roadmap?.statuses ?? "In Development").split(",")).map((item) => String(item).trim().toLowerCase()).filter(Boolean),
      auto: raw?.roadmap?.auto !== false && String(raw?.roadmap?.auto).toLowerCase() !== "false",
      description: raw?.roadmap?.description !== false && String(raw?.roadmap?.description).toLowerCase() !== "false",
      ...(text(raw?.roadmap?.created_after) && !Number.isNaN(new Date(text(raw?.roadmap?.created_after)!).getTime()) ? { createdAfter: new Date(text(raw?.roadmap?.created_after)!).toISOString() } : {}),
    },
    uiAudit: {
      enabled: raw?.ui_audit?.enabled === true || String(raw?.ui_audit?.enabled).toLowerCase() === "true",
      label: (text(raw?.ui_audit?.label) ?? "ui-audit").toLowerCase(),
      owner: (text(raw?.ui_audit?.owner) ?? "").toLowerCase(),
      approvers: (Array.isArray(raw?.ui_audit?.approvers) ? raw!.ui_audit!.approvers! : String(raw?.ui_audit?.approvers ?? "").split(",")).map((item) => String(item).trim()).filter(Boolean),
    },
    data: {
      enabled: raw?.data?.enabled === true || String(raw?.data?.enabled).toLowerCase() === "true",
      phrase: (text(raw?.data?.phrase) ?? "ask data").toLowerCase(),
      askers: (Array.isArray(raw?.data?.askers) ? raw!.data!.askers! : String(raw?.data?.askers ?? "").split(",")).map((item) => String(item).trim()).filter(Boolean),
    },
    adhoc: {
      enabled: raw?.adhoc?.enabled === true || String(raw?.adhoc?.enabled).toLowerCase() === "true",
      label: (text(raw?.adhoc?.label) ?? "adhoc-change").toLowerCase(),
      owner: (text(raw?.adhoc?.owner) ?? "").toLowerCase(),
      approvers: (Array.isArray(raw?.adhoc?.approvers) ? raw!.adhoc!.approvers! : String(raw?.adhoc?.approvers ?? "").split(",")).map((item) => String(item).trim()).filter(Boolean),
    },
    stories: {
      enabled: raw?.stories?.enabled === true || String(raw?.stories?.enabled).toLowerCase() === "true",
      label: (text(raw?.stories?.label) ?? "create-stories").toLowerCase(),
      phrase: (text(raw?.stories?.phrase) ?? "create stories").toLowerCase(),
      commentTrigger: raw?.stories?.comment_trigger !== false && String(raw?.stories?.comment_trigger).toLowerCase() !== "false",
      publish: raw?.stories?.publish !== false && String(raw?.stories?.publish).toLowerCase() !== "false",
    },
    fields: normalizeFields(raw?.fields),
    webhookSecret: raw?.webhook_secret?.trim() ?? "",
    grooming: {
      enabled: raw?.grooming?.enabled === true || String(raw?.grooming?.enabled).toLowerCase() === "true",
      minScore: number(raw?.grooming?.min_score, 70, "grooming.min_score", 0),
      minCriteria: number(raw?.grooming?.min_criteria, 1, "grooming.min_criteria", 0),
      analysis: groomingAnalysis(raw?.grooming?.analysis),
      issueKinds: {
        bug: raw?.grooming?.issue_types?.bug?.map(String) ?? defaultIssueKinds.bug,
        task: raw?.grooming?.issue_types?.task?.map(String) ?? defaultIssueKinds.task,
      },
      requestStatus: text(raw?.grooming?.request_status),
      readyStatus: text(raw?.grooming?.ready_status),
    },
    refine: {
      enabled: raw?.refine?.enabled === true || String(raw?.refine?.enabled).toLowerCase() === "true",
      label: (text(raw?.refine?.label) ?? "refine-story").toLowerCase(),
      apply: raw?.refine?.apply !== false && String(raw?.refine?.apply).toLowerCase() !== "false",
      needsInfo: raw?.refine?.needs_info !== false && String(raw?.refine?.needs_info).toLowerCase() !== "false",
      skipIfConforming: raw?.refine?.skip_if_conforming !== false && String(raw?.refine?.skip_if_conforming).toLowerCase() !== "false",
      passedLabel: (raw?.refine?.passed_label === undefined ? "format-ok" : text(raw.refine.passed_label) ?? "").toLowerCase(),
      autoAnswer: raw?.refine?.auto_answer !== false && String(raw?.refine?.auto_answer).toLowerCase() !== "false",
      maxRounds: number(raw?.refine?.max_rounds, 5, "refine.max_rounds", 1),
      maxQuestions: number(raw?.refine?.max_questions, 3, "refine.max_questions", 1),
      assumeAfterHours: number(raw?.refine?.assume_after_hours, 24, "refine.assume_after_hours", 0),
      screenshots: raw?.refine?.screenshots !== false && String(raw?.refine?.screenshots).toLowerCase() !== "false",
    },
  };
}

export function normalizeApplicationIntake(raw: { args?: string[] | string; require_target_branch?: boolean } | undefined): ApplicationIntake | undefined {
  if (!raw) return undefined;
  const args = Array.isArray(raw.args) ? raw.args : typeof raw.args === "string" ? raw.args.split(/\s+/) : [];
  const clean = args.map((arg) => String(arg).trim()).filter(Boolean);
  for (const arg of clean) {
    if (!arg.startsWith("--")) throw new Error(`intake.args has "${arg}". Each entry is a flag such as --review=standard.`);
  }
  return { args: clean, requireTargetBranch: raw.require_target_branch === true };
}

const fieldKeys = ["readiness", "score", "missing", "size", "value", "evidence", "tests"] as const;

function normalizeFields(raw: Record<string, string> | undefined): IntakeSettings["fields"] {
  const fields: IntakeSettings["fields"] = {};
  for (const [key, name] of Object.entries(raw ?? {})) {
    if (!(fieldKeys as readonly string[]).includes(key)) throw new Error(`intake.fields has "${key}". Use ${fieldKeys.join(", ")}.`);
    if (String(name ?? "").trim()) fields[key as (typeof fieldKeys)[number]] = String(name).trim();
  }
  return fields;
}

function normalizeLabelArgs(raw: Record<string, string[] | string> | undefined) {
  const map: Record<string, string[]> = {};
  for (const [label, value] of Object.entries(raw ?? {})) {
    const flags = (Array.isArray(value) ? value : String(value).split(/\s+/)).map((flag) => String(flag).trim()).filter(Boolean);
    for (const flag of flags) if (!/^!?--/.test(flag)) throw new Error(`intake.label_args.${label} has "${flag}". Each entry is a flag such as --review=strict, or !--flag to take one out.`);
    // A label can never switch off an approval or change where the pull request goes: those have their own rules.
    for (const flag of flags) if (/^!?--(approve|approve-all|base|deploy-approval|deploy-auto-approve|gate)\b/.test(flag) && flag.startsWith("!")) throw new Error(`intake.label_args.${label} removes ${flag.slice(1)}, which a label may not do.`);
    for (const flag of flags) if (/^--(approve|approve-all|base|deploy-approval)\b/.test(flag)) throw new Error(`intake.label_args.${label} sets ${flag}, which a label may not do.`);
    if (flags.length) map[label.trim().toLowerCase()] = flags;
  }
  return map;
}

function groomingAnalysis(value: string | undefined): "off" | "advisory" | "blocking" {
  const mode = (value ?? "blocking").toString().trim().toLowerCase();
  if (mode !== "off" && mode !== "advisory" && mode !== "blocking") throw new Error(`intake.grooming.analysis is "${value}". Use off, advisory, or blocking.`);
  return mode;
}
