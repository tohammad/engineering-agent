# Where things are

```text
src/
  main.tsx, styles.css
  app/            The shell: App (state and layout), routing helpers, Sidebar, ConnectScreen
  api/            The console API, one file per area (client, catalog, auth, runs, review, epics, usage, ...). Import from "../api".
  features/       One folder per thing a person does
    home/           The start box
    runs/
      form/           The full "start a run" form: RunForm, draft model, context and attachments
      workspace/      A running or finished task: RunWorkspace and its tabs (activity, tests, changes, plan), the sidebar, timeline
      RunsPanel.tsx   The task list
    review/         Review a pull request: form, report, posting comments, second opinion
    epics/          Epics and stories from a document
    usage/          Token use, limits and quota warnings (page, banner, notices)
    logs/           Investigate logs
    schedule/       Scheduled runs
    testdata/       The test data catalogue
    guide/          The Guide: commands and settings
    references/     Reference library and links picker
    security/       Security notices and the "confirm sending" dialog
    costs/          What a run can cost, shown where it starts
    voice/          Dictation, the assistant, read aloud (components and the pure logic the backend tests also run)
  shared/         ui/ (Icons, Markdown), lib.ts (helpers), hooks.ts
```

A feature folder holds its screens and the small pure modules only it uses. Anything two features need goes in `shared/`. Features do not import each other's internals; they go through `api/` or `shared/`, except `app/` which puts them together.
