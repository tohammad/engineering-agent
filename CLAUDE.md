# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

An orchestrator that takes a Jira story (or a requirement it drafts into a story) through impact analysis, implementation, developer testing, integration testing (Playwright and CLI suites) and pull requests, using a Cursor or Claude Agent SDK session for the engineering work. It contains **no product-specific content**: products, repositories, project keys, templates and design systems live in an external installation folder named by `AGENT_CONFIG_DIR` in `backend/.env`. Rule of thumb: if it names a product, repo, project key, database, colour or person, it does not belong in this repo.

Two packages, each with its own `package.json`: `backend/` (orchestrator, CLI, HTTP API; TypeScript run with `tsx`, Node >= 20, ESM) and `ui/` (React 19 + Vite + Tailwind 4 console served by the backend). `contracts/` is a third, optional package: the bug bounty escrow (Solidity, Foundry). Nothing in the other two uses it; see `contracts/README.md`.

## Commands

Backend (run everything from `backend/`):

```bash
npm install && cp .env.example .env
npm test                                  # tsx --test test/*.test.ts (node:test)
npx tsx --test test/layers.test.ts        # run a single test file
npm run typecheck                         # tsc --noEmit
npm run agent -- PROJ-123 --plan-only     # show stages, change nothing
npm run agent -- PROJ-123                 # full run; --approve / --approve-all to pass gates, --fresh to ignore saved state
npm run agent:listen                      # HTTP API + console on http://127.0.0.1:8787
npm run docs:agents                       # regenerate docs/agents.md from src/features/about/catalog.ts
```

Other CLIs are `npm run <name>` mapping to `src/interfaces/cli/<name>.ts` (account, usage, pr-review, groom, epic, services, isolation, test-db, publish-docs, jenkins, aws, notify, whatsapp, teams-app). Full CLI flags and HTTP API are in `backend/README.md`.

UI (from `ui/`): `npm run dev` (Vite, proxies `/api` to the backend; ports from `backend/.env` `PORT`/`UI_PORT`), `npm run build` (into `dist/`, served by the backend), `npm run typecheck`.

## Architecture

Backend `src/` is layered and **imports must only go downwards**: `interfaces` → `features` → `pipeline` → `connectors` → `platform`. `test/layers.test.ts` enforces this; the only allowed exceptions are `platform/config/{index,application}.ts`, `platform/policy/{index,tickets}.ts` and `platform/security/enforce.ts`. See `backend/src/README.md` for the folder map.

- `pipeline/core/` holds the orchestrator (run loop, state, prompt assembly); `pipeline/stages/` has one module per role. The orchestrator owns tracker subtasks, approval gates and PR creation; the agent owns repo edits, test commands, commits and push, and ends each reply with a JSON completion report the orchestrator parses.
- Every outside system is behind an interface: `IssueTracker` (`connectors/trackers/types.ts`, Jira), `ScmProvider` (`connectors/scm/types.ts`: Bitbucket, GitHub, GitLab, CodeCommit), `AgentRunners` (`connectors/engines/index.ts`: Cursor local/cloud, Claude), `RunHistoryStore` (`platform/history/types.ts`: files, Postgres, MongoDB). `backend/README.md` "Extending" lists the registration points for a new implementation.
- Config loading is in `platform/config/`: `agent.yaml`, `accounts.yaml`, `workflow.yaml`, and `applications/<id>/` (`application.yaml` plus optional part files `testing.yaml`/`delivery.yaml`, which must not repeat a section). YAML values support `${NAME}` / `${NAME:-fallback}`. The application for a run is chosen by matching the story's project key against each application's `projects`, then `routing_keywords`.
- `backend/defaults/` holds the product-wide `prompts/agent.md` and fallback `templates/`; an application's `templates/` overrides them. `backend/starter-config/` is a generic installation and `starter-config/examples/` has per-host/tool starters.
- Each stage's prompt = `defaults/prompts/agent.md` + the application's `instructions.md` (as APPLICATION RULES) + stories, repos, SCM rules and stage templates. All text sent to an engine is passed through the privacy masker (`platform/privacy`, `platform/security`) first.
- Run state lives in `backend/.agent-runs/` (`<key>.events.jsonl` is the run timeline the console polls). Generated documents go to folders under `workspace.root` (default `../..`, i.e. the parent folder holding the product checkouts).
- Concurrency is capped by `work.max_concurrent`; extra work queues.

The UI has no config of its own: everything comes from `GET /api/config`. In `ui/src/`, features must not import each other's internals; share via `api/` or `shared/` (only `app/` composes features). See `ui/src/README.md`.

## Testing notes

Tests use `test/helpers.ts`: `testConfig()` loads the fixture installation in `test/fixtures/config` with the shipped workflow, and `workspaceConfig()` puts the workspace and run state in a temp dir. Don't point tests at a real `AGENT_CONFIG_DIR`.

`docs/agents.md` is generated; edit `src/features/about/catalog.ts` and run `npm run docs:agents` (a test fails if they differ).
