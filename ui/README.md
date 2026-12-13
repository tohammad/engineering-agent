# Console

A React console for the engineering agent. It starts runs, shows the equivalent `npm run agent` command, and follows each run's stages, subtasks, pull requests, and output.

The run detail shows each integration suite's result and where its report was written.

It has no configuration of its own. The product name, tracker, issue key format, applications, accounts, and workflow modes all come from the backend's `GET /api/config`, so the same build works for any installation.

## Run it

Production: build once, and the backend serves `dist/` from `server.ui_dist` in `agent.yaml` (see `backend/starter-config/agent.yaml`).

```bash
npm install
npm run build
cd ../backend && npm run agent:listen     # http://127.0.0.1:8787
```

Development: Vite forwards `/api` to the backend, which must be running. Both ports come from `backend/.env`: `PORT` for the listener and `UI_PORT` for this dev server (5173 when unset).

```bash
npm run dev
```

| Script | Does |
|--------|------|
| `npm run dev` | Vite dev server with hot reload |
| `npm run build` | Production build into `dist/` |
| `npm run preview` | Serves the production build |
| `npm run typecheck` | TypeScript check |

## Access

When `server.token` is set on the backend, the console asks for it once and keeps it in the tab's session storage. Without a token it shows an "Open access" badge.

## Source

```text
src/   See src/README.md for the full map.
  app/        Shell: App, routing, Sidebar, ConnectScreen
  api/        The console API, one file per area
  features/   One folder per thing a person does (runs, review, epics, usage, voice, ...)
  shared/     Icons, Markdown, helpers, hooks
```

Issue keys are checked against `tracker.keyPattern` from the catalog. The application for a run is the one whose `projects` contain the first story's key prefix, which is how the backend resolves it, so the repositories and base branch shown follow the keys you type.
