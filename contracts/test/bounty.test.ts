import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import test from "node:test";

import { HDNodeWallet, JsonRpcProvider, parseEther } from "ethers";

const port = 18_549;
const url = `http://127.0.0.1:${port}`;

/** Foundry's public test accounts. They are worthless anywhere but on a local chain. */
const person = (index: number) => HDNodeWallet.fromPhrase("test test test test test test test test test test test junk", undefined, `m/44'/60'/0'/0/${index}`);
const [funder, maintainer] = [person(0), person(1)];
const contributor = HDNodeWallet.createRandom();

function bounty(args: string[], key = "", contract = "") {
  return new Promise<{ ok: boolean; text: string }>((resolve) => {
    const env = { ...process.env, BOUNTY_RPC_URL: url, BOUNTY_PRIVATE_KEY: key, BOUNTY_CONTRACT: contract };
    execFile(process.execPath, ["--import", "tsx", "scripts/bounty.ts", ...args], { env }, (error, stdout, stderr) => resolve({ ok: !error, text: `${stdout}${stderr}` }));
  });
}

test("a bounty is opened, paid by its maintainer, or refunded after the deadline, from the command line", async () => {
  const chain = spawn(process.execPath, ["node_modules/@foundry-rs/anvil/bin.mjs", "--port", String(port), "--silent"]);
  const provider = new JsonRpcProvider(url, 31337, { staticNetwork: true, cacheTimeout: -1 });
  try {
    for (let tries = 0; ; tries += 1) {
      const up = await provider.send("eth_chainId", []).then(() => true, () => false);
      if (up) break;
      assert.ok(tries < 100, "the local chain did not start");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    const deployed = await bounty(["deploy"], funder.privateKey);
    const contract = deployed.text.match(/0x[0-9a-fA-F]{40}/)?.[0] ?? assert.fail(deployed.text);
    const open = () => bounty(["open", "https://github.com/acme/shop/issues/12", "--amount=2.5", `--maintainer=${maintainer.address}`, "--days=30"], funder.privateKey, contract);
    const release = (id: string, key: string) => bounty(["release", id, `--to=${contributor.address}`, "--pr=https://github.com/acme/shop/pull/13"], key, contract);

    assert.match((await open()).text, /Opened bounty 1\./);
    const shown = await bounty(["show", "1"], "", contract);
    assert.match(shown.text, /Bounty 1: open\nIssue +https:\/\/github\.com\/acme\/shop\/issues\/12\nReward +2\.5 HBAR/);

    const refused = await release("1", funder.privateKey);
    assert.deepEqual([refused.ok, refused.text.trim()], [false, "Only the bounty's maintainer can release it."]);
    assert.match((await release("1", maintainer.privateKey)).text, /Released bounty 1\./);
    assert.equal(await provider.getBalance(contributor.address), parseEther("2.5"));
    assert.match((await bounty(["show", "1"], "", contract)).text, /Bounty 1: paid/);

    assert.match((await open()).text, /Opened bounty 2\./);
    assert.match((await bounty(["refund", "2"], funder.privateKey, contract)).text, /deadline has not passed/);
    await provider.send("evm_increaseTime", [31 * 86400]);
    await provider.send("evm_mine", []);
    assert.match((await release("2", maintainer.privateKey)).text, /can only be refunded/);
    assert.match((await bounty(["refund", "2"], funder.privateKey, contract)).text, /Refunded bounty 2\./);
    assert.equal(await provider.getBalance(contract), 0n);

    const longZero = await bounty(["open", "issue", "--amount=1", "--maintainer=0x0000000000000000000000000000000000b7c359", "--days=30"], funder.privateKey, contract);
    assert.match(longZero.text, /EVM address/);
  } finally {
    provider.destroy();
    // The npm wrapper passes the signal on to the chain.
    chain.kill();
  }
});
