/** How documents link back to the tracker. */
export interface IssueLinks {
  /** Tracker name, such as Jira. */
  label: string;
  browseUrl: (key: string) => string;
}

export function issueIdLines(keys: string[], links: IssueLinks) {
  return keys.map((key) => `## ${links.label.toUpperCase()} ID: ${links.browseUrl(key)}`).join("\n\n");
}

export function ensureIssueLinks(body: string, keys: string[], links: IssueLinks) {
  const missing = keys.filter((key) => !body.includes(links.browseUrl(key)) && !body.includes(`/browse/${key}`));
  const text = body.trim();
  if (missing.length === 0) return `${text}\n`;
  return `${issueIdLines(missing, links)}\n\n${text}\n`;
}

export function pullRequestMarkdown(input: {
  storyKeys: string[];
  title: string;
  repository: string;
  branch: string;
  summary: string;
  whatChanged: string[];
  why: string;
  testing: string;
  impact: string[];
  prUrl?: string;
  links: IssueLinks;
}) {
  const changes = input.whatChanged.length > 0 ? input.whatChanged : ["See the committed diff."];
  const impact = input.impact.length > 0 ? input.impact : [input.repository];
  return ensureIssueLinks(
    `# ${input.storyKeys.join(", ")} - ${input.repository}

${issueIdLines(input.storyKeys, input.links)}

## Branch

- \`${input.branch}\`

## Title

${input.title}

## Summary

${input.summary}

## What Changed

${changes.map((item) => `- ${item}`).join("\n")}

## Why

${input.why}

## Testing / Verification

${input.testing}

## Impact

${impact.map((item) => `- ${item}`).join("\n")}

- PR: ${input.prUrl ?? "pending"}
`,
    input.storyKeys,
    input.links
  );
}

export function pullRequestDescriptionRules(keys: string[], links: IssueLinks, providerLabel: string) {
  return `Every pull request description must be detailed and must include these lines, one per story, before the other sections:
${issueIdLines(keys, links)}
Use that exact browse URL. A one-line description is not acceptable.
The description submitted to ${providerLabel} is this markdown:
- Summary: the behavior change in a few sentences
- What Changed: each file with the function, route, or config key
- Why: the acceptance criterion, and what must stay unchanged
- Testing / Verification: the commands that were run and the result
- Impact: repositories, screens, and events affected
Also put that same markdown in pullRequestBodies, one entry per repository: { "repository": "<name>", "body": "<markdown>" }.`;
}
