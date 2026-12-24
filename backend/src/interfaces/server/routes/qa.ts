import type http from "node:http";

import { trackerForApplication } from "../../../connectors/trackers/index.js";
import { applicationById, issueKeyRegExp } from "../../../platform/config/index.js";
import type { Application } from "../../../types.js";
import { clearBlocks, blockDir, readBlocks } from "../../../pipeline/testing/qa-run.js";
import { storyCases, storyPlan } from "../../../pipeline/testing/story-cases.js";
import { testPlanFile } from "../../../platform/config/paths.js";
import { publicQaAccounts, qaCredentials, removeQaAccount, saveQaAccount } from "../../../platform/usersettings/qa-accounts.js";
import type { ServerContext } from "./context.js";

/**
 * Browser tests run from the console: which environments there are (the installation's list), the signed-in person's own test accounts
 * for them, a search for the story to test, and the runs. A person only ever sees and uses their own accounts and their own runs.
 */
export async function qaRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith("/api/qa/")) return false;
  const { config, runtime, send, readBody, principalOf, userSettings, settingsKey, qaRuns } = ctx;
  const me = principalOf(request);
  const withQa = config.applications.filter((app) => app.enabled && (app.policy?.testing.qa?.environments.length ?? 0) > 0);
  const appFor = (id: string | null | undefined): Application => {
    const app = id ? applicationById(config.applications, id) : withQa[0];
    if (!app || !(app.policy?.testing.qa?.environments.length ?? 0)) throw new Error("This application has no test environments set up. Add testing.qa to its policy.yaml.");
    return app;
  };
  const environmentOf = (app: Application, id: string | null | undefined) => {
    const environment = app.policy?.testing.qa?.environments.find((item) => item.id === id);
    if (!environment) throw new Error(`There is no test environment "${id ?? ""}" for ${app.name}.`);
    return environment;
  };
  const roleOf = (environment: ReturnType<typeof environmentOf>, id: string | null | undefined) => {
    if (!environment.roles.some((role) => role.id === id)) throw new Error(`${environment.name} has no role "${id ?? ""}".`);
    return String(id);
  };

  if (request.method === "GET" && url.pathname === "/api/qa/overview") {
    const settings = await userSettings.get(me.id);
    const accounts = publicQaAccounts(settings);
    send(response, 200, {
      user: { id: me.id, name: me.name, shared: me.via !== "sso" },
      canSaveAccounts: settingsKey !== null,
      applications: withQa.map((app) => ({
        id: app.id,
        name: app.name,
        projects: app.projects,
        environments: app.policy!.testing.qa!.environments.map((environment) => {
          const blocks = readBlocks(blockDir(config.paths.stateDir, me.id, environment.id));
          return {
            id: environment.id,
            name: environment.name,
            description: environment.description,
            shared: environment.shared,
            apiHosts: environment.apiHosts,
            ready: app.integration.suites.some((suite) => suite.name === environment.suite),
            roles: environment.roles.map((role) => ({ id: role.id, label: role.label, url: role.url, account: accounts[`${environment.id}:${role.id}`] ?? null, blocked: blocks.find((block) => block.role === role.id) ?? null })),
          };
        }),
      })),
      runs: qaRuns.list(me.id, 20),
    });
    return true;
  }

  if (request.method === "GET" && url.pathname === "/api/qa/stories") {
    const app = appFor(url.searchParams.get("app"));
    const tracker = trackerForApplication(config.tracker, app, runtime.tracker);
    if (!tracker.searchIssues) throw new Error(`${tracker.label} cannot be searched from here.`);
    send(response, 200, { stories: await tracker.searchIssues(app.projects, (url.searchParams.get("q") ?? "").slice(0, 120), 15) });
    return true;
  }

  // The story's designed test cases and how each last did, in each place it ran: the same plan and results Jira was told about.
  if (request.method === "GET" && url.pathname === "/api/qa/cases") {
    appFor(url.searchParams.get("app"));
    const key = (url.searchParams.get("story") ?? "").trim().toUpperCase();
    if (!issueKeyRegExp(config).test(key)) throw new Error(`"${key}" is not a story key.`);
    send(response, 200, { cases: storyCases(config.paths.stateDir, key, testPlanFile(config.paths, key, "json")) ?? null });
    return true;
  }

  if (url.pathname === "/api/qa/accounts") {
    if (request.method === "PUT") {
      const body = await readBody(request);
      const app = appFor(String(body.app ?? ""));
      const environment = environmentOf(app, String(body.environment ?? ""));
      const role = roleOf(environment, String(body.role ?? ""));
      const accounts = await saveQaAccount(userSettings, me.id, environment.id, role, { email: body.email, password: body.password, totpSecret: body.totpSecret, clearTotpSecret: body.clearTotpSecret === true }, { key: settingsKey });
      // A changed account is worth another try: the stop that a failed sign-in left is lifted.
      clearBlocks(blockDir(config.paths.stateDir, me.id, environment.id), role);
      console.log(`Test account for ${environment.id}/${role} saved by ${me.id}.`);
      send(response, 200, { accounts });
      return true;
    }
    if (request.method === "DELETE") {
      const app = appFor(url.searchParams.get("app"));
      const environment = environmentOf(app, url.searchParams.get("environment"));
      const role = roleOf(environment, url.searchParams.get("role"));
      send(response, 200, { accounts: await removeQaAccount(userSettings, me.id, environment.id, role) });
      return true;
    }
  }

  if (request.method === "DELETE" && url.pathname === "/api/qa/blocks") {
    const app = appFor(url.searchParams.get("app"));
    const environment = environmentOf(app, url.searchParams.get("environment"));
    clearBlocks(blockDir(config.paths.stateDir, me.id, environment.id), roleOf(environment, url.searchParams.get("role")));
    send(response, 200, { cleared: true });
    return true;
  }

  if (request.method === "POST" && url.pathname === "/api/qa/runs") {
    const body = await readBody(request);
    const app = appFor(String(body.app ?? ""));
    const environment = environmentOf(app, String(body.environment ?? ""));
    const storyKey = typeof body.story === "string" && body.story.trim() ? body.story.trim().toUpperCase() : undefined;
    if (storyKey && !issueKeyRegExp(config).test(storyKey)) throw new Error(`"${storyKey}" is not a story key.`);
    const settings = await userSettings.get(me.id);
    const asked = Array.isArray(body.roles) ? body.roles.map(String) : environment.roles.map((role) => role.id);
    const roles = asked.map((role) => roleOf(environment, role));
    const credentials: Record<string, { email: string; password: string; totpSecret?: string }> = {};
    for (const role of roles) {
      const found = qaCredentials(settings, environment.id, role, settingsKey);
      const label = environment.roles.find((item) => item.id === role)!.label;
      if (!found) throw new Error(`Save a test account for ${label} on ${environment.name} first.`);
      credentials[role] = found;
    }
    const plan = storyKey ? storyPlan(config.paths.stateDir, storyKey, testPlanFile(config.paths, storyKey, "json")) : undefined;
    const run = qaRuns.start({ userId: me.id, application: app, environment, roles, credentials, ...(storyKey ? { storyKey, storySummary: String(body.storySummary ?? "").slice(0, 200), ...(plan ? { plan } : {}), ...(body.postToJira === true ? { postToJira: true } : {}) } : {}) });
    console.log(`Browser tests on ${environment.id}${storyKey ? ` for ${storyKey}` : ""} started by ${me.id}.`);
    send(response, 202, { run });
    return true;
  }

  if (request.method === "GET" && url.pathname === "/api/qa/runs") {
    const id = url.searchParams.get("id");
    if (!id) {
      send(response, 200, { runs: qaRuns.list(me.id, 30) });
      return true;
    }
    const run = qaRuns.get(id);
    if (!run || run.userId !== me.id) {
      send(response, 404, { error: "No such test run" });
      return true;
    }
    send(response, 200, { run });
    return true;
  }
  return false;
}
