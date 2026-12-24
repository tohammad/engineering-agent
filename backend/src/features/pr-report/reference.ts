import { Application, ScmProviderId, ScmSettings } from "../../types.js";

/** A pull request, found from what the reviewer pasted. */
export interface PullRequestTarget {
  provider: ScmProviderId;
  /** Where the credentials and the host come from: the matching application's, or one built from the URL. */
  settings: ScmSettings;
  repository: string;
  id: string;
  /** The page of the pull request on its host. */
  url: string;
  /** The application whose repositories include this one, when there is one. It supplies the local checkout and the rules. */
  application?: Application;
}

const defaultHosts: Record<string, ScmProviderId> = { "bitbucket.org": "bitbucket", "github.com": "github", "gitlab.com": "gitlab" };

/**
 * A pull request from a URL, or from repository#id for a repository of a configured application.
 * A URL names the host, the workspace, the repository, and the number, so nothing else is needed.
 * It works for repositories no application knows too, with the default credentials for that host.
 */
export function parsePullRequestReference(input: string, applications: Application[], applicationId?: string): PullRequestTarget {
  const text = input.trim();
  if (!text) throw new Error("Give the pull request URL, or the repository and number as repository#123.");
  if (/^https?:\/\//i.test(text)) return fromUrl(text, applications);
  return fromShorthand(text, applications, applicationId);
}

function fromUrl(text: string, applications: Application[]): PullRequestTarget {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`${text} is not a valid URL.`);
  }
  const segments = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const found = identify(url, segments);
  if (!found) {
    throw new Error(`${text} is not a pull request URL I know. Use a Bitbucket (…/pull-requests/12), GitHub (…/pull/12), GitLab (…/-/merge_requests/12), or CodeCommit pull request page.`);
  }
  // An application on this host and workspace supplies the credentials, even when it does not list this repository.
  const sameWorkspace = applications.filter((app) => app.scm.provider === found.provider && sameNamespace(app, found) && sameHost(app, url));
  const owner = sameWorkspace.find((app) => app.repositories.some((repo) => repo.name === found.repository));
  const configured = owner ?? sameWorkspace[0];
  const settings: ScmSettings = configured
    ? configured.scm
    : {
        provider: found.provider,
        namespace: found.namespace,
        ...(found.region ? { region: found.region } : {}),
        ...(url.host in defaultHosts || found.provider === "codecommit" ? {} : { webUrl: url.origin }),
      };
  return { provider: found.provider, settings, repository: found.repository, id: found.id, url: text.replace(/[?#].*$/, ""), application: owner };
}

interface Identified {
  provider: ScmProviderId;
  namespace: string;
  repository: string;
  id: string;
  region?: string;
}

function identify(url: URL, segments: string[]): Identified | null {
  const last = segments.length;
  const at = (index: number) => segments[index] ?? "";
  // GitLab: /group/subgroup/repo/-/merge_requests/12, the group may be nested.
  const dash = segments.indexOf("-");
  if (dash >= 2 && at(dash + 1) === "merge_requests" && /^\d+$/.test(at(dash + 2))) {
    return { provider: "gitlab", namespace: segments.slice(0, dash - 1).join("/"), repository: at(dash - 1), id: at(dash + 2) };
  }
  // GitHub: /owner/repo/pull/12
  if (last >= 4 && at(2) === "pull" && /^\d+$/.test(at(3))) return { provider: "github", namespace: at(0), repository: at(1), id: at(3) };
  // Bitbucket Cloud: /workspace/repo/pull-requests/12
  if (last >= 4 && at(2) === "pull-requests" && /^\d+$/.test(at(3)) && !url.host.includes("amazonaws.com")) {
    return { provider: "bitbucket", namespace: at(0), repository: at(1), id: at(3) };
  }
  // CodeCommit: /codesuite/codecommit/repositories/repo/pull-requests/12/details?region=eu-west-1
  const code = segments.indexOf("codecommit");
  if (url.host.endsWith("console.aws.amazon.com") && code !== -1 && at(code + 1) === "repositories" && at(code + 3) === "pull-requests" && /^\d+$/.test(at(code + 4))) {
    const region = url.searchParams.get("region") ?? url.host.split(".")[0];
    return { provider: "codecommit", namespace: "", repository: at(code + 2), id: at(code + 4), region };
  }
  return null;
}

function sameNamespace(app: Application, found: Identified) {
  if (found.provider === "codecommit") return !found.region || !app.scm.region || app.scm.region === found.region;
  return app.scm.namespace.toLowerCase() === found.namespace.toLowerCase();
}

/** An application on a self-managed host matches only URLs on that host. */
function sameHost(app: Application, url: URL) {
  if (!app.scm.webUrl) return app.scm.provider === "codecommit" || url.host in defaultHosts;
  return new URL(app.scm.webUrl).host === url.host;
}

function fromShorthand(text: string, applications: Application[], applicationId?: string): PullRequestTarget {
  const match = /^(?:([\w.-]+(?:\/[\w.-]+)*)\/)?([\w.-]+)\s*(?:#|!|\/pull-requests\/|\/pull\/|\/merge_requests\/)\s*(\d+)$/.exec(text);
  if (!match) throw new Error(`"${text}" is not a pull request URL or repository#123.`);
  const [, namespace, repository, id] = match;
  const pool = applicationId ? applications.filter((app) => app.id === applicationId) : applications;
  if (applicationId && pool.length === 0) throw new Error(`No enabled application "${applicationId}".`);
  const owners = pool.filter(
    (app) => app.repositories.some((repo) => repo.name === repository) && (!namespace || app.scm.namespace.toLowerCase() === namespace.toLowerCase() || app.scm.provider === "codecommit")
  );
  if (owners.length === 0) {
    throw new Error(`No application has a repository named ${repository}${applicationId ? ` in ${applicationId}` : ""}. Paste the full pull request URL instead.`);
  }
  if (owners.length > 1) throw new Error(`${repository} is in more than one application (${owners.map((app) => app.id).join(", ")}). Choose the application, or paste the full URL.`);
  const app = owners[0];
  return { provider: app.scm.provider, settings: app.scm, repository, id, url: canonicalUrl(app, repository, id), application: app };
}

export function canonicalUrl(app: Pick<Application, "scm">, repository: string, id: string) {
  const { scm } = app;
  switch (scm.provider) {
    case "bitbucket":
      return `${scm.webUrl ?? "https://bitbucket.org"}/${scm.namespace}/${repository}/pull-requests/${id}`;
    case "github":
      return `${scm.webUrl ?? "https://github.com"}/${scm.namespace}/${repository}/pull/${id}`;
    case "gitlab":
      return `${scm.webUrl ?? "https://gitlab.com"}/${scm.namespace}/${repository}/-/merge_requests/${id}`;
    case "codecommit":
      return `https://${scm.region}.console.aws.amazon.com/codesuite/codecommit/repositories/${repository}/pull-requests/${id}/details?region=${scm.region}`;
  }
}
