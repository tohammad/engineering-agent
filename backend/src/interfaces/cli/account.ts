import { formatAccount, formatAccountList, resolveAccount, saveActiveAccount } from "../../platform/config/accounts.js";
import { loadEnv } from "../../platform/config/env.js";
import { loadConfig } from "../../platform/config/index.js";

loadEnv();
const config = loadConfig();

const requested = process.argv.slice(2).find((arg) => !arg.startsWith("-"));
const account = requested ? saveActiveAccount(config, requested) : resolveAccount(config);

console.log(`Active agent account: ${formatAccount(account)}`);
console.log(formatAccountList(config, account.id));
if (!requested) {
  for (const item of config.accounts) console.log(`Switch: npm run account -- ${item.id}`);
}
