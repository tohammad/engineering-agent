<div align="center">

# Engineering Agent

**From a Jira ticket to a tested, reviewed pull request, with AI agents and a person in charge at every step that matters.**

An open-source AI engineering orchestration platform. It drives a coding agent (Claude or Cursor) through the whole delivery loop: grooming, impact analysis, implementation, testing, an independent AI review, the pull request, deployment and closing the ticket. Optionally, it publishes a fingerprint of each delivery record to a public ledger, so a client or auditor can check that the record hasn't been changed.

![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)
![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A520-339933?logo=node.js&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![Tailwind CSS](https://img.shields.io/badge/Tailwind-4-06B6D4?logo=tailwindcss&logoColor=white)
[![Solidity](https://img.shields.io/badge/Solidity-0.8.28-363636?logo=solidity&logoColor=white)](contracts/)
[![Hedera](https://img.shields.io/badge/Hedera-optional-222222?logo=hedera&logoColor=white)](#blockchain-proof-and-payment-optional)
![Tests](https://img.shields.io/badge/tests-956%20passing-brightgreen)
![License](https://img.shields.io/badge/license-MIT-blue)

![The Engineering Agent console](docs/screenshots/home.png)

</div>

---

## Why it exists

AI coding agents write code well. Getting that code to production safely is harder: someone has to read the ticket properly, work out what the change touches, run the right tests, review the diff, open the pull request, deploy, and keep the tracker up to date.

Engineering Agent takes on that delivery work. **Ordinary, tested TypeScript decides what happens next.** An agent is only called for one bounded piece of judgement or writing at a time, and code checks everything it claims:

- The **orchestrator runs the tests itself**. It doesn't take the agent's word that they passed.
- The **orchestrator opens the pull request itself**, after reading the diff for guardrail violations.
- **Pushes, merges and deploys can wait for a person.** A label can add an approval gate, never remove one.
- **Sensitive data is masked** before it reaches any model, once, around every engine.
- **Read-only stages really are read-only.** The planner, investigator and reviewer are given no editing tools at all.

## What a run looks like

```mermaid
flowchart LR
    A[Jira story<br/>or a brief] --> G[Groom<br/><sub>is it ready?</sub>]
    G --> P[Plan<br/><sub>impact analysis</sub>]
    P --> Gate1{{Approve<br/>plan}}
    Gate1 --> T[Test design]
    T --> B[Build<br/><sub>code + unit tests</sub>]
    B --> V[Verify<br/><sub>related suites,<br/>Playwright</sub>]
    V --> Gate2{{Approve<br/>PR}}
    Gate2 --> R[Pull request<br/>+ AI review]
    R --> Gate3{{Approve<br/>merge}}
    Gate3 --> D[Deploy +<br/>smoke tests]
    D --> C[Close out<br/>the ticket]

    classDef gate fill:#134e4a,stroke:#2dd4bf,color:#ecfeff
    class Gate1,Gate2,Gate3 gate
```

Every stage writes its output to the ticket and to a document you can read, so the Jira story becomes a live record of what the agent did and why. A run can be paused, chatted with, rewound to planning, or approved from the console, the command line, Microsoft Teams or WhatsApp.

## Highlights

| | |
|---|---|
| 🧭 **21 specialised agents and services** | Story writer, investigator, planner, test designer, coder, developer tester, integration tester, reviewer, deploy verifier and more. Each has its own tools, its own access level and its own guardrails. |
| 🧪 **Only the tests that matter** | Maps a diff to the suites it can affect, starts the services it needs, runs them, and feeds failures back to the agent for a bounded number of fix attempts. |
| 🔍 **Independent PR review** | Reviews any pull request on Bitbucket, GitHub, GitLab or CodeCommit and rates it. A second opinion can come from a different engine. You choose which findings to post as comments. |
| 🐛 **Bug investigation** | Finds a root cause from the code and the Datadog or CloudWatch logs, without changing anything, and says how confident it is. It can then fix the bug with a regression test. Start from a ticket, or from any error in a log search, and choose the branch to cut from and the one to target. |
| 📚 **Epics to stacked PRs** | Turns a requirements document into epics and stories, then builds an epic as a linear stack of pull requests. |
| 🧩 **As much or as little as you want** | Build a few stories in sequence, each on the one before, with no epic needed. Take the full workflow, or only the code, its unit tests and a pull request, with nothing written to the tracker. |
| ⏱️ **Runs on its own** | Picks up stories from a Jira status or label, follows a schedule with quiet hours, and runs several stories at once through a bounded work queue. |
| 🛡️ **Policy per application** | Ticket formats, review strictness, masking rules, security checks and UI-audit rules live in each application's config, not in the code. |
| 🧾 **Verifiable delivery receipts (optional)** | Publishes a fingerprint of each finished run's record to Hedera, so a client or auditor can check that the record was not changed since. Off by default. [More](#blockchain-proof-and-payment-optional) |
| 🪙 **Bug bounty escrow (optional)** | A separate smart contract for Hedera that holds a reward for fixing an issue until the maintainer releases it or the deadline returns it. The agent does not need it. |
| 💰 **Cost awareness** | Run profiles (fast, controlled, full QA) trade tokens for care. Token use, limits and quota warnings show in the console. |
| 🔐 **Team-ready** | SAML (Microsoft) and Google sign-in, an admin role, per-user credentials, owner isolation and an audit trail. |
| 🗣️ **Voice and chat** | Talk to the console, or drive runs from Teams and WhatsApp with signed, allowlisted messaging. |
| 🌍 **Seven languages** | The console ships in English, Spanish, French, German, Arabic, Hindi and Urdu, with RTL support. |

## Blockchain: proof and payment (optional)

When agents write more of the code, two questions come up between people who don't know each other: *is this really how it was delivered?* and *will I be paid for the fix?* Two separate, optional parts answer them on [Hedera](https://hedera.com), a public ledger. Nothing else in the product needs either one.

```mermaid
flowchart LR
    Run[Finished run] --> Rec[Receipt<br/><sub>approvals, tests,<br/>review, commits</sub>]
    Rec -->|fingerprint only| Topic[(Hedera topic)]
    Topic --> Check[Client or auditor<br/>verifies the receipt]
    Rec -.->|file, shared privately| Check

    Funder[Funder] -->|locks a reward| Escrow[(BountyEscrow<br/><sub>Solidity</sub>)]
    Escrow -->|maintainer releases| Dev[Contributor]
    Escrow -->|declined or past the deadline| Funder
```

| | Delivery receipts | Bug bounty escrow |
|---|---|---|
| **What it does** | Publishes a SHA-256 fingerprint of a finished run's record: who approved what, which tests ran, the review result and the commits | Holds a reward for fixing an issue until the maintainer releases it, or returns it to the funder |
| **Who it is for** | A vendor and its client, a company and its auditor | A company, a contributor and an open source maintainer |
| **Built with** | Hedera Consensus Service | A Solidity contract of about 100 lines, with no owner, fee, pause or upgrade |
| **What stays private** | Everything. No story, name, code or link is published | Nothing. Issue links, addresses and amounts are public |
| **What it does not prove** | That the record was true when it was made, or that the code is good | That the maintainer is fair |
| **Status** | Off by default. Tried on testnet | Separate package. Tried on testnet. **Not audited** |

The console has a **Blockchain receipts** page that lists the receipts of your runs, links each to its message on the ledger, and verifies any receipt file you are given.

![Verifying a delivery receipt in the console](docs/screenshots/receipts.png)

The two also work together: a maintainer can ask for a receipt with a pull request and verify it before releasing the reward. The coding agent has no part in either: the ledger key is hidden from it, and it never calls the contract.

Read more: [delivery receipts](backend/docs/delivery-receipts.md) · [bug bounty escrow](contracts/README.md)

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/how-it-works.png" alt="How it works: the catalogue of agents"/><br/><sub><b>How it works</b>: every agent, what it may touch, and its guardrails. Generated from the code, so it stays true.</sub></td>
    <td width="50%"><img src="docs/screenshots/pr-review.png" alt="Reviewing a pull request"/><br/><sub><b>PR review</b>: paste any pull request link and get a summary, the impact, the issues and a rating.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/guide.png" alt="The built-in guide"/><br/><sub><b>Guide</b>: every screen, CLI command, setting and Jira label, documented in the product.</sub></td>
    <td width="50%"><img src="docs/screenshots/home.png" alt="The home screen"/><br/><sub><b>Home</b>: start a story, investigate or resolve a bug, review a PR, schedule work or search the logs.</sub></td>
  </tr>
</table>

## Architecture

```mermaid
flowchart TB
    subgraph Interfaces
      UI[React console]:::i
      CLI[CLI]:::i
      API[HTTP API]:::i
      Chat[Teams / WhatsApp]:::i
    end
    subgraph Features
      F[Epics · PR review · UI audit · roadmap · data guide · ad hoc changes]
    end
    subgraph Pipeline
      S[Intake → stages → grooming → testing → delivery → evidence]
    end
    subgraph Connectors
      E[Claude Agent SDK · Cursor SDK]
      T[Jira]
      SCM[Bitbucket · GitHub · GitLab · CodeCommit]
      O[Jenkins · CloudWatch · Datadog]
      L[Hedera receipts, optional]
    end
    subgraph Platform
      PL[Config · policy · masking · work queue · worktrees · history · usage · auth]
    end
    Interfaces --> Features --> Pipeline --> Connectors --> Platform

    classDef i fill:#0f766e,stroke:#2dd4bf,color:#fff
```

- **Layers only depend downwards.** A test fails the build if an import crosses a layer the wrong way.
- **No product-specific code.** Each product is a folder of YAML and Markdown: tracker keys, source-control host, repositories, conventions, prompts, templates and skills. If something names a product, repository, person or colour, it belongs in config, not in this repo.
- **Small footprint.** The HTTP server is Node's own, state is plain files by default (optionally MongoDB or Postgres for history), and the stages are plain TypeScript. The backend has five runtime dependencies, and there's no web framework or LLM orchestration framework.
- **Isolation.** Every run can work in its own git worktree with its own ports and test database, so several stories run side by side safely.

| | Supported |
|---|---|
| Issue tracker | Jira Cloud |
| Source control | Bitbucket Cloud, GitHub (and Enterprise Server), GitLab (and self-managed), AWS CodeCommit |
| Agent engine | Claude Agent SDK, Cursor (local SDK or Cloud Agent) |
| Tests | Playwright, and any command-line suite, against services the orchestrator starts |
| CI / logs | Jenkins, AWS CloudWatch Logs Insights, Datadog |
| Public ledger (optional) | Hedera Consensus Service for receipts; any EVM network for the escrow contract, written for Hedera |
| Sign-in | SAML 2.0 (Microsoft Entra), Google, trigger tokens for scripts |

## Quick start

**Requirements:** Node.js 20+, git, a Jira Cloud site, a token for your source-control host, and either an Anthropic API key / Claude subscription or a Cursor API key.

```bash
git clone https://github.com/tohammad/engineering-agent.git
cd engineering-agent/backend
npm install
cp .env.example .env                      # tracker, source-control and agent keys

# Keep your installation's settings outside the product so updates never touch them
cp -r starter-config ../../my-agent-config
echo "AGENT_CONFIG_DIR=../../my-agent-config" >> .env
#   then edit applications/demo (or replace it with a starter from starter-config/examples/applications):
#   set its id, Jira project keys and repositories in application.yaml
```

Without `AGENT_CONFIG_DIR` the agent reads `starter-config` itself, which holds one sample application, `demo`, with services, commands, log search and a test kit, so every console page has something to show.

Run a story from the terminal:

```bash
npm run agent -- PROJ-123 --plan-only     # show the stages, change nothing
npm run agent -- PROJ-123                 # full run, stopping at each approval gate
npm run agent -- PROJ-123 --approve       # continue past the next gate
npm run agent -- --write-story --app=my-app --requirement="Customers can export invoices"
```

Or start the console:

```bash
cd ../ui && npm install && npm run build
cd ../backend && npm run agent:listen     # http://127.0.0.1:8787
```

Run the tests:

```bash
cd backend && npm test && npm run typecheck
```

The orchestrator expects to sit inside a workspace folder next to the repositories it works on:

```text
workspace/
  engineering-agent/      this repo
  <your repositories>/    the checkouts the agent changes
  stories/ impact_analysis/ pull_requests/ ...   generated documents
```

## Documentation

| | |
|---|---|
| [backend/README.md](backend/README.md) | Configuration, every CLI command and the HTTP API |
| [backend/docs/architecture.md](backend/docs/architecture.md) | Stages, gates, isolation, intake, review profiles, security, and how a run flows |
| [backend/docs/agents.md](backend/docs/agents.md) | Every agent: what starts it, what it reads, what it may change, its guardrails |
| [backend/docs/writing-stories.md](backend/docs/writing-stories.md) | Writing stories the agent can implement well |
| [backend/docs/delivery-receipts.md](backend/docs/delivery-receipts.md) | Delivery receipts: business value, use cases, architecture, setup and limits |
| [contracts/README.md](contracts/README.md) | The optional bug bounty escrow: why, how it works, who has to trust whom |
| [ui/README.md](ui/README.md) | The console |

## By the numbers

| | |
|---|---|
| Backend (TypeScript) | ~49k lines |
| Console (React) | ~23k lines |
| Tests | 956 tests in 113 files, on Node's built-in test runner |
| Smart contract tests | 12 Foundry tests, including 1,000 random cases and 8,192 random calls, plus the command line on a local chain |
| Runtime dependencies (backend) | 5 |

## Author

Built by **Hammad Mustafa** ([@tohammad](https://github.com/tohammad)): the design, the orchestrator, the console and the tests.

If you're using it, have questions, or want to talk about AI-assisted delivery, open an issue or get in touch.

## License

[MIT](LICENSE)
