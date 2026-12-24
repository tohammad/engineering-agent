import type { AgentConfig } from "../config/index.js";
import type { OpenCredential } from "./service.js";

/** Names that hold someone's key for a service, including any an application renames in its own settings. */
function keyNames(config: Pick<AgentConfig, "applications" | "accounts">) {
  const jira = new Set(["JIRA_EMAIL", "JIRA_API_TOKEN"]);
  const jiraEmail = new Set(["JIRA_EMAIL"]);
  const jiraToken = new Set(["JIRA_API_TOKEN"]);
  const bitbucketUser = new Set(["BITBUCKET_USERNAME", "BITBUCKET_EMAIL"]);
  const bitbucketToken = new Set(["BITBUCKET_API_TOKEN", "BITBUCKET_APP_PASSWORD"]);
  const jenkinsUser = new Set(["JENKINS_USER"]);
  const jenkinsToken = new Set(["JENKINS_API_TOKEN", "JENKINS_TOKEN"]);
  for (const app of config.applications) {
    if (app.tracker?.emailEnv) { jira.add(app.tracker.emailEnv); jiraEmail.add(app.tracker.emailEnv); }
    if (app.tracker?.tokenEnv) { jira.add(app.tracker.tokenEnv); jiraToken.add(app.tracker.tokenEnv); }
    if (app.scm?.provider === "bitbucket") {
      if (app.scm.userEnv) bitbucketUser.add(app.scm.userEnv);
      if (app.scm.tokenEnv) bitbucketToken.add(app.scm.tokenEnv);
    }
    const jenkins = app.delivery?.deploy?.jenkins;
    if (jenkins) { jenkinsUser.add(jenkins.userEnv); jenkinsToken.add(jenkins.tokenEnv); }
  }
  const claudeKeys = new Set(["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"]);
  const cursorKeys = new Set(["CURSOR_API_KEY"]);
  for (const account of config.accounts) (account.engine === "claude" ? claudeKeys : cursorKeys).add(account.apiKeyEnv);
  return { jiraEmail, jiraToken, bitbucketUser, bitbucketToken, jenkinsUser, jenkinsToken, claudeKeys, cursorKeys, all: [...jira, ...bitbucketUser, ...bitbucketToken, ...jenkinsUser, ...jenkinsToken, ...claudeKeys, ...cursorKeys] };
}

/**
 * The installation's environment without anyone's personal keys: what is left for work nobody signed in to start, so it can never use a
 * shared key by accident. Settings that are not keys (addresses, the Jira cloud id) stay. Services a person has no form for here
 * (GitHub, GitLab, Xray, Datadog) are untouched.
 */
export function isolatedEnv(config: Pick<AgentConfig, "applications" | "accounts">, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const name of keyNames(config).all) delete env[name];
  return env;
}

/** The isolated environment with one person's own saved keys added under every name the code looks them up by. */
export function personalEnv(config: Pick<AgentConfig, "applications" | "accounts">, credentials: OpenCredential[], base: NodeJS.ProcessEnv = process.env, userId?: string): NodeJS.ProcessEnv {
  const names = keyNames(config);
  const env = isolatedEnv(config, base);
  const put = (list: Set<string>, value: string | undefined) => {
    if (value) for (const name of list) env[name] = value;
  };
  for (const credential of credentials) {
    const { meta, secrets } = credential;
    if (credential.service === "jira") { put(names.jiraEmail, meta.email); put(names.jiraToken, secrets.token); }
    else if (credential.service === "bitbucket") { put(names.bitbucketUser, meta.username); put(names.bitbucketToken, secrets.token); }
    else if (credential.service === "jenkins") { put(names.jenkinsUser, meta.user); put(names.jenkinsToken, secrets.token); }
    else if (credential.service === "claude") {
      // A Claude account reads its own API key variable, then the subscription token.
      for (const account of config.accounts) if (account.engine === "claude" && secrets.apiKey) env[account.apiKeyEnv] = secrets.apiKey;
      if (secrets.oauthToken) env.CLAUDE_CODE_OAUTH_TOKEN = secrets.oauthToken;
    } else if (credential.service === "cursor") {
      // An installation can list several Cursor accounts (say a work one and a personal one), each with its own key. A person saves one key,
      // and it belongs to the account that carries their own email; the others stay without a key rather than quietly using this one.
      // If none carries their email, the key serves every Cursor account.
      const own = config.accounts.filter((account) => account.engine === "cursor" && userId && account.email.trim().toLowerCase() === userId.trim().toLowerCase());
      const targets = own.length > 0 ? new Set(own.map((account) => account.apiKeyEnv)) : names.cursorKeys;
      put(targets, secrets.apiKey);
    }
  }
  return env;
}
