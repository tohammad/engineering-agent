// Keeps the page open while the agent works and saves a picture of it every couple of seconds, so a person can watch the interface change.
//   node watcher.mjs <config.json>
// It reuses the session the first look saved (sessionFile), so it never signs in (and never asks for a one-time code). It writes
// <outDir>/<viewport>.png (replaced in one step, so a reader never sees half a file) and <outDir>/state.json, and stops on SIGTERM.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const config = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const { baseUrl, pagePath, viewports, rewrites, outDir, playwrightDir, sessionFile, everyMs = 2000, reloadEveryMs = 9000 } = config;
const require = createRequire(path.join(playwrightDir, "package.json"));
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  ({ chromium } = require("@playwright/test"));
}
if (!sessionFile || !fs.existsSync(sessionFile)) {
  console.log("No session to watch with.");
  process.exit(2);
}
const saved = JSON.parse(fs.readFileSync(sessionFile, "utf8"));
fs.mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ headless: true });
let stopping = false;
process.on("SIGTERM", () => (stopping = true));
process.on("SIGINT", () => (stopping = true));
const pages = [];
for (const viewport of viewports) {
  const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, ignoreHTTPSErrors: true, storageState: saved.state });
  if (saved.session) await context.addInitScript(({ origin, items }) => { if (location.origin === origin) for (const [key, value] of Object.entries(items)) sessionStorage.setItem(key, value); }, { origin: saved.origin, items: saved.session });
  for (const rewrite of rewrites) {
    await context.route(rewrite.from.includes("*") ? rewrite.from : `${rewrite.from}**`, async (route) => {
      const target = rewrite.to.replace(/\*$/, "") + new URL(route.request().url()).pathname.slice(new URL(rewrite.from.replace(/\*+$/, "")).pathname.length);
      try {
        await route.continue({ url: target });
      } catch {
        await route.abort();
      }
    });
  }
  const page = await context.newPage();
  await page.goto(baseUrl + pagePath, { waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => {});
  pages.push({ viewport, page, reloaded: Date.now() });
}
let frame = 0;
while (!stopping) {
  for (const entry of pages) {
    try {
      // A development server updates the page by itself; a reload now and then catches a change that it did not.
      if (Date.now() - entry.reloaded > reloadEveryMs) {
        await entry.page.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
        await entry.page.waitForTimeout(1200);
        entry.reloaded = Date.now();
      }
      const tmp = path.join(outDir, `${entry.viewport.name}.tmp.png`);
      await entry.page.screenshot({ path: tmp, fullPage: false });
      fs.renameSync(tmp, path.join(outDir, `${entry.viewport.name}.png`));
    } catch {
      // A page in the middle of a rebuild: the next frame will do.
    }
  }
  frame += 1;
  fs.writeFileSync(path.join(outDir, "state.json"), JSON.stringify({ at: new Date().toISOString(), frame, viewports: viewports.map((item) => item.name) }));
  await new Promise((resolve) => setTimeout(resolve, everyMs));
}
await browser.close();
