import fs from "node:fs";

import { Contract, ContractFactory, formatUnits, getAddress, Interface, JsonRpcProvider, parseUnits, Wallet } from "ethers";

const usage = `Usage:
  npm run bounty -- deploy
  npm run bounty -- open <issue-url> --amount=<HBAR or ETH> --maintainer=<0x...> --days=<1-365>
  npm run bounty -- show <id>
  npm run bounty -- release <id> --to=<0x...> --pr=<url>
  npm run bounty -- refund <id>`;

const statuses = ["not found", "open", "paid", "refunded"];

const reasons: Record<string, string> = {
  NoReward: "The amount must be more than 0.",
  BadDeadline: "The deadline must be from 1 to 365 days away.",
  NotOpen: "There is no open bounty with this id. It may already be paid or refunded.",
  NotMaintainer: "Only the bounty's maintainer can release it.",
  DeadlinePassed: "The deadline has passed, so it can only be refunded.",
  DeadlineNotPassed: "The deadline has not passed. Until then only the maintainer can refund it.",
  TransferFailed: "The receiving account did not accept the payment. Nothing changed.",
};

async function main() {
  try {
    process.loadEnvFile(".env");
  } catch {
    // No .env file: the variables may be set already.
  }
  const [command, target, ...rest] = process.argv.slice(2);
  const option = (name: string) => {
    const value = rest.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
    if (!value) throw new Error(`--${name} is missing.\n\n${usage}`);
    return value;
  };

  if (!["deploy", "open", "show", "release", "refund"].includes(command) || (command !== "deploy" && !target)) throw new Error(usage);

  // Hedera's public endpoint answers one request at a time.
  const provider = new JsonRpcProvider(process.env.BOUNTY_RPC_URL || "https://testnet.hashio.io/api", undefined, { batchMaxCount: 1 });
  try {
    // Payments are sent with 18 decimals everywhere, but inside a contract Hedera counts in tinybars, which have 8.
    const { chainId } = await provider.getNetwork();
    const [currency, decimals] = chainId === 295n || chainId === 296n ? ["HBAR", 8] : ["ETH", 18];
    const signer = () => new Wallet(required("BOUNTY_PRIVATE_KEY"), provider);
    const { abi, bytecode } = artifact();

    if (command === "deploy") {
      const contract = await new ContractFactory(abi, bytecode, signer()).deploy();
      await contract.waitForDeployment();
      console.log(`Deployed to ${await contract.getAddress()}. Put it in contracts/.env as BOUNTY_CONTRACT.`);
      return;
    }

    const escrow = new Contract(getAddress(required("BOUNTY_CONTRACT")), abi, command === "show" ? provider : signer());
    if (command === "open") {
      const days = Number(option("days"));
      if (!(days > 0)) throw new Error("--days must be a number from 1 to 365.");
      const value = parseUnits(option("amount"), 8) * 10n ** 10n;
      const latest = (await provider.getBlock("latest"))!.timestamp;
      const sent = await (await escrow.open(target, account(option("maintainer")), latest + Math.round(days * 86400), { value })).wait();
      const opened = sent.logs.map((log: never) => escrow.interface.parseLog(log)).find((event: { name: string } | null) => event?.name === "Opened");
      console.log(`Opened bounty ${opened.args.id}. Transaction ${sent.hash}`);
    } else if (command === "release") {
      const sent = await (await escrow.release(BigInt(target), account(option("to")), option("pr"))).wait();
      console.log(`Released bounty ${target}. Transaction ${sent.hash}`);
    } else if (command === "refund") {
      const sent = await (await escrow.refund(BigInt(target))).wait();
      console.log(`Refunded bounty ${target}. Transaction ${sent.hash}`);
    } else {
      const bounty = await escrow.bounties(BigInt(target));
      if (bounty.status === 0n) throw new Error(`There is no bounty ${target}.`);
      console.log(`Bounty ${target}: ${statuses[Number(bounty.status)]}
Issue       ${bounty.issue}
Reward      ${formatUnits(bounty.amount, decimals)} ${currency}
Funder      ${bounty.funder}
Maintainer  ${bounty.maintainer}
Deadline    ${new Date(Number(bounty.deadline) * 1000).toISOString()}`);
    }
  } finally {
    provider.destroy();
  }
}

function required(name: string) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Set ${name} in contracts/.env.`);
  return value;
}

/**
 * An EVM address. On Hedera an account made with an ECDSA key signs as its EVM address, not as the long-zero form of its
 * 0.0.x number, so a maintainer given in that form could never release the reward.
 */
function account(value: string) {
  const address = getAddress(value);
  if (/^0x0{24}/.test(address)) throw new Error(`${value} is an account number written as an address. Use the account's EVM address, as the Hedera portal or HashScan shows it.`);
  return address;
}

function artifact(): { abi: never[]; bytecode: string } {
  const file = new URL("../out/BountyEscrow.sol/BountyEscrow.json", import.meta.url);
  if (!fs.existsSync(file)) throw new Error("The contract is not compiled. Run: npm run build");
  const { abi, bytecode } = JSON.parse(fs.readFileSync(file, "utf8"));
  return { abi, bytecode: bytecode.object };
}

/** Says why in plain words: the contract's own reason, or what the network answered. */
function explain(error: any): string {
  const refusal = typeof error?.data === "string" && error.data.length >= 10 ? new Interface(artifact().abi).parseError(error.data)?.name : undefined;
  if (refusal) return reasons[refusal] ?? refusal;
  if (error?.code === "BAD_DATA") return "There is no bounty escrow at BOUNTY_CONTRACT on this network.";
  const answer = /"message":\s*"([^"]+)"/.exec(error?.info?.responseBody ?? "")?.[1];
  return answer ?? error?.shortMessage ?? error?.message ?? String(error);
}

main().catch((error) => {
  console.error(explain(error));
  process.exitCode = 1;
});
