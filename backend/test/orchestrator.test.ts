import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { parseArgs } from "../src/interfaces/cli/args.js";
import { normalizeApplication } from "../src/platform/config/index.js";
import { requestPause } from "../src/pipeline/core/control.js";
import { runOrchestrator } from "../src/pipeline/core/orchestrator.js";
import { emptyState, loadState, saveState } from "../src/pipeline/core/state.js";
import { optionsForResume } from "../src/interfaces/server/console-api.js";
import type { ScmProvider } from "../src/connectors/scm/types.js";
import { deps, fakeAgent, fakeTracker, stageSubtasks, story, workspaceConfig } from "./helpers.js";

const report = `Done.

\`\`\`json
{ "repositoriesChanged": ["core-api"], "implementationSummary": "Show the admin role", "testsExecuted": ["npm test"], "pullRequests": [{ "repository": "core-api", "url": "", "branch": "ACME-41763" }], "pullRequestBodies": [{ "repository": "core-api", "body": "## Summary\\n\\nAdmin role is shown." }] }
\`\`\``;

function fakeScm(opened: Array<Record<string, string>>, canOpen = true): ScmProvider {
  return {
    id: "bitbucket",
    label: "Bitbucket",
    location: "Bitbucket workspace acme-team",
    requestNoun: "pull request",
    credentialHint: "",
    canOpenPullRequests: () => canOpen,
    newPullRequestUrl: (repository, source, destination) => `https://example.test/${repository}/new?source=${source}&dest=${destination}`,
    openPullRequest: async (input) => {
      opened.push({ ...input });
      return { url: `https://example.test/${input.repository}/pull/1`, existing: false };
    },
  };
}

test("a story is read from the application's Jira site", async () => {
  const { config, cleanup } = workspaceConfig();
  const site = "https://jira.example.com";
  const routed = {
    ...config,
    applications: config.applications.map((app) => (app.projects.includes("ACME") ? { ...app, tracker: { baseUrl: site } } : app)),
  };
  let fetched = "";
  try {
    await runOrchestrator(
      parseArgs(["ACME-41770", "--plan-only"]),
      deps(routed, {
        tracker: fakeTracker(story("ACME-41770"), {
          getStory: async () => {
            throw new Error("shared tracker was used");
          },
        }),
        trackerFor: (app) => {
          assert.equal(app.tracker?.baseUrl, site);
          return fakeTracker(story("ACME-41770"), {
            browseUrl: (key) => `${site}/browse/${key}`,
            getStory: async (key) => {
              fetched = key;
              return story(key);
            },
          });
        },
      })
    );
    assert.equal(fetched, "ACME-41770");
  } finally {
    cleanup();
  }
});

test("plan mode does not comment on the story or start an agent", async () => {
  const { config, cleanup } = workspaceConfig();
  const comments: string[] = [];
  try {
    const result = await runOrchestrator(
      parseArgs(["ACME-41770", "--plan-only"]),
      deps(config, {
        tracker: fakeTracker(story("ACME-41770"), {
          createSubtask: async () => {
            throw new Error("subtask creation was not expected");
          },
          addComment: async (key) => {
            comments.push(key);
          },
          transitionTo: async () => {
            throw new Error("status transition was not expected");
          },
        }),
        scmFor: () => fakeScm([]),
      })
    );
    assert.deepEqual(comments, []);
    assert.equal(result.state, null);
    assert.equal(fs.existsSync(config.paths.stateDir), false);
  } finally {
    cleanup();
  }
});

test("the tracker tool can be turned off and an unconfigured host is refused", async () => {
  const { config, cleanup } = workspaceConfig();
  const lines: string[] = [];
  try {
    await runOrchestrator(
      parseArgs(["ACME-41770", "--plan-only", "--tracker=off"]),
      deps(config, { tracker: fakeTracker(story("ACME-41770")), scmFor: () => fakeScm([]), log: (line) => lines.push(line) })
    );
    assert.ok(lines.some((line) => line.includes("no tracker updates") && line.includes("Bitbucket") && line.includes("no database")));
    await assert.rejects(
      () => runOrchestrator(parseArgs(["ACME-41770", "--plan-only", "--scm=github"]), deps(config, { tracker: fakeTracker(story("ACME-41770")), scmFor: () => fakeScm([]) })),
      /Not set up/
    );
  } finally {
    cleanup();
  }
});

