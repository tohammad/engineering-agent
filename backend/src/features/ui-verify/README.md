# ui-verify: test a live page, fix it, test again, open a pull request

You give a page (`/orders/123#details`), an environment (one the application's policy lists), what to fix (the apps and micro-frontends the policy lists) and an account. A run then:

1. Makes a copy of the code (a worktree per repository) on its own branch, from the branch you want the pull request to go into.
2. Starts each chosen interface from that copy (`targets[].serve` in `policy.yaml`), pointed at the environment (`{stage}` in the command). A micro-frontend that the app loads is served too and the deployed plugin address is answered from it (`rewrites`), so a plugin change shows inside the real app.
3. Signs in with your account in a headless browser (`checker.mjs`, using the Playwright of the repository named in `playwright`) and looks at the page at every viewport and theme: errors on the page, a page that scrolls sideways, text cut off or overlapping, contrast, failed requests, a blank page. It saves pictures, including readable pieces of a long page.
4. Gives the agent the story, the findings and the pictures. The agent fixes the code. Anything outside the chosen folders, in `deny`, or a package, lockfile, test or build file is put back by the engine, whatever the agent did.
5. Looks again. Repeats until no error is left, the rounds (`fix_rounds`) run out, or two rounds in a row fix nothing.
6. Runs the policy's `checks` (such as a build) before and after, writes `REPORT.md`, and, if asked, pushes the branch and opens a pull request into the chosen branch for each repository that changed. Otherwise it waits for approval in the console (Test and fix a live page) or `POST /api/ui-verify/<id>/approve`.

Choices at the start:
- **Environment:** each can be offered twice in the policy, "served locally" (the app is started from the code being changed against that environment's backend, so a fix can be seen) and "deployed" (what is already there; only looked at and reported, `served: false`).
- **Where to change the code:** a separate copy on a new branch (default), or the person's own checkout on the branch it is on. The checkout must start with no uncommitted changes, because the engine puts back anything outside the allowed folders. A development server already running on the usual port is used as it is.
- **What happens to the change (`delivery`):** wait for approval then open a pull request, open it on its own, commit and push the branch, commit only, or leave it uncommitted (and, in a checkout, put back with Discard). Anything that commits needs the task key.

Sign-in can have an email step (`login.next`) and a one-time code (`login.otp`). When the app asks for a code the run stops and the console asks for it ("The sign-in is asking for a one-time code"); or give the account's authenticator secret and the run makes the codes itself. The session is kept for the rest of the run, so later looks do not ask again, and is deleted when the run ends. A `local` environment starts the run's own copy of the app on a free port next to the one already running, so nothing clashes.

The console shows a run live: a progress bar with the current stage and a running clock, the steps with what each did, the page itself in a desktop and a phone frame (a picture saved every couple of seconds by `watcher.mjs` while the agent works), a feed of what the agent reads, edits and runs as it does it, and, when the run ends, a before and after you can drag between. The data comes from `GET /api/ui-verify/<id>` (steps, progress) and `/events?after=<n>` (the feed), polled every second or two.

The account is held in memory for the run. It reaches the browser check through its environment only, is removed from every logged line, and is never in a record, a file or a prompt.

Limits to know: each run opens one host app (an app that a person opens in the browser); the checks are mechanical, so the agent is also asked to look at the pictures for anything they cannot judge; a target without `serve` is tested where it is deployed and its fixes cannot be seen until deployed.
