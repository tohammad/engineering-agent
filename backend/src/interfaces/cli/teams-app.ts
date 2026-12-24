import fs from "node:fs";
import path from "node:path";

import { loadEnv } from "../../platform/config/env.js";
import { loadConfig } from "../../platform/config/index.js";
import { teamsAppPackage } from "../../platform/teams/package.js";

loadEnv();
const config = loadConfig();
if (!config.teamsBot.appId) {
  console.error("Set the variable named by teams.app_id_env in backend/.env first: the package carries the bot's app id.");
  process.exit(1);
}
const out = path.join(config.paths.stateDir, "teams-app.zip");
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, teamsAppPackage({ appId: config.teamsBot.appId, name: config.product.name, description: `Ask ${config.product.name} what needs you, and approve from Teams.`, websiteUrl: config.teamsBot.consoleUrl.startsWith("https://") ? config.teamsBot.consoleUrl : undefined }));
console.log(`Written: ${out}\nIn Teams: Apps > Manage your apps > Upload an app > Upload a custom app, and pick that file. Then open the bot and say hello.\nThe icons are plain placeholders: replace color.png (192x192) and outline.png (32x32) inside the zip to brand it.`);