test("the orchestrator opens the pull request into the chosen base branch", async () => {
  const { config, workspace, cleanup } = workspaceConfig();
  const target = story("ACME-41763", { summary: "Show admin role", subtasks: stageSubtasks() });
  const prompts: string[] = [];
  const opened: Array<Record<string, string>> = [];
  let run = 0;
  const agent = fakeAgent({
    launch: async (_app, prompt) => {
      prompts.push(prompt);
      return { agentId: "local-1", runId: `run-${++run}` };
    },
    followUp: async (agentId, prompt) => {
      prompts.push(prompt);
      return { agentId, runId: `run-${++run}` };
    },
    waitForRun: async (_agentId, runId) => ({ id: runId, status: "FINISHED", result: report }),
  });
  try {
    const first = await runOrchestrator(
      parseArgs(["ACME-41763", "--only=code-only", "--base=feature/customer-collaboration"]),
      deps(config, { tracker: fakeTracker(target), agent, scmFor: () => fakeScm(opened) })
    );
    assert.equal(first.state?.base, "feature/customer-collaboration");
    assert.match(prompts[0], /Branch from feature\/customer-collaboration/);
    assert.equal(opened.length, 0, "code-only does not open a pull request");
    assert.ok(fs.existsSync(path.join(workspace, "PRs", "ACME-41763", "core-api", "ACME-41763.md")));
    assert.ok(fs.existsSync(path.join(config.paths.stateDir, "ACME-41763.json")));

    await runOrchestrator(
      parseArgs(["ACME-41763", "--skip=impact-analysis,development,developer-testing", "--approve"]),
      deps(config, { tracker: fakeTracker(target), agent, scmFor: () => fakeScm(opened) })
    );
    assert.equal(opened.length, 1);
    assert.equal(opened[0].repository, "core-api");
    assert.equal(opened[0].source, "ACME-41763");
    assert.equal(opened[0].destination, "feature/customer-collaboration");
    assert.match(opened[0].description, /JIRA ID: https:\/\/[^/]+\/browse\/ACME-41763/);
    // The pull request stage has its own prompt: it pushes the branch, and the orchestrator opens the pull request.
    assert.match(prompts.at(-1)!, /git push -u origin ACME-41763/);
    assert.match(prompts.at(-1)!, /Do not open the pull request yourself/);
  } finally {
    cleanup();
  }
});

test("without credentials the orchestrator logs a manual pull request link", async () => {
  const { config, cleanup } = workspaceConfig();
  const target = story("ACME-41763", { subtasks: stageSubtasks() });
  const lines: string[] = [];
  const opened: Array<Record<string, string>> = [];
  try {
    await runOrchestrator(
      parseArgs(["ACME-41763", "--skip=impact-analysis,development,developer-testing", "--approve"]),
      deps(config, {
        tracker: fakeTracker(target),
        agent: fakeAgent({
          launch: async () => ({ agentId: "local-1", runId: "r" }),
          followUp: async (agentId) => ({ agentId, runId: "r" }),
          waitForRun: async () => ({ id: "r", status: "FINISHED", result: report }),
        }),
        scmFor: () => fakeScm(opened, false),
        log: (line) => lines.push(line),
      })
    );
    assert.equal(opened.length, 0);
    assert.ok(lines.some((line) => /Open the core-api pull request with .*: https:\/\/example\.test\/core-api\/new\?source=ACME-41763&dest=master/.test(line)));
  } finally {
    cleanup();
  }
});

