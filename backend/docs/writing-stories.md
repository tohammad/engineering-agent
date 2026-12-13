# Writing a story the agent can build

The agent checks every story before it builds it (see "Grooming" in `architecture.md`). A story that passes is built without questions; one that does not is sent back with numbered questions and a suggested rewrite. Following this page means it passes the first time.

To get feedback before you are ready to build, move the story to the **Grooming** status. You get the same check and nothing is built. To have the agent write the story in this format for you, put the label `refine-story` on it.

## Which trigger to use

Three things start the agent from Jira, and they do different jobs. They are not alternatives for the same job.

| You want to | Do this in Jira | What the agent does |
|---|---|---|
| Have a story **rewritten** into the team's format | Put the label `refine-story` on it | Rewrites the title and description, marks unknowns `TO CONFIRM`, scores it, fills the fields, takes the label off. Needs no status change. |
| **Check** a story without changing it | Move it to the **Grooming** status | Scores it and posts feedback. Rewrites nothing and builds nothing. |
| **Build** a story | Move it to **AI Implementation** | Checks it first (the grooming check). A story that fails goes to Needs Info with questions; one that passes is built. |
| Make **stories from an epic** | Put the label `create-stories` on the epic, or comment `create stories` | Reads the epic's description and attachments, creates the stories under it, comments what it made. |

Grooming and refine use the same checklist, so a refined story passes the grooming check. The usual order is: write the story, put `refine-story` on it, answer any `TO CONFIRM` questions, then move it to AI Implementation. Grooming is a status, refine is a label, and only refine changes the story.

## Structure

Use the headings of `templates/jira-story.md` (an application can have its own copy):

```
## User story
As a <role>, I want <capability>, so that <outcome>.

## Context
Why this is needed and how it works today. Name the screens, APIs, or jobs a reader would recognize.

## Acceptance criteria
- <observable outcome>
- <edge or failure case>
- <permission, data, or compatibility rule>

## Technical notes
Repositories, modules, and contracts to follow. Only name code you have read.

## Out of scope
What this story does not change.
```

If your Jira project needs a target branch, fill the **Target branch** field, or write `Target branch: feature/name` on its own line.

## Acceptance criteria are what is checked

Each criterion:

- is **one observable outcome** a tester can see pass or fail,
- names the screen, field, or API and the exact text or value where it matters,
- has a **number** when speed or size matters: "the page loads in under 2 seconds", not "fast",
- does not use "etc.", "as needed", "appropriately", "user friendly", "seamless", or "TBD".

Cover the unhappy cases: empty data, an error, a user without permission.

## Before and after

Not ready:

> Export invoices to CSV. It should be fast and handle errors properly. Format TBD.
> Acceptance criteria: - The export works - It is user friendly

Ready:

> **User story** As a finance user, I want to export the invoice list as CSV, so that I can reconcile it in a spreadsheet.
> **Context** Invoices are listed on Billing > Invoices. There is no export today.
> **Acceptance criteria**
> - An "Export CSV" button on Billing > Invoices downloads one row per invoice in the current filter, with the columns number, date, customer, amount, status.
> - A filter that matches no invoices downloads a file with the header row only.
> - A user without the "billing:read" permission does not see the button.
> - An export of 10,000 invoices finishes in under 10 seconds.
> **Out of scope** PDF export.

## What happens to your story

| Status | Meaning |
|---|---|
| Grooming | The agent is checking it. You get a comment either way. |
| Needs Info | Not ready. The comment lists the questions, a rewrite to copy, and this guide. Answer them, then move it back. |
| AI Implementation | Ready, and you want it built now. |
| AI In Progress | Being built. One comment on the story updates itself with each stage. |
| AI Waiting | A person has to approve or decide something. |

## Bugs and tasks

The agent checks a bug or a task in the format of its own kind (the Jira issue type decides which).

**A bug** needs, under these headings:
- *Steps to reproduce*: a numbered list, one action per step, from a known place.
- *Expected behavior* and *Actual behavior*: the exact text, value, or status code.
- *Environment*: local, dev, sandbox, uat or prod, the version or build, the role, and the browser for a screen. Advice only; the other parts are required.
- *Acceptance criteria*: when it is fixed (the wrong behavior no longer happens, and a test covers it).

**A task** needs *What and why*, and a *Done when* list of things that can be checked.

The templates are `templates/jira-bug.md` and `jira-task.md` in the application's folder. A ticket that is not ready gets the same numbered questions, a guide for its kind, and, when the analysis is on, a suggested rewrite.
