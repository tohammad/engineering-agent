export type ScmProviderId = "bitbucket" | "github" | "gitlab" | "codecommit";

export type ExecutionMode = "local" | "cloud";

export type AgentRuntime = "auto" | "local" | "cloud";

export type PrMode = "separate" | "one";

/** sequence runs stories one after another. parallel starts each story on its own. */
export type RunOrder = "sequence" | "parallel";

export type SubtaskKind = "impact" | "development" | "testing" | "integration";

/** off skips the review. mild blocks on blockers, standard on blockers and majors, strict also on minors. */
export type ReviewLevel = "off" | "mild" | "standard" | "strict";

/** off leaves the pull request open. approval waits at a gate, then merges. auto merges once review and checks pass. */
export type MergeMode = "off" | "approval" | "auto";

export type MergeStrategy = "merge" | "squash" | "fast-forward";

export type DeployOrder = "after_merge" | "before_merge";

/** branch deploys the feature branch. base deploys the pull request's destination branch, which holds the merged change. */
export type DeployRef = "branch" | "base";

export type EffortLevel = "low" | "medium" | "high" | "xhigh" | "max";