test("a GitHub application runs with its own branch convention and output folders", async () => {
  const { config, workspace, cleanup } = workspaceConfig();
  const storefront = normalizeApplication({
    id: "storefront",
    name: "Storefront",
    projects: ["SHOP"],
    scm: { provider: "github", namespace: "acme" },
    conventions: { branch: "feature/{key}" },
    repositories: ["storefront-web"],
  });
  const github = { ...config, applications: [...config.applications, storefront] };
  const shopReport = report.replaceAll("core-api", "storefront-web").replaceAll("ACME-41763", "feature/SHOP-12");
  const prompts: string[] = [];
  const lines: string[] = [];
  try {
    const result = await runOrchestrator(
      parseArgs(["SHOP-12", "--only=code-only"]),
      deps(github, {
        tracker: fakeTracker(story("SHOP-12", { summary: "Gift cards" })),
        agent: fakeAgent({
          launch: async (app, prompt) => {
            assert.equal(app.id, "storefront");
            prompts.push(prompt);
            return { agentId: "local-1", runId: "r" };
          },
          waitForRun: async () => ({ id: "r", status: "FINISHED", result: shopReport }),
        }),
        log: (line) => lines.push(line),
      })
    );
    assert.equal(result.state?.branch, "feature/SHOP-12");
    assert.equal(result.state?.applicationId, "storefront");
    assert.match(prompts[0], /GitHub, GitHub owner acme/);
    assert.match(prompts[0], /Use feature\/SHOP-12 as the branch name/);
    assert.match(prompts[0], /for example "SHOP-12: Gift cards"/);
    assert.ok(lines.includes("Source control: GitHub (GitHub owner acme)"));
    assert.ok(fs.existsSync(path.join(workspace, "PRs", "feature", "SHOP-12", "storefront-web", "SHOP-12.md")));
  } finally {
    cleanup();
  }
});

test("switching engines starts a new agent session", async () => {
  const { config, cleanup } = workspaceConfig();
  const target = story("ACME-40945", { summary: "Engine switch", subtasks: stageSubtasks() });
  const calls: string[] = [];
  const done = "Done.\n\n```json\n{ \"repositoriesChanged\": [], \"implementationSummary\": \"ok\" }\n```";
  const runners = (engine: "cursor" | "claude") =>
    fakeAgent({
      engine,
      launch: async () => {
        calls.push(`${engine}:launch`);
        return { agentId: engine === "claude" ? "claude-1" : "local-1", runId: "r" };
      },
      followUp: async (agentId) => {
        calls.push(`${engine}:followUp:${agentId}`);
        return { agentId, runId: "r" };
      },
      waitForRun: async () => ({ id: "r", status: "FINISHED", result: done }),
    });
  try {
    await runOrchestrator(parseArgs(["ACME-40945", "--only=code-only"]), deps(config, { tracker: fakeTracker(target), agent: runners("cursor"), scmFor: () => fakeScm([]) }));
    await runOrchestrator(
      parseArgs(["ACME-40945", "--only=analysis", "--skip=impact-analysis-subtask", "--skip-subtasks"]),
      deps(config, { tracker: fakeTracker(target), agent: runners("claude"), scmFor: () => fakeScm([]) })
    );
    assert.deepEqual(calls.slice(0, 2), ["cursor:launch", "claude:launch"]);
  } finally {
    cleanup();
  }
});

test("runs saved with the earlier jira_closeout stage name still resume", async () => {
  const { config, cleanup } = workspaceConfig();
  try {
    fs.mkdirSync(config.paths.stateDir, { recursive: true });
    fs.writeFileSync(
      path.join(config.paths.stateDir, "ACME-1.json"),
      JSON.stringify({ storyKey: "ACME-1", applicationId: "acme", completedPhases: ["jira_closeout"], subtasks: {}, pullRequests: [], updatedAt: "" })
    );
    const { loadState } = await import("../src/pipeline/core/state.js");
    assert.deepEqual(loadState(config.paths.stateDir, "ACME-1")?.completedPhases, ["tracker_closeout"]);
  } finally {
    cleanup();
  }
});

