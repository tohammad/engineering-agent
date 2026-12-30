# Delivery receipts

A delivery receipt is a record of how a story or bug fix was delivered: what was approved, by whom, what was tested and reviewed, and which commits came out of it. A fingerprint of that record is published to a public ledger, Hedera, so someone outside the company can check that the record has not been changed since.

It is optional and **off by default**. While it is off, no receipt is made, nothing is sent, and no Hedera account is needed.

- [Why it exists](#why-it-exists)
- [Who it is for, and who does not need it](#who-it-is-for-and-who-does-not-need-it)
- [Use cases](#use-cases)
- [How it works](#how-it-works)
- [What it proves, and what it does not](#what-it-proves-and-what-it-does-not)
- [Turning it on](#turning-it-on)
- [Verifying a receipt](#verifying-a-receipt)
- [Design decisions](#design-decisions)
- [Questions people ask](#questions-people-ask)

## Why it exists

More code is written by AI agents, and the people who rely on it ask the same questions: did a person approve this, was it tested, and is this really what happened?

The engineering agent already records the answers. But a record kept by the company that did the work can be edited by that company, so a client or an auditor has to take it on trust. A receipt removes that part of the trust: the company still keeps the record private, but can no longer change it without the change showing.

| Benefit | What it means in practice |
|---|---|
| Evidence that holds up outside the company | A client or auditor checks a receipt with one command. They need no account and no access to your systems. |
| Less work gathering evidence | Each finished run produces its own record. Nobody assembles screenshots before an audit. |
| Human control you can show | The receipt names who passed each approval gate and when, and fingerprints the plan they approved. |
| Private by design | Only a fingerprint is published. No story, name, code or link leaves the company. |
| Low running cost | One message per finished run. Hedera's [published base fee](https://docs.hedera.com/networks/fees) was $0.0008 per message in December 2026. |

## Who it is for, and who does not need it

A public ledger is worth using when **the person checking does not fully trust the person who keeps the record**: a software vendor and its client, a regulated company and its auditor, a contributor and an open source maintainer.

If only your own team will ever look at the record, leave this off. The release report, the run history and signed commits already cover that, with less to set up.

## Use cases

**A vendor delivers to a client.** An agency builds features with the engineering agent. With each delivery it hands over the receipt and the release report. The client verifies both, and sees that the plan was approved before the code was written and that the tests passed.

**An audit of change management.** An auditor picks twenty changes from last year and asks who approved them. The company hands over twenty receipts. The auditor checks that each one is unchanged since the day of the release. Receipts are supporting evidence; they do not by themselves make a company compliant with any standard.

**An incident review.** A fault reaches production and people disagree about what was tested. The receipt shows what the run recorded at the time, not what someone remembers or edited later.

**An open source contribution.** A contributor sends a pull request made with the agent, with its receipt. The maintainer sees which suites ran and which commit they belong to.

## How it works

```mermaid
flowchart LR
  subgraph company [Inside the company]
    run[Run finishes] --> receipt[Receipt file<br/>private]
    receipt --> hash[SHA-256 fingerprint]
  end
  hash -->|only the fingerprint| topic[(Hedera topic<br/>public)]
  receipt -.->|given to| checker
  subgraph outside [Client or auditor]
    checker[npm run receipt -- verify] --> result{Same<br/>fingerprint?}
  end
  topic -->|public mirror node| checker
  result -->|yes| ok[VERIFIED]
  result -->|no| bad[NOT VERIFIED]
```

1. **During the run**, each approval gate records who passed it and when. The implementation gate also fingerprints the impact analysis as it was at that moment.
2. **When the run finishes**, and it has a pull request, the orchestrator writes `<outputs.releases>/<KEY>/RECEIPT_<KEY>_<time>.json`. A story that is run again gets another file; the earlier one is kept.
3. **The fingerprint is published** to the installation's Hedera Consensus Service topic. The network gives it a number and a time that the company does not control. The number is added to the file.
4. **To verify**, the fingerprint is calculated again from the file and compared with the one on the topic.

If Hedera cannot be reached, the run still finishes. The console shows "Not published yet", and `npm run receipt -- publish <KEY>` publishes the same receipt later.

### What is in a receipt

| Part | Contents |
|---|---|
| Work | Application, story keys and titles, branch |
| Approvals | Gate, person, time, whether it was given in advance (`--approve-all`), fingerprint of the approved plan |
| Code | Pull request links, the last commit of each, the merge commit |
| Tests | Each suite with its result, and whether the orchestrator or the agent reported it |
| Review | Level, result, rounds, blocking findings left |
| Acceptance criteria | Each criterion and whether it was verified |
| Risk and deployments | Risk level; environment, result and commit |
| Documents | Fingerprints of the release report, impact analysis, test plan and integration report |
| Nonce | A random value, so the contents cannot be guessed from the public fingerprint |

**The file holds the sign-in names of the people who approved, and story text.** Treat it as confidential, and share it only with those who should see that. Unlike the ledger, a file can be deleted; what then stays public is a fingerprint nobody can turn back into anything.

### Where the code is

```text
platform/receipts/settings.ts    reads and checks receipts: in agent.yaml
connectors/ledger/types.ts       LedgerWriter and LedgerReader, what a ledger must be able to do
connectors/ledger/hedera.ts      Hedera: publishing with its SDK, reading from its public mirror node
pipeline/core/approvals.ts       who passed a gate, and the plan they approved
pipeline/receipts/receipt.ts     the receipt's contents and its fingerprint
pipeline/receipts/verify.ts      the checks
pipeline/receipts/index.ts       issueReceipt, called when a run finishes; publishReceipt
interfaces/cli/receipt.ts        npm run receipt
features/receipts/index.ts       the receipts the console lists
```

The Hedera SDK is an optional dependency, loaded only when something is published. The private key stays with the orchestrator: every `HEDERA_*` variable is removed from the environment of the coding agent and of the tests, so an agent cannot publish a receipt.

## What it proves, and what it does not

It proves that:

- the receipt, and any document checked with it, is exactly what it was at the published time;
- it was published by whoever holds the key to the issuer's topic.

It does not prove that:

- **the record was true when it was made.** A company that controls its own orchestrator could record something false. It could not change it afterwards.
- **you were shown every receipt.** A story can have several. The topic shows how many messages were published and when, but not which story each belongs to.
- **the code is good.** It shows which checks ran and their results.
- **the run stopped at a gate for a real decision.** An approval marked `inAdvance` was given before there was anything to look at.

## Turning it on

You need a Hedera account. A testnet account is free from the [Hedera portal](https://portal.hedera.com). Use an account made only for this, with a small balance.

1. In `backend/.env`, set the account and its private key (hex or DER encoded; an ED25519 account needs the DER one), and leave receipts off for now:

   ```bash
   RECEIPTS_ENABLED=false
   HEDERA_NETWORK=testnet
   HEDERA_OPERATOR_ID=0.0.12345
   HEDERA_OPERATOR_KEY=0x...
   ```

2. Check that `agent.yaml` has the `receipts` section. The starter configuration reads these variables; an older configuration folder needs it added:

   ```yaml
   receipts:
     enabled: ${RECEIPTS_ENABLED:-false}
     applications: []          # or only some: [storefront]
     network: ${HEDERA_NETWORK:-testnet}
     topic_id: ${HEDERA_TOPIC_ID:-}
     operator_id: ${HEDERA_OPERATOR_ID:-}
   ```

3. Create the topic, once:

   ```bash
   npm run receipt -- create-topic
   ```

4. Put the topic in `backend/.env` as `HEDERA_TOPIC_ID`, set `RECEIPTS_ENABLED=true`, and restart `npm run agent:listen`.

5. Tell the people who will verify your receipts which network and topic are yours, somewhere they already trust, such as the contract or your website.

| Setting | Meaning | Default |
|---|---|---|
| `enabled` | Make and publish receipts | `false` |
| `applications` | Application ids that get receipts. Empty is all of them | `[]` |
| `network` | `testnet` or `mainnet` | `testnet` |
| `topic_id` | The topic fingerprints go to | empty |
| `operator_id` | The account that pays | empty |
| `operator_key_env` | The variable holding its private key. Keep a name that starts with `HEDERA_`, as those are hidden from the agent | `HEDERA_OPERATOR_KEY` |

**Testnet is for trying it out.** It can be reset, and its receipts can then no longer be verified. Use mainnet for receipts that must last.

To turn it off, set `RECEIPTS_ENABLED=false`. Receipts already published can still be verified.

## Verifying a receipt

```bash
npm run receipt -- verify RECEIPT_ORD-12.json --topic=0.0.67890 --network=testnet
npm run receipt -- verify RECEIPT_ORD-12.json RELEASE_ORD-12.md --topic=0.0.67890
```

The second form also checks that the release report is the one named in the receipt. Inside the company, the topic and network come from `agent.yaml` and can be left out.

```text
ORD-12 Send one receipt for a paid order
Hedera testnet

✓ The receipt is unchanged since 2026-12-26T14:20:11.402Z (topic 0.0.67890, message 41).
✓ Only the holder of the topic's key can publish to it.
✓ RELEASE_ORD-12.md is a document named in the receipt, unchanged.

VERIFIED
```

It exits with 0 when every check passes and 1 otherwise, so it can be used in a script.

The console does the same on its **Blockchain receipts** page (`#receipts`). It lists the receipts of the runs you may see, checks each one against the ledger, and checks a receipt file someone gave you. Documents such as the release report are checked only by the command.

**Always take the topic from the issuer, not from the file.** Someone who altered a receipt could publish the altered one to a topic of their own and write that topic in the file. The command never uses the topic in the file for this reason.

## Design decisions

**A fingerprint, not the record.** Anything on a public ledger is there for good, so private data must never go there. A hash with a random nonce shows nothing about the contents.

**A consensus topic, not a smart contract.** The feature needs an ordered list of messages with trusted times. A topic is exactly that. A contract would add code to audit and a higher cost, and nothing here needs its logic.

**The topic has a submit key and no admin key.** Only the company can publish to it, and nobody, the company included, can change that rule later. The cost is that a lost or leaked key cannot be replaced on that topic: create a new topic and tell the people who verify.

**Verifying uses the public mirror node over HTTP.** It needs no account, key or SDK. The checker does trust the mirror node to report the ledger correctly; the same message can be looked up on another explorer, such as [HashScan](https://hashscan.io).

**A failure to publish never fails the run.** The work is already done and the receipt is already saved.

**The ledger is behind an interface.** Another one can be added by implementing `LedgerWriter` and `LedgerReader`.

## Questions people ask

**Why not signed Git commits?** Use them too. They show who signed the code. They say nothing about who approved the plan, which tests ran, or what the review found.

**Why not Sigstore?** It is a good choice for signing build artifacts, and it also has a public log. A receipt like this could be recorded there. Hedera was chosen because a topic gives each company its own ordered list, on a network run by several independent organisations. It is a choice, not the only way.

**Why not a database with an audit log?** That is enough when everyone trusts whoever runs the database. Receipts are for when they do not.

**Does the client need Hedera, or any cryptocurrency?** No. Only the company that publishes needs an account.

**What if the company loses the receipt file?** The fingerprint cannot be turned back into a receipt. Keep the files with your other release records.
