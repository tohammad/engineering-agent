/** One screen in the guide. The id is what a screen's own link asks the guide to open. */
export interface ScreenGuide {
  id: string;
  title: string;
  benefit: string;
  usage: string[];
}

export const screenGuides: ScreenGuide[] = [
  {
    id: "home",
    title: "New task",
    benefit: "One box starts the work. The chip under it says what the box will do, so you do not have to open a different page for each kind of task.",
    usage: [
      "Start story takes story keys and starts them with the settings of the full form.",
      "Investigate bug reads the bug, the code, and recent error lines, and writes a root cause. It changes no code.",
      "Resolve bug does that, then fixes the cause and opens a pull request. You can name its branch, and choose the branch it is cut from and the one its pull request goes into.",
      "Review a PR takes a pull request URL, or repository#123, and opens the review screen with it filled in.",
      "Schedule takes story keys and a time, and opens the schedule screen.",
      "Investigate logs takes a question, such as errors in uat in the last hour, and opens the log search with that text.",
      "Enter sends. More options opens the full form when you need a setting the box does not show.",
      "Several tasks can run at once. The ones that need you are listed above the box.",
    ],
  },
  {
    id: "form",
    title: "Full form",
    benefit: "Every setting for a run is here: which stories, which context, which account, and what happens after the code is written. Use it when the box on New task is not enough.",
    usage: [
      "Open it from More options on New task.",
      "The repositories of the application you are aiming at are listed under the form, with how its tests and pull requests behave.",
      "A run that would send a secret, or that can cost money, warns you before it starts.",
    ],
  },
  {
    id: "epics",
    title: "Epics from a document",
    benefit: "A requirement document becomes a set of stories under one epic, which you can read before anything is created in the tracker.",
    usage: [
      "Choose the application, attach the document or paste the text, and add any guidance.",
      "The draft stays here until you have read it and create the stories.",
      "An existing epic can be opened so you can see the stories under it.",
      "You can also do this from Jira without opening this screen: attach the requirement to the epic (or write it in the description) and put the label create-stories on it, or comment create stories. The agent creates the stories under the epic and comments what it made.",
    ],
  },
  {
    id: "review",
    title: "Review PRs",
    benefit: "A pull request is read against the kind of change it is, and you get a verdict you can act on. Nothing is posted on the pull request unless you ask for that.",
    usage: [
      "Paste the pull request URL, or repository#123.",
      "Leave the kind of change empty to let the application decide it from the files, or pick one.",
      "A second reader can be asked. Posting comments stays off until you turn it on.",
      "Finished reviews stay in the list on this screen.",
    ],
  },
  {
    id: "uiaudit",
    title: "UI design audit",
    benefit: "Pick a part of the interface and the agent finds what departs from the design system and fixes it on a branch of its own, with proof that it changed only how things look.",
    usage: [
      "Choose the branch to start from, then what to audit: a named part or any paths under the interface folder. Fix and report makes the changes; Report only changes nothing.",
      "A script finds the departures (raw colors, spacing and type off the scales, wrong fonts, disabled states dimmed with opacity, removed focus rings) and fixes the ones that change nothing on screen. The agent fixes the rest.",
      "Three guardrails are checked on the diff, not trusted: no library changes, no functional changes, no breaking changes. A file that breaks one is put back automatically, and the report says which and why.",
      "The report shows findings before and after, each guardrail with what it proves, the files changed and the diff, build and other checks against the starting point, and before and after pictures when they are set up.",
      "After fixing, the agent runs the build, the unit tests around the change and the browser (Playwright) tests locally. Anything that passed before and fails now goes back to the agent, and the tests run again, until they pass or the limit is reached. Every commit starts with the Jira key you give (required for a fix audit).",
      "Approve and push commits the audit and pushes its own new branch, never the one it started from, and opens one pull request into it. To undo, close the pull request and delete the branch.",
      "From Jira: a task with the label ui-audit and lines Base branch: and Scope: in the description. Comment approve on the report to push.",
    ],
  },
  {
    id: "policies",
    title: "Policies",
    benefit: "Shows what an application's policies say, in plain words: how tickets must be written, how epics are made, what is masked, what the data guide may read, how delivery, testing and reviews work, and which labels change a run.",
    usage: [
      "Pick an application, then read the sections, or search for a word such as masking, deploy or Bug. Each section says which file sets it, so you know what to change.",
      "It is read from the configuration the agent is running with, so it is what the agent really follows. A secret is never shown: credentials stay in the environment, and people appear by name, never by account id.",
      "Save as PDF / Print opens the browser's print dialog laid out as a clean document (choose Save as PDF as the destination). Markdown and JSON download the same content as files.",
      "To change a policy, edit the file named under the section's heading and restart the agent; this screen only reads.",
    ],
  },
  {
    id: "labels",
    title: "Labels",
    benefit: "Lists every Jira label the agent reacts to, what each does, which issue types it goes on, and who puts it on, so you can use them in Jira without looking in the configuration.",
    usage: [
      "Click a label to copy it, then paste it into the Labels field of the Jira issue. Search by label or by what you want to do, and filter by group.",
      "Ask the agent: start something (refine a story, create stories from an epic, audit the interface). Change a run: add flags such as stricter review or no deploy. Deploy: where a story goes and whether a person approves first. Put on by the agent: you do not add these.",
      "The Jira filter button copies a search that finds the issues carrying a label. A label marked Off has no effect because the feature behind it is switched off in agent.yaml.",
      "Comment phrases are words that start a comment, such as ask data, which the agent also listens for. Save as PDF / Print, Markdown and JSON export the list.",
    ],
  },
  {
    id: "about",
    title: "How it works",
    benefit: "Explains what the engineering agent is made of: each agent and service, what it is for and what it may touch, the AI engines and outside systems it uses, and every third-party library.",
    usage: [
      "Agents lists each stage of a story's run and each assistant (readiness check, refine, epic planner, PR review, data guide, ad hoc, UI audit, roadmap). Open one for what it reads, what it produces, its guardrails and the code that implements it.",
      "The badges tell AI session (an agent does the work), Code + AI (code does the checks and an agent does the judgement) or Code only. Cannot edit code means the agent is given no editing tools.",
      "A story's run shows the stages in order, which cannot change code, and where a person can be asked (the gates).",
      "Engines & systems covers the AI engines (Claude Agent SDK, Cursor), the masking layer, and Jira, source control, Jenkins, logs, chat, single sign-on and the stores.",
      "Libraries lists every package from the package.json files. Ones marked on demand are not installed with the agent; they are loaded only when the feature that needs them is turned on.",
      "This screen is built from the code (and docs/agents.md from the same catalogue), so it is checked by tests and does not go out of date unnoticed.",
    ],
  },
  {
    id: "roadmap",
    title: "Roadmap",
    benefit: "Shows an epic as a plan you can read at a glance: how far along it is, what each story is waiting for, a timeline with today marked, and when it should finish.",
    usage: [
      "Choose an epic. The big ring is the overall progress: a finished story counts fully, one in progress counts by how many of its steps are done.",
      "Stories are grouped in waves. Wave 1 can start now; a later wave waits for the stories that block it (the Blocks links in Jira). The longest chain is marked, because a delay there moves the finish.",
      "The timeline shows what really happened (solid) and what is planned (light). Planned dates are an estimate from the stories already finished and how many the agent works on at once. They are not promises.",
      "A red or amber story needs a person: it is waiting for an answer, or has been in progress much longer than usual. Needs attention lists them with the reason.",
      "Post to Jira puts the same roadmap on the epic as one comment that edits itself. Put the label roadmap on an epic and the agent keeps that comment up to date on its own, only when something changed.",
    ],
  },
  {
    id: "design",
    title: "Design system",
    benefit: "Shows the design system the interface is built and audited against: its tokens, components, specimens, screen specs and the exact recipes for fixing one component everywhere.",
    usage: [
      "Overview is the design system's own guide. Tokens shows every color, type style, spacing step, radius and shadow.",
      "Components and Specimens show its pages live; Screen specs show the handoff pages for each screen. They load React from a CDN, so they need an internet connection.",
      "Fix recipes are the exact instructions for fixing one component everywhere, such as the disabled button. The UI audit gives them to the agent whenever it touches that component.",
      "Use Audit the UI against it to check part of the interface against this system.",
    ],
  },
  {
    id: "privacy",
    title: "Data protection",
    benefit: "Shows, with proof, that personal and secret data is masked before anything reaches the AI, so people who are concerned about security can see it working instead of taking it on trust.",
    usage: [
      "Everything the AI is sent is checked first: stories, bugs, logs, pull requests, documents, attached files and data questions. Emails, phone numbers, bank accounts, cards, ids, names in fields, addresses and secrets are replaced by stand-ins such as [EMAIL#a3f9].",
      "Run the live check to push made-up personal data through the real masker and see what the AI would receive. One case is a known limit, shown on purpose.",
      "Recent work lists, per task, how many items were masked by kind and what could not be checked. Only counts are kept, never the values.",
      "When a run ends, the same facts are posted as a comment on its story in Jira.",
      "Limits: it matches shapes and field names, so a name inside a sentence is not caught, and pictures or scans cannot be read. Both are stated on the page.",
    ],
  },
  {
    id: "data",
    title: "Ask about data",
    benefit: "A manager who builds reports can ask what a field or collection of the database means, where its data is written and read, and which screen or report uses it, in plain words. Answers cite the code, and every number comes from a read-only query you can see.",
    usage: [
      "Ask in your own words, or pick an example. A follow-up remembers the conversation above it.",
      "Answers come from the code and the team's dictionary. If the database is connected (read-only), it can also count records, list the values of a category, or give grouped totals. Personal fields are never used, and no names, emails or ids come back.",
      "Show what was asked of the database under an answer to see each query and its result.",
      "Add to the dictionary keeps a sentence about what a field means, so every later answer starts from it.",
      "In Jira, comment ask data: and your question on any issue. The answer is posted as a reply, and a later ask data comment on the same issue is a follow-up.",
    ],
  },
  {
    id: "adhoc",
    title: "Ad hoc change",
    benefit: "A small request that has no story, such as \"add the Order Summary tab back in Sandbox\", is made on the branch you pick and pushed to it once you have read the change.",
    usage: [
      "Choose the repository and the branch, and write what to change. Only branches listed under adhoc.push_branches in the application's delivery.yaml can be chosen.",
      "The agent works in its own copy of that branch and runs what covers the change. Nothing reaches the branch yet.",
      "Read the diff. Approve and push commits it to the branch as a normal commit (never forced). Discard throws it away.",
      "If the branch got new commits while you read, nothing is pushed and you ask again, so no one's work is overwritten.",
      "From Jira: create a Task, write the request, add \"Repository: <name>\" and \"Target branch: <branch>\" lines to the description, and put the label adhoc-change on it. The agent comments what changed; comment approve to push (and deploy, when the application sets a deploy environment for ad hoc changes) or discard to drop it.",
    ],
  },
  {
    id: "refine",
    title: "Refine story",
    benefit: "Rewrite a story in the team's format before it is built, so the agent can work from it without guessing. Nothing is lost: the original stays in a comment.",
    usage: [
      "Search for the story by key, number or words of its title, then refine it.",
      "Read the rewrite beside the original, and edit the title or description if you want.",
      "Anything the story did not say is marked TO CONFIRM. Answer those in the story.",
      "Apply it to replace the title and description. You can also put the label refine-story on a story in Jira to do this without opening this screen.",
      "Refine rewrites the story. The Grooming status in Jira only checks it and changes nothing. Both use the same checklist, so a refined story passes the check before it is built.",
    ],
  },
  {
    id: "qa",
    title: "Run tests",
    benefit: "Run the browser tests for one story, or all of them, against a local or a deployed environment, signed in as the test accounts you keep here.",
    usage: [
      "Pick the application and the environment.",
      "Search for a story, or run the whole suite. Cases you skip are left out of that run.",
      "Accounts are saved encrypted. The password is not shown again.",
      "A run can post its result to the tracker when you turn that on.",
    ],
  },
  {
    id: "schedule",
    title: "Schedule",
    benefit: "The same work you can start now can start later: a story, a bug investigation, a fix, or a pull request review. This machine has to stay on for it to start.",
    usage: [
      "Choose what to schedule, then the story keys, bug keys, or pull request links.",
      "Several stories are built one after another, in the order you type them. No epic is needed. Each starts from the branch of the one before unless you untick that.",
      "Choose how far to take each story. Pull request only writes the code, its unit tests and the pull request, and nothing in the tracker.",
      "Pick a time, one of the shortcuts, or Now.",
      "A story that fails or waits for approval holds the rest back. Finish its run, or Skip it.",
      "Waiting items are listed and can be cancelled. Started, failed, and cancelled ones stay as history.",
    ],
  },
  {
    id: "logs",
    title: "Investigate logs",
    benefit: "A log product returns matching lines. This screen is for finding the bug: one failure, how often it happened, which services it hit, and when. A hundred lines of the same error become one group you can read, filter, and copy.",
    usage: [
      "Choose the application and the environment (dev, uat, or prod), and how far back to look: 15 minutes, 1 hour, 6 hours, or 24 hours.",
      "Services: leave All services on, or select several. A line is kept when it belongs to any of the ones you selected.",
      "Show narrows the kind of line: everything, errors, warnings, memory failures, or gateway timeouts.",
      "Error codes take any of the codes you add, such as 504, ECONNRESET, or NullPointerException. Press Enter or comma to add one. 504 does not match a longer token such as 50421. Up to 8 codes are sent.",
      "Find in logs takes a word or phrase, such as a request id. It also takes a CloudWatch Logs Insights query. Paste one that starts with SOURCE, including START and END, and it runs as written: its log group and its time are used, and Show, services, and codes are not added on top.",
      "Log groups for the environment start included. Turn one off to leave it out of the search.",
      "Search logs asks CloudWatch or Datadog. The keys stay in backend/.env. If you change logs.yaml, restart the listener before searching again.",
      "The summary counts the lines in view, the distinct failures, the services, and how much of the view is errors.",
      "When it happened is a bar for each slice of the window. Click a bar to keep only that slice. Click it again, or Clear filters, to see the whole result.",
      "Where it shows up counts the lines per service. Click a service to select it for the next search. Search again to ask the log provider.",
      "Codes in this result are the codes found in the loaded lines. Clicking one filters those lines. To ask the provider, add the code under Error codes and search again.",
      "Grouped puts the same failure together. Ids, times, and counts are ignored, so the same error with a different order number or request id is one group. A status such as 504 stays, so 504 and 500 stay apart. A JSON line is titled from its error and its message, not from the container wrapper.",
      "Each group shows the count, the level, the codes, the services, and when it was first and last seen. Copy writes a short note: the title, the count, the window, the services, the codes, and a sample. Open the group to read the lines. A long group shows eight lines, then the rest.",
      "Investigate, Debug and Fix are on every group, and on a line you open under Lines. Investigate reads the code and writes the root cause. Debug also reproduces the failure on this machine. Fix finds the cause, fixes it with a regression test and opens a pull request. Each opens as a task, where Chat lets you question the finding. When the cause is found, Fix it on the task continues from it.",
      "A fix lets you name its branch, choose the branch it is cut from, and choose the branch its pull request goes into. Left empty, it is cut from and goes into each repository's own base. A repository without the branch you chose uses its default.",
      "Before one starts you can add what you know, and create the bug in the tracker. The log lines are masked before they are saved or sent.",
      "Lines lists every loaded line in time order. A service chip on a line selects that service for the next search.",
      "Filter the loaded lines narrows the result you already have. It does not search again.",
      "Changing the services, the codes, or the window leaves the previous lines on screen and says they are from the last search, until you search again.",
    ],
  },
  {
    id: "tasks",
    title: "Tasks",
    benefit: "Every run you started is here, with the ones that need a decision separated from the ones still going. Open a task to read its log and to approve, pause, or resume it.",
    usage: [
      "The list shows what is running, what is waiting for you, and what has finished.",
      "Open a task for its log and its gates. A gate waits until you approve it.",
      "Pause holds a running task. Resume continues a paused or failed one.",
      "The Live queue at the top shows everything the agent is doing for you in one list: stories, bugs, PR reviews, refines, story plans and ad hoc changes. A dot says how each is going: green on track or done, amber needs you or is taking longer than usual, red failed or probably stuck, grey waiting its turn.",
      "A bar shows progress and, when there is a basis, about how long is left. A run's percent is the stages it has finished; for other work it is an estimate from how long similar work took, marked with a ~.",
      "The picture above the list shows the same thing as people in a line at a counter. Waiting tasks stand in the line, the one at the front goes to the next free desk, and at the desk it walks along a road through its stages to the flag. A tag under each figure says what it is (story, bug, PR, refine, plan, ad hoc). A task that needs you, or one that finished, is not in the picture: find it in the list below, where it is marked amber or green. A failed one appears under the picture as Stuck or failed. Click any figure to open it.",
      "Only a few agent sessions run at once (work.max_concurrent in agent.yaml, 3 by default). The rest show Queued #1, #2 and start by themselves when one finishes, so several tasks never slow the machine. Remove takes a waiting one out of the line. Work you scheduled is listed as Scheduled for its time, and shown in the picture under Scheduled for later with its time; it joins the queue when it is due.",
      "The Documents tab of a task lists what the agent wrote for that story (impact analysis, root cause report, sub-tasks, test plan, pull request text) and shows each one to read here.",
    ],
  },
  {
    id: "usage",
    title: "Usage",
    benefit: "See what each account has used against the limit set for it, before a run is refused for quota.",
    usage: [
      "Warnings appear when an account crosses the warn or critical mark.",
      "The month is split by phase, model, and story, so you can see where it went.",
      "The page refreshes on its own. Refresh loads it again now.",
    ],
  },
  {
    id: "scenarios",
    title: "Test data",
    benefit: "One catalogue of the test data the application can use: what already exists, what is wanted, and what an agent proposed and is waiting for someone to accept.",
    usage: [
      "Choose the application. Filter by status or search the names.",
      "Add an item, or edit one. A proposed item waits for QA.",
      "Retired items stay in the list so you can see what was withdrawn.",
    ],
  },
  {
    id: "timesheet",
    title: "Timesheet",
    benefit: "A month's timesheet from the tickets you closed and the time you logged, in the same layout as the October sheet.",
    usage: [
      "Click a day to mark it as a public holiday, click again for leave, and click a third time to clear it.",
      "Generate starts the sheet in the background. It appears in All tasks, and this page stays free.",
      "A sub-task or bug assigned to you is written on the day it was closed. A time log puts that ticket on the day the time was logged.",
      "A public holiday is written as public holiday, and a leave day as Leave. Neither gets the standing weekday line, and the leave count is the days you marked.",
      "Sub-tasks and bugs with no time log are listed when the sheet is ready. Log the time in Jira and generate again before you download.",
    ],
  },
  {
    id: "settings",
    title: "Settings",
    benefit: "Choose which events ping you, and see what this installation already has set up. Language and appearance live with these settings.",
    usage: [
      "Turn alerts on for approval, failure, completion, a finished review, or a quota warning.",
      "The setup list is read-only. It shows what is ready, what still needs setup, and what is off.",
      "Preferences, from this page, set the language and the appearance.",
    ],
  },
];

/** The link a screen shows, opening its own section of the guide. */
export function ScreenHelp({ onOpen, className = "mb-4" }: { onOpen: () => void; className?: string }) {
  return (
    <p className={className}>
      <button type="button" className="text-xs font-medium text-brand-700 underline-offset-2 hover:underline dark:text-brand-300" onClick={onOpen}>
        Why this screen, and how to use it
      </button>
    </p>
  );
}