test("several stories start at the same time in the cloud, and stay one at a time on one checkout", async () => {
  const { config, cleanup } = workspaceConfig();
  const cloud = {
    ...config,
    applications: config.applications.map((app) => (app.id === "acme" ? { ...app, execution: "cloud" as const, repositories: app.repositories.slice(0, 1) } : app)),
  };
  const launched: string[] = [];
  const lines: string[] = [];
  const agent = fakeAgent({
    launch: async () => {
      launched.push("launch");
      return { agentId: "bc-1", runId: "run-1" };
    },
    waitForRun: async () => ({ id: "run-1", status: "FINISHED", result: report }),
  });
  try {
    await assert.rejects(
      () => runOrchestrator(parseArgs(["ACME-1", "ACME-2", "--only=code-only", "--parallel", "--local"]), deps(config, { tracker: fakeTracker([story("ACME-1"), story("ACME-2")]), agent })),
      /checkouts on this machine/
    );
    assert.equal(launched.length, 0);

    await runOrchestrator(
      parseArgs(["ACME-1", "ACME-2", "--only=code-only", "--parallel", "--cloud"]),
      deps(cloud, {
        tracker: fakeTracker([story("ACME-1"), story("ACME-2")]),
        agent,
        scmFor: () => fakeScm([]),
        log: (line) => lines.push(line),
      })
    );
    assert.equal(launched.length, 2);
    assert.ok(lines.some((line) => line.includes("ACME-1") && line.includes("ACME-2") && /same time/.test(line)));
  } finally {
    cleanup();
  }
});

test("a pause stops before the next stage, and a failed stage is tried again", async () => {
  const { config, cleanup } = workspaceConfig();
  const calls: string[] = [];
  let waits = 0;
  const done = "Done.\n\n```json\n{ \"repositoriesChanged\": [], \"implementationSummary\": \"ok\" }\n```";
  try {
    await runOrchestrator(
      parseArgs(["ACME-50", "--only=code-only", "--skip-subtasks", "--account=official", "--local"]),
      deps(config, {
        tracker: fakeTracker(story("ACME-50")),
        agent: fakeAgent({
          launch: async () => {
            calls.push("launch");
            return { agentId: "local-1", runId: "r1" };
          },
          waitForRun: async () => {
            waits += 1;
            requestPause(config.paths.stateDir, "ACME-50");
            return { id: "r1", status: "FINISHED", result: done };
          },
        }),
      })
    );
    const paused = loadState(config.paths.stateDir, "ACME-50");
    assert.equal(paused?.hold, "paused");
    const resumed = optionsForResume(paused!, { keyExample: "ACME-1" });
    assert.equal(resumed.fresh, false);
    assert.equal(resumed.approve, false);
    assert.equal(resumed.account, "official");
    assert.equal(resumed.runtime, "local");
    assert.equal(resumed.only, "code-only");
    assert.ok(paused?.completedPhases.includes("development"));
    assert.equal(paused?.completedPhases.includes("tracker_closeout"), false);
    assert.equal(calls.length, 1);

    let failed = true;
    await assert.rejects(
      () => runOrchestrator(
        parseArgs(["ACME-51", "--only=code-only", "--skip-subtasks"]),
        deps(config, {
          tracker: fakeTracker(story("ACME-51")),
          agent: fakeAgent({
            launch: async () => ({ agentId: "local-2", runId: "r2" }),
            followUp: async (agentId) => {
              calls.push(`follow:${agentId}`);
              return { agentId, runId: "r3" };
            },
            waitForRun: async () => {
              if (failed) {
                failed = false;
                return { id: "r2", status: "ERROR", message: "the agent stopped" };
              }
              return { id: "r3", status: "FINISHED", result: done };
            },
          }),
        })
      ),
      /the agent stopped/
    );
    const broken = loadState(config.paths.stateDir, "ACME-51");
    assert.equal(broken?.activePhase, "development");
    assert.match(broken?.error ?? "", /the agent stopped/);
    assert.equal(broken?.completedPhases.includes("development"), false);

    let reattached = false;
    await runOrchestrator(
      optionsForResume(broken!, { keyExample: "ACME-1" }),
      deps(config, {
        tracker: fakeTracker(story("ACME-51")),
        agent: fakeAgent({
          launch: async () => {
            throw new Error("retry should continue the saved agent");
          },
          followUp: async (agentId) => {
            calls.push(`follow:${agentId}`);
            return { agentId, runId: "r3" };
          },
          waitForRun: async () => {
            if (!reattached) {
              reattached = true;
              return { id: "r2", status: "ERROR", message: "the agent stopped" };
            }
            return { id: "r3", status: "FINISHED", result: done };
          },
        }),
      })
    );
    assert.ok(calls.includes("follow:local-2"));
    assert.ok(loadState(config.paths.stateDir, "ACME-51")?.completedPhases.includes("development"));
  } finally {
    cleanup();
  }
});

