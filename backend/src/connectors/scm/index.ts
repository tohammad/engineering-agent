import { Application, ScmSettings } from "../../types.js";
import { actorEnv, isIsolated, missingKey } from "../../platform/usercredentials/actor.js";
import { bitbucketCredentials, createBitbucket } from "./bitbucket.js";
import { createCodeCommit } from "./codecommit.js";
import { createGitHub } from "./github.js";
import { createGitLab } from "./gitlab.js";
import { ScmProvider } from "./types.js";

export type { OpenedPullRequest, PullRequestInput, ScmProvider } from "./types.js";

/**
 * `keyless` is for describing a provider (where its pull requests are, what it is called) when no key is needed yet, such as listing the
 * applications on every page. Using one to open or read anything still needs the person's own key.
 */
export function createScmProvider(settings: ScmSettings, env: NodeJS.ProcessEnv = actorEnv(), options: { keyless?: boolean } = {}): ScmProvider {
  switch (settings.provider) {
    case "bitbucket":
      if (isIsolated() && !options.keyless && !bitbucketCredentials(env, settings)) throw missingKey("Bitbucket");
      return createBitbucket(settings, env);
    case "github":
      return createGitHub(settings, env);
    case "gitlab":
      return createGitLab(settings, env);
    case "codecommit":
      return createCodeCommit(settings, env);
  }
}

export function scmFor(app: Application, env: NodeJS.ProcessEnv = actorEnv(), options: { keyless?: boolean } = {}) {
  return createScmProvider(app.scm, env, options);
}
