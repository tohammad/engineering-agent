# Bug bounty escrow

A smart contract that holds a reward for fixing an issue. Someone who needs a bug fixed locks the money, the project's maintainer pays it to whoever fixed the bug, and if nobody does by the deadline, the money goes back.

**Optional.** The engineering agent does not need this package and never calls it. Install it only if you want bounties. It is written for Hedera and runs on any EVM network.

> **Not audited.** It has been tested on a local chain. Use testnet, or small amounts, until someone independent has reviewed it.

## Why it exists

Companies depend on open source projects and sometimes need one bug fixed. Paying for that today means trusting someone first: the contributor works and hopes to be paid, or the company pays and hopes for a fix. A platform in the middle solves it by holding the money itself.

Here the contract holds the money, under rules nobody can change afterwards.

| Who | What they get |
|---|---|
| The company that pays | The exact fix it needs, and its money back if that does not happen |
| The contributor | Proof that the money is there before starting, and payment in the same transaction as the approval |
| The maintainer | Funding for the project's issues, and the final say on what counts as fixed |

It is worth using when these people do not know each other. If they already have a contract or an employer in common, an invoice is simpler.

## How it works

```mermaid
stateDiagram-v2
  [*] --> Open: funder locks the reward
  Open --> Paid: maintainer releases, before the deadline
  Open --> Refunded: anyone, after the deadline
  Open --> Refunded: maintainer declines, at any time
  Paid --> [*]
  Refunded --> [*]
```

1. The **funder** opens a bounty: the issue, the reward, the maintainer and a deadline of up to 365 days.
2. A **contributor** fixes the issue and opens a pull request, with or without the engineering agent.
3. The **maintainer** reviews it, merges it and releases the reward to the contributor.

### With delivery receipts

Bounties attract careless pull requests, including ones an agent wrote and nobody read. A maintainer can ask for a [delivery receipt](../backend/docs/delivery-receipts.md) with the pull request and verify it before releasing. It shows who approved the plan and which tests ran, and the commit in it should be the pull request's last commit.

This is a step for the maintainer, not a rule in the contract. A receipt shows the record was not changed; it does not show the fix is good, so the maintainer still has to review it.

## Using it

You need an account with an ECDSA key. A Hedera testnet account is free from the [Hedera portal](https://portal.hedera.com). Everyone signs with their own key, so the funder and the maintainer each have their own `.env`.

```bash
cd contracts
npm install && cp .env.example .env     # then set BOUNTY_PRIVATE_KEY
npm run build
npm run bounty -- deploy                # once; put the address in .env as BOUNTY_CONTRACT

npm run bounty -- open https://github.com/acme/shop/issues/12 --amount=50 --maintainer=0x... --days=30
npm run bounty -- show 1                # needs no key
npm run bounty -- release 1 --to=0x... --pr=https://github.com/acme/shop/pull/13
npm run bounty -- refund 1
```

Before starting work, a contributor should run `show` and check the reward, the deadline and that the maintainer really is the project's maintainer. Anyone can open a bounty that names any address.

`npm test` runs the contract tests and then the whole flow on a local chain. No account is needed.

## Who has to trust whom

The contract guarantees that:

- the reward can only go to the contributor the maintainer names, or back to the funder;
- the funder cannot take it back early;
- nobody has a special key: there is no owner, no fee, no pause and no upgrade.

It cannot guarantee that:

- **the maintainer is fair.** A contract cannot see a merge on GitHub. The maintainer could merge a fix and not pay, or pay a friend. The funder and the contributor both rely on them, and every payment is public with the pull request it was for.
- **the maintainer acts in time.** After the deadline the reward can only be refunded, even if a fix was merged the day before.
- **two contributors both get paid.** One bounty pays one address.
- **the reward keeps its value.** It is held in HBAR, whose price moves.

Issue links, pull request links, addresses and amounts are public for good. Do not open a bounty for a security problem that is not fixed yet, or for a private repository. Paying people can also bring tax and sanctions duties, which this does not handle.

## Design decisions

**The maintainer decides, not an automatic check.** A service could watch GitHub and release the money on a merge. It would need its own key, and that key could then take every reward. One named person per bounty is easier to understand, and a mistake affects one bounty.

**Release ends exactly when refund begins.** At any moment only one of the two is possible (apart from the maintainer declining), so nobody races to be first.

**Anyone can trigger a refund after the deadline.** The money only ever goes to the funder, so this is safe, and it works even if the funder has forgotten.

**The payment is the last step.** The bounty is marked as closed before any money moves, so a receiving contract that calls back cannot be paid twice. If the payment fails, everything is undone and the bounty stays open.

**A deadline of at most 365 days.** A date given in milliseconds instead of seconds would otherwise lock the reward for thousands of years.

**No libraries.** The contract is about 100 lines, short enough to read in full before trusting it with money.

### Hedera details

- Inside a contract Hedera counts in tinybars (8 decimals), while wallets and the JSON-RPC endpoint send 18. The contract does not care which it is; `scripts/bounty.ts` converts when it shows an amount.
- An account made with an ECDSA key calls contracts from its EVM address, not from the long-zero form of its `0.0.x` number. A maintainer named in the long-zero form could never release, so the command refuses it.
- Sending HBAR straight to the contract with an ordinary transfer does not open a bounty, and that money cannot be recovered. Always use `open`.

## What is tested

- Each rule, for each person who might break it, and the exact second the deadline passes.
- A contributor that calls back to be paid twice, and one that cannot receive money.
- 1,000 random amounts, deadlines and waiting times: exactly one side gets the whole reward.
- 8,192 random calls: the contract always holds exactly the rewards of the open bounties.
- The command line against a local chain: open, show, release, refund, and the refusals.