test("every agent stage of a run gets its own call, and never takes an earlier stage's reply for its own", async () => {
  const { config, cleanup } = workspaceConfig();
  const target = story("ACME-41763", { summary: "Show admin role", subtasks: stageSubtasks() });
  const calls: Array<{ how: string; prompt: string }> = [];
  let run = 0;
  const agent = fakeAgent({
    launch: async (_app, prompt) => {
      calls.push({ how: "launch", prompt });
      return { agentId: "local-1", runId: `run-${++run}` };
    },
    followUp: async (agentId, prompt) => {
      calls.push({ how: "followUp", prompt });
      return { agentId, runId: `run-${++run}` };
    },
    waitForRun: async (_agentId, runId) => ({ id: runId, status: "FINISHED", result: report }),
  });
  try {
    await runOrchestrator(
      parseArgs(["ACME-41763", "--skip=impact-analysis,impact-analysis-subtask,integration-testing,integration-testing-subtask", "--approve"]),
      deps(config, { tracker: fakeTracker(target), agent, scmFor: () => fakeScm([]) })
    );
    assert.deepEqual(calls.map((call) => call.how), ["launch", "followUp", "followUp"], "development, developer testing, and the pull request each ran");
    assert.match(calls[0].prompt, /Implement the acceptance criteria/);
    assert.match(calls[1].prompt, /Run the strongest practical validation/);
    assert.match(calls[2].prompt, /git push -u origin ACME-41763/);
  } finally {
    cleanup();
  }
});

test("a stage that was interrupted continues its own run, and a new stage does not", async () => {
  const { config, cleanup } = workspaceConfig();
  const target = story("ACME-41763", { summary: "Show admin role", subtasks: stageSubtasks() });
  const calls: string[] = [];
  const agent = fakeAgent({
    launch: async () => {
      calls.push("launch");
      return { agentId: "local-1", runId: "run-1" };
    },
    followUp: async (agentId) => {
      calls.push("followUp");
      return { agentId, runId: "run-2" };
    },
    waitForRun: async (_agentId, runId) => ({ id: runId, status: "FINISHED", result: report }),
  });
  try {
    // development was running when the process stopped: the same stage continues its run.
    const state = emptyState("ACME-41763", "acme");
    Object.assign(state, { agentId: "local-1", latestRunId: "run-1", latestRunPhase: "development", activePhase: "development" });
    saveState(config.paths.stateDir, state);
    // The run stops at the pull request gate, after development (continued) and developer testing (new).
    await runOrchestrator(
      parseArgs(["ACME-41763", "--skip=impact-analysis,impact-analysis-subtask,integration-testing,integration-testing-subtask"]),
      deps(config, { tracker: fakeTracker(target), agent, scmFor: () => fakeScm([]) })
    );
    assert.deepEqual(calls, ["followUp"], "development continued its own run with no new call, and developer testing made one of its own");
  } finally {
    cleanup();
  }
});
