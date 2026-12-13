import { DeliveryOptions, DeployEnvironment, DeployOrder, DeployRef, MergeMode, noDelivery, Workflow } from "../../types.js";
import { parseMergeStrategy, parseReviewLevel } from "./settings.js";

const mergeModes: MergeMode[] = ["off", "approval", "auto"];

function value(argv: string[], name: string) {
  const prefix = `--${name}=`;
  return argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length).trim() || undefined;
}

/** --review, --review-account, --merge, --merge-strategy, --deploy, --deploy-order, --deploy-ref. Everything is off unless named. */
export function parseDelivery(argv: string[]): DeliveryOptions {
  const mergeValue = value(argv, "merge")?.toLowerCase() ?? (argv.includes("--merge") ? "approval" : "off");
  if (!(mergeModes as string[]).includes(mergeValue)) throw new Error(`Unknown --merge=${mergeValue}. Use ${mergeModes.join(", ")}.`);
  const orderValue = (value(argv, "deploy-order") ?? "after-merge").toLowerCase().replace(/_/g, "-");
  if (orderValue !== "after-merge" && orderValue !== "before-merge") throw new Error(`Unknown --deploy-order=${orderValue}. Use after-merge or before-merge.`);
  const refValue = (value(argv, "deploy-ref") ?? "branch").toLowerCase();
  if (refValue !== "branch" && refValue !== "base") throw new Error(`Unknown --deploy-ref=${refValue}. Use branch or base.`);
  const deployEnv = value(argv, "deploy");
  if (deployEnv && !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(deployEnv)) throw new Error(`Invalid --deploy=${deployEnv}. Use an environment id such as sandbox or uat.`);
  const delivery: DeliveryOptions = {
    review: parseReviewLevel(value(argv, "review"), "off"),
    reviewAccount: value(argv, "review-account"),
    merge: mergeValue as MergeMode,
    mergeStrategy: parseMergeStrategy(value(argv, "merge-strategy")),
    deployEnv,
    deployOrder: (orderValue === "before-merge" ? "before_merge" : "after_merge") satisfies DeployOrder,
    deployRef: refValue as DeployRef,
    ...(argv.includes("--deploy-approval") ? { deployApproval: true } : {}),
    ...(argv.includes("--deploy-auto-approve") && !argv.includes("--deploy-approval") ? { autoApproveDeploy: true } : {}),
  };
  if (delivery.reviewAccount && delivery.review === "off") throw new Error("--review-account needs --review=mild, standard, or strict.");
  return delivery;
}

/** The flags that rebuild these options, for the printed command and for resuming a saved run. */
export function deliveryArgs(delivery: DeliveryOptions | undefined): string[] {
  const options = delivery ?? noDelivery;
  const args: string[] = [];
  if (options.review !== "off") args.push(`--review=${options.review}`);
  if (options.reviewAccount) args.push(`--review-account=${options.reviewAccount}`);
  if (options.merge !== "off") args.push(`--merge=${options.merge}`);
  if (options.mergeStrategy) args.push(`--merge-strategy=${options.mergeStrategy}`);
  if (options.deployEnv) {
    args.push(`--deploy=${options.deployEnv}`);
    if (options.deployOrder === "before_merge") args.push("--deploy-order=before-merge");
    if (options.deployRef === "base") args.push("--deploy-ref=base");
    if (options.deployApproval) args.push("--deploy-approval");
    else if (options.autoApproveDeploy) args.push("--deploy-auto-approve");
  }
  return args;
}

/**
 * Turns the run's delivery options into the stages and gates of the workflow. Review and merge need a pull request,
 * and so does a deploy, unless the run only deploys a branch that is already pushed.
 */
export function applyDelivery(workflow: Workflow, delivery: DeliveryOptions, mode: string, environment?: DeployEnvironment): Workflow {
  const pullRequests = workflow.create_pr;
  return {
    ...workflow,
    gates: {
      ...workflow.gates,
      approve_before_merge: workflow.gates.approve_before_merge || delivery.merge === "approval",
      approve_before_deploy:
        workflow.gates.approve_before_deploy ||
        // The environment's own gate is skipped only when the run asked and the environment allows it.
        (environment?.requireApproval === true && !(delivery.autoApproveDeploy === true && environment.allowAutoApprove === true)) ||
        delivery.deployApproval === true,
    },
    delivery: {
      review: pullRequests && delivery.review !== "off",
      merge: pullRequests && delivery.merge !== "off",
      deploy: Boolean(delivery.deployEnv) && (pullRequests || mode === "deploy"),
      deployFirst: delivery.deployOrder === "before_merge",
      deployTests: Boolean(environment?.tests?.suites.length) && Boolean(delivery.deployEnv) && (pullRequests || mode === "deploy"),
    },
  };
}
