import { DeployEnvironment } from "../../types.js";

export interface DeployChoice {
  /** The environment the story's label names. Empty when it names none, or when the labels cannot be followed. */
  environment?: string;
  /** Labels with the deploy prefix that match no environment of the application, such as a typo. */
  unknown: string[];
  /** Set when the story names more than one environment. A story deploys to one. */
  conflict?: string[];
}

/**
 * Where a story deploys, from its labels: deploy-sandbox, deploy-uat. The label is matched to the application's
 * environments, ignoring case, so a label that matches nothing can never deploy anywhere.
 */
export function deployFromLabels(labels: string[] | undefined, environments: Array<Pick<DeployEnvironment, "id">>, prefix: string): DeployChoice {
  const wanted = prefix.toLowerCase();
  const found = new Set<string>();
  const unknown: string[] = [];
  for (const label of labels ?? []) {
    const lower = label.toLowerCase();
    if (!lower.startsWith(wanted) || lower.length === wanted.length) continue;
    const environment = environments.find((item) => item.id.toLowerCase() === lower.slice(wanted.length));
    if (environment) found.add(environment.id);
    else unknown.push(label);
  }
  if (found.size > 1) return { unknown, conflict: [...found] };
  return { environment: [...found][0], unknown };
}

/** The application's flags, with the story's own environment in place of any --deploy it set. */
export function argsWithDeploy(args: string[], environment: string | undefined) {
  if (!environment) return args;
  return [...args.filter((arg) => arg !== "--deploy" && !arg.startsWith("--deploy=")), `--deploy=${environment}`];
}

/**
 * A story can ask for an approval before its deploy with a label such as approve-deploy. A label can only add a
 * gate: an environment that always requires approval keeps requiring it, and no label can switch that off.
 */
export function wantsDeployApproval(labels: string[] | undefined, label: string) {
  const wanted = label.trim().toLowerCase();
  return Boolean(wanted) && (labels ?? []).some((item) => item.trim().toLowerCase() === wanted);
}

export function argsWithDeployApproval(args: string[], wanted: boolean) {
  return wanted && !args.includes("--deploy-approval") ? [...args, "--deploy-approval"] : args;
}

/** A story can opt out of the application's default deploy with a label such as no-deploy. */
export function argsWithoutDeploy(args: string[]) {
  return args.filter((arg) => arg !== "--deploy" && !arg.startsWith("--deploy=") && arg !== "--deploy-approval");
}

/**
 * Labels that change how a story runs, from the installation's own list (intake.label_args in agent.yaml): a label
 * such as review-strict adds the flags --review=strict. A flag a label sets replaces the same flag in the
 * application's defaults (except flags that add up, such as --skip and --gate), and "!--flag" removes one. Labels that
 * are not in the list do nothing.
 */
export function argsWithLabels(args: string[], labels: string[] | undefined, map: Record<string, string[]>) {
  let result = [...args];
  const applied: string[] = [];
  for (const label of labels ?? []) {
    const flags = map[label.trim().toLowerCase()];
    if (!flags) continue;
    applied.push(label);
    for (const flag of flags) {
      // "!--review-account" takes that flag out of the defaults, such as for a run with one reviewer.
      if (flag.startsWith("!")) {
        const gone = flag.slice(1).split("=")[0];
        result = result.filter((arg) => arg.split("=")[0] !== gone);
        continue;
      }
      const name = flag.split("=")[0];
      // Flags that add up (--skip, --gate, --with, --with-suite, --skip-suite) are kept side by side; the rest are replaced.
      if (!["--skip", "--gate", "--with", "--with-suite", "--skip-suite"].includes(name)) result = result.filter((arg) => arg.split("=")[0] !== name);
      if (!result.includes(flag)) result.push(flag);
    }
  }
  return { args: result, applied };
}

export type ApprovalChoice = "required" | "auto" | undefined;

/**
 * What a story asks for about the deploy approval, from its labels and an optional Jira select field ("Required" or
 * "Automatic"). Asking for an approval always wins over asking to skip it, so a conflict is the safe one.
 */
export function deployApprovalChoice(labels: string[] | undefined, fieldValue: string | undefined, names: { requireLabel: string; autoLabel: string }): ApprovalChoice {
  const has = (label: string) => wantsDeployApproval(labels, label);
  const field = (fieldValue ?? "").trim().toLowerCase();
  if (has(names.requireLabel) || field === "required") return "required";
  if (has(names.autoLabel) || field === "automatic" || field === "auto") return "auto";
  return undefined;
}

export function argsWithAutoApprove(args: string[], wanted: boolean) {
  return wanted && !args.includes("--deploy-auto-approve") ? [...args, "--deploy-auto-approve"] : args;
}
