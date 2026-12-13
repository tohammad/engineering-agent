import assert from "node:assert/strict";
import test from "node:test";
import { bitbucketCredentials, newBitbucketPullRequestUrl } from "../src/connectors/scm/bitbucket.js";
import { createScmProvider } from "../src/connectors/scm/index.js";

type Call = { method: string; url: string; headers: Record<string, string>; body?: any };

/** Replaces fetch for one test. Each route answers a "METHOD url-prefix" with a status and JSON body. */
async function withFetch(routes: Array<[string, number, unknown]>, fn: (calls: Call[]) => Promise<void>) {
  const calls: Call[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? "GET";
    calls.push({ method, url, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const route = routes.find(([key]) => {
      const [routeMethod, prefix] = key.split(" ");
      return routeMethod === method && url.startsWith(prefix);
    });
    if (!route) throw new Error(`Unexpected ${method} ${url}`);
    return new Response(JSON.stringify(route[2]), { status: route[1] });
  }) as typeof fetch;
  try {
    await fn(calls);
  } finally {
    globalThis.fetch = original;
  }
}

const input = { repository: "web", title: "SHOP-12: Gift cards", description: "## Summary", source: "feature/SHOP-12", destination: "main" };

test("Bitbucket credentials and manual pull request links", () => {
  const bitbucket = createScmProvider({ provider: "bitbucket", namespace: "acme-team" }, {});
  assert.equal(bitbucket.canOpenPullRequests(), false);
  assert.equal(bitbucketCredentials({ BITBUCKET_EMAIL: "a@b.c", BITBUCKET_API_TOKEN: "t" }) !== null, true);
  assert.equal(bitbucketCredentials({ BITBUCKET_USERNAME: "user", BITBUCKET_APP_PASSWORD: "p" }) !== null, true);
  assert.equal(bitbucketCredentials({ TEAM_USER: "u", TEAM_TOKEN: "t" }, { userEnv: "TEAM_USER", tokenEnv: "TEAM_TOKEN" }) !== null, true);
  assert.equal(
    bitbucket.newPullRequestUrl("core-api", "ACME-41763", "feature/customer-collaboration"),
    "https://bitbucket.org/acme-team/core-api/pull-requests/new?source=ACME-41763&dest=feature%2Fcustomer-collaboration&t=1"
  );
  assert.equal(newBitbucketPullRequestUrl("w", "r", "a", "b"), "https://bitbucket.org/w/r/pull-requests/new?source=a&dest=b&t=1");
  assert.equal(bitbucket.location, "Bitbucket workspace acme-team");
});

test("Bitbucket opens a pull request after confirming the branch", async () => {
  const bitbucket = createScmProvider({ provider: "bitbucket", namespace: "acme" }, { BITBUCKET_EMAIL: "a@b.c", BITBUCKET_API_TOKEN: "t" });
  await withFetch(
    [
      ["GET https://api.bitbucket.org/2.0/repositories/acme/web/pullrequests?", 200, { values: [] }],
      ["GET https://api.bitbucket.org/2.0/repositories/acme/web/refs/branches/", 200, {}],
      ["POST https://api.bitbucket.org/2.0/repositories/acme/web/pullrequests", 201, { id: 4, links: { html: { href: "https://bitbucket.org/acme/web/pull-requests/4" } } }],
    ],
    async (calls) => {
      const opened = await bitbucket.openPullRequest(input);
      assert.deepEqual(opened, { url: "https://bitbucket.org/acme/web/pull-requests/4", existing: false });
      const post = calls.at(-1)!;
      assert.equal(post.body.destination.branch.name, "main");
      assert.match(post.headers.Authorization, /^Basic /);
    }
  );
});

test("Bitbucket moves a pull request to another branch, and says when it cannot", async () => {
  const bitbucket = createScmProvider({ provider: "bitbucket", namespace: "acme" }, { BITBUCKET_EMAIL: "a@b.c", BITBUCKET_API_TOKEN: "t" });
  await withFetch([["PUT https://api.bitbucket.org/2.0/repositories/acme/web/pullrequests/7", 200, {}]], async (calls) => {
    await bitbucket.updatePullRequestDestination!("https://bitbucket.org/acme/web/pull-requests/7", "master");
    assert.deepEqual(calls[0].body, { destination: { branch: { name: "master" } } });
  });
  await withFetch([["PUT https://api.bitbucket.org/2.0/repositories/acme/web/pullrequests/7", 400, { error: { message: "no such branch" } }]], async () => {
    await assert.rejects(() => bitbucket.updatePullRequestDestination!("https://bitbucket.org/acme/web/pull-requests/7", "gone"), /did not move pull request 7 of web to gone \(400\)\. no such branch/);
  });
});

test("GitHub opens a pull request, or reuses the open one", async () => {
  const github = createScmProvider({ provider: "github", namespace: "acme" }, { GITHUB_TOKEN: "ghp_test" });
  assert.equal(github.canOpenPullRequests(), true);
  assert.equal(createScmProvider({ provider: "github", namespace: "acme" }, {}).canOpenPullRequests(), false);
  assert.equal(github.newPullRequestUrl("web", "feature/SHOP-12", "main"), "https://github.com/acme/web/compare/main...feature%2FSHOP-12?expand=1");

  await withFetch(
    [
      ["GET https://api.github.com/repos/acme/web/pulls?", 200, []],
      ["GET https://api.github.com/repos/acme/web/branches/", 200, { name: "feature/SHOP-12" }],
      ["POST https://api.github.com/repos/acme/web/pulls", 201, { html_url: "https://github.com/acme/web/pull/7" }],
    ],
    async (calls) => {
      assert.deepEqual(await github.openPullRequest(input), { url: "https://github.com/acme/web/pull/7", existing: false });
      assert.match(calls[0].url, /head=acme%3Afeature%2FSHOP-12/);
      assert.deepEqual(calls[2].body, { title: input.title, body: input.description, head: input.source, base: "main" });
      assert.equal(calls[2].headers.Authorization, "Bearer ghp_test");
    }
  );

  await withFetch([["GET https://api.github.com/repos/acme/web/pulls?", 200, [{ html_url: "https://github.com/acme/web/pull/3" }]]], async () => {
    assert.deepEqual(await github.openPullRequest(input), { url: "https://github.com/acme/web/pull/3", existing: true });
  });

  await withFetch(
    [
      ["GET https://api.github.com/repos/acme/web/pulls?", 200, []],
      ["GET https://api.github.com/repos/acme/web/branches/", 404, { message: "Branch not found" }],
    ],
    async () => {
      await assert.rejects(github.openPullRequest(input), /not on GitHub for web\. Push it/);
    }
  );

  const enterprise = createScmProvider({ provider: "github", namespace: "acme", webUrl: "https://github.example.com", tokenEnv: "GHE_TOKEN" }, { GHE_TOKEN: "t" });
  await withFetch([["GET https://github.example.com/api/v3/repos/acme/web/pulls?", 200, [{ html_url: "https://github.example.com/acme/web/pull/1" }]]], async () => {
    assert.equal((await enterprise.openPullRequest(input)).existing, true);
  });
});

test("GitLab opens a merge request in the group's project", async () => {
  const gitlab = createScmProvider({ provider: "gitlab", namespace: "acme/platform" }, { GITLAB_TOKEN: "glpat" });
  assert.equal(gitlab.requestNoun, "merge request");
  assert.equal(
    gitlab.newPullRequestUrl("web", "feature/SHOP-12", "main"),
    "https://gitlab.com/acme/platform/web/-/merge_requests/new?merge_request%5Bsource_branch%5D=feature%2FSHOP-12&merge_request%5Btarget_branch%5D=main"
  );
  await withFetch(
    [
      ["GET https://gitlab.com/api/v4/projects/acme%2Fplatform%2Fweb/merge_requests?", 200, []],
      ["GET https://gitlab.com/api/v4/projects/acme%2Fplatform%2Fweb/repository/branches/", 200, {}],
      ["POST https://gitlab.com/api/v4/projects/acme%2Fplatform%2Fweb/merge_requests", 201, { web_url: "https://gitlab.com/acme/platform/web/-/merge_requests/9" }],
    ],
    async (calls) => {
      assert.deepEqual(await gitlab.openPullRequest(input), { url: "https://gitlab.com/acme/platform/web/-/merge_requests/9", existing: false });
      assert.equal(calls[2].headers["PRIVATE-TOKEN"], "glpat");
      assert.equal(calls[2].body.target_branch, "main");
    }
  );
});

test("CodeCommit uses the AWS credential chain and console links", () => {
  const codecommit = createScmProvider({ provider: "codecommit", namespace: "", region: "us-east-1" }, {});
  assert.equal(codecommit.canOpenPullRequests(), false);
  assert.equal(createScmProvider({ provider: "codecommit", namespace: "", region: "us-east-1" }, { AWS_PROFILE: "dev" }).canOpenPullRequests(), true);
  assert.equal(codecommit.location, "AWS CodeCommit in us-east-1");
  assert.equal(
    codecommit.newPullRequestUrl("claims-api", "CLM-1", "main"),
    "https://us-east-1.console.aws.amazon.com/codesuite/codecommit/repositories/claims-api/pull-requests/new?region=us-east-1"
  );
});
